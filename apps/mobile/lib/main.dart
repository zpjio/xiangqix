import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import 'history_store.dart';
import 'lite_engine.dart';

void main() {
  runApp(const XiangqiXMobileApp());
}

const startFen =
    'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

class XiangqiXMobileApp extends StatelessWidget {
  const XiangqiXMobileApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: '象棋X',
      theme: ThemeData(
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF8B4513),
          brightness: Brightness.light,
        ),
        useMaterial3: true,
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
    return ListView(
      padding: const EdgeInsets.all(16),
      children: [
        AspectRatio(
          aspectRatio: 9 / 10,
          child: DecoratedBox(
            decoration: BoxDecoration(
              color: const Color(0xFFD7C4A3),
              borderRadius: BorderRadius.circular(8),
              border: Border.all(color: const Color(0xFF5C4033)),
            ),
            child: CustomPaint(painter: MiniBoardPainter(fen)),
          ),
        ),
        const SizedBox(height: 12),
        Text(analysis, style: Theme.of(context).textTheme.bodyLarge),
        const SizedBox(height: 12),
        FilledButton(
          onPressed: analyzing ? null : onAnalyze,
          child: Text(analyzing ? '分析中…' : '短时分析'),
        ),
        const SizedBox(height: 8),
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
                      Text('导入 FEN', style: Theme.of(ctx).textTheme.titleMedium),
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
        const SizedBox(height: 8),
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

class MiniBoardPainter extends CustomPainter {
  MiniBoardPainter(this.fen);
  final String fen;

  @override
  void paint(Canvas canvas, Size size) {
    final paint = Paint()
      ..color = const Color(0xFF5C4033)
      ..strokeWidth = 1;
    final cellW = size.width / 9;
    final cellH = size.height / 10;
    for (var i = 0; i <= 9; i++) {
      final y = i * cellH;
      canvas.drawLine(Offset(0, y), Offset(size.width, y), paint);
    }
    for (var i = 0; i <= 9; i++) {
      final x = i * cellW;
      canvas.drawLine(Offset(x, 0), Offset(x, size.height), paint);
    }
    final board = fen.split(' ').first;
    final ranks = board.split('/');
    final tp = TextPainter(textDirection: TextDirection.ltr);
    for (var ri = 0; ri < ranks.length && ri < 10; ri++) {
      var file = 0;
      for (final unit in ranks[ri].codeUnits) {
        final ch = String.fromCharCode(unit);
        if (unit >= 48 && unit <= 57) {
          file += unit - 48;
          continue;
        }
        final rank = 9 - ri;
        tp.text = TextSpan(
          text: ch,
          style: TextStyle(
            fontSize: cellW * 0.55,
            color: unit >= 65 && unit <= 90
                ? const Color(0xFFB33A2B)
                : const Color(0xFF1B1B1B),
            fontWeight: FontWeight.w700,
          ),
        );
        tp.layout();
        tp.paint(
          canvas,
          Offset(
            file * cellW + (cellW - tp.width) / 2,
            (9 - rank) * cellH + (cellH - tp.height) / 2,
          ),
        );
        file += 1;
      }
    }
  }

  @override
  bool shouldRepaint(covariant MiniBoardPainter oldDelegate) =>
      oldDelegate.fen != fen;
}
