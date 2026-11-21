use std::fs;
use std::path::PathBuf;

use serde::Deserialize;
use xq_sync_proto::{resolve, Decision, Mutation, ResolveContext, StoredState};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct GoldenFixture {
    name: String,
    current: Option<StoredState>,
    mutation: Mutation,
    ctx: ResolveContext,
    expected: Decision,
}

#[test]
fn policy_golden_fixtures_match_exactly() {
    let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("fixtures/policy");
    let mut paths: Vec<PathBuf> = fs::read_dir(&dir)
        .expect("read fixtures/policy directory")
        .filter_map(|entry| {
            let p = entry.ok()?.path();
            if p.extension().and_then(|e| e.to_str()) == Some("json") {
                Some(p)
            } else {
                None
            }
        })
        .collect();
    paths.sort();

    assert_eq!(
        paths.len(),
        11,
        "expected exactly 11 policy golden fixtures in {}",
        dir.display()
    );

    for path in paths {
        let raw = fs::read_to_string(&path)
            .unwrap_or_else(|e| panic!("failed to read {}: {e}", path.display()));
        let fixture: GoldenFixture = serde_json::from_str(&raw)
            .unwrap_or_else(|e| panic!("failed to parse {}: {e}", path.display()));
        let actual = resolve(fixture.current.as_ref(), &fixture.mutation, &fixture.ctx)
            .unwrap_or_else(|e| {
                panic!(
                    "resolve failed for fixture '{}' ({}): {e}",
                    fixture.name,
                    path.display()
                )
            });
        assert_eq!(
            actual,
            fixture.expected,
            "mismatch on fixture '{}' ({})",
            fixture.name,
            path.display()
        );
    }
}
