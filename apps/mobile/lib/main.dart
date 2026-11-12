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
  String fen = startFen;
  String analysis = '未分析';
  bool analyzing = false;

  @override
  void initState() {
    super.initState();
    loadHistory().then((items) {
      if (!mounted) return;
      setState(() {
        history
          ..clear()
          ..addAll(items);
      });
    });
  }

  Future<void> _persist() => saveHistory(history);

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

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('象棋X')),
      body: IndexedStack(
        index: tab,
        children: [
          BoardScreen(
            fen: fen,
            analysis: analysis,
            analyzing: analyzing,
            onFen: (f) {
              setState(() {
                fen = f;
                history.insert(0, f);
                if (history.length > 30) history.removeLast();
              });
              _persist();
            },
            onAnalyze: () => _analyze(),
          ),
          HistoryScreen(
            items: history,
            onOpen: (f) => setState(() {
              fen = f;
              tab = 0;
            }),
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
    required this.onFen,
    required this.onAnalyze,
  });

  final String fen;
  final String analysis;
  final bool analyzing;
  final ValueChanged<String> onFen;
  final VoidCallback onAnalyze;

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
                      child: CustomPaint(painter: MiniBoardPainter(fen)),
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

class HistoryScreen extends StatelessWidget {
  const HistoryScreen({
    super.key,
    required this.items,
    required this.onOpen,
    required this.onClear,
  });

  final List<String> items;
  final ValueChanged<String> onOpen;
  final VoidCallback onClear;

  @override
  Widget build(BuildContext context) {
    if (items.isEmpty) {
      return const Center(child: Text('暂无历史局面'));
    }
    return Column(
      children: [
        Align(
          alignment: Alignment.centerRight,
          child: TextButton(onPressed: onClear, child: const Text('清空')),
        ),
        Expanded(
          child: ListView.separated(
            itemCount: items.length,
            separatorBuilder: (_, _) => const Divider(height: 1),
            itemBuilder: (ctx, i) {
              final f = items[i];
              return ListTile(
                title: Text(
                  f.split(' ').first,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                ),
                subtitle: Text(f, maxLines: 2, overflow: TextOverflow.ellipsis),
                onTap: () => onOpen(f),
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
  MiniBoardPainter(this.fen);
  final String fen;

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
        file += 1;
      }
    }
  }

  @override
  bool shouldRepaint(covariant MiniBoardPainter oldDelegate) =>
      oldDelegate.fen != fen;
}
