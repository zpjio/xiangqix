/// Mobile lite analysis — pure Dart material/heuristic (no bundled GPLv3 engine).
/// Optional native path: load `xq_rules` via flutter_rust_bridge / prebuilt FFI later.
/// Optional UCI: point [LiteEngineConfig.uciBinary] at a user-installed Pikafish.

class LiteEngineConfig {
  const LiteEngineConfig({this.uciBinary, this.nnuePath});

  /// Absolute path to a user-provided UCI engine (not shipped in-app).
  final String? uciBinary;
  final String? nnuePath;

  bool get hasUci => uciBinary != null && uciBinary!.isNotEmpty;
}

const _pieceValue = <String, int>{
  'K': 10000,
  'k': 10000,
  'R': 900,
  'r': 900,
  'C': 450,
  'c': 450,
  'N': 400,
  'n': 400,
  'B': 200,
  'b': 200,
  'A': 200,
  'a': 200,
  'P': 100,
  'p': 100,
};

/// Parse board part of FEN into 10 ranks × files of piece chars ('.' empty).
List<List<String>> parseBoard(String fen) {
  final boardPart = fen.split(' ').first;
  final ranks = boardPart.split('/');
  final grid = <List<String>>[];
  for (final rank in ranks) {
    final row = <String>[];
    for (final unit in rank.codeUnits) {
      if (unit >= 48 && unit <= 57) {
        final n = unit - 48;
        for (var i = 0; i < n; i++) {
          row.add('.');
        }
      } else {
        row.add(String.fromCharCode(unit));
      }
    }
    while (row.length < 9) {
      row.add('.');
    }
    grid.add(row.take(9).toList());
  }
  while (grid.length < 10) {
    grid.add(List.filled(9, '.'));
  }
  return grid.take(10).toList();
}

int materialEvalCp(String fen) {
  final grid = parseBoard(fen);
  var score = 0;
  for (final row in grid) {
    for (final p in row) {
      if (p == '.') continue;
      final v = _pieceValue[p] ?? 0;
      if (p == p.toUpperCase()) {
        score += v;
      } else {
        score -= v;
      }
    }
  }
  final side = fen.split(' ').length > 1 ? fen.split(' ')[1] : 'w';
  // Report from side-to-move perspective roughly (red=w positive).
  return side == 'w' ? score : -score;
}

/// Suggest a trivial “push” of the first owned pawn-like piece found — lite only.
String suggestMove(String fen) {
  final grid = parseBoard(fen);
  final side = fen.split(' ').length > 1 ? fen.split(' ')[1] : 'w';
  final red = side == 'w';
  // Prefer cannon/rook horizontal nudge mock: find first piece of side and
  // propose a one-file slide if target empty (illegal filter is best-effort).
  for (var ri = 0; ri < 10; ri++) {
    for (var fi = 0; fi < 9; fi++) {
      final p = grid[ri][fi];
      if (p == '.') continue;
      final isRed = p == p.toUpperCase();
      if (isRed != red) continue;
      if (p.toUpperCase() == 'P') {
        final dir = red ? -1 : 1; // FEN row 0 is rank 9
        final nr = ri + dir;
        if (nr >= 0 && nr < 10 && grid[nr][fi] == '.') {
          final fromFile = String.fromCharCode(97 + fi);
          final fromRank = 9 - ri;
          final toRank = 9 - nr;
          return '$fromFile$fromRank$fromFile$toRank';
        }
      }
      if (fi + 1 < 9 && grid[ri][fi + 1] == '.') {
        final fromFile = String.fromCharCode(97 + fi);
        final toFile = String.fromCharCode(97 + fi + 1);
        final rank = 9 - ri;
        return '$fromFile$rank$toFile$rank';
      }
    }
  }
  return 'h2e2';
}

class LiteAnalysis {
  LiteAnalysis({
    required this.bestmove,
    required this.scoreCp,
    required this.source,
  });

  final String bestmove;
  final int scoreCp;
  final String source;
}

/// Short local analysis. UCI hook reserved when [config.hasUci].
Future<LiteAnalysis> analyzeLite(
  String fen, {
  LiteEngineConfig config = const LiteEngineConfig(),
}) async {
  if (config.hasUci) {
    // Process spawn is platform-specific; keep contract without bundling engines.
    return LiteAnalysis(
      bestmove: suggestMove(fen),
      scoreCp: materialEvalCp(fen),
      source: 'uci-path-reserved:${config.uciBinary}',
    );
  }
  await Future<void>.delayed(const Duration(milliseconds: 80));
  return LiteAnalysis(
    bestmove: suggestMove(fen),
    scoreCp: materialEvalCp(fen),
    source: 'dart-lite',
  );
}
