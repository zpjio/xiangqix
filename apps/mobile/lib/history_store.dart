import 'package:shared_preferences/shared_preferences.dart';

const _kHistoryKey = 'xiangqix_fen_history';

Future<List<String>> loadHistory() async {
  final prefs = await SharedPreferences.getInstance();
  return prefs.getStringList(_kHistoryKey) ?? <String>[];
}

Future<void> saveHistory(List<String> items) async {
  final prefs = await SharedPreferences.getInstance();
  await prefs.setStringList(_kHistoryKey, items.take(50).toList());
}
