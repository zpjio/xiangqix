import 'package:flutter_test/flutter_test.dart';
import 'package:xiangqix_mobile/lite_engine.dart';

void main() {
  const start =
      'rnbakabnr/9/1c5c1/p1p1p1p1p/9/9/P1P1P1P1P/1C5C1/9/RNBAKABNR w - - 0 1';

  test('material eval balanced at start', () {
    expect(materialEvalCp(start), 0);
  });

  test('suggestMove returns uci-like string', () {
    final mv = suggestMove(start);
    expect(mv.length, greaterThanOrEqualTo(4));
  });

  test('analyzeLite completes', () async {
    final r = await analyzeLite(start);
    expect(r.source, 'dart-lite');
    expect(r.bestmove.isNotEmpty, isTrue);
  });
}
