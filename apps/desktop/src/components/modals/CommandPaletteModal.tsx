import React, { useMemo, useState } from 'react';
import { Search, X } from 'lucide-react';
import type { ActiveModalId, AppTheme, HelpManualTab, SettingsTabId, WorkspaceMode } from '../../types/xiangqi';

export interface CommandPaletteModalProps {
  appTheme: AppTheme;
  showBoardCoordinates: boolean;
  compareMode?: boolean;
  isAnalyzing?: boolean;
  workspace?: WorkspaceMode;
  onClose: () => void;
  onSwitchWorkspace: (ws: WorkspaceMode) => void;
  onOpenModal: (
    id: ActiveModalId,
    opts?: {
      importMode?: 'fen-pgn' | 'image';
      ioTab?: 'import' | 'export';
      libraryCategory?: string;
      helpTab?: HelpManualTab;
      settingsTab?: SettingsTabId;
    },
  ) => void;
  onToggleLectureSpoilerMask?: () => void;
  onToggleLiveAnalysis?: () => void;
  onStartGameReview?: () => void;
  onOpenAiCoach?: () => void;
  onAnalyzeThisGame?: () => void;
  onToggleCompareMode?: () => void;
  onTriggerHint: () => void;
  onMirrorStudyTree?: () => void;
  onPlayFromStudyPosition?: () => void;
  onEditStudyPosition?: () => void;
  onCopyCurrentFen?: () => void;
  onChangeAppTheme: (theme: AppTheme) => void;
  onChangeShowBoardCoordinates: (show: boolean) => void;
  onOpenWebsite?: () => void;
  onCheckForUpdates?: () => void;
}

export const CommandPaletteModal: React.FC<CommandPaletteModalProps> = ({
  appTheme,
  showBoardCoordinates,
  compareMode = false,
  isAnalyzing = false,
  workspace = 'study',
  onClose,
  onSwitchWorkspace,
  onOpenModal,
  onToggleLectureSpoilerMask,
  onToggleLiveAnalysis,
  onStartGameReview,
  onOpenAiCoach,
  onAnalyzeThisGame,
  onToggleCompareMode,
  onTriggerHint,
  onMirrorStudyTree,
  onPlayFromStudyPosition,
  onEditStudyPosition,
  onCopyCurrentFen,
  onChangeAppTheme,
  onChangeShowBoardCoordinates,
  onOpenWebsite,
  onCheckForUpdates,
}) => {
  const [cmdQuery, setCmdQuery] = useState('');

  const filteredCommands = useMemo(() => {
    const commands: { id: string; label: string; shortcut?: string; action: () => void }[] = [
      {
        id: 'cmd-study',
        label: '切换至「拆棋复盘」',
        shortcut: '1',
        action: () => {
          onSwitchWorkspace('study');
          onClose();
        },
      },
      {
        id: 'cmd-play',
        label: '开启「实战对弈」（人机 / 双人 · 让子与棋钟）',
        shortcut: '2',
        action: () => {
          onSwitchWorkspace('play');
          onClose();
        },
      },
      {
        id: 'cmd-setup',
        label: '打开「局面编辑」摆设自定义局面',
        shortcut: '3',
        action: () => {
          onSwitchWorkspace('setup');
          onClose();
        },
      },
      {
        id: 'cmd-endgame-library',
        label: '打开「棋谱库 · 残局排局专区」（七星聚会 / 野马操田等 12 局）',
        shortcut: 'K',
        action: () => {
          onOpenModal('library', { libraryCategory: 'endgame' });
        },
      },
      {
        id: 'cmd-mistakes-library',
        label: '打开「错题局面库」（盲测抽考与复习）',
        shortcut: 'W',
        action: () => {
          onOpenModal('library', { libraryCategory: 'mistakes' });
        },
      },
      {
        id: 'cmd-lecture-mask',
        label: '切换「讲棋防剧透遮罩」（隐去后续着法、引擎分值与棋盘画线）',
        shortcut: 'G',
        action: () => {
          onToggleLectureSpoilerMask?.();
          onClose();
        },
      },
      {
        id: 'cmd-live-analysis',
        label: isAnalyzing ? '停止分析（当前局面实时 MultiPV）' : '开始分析（当前局面实时 MultiPV）',
        shortcut: 'A',
        action: () => {
          onToggleLiveAnalysis?.();
          onClose();
        },
      },
      {
        id: 'cmd-ai-coach',
        label: '打开「AI 教练」面板（结合引擎主变流式讲棋）',
        action: () => {
          onOpenAiCoach?.();
          onClose();
        },
      },
      {
        id: 'cmd-ai-coach-settings',
        label: '配置 AI 教练模型与本地只读 MCP（设置中心）',
        action: () => {
          onOpenModal('settings', { settingsTab: 'ai-coach' });
        },
      },
      {
        id: 'cmd-game-review',
        label: '棋谱分析（整局批处理 → 复盘报告）',
        action: () => {
          onStartGameReview?.();
          onClose();
        },
      },
      {
        id: 'cmd-analyze-this-game',
        label: '分析本局（退出对弈后棋谱分析）',
        action: () => {
          if (workspace === 'play') {
            onAnalyzeThisGame?.();
          } else {
            onStartGameReview?.();
          }
          onClose();
        },
      },
      {
        id: 'cmd-game-info',
        label: '编辑对局信息（红黑棋手 / 赛事 / 开局）',
        shortcut: 'M',
        action: () => {
          onOpenModal('game-info');
        },
      },
      ...(onPlayFromStudyPosition
        ? [
            {
              id: 'cmd-play-from-study',
              label: '从此步人机演练（携带当前拆棋局面与引擎实战）',
              action: () => {
                onPlayFromStudyPosition();
                onClose();
              },
            },
          ]
        : []),
      ...(onEditStudyPosition
        ? [
            {
              id: 'cmd-edit-study-pos',
              label: '以当前局面摆子（同步当前盘面至「局面编辑」）',
              action: () => {
                onEditStudyPosition();
                onClose();
              },
            },
          ]
        : []),
      ...(onCopyCurrentFen
        ? [
            {
              id: 'cmd-copy-fen',
              label: '复制当前局面 FEN 到剪贴板',
              shortcut: '⇧⌘C',
              action: () => {
                onCopyCurrentFen();
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-export',
        label: '分享与导出（分享链接 / PGN / FEN）',
        shortcut: 'E',
        action: () => {
          onOpenModal('fen-pgn', { ioTab: 'export' });
        },
      },
      {
        id: 'cmd-import-fen',
        label: '导入 FEN / PGN 棋谱至「拆棋复盘」',
        shortcut: 'F',
        action: () => {
          onOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'import' });
        },
      },
      {
        id: 'cmd-image-board',
        label: '从图片识别导入至「拆棋复盘」（截图识谱）',
        shortcut: 'I',
        action: () => {
          onOpenModal('fen-pgn', { importMode: 'image', ioTab: 'import' });
        },
      },
      {
        id: 'cmd-link',
        label: '自动连线与识图同步（跨平台截窗 / 观棋分析 / 可选走棋）',
        shortcut: 'L',
        action: () => {
          onOpenModal('link');
        },
      },
      {
        id: 'cmd-account-sync',
        label: '账号与云同步（电脑 / 手机端棋谱与错题卡跨端同步）',
        action: () => {
          onOpenModal('account');
        },
      },
      ...(onToggleCompareMode
        ? [
            {
              id: 'cmd-compare',
              label: compareMode
                ? '关闭「双擎并行对比」恢复单引擎视图'
                : '开启「双擎并行对比」（主引擎 vs 自备外部引擎交叉印证）',
              shortcut: 'C',
              action: () => {
                onToggleCompareMode();
                onSwitchWorkspace('study');
                onClose();
              },
            },
          ]
        : []),
      {
        id: 'cmd-hint',
        label: '请求引擎「支招」',
        shortcut: 'H',
        action: () => {
          onTriggerHint();
          onClose();
        },
      },
      {
        id: 'cmd-mirror-tree',
        label: '左右镜像整谱（拆棋复盘：起始局面、分支记谱与画线对称翻转）',
        shortcut: 'X',
        action: () => {
          onSwitchWorkspace('study');
          onMirrorStudyTree?.();
          onClose();
        },
      },
      {
        id: 'cmd-theme',
        label: '循环切换护眼主题（深色夜案 → 清朗浅色 → 温润护眼）',
        shortcut: 'T',
        action: () => {
          onChangeAppTheme(
            appTheme === 'dark' ? 'light' : appTheme === 'light' ? 'eyecare' : 'dark',
          );
          onClose();
        },
      },
      {
        id: 'cmd-theme-eyecare',
        label: '直达「温润护眼」低蓝光纸质模式',
        shortcut: 'Y',
        action: () => {
          onChangeAppTheme('eyecare');
          onClose();
        },
      },
      {
        id: 'cmd-board-coords',
        label: showBoardCoordinates
          ? '隐藏棋盘路数坐标 (九~一 / 1~9)'
          : '显示棋盘路数坐标 (九~一 / 1~9)',
        shortcut: 'N',
        action: () => {
          onChangeShowBoardCoordinates(!showBoardCoordinates);
          onClose();
        },
      },
      {
        id: 'cmd-help-manual',
        label: '打开「帮助与用户手册」（快速上手、常见问题、快捷键与版本更新）',
        shortcut: '?',
        action: () => {
          onOpenModal('help');
        },
      },
      {
        id: 'cmd-open-website',
        label: '访问象棋X官网（xiangqix.com）',
        action: () => {
          onOpenWebsite?.();
          onClose();
        },
      },
      {
        id: 'cmd-check-update',
        label: '检查应用新版本与下载更新',
        action: () => {
          onOpenModal('help', { helpTab: 'about' });
          onCheckForUpdates?.();
        },
      },
    ];
    const q = cmdQuery.trim().toLowerCase();
    return q ? commands.filter((c) => c.label.toLowerCase().includes(q)) : commands;
  }, [
    cmdQuery,
    appTheme,
    showBoardCoordinates,
    compareMode,
    isAnalyzing,
    workspace,
    onSwitchWorkspace,
    onClose,
    onOpenModal,
    onToggleLectureSpoilerMask,
    onToggleLiveAnalysis,
    onStartGameReview,
    onAnalyzeThisGame,
    onToggleCompareMode,
    onTriggerHint,
    onMirrorStudyTree,
    onChangeAppTheme,
    onChangeShowBoardCoordinates,
    onOpenWebsite,
    onCheckForUpdates,
  ]);

  return (
    <div className="p-4 space-y-3">
      <div className="flex items-center justify-between border-b xq-border pb-2.5">
        <div className="flex items-center gap-2 flex-1">
          <Search className="w-4 h-4 xq-text-muted" />
          <input
            type="text"
            value={cmdQuery}
            onChange={(e) => setCmdQuery(e.target.value)}
            placeholder="输入指令搜索（如：双擎对比、讲棋遮罩、左右镜像、图片识别、支招…）"
            autoFocus
            className="w-full bg-transparent text-sm focus:outline-none"
          />
        </div>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="space-y-1 max-h-72 overflow-y-auto xq-scrollbar">
        {filteredCommands.map((cmd, idx) => (
          <button
            key={cmd.id}
            type="button"
            onClick={cmd.action}
            className={`w-full px-3 py-2 rounded-lg text-left text-[0.8125rem] flex items-center justify-between transition-colors cursor-pointer ${
              idx === 0 ? 'bg-[var(--xq-bg-active)] font-medium' : 'hover:bg-[var(--xq-bg-hover)]'
            }`}
          >
            <span>{cmd.label}</span>
            {cmd.shortcut && (
              <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-canvas)] border xq-border font-mono-tabular text-xs xq-text-muted">
                {cmd.shortcut}
              </kbd>
            )}
          </button>
        ))}
      </div>
    </div>
  );
};
