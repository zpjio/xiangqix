import 'package:flutter_test/flutter_test.dart';
import 'package:xiangqix_mobile/history_store.dart';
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
    expect(legalMovesUci(start), contains(mv));
  });

  test('analyzeLite completes', () async {
    final r = await analyzeLite(start);
    expect(r.source, 'dart-lite');
    expect(r.bestmove.isNotEmpty, isTrue);
  });

  test('pure dart rules enforce check escape and ban flying generals', () {
    // Red is in check along e-file from Black rook at e5.
    const checkFen = '4k4/9/9/9/4r4/9/9/9/9/4K4 w - - 0 1';
    final escapes = legalMovesUci(checkFen);
    expect(escapes, everyElement(anyOf('e0d0', 'e0f0', 'e0e1')));
    final best = suggestMove(checkFen);
    expect(escapes, contains(best));

    // Flying generals: Red king at e0 cannot step into facing d0 if d9 has Black king.
    const facingTestFen = '3k5/9/9/9/9/9/9/9/9/4K4 w - - 0 1';
    final moves = legalMovesUci(facingTestFen);
    expect(moves, isNot(contains('e0d0')));
  });

  test('suggestMove captures undefended rook cleanly', () {
    const winRook = 'r3k4/9/9/9/9/9/9/9/9/R2K5 w - - 0 1';
    expect(suggestMove(winRook), 'a0a9');
  });

  test('history store cap matches 50 items', () {
    expect(maxHistoryItems, 50);
  });

  test('applyMoveUci updates halfmove and fullmove counters and resets halfmove on capture', () {
    final afterRed = applyMoveUci(start, 'h2e2');
    expect(afterRed, isNotNull);
    expect(afterRed!.endsWith(' b - - 1 1'), isTrue);

    final afterBlack = applyMoveUci(afterRed, 'h9g7');
    expect(afterBlack, isNotNull);
    expect(afterBlack!.endsWith(' w - - 2 2'), isTrue);

    final afterCapture = applyMoveUci(afterBlack, 'e2e6');
    expect(afterCapture, isNotNull);
    expect(afterCapture!.endsWith(' b - - 0 2'), isTrue);
  });
}
