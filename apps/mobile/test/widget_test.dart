import 'package:flutter_test/flutter_test.dart';
import 'package:xiangqix_mobile/main.dart';

void main() {
  testWidgets('shows brand', (tester) async {
    await tester.pumpWidget(const XiangqiXMobileApp());
    expect(find.text('象棋X'), findsOneWidget);
  });
}
