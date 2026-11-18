import 'dart:convert';
import 'dart:ffi' as ffi;
import 'dart:io' show Platform;

typedef _UnaryStrC = ffi.Pointer<ffi.Uint8> Function(ffi.Pointer<ffi.Uint8>);
typedef _BinaryStrC = ffi.Pointer<ffi.Uint8> Function(
  ffi.Pointer<ffi.Uint8>,
  ffi.Pointer<ffi.Uint8>,
);
typedef _SuggestC = ffi.Pointer<ffi.Uint8> Function(
  ffi.Pointer<ffi.Uint8>,
  ffi.Uint32,
);
typedef _SuggestDart = ffi.Pointer<ffi.Uint8> Function(
  ffi.Pointer<ffi.Uint8>,
  int,
);
typedef _VoidPtrC = ffi.Void Function(ffi.Pointer<ffi.Uint8>);
typedef _VoidPtrDart = void Function(ffi.Pointer<ffi.Uint8>);
typedef _MallocC = ffi.Pointer<ffi.Uint8> Function(ffi.IntPtr);
typedef _MallocDart = ffi.Pointer<ffi.Uint8> Function(int);

final class _LoadedFfi {
  _LoadedFfi({
    required this.legalMoves,
    required this.applyMove,
    required this.suggestMove,
    required this.freeString,
    required this.cMalloc,
    required this.cFree,
  });

  final _UnaryStrC legalMoves;
  final _BinaryStrC applyMove;
  final _SuggestDart suggestMove;
  final _VoidPtrDart freeString;
  final _MallocDart cMalloc;
  final _VoidPtrDart cFree;
}

final class _ExtendedFfi {
  _ExtendedFfi({
    required this.validateSetup,
    required this.adjudicateHistory,
    required this.formatWxf,
    required this.parsePgn,
    required this.freeString,
    required this.cMalloc,
    required this.cFree,
  });

  final _UnaryStrC validateSetup;
  final _BinaryStrC adjudicateHistory;
  final _BinaryStrC formatWxf;
  final _UnaryStrC parsePgn;
  final _VoidPtrDart freeString;
  final _MallocDart cMalloc;
  final _VoidPtrDart cFree;
}

abstract final class LiteFfiBridge {
  static final _LoadedFfi? _native = _tryLoad();
  static final _ExtendedFfi? _extended = _tryLoadExtended();

  static bool get isAvailable => _native != null;

  static bool get hasExtendedSymbols => _extended != null;

  static _LoadedFfi? _tryLoad() {
    try {
      final lib = _openNativeLibrary();
      if (lib == null) return null;
      final libc = _openLibc();
      if (libc == null) return null;
      return _LoadedFfi(
        legalMoves: lib.lookupFunction<_UnaryStrC, _UnaryStrC>(
          'xq_mobile_legal_moves_json',
        ),
        applyMove: lib.lookupFunction<_BinaryStrC, _BinaryStrC>(
          'xq_mobile_apply_move_json',
        ),
        suggestMove: lib.lookupFunction<_SuggestC, _SuggestDart>(
          'xq_mobile_suggest_move_json',
        ),
        freeString: lib.lookupFunction<_VoidPtrC, _VoidPtrDart>(
          'xq_mobile_free_string',
        ),
        cMalloc: libc.lookupFunction<_MallocC, _MallocDart>('malloc'),
        cFree: libc.lookupFunction<_VoidPtrC, _VoidPtrDart>('free'),
      );
    } catch (_) {
      return null;
    }
  }

  static _ExtendedFfi? _tryLoadExtended() {
    try {
      final lib = _openNativeLibrary();
      if (lib == null) return null;
      final libc = _openLibc();
      if (libc == null) return null;
      if (!lib.providesSymbol('xq_validate_setup_json')) {
        return null;
      }
      return _ExtendedFfi(
        validateSetup: lib.lookupFunction<_UnaryStrC, _UnaryStrC>(
          'xq_validate_setup_json',
        ),
        adjudicateHistory: lib.lookupFunction<_BinaryStrC, _BinaryStrC>(
          'xq_adjudicate_history_json',
        ),
        formatWxf: lib.lookupFunction<_BinaryStrC, _BinaryStrC>(
          'xq_format_wxf_json',
        ),
        parsePgn: lib.lookupFunction<_UnaryStrC, _UnaryStrC>(
          'xq_mobile_parse_pgn_json',
        ),
        freeString: lib.lookupFunction<_VoidPtrC, _VoidPtrDart>(
          'xq_mobile_free_string',
        ),
        cMalloc: libc.lookupFunction<_MallocC, _MallocDart>('malloc'),
        cFree: libc.lookupFunction<_VoidPtrC, _VoidPtrDart>('free'),
      );
    } catch (_) {
      return null;
    }
  }

  static ffi.DynamicLibrary? _openNativeLibrary() {
    final candidates = <String>[
      if (Platform.isMacOS || Platform.isIOS) 'libxq_ffi_mobile.dylib',
      if (Platform.isAndroid || Platform.isLinux) 'libxq_ffi_mobile.so',
      if (Platform.isWindows) 'xq_ffi_mobile.dll',
    ];
    for (final name in candidates) {
      try {
        return ffi.DynamicLibrary.open(name);
      } catch (_) {
        // Try next candidate or process symbols.
      }
    }
    try {
      final proc = ffi.DynamicLibrary.process();
      if (proc.providesSymbol('xq_mobile_suggest_move_json')) {
        return proc;
      }
    } catch (_) {
      // No embedded symbols in current process.
    }
    return null;
  }

  static ffi.DynamicLibrary? _openLibc() {
    if (Platform.isWindows) {
      for (final dll in const ['ucrtbase.dll', 'msvcrt.dll']) {
        try {
          return ffi.DynamicLibrary.open(dll);
        } catch (_) {
          // Try next C runtime DLL candidate.
        }
      }
      return null;
    }
    try {
      return ffi.DynamicLibrary.process();
    } catch (_) {
      return null;
    }
  }

  static ffi.Pointer<ffi.Uint8> _allocUtf8(_LoadedFfi ffiLib, String text) {
    final bytes = utf8.encode(text);
    final ptr = ffiLib.cMalloc(bytes.length + 1);
    final view = ptr.asTypedList(bytes.length + 1);
    view.setAll(0, bytes);
    view[bytes.length] = 0;
    return ptr;
  }

  static String _readAndFreeUtf8(
    _LoadedFfi ffiLib,
    ffi.Pointer<ffi.Uint8> ptr,
  ) {
    if (ptr == ffi.nullptr) return '';
    try {
      var len = 0;
      while (len < (1 << 20) && ptr[len] != 0) {
        len++;
      }
      return utf8.decode(ptr.asTypedList(len), allowMalformed: true);
    } finally {
      ffiLib.freeString(ptr);
    }
  }

  static List<String>? legalMoves(String fen) {
    final n = _native;
    if (n == null) return null;
    final fenPtr = _allocUtf8(n, fen);
    try {
      final raw = _readAndFreeUtf8(n, n.legalMoves(fenPtr));
      final parsed = jsonDecode(raw) as Map<String, dynamic>;
      if (parsed['ok'] != true) return null;
      return (parsed['moves'] as List<dynamic>).cast<String>();
    } catch (_) {
      return null;
    } finally {
      n.cFree(fenPtr);
    }
  }

  static ({String fen, bool inCheck, List<String> legalMoves})? applyMove(
    String fen,
    String uci,
  ) {
    final n = _native;
    if (n == null) return null;
    final fenPtr = _allocUtf8(n, fen);
    final uciPtr = _allocUtf8(n, uci);
    try {
      final raw = _readAndFreeUtf8(n, n.applyMove(fenPtr, uciPtr));
      final parsed = jsonDecode(raw) as Map<String, dynamic>;
      if (parsed['ok'] != true) return null;
      return (
        fen: parsed['fen'] as String,
        inCheck: parsed['inCheck'] as bool? ?? false,
        legalMoves:
            (parsed['legalMoves'] as List<dynamic>? ?? const []).cast<String>(),
      );
    } catch (_) {
      return null;
    } finally {
      n.cFree(fenPtr);
      n.cFree(uciPtr);
    }
  }

  static Map<String, dynamic>? validateSetupJson(String fen) =>
      _extendedUnary('validateSetup', fen);

  static Map<String, dynamic>? adjudicateHistoryJson(
    String startFen,
    String movesJson,
  ) =>
      _extendedBinary('adjudicateHistory', startFen, movesJson);

  static String? formatWxfJson(String fen, String uci) =>
      _extendedBinary('formatWxf', fen, uci)?['wxf'] as String?;

  static Map<String, dynamic>? parsePgnJson(String text) =>
      _extendedUnary('parsePgn', text);

  static Map<String, dynamic>? _extendedUnary(String which, String text) {
    final ext = _extended;
    if (ext == null) return null;
    final ptr = _allocUtf8(_native!, text);
    try {
      final outPtr = switch (which) {
        'validateSetup' => ext.validateSetup(ptr),
        'parsePgn' => ext.parsePgn(ptr),
        _ => ffi.nullptr,
      };
      final raw = _readAndFreeUtf8(_native!, outPtr);
      return jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return null;
    } finally {
      _native!.cFree(ptr);
    }
  }

  static Map<String, dynamic>? _extendedBinary(
    String which,
    String a,
    String b,
  ) {
    final ext = _extended;
    final n = _native;
    if (ext == null || n == null) return null;
    final aPtr = _allocUtf8(n, a);
    final bPtr = _allocUtf8(n, b);
    try {
      final outPtr = switch (which) {
        'adjudicateHistory' => ext.adjudicateHistory(aPtr, bPtr),
        'formatWxf' => ext.formatWxf(aPtr, bPtr),
        _ => ffi.nullptr,
      };
      final raw = _readAndFreeUtf8(n, outPtr);
      return jsonDecode(raw) as Map<String, dynamic>;
    } catch (_) {
      return null;
    } finally {
      n.cFree(aPtr);
      n.cFree(bPtr);
    }
  }

  static ({String bestmove, int scoreCp})? suggestMove(
    String fen, {
    int depth = 2,
  }) {
    final n = _native;
    if (n == null) return null;
    final fenPtr = _allocUtf8(n, fen);
    try {
      final raw = _readAndFreeUtf8(n, n.suggestMove(fenPtr, depth));
      final parsed = jsonDecode(raw) as Map<String, dynamic>;
      if (parsed['ok'] != true) return null;
      final best = parsed['bestmove'] as String?;
      if (best == null || best.isEmpty) return null;
      return (bestmove: best, scoreCp: (parsed['scoreCp'] as num?)?.toInt() ?? 0);
    } catch (_) {
      return null;
    } finally {
      n.cFree(fenPtr);
    }
  }
}
