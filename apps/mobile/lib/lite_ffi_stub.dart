abstract final class LiteFfiBridge {
  static bool get isAvailable => false;

  static List<String>? legalMoves(String fen) => null;

  static ({String fen, bool inCheck, List<String> legalMoves})? applyMove(
    String fen,
    String uci,
  ) =>
      null;

  static ({String bestmove, int scoreCp})? suggestMove(
    String fen, {
    int depth = 2,
  }) =>
      null;
}
