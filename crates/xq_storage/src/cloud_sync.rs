//! Cloud delta-sync bridge between desktop SQLite (`StorageDb`) and `xq_sync_proto`.

use std::collections::{BTreeMap, HashSet};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Value};
use uuid::Uuid;
use xq_pgn::{Game, MoveTree, PgnDialect};
use xq_rules::{Move, Square, START_FEN};
use xq_sync_proto::{
    game_fingerprint, validate_entity_id, BookmarkPayloadV1, EntityType, FolderPayloadV1,
    GamePayloadV1, MistakeCardPayloadV1, MistakeReviewState, Mutation, MutationOp, MutationResult,
    MutationStatus, SyncRecord,
};

use crate::{
    game_from_pgn, generate_uuid_v4, headers_to_json, merge_column_headers, parse_headers_json,
    NewGameRow, StorageDb,
};

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncApplyStats {
    pub applied: usize,
    pub merged: usize,
    pub conflicts: usize,
    pub duplicates: usize,
    pub superseded: usize,
    pub quota_rejected: usize,
    pub skipped_dirty: usize,
}

fn to_ms(ts: i64) -> i64 {
    if ts > 1_000_000_000_000 {
        ts
    } else {
        ts.saturating_mul(1000)
    }
}

fn to_secs(ts_ms: i64) -> i64 {
    if ts_ms > 1_000_000_000_000 {
        ts_ms / 1000
    } else {
        ts_ms
    }
}

fn coords_json_to_uci(pos_obj: Option<&Value>) -> Option<Square> {
    let obj = pos_obj?.as_object()?;
    let row = obj.get("row")?.as_i64()?;
    let col = obj.get("col")?.as_i64()?;
    if !(0..=9).contains(&row) || !(0..=8).contains(&col) {
        return None;
    }
    Square::new(col as u8, (9 - row) as u8)
}

fn move_obj_to_uci(mv: Option<&Value>) -> Option<String> {
    let obj = mv?.as_object()?;
    let from = coords_json_to_uci(obj.get("from"))?;
    let to = coords_json_to_uci(obj.get("to"))?;
    Some(Move { from, to }.to_uci())
}

fn mistake_move_uci(raw: &Value, object_key: &str, uci_key: &str) -> Option<String> {
    if let Some(uci) = move_obj_to_uci(raw.get(object_key)) {
        return Some(uci);
    }
    raw.get(uci_key)
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .filter(|s| Move::from_uci(s).is_some())
        .map(ToString::to_string)
}

fn uci_to_coords_pair(uci: &str) -> Option<(Value, Value)> {
    let mv = Move::from_uci(uci.trim())?;
    let from = json!({
        "row": i64::from(9 - mv.from.rank),
        "col": i64::from(mv.from.file),
    });
    let to = json!({
        "row": i64::from(9 - mv.to.rank),
        "col": i64::from(mv.to.file),
    });
    Some((from, to))
}

fn parse_iso_or_ms(val: Option<&Value>) -> Option<i64> {
    let v = val?;
    if let Some(n) = v.as_i64() {
        return Some(to_ms(n));
    }
    let s = v.as_str()?.trim();
    if s.is_empty() {
        return None;
    }
    parse_rfc3339_millis(s)
}

fn parse_rfc3339_millis(s: &str) -> Option<i64> {
    // Expected ISO-8601 format like `2026-11-21T10:15:30.123Z` or `+00:00`.
    let clean = s.strip_suffix('Z').unwrap_or(s);
    let (date_part, time_part) = clean.split_once('T')?;
    let mut d_it = date_part.split('-');
    let year: i64 = d_it.next()?.parse().ok()?;
    let month: i64 = d_it.next()?.parse().ok()?;
    let day: i64 = d_it.next()?.parse().ok()?;
    let time_no_tz = time_part
        .split('+')
        .next()
        .unwrap_or(time_part)
        .split('-')
        .next()
        .unwrap_or(time_part);
    let (hms, frac) = match time_no_tz.split_once('.') {
        Some((a, b)) => (a, b),
        None => (time_no_tz, "0"),
    };
    let mut t_it = hms.split(':');
    let hour: i64 = t_it.next()?.parse().ok()?;
    let min: i64 = t_it.next()?.parse().ok()?;
    let sec: i64 = t_it.next()?.parse().ok()?;
    let millis_str: String = frac.chars().take(3).collect();
    let millis: i64 = if millis_str.is_empty() {
        0
    } else {
        let padded = format!("{millis_str:0<3}");
        padded.parse().ok().unwrap_or(0)
    };
    let days = days_from_civil(year, month, day)?;
    Some(days.saturating_mul(86_400_000) + hour * 3_600_000 + min * 60_000 + sec * 1_000 + millis)
}

fn days_from_civil(y: i64, m: i64, d: i64) -> Option<i64> {
    if !(1..=12).contains(&m) || !(1..=31).contains(&d) {
        return None;
    }
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    Some(era * 146097 + doe - 719468)
}

fn millis_to_iso(ms: i64) -> String {
    let secs = ms.div_euclid(1000);
    let rem_ms = ms.rem_euclid(1000);
    let days = secs.div_euclid(86_400);
    let day_secs = secs.rem_euclid(86_400);
    let hour = day_secs / 3600;
    let min = (day_secs % 3600) / 60;
    let sec = day_secs % 60;
    let z = days + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = if m <= 2 { y + 1 } else { y };
    format!("{y:04}-{m:02}-{d:02}T{hour:02}:{min:02}:{sec:02}.{rem_ms:03}Z")
}

struct DirtyGameRow {
    uuid: String,
    origin: String,
    pinned: bool,
    created_at: i64,
    updated_at: i64,
    deleted_at: Option<i64>,
    server_version: i64,
    red: String,
    black: String,
    event: String,
    date: String,
    result: String,
    start_fen: String,
    moves_uci: String,
    headers_json: String,
    review_json: String,
    tree_json: String,
}

impl StorageDb {
    pub fn get_sync_meta(&self, key: &str) -> Result<Option<String>, String> {
        self.conn
            .query_row(
                "SELECT value FROM sync_meta WHERE key = ?1",
                params![key],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())
    }

    pub fn set_sync_meta(&self, key: &str, value: &str) -> Result<(), String> {
        self.conn
            .execute(
                "INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?1, ?2)",
                params![key, value],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn delete_sync_meta(&self, key: &str) -> Result<(), String> {
        self.conn
            .execute("DELETE FROM sync_meta WHERE key = ?1", params![key])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn cloud_count_local_library_games(&self) -> Result<usize, String> {
        let cnt: i64 = self
            .conn
            .query_row(
                "SELECT COUNT(*) FROM games WHERE source = 'library' AND origin NOT IN ('cloud_pack', 'builtin') AND deleted_at IS NULL",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        Ok(cnt.max(0) as usize)
    }

    pub fn cloud_count_dirty(&self) -> Result<usize, String> {
        let mut total = 0usize;
        for sql in [
            "SELECT COUNT(*) FROM folders WHERE sync_dirty = 1 AND id NOT LIKE 'pack:%'",
            "SELECT COUNT(*) FROM games WHERE sync_dirty = 1 AND source = 'library' AND origin NOT IN ('cloud_pack', 'builtin') AND uuid != ''",
            "SELECT COUNT(*) FROM bookmarks WHERE sync_dirty = 1",
            "SELECT COUNT(*) FROM mistake_cards WHERE sync_dirty = 1",
        ] {
            let c: i64 = self
                .conn
                .query_row(sql, [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            total = total.saturating_add(c.max(0) as usize);
        }
        Ok(total)
    }

    /// Marks all non-history local entities dirty so a freshly linked account pushes existing data.
    pub fn cloud_mark_all_dirty(&self) -> Result<usize, String> {
        self.with_savepoint("sp_cloud_mark_all_dirty", || {
            let mut affected = 0usize;
            for sql in [
                "UPDATE folders SET sync_dirty = 1, sync_error = '' WHERE id NOT LIKE 'pack:%'",
                "UPDATE games SET sync_dirty = 1, sync_error = '' WHERE source = 'library' AND origin NOT IN ('cloud_pack', 'builtin')",
                "UPDATE bookmarks SET sync_dirty = 1, sync_error = ''",
                "UPDATE mistake_cards SET sync_dirty = 1, sync_error = ''",
            ] {
                affected += self.conn.execute(sql, []).map_err(|e| e.to_string())?;
            }
            Ok(affected)
        })
    }

    /// Resets cloud sync cursors & server versions while keeping all local library data intact.
    ///
    /// When `mark_dirty` is true (merge into new account), local entities are
    /// flagged for push; when false (keep offline), versions detach but stay clean.
    pub fn cloud_clear_sync_state(&self) -> Result<(), String> {
        self.cloud_prepare_account_switch(true)
    }

    /// Detach local entities from a previous cloud identity.
    ///
    /// `mark_dirty = true` → merge path (push local library to the new account).
    /// `mark_dirty = false` → keep-offline path (pull new cloud data only).
    pub fn cloud_prepare_account_switch(&self, mark_dirty: bool) -> Result<(), String> {
        self.with_savepoint("sp_cloud_prepare_account_switch", || {
            let last_linked = self.get_sync_meta("cloud.last_linked_user_id")?;
            self.conn
                .execute("DELETE FROM sync_meta WHERE key LIKE 'cloud_%'", [])
                .map_err(|e| e.to_string())?;
            // Preserve across prepare; persist_auth_session overwrites with the new uid.
            if let Some(uid) = last_linked.filter(|v| !v.trim().is_empty()) {
                self.set_sync_meta("cloud.last_linked_user_id", &uid)?;
            }
            let dirty = if mark_dirty { 1 } else { 0 };
            for sql in [
                format!(
                    "UPDATE folders SET server_version = 0, sync_dirty = {dirty}, sync_error = '' WHERE id NOT LIKE 'pack:%'"
                ),
                format!(
                    "UPDATE games SET server_version = 0, sync_dirty = {dirty}, sync_error = '' WHERE source = 'library' AND origin NOT IN ('cloud_pack', 'builtin')"
                ),
                format!(
                    "UPDATE bookmarks SET server_version = 0, sync_dirty = {dirty}, sync_error = ''"
                ),
                format!(
                    "UPDATE mistake_cards SET server_version = 0, sync_dirty = {dirty}, sync_error = ''"
                ),
            ] {
                self.conn.execute(&sql, []).map_err(|e| e.to_string())?;
            }
            Ok(())
        })
    }

    /// Collects up to `limit` dirty mutations across folders, library games, bookmarks, and mistake cards.
    pub fn cloud_collect_dirty_mutations(&self, limit: usize) -> Result<Vec<Mutation>, String> {
        if limit == 0 {
            return Ok(Vec::new());
        }
        let mut out = Vec::new();

        // 1. Folders first so folder references exist logically.
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, name, created_at, updated_at, deleted_at, server_version FROM folders WHERE sync_dirty = 1 AND id NOT LIKE 'pack:%' ORDER BY updated_at ASC LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![(limit - out.len()) as i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<i64>>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (id, name, created_at, updated_at, deleted_at, server_version) =
                    row.map_err(|e| e.to_string())?;
                if validate_entity_id(&id).is_err() {
                    continue;
                }
                let is_del = deleted_at.is_some();
                let payload = if is_del {
                    None
                } else {
                    Some(
                        serde_json::to_value(FolderPayloadV1 {
                            name,
                            created_at: to_ms(created_at),
                            parent_id: None,
                            sort_order: None,
                        })
                        .map_err(|e| e.to_string())?,
                    )
                };
                out.push(Mutation {
                    mutation_id: Uuid::new_v4(),
                    entity_type: EntityType::Folder,
                    entity_id: id,
                    base_version: server_version.max(0),
                    op: if is_del {
                        MutationOp::Delete
                    } else {
                        MutationOp::Upsert
                    },
                    client_updated_at: to_ms(deleted_at.unwrap_or(updated_at)),
                    payload,
                });
            }
        }
        if out.len() >= limit {
            return Ok(out);
        }

        // 2. Library games (history is strictly local-only per sync protocol).
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT uuid, origin, pinned, created_at, updated_at, deleted_at, server_version, red, black, event, date, result, start_fen, moves_uci, headers_json, review_json, COALESCE(tree_json, '') FROM games WHERE sync_dirty = 1 AND source = 'library' AND origin NOT IN ('cloud_pack', 'builtin') AND uuid != '' ORDER BY updated_at ASC LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![(limit - out.len()) as i64], |r| {
                    Ok(DirtyGameRow {
                        uuid: r.get(0)?,
                        origin: r.get(1)?,
                        pinned: r.get::<_, i64>(2)? != 0,
                        created_at: r.get(3)?,
                        updated_at: r.get(4)?,
                        deleted_at: r.get(5)?,
                        server_version: r.get(6)?,
                        red: r.get(7)?,
                        black: r.get(8)?,
                        event: r.get(9)?,
                        date: r.get(10)?,
                        result: r.get(11)?,
                        start_fen: r.get(12)?,
                        moves_uci: r.get(13)?,
                        headers_json: r.get(14)?,
                        review_json: r.get(15)?,
                        tree_json: r.get(16)?,
                    })
                })
                .map_err(|e| e.to_string())?;

            for row in rows {
                let g = row.map_err(|e| e.to_string())?;
                if validate_entity_id(&g.uuid).is_err() {
                    continue;
                }
                let is_del = g.deleted_at.is_some();
                let payload = if is_del {
                    None
                } else {
                    Some(build_game_payload_value(&g)?)
                };
                out.push(Mutation {
                    mutation_id: Uuid::new_v4(),
                    entity_type: EntityType::Game,
                    entity_id: g.uuid,
                    base_version: g.server_version.max(0),
                    op: if is_del {
                        MutationOp::Delete
                    } else {
                        MutationOp::Upsert
                    },
                    client_updated_at: to_ms(g.deleted_at.unwrap_or(g.updated_at)),
                    payload,
                });
            }
        }
        if out.len() >= limit {
            return Ok(out);
        }

        // 3. Bookmarks.
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT uuid, entity_type, target_ref, fen, title, folder, tags_json, note, created_at, updated_at, deleted_at, server_version FROM bookmarks WHERE sync_dirty = 1 ORDER BY updated_at ASC LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![(limit - out.len()) as i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, String>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                        r.get::<_, i64>(8)?,
                        r.get::<_, i64>(9)?,
                        r.get::<_, Option<i64>>(10)?,
                        r.get::<_, i64>(11)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (
                    uuid,
                    entity_type,
                    target_ref,
                    fen,
                    title,
                    folder,
                    tags_json,
                    note,
                    created_at,
                    updated_at,
                    deleted_at,
                    server_version,
                ) = row.map_err(|e| e.to_string())?;
                if validate_entity_id(&uuid).is_err() {
                    continue;
                }
                let is_del = deleted_at.is_some();
                let payload = if is_del {
                    None
                } else {
                    let tags: Vec<String> = serde_json::from_str(&tags_json).unwrap_or_default();
                    Some(
                        serde_json::to_value(BookmarkPayloadV1 {
                            entity_type,
                            target_ref,
                            fen,
                            title,
                            folder,
                            tags,
                            note,
                            created_at: to_ms(created_at),
                        })
                        .map_err(|e| e.to_string())?,
                    )
                };
                out.push(Mutation {
                    mutation_id: Uuid::new_v4(),
                    entity_type: EntityType::Bookmark,
                    entity_id: uuid,
                    base_version: server_version.max(0),
                    op: if is_del {
                        MutationOp::Delete
                    } else {
                        MutationOp::Upsert
                    },
                    client_updated_at: to_ms(deleted_at.unwrap_or(updated_at)),
                    payload,
                });
            }
        }
        if out.len() >= limit {
            return Ok(out);
        }

        // 4. Mistake cards.
        {
            let mut stmt = self
                .conn
                .prepare(
                    "SELECT id, payload_json, created_at, updated_at, deleted_at, server_version FROM mistake_cards WHERE sync_dirty = 1 ORDER BY updated_at ASC LIMIT ?1",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![(limit - out.len()) as i64], |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, i64>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, Option<i64>>(4)?,
                        r.get::<_, i64>(5)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            for row in rows {
                let (id, payload_json, created_at, updated_at, deleted_at, server_version) =
                    row.map_err(|e| e.to_string())?;
                if validate_entity_id(&id).is_err() {
                    continue;
                }
                let is_del = deleted_at.is_some();
                let payload = if is_del {
                    None
                } else {
                    Some(build_mistake_payload_value(&payload_json, created_at)?)
                };
                out.push(Mutation {
                    mutation_id: Uuid::new_v4(),
                    entity_type: EntityType::MistakeCard,
                    entity_id: id,
                    base_version: server_version.max(0),
                    op: if is_del {
                        MutationOp::Delete
                    } else {
                        MutationOp::Upsert
                    },
                    client_updated_at: to_ms(deleted_at.unwrap_or(updated_at)),
                    payload,
                });
            }
        }

        Ok(out)
    }

    pub fn cloud_apply_push_results(
        &self,
        results: &[MutationResult],
    ) -> Result<CloudSyncApplyStats, String> {
        self.with_savepoint("sp_cloud_apply_push_results", || {
            let mut stats = CloudSyncApplyStats::default();
            for res in results {
                match res.status {
                    MutationStatus::Applied => {
                        stats.applied += 1;
                        if let Some(rec) = &res.record {
                            self.apply_server_record_unconditional(rec)?;
                        } else if let Some(ver) = res.server_version {
                            self.mark_entity_clean(res.entity_type, &res.entity_id, ver)?;
                        }
                    }
                    MutationStatus::Merged => {
                        stats.merged += 1;
                        if let Some(rec) = &res.record {
                            self.apply_server_record_unconditional(rec)?;
                        } else if let Some(ver) = res.server_version {
                            self.mark_entity_clean(res.entity_type, &res.entity_id, ver)?;
                        }
                    }
                    MutationStatus::Duplicate => {
                        stats.duplicates += 1;
                        if let Some(ref existing_id) = res.existing_entity_id {
                            if existing_id != &res.entity_id && res.entity_type == EntityType::Game
                            {
                                // Remap local duplicate UUID to the canonical server UUID, or drop if canonical already exists locally.
                                let canonical_exists: Option<i64> = self
                                    .conn
                                    .query_row(
                                        "SELECT id FROM games WHERE uuid = ?1 LIMIT 1",
                                        params![existing_id],
                                        |r| r.get(0),
                                    )
                                    .optional()
                                    .map_err(|e| e.to_string())?;
                                if canonical_exists.is_some() {
                                    let _ = self.conn.execute(
                                        "DELETE FROM games WHERE uuid = ?1",
                                        params![res.entity_id],
                                    );
                                } else {
                                    let _ = self.conn.execute(
                                        "UPDATE games SET uuid = ?1 WHERE uuid = ?2",
                                        params![existing_id, res.entity_id],
                                    );
                                }
                            }
                        }
                        if let Some(rec) = &res.record {
                            self.apply_server_record_unconditional(rec)?;
                        } else if let Some(ver) = res.server_version {
                            let target_id =
                                res.existing_entity_id.as_deref().unwrap_or(&res.entity_id);
                            self.mark_entity_clean(res.entity_type, target_id, ver)?;
                        }
                    }
                    MutationStatus::Superseded => {
                        stats.superseded += 1;
                        if let Some(rec) = &res.record {
                            self.apply_server_record_unconditional(rec)?;
                        } else if let Some(ver) = res.server_version {
                            self.mark_entity_clean(res.entity_type, &res.entity_id, ver)?;
                        }
                    }
                    MutationStatus::ConflictCopied => {
                        stats.conflicts += 1;
                        if let Some(rec) = &res.record {
                            self.apply_server_record_unconditional(rec)?;
                        } else if let Some(ver) = res.server_version {
                            self.mark_entity_clean(res.entity_type, &res.entity_id, ver)?;
                        }
                        if let Some(copy_rec) = &res.conflict_record {
                            self.apply_server_record_unconditional(copy_rec)?;
                        }
                    }
                    MutationStatus::Rejected => {
                        if res.error_code.as_deref() == Some("quota_exceeded") {
                            stats.quota_rejected += 1;
                        }
                        let err_code = res.error_code.as_deref().unwrap_or("rejected");
                        self.mark_entity_error(res.entity_type, &res.entity_id, err_code)?;
                    }
                }
            }
            Ok(stats)
        })
    }

    pub fn cloud_apply_pulled_records(
        &self,
        records: &[SyncRecord],
    ) -> Result<CloudSyncApplyStats, String> {
        self.with_savepoint("sp_cloud_apply_pulled_records", || {
            let mut stats = CloudSyncApplyStats::default();
            for rec in records {
                if self.is_entity_dirty(rec.entity_type, &rec.entity_id)? {
                    stats.skipped_dirty += 1;
                    continue;
                }
                match self.apply_server_record_unconditional(rec) {
                    Ok(()) => stats.applied += 1,
                    // One unparseable PGN must not roll back the whole pull batch.
                    Err(e) if e.contains("pgn_parse_failed") => {
                        stats.skipped_dirty += 1;
                    }
                    Err(e) => return Err(e),
                }
            }
            Ok(stats)
        })
    }

    fn is_entity_dirty(&self, entity_type: EntityType, entity_id: &str) -> Result<bool, String> {
        let sql = match entity_type {
            EntityType::Game => "SELECT sync_dirty FROM games WHERE uuid = ?1 LIMIT 1",
            EntityType::Folder => "SELECT sync_dirty FROM folders WHERE id = ?1 LIMIT 1",
            EntityType::Bookmark => "SELECT sync_dirty FROM bookmarks WHERE uuid = ?1 LIMIT 1",
            EntityType::MistakeCard => "SELECT sync_dirty FROM mistake_cards WHERE id = ?1 LIMIT 1",
            EntityType::Pref | EntityType::Kv => return Ok(false),
        };
        let dirty: Option<i64> = self
            .conn
            .query_row(sql, params![entity_id], |r| r.get(0))
            .optional()
            .map_err(|e| e.to_string())?;
        Ok(dirty == Some(1))
    }

    fn mark_entity_clean(
        &self,
        entity_type: EntityType,
        entity_id: &str,
        server_version: i64,
    ) -> Result<(), String> {
        let sql = match entity_type {
            EntityType::Game => {
                "UPDATE games SET server_version = ?1, sync_dirty = 0, sync_error = '' WHERE uuid = ?2"
            }
            EntityType::Folder => {
                "UPDATE folders SET server_version = ?1, sync_dirty = 0, sync_error = '' WHERE id = ?2"
            }
            EntityType::Bookmark => {
                "UPDATE bookmarks SET server_version = ?1, sync_dirty = 0, sync_error = '' WHERE uuid = ?2"
            }
            EntityType::MistakeCard => {
                "UPDATE mistake_cards SET server_version = ?1, sync_dirty = 0, sync_error = '' WHERE id = ?2"
            }
            EntityType::Pref | EntityType::Kv => return Ok(()),
        };
        self.conn
            .execute(sql, params![server_version, entity_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn mark_entity_error(
        &self,
        entity_type: EntityType,
        entity_id: &str,
        error_code: &str,
    ) -> Result<(), String> {
        let sql = match entity_type {
            EntityType::Game => "UPDATE games SET sync_dirty = 0, sync_error = ?1 WHERE uuid = ?2",
            EntityType::Folder => {
                "UPDATE folders SET sync_dirty = 0, sync_error = ?1 WHERE id = ?2"
            }
            EntityType::Bookmark => {
                "UPDATE bookmarks SET sync_dirty = 0, sync_error = ?1 WHERE uuid = ?2"
            }
            EntityType::MistakeCard => {
                "UPDATE mistake_cards SET sync_dirty = 0, sync_error = ?1 WHERE id = ?2"
            }
            EntityType::Pref | EntityType::Kv => return Ok(()),
        };
        self.conn
            .execute(sql, params![error_code, entity_id])
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn apply_server_record_unconditional(&self, rec: &SyncRecord) -> Result<(), String> {
        match rec.entity_type {
            EntityType::Folder => self.apply_server_folder(rec),
            EntityType::Game => self.apply_server_game(rec),
            EntityType::Bookmark => self.apply_server_bookmark(rec),
            EntityType::MistakeCard => self.apply_server_mistake_card(rec),
            EntityType::Pref | EntityType::Kv => Ok(()),
        }
    }

    fn apply_server_folder(&self, rec: &SyncRecord) -> Result<(), String> {
        let updated_s = to_secs(rec.client_updated_at);
        if rec.deleted {
            let rev = self.next_revision()?;
            let existing: Option<i64> = self
                .conn
                .query_row(
                    "SELECT created_at FROM folders WHERE id = ?1",
                    params![rec.entity_id],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if existing.is_some() {
                self.conn
                    .execute(
                        "UPDATE folders SET deleted_at = ?1, updated_at = ?1, revision = ?2, device_id = ?3, server_version = ?4, sync_dirty = 0, sync_error = '' WHERE id = ?5",
                        params![updated_s, rev, rec.device_id, rec.server_version, rec.entity_id],
                    )
                    .map_err(|e| e.to_string())?;
            } else {
                self.conn
                    .execute(
                        "INSERT INTO folders (id, name, created_at, updated_at, deleted_at, revision, device_id, server_version, sync_dirty, sync_error) VALUES (?1, '', ?2, ?2, ?2, ?3, ?4, ?5, 0, '')",
                        params![rec.entity_id, updated_s, rev, rec.device_id, rec.server_version],
                    )
                    .map_err(|e| e.to_string())?;
            }
            let _ = self.conn.execute(
                "DELETE FROM game_folder_links WHERE folder_id = ?1",
                params![rec.entity_id],
            );
            return Ok(());
        }

        let Some(ref payload_val) = rec.payload else {
            return Ok(());
        };
        let payload: FolderPayloadV1 =
            serde_json::from_value(payload_val.clone()).map_err(|e| e.to_string())?;
        let created_s = to_secs(payload.created_at);
        let rev = self.next_revision()?;
        self.conn
            .execute(
                r#"
                INSERT INTO folders (id, name, created_at, updated_at, deleted_at, revision, device_id, server_version, sync_dirty, sync_error)
                VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, 0, '')
                ON CONFLICT(id) DO UPDATE SET
                    name = excluded.name,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    revision = excluded.revision,
                    device_id = excluded.device_id,
                    server_version = excluded.server_version,
                    sync_dirty = 0,
                    sync_error = ''
                "#,
                params![
                    rec.entity_id,
                    payload.name,
                    created_s,
                    updated_s,
                    rev,
                    rec.device_id,
                    rec.server_version,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn apply_server_bookmark(&self, rec: &SyncRecord) -> Result<(), String> {
        let updated_s = to_secs(rec.client_updated_at);
        let rev = self.next_revision()?;
        if rec.deleted {
            self.conn
                .execute(
                    r#"
                    INSERT INTO bookmarks (uuid, entity_type, target_ref, fen, title, folder, tags_json, note, created_at, updated_at, deleted_at, revision, device_id, server_version, sync_dirty, sync_error)
                    VALUES (?1, 'position', '', '', '', '', '[]', '', ?2, ?2, ?2, ?3, ?4, ?5, 0, '')
                    ON CONFLICT(uuid) DO UPDATE SET
                        deleted_at = excluded.deleted_at,
                        updated_at = excluded.updated_at,
                        revision = excluded.revision,
                        device_id = excluded.device_id,
                        server_version = excluded.server_version,
                        sync_dirty = 0,
                        sync_error = ''
                    "#,
                    params![rec.entity_id, updated_s, rev, rec.device_id, rec.server_version],
                )
                .map_err(|e| e.to_string())?;
            return Ok(());
        }

        let Some(ref payload_val) = rec.payload else {
            return Ok(());
        };
        let payload: BookmarkPayloadV1 =
            serde_json::from_value(payload_val.clone()).map_err(|e| e.to_string())?;
        let entity_type = match payload.entity_type.as_str() {
            "game" | "position" | "opening" | "puzzle" => payload.entity_type.as_str(),
            _ => "position",
        };
        let tags_json = serde_json::to_string(&payload.tags).unwrap_or_else(|_| "[]".to_string());
        let created_s = to_secs(payload.created_at);
        self.conn
            .execute(
                r#"
                INSERT INTO bookmarks (uuid, entity_type, target_ref, fen, title, folder, tags_json, note, created_at, updated_at, deleted_at, revision, device_id, server_version, sync_dirty, sync_error)
                VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL, ?11, ?12, ?13, 0, '')
                ON CONFLICT(uuid) DO UPDATE SET
                    entity_type = excluded.entity_type,
                    target_ref = excluded.target_ref,
                    fen = excluded.fen,
                    title = excluded.title,
                    folder = excluded.folder,
                    tags_json = excluded.tags_json,
                    note = excluded.note,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    revision = excluded.revision,
                    device_id = excluded.device_id,
                    server_version = excluded.server_version,
                    sync_dirty = 0,
                    sync_error = ''
                "#,
                params![
                    rec.entity_id,
                    entity_type,
                    payload.target_ref,
                    payload.fen,
                    payload.title,
                    payload.folder,
                    tags_json,
                    payload.note,
                    created_s,
                    updated_s,
                    rev,
                    rec.device_id,
                    rec.server_version,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn apply_server_mistake_card(&self, rec: &SyncRecord) -> Result<(), String> {
        let updated_s = to_secs(rec.client_updated_at);
        let rev = self.next_revision()?;
        if rec.deleted {
            self.conn
                .execute(
                    r#"
                    INSERT INTO mistake_cards (id, payload_json, created_at, updated_at, deleted_at, revision, device_id, server_version, sync_dirty, sync_error)
                    VALUES (?1, '{}', ?2, ?2, ?2, ?3, ?4, ?5, 0, '')
                    ON CONFLICT(id) DO UPDATE SET
                        deleted_at = excluded.deleted_at,
                        updated_at = excluded.updated_at,
                        revision = excluded.revision,
                        device_id = excluded.device_id,
                        server_version = excluded.server_version,
                        sync_dirty = 0,
                        sync_error = ''
                    "#,
                    params![rec.entity_id, updated_s, rev, rec.device_id, rec.server_version],
                )
                .map_err(|e| e.to_string())?;
            return Ok(());
        }

        let Some(ref payload_val) = rec.payload else {
            return Ok(());
        };
        let payload: MistakeCardPayloadV1 =
            serde_json::from_value(payload_val.clone()).map_err(|e| e.to_string())?;
        let created_s = to_secs(payload.created_at);
        let desktop_json =
            mistake_payload_to_desktop_json(&rec.entity_id, &payload, rec.client_updated_at);
        self.conn
            .execute(
                r#"
                INSERT INTO mistake_cards (id, payload_json, created_at, updated_at, deleted_at, revision, device_id, server_version, sync_dirty, sync_error)
                VALUES (?1, ?2, ?3, ?4, NULL, ?5, ?6, ?7, 0, '')
                ON CONFLICT(id) DO UPDATE SET
                    payload_json = excluded.payload_json,
                    updated_at = excluded.updated_at,
                    deleted_at = NULL,
                    revision = excluded.revision,
                    device_id = excluded.device_id,
                    server_version = excluded.server_version,
                    sync_dirty = 0,
                    sync_error = ''
                "#,
                params![
                    rec.entity_id,
                    desktop_json,
                    created_s,
                    updated_s,
                    rev,
                    rec.device_id,
                    rec.server_version,
                ],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    fn apply_server_game(&self, rec: &SyncRecord) -> Result<(), String> {
        let updated_s = to_secs(rec.client_updated_at);
        let rev = self.next_revision()?;
        let existing_id: Option<i64> = self
            .conn
            .query_row(
                "SELECT id FROM games WHERE uuid = ?1 LIMIT 1",
                params![rec.entity_id],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if rec.deleted {
            if let Some(gid) = existing_id {
                self.conn
                    .execute(
                        "UPDATE games SET deleted_at = ?1, updated_at = ?1, revision = ?2, device_id = ?3, server_version = ?4, sync_dirty = 0, sync_error = '' WHERE id = ?5",
                        params![updated_s, rev, rec.device_id, rec.server_version, gid],
                    )
                    .map_err(|e| e.to_string())?;
                self.remove_game_positions(gid)?;
                self.remove_game_folder_links(gid)?;
            } else {
                self.conn
                    .execute(
                        r#"
                        INSERT INTO games (
                            uuid, revision, device_id, source, origin, pinned, created_at, updated_at, deleted_at,
                            red, black, event, date, result, start_fen, moves_uci, ply_count,
                            headers_json, review_json, tree_json, server_version, sync_dirty, sync_error
                        ) VALUES (?1, ?2, ?3, 'library', 'synced', 0, ?4, ?4, ?4, '', '', '', '', '*', ?5, '', 0, '{}', '', NULL, ?6, 0, '')
                        "#,
                        params![
                            rec.entity_id,
                            rev,
                            rec.device_id,
                            updated_s,
                            START_FEN,
                            rec.server_version,
                        ],
                    )
                    .map_err(|e| e.to_string())?;
            }
            return Ok(());
        }

        let Some(ref payload_val) = rec.payload else {
            return Ok(());
        };
        let g: GamePayloadV1 =
            serde_json::from_value(payload_val.clone()).map_err(|e| e.to_string())?;

        let (parsed_cols, parsed_tree_json) = match MoveTree::parse(&g.pgn) {
            Ok(tree) => {
                let cols = crate::game_from_pgn(&tree.to_game());
                let tj = if tree.has_rich_annotations() {
                    serde_json::to_string(&tree).ok()
                } else {
                    None
                };
                (cols, tj)
            }
            Err(parse_err) => {
                // Never invent an empty START_FEN shell and mark it synced — that would
                // overwrite a good local game and later push the empty shell back.
                let err_msg = format!("pgn_parse_failed: {parse_err}");
                if let Some(gid) = existing_id {
                    self.conn
                        .execute(
                            "UPDATE games SET sync_error = ?1, sync_dirty = 1, server_version = ?2, revision = ?3, device_id = ?4 WHERE id = ?5",
                            params![err_msg, rec.server_version, rev, rec.device_id, gid],
                        )
                        .map_err(|e| e.to_string())?;
                    return Ok(());
                }
                return Err(format!("cannot apply game {}: {err_msg}", rec.entity_id));
            }
        };

        let mut headers = g
            .ext
            .get("headers")
            .and_then(|v| serde_json::from_value::<BTreeMap<String, String>>(v.clone()).ok())
            .unwrap_or_default();
        for (k, v) in parsed_cols.headers {
            headers.entry(k).or_insert(v);
        }

        let event = if !parsed_cols.event.trim().is_empty() {
            parsed_cols.event
        } else {
            g.title.clone().unwrap_or_default()
        };
        if let Some(ref title) = g.title {
            if title.ends_with("（冲突副本）") {
                headers.insert("Event".to_string(), title.clone());
            }
        }
        let effective_event = g
            .title
            .as_deref()
            .filter(|t| t.ends_with("（冲突副本）"))
            .map(ToString::to_string)
            .unwrap_or(event);

        if g.folder_ids.is_empty() {
            headers.remove("X-XiangqiX-Folders");
        } else {
            headers.insert(
                "X-XiangqiX-Folders".to_string(),
                serde_json::to_string(&g.folder_ids).unwrap_or_else(|_| "[]".to_string()),
            );
        }
        if g.tags.is_empty() {
            headers.remove("X-XiangqiX-Tags");
        } else {
            headers.insert(
                "X-XiangqiX-Tags".to_string(),
                serde_json::to_string(&g.tags).unwrap_or_else(|_| "[]".to_string()),
            );
        }
        if let Some(ref co) = g.conflict_of {
            headers.insert("X-XiangqiX-ConflictOf".to_string(), co.clone());
        }

        let headers = merge_column_headers(
            headers,
            &parsed_cols.red,
            &parsed_cols.black,
            &effective_event,
            &parsed_cols.date,
            &parsed_cols.result,
            &parsed_cols.start_fen,
        );
        let headers_json = headers_to_json(&headers);

        let tree_json_opt = g
            .ext
            .get("treeJson")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
            .or(parsed_tree_json);

        let review_json = g
            .review
            .as_ref()
            .and_then(|v| serde_json::to_string(v).ok())
            .unwrap_or_default();

        let origin = g
            .ext
            .get("origin")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
            .unwrap_or_else(|| {
                if g.source == "library" || g.source.is_empty() {
                    "synced".to_string()
                } else {
                    g.source.clone()
                }
            });

        let created_s = to_secs(g.created_at);
        let gid = if let Some(existing) = existing_id {
            self.conn
                .execute(
                    r#"
                    UPDATE games SET
                        source = 'library', origin = ?1, pinned = ?2, updated_at = ?3, deleted_at = NULL,
                        revision = ?4, device_id = ?5, red = ?6, black = ?7, event = ?8, date = ?9,
                        result = ?10, start_fen = ?11, moves_uci = ?12, ply_count = ?13,
                        headers_json = ?14, review_json = CASE WHEN ?15 != '' THEN ?15 ELSE review_json END,
                        tree_json = ?16, server_version = ?17, sync_dirty = 0, sync_error = ''
                    WHERE id = ?18
                    "#,
                    params![
                        origin,
                        if g.pinned { 1 } else { 0 },
                        updated_s,
                        rev,
                        rec.device_id,
                        parsed_cols.red,
                        parsed_cols.black,
                        effective_event,
                        parsed_cols.date,
                        parsed_cols.result,
                        parsed_cols.start_fen,
                        parsed_cols.moves_uci,
                        parsed_cols.ply_count,
                        headers_json,
                        review_json,
                        tree_json_opt,
                        rec.server_version,
                        existing,
                    ],
                )
                .map_err(|e| e.to_string())?;
            existing
        } else {
            self.conn
                .execute(
                    r#"
                    INSERT INTO games (
                        uuid, revision, device_id, source, origin, pinned, created_at, updated_at, deleted_at,
                        red, black, event, date, result, start_fen, moves_uci, ply_count,
                        headers_json, review_json, tree_json, server_version, sync_dirty, sync_error
                    ) VALUES (?1, ?2, ?3, 'library', ?4, ?5, ?6, ?7, NULL, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, 0, '')
                    "#,
                    params![
                        rec.entity_id,
                        rev,
                        rec.device_id,
                        origin,
                        if g.pinned { 1 } else { 0 },
                        created_s,
                        updated_s,
                        parsed_cols.red,
                        parsed_cols.black,
                        effective_event,
                        parsed_cols.date,
                        parsed_cols.result,
                        parsed_cols.start_fen,
                        parsed_cols.moves_uci,
                        parsed_cols.ply_count,
                        headers_json,
                        review_json,
                        tree_json_opt,
                        rec.server_version,
                    ],
                )
                .map_err(|e| e.to_string())?;
            self.conn.last_insert_rowid()
        };

        self.reindex_game_positions(
            gid,
            &parsed_cols.start_fen,
            &parsed_cols.moves_uci,
            tree_json_opt.as_deref(),
            &headers_json,
        )?;
        self.sync_game_folder_links(gid, &headers_json)?;
        Ok(())
    }
}

fn build_game_payload_value(g: &DirtyGameRow) -> Result<Value, String> {
    let headers = parse_headers_json(&g.headers_json);
    let merged_headers = merge_column_headers(
        headers.clone(),
        &g.red,
        &g.black,
        &g.event,
        &g.date,
        &g.result,
        &g.start_fen,
    );

    let moves: Vec<String> = g
        .moves_uci
        .split_whitespace()
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .collect();
    let move_refs: Vec<&str> = moves.iter().map(String::as_str).collect();
    let fingerprint = game_fingerprint(&g.start_fen, &move_refs);

    let pgn = if !g.tree_json.trim().is_empty() {
        if let Ok(tree) = serde_json::from_str::<MoveTree>(&g.tree_json) {
            tree.export(PgnDialect::Iccs)
        } else {
            Game::from_moves(moves, Some(g.result.clone()), merged_headers.clone()).export()
        }
    } else {
        Game::from_moves(moves, Some(g.result.clone()), merged_headers.clone()).export()
    };

    let title = if !g.event.trim().is_empty() {
        Some(g.event.trim().to_string())
    } else if !g.red.trim().is_empty() || !g.black.trim().is_empty() {
        let r = if g.red.trim().is_empty() {
            "?"
        } else {
            g.red.trim()
        };
        let b = if g.black.trim().is_empty() {
            "?"
        } else {
            g.black.trim()
        };
        Some(format!("{r} vs {b}"))
    } else {
        None
    };

    let folder_ids = headers
        .get("X-XiangqiX-Folders")
        .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
        .unwrap_or_default();
    let tags = headers
        .get("X-XiangqiX-Tags")
        .and_then(|s| serde_json::from_str::<Vec<String>>(s).ok())
        .unwrap_or_default();
    let conflict_of = headers.get("X-XiangqiX-ConflictOf").cloned();

    let review = if !g.review_json.trim().is_empty() {
        serde_json::from_str::<Value>(&g.review_json).ok()
    } else {
        None
    };

    let mut ext = BTreeMap::new();
    if !g.tree_json.trim().is_empty() {
        ext.insert("treeJson".to_string(), Value::String(g.tree_json.clone()));
    }
    if !g.origin.trim().is_empty() && g.origin != "synced" {
        ext.insert("origin".to_string(), Value::String(g.origin.clone()));
    }
    if !headers.is_empty() {
        if let Ok(hv) = serde_json::to_value(&headers) {
            ext.insert("headers".to_string(), hv);
        }
    }

    let payload = GamePayloadV1 {
        pgn,
        fingerprint,
        title,
        source: "library".to_string(),
        pinned: g.pinned,
        folder_ids,
        tags,
        created_at: to_ms(g.created_at),
        review,
        conflict_of,
        ext,
    };

    serde_json::to_value(payload).map_err(|e| e.to_string())
}

fn build_mistake_payload_value(payload_json: &str, created_at: i64) -> Result<Value, String> {
    let raw: Value = serde_json::from_str(payload_json).unwrap_or_else(|_| json!({}));
    let source_game_id = raw
        .get("sourceGameId")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let source_label = raw
        .get("sourceLabel")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let fen = raw
        .get("fen")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(START_FEN)
        .to_string();
    let bad_move_uci = mistake_move_uci(&raw, "wrongMove", "badMoveUci").ok_or_else(|| {
        "mistake card missing or invalid wrongMove/badMoveUci; refusing a0a0 placeholder"
            .to_string()
    })?;
    let best_move_uci = mistake_move_uci(&raw, "bestMove", "bestMoveUci").ok_or_else(|| {
        "mistake card missing or invalid bestMove/bestMoveUci; refusing a0a0 placeholder"
            .to_string()
    })?;
    let bad_move_notation = raw
        .get("wrongMove")
        .and_then(|m| m.get("notation"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let best_move_notation = raw
        .get("bestMove")
        .and_then(|m| m.get("notation"))
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let loss_cp = raw.get("scoreDrop").and_then(|v| v.as_i64()).unwrap_or(0) as i32;
    let quality = raw
        .get("quality")
        .and_then(|v| v.as_str())
        .unwrap_or("缓")
        .to_string();
    let opening_tag = raw
        .get("openingTag")
        .and_then(|v| v.as_str())
        .unwrap_or("")
        .to_string();
    let comment = raw
        .get("comment")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let created_ms = parse_iso_or_ms(raw.get("createdAt")).unwrap_or_else(|| to_ms(created_at));
    let review_count = raw.get("reviewCount").and_then(|v| v.as_u64()).unwrap_or(0) as u32;
    let mastered = raw
        .get("mastered")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let last_reviewed_at = parse_iso_or_ms(raw.get("lastReviewedAt"));
    // Preserve SRS fields when present; do not invent 0/3 from mastered alone.
    let review_box = raw
        .get("reviewBox")
        .and_then(|v| v.as_u64())
        .map(|n| n.min(u64::from(u8::MAX)) as u8)
        .unwrap_or(if mastered { 3 } else { 0 });
    let next_review_at = parse_iso_or_ms(raw.get("nextReviewAt"));

    let mut extra = BTreeMap::new();
    if raw.is_object() {
        extra.insert("desktopCard".to_string(), raw);
    }

    let card = MistakeCardPayloadV1 {
        source_game_id,
        source_label,
        fen,
        bad_move_uci,
        bad_move_notation,
        best_move_uci,
        best_move_notation,
        loss_cp,
        quality,
        opening_tag,
        comment,
        created_at: created_ms,
        review: MistakeReviewState {
            count: review_count,
            review_box,
            mastered,
            last_reviewed_at,
            next_review_at,
        },
        extra,
    };
    serde_json::to_value(card).map_err(|e| e.to_string())
}

fn mistake_payload_to_desktop_json(
    entity_id: &str,
    card: &MistakeCardPayloadV1,
    updated_ms: i64,
) -> String {
    if let Some(desktop) = card.extra.get("desktopCard").and_then(|v| v.as_object()) {
        let mut obj = desktop.clone();
        obj.insert("id".to_string(), Value::String(entity_id.to_string()));
        obj.insert(
            "reviewCount".to_string(),
            Value::Number(card.review.count.into()),
        );
        obj.insert(
            "reviewBox".to_string(),
            Value::Number(u64::from(card.review.review_box).into()),
        );
        obj.insert("mastered".to_string(), Value::Bool(card.review.mastered));
        if let Some(last_ms) = card.review.last_reviewed_at {
            obj.insert(
                "lastReviewedAt".to_string(),
                Value::String(millis_to_iso(last_ms)),
            );
        } else {
            obj.remove("lastReviewedAt");
        }
        if let Some(next_ms) = card.review.next_review_at {
            obj.insert(
                "nextReviewAt".to_string(),
                Value::String(millis_to_iso(next_ms)),
            );
        } else {
            obj.remove("nextReviewAt");
        }
        obj.insert(
            "updatedAt".to_string(),
            Value::String(millis_to_iso(updated_ms)),
        );
        if let Some(ref c) = card.comment {
            obj.insert("comment".to_string(), Value::String(c.clone()));
        }
        return serde_json::to_string(&Value::Object(obj)).unwrap_or_else(|_| "{}".to_string());
    }

    let (wrong_from, wrong_to) = uci_to_coords_pair(&card.bad_move_uci)
        .unwrap_or_else(|| (json!({"row":0,"col":0}), json!({"row":0,"col":0})));
    let (best_from, best_to) = uci_to_coords_pair(&card.best_move_uci)
        .unwrap_or_else(|| (json!({"row":0,"col":0}), json!({"row":0,"col":0})));
    let quality = if card.quality == "败" { "败" } else { "缓" };

    let obj = json!({
        "id": entity_id,
        "sourceGameId": card.source_game_id,
        "sourceLabel": card.source_label,
        "fen": card.fen,
        "wrongMove": {
            "from": wrong_from,
            "to": wrong_to,
            "notation": card.bad_move_notation,
        },
        "bestMove": {
            "from": best_from,
            "to": best_to,
            "notation": card.best_move_notation,
        },
        "quality": quality,
        "scoreDrop": card.loss_cp,
        "openingTag": card.opening_tag,
        "comment": card.comment,
        "reviewCount": card.review.count,
        "reviewBox": card.review.review_box,
        "mastered": card.review.mastered,
        "lastReviewedAt": card.review.last_reviewed_at.map(millis_to_iso),
        "nextReviewAt": card.review.next_review_at.map(millis_to_iso),
        "createdAt": millis_to_iso(card.created_at),
        "updatedAt": millis_to_iso(updated_ms),
        "deletedAt": null,
    });
    serde_json::to_string(&obj).unwrap_or_else(|_| "{}".to_string())
}

#[derive(Clone, Debug, Default)]
pub struct CloudPackGameInput {
    pub pgn: String,
    pub title: String,
    pub red_player: String,
    pub black_player: String,
    pub event: String,
    pub game_date: String,
    pub result: String,
    pub opening_tag: String,
    pub tags: Vec<String>,
}

#[derive(Clone, Debug, Default, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudPackImportSummary {
    pub folder_id: String,
    pub imported: usize,
    pub skipped_duplicates: usize,
}

impl StorageDb {
    /// Imports official cloud curated pack games into a dedicated custom folder (`pack:{slug}`),
    /// deduplicating against existing active library games via `game_fingerprint`.
    pub fn import_cloud_pack_games(
        &self,
        pack_slug: &str,
        pack_title: &str,
        pack_version: i64,
        pack_tags: &[String],
        games: &[CloudPackGameInput],
    ) -> Result<CloudPackImportSummary, String> {
        let slug = pack_slug.trim();
        let title = pack_title.trim();
        if slug.is_empty() || title.is_empty() {
            return Err("云端谱包 slug 与标题不能为空".into());
        }

        let folder_id = format!("pack:{slug}");
        let folder_name = format!("云谱 · {title}");
        self.upsert_folder(&folder_id, &folder_name)?;
        self.conn
            .execute(
                "UPDATE folders SET sync_dirty = 0, sync_error = '' WHERE id = ?1",
                params![&folder_id],
            )
            .map_err(|e| e.to_string())?;

        self.with_savepoint("sp_import_cloud_pack", || {
            let device_id = self.ensure_device_id()?;
            let mut existing_fps: HashSet<String> = HashSet::new();
            {
                let mut stmt = self
                    .conn
                    .prepare(
                        "SELECT start_fen, moves_uci FROM games WHERE source = 'library' AND deleted_at IS NULL",
                    )
                    .map_err(|e| e.to_string())?;
                let rows = stmt
                    .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))
                    .map_err(|e| e.to_string())?;
                for row in rows {
                    let (fen, uci) = row.map_err(|e| e.to_string())?;
                    let mv_refs: Vec<&str> = uci.split_whitespace().collect();
                    existing_fps.insert(game_fingerprint(&fen, &mv_refs));
                }
            }

            let mut imported = 0usize;
            let mut skipped_duplicates = 0usize;

            for item in games {
                let trees = match MoveTree::parse_multi(&item.pgn) {
                    Ok(t) if !t.is_empty() => t,
                    _ => continue,
                };
                for tree in &trees {
                    let g = tree.to_game();
                    let cols = game_from_pgn(&g);
                    if cols.ply_count == 0 {
                        continue;
                    }
                    let mv_refs: Vec<&str> = cols.moves_uci.split_whitespace().collect();
                    let fp = game_fingerprint(&cols.start_fen, &mv_refs);
                    if existing_fps.contains(&fp) {
                        skipped_duplicates += 1;
                        continue;
                    }

                    let red = if !cols.red.trim().is_empty() {
                        cols.red
                    } else if !item.red_player.trim().is_empty() {
                        item.red_player.trim().to_string()
                    } else {
                        "红方".to_string()
                    };
                    let black = if !cols.black.trim().is_empty() {
                        cols.black
                    } else if !item.black_player.trim().is_empty() {
                        item.black_player.trim().to_string()
                    } else {
                        "黑方".to_string()
                    };
                    let event = if !cols.event.trim().is_empty() && cols.event.trim() != "?" {
                        cols.event
                    } else if !item.event.trim().is_empty() {
                        item.event.trim().to_string()
                    } else {
                        item.title.trim().to_string()
                    };
                    let date = if !cols.date.trim().is_empty() {
                        cols.date
                    } else if !item.game_date.trim().is_empty() {
                        item.game_date.trim().to_string()
                    } else {
                        String::new()
                    };
                    let result = if !cols.result.trim().is_empty() && cols.result.trim() != "*" {
                        cols.result
                    } else if !item.result.trim().is_empty() {
                        item.result.trim().to_string()
                    } else {
                        "*".to_string()
                    };

                    let mut headers = merge_column_headers(
                        cols.headers,
                        &red,
                        &black,
                        &event,
                        &date,
                        &result,
                        &cols.start_fen,
                    );
                    if !item.opening_tag.trim().is_empty() && !headers.contains_key("Opening") {
                        headers.insert("Opening".to_string(), item.opening_tag.trim().to_string());
                    }
                    headers.insert(
                        "X-XiangqiX-Folders".to_string(),
                        serde_json::to_string(&vec![folder_id.clone()])
                            .unwrap_or_else(|_| "[]".to_string()),
                    );

                    let mut merged_tags: Vec<String> = vec!["云端精选".to_string()];
                    for t in pack_tags.iter().chain(item.tags.iter()) {
                        let clean = t.trim();
                        if !clean.is_empty() && !merged_tags.iter().any(|x| x == clean) {
                            merged_tags.push(clean.to_string());
                        }
                    }
                    headers.insert(
                        "X-XiangqiX-Tags".to_string(),
                        serde_json::to_string(&merged_tags).unwrap_or_else(|_| "[]".to_string()),
                    );

                    let headers_json = headers_to_json(&headers);
                    let tree_json_owned = if tree.has_rich_annotations() {
                        Some(serde_json::to_string(tree).map_err(|e| e.to_string())?)
                    } else {
                        None
                    };
                    let uuid = generate_uuid_v4(&self.conn)?;
                    let rev = self.next_revision()?;
                    let game_id = self.insert_game_row(&NewGameRow {
                        uuid: &uuid,
                        revision: rev,
                        device_id: &device_id,
                        source: "library",
                        origin: "cloud_pack",
                        pinned: false,
                        red: &red,
                        black: &black,
                        event: &event,
                        date: &date,
                        result: &result,
                        start_fen: &cols.start_fen,
                        moves_uci: &cols.moves_uci,
                        ply_count: cols.ply_count,
                        headers_json: &headers_json,
                        review_json: "",
                        tree_json: tree_json_owned.as_deref(),
                    })?;
                    self.conn
                        .execute(
                            "UPDATE games SET sync_dirty = 0, sync_error = '' WHERE id = ?1",
                            params![game_id],
                        )
                        .map_err(|e| e.to_string())?;
                    existing_fps.insert(fp);
                    imported += 1;
                }
            }

            self.set_sync_meta(
                &format!("content.pack_ver.{slug}"),
                &pack_version.to_string(),
            )?;

            Ok(CloudPackImportSummary {
                folder_id,
                imported,
                skipped_duplicates,
            })
        })
    }
}

#[cfg(test)]
mod content_pack_tests {
    use super::*;
    use crate::GameUpsert;

    #[test]
    fn apply_server_game_preserves_local_moves_on_pgn_parse_failure() {
        let db = StorageDb::open_in_memory().unwrap();
        let uuid = "game-local-keep-moves";
        let local = db
            .upsert_game(GameUpsert {
                id: None,
                uuid: Some(uuid.into()),
                source: "library".into(),
                origin: "user".into(),
                pinned: Some(false),
                red: Some("红方".into()),
                black: Some("黑方".into()),
                event: Some("本地好谱".into()),
                date: None,
                result: Some("*".into()),
                start_fen: None,
                moves_uci: vec!["h2e2".into(), "h9g7".into(), "h0g2".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();
        assert_eq!(local.ply_count, 3);
        assert_eq!(local.moves_uci, "h2e2 h9g7 h0g2");

        // Clear dirty so pull path will attempt to apply the server record.
        db.conn
            .execute(
                "UPDATE games SET sync_dirty = 0, sync_error = '' WHERE uuid = ?1",
                params![uuid],
            )
            .unwrap();

        let bad_payload = GamePayloadV1 {
            pgn: "[Event \"Bad\"]\n[Result \"*\"]\n\n1. notamove atall *\n".into(),
            fingerprint: "deadbeefdeadbeefdeadbeefdeadbeef".into(),
            title: Some("坏谱覆盖".into()),
            source: "library".into(),
            pinned: false,
            folder_ids: vec![],
            tags: vec![],
            created_at: 1_700_000_000_000,
            review: None,
            conflict_of: None,
            ext: BTreeMap::new(),
        };
        let rec = SyncRecord {
            entity_type: EntityType::Game,
            entity_id: uuid.into(),
            server_version: 9,
            schema_version: 1,
            deleted: false,
            client_updated_at: 1_700_000_100_000,
            device_id: "server".into(),
            payload: Some(serde_json::to_value(&bad_payload).unwrap()),
            payload_hash: None,
            payload_bytes: 0,
            fingerprint: Some(bad_payload.fingerprint.clone()),
        };

        db.apply_server_game(&rec).unwrap();

        let (moves, ply, dirty, err, ver): (String, i64, i64, String, i64) = db
            .conn
            .query_row(
                "SELECT moves_uci, ply_count, sync_dirty, sync_error, server_version FROM games WHERE uuid = ?1",
                params![uuid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?)),
            )
            .unwrap();
        assert_eq!(moves, "h2e2 h9g7 h0g2");
        assert_eq!(ply, 3);
        assert_eq!(dirty, 1);
        assert!(
            err.contains("pgn_parse_failed"),
            "expected pgn_parse_failed sync_error, got {err}"
        );
        assert_eq!(ver, 9);
    }

    #[test]
    fn import_cloud_pack_games_is_idempotent_and_links_folder() {
        let db = StorageDb::open_in_memory().unwrap();
        let games = vec![CloudPackGameInput {
            pgn: "[Event \"橘中秘顺炮\"]\n[Red \"橘中秘\"]\n[Black \"古谱\"]\n[Result \"1-0\"]\n\n1. h2e2 h9g7 2. h0g2 1-0".into(),
            title: "橘中秘顺炮".into(),
            red_player: "橘中秘".into(),
            black_player: "古谱".into(),
            event: "《橘中秘》".into(),
            game_date: "1632-01-01".into(),
            result: "1-0".into(),
            opening_tag: "顺炮".into(),
            tags: vec!["顺炮".into()],
        }];

        let first = db
            .import_cloud_pack_games("ancient-vol1", "古谱精编", 1, &["古谱".into()], &games)
            .unwrap();
        assert_eq!(first.folder_id, "pack:ancient-vol1");
        assert_eq!(first.imported, 1);
        assert_eq!(first.skipped_duplicates, 0);
        assert_eq!(
            db.get_sync_meta("content.pack_ver.ancient-vol1")
                .unwrap()
                .as_deref(),
            Some("1")
        );

        let folders = db.list_folders().unwrap();
        assert!(folders.iter().any(|f| f.id == "pack:ancient-vol1"));

        let second = db
            .import_cloud_pack_games("ancient-vol1", "古谱精编", 2, &["古谱".into()], &games)
            .unwrap();
        assert_eq!(second.imported, 0);
        assert_eq!(second.skipped_duplicates, 1);
        // Cloud pack folders/games are shared catalog cache, not personal synced records.
        assert_eq!(db.cloud_count_local_library_games().unwrap(), 0);
        assert_eq!(db.cloud_count_dirty().unwrap(), 0);
        assert!(db.cloud_collect_dirty_mutations(50).unwrap().is_empty());
    }

    #[test]
    fn cloud_mark_all_dirty_and_account_switch_skip_cloud_packs() {
        let db = StorageDb::open_in_memory().unwrap();
        let pack_games = vec![CloudPackGameInput {
            pgn: "[Event \"橘中秘顺炮\"]\n[Red \"橘中秘\"]\n[Black \"古谱\"]\n[Result \"1-0\"]\n\n1. h2e2 h9g7 2. h0g2 1-0".into(),
            title: "橘中秘顺炮".into(),
            red_player: "橘中秘".into(),
            black_player: "古谱".into(),
            event: "《橘中秘》".into(),
            game_date: "1632-01-01".into(),
            result: "1-0".into(),
            opening_tag: "顺炮".into(),
            tags: vec!["顺炮".into()],
        }];
        db.import_cloud_pack_games("ancient-vol1", "古谱精编", 1, &["古谱".into()], &pack_games)
            .unwrap();

        db.upsert_folder("user-folder-1", "我的自建专题").unwrap();
        let user_game = db
            .upsert_game(GameUpsert {
                id: None,
                uuid: Some("user-game-1".into()),
                source: "library".into(),
                origin: "user".into(),
                pinned: Some(false),
                red: Some("红方".into()),
                black: Some("黑方".into()),
                event: Some("个人复盘".into()),
                date: None,
                result: Some("*".into()),
                start_fen: None,
                moves_uci: vec!["b2e2".into(), "h9g7".into()],
                headers: None,
                review_json: None,
                tree_json: None,
            })
            .unwrap();

        db.cloud_mark_all_dirty().unwrap();
        db.cloud_prepare_account_switch(true).unwrap();

        assert_eq!(db.cloud_count_local_library_games().unwrap(), 1);
        assert_eq!(db.cloud_count_dirty().unwrap(), 2);

        let muts = db.cloud_collect_dirty_mutations(50).unwrap();
        assert_eq!(muts.len(), 2);
        assert!(muts
            .iter()
            .any(|m| m.entity_type == EntityType::Folder && m.entity_id == "user-folder-1"));
        assert!(muts
            .iter()
            .any(|m| m.entity_type == EntityType::Game && m.entity_id == user_game.uuid));
        assert!(!muts.iter().any(|m| m.entity_id.starts_with("pack:")));
    }
}
