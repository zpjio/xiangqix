// Mobile lite analysis — prefers Rust `xq_ffi_mobile` via `dart:ffi` when loaded,
// falling back seamlessly to a strict legal pure-Dart Xiangqi rule generator +
// 2-ply alpha-beta tactical search (never bundles third-party GPLv3 binaries).

import 'lite_ffi_stub.dart' if (dart.library.ffi) 'lite_ffi_native.dart';

class LiteEngineConfig {
  const LiteEngineConfig({this.uciBinary, this.nnuePath});

  /// Absolute path to a user-provided UCI engine (not shipped in-app).
  final String? uciBinary;
  final String? nnuePath;

  bool get hasUci => uciBinary != null && uciBinary!.isNotEmpty;
}

const _pieceValue = <String, int>{
  'K': 0,
  'k': 0,
  'R': 900,
  'r': 900,
  'C': 450,
  'c': 450,
  'N': 400,
  'n': 400,
  'B': 200,
  'b': 200,
  'E': 200,
  'e': 200,
  'A': 200,
  'a': 200,
  'P': 100,
  'p': 100,
};

bool _isRedPiece(String p) {
  if (p == '.' || p.isEmpty) return false;
  final code = p.codeUnitAt(0);
  return code >= 65 && code <= 90;
}

bool _inPalace(bool red, int r, int c) {
  if (c < 3 || c > 5) return false;
  return red ? (r >= 7 && r <= 9) : (r >= 0 && r <= 2);
}

/// Parse board part of FEN into 10 ranks × 9 files of piece chars ('.' empty).
/// Row 0 is black back rank (FEN rank 9); row 9 is red back rank (FEN rank 0).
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

String _encodeBoard(
  List<List<String>> grid,
  bool redToMove, {
  int halfmove = 0,
  int fullmove = 1,
}) {
  final ranks = <String>[];
  for (var r = 0; r < 10; r++) {
    var empty = 0;
    final sb = StringBuffer();
    for (var c = 0; c < 9; c++) {
      final p = grid[r][c];
      if (p == '.') {
        empty++;
      } else {
        if (empty > 0) {
          sb.write(empty);
          empty = 0;
        }
        sb.write(p);
      }
    }
    if (empty > 0) sb.write(empty);
    ranks.add(sb.toString());
  }
  return '${ranks.join('/')} ${redToMove ? 'w' : 'b'} - - $halfmove $fullmove';
}

(int, int) _fenMoveCounters(String fen) {
  final parts = fen.trim().split(RegExp(r'\s+'));
  final halfmove = parts.length > 4 ? (int.tryParse(parts[4]) ?? 0) : 0;
  final fullmove = parts.length > 5 ? (int.tryParse(parts[5]) ?? 1) : 1;
  return (halfmove < 0 ? 0 : halfmove, fullmove < 1 ? 1 : fullmove);
}

bool _sideToMoveIsRed(String fen) {
  final parts = fen.trim().split(RegExp(r'\s+'));
  if (parts.length < 2) return true;
  final stm = parts[1].toLowerCase();
  return stm == 'w' || stm == 'r';
}

String _coordsToUci(int r1, int c1, int r2, int c2) {
  final f1 = String.fromCharCode(97 + c1);
  final k1 = 9 - r1;
  final f2 = String.fromCharCode(97 + c2);
  final k2 = 9 - r2;
  return '$f1$k1$f2$k2';
}

(int, int, int, int)? _parseUci(String uci) {
  if (uci.length < 4) return null;
  final c1 = uci.codeUnitAt(0) - 97;
  final rank1 = uci.codeUnitAt(1) - 48;
  final c2 = uci.codeUnitAt(2) - 97;
  final rank2 = uci.codeUnitAt(3) - 48;
  if (c1 < 0 || c1 > 8 || c2 < 0 || c2 > 8) return null;
  if (rank1 < 0 || rank1 > 9 || rank2 < 0 || rank2 > 9) return null;
  return (9 - rank1, c1, 9 - rank2, c2);
}

final class _Mv {
  const _Mv(this.r1, this.c1, this.r2, this.c2, this.isCapture);
  final int r1;
  final int c1;
  final int r2;
  final int c2;
  final bool isCapture;

  String toUci() => _coordsToUci(r1, c1, r2, c2);
}

bool _kingsFacing(List<List<String>> g) {
  int? rkRow;
  int? rkCol;
  int? bkRow;
  int? bkCol;
  for (var r = 0; r < 10; r++) {
    for (var c = 3; c <= 5; c++) {
      final p = g[r][c];
      if (p == 'K') {
        rkRow = r;
        rkCol = c;
      } else if (p == 'k') {
        bkRow = r;
        bkCol = c;
      }
    }
  }
  if (rkRow == null ||
      bkRow == null ||
      rkCol == null ||
      bkCol == null ||
      rkCol != bkCol) {
    return false;
  }
  final lo = rkRow < bkRow ? rkRow : bkRow;
  final hi = rkRow > bkRow ? rkRow : bkRow;
  for (var r = lo + 1; r < hi; r++) {
    if (g[r][rkCol] != '.') return false;
  }
  return true;
}

bool _isKingInCheck(List<List<String>> g, bool redKing) {
  final target = redKing ? 'K' : 'k';
  int? kr;
  int? kc;
  for (var r = 0; r < 10; r++) {
    for (var c = 0; c < 9; c++) {
      if (g[r][c] == target) {
        kr = r;
        kc = c;
        break;
      }
    }
    if (kr != null) break;
  }
  if (kr == null || kc == null) return false;

  // Orthogonal Rook & Cannon rays
  const dirs = [
    (-1, 0),
    (1, 0),
    (0, -1),
    (0, 1),
  ];
  final enemyRook = redKing ? 'r' : 'R';
  final enemyCannon = redKing ? 'c' : 'C';
  for (final (dr, dc) in dirs) {
    var jumped = false;
    var r = kr + dr;
    var c = kc + dc;
    while (r >= 0 && r < 10 && c >= 0 && c < 9) {
      final p = g[r][c];
      if (p != '.') {
        if (!jumped) {
          if (p == enemyRook) return true;
          jumped = true;
        } else {
          if (p == enemyCannon) return true;
          break;
        }
      }
      r += dr;
      c += dc;
    }
  }

  // Knight attacks with leg check
  final enemyKnight = redKing ? 'n' : 'N';
  const kOffsets = [
    (-2, -1),
    (-2, 1),
    (2, -1),
    (2, 1),
    (-1, -2),
    (1, -2),
    (-1, 2),
    (1, 2),
  ];
  for (final (dr, dc) in kOffsets) {
    final ar = kr + dr;
    final ac = kc + dc;
    if (ar < 0 || ar >= 10 || ac < 0 || ac >= 9) continue;
    if (g[ar][ac] != enemyKnight) continue;
    final ldr = dr.abs() == 2 ? (dr > 0 ? -1 : 1) : 0;
    final ldc = dc.abs() == 2 ? (dc > 0 ? -1 : 1) : 0;
    if (g[ar + ldr][ac + ldc] == '.') return true;
  }

  // Pawn attacks
  final enemyPawn = redKing ? 'p' : 'P';
  final pawnFromRow = redKing ? kr - 1 : kr + 1;
  if (pawnFromRow >= 0 && pawnFromRow < 10 && g[pawnFromRow][kc] == enemyPawn) {
    return true;
  }
  if (kc - 1 >= 0 && g[kr][kc - 1] == enemyPawn) return true;
  if (kc + 1 < 9 && g[kr][kc + 1] == enemyPawn) return true;

  return false;
}

List<_Mv> _legalMovesOnGrid(List<List<String>> g, bool redToMove) {
  final moves = <_Mv>[];

  void addIfLegal(int r1, int c1, int r2, int c2) {
    if (r2 < 0 || r2 >= 10 || c2 < 0 || c2 >= 9) return;
    final dst = g[r2][c2];
    if (dst != '.' && _isRedPiece(dst) == redToMove) return;
    final src = g[r1][c1];
    g[r1][c1] = '.';
    g[r2][c2] = src;
    final ok = !_kingsFacing(g) && !_isKingInCheck(g, redToMove);
    g[r1][c1] = src;
    g[r2][c2] = dst;
    if (ok) {
      moves.add(_Mv(r1, c1, r2, c2, dst != '.'));
    }
  }

  for (var r = 0; r < 10; r++) {
    for (var c = 0; c < 9; c++) {
      final p = g[r][c];
      if (p == '.' || _isRedPiece(p) != redToMove) continue;
      final up = p.toUpperCase();
      switch (up) {
        case 'K':
          for (final (dr, dc) in const [(-1, 0), (1, 0), (0, -1), (0, 1)]) {
            if (_inPalace(redToMove, r + dr, c + dc)) {
              addIfLegal(r, c, r + dr, c + dc);
            }
          }
          break;
        case 'A':
          for (final (dr, dc) in const [(-1, -1), (-1, 1), (1, -1), (1, 1)]) {
            if (_inPalace(redToMove, r + dr, c + dc)) {
              addIfLegal(r, c, r + dr, c + dc);
            }
          }
          break;
        case 'B':
        case 'E':
          for (final (dr, dc) in const [(-2, -2), (-2, 2), (2, -2), (2, 2)]) {
            final nr = r + dr;
            final nc = c + dc;
            if (nr < 0 || nr >= 10 || nc < 0 || nc >= 9) continue;
            if (redToMove ? nr < 5 : nr > 4) continue;
            if (g[r + dr ~/ 2][c + dc ~/ 2] == '.') {
              addIfLegal(r, c, nr, nc);
            }
          }
          break;
        case 'N':
          const jumps = [
            ((-1, 0), [(-2, -1), (-2, 1)]),
            ((1, 0), [(2, -1), (2, 1)]),
            ((0, -1), [(-1, -2), (1, -2)]),
            ((0, 1), [(-1, 2), (1, 2)]),
          ];
          for (final ((br, bc), dests) in jumps) {
            final lr = r + br;
            final lc = c + bc;
            if (lr < 0 || lr >= 10 || lc < 0 || lc >= 9) continue;
            if (g[lr][lc] != '.') continue;
            for (final (dr, dc) in dests) {
              addIfLegal(r, c, r + dr, c + dc);
            }
          }
          break;
        case 'R':
        case 'C':
          final isCannon = up == 'C';
          for (final (dr, dc) in const [(-1, 0), (1, 0), (0, -1), (0, 1)]) {
            var jumped = false;
            var nr = r + dr;
            var nc = c + dc;
            while (nr >= 0 && nr < 10 && nc >= 0 && nc < 9) {
              final target = g[nr][nc];
              if (target == '.') {
                if (!isCannon || !jumped) addIfLegal(r, c, nr, nc);
              } else {
                if (!isCannon) {
                  addIfLegal(r, c, nr, nc);
                  break;
                } else if (!jumped) {
                  jumped = true;
                } else {
                  addIfLegal(r, c, nr, nc);
                  break;
                }
              }
              nr += dr;
              nc += dc;
            }
          }
          break;
        case 'P':
          final fwd = redToMove ? -1 : 1;
          addIfLegal(r, c, r + fwd, c);
          final crossed = redToMove ? r <= 4 : r >= 5;
          if (crossed) {
            addIfLegal(r, c, r, c - 1);
            addIfLegal(r, c, r, c + 1);
          }
          break;
      }
    }
  }
  return moves;
}

int _evaluateGrid(List<List<String>> g, bool redPerspective) {
  var redMinusBlack = 0;
  for (var r = 0; r < 10; r++) {
    for (var c = 0; c < 9; c++) {
      final p = g[r][c];
      if (p == '.') continue;
      final isRed = _isRedPiece(p);
      var v = _pieceValue[p] ?? 0;
      if (p.toUpperCase() == 'P') {
        final crossed = isRed ? r <= 4 : r >= 5;
        if (crossed) v += 100;
      } else if (p.toUpperCase() == 'C' && c == 4) {
        v += 15;
      }
      if (isRed) {
        redMinusBlack += v;
      } else {
        redMinusBlack -= v;
      }
    }
  }
  return redPerspective ? redMinusBlack : -redMinusBlack;
}

int _negamax(
  List<List<String>> g,
  bool redToMove,
  int depth,
  int alpha,
  int beta,
) {
  final moves = _legalMovesOnGrid(g, redToMove);
  if (moves.isEmpty) {
    return _isKingInCheck(g, redToMove) ? -20000 - depth : 0;
  }
  if (depth <= 0) {
    return _evaluateGrid(g, redToMove);
  }
  moves.sort((a, b) => (b.isCapture ? 1 : 0).compareTo(a.isCapture ? 1 : 0));
  var best = -1000000;
  for (final mv in moves) {
    final dst = g[mv.r2][mv.c2];
    final src = g[mv.r1][mv.c1];
    g[mv.r1][mv.c1] = '.';
    g[mv.r2][mv.c2] = src;
    final sc = -_negamax(g, !redToMove, depth - 1, -beta, -alpha);
    g[mv.r1][mv.c1] = src;
    g[mv.r2][mv.c2] = dst;
    if (sc > best) best = sc;
    if (best > alpha) alpha = best;
    if (alpha >= beta) break;
  }
  return best;
}

List<String> legalMovesUci(String fen) {
  final ffiMoves = LiteFfiBridge.legalMoves(fen);
  if (ffiMoves != null) return ffiMoves;
  final g = parseBoard(fen);
  final red = _sideToMoveIsRed(fen);
  return _legalMovesOnGrid(g, red).map((m) => m.toUci()).toList();
}

String? applyMoveUci(String fen, String uci) {
  final ffiRes = LiteFfiBridge.applyMove(fen, uci);
  if (ffiRes != null) return ffiRes.fen;
  final coords = _parseUci(uci.trim());
  if (coords == null) return null;
  final (r1, c1, r2, c2) = coords;
  final g = parseBoard(fen);
  final red = _sideToMoveIsRed(fen);
  final legal = _legalMovesOnGrid(g, red);
  final matched = legal.any(
    (m) => m.r1 == r1 && m.c1 == c1 && m.r2 == r2 && m.c2 == c2,
  );
  if (!matched) return null;
  final isCapture = g[r2][c2] != '.';
  final (halfmove, fullmove) = _fenMoveCounters(fen);
  final nextHalfmove = isCapture ? 0 : halfmove + 1;
  final nextFullmove = red ? fullmove : fullmove + 1;
  g[r2][c2] = g[r1][c1];
  g[r1][c1] = '.';
  return _encodeBoard(
    g,
    !red,
    halfmove: nextHalfmove,
    fullmove: nextFullmove,
  );
}

int materialEvalCp(String fen) {
  final g = parseBoard(fen);
  return _evaluateGrid(g, _sideToMoveIsRed(fen));
}

/// Returns a strictly legal 2-ply tactical suggestion via FFI or pure-Dart fallback.
String suggestMove(String fen, {int depth = 2}) {
  final ffiRes = LiteFfiBridge.suggestMove(fen, depth: depth);
  if (ffiRes != null) return ffiRes.bestmove;

  final g = parseBoard(fen);
  final red = _sideToMoveIsRed(fen);
  final moves = _legalMovesOnGrid(g, red);
  if (moves.isEmpty) return '';
  moves.sort((a, b) => (b.isCapture ? 1 : 0).compareTo(a.isCapture ? 1 : 0));

  var bestMove = moves.first;
  var bestScore = -1000000;
  var alpha = -30000;
  const beta = 30000;
  for (final mv in moves) {
    final dst = g[mv.r2][mv.c2];
    final src = g[mv.r1][mv.c1];
    g[mv.r1][mv.c1] = '.';
    g[mv.r2][mv.c2] = src;
    final sc = -_negamax(g, !red, depth - 1, -beta, -alpha);
    g[mv.r1][mv.c1] = src;
    g[mv.r2][mv.c2] = dst;
    if (sc > bestScore) {
      bestScore = sc;
      bestMove = mv;
    }
    if (bestScore > alpha) alpha = bestScore;
  }
  return bestMove.toUci();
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

/// Short local analysis. Uses Rust FFI when loaded, else legal pure-Dart 2-ply fallback.
Future<LiteAnalysis> analyzeLite(
  String fen, {
  LiteEngineConfig config = const LiteEngineConfig(),
}) async {
  if (config.hasUci) {
    return LiteAnalysis(
      bestmove: suggestMove(fen),
      scoreCp: materialEvalCp(fen),
      source: 'uci-path-reserved:${config.uciBinary}',
    );
  }
  final ffiRes = LiteFfiBridge.suggestMove(fen, depth: 2);
  if (ffiRes != null) {
    return LiteAnalysis(
      bestmove: ffiRes.bestmove,
      scoreCp: ffiRes.scoreCp,
      source: 'ffi-rust',
    );
  }
  await Future<void>.delayed(const Duration(milliseconds: 80));
  return LiteAnalysis(
    bestmove: suggestMove(fen),
    scoreCp: materialEvalCp(fen),
    source: 'dart-lite',
  );
}
