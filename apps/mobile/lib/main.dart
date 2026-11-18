import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'history_store.dart';
import 'lite_engine.dart';

void main() {
  runApp(const XiangqiXMobileApp());
}

const startFen =
    'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

/// Bundled piece/board face (see `fonts/xq-piece-sc.ttf`), then system CJK.
const _xqFontFamily = 'XiangqiX Board';
const _xqFontFallbacks = <String>[
  'Noto Serif CJK SC',
  'Noto Serif SC',
  'Source Han Serif SC',
  'Noto Sans CJK SC',
  'Noto Sans SC',
  'Droid Sans Fallback',
  'PingFang SC',
  'Microsoft YaHei',
  'sans-serif',
];

TextStyle _xqTextStyle({
  required double fontSize,
  required Color color,
  FontWeight fontWeight = FontWeight.w700,
}) {
  return TextStyle(
    fontSize: fontSize,
    color: color,
    fontWeight: fontWeight,
    fontFamily: _xqFontFamily,
    fontFamilyFallback: _xqFontFallbacks,
  );
}

class XiangqiXMobileApp extends StatelessWidget {
  const XiangqiXMobileApp({super.key});

  @override
  Widget build(BuildContext context) {
    final base = ThemeData(
      colorScheme: ColorScheme.fromSeed(
        seedColor: const Color(0xFF8B4513),
        brightness: Brightness.light,
      ),
      useMaterial3: true,
    );
    return MaterialApp(
      title: '象棋X',
      theme: base.copyWith(
        textTheme: base.textTheme.apply(
          fontFamily: _xqFontFamily,
          fontFamilyFallback: _xqFontFallbacks,
        ),
        primaryTextTheme: base.primaryTextTheme.apply(
          fontFamily: _xqFontFamily,
          fontFamilyFallback: _xqFontFallbacks,
        ),
      ),
      home: const HomeShell(),
    );
  }
}

class HomeShell extends StatefulWidget {
  const HomeShell({super.key});

  @override
  State<HomeShell> createState() => _HomeShellState();
}

class _HomeShellState extends State<HomeShell> {
  int tab = 0;
  final history = <String>[];
  final bookmarks = <MobileBookmark>[];
  String fen = startFen;
  String analysis = '未分析';
  bool analyzing = false;
  (int, int)? selectedSquare;
  List<String> _legalMoves = legalMovesUci(startFen);

  @override
  void initState() {
    super.initState();
    loadHistory().then((items) {
      if (!mounted) return;
      setState(() {
        history
          ..clear()
          ..addAll(items.take(maxHistoryItems));
      });
    });
    loadBookmarks().then((items) {
      if (!mounted) return;
      setState(() {
        bookmarks
          ..clear()
          ..addAll(items);
      });
    });
  }

  Future<void> _persist() => saveHistory(history);

  void _applyFen(String nextFen, {bool recordHistory = true}) {
    setState(() {
      fen = nextFen;
      selectedSquare = null;
      _legalMoves = legalMovesUci(nextFen);
      analysis = '未分析';
      if (recordHistory) {
        history.remove(nextFen);
        history.insert(0, nextFen);
        if (history.length > maxHistoryItems) {
          history.removeRange(maxHistoryItems, history.length);
        }
      }
    });
    if (recordHistory) _persist();
  }

  String _rcToSq(int row, int col) =>
      '${String.fromCharCode(97 + col)}${9 - row}';

  void _onTapSquare(int row, int col) {
    final tappedSq = _rcToSq(row, col);
    final sel = selectedSquare;
    if (sel != null) {
      final uci = '${_rcToSq(sel.$1, sel.$2)}$tappedSq';
      if (_legalMoves.contains(uci)) {
        final next = applyMoveUci(fen, uci);
        if (next != null) {
          _applyFen(next);
          return;
        }
      }
    }
    final grid = parseBoard(fen);
    final p = grid[row][col];
    final parts = fen.trim().split(RegExp(r'\s+'));
    final redToMove = parts.length < 2 || parts[1].toLowerCase() != 'b';
    final isRedPiece = p != '.' && p == p.toUpperCase();
    if (p != '.' && isRedPiece == redToMove) {
      setState(() {
        selectedSquare = sel == (row, col) ? null : (row, col);
      });
    } else {
      setState(() => selectedSquare = null);
    }
  }

  List<(int, int)> _selectedLegalTargets() {
    final sel = selectedSquare;
    if (sel == null) return const [];
    final fromSq = _rcToSq(sel.$1, sel.$2);
    final out = <(int, int)>[];
    for (final mv in _legalMoves) {
      if (mv.length >= 4 && mv.startsWith(fromSq)) {
        final c = mv.codeUnitAt(2) - 97;
        final rank = mv.codeUnitAt(3) - 48;
        final r = 9 - rank;
        if (r >= 0 && r < 10 && c >= 0 && c < 9) {
          out.add((r, c));
        }
      }
    }
    return out;
  }

  Future<void> _analyze() async {
    setState(() {
      analyzing = true;
      analysis = '短时分析中…';
    });
    final result = await analyzeLite(fen);
    if (!mounted) return;
    setState(() {
      analyzing = false;
      final sign = result.scoreCp >= 0 ? '+' : '';
      analysis =
          '短时建议（${result.source}）：${result.bestmove} · eval $sign${(result.scoreCp / 100).toStringAsFixed(2)}';
    });
  }

  Future<void> _toggleBookmark() async {
    final updated = await togglePositionBookmark(fen);
    if (!mounted) return;
    setState(() {
      bookmarks
        ..clear()
        ..addAll(updated);
    });
  }

  @override
  Widget build(BuildContext context) {
    final isBookmarked = bookmarks.any((b) => b.fen == fen);
    return Scaffold(
      appBar: AppBar(title: const Text('象棋X')),
      body: IndexedStack(
        index: tab,
        children: [
          BoardScreen(
            fen: fen,
            analysis: analysis,
            analyzing: analyzing,
            selectedSquare: selectedSquare,
            legalTargets: _selectedLegalTargets(),
            isBookmarked: isBookmarked,
            onTapSquare: _onTapSquare,
            onFen: (f) => _applyFen(f),
            onAnalyze: _analyze,
            onToggleBookmark: _toggleBookmark,
          ),
          HistoryScreen(
            items: history,
            bookmarks: bookmarks,
            onOpen: (f) {
              _applyFen(f, recordHistory: false);
              setState(() => tab = 0);
            },
            onClear: () {
              setState(history.clear);
              _persist();
            },
          ),
        ],
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: tab,
        onDestinationSelected: (i) => setState(() => tab = i),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.grid_on), label: '棋盘'),
          NavigationDestination(icon: Icon(Icons.history), label: '历史'),
        ],
      ),
    );
  }
}

class BoardScreen extends StatelessWidget {
  const BoardScreen({
    super.key,
    required this.fen,
    required this.analysis,
    required this.analyzing,
    required this.selectedSquare,
    required this.legalTargets,
    required this.isBookmarked,
    required this.onTapSquare,
    required this.onFen,
    required this.onAnalyze,
    required this.onToggleBookmark,
  });

  final String fen;
  final String analysis;
  final bool analyzing;
  final (int, int)? selectedSquare;
  final List<(int, int)> legalTargets;
  final bool isBookmarked;
  final void Function(int row, int col) onTapSquare;
  final ValueChanged<String> onFen;
  final VoidCallback onAnalyze;
  final VoidCallback onToggleBookmark;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(16, 12, 16, 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Expanded(
            child: LayoutBuilder(
              builder: (context, constraints) {
                var width = constraints.maxWidth;
                var height = width * 10 / 9;
                if (height > constraints.maxHeight) {
                  height = constraints.maxHeight;
                  width = height * 9 / 10;
                }
                return Center(
                  child: SizedBox(
                    width: width,
                    height: height,
                    child: GestureDetector(
                      onTapUp: (details) {
                        final col =
                            (details.localPosition.dx / (width / 9)).floor().clamp(0, 8);
                        final row =
                            (details.localPosition.dy / (height / 10)).floor().clamp(0, 9);
                        onTapSquare(row, col);
                      },
                      child: DecoratedBox(
                        decoration: BoxDecoration(
                          gradient: const LinearGradient(
                            begin: Alignment.topLeft,
                            end: Alignment.bottomRight,
                            colors: [Color(0xFFD4B07A), Color(0xFFC49A5C)],
                          ),
                          borderRadius: BorderRadius.circular(2),
                          border: Border.all(
                            color: const Color(0xFF2A1C10),
                            width: 3,
                          ),
                        ),
                        child: CustomPaint(
                          painter: MiniBoardPainter(
                            fen,
                            selectedSquare: selectedSquare,
                            legalTargets: legalTargets,
                          ),
                        ),
                      ),
                    ),
                  ),
                );
              },
            ),
          ),
          const SizedBox(height: 10),
          Text(analysis, style: Theme.of(context).textTheme.bodyLarge),
          const SizedBox(height: 8),
          Wrap(
            spacing: 8,
            runSpacing: 8,
            children: [
              FilledButton(
                onPressed: analyzing ? null : onAnalyze,
                child: Text(analyzing ? '分析中…' : '短时分析'),
              ),
              OutlinedButton.icon(
                onPressed: onToggleBookmark,
                icon: Icon(
                  isBookmarked ? Icons.bookmark : Icons.bookmark_border,
                  size: 18,
                ),
                label: Text(isBookmarked ? '已收藏' : '收藏局面'),
              ),
              OutlinedButton(
                onPressed: fen == startFen ? null : () => onFen(startFen),
                child: const Text('初始局面'),
              ),
              OutlinedButton(
                onPressed: () async {
                  final controller = TextEditingController(text: fen);
                  final ok = await showModalBottomSheet<bool>(
                    context: context,
                    isScrollControlled: true,
                    builder: (ctx) {
                      return Padding(
                        padding: EdgeInsets.only(
                          left: 16,
                          right: 16,
                          top: 16,
                          bottom: MediaQuery.of(ctx).viewInsets.bottom + 16,
                        ),
                        child: Column(
                          mainAxisSize: MainAxisSize.min,
                          crossAxisAlignment: CrossAxisAlignment.stretch,
                          children: [
                            Text(
                              '导入 FEN',
                              style: Theme.of(ctx).textTheme.titleMedium,
                            ),
                            TextField(controller: controller, maxLines: 3),
                            const SizedBox(height: 8),
                            FilledButton(
                              onPressed: () => Navigator.pop(ctx, true),
                              child: const Text('应用'),
                            ),
                          ],
                        ),
                      );
                    },
                  );
                  if (ok == true) onFen(controller.text.trim());
                },
                child: const Text('导入 FEN'),
              ),
              OutlinedButton(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: fen));
                  if (context.mounted) {
                    ScaffoldMessenger.of(context).showSnackBar(
                      const SnackBar(content: Text('FEN 已复制')),
                    );
                  }
                },
                child: const Text('复制 FEN'),
              ),
            ],
          ),
        ],
      ),
    );
  }
}

class HistoryScreen extends StatefulWidget {
  const HistoryScreen({
    super.key,
    required this.items,
    required this.bookmarks,
    required this.onOpen,
    required this.onClear,
  });

  final List<String> items;
  final List<MobileBookmark> bookmarks;
  final ValueChanged<String> onOpen;
  final VoidCallback onClear;

  @override
  State<HistoryScreen> createState() => _HistoryScreenState();
}

class _HistoryScreenState extends State<HistoryScreen> {
  bool showBookmarks = false;

  @override
  Widget build(BuildContext context) {
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
          child: Row(
            children: [
              ChoiceChip(
                label: Text('历史 (${widget.items.length})'),
                selected: !showBookmarks,
                onSelected: (_) => setState(() => showBookmarks = false),
              ),
              const SizedBox(width: 8),
              ChoiceChip(
                label: Text('收藏 (${widget.bookmarks.length})'),
                selected: showBookmarks,
                onSelected: (_) => setState(() => showBookmarks = true),
              ),
              const Spacer(),
              if (!showBookmarks && widget.items.isNotEmpty)
                TextButton(onPressed: widget.onClear, child: const Text('清空')),
            ],
          ),
        ),
        Expanded(
          child: showBookmarks
              ? widget.bookmarks.isEmpty
                  ? const Center(child: Text('暂无收藏局面'))
                  : ListView.separated(
                      itemCount: widget.bookmarks.length,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (ctx, i) {
                        final bm = widget.bookmarks[i];
                        return ListTile(
                          title: Text(
                            bm.title,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                          subtitle: Text(
                            bm.fen,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                          onTap: () => widget.onOpen(bm.fen),
                        );
                      },
                    )
              : widget.items.isEmpty
                  ? const Center(child: Text('暂无历史局面'))
                  : ListView.separated(
                      itemCount: widget.items.length,
                      separatorBuilder: (_, _) => const Divider(height: 1),
                      itemBuilder: (ctx, i) {
                        final f = widget.items[i];
                        return ListTile(
                          title: Text(
                            f.split(' ').first,
                            maxLines: 1,
                            overflow: TextOverflow.ellipsis,
                          ),
                          subtitle: Text(
                            f,
                            maxLines: 2,
                            overflow: TextOverflow.ellipsis,
                          ),
                          onTap: () => widget.onOpen(f),
                        );
                      },
                    ),
        ),
      ],
    );
  }
}

const _redLabels = {
  'K': '帅',
  'A': '仕',
  'B': '相',
  'N': '马',
  'R': '车',
  'C': '炮',
  'P': '兵',
};

const _blackLabels = {
  'k': '将',
  'a': '士',
  'b': '象',
  'n': '马',
  'r': '车',
  'c': '炮',
  'p': '卒',
};

class MiniBoardPainter extends CustomPainter {
  MiniBoardPainter(
    this.fen, {
    this.selectedSquare,
    this.legalTargets = const [],
  });

  final String fen;
  final (int, int)? selectedSquare;
  final List<(int, int)> legalTargets;

  Offset _pt(double cellW, double cellH, int file, int rank) =>
      Offset((file + 0.5) * cellW, (9 - rank + 0.5) * cellH);

  @override
  void paint(Canvas canvas, Size size) {
    final cellW = size.width / 9;
    final cellH = size.height / 10;
    final line = Paint()
      ..color = const Color(0xFF3D2A18)
      ..strokeWidth = 1.2
      ..style = PaintingStyle.stroke
      ..strokeCap = StrokeCap.round;

    Offset p(int file, int rank) => _pt(cellW, cellH, file, rank);

    for (var rank = 0; rank < 10; rank++) {
      canvas.drawLine(p(0, rank), p(8, rank), line);
    }
    for (var file = 0; file < 9; file++) {
      canvas.drawLine(p(file, 0), p(file, 4), line);
      canvas.drawLine(p(file, 5), p(file, 9), line);
    }
    canvas.drawLine(p(3, 0), p(5, 2), line);
    canvas.drawLine(p(5, 0), p(3, 2), line);
    canvas.drawLine(p(3, 7), p(5, 9), line);
    canvas.drawLine(p(5, 7), p(3, 9), line);
    final rim = Paint()
      ..color = const Color(0xFF3D2A18)
      ..strokeWidth = 1.8
      ..style = PaintingStyle.stroke;
    canvas.drawRect(Rect.fromPoints(p(0, 0), p(8, 9)), rim);

    final riverY = (p(0, 4).dy + p(0, 5).dy) / 2;
    final riverStyle = _xqTextStyle(
      fontSize: cellW * 0.42,
      color: const Color(0xFF5A3D22).withValues(alpha: 0.85),
    );
    for (final entry in [
      ('楚河', (p(0, 4).dx + p(3, 4).dx) / 2),
      ('汉界', (p(5, 4).dx + p(8, 4).dx) / 2),
    ]) {
      final tp = TextPainter(
        text: TextSpan(text: entry.$1, style: riverStyle),
        textDirection: TextDirection.ltr,
      )..layout();
      tp.paint(canvas, Offset(entry.$2 - tp.width / 2, riverY - tp.height / 2));
    }

    final board = fen.split(' ').first;
    final ranks = board.split('/');
    final pieceFace = Paint()..color = const Color(0xFFF3E6D0);
    final pieceRim = Paint()
      ..color = const Color(0xFF8A6A3E)
      ..style = PaintingStyle.stroke
      ..strokeWidth = 1.5;

    for (var ri = 0; ri < ranks.length && ri < 10; ri++) {
      var file = 0;
      for (final unit in ranks[ri].codeUnits) {
        final ch = String.fromCharCode(unit);
        if (unit >= 48 && unit <= 57) {
          file += unit - 48;
          continue;
        }
        final rank = 9 - ri;
        final center = p(file, rank);
        final radius = cellW * 0.38;
        canvas.drawCircle(center, radius, pieceFace);
        canvas.drawCircle(center, radius, pieceRim);
        final isRed = unit >= 65 && unit <= 90;
        final label = isRed ? (_redLabels[ch] ?? ch) : (_blackLabels[ch] ?? ch);
        final tp = TextPainter(
          text: TextSpan(
            text: label,
            style: _xqTextStyle(
              fontSize: cellW * 0.42,
              color: isRed
                  ? const Color(0xFFB02020)
                  : const Color(0xFF1A1512),
            ),
          ),
          textDirection: TextDirection.ltr,
        )..layout();
        tp.paint(
          canvas,
          Offset(center.dx - tp.width / 2, center.dy - tp.height / 2),
        );
        if (selectedSquare == (ri, file)) {
          final selPaint = Paint()
            ..color = const Color(0xFFD97706)
            ..style = PaintingStyle.stroke
            ..strokeWidth = 2.4;
          canvas.drawCircle(center, radius * 1.12, selPaint);
        }
        file += 1;
      }
    }

    if (legalTargets.isNotEmpty) {
      final targetPaint = Paint()
        ..color = const Color(0xFF16A34A).withValues(alpha: 0.72);
      for (final (tr, tc) in legalTargets) {
        canvas.drawCircle(p(tc, 9 - tr), cellW * 0.14, targetPaint);
      }
    }
  }

  @override
  bool shouldRepaint(covariant MiniBoardPainter oldDelegate) =>
      oldDelegate.fen != fen ||
      oldDelegate.selectedSquare != selectedSquare ||
      oldDelegate.legalTargets.length != legalTargets.length;
}
