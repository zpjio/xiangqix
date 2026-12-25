import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BUILTIN_ENGINE_PATH,
  friendlyEngineName,
  getEngineConfig,
  getSecondaryEngineConfig,
  pickEngineBinary,
  setEngineConfig,
  setEngineResourceBudget,
  setSecondaryEngineConfig,
  startEngine,
  startSecondaryEngine,
  stopSecondaryEngine,
  useBuiltinEngine,
} from '../engineBridge';
import { boardFen, boardFenWithHistory, moveToUci } from '../fenAdapter';
import { isBrilliantBestMove, lossForMove, qualityFromLoss } from '../gameReview';
import {
  isTauriRuntime,
  openEngineGuidePage,
  resolveInitialEngineStatus,
  runImportEngineArchive,
  startLiveAnalysis,
  startSecondaryLiveAnalysis,
  stopLiveAnalysis,
  stopSecondaryLiveAnalysis,
} from '../hostEngine';
import { shouldAutoStartAnalysis, type EngineProfilePref, type EngineProtocolPref, type DesktopPrefs, type StartupAnalysisMode } from '../prefs';
import {
  LIVE_QUALITY_MIN_AFTER_DEPTH,
  OBSERVE_BACKPRESSURE_HIGH_MS,
  OBSERVE_BACKPRESSURE_LOW_MS,
  OBSERVE_BACKPRESSURE_RECOVER_MS,
  OBSERVE_BACKPRESSURE_TRIGGER_MS,
  resolveStudyDebounceMs,
  resolveStudyLiveSearch,
} from '../studyAnalysis';
import {
  patchEngineElapsed,
  publishEngineTelemetry,
  resetEngineTelemetry,
} from '../state/engineTelemetryStore';
import type {
  Camp,
  DepthCeiling,
  EngineInstallStatus,
  MoveRecord,
  MoveTreeState,
  MultiPVArrow,
  MultiPVLine,
  Piece,
  SyncStudyStrength,
  WorkspaceMode,
} from '../types/xiangqi';
import { fenClocksFromLinearMoves } from '../utils/xiangqiRules';
import { useThreatRadar } from './useThreatRadar';

export interface UseEngineControllerParams {
  initialPrefs: DesktopPrefs;
  workspace: WorkspaceMode;
  workspaceRef: React.MutableRefObject<WorkspaceMode>;
  pieces: Piece[];
  turn: Camp;
  deferredPieces: Piece[];
  deferredTurn: Camp;
  mainMoves: MoveRecord[];
  currentPly: number;
  sessionStartTurn: Camp;
  linkActive?: boolean;
  /** True while Link Observe / Assist mode is actively syncing the board. */
  linkObserveActive?: boolean;
  /** True while Link Mini HUD mode is active (only top-1 move is shown, so cap MultiPV to 1). */
  linkMiniActive?: boolean;
  /** Live vision recognition p95 latency (ms) used for cross-platform backpressure. */
  linkLatencyP95Ms?: number | null;
  /** Whole-game review owns the primary engine while running. */
  reviewBusy?: boolean;
  /** Synchronous ref mirror of reviewBusy to avoid 1-render engine_stop races. */
  reviewBusyRef?: React.MutableRefObject<boolean>;
  setMainMoves: React.Dispatch<React.SetStateAction<MoveRecord[]>>;
  setVariationMoves: React.Dispatch<React.SetStateAction<MoveRecord[] | null>>;
  setStudyMoveTree: React.Dispatch<React.SetStateAction<MoveTreeState>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string>>;
}

export function useEngineController({
  initialPrefs,
  workspace,
  workspaceRef,
  pieces,
  turn,
  deferredPieces,
  deferredTurn,
  mainMoves,
  currentPly,
  sessionStartTurn,
  linkActive = false,
  linkObserveActive = false,
  linkMiniActive = false,
  linkLatencyP95Ms = null,
  reviewBusy = false,
  reviewBusyRef,
  setMainMoves,
  setVariationMoves,
  setStudyMoveTree,
  setStatusMessage,
}: UseEngineControllerParams) {
  const [engineStatus, setEngineStatus] = useState<EngineInstallStatus>('missing');
  const [installProgress, setInstallProgress] = useState<number>(0);
  const [installProgressMessage, setInstallProgressMessage] = useState<string>('');
  const [engineLabel, setEngineLabel] = useState<string>('象棋X 引擎');
  const [engineFullName, setEngineFullName] = useState<string>('');
  const [engineIsBuiltin, setEngineIsBuiltin] = useState<boolean>(true);
  const [builtinBookName, setBuiltinBookName] = useState<string | null>(null);
  const [builtinTbReady, setBuiltinTbReady] = useState<boolean>(false);
  const [enginePath, setEnginePath] = useState<string>(initialPrefs.enginePath);
  const [engineWorkDir, setEngineWorkDir] = useState<string>(initialPrefs.engineWorkDir);
  const [evalFile, setEvalFile] = useState<string>(initialPrefs.evalFile);
  const [primaryConfigNonce, setPrimaryConfigNonce] = useState<number>(0);
  const [engineProtocol, setEngineProtocol] = useState<EngineProtocolPref>(
    initialPrefs.engineProtocol,
  );
  const [engineDetectedProtocol, setEngineDetectedProtocol] = useState<string | null>(null);
  const [primaryError, setPrimaryError] = useState<string | null>(null);

  const [secondaryEnginePath, setSecondaryEnginePath] = useState(
    initialPrefs.secondaryEnginePath,
  );
  const [secondaryEvalFile, setSecondaryEvalFile] = useState<string | undefined>(undefined);
  const [secondaryEngineProtocol, setSecondaryEngineProtocol] = useState<EngineProtocolPref>(
    initialPrefs.secondaryEngineProtocol,
  );
  const [secondaryDetectedProtocol, setSecondaryDetectedProtocol] = useState<string | null>(null);
  const [secondaryEngineReportedName, setSecondaryEngineReportedName] = useState<string>('');
  const [secondaryStarted, setSecondaryStarted] = useState(false);
  const [secondaryStarting, setSecondaryStarting] = useState(false);
  const [secondaryError, setSecondaryError] = useState<string | null>(null);
  const [secondaryRestartNonce, setSecondaryRestartNonce] = useState(0);
  const [compareMode, setCompareMode] = useState(
    Boolean(initialPrefs.compareMode && initialPrefs.secondaryEnginePath),
  );

  const [engineThreads, setEngineThreads] = useState(initialPrefs.threads);
  const [engineHashMb, setEngineHashMb] = useState(initialPrefs.hashMb);
  const [splitDualResources, setSplitDualResources] = useState<boolean>(
    initialPrefs.splitDualResources,
  );
  const [engineProfiles, setEngineProfiles] = useState<EngineProfilePref[]>(
    initialPrefs.engineProfiles,
  );

  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [startupAnalysisMode, setStartupAnalysisMode] = useState<StartupAnalysisMode>(
    initialPrefs.startupAnalysisMode,
  );
  const [lastAnalysisEnabled, setLastAnalysisEnabled] = useState<boolean>(
    initialPrefs.lastAnalysisEnabled,
  );
  const [multiPvCount, setMultiPvCount] = useState<1 | 2 | 3>(
    Math.min(3, Math.max(1, initialPrefs.multipv)) as 1 | 2 | 3,
  );
  const [depthCeiling, setDepthCeiling] = useState<DepthCeiling>(initialPrefs.depthCeiling);
  const [syncStudyStrength, setSyncStudyStrength] = useState<SyncStudyStrength>(
    initialPrefs.syncStudyStrength,
  );
  const [observeDeepOverride, setObserveDeepOverride] = useState<boolean>(false);
  const [backpressureActive, setBackpressureActive] = useState<boolean>(false);
  const [isSettled, setIsSettled] = useState<boolean>(false);
  const [secondarySettled, setSecondarySettled] = useState<boolean>(false);
  const [effectiveThreads, setEffectiveThreads] = useState<number | null>(null);
  const [effectiveHashMb, setEffectiveHashMb] = useState<number | null>(null);
  const [scrubGlance] = useState(false);
  const lastFenChangeAtRef = useRef(0);
  const [threatRadarEnabled, setThreatRadarEnabled] = useState<boolean>(initialPrefs.threatRadar);

  const streamTelemetry = useMemo(
    () => ({ depth: 0, selDepth: 0, nodes: 0, nps: 0, elapsedMs: 0 }),
    [],
  );
  const analysisStartedAtRef = useRef(0);
  const secondaryStartedAtRef = useRef(0);
  /** True only while this effect owns a study live-analysis stream. */
  const studyStreamActiveRef = useRef(false);
  const [multiPvData, setMultiPvData] = useState<{
    lines: MultiPVLine[];
    arrows: MultiPVArrow[];
  }>({ lines: [], arrows: [] });
  const [analysisFen, setAnalysisFen] = useState('');
  const [secondaryLines, setSecondaryLines] = useState<MultiPVLine[]>([]);
  const [secondaryAnalysisFen, setSecondaryAnalysisFen] = useState('');

  const liveAnalysisRef = useRef<{ fen: string; lines: MultiPVLine[] }>({
    fen: '',
    lines: [],
  });
  const secondaryLiveRef = useRef<{ fen: string; lines: MultiPVLine[] }>({
    fen: '',
    lines: [],
  });
  const pendingQualityRef = useRef<
    Array<{
      fen: string;
      fenBefore?: string;
      ply: number;
      mover: Camp;
      beforeRedCp: number;
      playedUci: string;
      bestUci: string;
    }>
  >([]);

  const bothEnginesReady =
    engineStatus === 'ready' && secondaryStarted && secondaryEnginePath.length > 0;

  const refreshEngineLabel = useCallback(async () => {
    try {
      const cfg = await getEngineConfig();
      if (cfg) {
        setBuiltinBookName(cfg.builtinBookName ?? null);
        setBuiltinTbReady(Boolean(cfg.builtinTbReady));
      }
      if (cfg?.detectedProtocol !== undefined) {
        setEngineDetectedProtocol(cfg.detectedProtocol ?? null);
      }
      const isBuiltin = Boolean(cfg?.isBuiltin || cfg?.resolved === BUILTIN_ENGINE_PATH);
      setEngineIsBuiltin(isBuiltin);
      const reported = cfg?.engineName?.trim();
      if (reported) {
        setEngineFullName(reported);
        setEngineLabel(friendlyEngineName(reported));
        return;
      }
      if (isBuiltin) {
        setEngineFullName('XiangqiX Engine (builtin)');
        setEngineLabel('象棋X 引擎');
        return;
      }
      if (cfg?.path) {
        const base = cfg.path.split(/[/\\]/).pop() || cfg.path;
        setEngineFullName(base);
        setEngineLabel(friendlyEngineName(base));
        return;
      }
    } catch {
      /* keep */
    }
    setEngineIsBuiltin(false);
    setEngineFullName('');
    setEngineLabel('本地 UCI/UCCI 引擎');
  }, []);

  // Initial host engine probe
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const st = await resolveInitialEngineStatus({
        enginePath: initialPrefs.enginePath,
        engineWorkDir: initialPrefs.engineWorkDir,
        evalFile: initialPrefs.evalFile,
        engineProtocol: initialPrefs.engineProtocol,
      });
      if (cancelled) return;
      setEngineStatus(st);
      if (st === 'ready') {
        const autoStart = shouldAutoStartAnalysis(
          initialPrefs.startupAnalysisMode,
          initialPrefs.lastAnalysisEnabled,
          workspaceRef.current,
        );
        setIsAnalyzing(autoStart);
        if (autoStart) {
          setStatusMessage('已自动开始引擎分析');
        }
        void refreshEngineLabel();
      } else {
        if (isTauriRuntime()) {
          void refreshEngineLabel();
        }
        setStatusMessage(
          isTauriRuntime()
            ? '未检测到本地引擎 · 请前往设置导入或选择'
            : '浏览器预览无法进行引擎分析，请使用桌面客户端',
        );
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleImportEngineArchive = useCallback(() => {
    if (engineStatus === 'installing') return;
    const prevStatus = engineStatus;
    setEngineStatus('installing');
    setInstallProgress(8);
    setInstallProgressMessage('等待选择本地引擎（.7z / .zip 或可执行文件）…');
    setPrimaryError(null);
    void (async () => {
      try {
        const imported = await runImportEngineArchive((pct, msg) => {
          setInstallProgress(pct);
          if (msg) setInstallProgressMessage(msg);
        }, 'primary');
        if (!imported) {
          setEngineStatus(prevStatus);
          setInstallProgress(0);
          setInstallProgressMessage('');
          setStatusMessage('未选择本地引擎');
          return;
        }
        setEnginePath(imported.path ?? imported.resolved ?? '');
        setEngineWorkDir(imported.workingDir ?? '');
        setEvalFile(imported.evalFile ?? '');
        setPrimaryConfigNonce((n) => n + 1);
        setEngineStatus('ready');
        setInstallProgressMessage('正在启动引擎并握手…');
        try {
          await startEngine();
          setPrimaryError(null);
          setIsAnalyzing(workspaceRef.current === 'study');
          setInstallProgressMessage('');
          await refreshEngineLabel();
          setStatusMessage('本地引擎导入成功并已启用');
        } catch (startErr) {
          const msg =
            String(startErr).replace(/^Error:\s*/, '') || '引擎已导入但无法启动（格式或平台不兼容）';
          setPrimaryError(msg);
          setIsAnalyzing(false);
          setInstallProgressMessage('');
          await refreshEngineLabel();
          setStatusMessage(msg);
        }
      } catch (e) {
        setEngineStatus(prevStatus);
        setInstallProgress(0);
        setInstallProgressMessage('');
        setPrimaryError(null);
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '导入本地引擎失败');
      }
    })();
  }, [engineStatus, refreshEngineLabel, setStatusMessage, workspaceRef]);

  const handleOpenEngineGuidePage = useCallback(() => {
    void openEngineGuidePage().catch((e) => {
      setStatusMessage(String(e).replace(/^Error:\s*/, '') || '无法打开外部引擎接入指南');
    });
  }, [setStatusMessage]);

  const handlePickLocalEngine = useCallback(() => {
    void (async () => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法选择本地引擎 · 请使用桌面客户端');
        return;
      }
      try {
        const path = await pickEngineBinary();
        if (!path) {
          setStatusMessage('未选择引擎文件');
          return;
        }
        const dto = await setEngineConfig({ path, protocol: engineProtocol });
        setEnginePath(dto.path ?? path);
        setEngineWorkDir(dto.workingDir ?? '');
        setEvalFile(dto.evalFile ?? '');
        setPrimaryConfigNonce((n) => n + 1);
        setEngineStatus('ready');
        setPrimaryError(null);
        try {
          await startEngine();
          setPrimaryError(null);
          await refreshEngineLabel();
          setIsAnalyzing(workspaceRef.current === 'study');
          setStatusMessage(`已使用本地引擎：${path}`);
        } catch (startErr) {
          const msg =
            String(startErr).replace(/^Error:\s*/, '') || '引擎已配置但无法启动（格式或平台不兼容）';
          setPrimaryError(msg);
          setIsAnalyzing(false);
          await refreshEngineLabel();
          setStatusMessage(msg);
        }
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '配置引擎失败');
      }
    })();
  }, [engineProtocol, refreshEngineLabel, setStatusMessage, workspaceRef]);

  const handleUseBuiltinEngine = useCallback(() => {
    void (async () => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览不支持内置原生引擎 · 请使用桌面客户端');
        return;
      }
      try {
        await useBuiltinEngine();
        setEnginePath(BUILTIN_ENGINE_PATH);
        setEngineWorkDir('');
        setEvalFile('');
        setEngineProtocol('uci');
        setPrimaryConfigNonce((n) => n + 1);
        setEngineStatus('ready');
        setPrimaryError(null);
        await refreshEngineLabel();
        if (workspaceRef.current === 'study') setIsAnalyzing(true);
        setStatusMessage('已切换至象棋X 引擎');
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '切换内置引擎失败');
      }
    })();
  }, [refreshEngineLabel, setStatusMessage, workspaceRef]);

  const handleResetEngineMissing = useCallback(() => {
    setEngineStatus('missing');
    setInstallProgress(0);
    setInstallProgressMessage('');
    setPrimaryError(null);
    setIsAnalyzing(false);
    setThreatRadarEnabled(false);
    setMultiPvData({ lines: [], arrows: [] });
    void stopLiveAnalysis();
    setStatusMessage('已标记为未安装（未删除本机文件）');
  }, [setStatusMessage]);

  const handleRetryPrimaryEngine = useCallback(() => {
    if (engineStatus !== 'ready') {
      setStatusMessage('主引擎未就绪，请先导入或选择引擎');
      return;
    }
    setPrimaryError(null);
    setPrimaryConfigNonce((n) => n + 1);
    if (workspaceRef.current === 'study') {
      setIsAnalyzing(true);
      setStatusMessage('正在重新启动主引擎…');
    } else {
      void (async () => {
        try {
          await startEngine();
          setPrimaryError(null);
          setStatusMessage('主引擎已重新启动');
          await refreshEngineLabel();
        } catch (e) {
          const msg = String(e).replace(/^Error:\s*/, '') || '主引擎启动失败';
          setPrimaryError(msg);
          setStatusMessage(msg);
        }
      })();
    }
  }, [engineStatus, refreshEngineLabel, setStatusMessage, workspaceRef]);

  const handlePickSecondaryEngine = useCallback(() => {
    void (async () => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法选择第二引擎');
        return;
      }
      let path: string | null = null;
      try {
        path = await pickEngineBinary();
      } catch (e) {
        const msg = String(e).replace(/^Error:\s*/, '') || '选择副引擎失败';
        setSecondaryError(msg);
        setStatusMessage(msg);
        return;
      }
      if (!path) return;
      setSecondaryEvalFile(undefined);
      setSecondaryDetectedProtocol(null);
      setSecondaryEngineReportedName('');
      setSecondaryError(null);
      setSecondaryStarted(false);
      setSecondaryEnginePath(path);
      setSecondaryRestartNonce((n) => n + 1);
      if (engineStatus === 'ready') {
        setCompareMode(true);
        if (workspaceRef.current === 'study' && !primaryError) setIsAnalyzing(true);
      }
    })();
  }, [engineStatus, primaryError, setStatusMessage, workspaceRef]);

  const handleImportSecondaryEngineArchive = useCallback(() => {
    void (async () => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法导入副引擎 · 请使用桌面客户端');
        return;
      }
      setStatusMessage('等待选择副引擎（.7z / .zip 或可执行文件）…');
      try {
        const imported = await runImportEngineArchive((_pct, msg) => {
          if (msg) setStatusMessage(msg);
        }, 'secondary');
        if (!imported) {
          setStatusMessage('未选择副引擎');
          return;
        }
        const path = imported.path ?? imported.resolved ?? '';
        if (!path) {
          setStatusMessage('副引擎导入后未解析到可执行文件');
          return;
        }
        setSecondaryEvalFile(imported.evalFile ?? undefined);
        setSecondaryDetectedProtocol(null);
        setSecondaryEngineReportedName('');
        setSecondaryError(null);
        setSecondaryStarted(false);
        setSecondaryEnginePath(path);
        setSecondaryRestartNonce((n) => n + 1);
        if (engineStatus === 'ready') {
          setCompareMode(true);
          if (workspaceRef.current === 'study' && !primaryError) setIsAnalyzing(true);
        }
        setStatusMessage('副引擎导入成功，正在启动…');
      } catch (e) {
        setStatusMessage(String(e).replace(/^Error:\s*/, '') || '导入副引擎失败');
      }
    })();
  }, [engineStatus, primaryError, setStatusMessage, workspaceRef]);

  const handleUseBuiltinSecondaryEngine = useCallback(() => {
    if (!isTauriRuntime()) {
      setStatusMessage('浏览器预览不支持内置原生引擎 · 请使用桌面客户端');
      return;
    }
    setSecondaryEvalFile(undefined);
    setSecondaryEngineProtocol('uci');
    setSecondaryDetectedProtocol(null);
    setSecondaryEngineReportedName('象棋X 引擎');
    setSecondaryError(null);
    setSecondaryStarted(false);
    setSecondaryEnginePath(BUILTIN_ENGINE_PATH);
    setSecondaryRestartNonce((n) => n + 1);
    if (engineStatus === 'ready') {
      setCompareMode(true);
      if (workspaceRef.current === 'study' && !primaryError) setIsAnalyzing(true);
    }
    setStatusMessage('已将副引擎设为象棋X 内置引擎');
  }, [engineStatus, primaryError, setStatusMessage, workspaceRef]);

  const handleRetrySecondaryEngine = useCallback(() => {
    setSecondaryError(null);
    setSecondaryStarted(false);
    setSecondaryRestartNonce((n) => n + 1);
  }, []);

  const handleClearSecondaryEngine = useCallback(() => {
    setCompareMode(false);
    setSecondaryStarted(false);
    setSecondaryStarting(false);
    setSecondaryError(null);
    setSecondaryEnginePath('');
    setSecondaryEvalFile(undefined);
    setSecondaryDetectedProtocol(null);
    setSecondaryEngineReportedName('');
    setSecondaryLines([]);
    setSecondaryAnalysisFen('');
    resetEngineTelemetry('secondary');
    void stopSecondaryEngine().catch(() => {});
    if (isTauriRuntime()) {
      void setSecondaryEngineConfig({ path: '' }).catch(() => {});
    }
  }, []);

  const handleChangeEngineProtocol = useCallback(
    (nextProto: EngineProtocolPref) => {
      setEngineProtocol(nextProto);
      if (!isTauriRuntime()) return;
      void (async () => {
        try {
          const cfg = await getEngineConfig();
          const targetPath = cfg?.path || cfg?.resolved;
          if (!targetPath) return;
          await setEngineConfig({
            path: targetPath,
            workingDir: cfg?.workingDir ?? undefined,
            evalFile: cfg?.evalFile ?? undefined,
            protocol: nextProto,
          });
          setPrimaryConfigNonce((n) => n + 1);
          setEngineDetectedProtocol(null);
          await refreshEngineLabel();
          setStatusMessage(`已切换主引擎协议模式为 ${nextProto.toUpperCase()}`);
        } catch (e) {
          setStatusMessage(String(e).replace(/^Error:\s*/, '') || '切换引擎协议失败');
        }
      })();
    },
    [refreshEngineLabel, setStatusMessage],
  );

  const handleChangeSecondaryProtocol = useCallback((nextProto: EngineProtocolPref) => {
    setSecondaryEngineProtocol(nextProto);
    setSecondaryDetectedProtocol(null);
  }, []);

  const handleSavePrimaryProfile = useCallback(() => {
    void (async () => {
      const cfg = await getEngineConfig();
      const targetPath = cfg?.path || cfg?.resolved;
      if (!targetPath) {
        setStatusMessage('当前未检测到本地主引擎路径，无法保存档案');
        return;
      }
      const nextProfile: EngineProfilePref = {
        id: `prof-${Date.now()}`,
        name: engineLabel || friendlyEngineName(targetPath),
        path: targetPath,
        protocol: engineProtocol,
        evalFile: cfg?.evalFile ?? undefined,
      };
      setEngineProfiles((prev) => {
        const filtered = prev.filter((p) => p.path !== nextProfile.path);
        return [nextProfile, ...filtered];
      });
      setStatusMessage(`已保存引擎档案「${nextProfile.name}」`);
    })();
  }, [engineLabel, engineProtocol, setStatusMessage]);

  const handleSaveSecondaryProfile = useCallback(() => {
    if (!secondaryEnginePath) {
      setStatusMessage('当前未配置第二引擎路径，无法保存档案');
      return;
    }
    const displayName =
      secondaryEngineReportedName ||
      friendlyEngineName(secondaryEnginePath.split(/[/\\]/).pop() || secondaryEnginePath);
    const nextProfile: EngineProfilePref = {
      id: `prof-${Date.now()}`,
      name: displayName,
      path: secondaryEnginePath,
      protocol: secondaryEngineProtocol,
      evalFile: secondaryEvalFile,
    };
    setEngineProfiles((prev) => {
      const filtered = prev.filter((p) => p.path !== nextProfile.path);
      return [nextProfile, ...filtered];
    });
    setStatusMessage(`已将副引擎保存为档案「${nextProfile.name}」`);
  }, [
    secondaryEnginePath,
    secondaryEngineReportedName,
    secondaryEngineProtocol,
    secondaryEvalFile,
    setStatusMessage,
  ]);

  const handleActivateProfile = useCallback(
    (profile: EngineProfilePref) => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法切换本地引擎档案');
        return;
      }
      void (async () => {
        try {
          setEngineProtocol(profile.protocol);
          const dto = await setEngineConfig({
            path: profile.path,
            evalFile: profile.evalFile,
            protocol: profile.protocol,
          });
          setEnginePath(dto.path ?? profile.path);
          setEngineWorkDir(dto.workingDir ?? '');
          setEvalFile(dto.evalFile ?? profile.evalFile ?? '');
          setPrimaryConfigNonce((n) => n + 1);
          setEngineStatus('ready');
          setEngineDetectedProtocol(null);
          setPrimaryError(null);
          try {
            await startEngine();
            setPrimaryError(null);
            await refreshEngineLabel();
            if (workspaceRef.current === 'study') setIsAnalyzing(true);
            setStatusMessage(`已切换主引擎至档案「${profile.name}」`);
          } catch (startErr) {
            const msg =
              String(startErr).replace(/^Error:\s*/, '') || '引擎档案已加载但无法启动';
            setPrimaryError(msg);
            setIsAnalyzing(false);
            await refreshEngineLabel();
            setStatusMessage(msg);
          }
        } catch (e) {
          setStatusMessage(String(e).replace(/^Error:\s*/, '') || '切换档案失败');
        }
      })();
    },
    [refreshEngineLabel, setStatusMessage, workspaceRef],
  );

  const handleActivateSecondaryProfile = useCallback(
    (profile: EngineProfilePref) => {
      if (!isTauriRuntime()) {
        setStatusMessage('浏览器预览无法切换本地引擎档案');
        return;
      }
      setSecondaryEngineProtocol(profile.protocol);
      setSecondaryEvalFile(profile.evalFile);
      setSecondaryDetectedProtocol(null);
      setSecondaryEngineReportedName('');
      setSecondaryError(null);
      setSecondaryStarted(false);
      setSecondaryEnginePath(profile.path);
      setSecondaryRestartNonce((n) => n + 1);
      if (engineStatus === 'ready') {
        setCompareMode(true);
        if (workspaceRef.current === 'study') setIsAnalyzing(true);
      }
      setStatusMessage(`已将档案「${profile.name}」挂载为副引擎`);
    },
    [engineStatus, setStatusMessage, workspaceRef],
  );

  const handleRemoveProfile = useCallback((id: string) => {
    setEngineProfiles((prev) => prev.filter((p) => p.id !== id));
  }, []);

  // Local tactical threat radar (zero engine preemption)
  const threatArrow = useThreatRadar({
    enabled: threatRadarEnabled,
    workspace,
    pieces: deferredPieces,
    turn: deferredTurn,
  });

  const dualStreamActive =
    compareMode &&
    isAnalyzing &&
    workspace === 'study' &&
    bothEnginesReady &&
    !linkActive &&
    !reviewBusy;
  const effectiveDualSplit = dualStreamActive && splitDualResources;

  // Resource budget allocation, Observe headroom, and idle worker release when Study is idle or AutoPlay runs
  const shouldReleaseIdleWorkers =
    (linkActive || !isAnalyzing || workspace !== 'study') &&
    !reviewBusy &&
    !reviewBusyRef?.current;
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let alive = true;
    const parsedT = Number.parseInt(engineThreads.trim(), 10);
    const parsedH = Number.parseInt(engineHashMb.trim(), 10);
    void setEngineResourceBudget({
      threads: Number.isFinite(parsedT) && parsedT > 0 ? parsedT : null,
      hashMb: Number.isFinite(parsedH) && parsedH > 0 ? parsedH : null,
      splitOnDual: splitDualResources,
      dualActive: dualStreamActive,
      linkObserveActive,
      releaseIdleWorkers: shouldReleaseIdleWorkers,
    }).then((res) => {
      if (alive && res) {
        setEffectiveThreads(res.threadsPerSlot ?? null);
        setEffectiveHashMb(res.hashMbPerSlot ?? null);
      }
    });
    return () => {
      alive = false;
    };
  }, [
    engineThreads,
    engineHashMb,
    splitDualResources,
    dualStreamActive,
    linkObserveActive,
    shouldReleaseIdleWorkers,
  ]);

  // Configure & warm-start secondary engine when path or protocol preference changes
  useEffect(() => {
    if (!secondaryEnginePath || !isTauriRuntime()) {
      setSecondaryStarted(false);
      setSecondaryStarting(false);
      setSecondaryError(null);
      return;
    }
    let cancelled = false;
    setSecondaryStarting(true);
    setSecondaryError(null);
    void (async () => {
      try {
        await setSecondaryEngineConfig({
          path: secondaryEnginePath,
          evalFile: secondaryEvalFile,
          protocol: secondaryEngineProtocol,
        });
        await startSecondaryEngine();
        if (cancelled) return;
        const secCfg = await getSecondaryEngineConfig();
        if (!cancelled) {
          setSecondaryDetectedProtocol(secCfg?.detectedProtocol ?? null);
          setSecondaryEngineReportedName(
            secCfg?.engineName ? friendlyEngineName(secCfg.engineName) : '',
          );
          setSecondaryStarting(false);
          setSecondaryError(null);
          setSecondaryStarted(true);
        }
      } catch (e) {
        if (!cancelled) {
          const msg = String(e).replace(/^Error:\s*/, '') || '第二引擎未能启动';
          setSecondaryStarting(false);
          setSecondaryStarted(false);
          setSecondaryDetectedProtocol(null);
          setSecondaryEngineReportedName('');
          setSecondaryError(msg);
          setStatusMessage(msg);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [
    secondaryEnginePath,
    secondaryEvalFile,
    secondaryEngineProtocol,
    secondaryRestartNonce,
    setStatusMessage,
  ]);

  const currentFenClock = useMemo(
    () => fenClocksFromLinearMoves(mainMoves, currentPly, sessionStartTurn),
    [mainMoves, currentPly, sessionStartTurn],
  );
  const currentAnalysisFen = useMemo(
    () => boardFen(deferredPieces, deferredTurn, currentFenClock),
    [deferredPieces, deferredTurn, currentFenClock],
  );
  const currentAnalysisPiecesRef = useRef({
    pieces: deferredPieces,
    turn: deferredTurn,
    fenClock: currentFenClock,
  });
  currentAnalysisPiecesRef.current = {
    pieces: deferredPieces,
    turn: deferredTurn,
    fenClock: currentFenClock,
  };

  // Bounded LRU cache of settled budgeted/depth analysis results keyed by FEN + search params
  const settledCacheRef = useRef<
    Map<string, { fen: string; lines: MultiPVLine[]; arrows: MultiPVArrow[] }>
  >(new Map());

  // Cross-platform vision latency p95 backpressure hysteresis during Link Observe
  const highLatencySinceRef = useRef<number | null>(null);
  const lowLatencySinceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!linkObserveActive) {
      highLatencySinceRef.current = null;
      lowLatencySinceRef.current = null;
      setBackpressureActive(false);
      setObserveDeepOverride(false);
      return;
    }
    if (linkLatencyP95Ms == null) return;
    const now = Date.now();
    if (!backpressureActive) {
      lowLatencySinceRef.current = null;
      if (linkLatencyP95Ms > OBSERVE_BACKPRESSURE_HIGH_MS) {
        if (highLatencySinceRef.current === null) {
          highLatencySinceRef.current = now;
        }
        const remaining = OBSERVE_BACKPRESSURE_TRIGGER_MS - (now - highLatencySinceRef.current);
        if (remaining <= 0) {
          highLatencySinceRef.current = null;
          setBackpressureActive(true);
          setObserveDeepOverride(false);
          setStatusMessage('识别延迟偏高，已临时降低观棋拆棋强度以保证同步流畅');
          return;
        }
        const timer = window.setTimeout(() => {
          highLatencySinceRef.current = null;
          setBackpressureActive(true);
          setObserveDeepOverride(false);
          setStatusMessage('识别延迟偏高，已临时降低观棋拆棋强度以保证同步流畅');
        }, remaining);
        return () => window.clearTimeout(timer);
      } else {
        highLatencySinceRef.current = null;
      }
    } else {
      highLatencySinceRef.current = null;
      if (linkLatencyP95Ms < OBSERVE_BACKPRESSURE_LOW_MS) {
        if (lowLatencySinceRef.current === null) {
          lowLatencySinceRef.current = now;
        }
        const remaining = OBSERVE_BACKPRESSURE_RECOVER_MS - (now - lowLatencySinceRef.current);
        if (remaining <= 0) {
          lowLatencySinceRef.current = null;
          setBackpressureActive(false);
          return;
        }
        const timer = window.setTimeout(() => {
          lowLatencySinceRef.current = null;
          setBackpressureActive(false);
        }, remaining);
        return () => window.clearTimeout(timer);
      } else {
        lowLatencySinceRef.current = null;
      }
    }
  }, [linkObserveActive, linkLatencyP95Ms, backpressureActive, setStatusMessage]);

  // One-shot deep analysis override in Observe auto-resets when the board advances
  useEffect(() => {
    if (linkObserveActive) {
      setObserveDeepOverride(false);
    }
  }, [currentAnalysisFen, linkObserveActive]);

  const liveSearch = useMemo(
    () =>
      resolveStudyLiveSearch({
        depthCeiling,
        scrubGlance: linkObserveActive ? false : scrubGlance,
        linkObserveActive,
        syncStudyStrength,
        observeDeepOverride,
        backpressureActive,
      }),
    [
      depthCeiling,
      scrubGlance,
      linkObserveActive,
      syncStudyStrength,
      observeDeepOverride,
      backpressureActive,
    ],
  );
  const effectiveMultiPv = useMemo<1 | 2 | 3>(() => {
    if (linkMiniActive) {
      return 1;
    }
    const cap = liveSearch?.multipvCap;
    if (cap != null) {
      return Math.min(multiPvCount, cap) as 1 | 2 | 3;
    }
    return multiPvCount;
  }, [linkMiniActive, multiPvCount, liveSearch?.multipvCap]);

  // Primary engine live MultiPV stream (keyed by stable FEN string so background mainMoves updates do not restart)
  useEffect(() => {
    let stop: (() => void) | undefined;
    let cancelled = false;
    if (
      engineStatus !== 'ready' ||
      !isAnalyzing ||
      workspace !== 'study' ||
      linkActive ||
      reviewBusy ||
      !liveSearch
    ) {
      setMultiPvData({ lines: [], arrows: [] });
      setAnalysisFen('');
      setIsSettled(false);
      resetEngineTelemetry('primary');
      // Only stop a stream this effect started. A blanket stop on every play-mode
      // position change aborts the in-flight 大师 search and returns a depth-1 move.
      // Also never send engine_stop when whole-game review is starting/running,
      // because stop_slot bumps review_gen in Rust and would cancel the review channel.
      if (studyStreamActiveRef.current && !reviewBusy && !reviewBusyRef?.current) {
        studyStreamActiveRef.current = false;
        void stopLiveAnalysis();
      } else if (reviewBusy || reviewBusyRef?.current) {
        studyStreamActiveRef.current = false;
      }
      return;
    }

    const cacheable = liveSearch.mode === 'budget' || liveSearch.mode === 'depth';
    const cacheKey = `${currentAnalysisFen}|${effectiveMultiPv}|${liveSearch.mode}|${liveSearch.thinkdepth}|${liveSearch.moveTimeMs}|${primaryConfigNonce}`;
    if (cacheable) {
      const cached = settledCacheRef.current.get(cacheKey);
      if (cached) {
        setAnalysisFen(cached.fen);
        setMultiPvData({ lines: cached.lines, arrows: cached.arrows });
        setIsSettled(true);
        if (studyStreamActiveRef.current) {
          studyStreamActiveRef.current = false;
          void stopLiveAnalysis();
        }
        return;
      }
    }

    const nowMs = Date.now();
    const msSincePrevFen = lastFenChangeAtRef.current > 0 ? nowMs - lastFenChangeAtRef.current : 1000;
    lastFenChangeAtRef.current = nowMs;
    const debounceMs = resolveStudyDebounceMs(msSincePrevFen, linkObserveActive);

    analysisStartedAtRef.current = nowMs;
    studyStreamActiveRef.current = true;
    setIsSettled(false);
    resetEngineTelemetry('primary');
    let latestData: { fen: string; lines: MultiPVLine[]; arrows: MultiPVArrow[] } | null = null;

    const timer = window.setTimeout(() => {
      const snap = currentAnalysisPiecesRef.current;
      void (async () => {
        try {
          const stopFn = await startLiveAnalysis({
            pieces: snap.pieces,
            turn: snap.turn,
            fenClock: snap.fenClock,
            multipv: effectiveMultiPv,
            mode: liveSearch.mode,
            thinkdepth: liveSearch.thinkdepth,
            moveTimeMs: liveSearch.moveTimeMs,
            onUpdate: (data) => {
              if (cancelled) return;
              latestData = data;
              if (data.lines.length > 0) {
                publishEngineTelemetry('primary', {
                  depth: Math.max(...data.lines.map((l) => l.depth)),
                  selDepth: Math.max(...data.lines.map((l) => l.selDepth ?? l.depth)),
                  nodes: Math.max(...data.lines.map((l) => l.nodes ?? 0)),
                  nps: Math.max(...data.lines.map((l) => l.nps)),
                  hashfull: Math.max(...data.lines.map((l) => l.hashfull ?? 0)),
                  elapsedMs: Date.now() - analysisStartedAtRef.current,
                });
              }
              const prev = liveAnalysisRef.current;
              const linesUnchanged =
                prev.fen === data.fen &&
                prev.lines.length === data.lines.length &&
                prev.lines.every((p, idx) => {
                  const n = data.lines[idx];
                  return (
                    p.multipv === n.multipv &&
                    p.depth === n.depth &&
                    p.scoreCp === n.scoreCp &&
                    p.mate === n.mate &&
                    p.bound === n.bound &&
                    p.summaryText === n.summaryText &&
                    p.pvMoves.length === n.pvMoves.length &&
                    p.pvMoves.every((m, mi) => m === n.pvMoves[mi])
                  );
                });
              if (!linesUnchanged) {
                setAnalysisFen(data.fen);
                setMultiPvData({ lines: data.lines, arrows: data.arrows });
              }
            },
            onDone: () => {
              if (cancelled) return;
              studyStreamActiveRef.current = false;
              setIsSettled(true);
              patchEngineElapsed('primary', Date.now() - analysisStartedAtRef.current);
              if (cacheable && latestData && latestData.lines.length > 0) {
                const map = settledCacheRef.current;
                map.delete(cacheKey);
                map.set(cacheKey, latestData);
                if (map.size > 32) {
                  const oldest = map.keys().next().value;
                  if (oldest !== undefined) map.delete(oldest);
                }
              }
            },
            onError: (msg) => {
              if (cancelled) return;
              studyStreamActiveRef.current = false;
              setIsSettled(false);
              setIsAnalyzing(false);
              setMultiPvData({ lines: [], arrows: [] });
              setAnalysisFen('');
              resetEngineTelemetry('primary');
              const text = `主引擎异常退出：${msg}`;
              setPrimaryError(text);
              setStatusMessage(text);
            },
          });
          if (cancelled) {
            stopFn();
            return;
          }
          stop = stopFn;
          setPrimaryError(null);
          void refreshEngineLabel();
        } catch (e) {
          if (!cancelled) {
            studyStreamActiveRef.current = false;
            setIsSettled(false);
            setIsAnalyzing(false);
            setMultiPvData({ lines: [], arrows: [] });
            setAnalysisFen('');
            resetEngineTelemetry('primary');
            const msg = String(e).replace(/^Error:\s*/, '') || '分析失败';
            setPrimaryError(msg);
            setStatusMessage(msg);
          }
        }
      })();
    }, debounceMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stop?.();
    };
  }, [
    engineStatus,
    isAnalyzing,
    workspace,
    linkActive,
    linkObserveActive,
    reviewBusy,
    currentAnalysisFen,
    effectiveMultiPv,
    liveSearch,
    engineThreads,
    engineHashMb,
    effectiveDualSplit,
    primaryConfigNonce,
    refreshEngineLabel,
    setStatusMessage,
  ]);

  useEffect(() => {
    const primaryRunning = !isSettled;
    const secondaryRunning = compareMode && secondaryStarted && !secondarySettled;
    if (
      !isAnalyzing ||
      (!primaryRunning && !secondaryRunning) ||
      engineStatus !== 'ready' ||
      workspace !== 'study' ||
      linkActive ||
      reviewBusy
    ) {
      return;
    }
    const timer = window.setInterval(() => {
      const now = Date.now();
      if (primaryRunning) {
        patchEngineElapsed('primary', now - analysisStartedAtRef.current);
      }
      if (secondaryRunning) {
        patchEngineElapsed('secondary', now - secondaryStartedAtRef.current);
      }
    }, 500);
    return () => window.clearInterval(timer);
  }, [
    isAnalyzing,
    isSettled,
    secondarySettled,
    engineStatus,
    workspace,
    linkActive,
    reviewBusy,
    compareMode,
    secondaryStarted,
  ]);

  // Secondary compare stream
  useEffect(() => {
    if (
      !compareMode ||
      !isAnalyzing ||
      workspace !== 'study' ||
      !secondaryStarted ||
      linkActive ||
      reviewBusy ||
      !liveSearch
    ) {
      setSecondaryLines([]);
      setSecondaryAnalysisFen('');
      setSecondarySettled(false);
      resetEngineTelemetry('secondary');
      if (!reviewBusy) {
        void stopSecondaryLiveAnalysis();
      }
      return;
    }
    let stop: (() => void) | undefined;
    let cancelled = false;
    secondaryStartedAtRef.current = Date.now();
    setSecondarySettled(false);
    resetEngineTelemetry('secondary');
    const secElapsed =
      lastFenChangeAtRef.current > 0 ? Date.now() - lastFenChangeAtRef.current : 1000;
    const debounceMs = resolveStudyDebounceMs(secElapsed, linkObserveActive);
    const timer = window.setTimeout(() => {
      const snap = currentAnalysisPiecesRef.current;
      void (async () => {
        try {
          const stopFn = await startSecondaryLiveAnalysis({
            pieces: snap.pieces,
            turn: snap.turn,
            fenClock: snap.fenClock,
            multipv: effectiveMultiPv,
            mode: liveSearch.mode,
            thinkdepth: liveSearch.thinkdepth,
            moveTimeMs: liveSearch.moveTimeMs,
            onUpdate: (data) => {
              if (cancelled) return;
              if (data.lines.length > 0) {
                setSecondaryError((prev) => (prev ? null : prev));
                publishEngineTelemetry('secondary', {
                  depth: Math.max(...data.lines.map((l) => l.depth)),
                  selDepth: Math.max(...data.lines.map((l) => l.selDepth ?? l.depth)),
                  nodes: Math.max(...data.lines.map((l) => l.nodes ?? 0)),
                  nps: Math.max(...data.lines.map((l) => l.nps)),
                  hashfull: Math.max(...data.lines.map((l) => l.hashfull ?? 0)),
                  elapsedMs: Date.now() - secondaryStartedAtRef.current,
                });
              }
              const prev = secondaryLiveRef.current;
              const linesUnchanged =
                prev.fen === data.fen &&
                prev.lines.length === data.lines.length &&
                prev.lines.every((p, idx) => {
                  const n = data.lines[idx];
                  return (
                    p.multipv === n.multipv &&
                    p.depth === n.depth &&
                    p.scoreCp === n.scoreCp &&
                    p.mate === n.mate &&
                    p.bound === n.bound &&
                    p.summaryText === n.summaryText &&
                    p.pvMoves.length === n.pvMoves.length &&
                    p.pvMoves.every((m, mi) => m === n.pvMoves[mi])
                  );
                });
              if (!linesUnchanged) {
                setSecondaryAnalysisFen(data.fen);
                setSecondaryLines(data.lines);
              }
            },
            onDone: () => {
              if (cancelled) return;
              setSecondarySettled(true);
              patchEngineElapsed('secondary', Date.now() - secondaryStartedAtRef.current);
            },
            onError: (msg) => {
              if (cancelled) return;
              setSecondarySettled(false);
              setSecondaryLines([]);
              setSecondaryAnalysisFen('');
              resetEngineTelemetry('secondary');
              setSecondaryError(msg || '第二引擎意外退出');
              setStatusMessage(`第二引擎异常退出：${msg}`);
            },
          });
          if (cancelled) {
            stopFn();
            return;
          }
          stop = stopFn;
          const secCfg = await getSecondaryEngineConfig();
          if (!cancelled && secCfg) {
            setSecondaryDetectedProtocol(secCfg.detectedProtocol ?? null);
            if (secCfg.engineName) {
              setSecondaryEngineReportedName(friendlyEngineName(secCfg.engineName));
            }
          }
        } catch (e) {
          if (!cancelled) {
            const msg = String(e).replace(/^Error:\s*/, '') || '第二引擎分析失败';
            setSecondaryLines([]);
            setSecondaryAnalysisFen('');
            resetEngineTelemetry('secondary');
            setSecondaryError(msg);
            setStatusMessage(msg);
          }
        }
      })();
    }, debounceMs);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      stop?.();
    };
  }, [
    compareMode,
    isAnalyzing,
    workspace,
    secondaryStarted,
    linkActive,
    linkObserveActive,
    reviewBusy,
    currentAnalysisFen,
    effectiveMultiPv,
    liveSearch,
    engineThreads,
    engineHashMb,
    effectiveDualSplit,
    setStatusMessage,
  ]);

  useEffect(() => {
    return () => {
      void stopLiveAnalysis();
      void stopSecondaryLiveAnalysis();
    };
  }, []);

  useEffect(() => {
    liveAnalysisRef.current = { fen: analysisFen, lines: multiPvData.lines };
  }, [analysisFen, multiPvData]);

  useEffect(() => {
    secondaryLiveRef.current = { fen: secondaryAnalysisFen, lines: secondaryLines };
  }, [secondaryAnalysisFen, secondaryLines]);

  // Real-time move quality annotation once post-move search reaches trustworthy depth
  useEffect(() => {
    const pendingIdx = pendingQualityRef.current.findIndex((p) => p.fen === analysisFen);
    if (pendingIdx < 0) return;
    const pending = pendingQualityRef.current[pendingIdx];
    const top = multiPvData.lines.find((l) => l.multipv === 1) ?? multiPvData.lines[0];
    if (!top) return;
    const minDepthMet =
      top.depth >= LIVE_QUALITY_MIN_AFTER_DEPTH || top.mate !== undefined || isSettled;
    if (!minDepthMet) return;
    pendingQualityRef.current = pendingQualityRef.current.filter((_, i) => i !== pendingIdx);
    const isBest = pending.playedUci === pending.bestUci;
    const afterRedCp =
      typeof top.mate === 'number'
        ? top.mate > 0
          ? 100_000 - Math.max(1, Math.abs(top.mate))
          : -(100_000 - Math.max(1, Math.abs(top.mate)))
        : Math.round(top.scoreCp * 100);
    const lossCp = lossForMove({
      mover: pending.mover,
      beforeRed: pending.beforeRedCp,
      afterRed: afterRedCp,
      played: pending.playedUci,
      bestmove: pending.bestUci,
    });
    const isBrilliant =
      isBest &&
      isBrilliantBestMove({
        ply: pending.ply,
        mover: pending.mover,
        beforeRed: pending.beforeRedCp,
        afterRed: afterRedCp,
        fenBefore: pending.fenBefore ?? '',
      });
    const quality = qualityFromLoss(lossCp, isBest, isBrilliant);
    const evalScore = top.scoreCp;
    const mateIn = top.mate;
    const patch = (list: MoveRecord[]) =>
      list.map((m) =>
        m.ply === pending.ply && moveToUci(m.from, m.to) === pending.playedUci
          ? { ...m, quality, evalScore, ...(mateIn !== undefined ? { mateIn } : {}) }
          : m,
      );
    setMainMoves((prev) => patch(prev));
    setVariationMoves((prev) => (prev ? patch(prev) : prev));
    if (workspaceRef.current === 'study') {
      setStudyMoveTree((prevTree) => {
        let changed = false;
        const nextNodes: MoveTreeState['nodes'] = {};
        for (const [nid, node] of Object.entries(prevTree.nodes)) {
          if (
            node.move &&
            node.move.ply === pending.ply &&
            moveToUci(node.move.from, node.move.to) === pending.playedUci
          ) {
            changed = true;
            nextNodes[nid] = {
              ...node,
              move: {
                ...node.move,
                quality,
                evalScore,
                ...(mateIn !== undefined ? { mateIn } : {}),
              },
            };
          } else {
            nextNodes[nid] = node;
          }
        }
        return changed ? { ...prevTree, nodes: nextNodes } : prevTree;
      });
    }
  }, [analysisFen, multiPvData, isSettled, setMainMoves, setVariationMoves, setStudyMoveTree, workspaceRef]);

  const liveFen = useMemo(
    () => boardFenWithHistory(pieces, turn, mainMoves, currentPly, sessionStartTurn),
    [pieces, turn, mainMoves, currentPly, sessionStartTurn],
  );
  const analysisFresh = analysisFen !== '' && analysisFen === liveFen;
  const secondaryFresh = secondaryAnalysisFen !== '' && secondaryAnalysisFen === liveFen;
  const freshSecondaryLines = secondaryFresh ? secondaryLines : [];
  const secondaryIsBuiltin = secondaryEnginePath === BUILTIN_ENGINE_PATH;
  const secondaryEngineName =
    secondaryEngineReportedName ||
    (secondaryIsBuiltin
      ? '象棋X 引擎'
      : secondaryEnginePath
        ? friendlyEngineName(secondaryEnginePath.split(/[/\\]/).pop() || '')
        : '');
  const compareReason =
    engineStatus !== 'ready' ? '主引擎未就绪，请先安装或配置主引擎' : null;

  const primaryArrow = analysisFresh ? multiPvData.arrows[0] : undefined;
  const secondaryTopLine = freshSecondaryLines[0];
  const secondaryFirst = secondaryTopLine?.firstMove;
  const movesAgree =
    compareMode &&
    !!primaryArrow &&
    !!secondaryFirst &&
    primaryArrow.from.row === secondaryFirst.from.row &&
    primaryArrow.from.col === secondaryFirst.from.col &&
    primaryArrow.to.row === secondaryFirst.to.row &&
    primaryArrow.to.col === secondaryFirst.to.col;
  const displayArrows = useMemo(() => {
    if (!analysisFresh || multiPvData.arrows.length === 0) return [];
    const visibleCount = compareMode ? 1 : effectiveMultiPv;
    return multiPvData.arrows.slice(0, visibleCount).map((arrow, idx) =>
      idx === 0
        ? { ...arrow, isConsensus: movesAgree && freshSecondaryLines.length > 0 }
        : arrow,
    );
  }, [analysisFresh, multiPvData.arrows, compareMode, effectiveMultiPv, movesAgree, freshSecondaryLines.length]);
  const secondaryPvArrow = useMemo(() => {
    if (!compareMode || !secondaryFresh || !secondaryFirst || !secondaryTopLine || movesAgree) {
      return null;
    }
    const scoreText =
      secondaryTopLine.mate !== undefined
        ? `${secondaryTopLine.mate >= 0 ? '红杀' : '黑杀'}${Math.max(1, Math.abs(secondaryTopLine.mate))}`
        : `${secondaryTopLine.scoreCp >= 0 ? '+' : ''}${secondaryTopLine.scoreCp.toFixed(2)}`;
    return {
      rank: 2,
      from: secondaryFirst.from,
      to: secondaryFirst.to,
      scoreText,
      notation: secondaryFirst.notation,
      isSecondaryEngine: true,
    };
  }, [compareMode, secondaryFresh, secondaryFirst, secondaryTopLine, movesAgree]);

  return {
    engineStatus,
    setEngineStatus,
    primaryError,
    installProgress,
    installProgressMessage,
    engineLabel,
    engineFullName,
    engineIsBuiltin,
    builtinBookName,
    builtinTbReady,
    enginePath,
    engineWorkDir,
    evalFile,
    engineProtocol,
    engineDetectedProtocol,
    secondaryEnginePath,
    secondaryEngineName,
    secondaryIsBuiltin,
    secondaryEngineProtocol,
    secondaryDetectedProtocol,
    secondaryStarted,
    secondaryStarting,
    secondaryError,
    bothEnginesReady,
    compareMode,
    setCompareMode,
    compareReason,
    engineThreads,
    setEngineThreads,
    engineHashMb,
    setEngineHashMb,
    splitDualResources,
    setSplitDualResources,
    engineProfiles,
    isAnalyzing,
    setIsAnalyzing,
    startupAnalysisMode,
    setStartupAnalysisMode,
    lastAnalysisEnabled,
    setLastAnalysisEnabled,
    multiPvCount,
    setMultiPvCount,
    depthCeiling,
    setDepthCeiling,
    syncStudyStrength,
    setSyncStudyStrength,
    observeDeepOverride,
    setObserveDeepOverride,
    backpressureActive,
    isSettled,
    secondarySettled,
    effectiveThreads,
    effectiveHashMb,
    scrubGlance,
    threatRadarEnabled,
    setThreatRadarEnabled,
    threatArrow,
    streamTelemetry,
    multiPvData,
    analysisFen,
    analysisFresh,
    secondaryLines,
    freshSecondaryLines,
    secondaryFresh,
    displayArrows,
    secondaryPvArrow,
    liveAnalysisRef,
    pendingQualityRef,
    handleImportEngineArchive,
    handleImportSecondaryEngineArchive,
    handleUseBuiltinSecondaryEngine,
    handleOpenEngineGuidePage,
    handlePickLocalEngine,
    handleUseBuiltinEngine,
    handleResetEngineMissing,
    handleRetryPrimaryEngine,
    handlePickSecondaryEngine,
    handleRetrySecondaryEngine,
    handleClearSecondaryEngine,
    handleChangeEngineProtocol,
    handleChangeSecondaryProtocol,
    handleSavePrimaryProfile,
    handleSaveSecondaryProfile,
    handleActivateProfile,
    handleActivateSecondaryProfile,
    handleRemoveProfile,
    refreshEngineLabel,
  };
}
