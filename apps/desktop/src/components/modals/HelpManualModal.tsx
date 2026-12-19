import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Cloud,
  Cpu,
  Download,
  ExternalLink,
  Globe,
  Link2,
  RefreshCw,
  Search,
  Settings,
  Sparkles,
  Swords,
  Upload,
  Wrench,
  X,
} from 'lucide-react';
import type { UpdateCheckResult, UpdateDownloadProgress } from '../../appBridge';
import { WEBSITE_LABEL } from '../../productLinks';
import type {
  ActiveModalId,
  EngineInstallStatus,
  HelpManualTab,
  WorkspaceMode,
} from '../../types/xiangqi';

export interface HelpManualModalProps {
  initialHelpTab?: HelpManualTab;
  appVersion: string;
  websiteUrl: string;
  updateInfo: UpdateCheckResult | null;
  updateChecking: boolean;
  hasManualCheckResult: boolean;
  lastCheckedAt?: number | null;
  engineStatus?: EngineInstallStatus;
  engineLabel?: string;
  onCheckForUpdates: () => void;
  onOpenWebsite: () => void;
  onOneClickUpdate?: () => void;
  updateDownloading?: boolean;
  updateDownloadProgress?: UpdateDownloadProgress | null;
  updateReadyVersion?: string | null;
  updateInstalledOnDisk?: boolean;
  onOpenDownloadPage: () => void;
  onOpenSettingsFromHelp: () => void;
  onSwitchWorkspace?: (ws: WorkspaceMode) => void;
  onOpenModal?: (
    id: ActiveModalId,
    opts?: {
      importMode?: 'fen-pgn' | 'image';
      ioTab?: 'import' | 'export';
      libraryCategory?: string;
      helpTab?: HelpManualTab;
    },
  ) => void;
  onClose: () => void;
}

const TABS: { id: HelpManualTab; label: string }[] = [
  { id: 'quickstart', label: '快速上手' },
  { id: 'study-play', label: '拆棋与对弈' },
  { id: 'library-link', label: '棋谱与连线' },
  { id: 'faq', label: '常见问题' },
  { id: 'shortcuts', label: '快捷键' },
  { id: 'about', label: '关于与更新' },
];

interface FaqItem {
  id: string;
  question: string;
  answer: string;
  keywords: string;
  actionType?: 'settings' | 'library' | 'link' | 'import' | 'account';
  actionLabel?: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-engine',
    question: '打开就能直接用 AI 吗？想换成更强的外部引擎怎么办？',
    answer:
      '可以开箱即用。象棋X 已内置自主研发的开源纯 Rust 象棋引擎 xiangqix-engine，装好软件即可直接拆棋、复盘和人机练棋。如果你需要接入第三方 UCI / UCCI 外部引擎，可在右上角「设置」中点击「外部引擎指南」查看导入说明，下载官方压缩包（.7z / .zip）后用「导入压缩包」或「更换…」随时切换，也可一键切回内置引擎。',
    keywords: '引擎 内置引擎 xiangqix-engine 外部引擎 第三方引擎 更换 下载 导入 安装 ai 离线',
    actionType: 'settings',
    actionLabel: '前往引擎设置',
  },
  {
    id: 'faq-engine-compat',
    question: '外部引擎启动失败、格式不兼容、提示 SIGILL / SIGKILL 或闪退怎么办？',
    answer: [
      '请按以下 4 点逐项排查（推荐优先使用设置里的「导入压缩包」自动挑选兼容构建与权限）：',
      '1. 系统与架构匹配：macOS 请选 Mach-O（arm64 / x86_64 / universal），Windows 请选 .exe（勿选 .7z / .zip 压缩包或 .nnue 权重文件），Linux 请选对应 x86_64 / arm64 可执行文件。',
      '2. CPU 指令集不兼容（SIGILL / 信号 4 / 退出码 132）：若较老处理器运行高指令集构建（如 AVX-512 / VNNI）会直接崩溃，请换用 AVX2、BMI2 或通用（universal / generic）编译版本；如在 macOS x86_64 机型上，可优先选用兼容 AVX2 的历史稳定版本。',
      '3. macOS 系统隔离拦截（SIGKILL / 信号 9）：浏览器单独下载的未签名引擎会在启动时被系统拦截。请在「访达」中右键该引擎文件选「打开」放行（或在系统设置「隐私与安全性」中点击「仍要打开」），放行后点「重试启动」即可。',
      '4. 权限与权重缺失：Linux / macOS 需具备可执行权限（chmod +x），Windows 若被杀毒软件拦截请加入白名单；若引擎依赖独立权重文件（如 engine.nnue），请确保权重文件就在引擎同一目录下且完整未损坏。',
    ].join('\n'),
    keywords:
      '外部引擎 启动失败 格式不兼容 sigill sigkill 132 avx2 avx512 bmi2 通用版 universal macos windows linux arm64 x86_64 gatekeeper 隐私与安全性 放行 权重 nnue 副引擎 闪退 信号4 信号9',
    actionType: 'settings',
    actionLabel: '前往引擎设置',
  },
  {
    id: 'faq-score',
    question: '棋盘旁的 红+1.50、黑+2.00、杀3 是什么意思？',
    answer:
      '数字代表 AI 评估的盘面优势（单位近似「兵」）：「均势」表示双方基本持平；「红+1.00」或「黑+1.00」说明对应方约领先一兵或明显先手，通常超过 +3.00 已属胜势；出现「杀3」表示 AI 已算清 3 步内必杀绝杀着法。',
    keywords: '评分 分数 评估条 红+ 黑+ 杀棋 杀3 均势 胜势 怎么看',
  },
  {
    id: 'faq-analysis-diff',
    question: '「开始分析」和「复盘报告」有什么区别？我该用哪一个？',
    answer:
      '「开始分析」像老师坐在旁边，随时对当前这一步给出最佳着法箭头与多路候选推演（MultiPV），点一下即可边走边看；「复盘报告」则是给整盘棋做一次全面体检，逐手评分并画出局势起伏图，自动标出漏招与败着，还支持错题重练。',
    keywords: '开始分析 复盘报告 区别 棋谱分析 multipv 局势图 败着 漏招',
  },
  {
    id: 'faq-link-perm',
    question: '连线识别不到棋盘，或提示没有屏幕录制 / 辅助功能权限怎么办？',
    answer:
      '在 macOS 上首次使用连线，需前往「系统设置 → 隐私与安全性 → 屏幕录制」勾选本程序（勾选后请完全退出再打开）。开发态（tauri dev）列表里名称通常是「xiangqix-desktop」，正式安装包才显示「XiangqiX / 象棋X」——找不到时先在连线弹窗点「打开屏幕录制设置」触发一次申请。观棋请选外部象棋的「窗口」目标，不必并排同屏。若选了「全屏监视」才需要外部棋盘出现在同一块屏幕上。自动走棋还需开启「辅助功能」。Windows 下如目标棋盘软件以管理员权限运行，请让象棋X 也保持同权限；Linux 在 X11 下开箱可用，Wayland 下支持观棋并会按桌面限制自动降级。深色或非标皮肤可下载识别模型并把「棋盘怎么认」改成「AI」。',
    keywords: '连线 识别不到 权限 mac 屏幕录制 xiangqix-desktop 开发 同屏 并排 窗口 全屏 辅助功能 windows linux wayland',
    actionType: 'link',
    actionLabel: '打开连线设置',
  },
  {
    id: 'faq-link-advanced',
    question: '连线「高级设置」里那些选项是干什么的？一般要改吗？',
    answer:
      '一般不用改。默认即可观棋（拆棋实时 MultiPV 分析双方，不指定我方；推演时主谱后台同步，回主谱对齐最新手）。「对局总时间 / 每步加时 / 鼠标怎么走子 / 急停快捷键」主要给自动走棋用；「优先查开局库」让开局更快更稳；「对方思考时预先算棋」会多占一点 CPU；「棋盘识别模型」只在深色皮肤认不准时再下载；「自建开局库」可用自己的 PGN 生成私有库；「识别方案备份」用于备份某软件的校准模板。面板里带问号图标的项悬停即可看短说明。',
    keywords: '连线 高级设置 时控 开局库 ponder 模型 方案 热键 自动走棋 观棋',
    actionType: 'link',
    actionLabel: '打开连线设置',
  },
  {
    id: 'faq-link-calibrate',
    question: '连线提示「局面不同步 / 局面跳跃」时怎么校准？',
    answer:
      '点提示进入「校准与预览」：①对照预览确认是外部棋盘并选对朝向；②等棋子识别就绪且画面相对静止，点「同步当前画面」（开局或中局均可）。象棋X拆棋会自动拉齐外部局面并持续跟谱，无需在象棋X里追着摆子。普通用户不用会局面码（FEN），它收在「高级」里。观棋无需选「我方」；仅自动走棋需要指定执色。',
    keywords: '连线 校准 局面跳跃 不同步 同步当前画面 FEN 模板 观棋 我方',
    actionType: 'link',
    actionLabel: '打开连线设置',
  },
  {
    id: 'faq-offline-backup',
    question: '不登录账号可以用吗？换电脑或重装系统棋谱会丢吗？',
    answer:
      '分析、对弈、复盘、本地棋谱库与错题本永久离线可用，不设注册锁。连线需登录后使用（免费账号可观棋，自动走棋为付费会员）。所有自存棋谱保存在本机数据库中；需要换电脑搬家时，打开「棋谱库 → 备份与同步」即可导出全库 JSON 备份或跨设备同步文件；如需与手机小程序互通，也可按需开启账号云同步。',
    keywords: '登录 账号 离线 免费 换电脑 重装 备份 同步 搬家 小程序 云同步 连线',
    actionType: 'library',
    actionLabel: '打开棋谱库',
  },
  {
    id: 'faq-custom-engine-book',
    question: '我自己有第三方引擎（UCI/UCCI）或本地开局库怎么用？',
    answer:
      '在「设置 → 引擎配置」中可直接挑选本机任意 UCI 或 UCCI 引擎可执行文件，支持保存多份引擎档案或挂载第二引擎做「双擎对比」；也可通过环境变量 XIANGQIX_ENGINE 指定路径。若收集了 .bin 或 .obk 开局库，可在设置或右侧「定式参考 → 外挂库」直接挂载检索。',
    keywords: '自定义引擎 uci ucci 双擎 xiangqix_engine 开局库 bin obk 定式 外挂库',
    actionType: 'settings',
    actionLabel: '打开设置',
  },
  {
    id: 'faq-encoding-format',
    question: '导入网上下载的老棋谱（.pgn / .xqf）会乱码吗？支持哪些格式？',
    answer:
      '支持直接将 .pgn（含嵌套变着与画线标注）、.xqf（含变着树）、.fen、.txt 及象棋X 的 .json 备份拖入窗口导入。系统会自动识别 UTF-8 与老棋谱常见的 GB18030 中文编码，减少乱码；若是网页或聊天里的棋局截图，可在「导入 / 识盘 → 图片识别局面」直接识图摆盘。',
    keywords: '乱码 编码 gbk gb18030 utf8 导入 格式 pgn xqf fen 截图 识图 拖拽',
    actionType: 'import',
    actionLabel: '打开导入 / 识盘',
  },
];

interface SearchEntry {
  id: string;
  tab: HelpManualTab;
  tabLabel: string;
  title: string;
  summary: string;
  keywords: string;
  actionType?: 'settings' | 'library' | 'link' | 'import' | 'export' | 'account' | 'study' | 'play' | 'setup';
  actionLabel?: string;
}

const SEARCH_ENTRIES: SearchEntry[] = [
  {
    id: 's-engine-install',
    tab: 'quickstart',
    tabLabel: '快速上手',
    title: '开箱即用的内置引擎与外部引擎替换',
    summary: '软件已内置开源自研引擎 xiangqix-engine 开箱即用；资深用户也可在设置中导入外部引擎压缩包（.7z / .zip）或本地 UCI / UCCI 可执行文件。',
    keywords: '引擎 内置 xiangqix-engine 安装 导入 压缩包 官网 外部引擎 ai 配置 设置',
    actionType: 'settings',
    actionLabel: '去配置引擎',
  },
  {
    id: 's-workspaces',
    tab: 'quickstart',
    tabLabel: '快速上手',
    title: '三大模式：拆棋复盘 / 实战对弈 / 局面编辑',
    summary: '顶栏中间随时切换：拆棋看 AI 推荐与变着、实战和电脑或朋友对下、局面编辑摆残局或导入 FEN。',
    keywords: '工作空间 拆棋 复盘 对弈 人机 双人 局面编辑 摆残局',
    actionType: 'study',
    actionLabel: '去拆棋复盘',
  },
  {
    id: 's-score-meaning',
    tab: 'quickstart',
    tabLabel: '快速上手',
    title: '看懂 AI 评分与「开始分析 vs 复盘报告」',
    summary: '红+/黑+ 表示约领先多少兵，杀N 表示 N 步绝杀；「开始分析」看当前步，「复盘报告」扫描整盘棋找漏招。',
    keywords: '评分 分数 杀棋 均势 开始分析 复盘报告 区别 局势图',
  },
  {
    id: 's-tree-annotation',
    tab: 'study-play',
    tabLabel: '拆棋与对弈',
    title: '着法树分支、右键画线标注、讲棋防剧透与镜像',
    summary: '历史手改走自动生分支（↑/↓切换，可升为主变）；右键拖拽画箭头/单击标圈并可写批注；G 开关防剧透遮罩，X 镜像整谱。',
    keywords: '分支 变着 主变 画线 箭头 圆圈 批注 讲棋 防剧透 镜像 g x',
    actionType: 'study',
    actionLabel: '去拆棋复盘',
  },
  {
    id: 's-engine-modes',
    tab: 'study-play',
    tabLabel: '拆棋与对弈',
    title: '持续分析、深度封顶与双擎对比',
    summary: '拆棋默认持续深算；设置里可选 18/24/30 层封顶。连续翻谱先给短时结果，停住后继续深算。悬停候选着法预览，Space 走最佳着，C 开启双擎对比。',
    keywords: '持续分析 封顶 深度 翻谱 双擎对比 最佳着 space 存入变着',
  },
  {
    id: 's-play-book',
    tab: 'study-play',
    tabLabel: '拆棋与对弈',
    title: '人机让子对弈、加秒棋钟与四源开局定式参考',
    summary: '可选执红/黑、让先/让左马/让双马、棋力与 5+3/10+5/20+10 棋钟；定式支持内置库、私人树、外挂 .bin/.obk 与可选云库。',
    keywords: '实战 人机 让子 棋钟 定式 开局库 私人树 外挂库 云库 bin obk',
    actionType: 'play',
    actionLabel: '去实战对弈',
  },
  {
    id: 's-import-ocr',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '拖拽导入棋谱与截图识盘',
    summary: '把 .pgn/.xqf/.fen/.txt/.json 直接拖进窗口即可导入（自动兼容 GB18030 防乱码），也支持截图识别局面。',
    keywords: '导入 拖拽 pgn xqf fen 截图 识盘 图片识别 乱码',
    actionType: 'import',
    actionLabel: '打开导入 / 识盘',
  },
  {
    id: 's-library-mistakes',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '棋谱库、搜同形（含镜像）与错题本盲走特训',
    summary: '内置名局古谱与自存数据库，支持文件夹、标签、按当前局面全库搜同形，以及错题本盲走纠错练习。',
    keywords: '棋谱库 古谱 残局 搜同形 镜像 错题本 盲走 文件夹',
    actionType: 'library',
    actionLabel: '打开棋谱库',
  },
  {
    id: 's-share-export',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '生成高清战报图、微信纯中文棋谱与分享链接',
    summary: '支持导出或复制 1080×1400 战报图发微信、复制微信纯中文棋谱、导出标准 PGN 与当前盘面 FEN。',
    keywords: '分享 导出 战报 微信 图片 png 直链 fen pgn',
    actionType: 'export',
    actionLabel: '去分享与导出',
  },
  {
    id: 's-link-sync',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '连线外部象棋窗口（默认观棋）与备份 / 云同步',
    summary: '需登录后连线；免费账号可观棋（拆棋 MultiPV、可推演不丢主谱），自动走棋为付费会员并须确认风险；局面不同步走校准三步；高级设置一般不用改。',
    keywords: '连线 观棋 自动走棋 登录 会员 权限 备份 云同步 高级设置 校准',
    actionType: 'link',
    actionLabel: '打开连线',
  },
  {
    id: 's-link-advanced',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '连线高级设置怎么配？',
    summary:
      '默认即可用。自动走棋才需要「走子快慢 / 对局总时间 / 鼠标怎么走子」；认不准棋盘再下识别模型并选「AI」；自建开局库与识别方案备份面向进阶用户。悬停问号图标有短说明。',
    keywords: '连线 高级设置 走子快慢 开局库 识别模型 急停 热键 ponder',
    actionType: 'link',
    actionLabel: '打开连线设置',
  },
  {
    id: 's-shortcuts-cmd',
    tab: 'shortcuts',
    tabLabel: '快捷键',
    title: '命令面板（Ctrl/Cmd + K）与常用快捷键',
    summary: '记住 Ctrl/Cmd + K 即可搜遍全功能；←/→ 步进，↑/↓ 切分支，Space 走最佳着，F 翻盘，N 坐标，F1/? 打开帮助。',
    keywords: '快捷键 命令面板 ctrl+k cmd+k f1 步进 翻转 坐标 鼠标 右键',
  },
  ...FAQ_ITEMS.map((item) => ({
    id: `s-${item.id}`,
    tab: 'faq' as HelpManualTab,
    tabLabel: '常见问题',
    title: item.question,
    summary: item.answer,
    keywords: item.keywords,
    actionType: item.actionType,
    actionLabel: item.actionLabel,
  })),
];

function formatVersionLabel(v: string): string {
  const trimmed = v.trim();
  if (!trimmed) return 'v1.0.0';
  return /^[vV]/.test(trimmed) ? trimmed : `v${trimmed}`;
}

function formatLastCheckedTime(ts: number): string {
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export const HelpManualModal: React.FC<HelpManualModalProps> = ({
  initialHelpTab = 'quickstart',
  appVersion,
  websiteUrl,
  updateInfo,
  updateChecking,
  hasManualCheckResult,
  lastCheckedAt = null,
  engineStatus,
  engineLabel,
  onCheckForUpdates,
  onOpenWebsite,
  onOneClickUpdate,
  updateDownloading = false,
  updateDownloadProgress = null,
  updateReadyVersion = null,
  updateInstalledOnDisk = false,
  onOpenDownloadPage,
  onOpenSettingsFromHelp,
  onSwitchWorkspace,
  onOpenModal,
  onClose,
}) => {
  const [activeTab, setActiveTab] = useState<HelpManualTab>(initialHelpTab);
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedFaqId, setExpandedFaqId] = useState<string>(FAQ_ITEMS[0].id);

  useEffect(() => {
    setActiveTab(initialHelpTab);
  }, [initialHelpTab]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        if (searchQuery.trim()) {
          setSearchQuery('');
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, searchQuery]);

  const jumpToWorkspace = (ws: WorkspaceMode) => {
    onSwitchWorkspace?.(ws);
    onClose();
  };

  const runAction = (actionType?: SearchEntry['actionType']) => {
    if (!actionType) return;
    switch (actionType) {
      case 'settings':
        onOpenSettingsFromHelp();
        break;
      case 'library':
        onOpenModal?.('library');
        break;
      case 'link':
        onOpenModal?.('link');
        break;
      case 'import':
        onOpenModal?.('fen-pgn', { importMode: 'fen-pgn', ioTab: 'import' });
        break;
      case 'export':
        onOpenModal?.('fen-pgn', { ioTab: 'export' });
        break;
      case 'account':
        onOpenModal?.('account');
        break;
      case 'study':
      case 'play':
      case 'setup':
        jumpToWorkspace(actionType);
        break;
    }
  };

  const canRunAction = (actionType?: SearchEntry['actionType']): boolean => {
    if (!actionType) return false;
    if (actionType === 'settings') return true;
    if (actionType === 'study' || actionType === 'play' || actionType === 'setup') {
      return Boolean(onSwitchWorkspace);
    }
    return Boolean(onOpenModal);
  };

  const trimmedQuery = searchQuery.trim().toLowerCase();
  const searchResults = useMemo(() => {
    if (!trimmedQuery) return [];
    const tokens = trimmedQuery.split(/\s+/).filter(Boolean);
    return SEARCH_ENTRIES.filter((entry) => {
      const haystack = `${entry.tabLabel} ${entry.title} ${entry.summary} ${entry.keywords}`.toLowerCase();
      return tokens.every((tk) => haystack.includes(tk));
    });
  }, [trimmedQuery]);

  const hasUpdate = Boolean(updateInfo?.hasUpdate && updateInfo.latest);
  const updateReady = Boolean(updateReadyVersion && updateInfo?.latest && updateReadyVersion === updateInfo.latest);
  const displaySiteUrl = websiteUrl.trim() || `https://${WEBSITE_LABEL}`;

  return (
    <div className="p-5 space-y-3 text-[0.8125rem]">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-2 border-b xq-border pb-2.5">
        <div className="flex items-center flex-wrap gap-2">
          <CircleHelp className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
          <h3 className="text-base font-semibold">帮助与用户手册</h3>
          <span className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-canvas)] border xq-border font-mono-tabular text-xs xq-text-secondary">
            {formatVersionLabel(appVersion)}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onOpenWebsite}
            title={`访问官网 ${displaySiteUrl}`}
            className="px-2 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
          >
            <Globe className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
            <span>{WEBSITE_LABEL}</span>
            <ExternalLink className="w-3 h-3 opacity-75 shrink-0" />
          </button>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭帮助"
            className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Quick Search */}
      <div className="relative">
        <Search className="w-3.5 h-3.5 xq-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          type="text"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="搜索功能或问题，如：引擎、评分、连线、截图、权限、同步、快捷键…"
          aria-label="搜索用户手册"
          className="w-full pl-8 pr-8 py-1.5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] text-xs xq-text-primary placeholder:text-[var(--xq-text-muted)] focus:outline-none focus:border-[var(--xq-accent-gold)]"
        />
        {searchQuery && (
          <button
            type="button"
            onClick={() => setSearchQuery('')}
            aria-label="清空搜索"
            className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 rounded hover:bg-[var(--xq-bg-hover)] xq-text-muted cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {/* Tab Bar */}
      <div className="flex items-center flex-wrap gap-1.5">
        {TABS.map((tab) => {
          const isActive = !trimmedQuery && activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => {
                setSearchQuery('');
                setActiveTab(tab.id);
              }}
              className={`relative px-2.5 py-1 rounded-md text-xs cursor-pointer whitespace-nowrap ${
                isActive ? 'xq-btn-option-active' : 'xq-btn-option'
              }`}
            >
              <span>{tab.label}</span>
              {tab.id === 'about' && hasUpdate && (
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-[var(--xq-accent-gold)] ml-1.5 align-middle" />
              )}
            </button>
          );
        })}
      </div>

      {/* Content */}
      <div className="max-h-[52vh] overflow-y-auto xq-scrollbar pr-1 space-y-2.5 leading-relaxed">
        {trimmedQuery ? (
          searchResults.length > 0 ? (
            <div className="space-y-2">
              <div className="text-xs xq-text-muted">
                共找到 <span className="font-mono-tabular xq-text-primary">{searchResults.length}</span> 条相关说明
              </div>
              {searchResults.map((hit) => (
                <div
                  key={hit.id}
                  className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="space-y-0.5 min-w-0">
                      <span className="inline-block px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border text-[11px] xq-text-muted">
                        {hit.tabLabel}
                      </span>
                      <div className="font-semibold xq-text-primary pt-0.5">{hit.title}</div>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      {hit.actionType && hit.actionLabel && canRunAction(hit.actionType) && (
                        <button
                          type="button"
                          onClick={() => runAction(hit.actionType)}
                          className="px-2 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer whitespace-nowrap"
                        >
                          <span>{hit.actionLabel}</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => {
                          setActiveTab(hit.tab);
                          setSearchQuery('');
                          if (hit.id.startsWith('s-faq-')) {
                            setExpandedFaqId(hit.id.slice(2));
                          }
                        }}
                        className="px-2 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer whitespace-nowrap"
                      >
                        所在页签
                      </button>
                    </div>
                  </div>
                  <p className="text-xs xq-text-secondary">{hit.summary}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] text-center space-y-2.5">
              <div className="font-medium xq-text-primary">没有找到和「{searchQuery.trim()}」直接匹配的内容</div>
              <p className="text-xs xq-text-muted">
                可以试试更简短的关键词（如「引擎」「评分」「连线」「乱码」「备份」），或看看常见问题排查。
              </p>
              <div className="flex items-center justify-center gap-2">
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="px-3 py-1 rounded-md xq-btn-secondary text-xs cursor-pointer"
                >
                  清空搜索
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery('');
                    setActiveTab('faq');
                  }}
                  className="px-3 py-1 rounded-md xq-btn-primary text-xs cursor-pointer"
                >
                  查看常见问题
                </button>
              </div>
            </div>
          )
        ) : activeTab === 'quickstart' ? (
          <>
            {/* Step 1: Engine Readiness Status Card */}
            {engineStatus === 'ready' ? (
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-[var(--xq-accent-jade)] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold xq-text-primary">
                      AI 引擎已就绪（{engineLabel || '象棋X 引擎'}）
                    </div>
                    <p className="text-xs xq-text-secondary">
                      内置自研开源引擎（xiangqix-engine）已就绪，可直接拆棋分析、生成复盘报告或在「实战对弈」中和电脑下棋；如需切换外部引擎，可随时打开引擎设置。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettingsFromHelp}
                  className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Settings className="w-3.5 h-3.5 opacity-85" />
                  <span>引擎设置</span>
                </button>
              </div>
            ) : engineStatus === 'installing' ? (
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <RefreshCw className="w-4 h-4 text-[var(--xq-accent-gold)] animate-spin shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold xq-text-primary">AI 引擎正在解压导入中…</div>
                    <p className="text-xs xq-text-secondary">
                      导入完成后即可离线使用 AI 分析与人机对弈，你可以先浏览下方的界面玩法说明。
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettingsFromHelp}
                  className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <span>查看进度</span>
                </button>
              </div>
            ) : (
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                    <Cpu className="w-4 h-4 text-[var(--xq-accent-gold)] shrink-0" />
                    <span>第 1 步：配置本地 AI 引擎（推荐首次使用先做）</span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenSettingsFromHelp}
                    className="px-2.5 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>前往设置导入引擎</span>
                  </button>
                </div>
                <p className="text-xs xq-text-secondary">
                  象棋X 已内置自主研发的开源引擎（<strong className="xq-text-primary font-medium">xiangqix-engine</strong>），开箱即用、完全离线；你也可以在设置中查看「外部引擎指南」，自行获取标准 UCI / UCCI 外部引擎压缩包后，通过「导入压缩包（.7z / .zip）」或「选择本地引擎」切换使用。
                </p>
              </div>
            )}

            {/* Step 2: 3 Core Modes */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="font-semibold xq-text-primary">第 2 步：按你的目的选一个模式（顶栏随时切换）</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] flex flex-col justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 font-medium xq-text-primary">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>拆棋复盘</span>
                    </div>
                    <p className="text-xs xq-text-secondary leading-snug">
                      看 AI 推荐着法、试走分支变化，给整盘棋打分挑出漏招。
                    </p>
                  </div>
                  {onSwitchWorkspace && (
                    <button
                      type="button"
                      onClick={() => jumpToWorkspace('study')}
                      className="self-start px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                    >
                      <span>进入复盘</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] flex flex-col justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 font-medium xq-text-primary">
                      <Swords className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>实战对弈</span>
                    </div>
                    <p className="text-xs xq-text-secondary leading-snug">
                      和电脑不同棋力练棋，或朋友同屏对下，支持让子与计时棋钟。
                    </p>
                  </div>
                  {onSwitchWorkspace && (
                    <button
                      type="button"
                      onClick={() => jumpToWorkspace('play')}
                      className="self-start px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                    >
                      <span>去下棋</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>

                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] flex flex-col justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 font-medium xq-text-primary">
                      <Wrench className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>局面编辑</span>
                    </div>
                    <p className="text-xs xq-text-secondary leading-snug">
                      自己摆残局或贴入 FEN 局面，摆完一键拿去复盘或跟电脑开杀。
                    </p>
                  </div>
                  {onSwitchWorkspace && (
                    <button
                      type="button"
                      onClick={() => jumpToWorkspace('setup')}
                      className="self-start px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                    >
                      <span>去摆盘</span>
                      <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                </div>
              </div>
            </div>

            {/* Step 3: Score & Two Analysis Modes */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="font-semibold xq-text-primary">第 3 步：30 秒看懂 AI 评分与两种分析</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-1">
                  <div className="font-medium xq-text-primary">盘面分值怎么读？</div>
                  <ul className="space-y-0.5 xq-text-secondary list-disc pl-4">
                    <li>
                      <code className="font-mono-tabular xq-text-primary">均势</code>：双方基本持平，旗鼓相当
                    </li>
                    <li>
                      <code className="font-mono-tabular xq-text-primary">红+1.00</code> /{' '}
                      <code className="font-mono-tabular xq-text-primary">黑+1.00</code>：约领先一兵（+3.00 以上常为胜势）
                    </li>
                    <li>
                      <code className="font-mono-tabular xq-text-primary">杀3</code>：已算出 3 步内必杀绝杀着法
                    </li>
                  </ul>
                </div>

                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-1">
                  <div className="font-medium xq-text-primary">「开始分析」和「复盘报告」选哪个？</div>
                  <ul className="space-y-0.5 xq-text-secondary list-disc pl-4">
                    <li>
                      <strong className="xq-text-primary font-medium">开始分析</strong>：老师坐在旁边看
                      <strong className="xq-text-primary font-medium">当前这一步</strong>，棋盘即时画箭头推荐着法。
                    </li>
                    <li>
                      <strong className="xq-text-primary font-medium">复盘报告</strong>：给
                      <strong className="xq-text-primary font-medium">整盘棋做一次体检</strong>，逐手打分并标出漏招败着。
                    </li>
                  </ul>
                </div>
              </div>
            </div>
          </>
        ) : activeTab === 'study-play' ? (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold xq-text-primary">拆棋复盘怎么玩（分支、画线与防剧透）</span>
                {onSwitchWorkspace && (
                  <button
                    type="button"
                    onClick={() => jumpToWorkspace('study')}
                    className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <span>去拆棋</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">试走不怕覆盖原谱</strong>：在任意历史步改走一着会自动长出分支；按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">↑</kbd> /{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">↓</kbd> 切换同手变着，也可设为「升为主变」、调序或删除。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">画线与写笔记</strong>：右键在棋盘拖拽可画战术箭头、右键单击交点画圆圈；每步都能写文字批注和棋评符号（好棋/妙手/疑问手/漏招），导出 PGN 时完整保留。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">讲棋与翻转视角</strong>：按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">G</kbd> 开关防剧透遮罩（练棋自测或录制讲棋不露答案）；按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">X</kbd> 一键左右镜像整棵着法树。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">持续分析、深度封顶与双擎对比</div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  拆棋里的分析默认<strong className="xq-text-primary font-medium">一直深算</strong>，直到你停止或局面变化。设置里的层数是可选封顶（18 / 24 / 30），用来按同一深度对比局面。推演状态显示在「开始分析」旁边，不另占一行。
                </li>
                <li>
                  连续翻谱时先给短时结果，停住约 1 秒后回到持续分析或当前封顶。
                </li>
                <li>
                  鼠标悬停在候选着法上，棋盘会即时预览后续几步；点「存入变着」直接收入棋谱树，按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">Space</kbd> 直接走出当前最佳着。
                </li>
                <li>
                  在设置中添加第二引擎后，按 <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">C</kbd> 可开启「双擎对比」，让两个引擎同屏推演相互印证。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold xq-text-primary">人机对弈、局面开局与定式参考</span>
                <div className="flex items-center gap-1.5">
                  {onSwitchWorkspace && (
                    <>
                      <button
                        type="button"
                        onClick={() => jumpToWorkspace('play')}
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <span>去对弈</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => jumpToWorkspace('setup')}
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <span>去摆盘</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">实战玩法丰富</strong>：可选人机对弈或本地双人；人机可选执红/执黑、让子（分先/让先/让左马/让双马）、多档棋力与加秒棋钟（5+3 / 10+5 / 20+10），下完一键「转入复盘分析」。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">残局直接练</strong>：在「局面编辑」摆好残局或贴入 FEN 后，点「从当前局面开局实战」就能立刻跟电脑对攻。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">开局定式参考</strong>：右侧「定式参考」支持切换内置库（含左右镜像查找）、私人树（汇总你的个人棋谱库）、外挂库（本地{' '}
                  <code className="font-mono-tabular text-xs">.bin/.obk</code>）及设置内开启的云库。
                </li>
              </ul>
            </div>
          </>
        ) : activeTab === 'library-link' ? (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                  <Upload className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>导入棋谱与截图识盘</span>
                </div>
                {onOpenModal && (
                  <button
                    type="button"
                    onClick={() => onOpenModal('fen-pgn', { importMode: 'fen-pgn', ioTab: 'import' })}
                    className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                  >
                    <span>打开导入 / 识盘</span>
                    <ArrowRight className="w-3 h-3" />
                  </button>
                )}
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">最省事的导入</strong>：把电脑上的{' '}
                  <code className="font-mono-tabular text-xs">.pgn</code>、<code className="font-mono-tabular text-xs">.xqf</code>、
                  <code className="font-mono-tabular text-xs">.fen</code>、<code className="font-mono-tabular text-xs">.txt</code> 或{' '}
                  <code className="font-mono-tabular text-xs">.json</code> 备份文件直接拖进软件窗口即可打开，自动兼容 UTF-8 与老棋谱 GB18030 中文编码。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">看图摆盘</strong>：遇到微信群、网页里的残局截图或拍照，在「导入 / 识盘 → 图片识别局面」粘贴或选图即可自动还原局面。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                  <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>棋谱库、搜同形与战报分享</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenModal && (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenModal('library')}
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <span>打开棋谱库</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal('fen-pgn', { ioTab: 'export' })}
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <span>分享与导出</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    </>
                  )}
                </div>
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">经典谱库与个人档案</strong>：内置经典名局、古谱与残局排局；自存棋谱支持文件夹整理、标签与筛选，支持按当前盘面全库
                  <strong className="xq-text-primary font-medium">搜同形（含左右镜像）</strong>。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">错题本与盲走练习</strong>：复盘标出的失误着法可存入错题本，反复做盲走重练巩固记忆。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">分享给棋友</strong>：「分享与导出」可一键生成{' '}
                  <code className="font-mono-tabular text-xs">1080×1400</code> 高清战报图（支持直接复制图片发微信）、微信纯中文棋谱、标准 PGN 与 FEN。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                  <Link2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>连线外部棋盘与跨端云同步</span>
                </div>
                <div className="flex items-center gap-1.5">
                  {onOpenModal && (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenModal('link')}
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <span>打开连线</span>
                        <ArrowRight className="w-3 h-3" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal('account')}
                        className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer"
                      >
                        <Cloud className="w-3 h-3" />
                        <span>云同步</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">连线外部软件</strong>：需登录后使用。选择外部象棋窗口或屏幕区域后，默认「观棋」同步到拆棋复盘并持续 MultiPV 分析（免费账号可用；本地推演时主谱后台更新，「回主谱」对齐最新手）；自动走棋为付费会员功能，启用前须确认风险告知。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">系统权限提示</strong>：macOS 需授予「屏幕录制」（自动走棋另需「辅助功能」）；Windows 若目标软件以管理员运行请保持同权限；深色或特殊皮肤可在连线设置下载轻量识别模型。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">本地优先与云同步</strong>：分析 / 对弈 / 复盘等本地功能无需登录；连线需登录。想换机搬家可在棋谱库「备份与同步」导出备份，或在「云同步」登录后与手机小程序同步自存棋谱。
                </li>
              </ul>
            </div>
          </>
        ) : activeTab === 'faq' ? (
          <div className="space-y-1.5">
            {FAQ_ITEMS.map((item) => {
              const isOpen = expandedFaqId === item.id;
              return (
                <div
                  key={item.id}
                  className="rounded-lg border xq-border bg-[var(--xq-bg-canvas)] overflow-hidden"
                >
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => setExpandedFaqId(isOpen ? '' : item.id)}
                    className="w-full px-3 py-2.5 text-left flex items-center justify-between gap-2 hover:bg-[var(--xq-bg-hover)] transition-colors cursor-pointer"
                  >
                    <span className="font-medium xq-text-primary">{item.question}</span>
                    <ChevronDown
                      className={`w-4 h-4 xq-text-muted shrink-0 transition-transform duration-150 ${
                        isOpen ? 'rotate-180 text-[var(--xq-accent-gold)]' : ''
                      }`}
                    />
                  </button>
                  {isOpen && (
                    <div className="px-3 pb-3 pt-0.5 space-y-2 border-t xq-border text-xs xq-text-secondary">
                      <p className="pt-2 leading-relaxed whitespace-pre-line">{item.answer}</p>
                      {item.actionType && item.actionLabel && canRunAction(item.actionType) && (
                        <button
                          type="button"
                          onClick={() => runAction(item.actionType)}
                          className="px-2.5 py-1 rounded-md xq-btn-secondary text-xs inline-flex items-center gap-1 cursor-pointer"
                        >
                          <span>{item.actionLabel}</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        ) : activeTab === 'shortcuts' ? (
          <div className="space-y-2.5">
            <div className="px-3 py-2 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2 text-xs">
              <span className="xq-text-secondary">
                记不住快捷键也没关系——随时按{' '}
                <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary">
                  Ctrl/Cmd + K
                </kbd>{' '}
                打开命令面板，输入中文就能搜到全部功能。
              </span>
              {onOpenModal && (
                <button
                  type="button"
                  onClick={() => onOpenModal('command-palette')}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-xs cursor-pointer shrink-0"
                >
                  试一下 ⌘K
                </button>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold xq-text-primary">全局与常用</div>
                <div className="space-y-1 text-xs">
                  {[
                    ['Ctrl/Cmd + K', '打开 / 关闭命令面板'],
                    ['F1 / ?', '打开帮助与用户手册'],
                    ['F', '上下翻转棋盘视角'],
                    ['N', '显示 / 隐藏路数坐标'],
                  ].map(([key, desc]) => (
                    <div key={key} className="flex items-center justify-between gap-2">
                      <span className="xq-text-secondary">{desc}</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary shrink-0">
                        {key}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold xq-text-primary">看谱与拆棋</div>
                <div className="space-y-1 text-xs">
                  {[
                    ['← / →', '退一步 / 进一步'],
                    ['Home / End', '跳至开局 / 终局'],
                    ['↑ / ↓', '切换同层兄弟变着'],
                    ['Space', '走出当前引擎最佳着'],
                    ['G', '开关讲棋防剧透遮罩'],
                    ['X', '左右镜像整棵着法树'],
                  ].map(([key, desc]) => (
                    <div key={key} className="flex items-center justify-between gap-2">
                      <span className="xq-text-secondary">{desc}</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary shrink-0">
                        {key}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold xq-text-primary">命令面板单键直达（打开 ⌘K 后直接按）</div>
                <div className="space-y-1 text-xs">
                  {[
                    ['1 / 2 / 3', '复盘 / 实战 / 局面编辑'],
                    ['C / H', '双擎对比 / 引擎支招'],
                    ['K / W', '残局排局 / 错题局面库'],
                    ['E / F / I', '导出 / 导入 / 图片识谱'],
                    ['L / M', '自动连线 / 对局信息'],
                    ['T / Y', '循环主题 / 温润护眼模式'],
                  ].map(([key, desc]) => (
                    <div key={key} className="flex items-center justify-between gap-2">
                      <span className="xq-text-secondary">{desc}</span>
                      <kbd className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border font-mono-tabular text-[11px] xq-text-primary shrink-0">
                        {key}
                      </kbd>
                    </div>
                  ))}
                </div>
              </div>

              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
                <div className="font-semibold xq-text-primary">鼠标与拖放技巧</div>
                <ul className="space-y-1 text-xs xq-text-secondary list-disc pl-4">
                  <li>左键点击或拖拽棋子走子；右键拖拽画战术箭头，右键单击交点画圆圈。</li>
                  <li>将 <code className="font-mono-tabular">.pgn / .fen / .xqf / .json</code> 文件直接拖入窗口即可导入。</li>
                  <li>鼠标悬停在着法列表或 MultiPV 候选主变上，可直接在棋盘预览走法。</li>
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <>
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-3">
              <div className="flex items-center gap-3">
                <img
                  src="/xq-logo.svg"
                  alt="象棋X"
                  className="w-10 h-10 shrink-0"
                  draggable={false}
                />
                <div>
                  <div className="font-serif-sc font-bold text-sm xq-text-primary">
                    象棋X / XiangqiX Desktop
                  </div>
                  <div className="text-xs xq-text-secondary">
                    本地优先 · 跨平台象棋复盘、对弈与棋谱管理桌面工具
                  </div>
                  <div className="text-xs xq-text-muted font-mono-tabular mt-0.5">
                    当前版本 {formatVersionLabel(appVersion)}
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={onOpenWebsite}
                className="px-3 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Globe className="w-3.5 h-3.5 text-[var(--xq-accent-gold)]" />
                <span>访问官网 {WEBSITE_LABEL}</span>
                <ExternalLink className="w-3 h-3 opacity-75" />
              </button>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="space-y-0.5">
                  <div className="font-semibold xq-text-primary">版本状态与更新下载</div>
                  <div className="text-[11px] xq-text-muted font-mono-tabular">
                    每日自动检查更新
                    {lastCheckedAt && formatLastCheckedTime(lastCheckedAt)
                      ? ` · 上次检查：${formatLastCheckedTime(lastCheckedAt)}`
                      : ''}
                  </div>
                  <div className="text-xs xq-text-secondary font-mono-tabular">
                    当前运行：{formatVersionLabel(appVersion)}
                    {hasUpdate && updateInfo?.latest ? (
                      <span className="ml-2 text-[var(--xq-accent-gold)] font-semibold">
                        {updateReady
                          ? `· 新版本 ${formatVersionLabel(updateInfo.latest)} 已就绪（${updateInstalledOnDisk ? '下次启动或立即重启生效' : '点击重启更新生效'}）`
                          : `· 发现新版本 ${formatVersionLabel(updateInfo.latest)}`}
                      </span>
                    ) : hasManualCheckResult && updateInfo ? (
                      updateInfo.status === 'up_to_date' ? (
                        <span className="ml-2 text-[var(--xq-accent-jade)] font-medium">
                          · ✓ 已是最新版本
                        </span>
                      ) : (
                        <span className="ml-2 text-[var(--xq-accent-amber)]">
                          · {updateInfo.message}
                        </span>
                      )
                    ) : null}
                  </div>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={updateChecking}
                    onClick={onCheckForUpdates}
                    className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${updateChecking ? 'animate-spin' : ''}`}
                    />
                    <span>{updateChecking ? '检查中…' : '检查更新'}</span>
                  </button>
                  {hasUpdate && onOneClickUpdate && (
                    <button
                      type="button"
                      disabled={updateDownloading}
                      onClick={onOneClickUpdate}
                      className="px-3 py-1.5 rounded-md xq-btn-primary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <Download className="w-3.5 h-3.5" />
                      <span>
                        {updateDownloading
                          ? updateDownloadProgress?.total
                            ? `下载中 ${Math.min(100, Math.round((updateDownloadProgress.downloaded / updateDownloadProgress.total) * 100))}%`
                            : '下载中…'
                          : updateReady
                            ? '重启更新'
                            : '更新'}
                      </span>
                    </button>
                  )}
                  {hasUpdate && (
                    <button
                      type="button"
                      disabled={updateDownloading}
                      onClick={onOpenDownloadPage}
                      className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>手动下载</span>
                    </button>
                  )}
                </div>
              </div>

              {hasUpdate && updateInfo?.notes && (
                <div className="p-2 rounded border xq-border bg-[var(--xq-bg-elevated)] text-xs xq-text-secondary">
                  更新说明：{updateInfo.notes}
                </div>
              )}
            </div>
          </>
        )}
      </div>

      {/* Footer */}
      <div className="pt-2.5 border-t xq-border flex items-center justify-between flex-wrap gap-2">
        <div className="flex items-center gap-2 text-xs xq-text-muted font-mono-tabular">
          <button
            type="button"
            onClick={onOpenWebsite}
            className="hover:text-[var(--xq-accent-gold)] hover:underline inline-flex items-center gap-1 cursor-pointer"
          >
            <span>{WEBSITE_LABEL}</span>
            <ExternalLink className="w-3 h-3" />
          </button>
          <span aria-hidden="true">·</span>
          <span>{formatVersionLabel(appVersion)}</span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onOpenSettingsFromHelp}
            className="px-3 py-1.5 rounded-md xq-btn-secondary text-[0.8125rem] cursor-pointer"
          >
            打开设置
          </button>
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 rounded-md xq-btn-primary text-[0.8125rem] cursor-pointer"
          >
            关闭
          </button>
        </div>
      </div>
    </div>
  );
};
