import 'dart:convert';

import 'package:shared_preferences/shared_preferences.dart';

const int maxHistoryItems = 50;
const _kHistoryKey = 'xiangqix_fen_history';
const _kBookmarksKey = 'xiangqix_bookmarks_v1';

class MobileBookmark {
  const MobileBookmark({
    required this.uuid,
    required this.entityType,
    required this.targetRef,
    required this.fen,
    required this.title,
    required this.updatedAt,
  });

  final String uuid;
  final String entityType; // 'game' | 'position' | 'opening' | 'puzzle'
  final String targetRef;
  final String fen;
  final String title;
  final int updatedAt;

  Map<String, dynamic> toJson() => <String, dynamic>{
        'uuid': uuid,
        'entityType': entityType,
        'targetRef': targetRef,
        'fen': fen,
        'title': title,
        'updatedAt': updatedAt,
      };

  static MobileBookmark? fromJson(Map<String, dynamic> json) {
    final fen = json['fen'] as String?;
    final uuid = json['uuid'] as String?;
    if (fen == null || uuid == null || fen.isEmpty) return null;
    return MobileBookmark(
      uuid: uuid,
      entityType: json['entityType'] as String? ?? 'position',
      targetRef: json['targetRef'] as String? ?? fen,
      fen: fen,
      title: json['title'] as String? ?? '收藏局面',
      updatedAt: (json['updatedAt'] as num?)?.toInt() ?? 0,
    );
  }
}

Future<List<String>> loadHistory() async {
  final prefs = await SharedPreferences.getInstance();
  return prefs.getStringList(_kHistoryKey) ?? <String>[];
}

Future<void> saveHistory(List<String> items) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setStringList(
    _kHistoryKey,
    items.take(maxHistoryItems).toList(),
  );
}

Future<List<MobileBookmark>> loadBookmarks() async {
  final prefs = await SharedPreferences.getInstance();
  final rawList = prefs.getStringList(_kBookmarksKey) ?? const <String>[];
  final out = <MobileBookmark>[];
  for (final raw in rawList) {
    try {
      final decoded = jsonDecode(raw);
      if (decoded is Map<String, dynamic>) {
        final bm = MobileBookmark.fromJson(decoded);
        if (bm != null) out.add(bm);
      }
    } catch (_) {
      // Skip malformed entry gracefully.
    }
  }
  return out;
}

Future<List<MobileBookmark>> togglePositionBookmark(
  String fen, {
  String title = '移动端收藏局面',
}) async {
  final existing = await loadBookmarks();
  final idx = existing.indexWhere((b) => b.fen == fen);
  final next = List<MobileBookmark>.from(existing);
  if (idx >= 0) {
    next.removeAt(idx);
  } else {
    final now = DateTime.now().millisecondsSinceEpoch ~/ 1000;
    next.insert(
      0,
      MobileBookmark(
        uuid: 'mob-$now-${fen.hashCode.toUnsigned(32)}',
        entityType: 'position',
        targetRef: fen,
        fen: fen,
        title: title,
        updatedAt: now,
      ),
    );
  }
  final trimmed = next.take(maxHistoryItems).toList();
  final prefs = await SharedPreferences.getInstance();
  await prefs.setStringList(
    _kBookmarksKey,
    trimmed.map((b) => jsonEncode(b.toJson())).toList(),
  );
  return trimmed;
}
