import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  CircleHelp,
  Cloud,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  Eye,
  EyeOff,
  FileText,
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
import {
  buildDiagnosticReport,
  copyDiagnosticReport,
  exportDiagnosticReport,
  getDiagnosticEntries,
} from '../../utils/diagnostics';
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

type HelpActionType =
  | 'settings'
  | 'library'
  | 'link'
  | 'import'
  | 'export'
  | 'account'
  | 'study'
  | 'play'
  | 'setup';

interface FaqItem {
  id: string;
  question: string;
  answer: string;
  keywords: string;
  actionType?: HelpActionType;
  actionLabel?: string;
}

const FAQ_ITEMS: FaqItem[] = [
  {
    id: 'faq-engine',
    question: '装好软件就能直接用 AI 吗？想换成外部强引擎怎么办？',
    answer:
      '可以开箱即用。象棋X 已内置开源自研引擎 xiangqix-engine，装好即可完全离线拆棋、复盘和人机练棋。如需更高棋力，点击左侧工具轨左下角「设置 → 引擎与棋力」，可下载官方棋力资源，或点击「外部引擎指南」获取后用「导入本地引擎」（支持 .7z/.zip 压缩包与可执行文件）自动配置第三方 UCI / UCCI 引擎，随时可一键切回内置引擎。',
    keywords: '引擎 内置引擎 xiangqix-engine 外部引擎 第三方引擎 官方棋力 更换 下载 导入 安装 ai 离线',
    actionType: 'settings',
    actionLabel: '前往引擎设置',
  },
  {
    id: 'faq-engine-compat',
    question: '导入外部引擎后启动失败、提示不兼容或闪退怎么办？',
    answer: [
      '建议优先使用「导入本地引擎」直接选择压缩包（.7z/.zip），软件会自动为你挑选匹配系统的版本。若仍无法启动，按以下 4 步排查：',
      '1. 文件选对：可直接选 .zip/.7z 压缩包或已解压的引擎可执行文件（Windows 为 .exe，macOS / Linux 为对应架构二进制），不要选 .nnue 权重文件。',
      '2. 兼容老电脑：若出现指令集不兼容导致闪退，请改用 AVX2 或通用版（generic / universal）引擎构建。',
      '3. macOS 系统拦截：单独下载的未签名引擎首次启动会被系统拦截，在「访达」右键该文件点「打开」放行，再回到设置点「重试启动」。',
      '4. 权重与杀软：若引擎依赖独立权重文件（如 .nnue），请确保放在引擎同一目录下；Windows 如被安全软件误拦请加入白名单。',
    ].join('\n'),
    keywords:
      '外部引擎 启动失败 格式不兼容 闪退 avx2 avx512 通用版 universal macos windows linux 隐私与安全性 放行 权重 nnue 副引擎',
    actionType: 'settings',
    actionLabel: '前往引擎设置',
  },
  {
    id: 'faq-score',
    question: '盘面旁的 红+1.50、黑+2.00、杀3 是什么意思？',
    answer:
      '数字代表 AI 评估的盘面优势，单位近似「兵」：「均势」表示双方旗鼓相当；「红+1.00 / 黑+1.00」说明对应方约领先一兵或占明显先手，通常超过 +3.00 已属胜势；「杀3」表示 AI 已算清 3 步内必杀绝杀着法。',
    keywords: '评分 分数 评估条 红+ 黑+ 杀棋 杀3 均势 胜势 怎么看',
  },
  {
    id: 'faq-analysis-diff',
    question: '「开始分析」和「复盘报告」有什么区别？为什么分析到 24 层停了？',
    answer:
      '「开始分析」像老师坐在旁边看当前这一步，实时画推荐箭头与多路候选主变；「复盘报告」则是给整盘棋做全面体检，逐手打分画出局势图并标出漏招败着。\n为兼顾棋力与电脑散热，拆棋默认算到 24 层自动停手；深挖复杂残局可在「设置 → 引擎与棋力」改为 30 层或不封顶。',
    keywords: '开始分析 复盘报告 区别 深度 封顶 24层 30层 不封顶 停手 发热 multipv 局势图',
    actionType: 'settings',
    actionLabel: '调整分析深度',
  },
  {
    id: 'faq-ai-coach',
    question: '「AI 教练」和直播 AI 讲棋推流怎么开启？API 密钥安全吗？',
    answer:
      '在拆棋右侧栏切换到「AI 教练」页签即可使用（Pro 会员专享），支持单步攻防讲解、自由追问与整盘复盘总结。需先在「设置 → AI 教练与模型」选择模型商并填入 API Key（请求直连所选模型商，密钥仅保存在本机）。\n年卡 / 终身版还支持「直播 AI 讲棋推流」（可对接外部数字人/OBS 字幕），一键开播后落子自动播报，未配置大模型时也可用本地模板零延迟播报。',
    keywords: 'ai教练 讲棋 追问 复盘总结 模型 api key 密钥 隐私 直播 数字人 播报 会员 pro 年卡',
    actionType: 'settings',
    actionLabel: '配置 AI 教练',
  },
  {
    id: 'faq-link-perm',
    question: '连线识别不到棋盘、画面不同步，或无法自动走棋怎么办？',
    answer: [
      '1. 系统权限：macOS 首次使用需在系统设置开启「屏幕录制」，勾选后直接点连线弹窗内的「已开启，立即重启」即可自动生效；自动走棋另需「辅助功能」，勾选即实时生效无需重启。Windows 若目标软件以管理员运行，点弹窗内的「以管理员身份重启」即可（仅自动走棋需要，观棋不受影响）。',
      '2. 画面不同步 / 跳跃：点提示进入「校准与预览」→ 确认预览画面与红黑朝向 → 待识别就绪且画面静止时点「同步当前画面」（开局中局均可，不用懂 FEN）。',
      '3. 深色或特殊皮肤：在连线「高级设置」中按需下载轻量 AI 识别模型，并将识别方式设为「自动」或「AI」。日常观棋无需修改其他高级参数。',
    ].join('\n'),
    keywords:
      '连线 识别不到 权限 mac 屏幕录制 辅助功能 重启 windows 管理员 提权 校准 局面跳跃 不同步 同步当前画面 模型 高级设置 自动走棋 观棋',
    actionType: 'link',
    actionLabel: '打开连线',
  },
  {
    id: 'faq-offline-backup',
    question: '不登录能用吗？免费版和会员有什么区别？换电脑棋谱会丢吗？',
    answer:
      '本地引擎分析、对弈、复盘、棋谱库与错题本永久离线可用，不强制登录。免费登录即可使用「连线观棋」与基础云同步；Pro 会员解锁 AI 教练讲棋、5,000 局云同步（5 台设备）、Pro 谱库与每日 100 次 AI 识谱；年卡 / 终身版额外解锁「自动走棋」与「直播 AI 讲棋推流」。\n换电脑前可在「棋谱库 → 备份与同步」导出全库备份文件，或登录账号开启跨端云同步。',
    keywords: '登录 账号 离线 免费 会员 pro 年卡 终身 换电脑 备份 同步 搬家 小程序 云同步',
    actionType: 'account',
    actionLabel: '查看账号与权益',
  },
  {
    id: 'faq-encoding-format',
    question: '支持哪些棋谱格式？导入老棋谱（.pgn / .xqf）乱码怎么办？',
    answer:
      '支持直接将 .pgn（含变着与画线标注）、.xqf、.fen、.txt 及象棋X .json 备份拖入窗口打开，自动兼容 UTF-8 与老棋谱常见的 GB18030 中文编码。若仍有乱码，请直接拖入原文件而非从网页复制残缺文本；残局截图可在「导入 / 识盘 → 图片识别局面」直接粘贴识别。',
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
  actionType?: HelpActionType;
  actionLabel?: string;
}

const SEARCH_ENTRIES: SearchEntry[] = [
  {
    id: 's-layout',
    tab: 'quickstart',
    tabLabel: '快速上手',
    title: '界面布局 10 秒认路（顶栏 / 左侧工具轨 / 右侧栏）',
    summary:
      '顶栏切三大模式、命令面板、连线与账号；左侧工具轨放棋谱库、导入导出、宽屏三栏、音效、主题、帮助与设置；右侧栏切回合棋谱、定式、复盘与 AI 教练。',
    keywords: '界面 布局 入口 顶栏 左侧 侧栏 工具轨 宽屏 三栏 主题 护眼 音效 设置 帮助 消息中心',
  },
  {
    id: 's-engine-install',
    tab: 'quickstart',
    tabLabel: '快速上手',
    title: '内置引擎开箱即用、官方棋力资源与外部引擎导入',
    summary:
      '内置 xiangqix-engine 离线可用；在「设置 → 引擎与棋力」可下载官方棋力资源，或导入外部 .7z/.zip 引擎压缩包与本地 UCI/UCCI 引擎。',
    keywords: '引擎 内置 xiangqix-engine 官方棋力 权重 导入 压缩包 外部引擎 ai 配置 设置',
    actionType: 'settings',
    actionLabel: '去引擎设置',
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
    title: '着法树分支、右键画线标注、防剧透与镜像',
    summary:
      '历史步改走自动生分支（↑/↓切换，可升为主变）；右键拖拽画箭头/单击标圈并写批注；G 开关防剧透遮罩，X 左右镜像整谱。',
    keywords: '分支 变着 主变 画线 箭头 圆圈 批注 讲棋 防剧透 镜像 g x',
    actionType: 'study',
    actionLabel: '去拆棋复盘',
  },
  {
    id: 's-engine-modes',
    tab: 'study-play',
    tabLabel: '拆棋与对弈',
    title: '深度封顶（默认 24 层）、候选主变与双擎对比',
    summary:
      '默认算到 24 层自动停手（兼顾棋力与散热），可在设置切 30 层或不封顶；悬停候选变着预览，Space 走最佳着，C 开启双擎对比。',
    keywords: '深度 封顶 24层 30层 不封顶 持续分析 翻谱 双擎对比 最佳着 space 存入变着',
    actionType: 'settings',
    actionLabel: '调整分析设置',
  },
  {
    id: 's-ai-coach',
    tab: 'study-play',
    tabLabel: '拆棋与对弈',
    title: 'AI 教练讲棋、整盘总结与直播推流播报',
    summary:
      '结合引擎主变讲解每步攻防棋理、自由追问与总结整盘转折点（Pro）；年卡/终身版支持一键开播直播 AI 讲棋推流（可接外部数字人/OBS，免模型亦可用本地模板）。',
    keywords: 'ai 教练 讲棋 复盘总结 追问 直播 数字人 播报 风格 模型 api key mcp',
    actionType: 'settings',
    actionLabel: '配置 AI 教练',
  },
  {
    id: 's-play-book',
    tab: 'study-play',
    tabLabel: '拆棋与对弈',
    title: '人机让子对弈、加秒棋钟与四源开局定式参考',
    summary:
      '支持分先/让先/让左马/让双马、4 档棋力与加秒棋钟；右侧「定式参考」支持内置库（含镜像）、私人树、外挂 .bin/.obk 与可选云库。',
    keywords: '实战 人机 双人 让子 棋钟 定式 开局库 私人树 外挂库 云库 bin obk',
    actionType: 'play',
    actionLabel: '去实战对弈',
  },
  {
    id: 's-import-ocr',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '拖拽导入棋谱与截图识盘',
    summary: '把 .pgn/.xqf/.fen/.txt/.json 直接拖进窗口即可导入（自动防中文乱码），也支持粘贴残局截图自动识盘。',
    keywords: '导入 拖拽 pgn xqf fen 截图 识盘 图片识别 乱码',
    actionType: 'import',
    actionLabel: '打开导入 / 识盘',
  },
  {
    id: 's-library-mistakes',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '棋谱库、搜同形（含镜像）、错题本与战报分享',
    summary:
      '内置名局古谱与自存库，支持全库搜同形、错题本盲走重练，以及一键生成 1080×1400 高清战报图与微信纯中文棋谱。',
    keywords: '棋谱库 古谱 残局 搜同形 镜像 错题本 盲走 战报 分享 微信 png',
    actionType: 'library',
    actionLabel: '打开棋谱库',
  },
  {
    id: 's-link-sync',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '连线外部象棋软件（观棋 / 自动走棋 / 权限与校准）',
    summary:
      '免费账号即可观棋并拆变着；年卡/终身版支持自动走棋（思考节奏决定单步上限：快棋/均衡/全力）。macOS/Windows 权限与提权均支持弹窗一键引导。',
    keywords: '连线 观棋 自动走棋 思考节奏 走子速度 全力 新局自动续走 权限 提权 管理员 校准 模型',
    actionType: 'link',
    actionLabel: '打开连线',
  },
  {
    id: 's-account-backup',
    tab: 'library-link',
    tabLabel: '棋谱与连线',
    title: '免费/会员权益边界、换机备份与跨端云同步',
    summary:
      '本地核心功能永久离线免费；换电脑可在棋谱库导出备份，或登录账号与手机端云同步；清晰区分免费、Pro 与年卡/终身版权益。',
    keywords: '备份 搬家 云同步 会员 免费 pro 年卡 终身 小程序 跨端',
    actionType: 'account',
    actionLabel: '账号与云同步',
  },
  {
    id: 's-shortcuts-cmd',
    tab: 'shortcuts',
    tabLabel: '快捷键',
    title: '命令面板（Ctrl/Cmd + K）与常用快捷键',
    summary: '记不住快捷键按 Ctrl/Cmd + K 搜中文即可；←/→ 步进，↑/↓ 切分支，A 开关分析，Space 走最佳着，C 双擎，H 支招，F 翻盘，N 坐标。',
    keywords: '快捷键 命令面板 ctrl+k cmd+k f1 步进 翻转 坐标 鼠标 右键 c h g x',
  },
  {
    id: 's-about-diagnostics',
    tab: 'about',
    tabLabel: '关于与更新',
    title: '问题排查与脱敏诊断（一键复制 / 导出）',
    summary:
      '遇到卡顿、连线或识别异常时，可在「关于与更新」一键复制、导出或预览脱敏诊断信息（含版本、系统环境、权限/模型状态与脱敏异常，不含棋谱和账号敏感信息）。',
    keywords: '诊断 日志 报错 异常 排查 反馈 导出 复制 环境 脱敏 bug',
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
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagCopied, setDiagCopied] = useState(false);
  const [diagPreviewOpen, setDiagPreviewOpen] = useState(false);
  const [diagPreviewText, setDiagPreviewText] = useState<string | null>(null);
  const [diagNotice, setDiagNotice] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);
  const diagCopiedTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (diagCopiedTimerRef.current !== null) {
        window.clearTimeout(diagCopiedTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (activeTab !== 'about') return;
    let cancelled = false;
    void buildDiagnosticReport({
      appVersion,
      engineStatus,
      engineLabel,
      updateStatus: updateInfo?.status ?? null,
      latestVersion: updateInfo?.latest ?? null,
    })
      .then((text) => {
        if (!cancelled) setDiagPreviewText(text);
      })
      .catch(() => {
        // Ignore pre-warm failure; clicking copy/export/preview will retry on demand.
      });
    return () => {
      cancelled = true;
    };
  }, [activeTab, appVersion, engineStatus, engineLabel, updateInfo?.status, updateInfo?.latest]);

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

  const runAction = (actionType?: HelpActionType) => {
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

  const canRunAction = (actionType?: HelpActionType): boolean => {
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
  const recentDiagCount = activeTab === 'about' ? getDiagnosticEntries().length : 0;

  const generateDiagnosticText = async (): Promise<string> => {
    const text = await buildDiagnosticReport({
      appVersion,
      engineStatus,
      engineLabel,
      updateStatus: updateInfo?.status ?? null,
      latestVersion: updateInfo?.latest ?? null,
    });
    setDiagPreviewText(text);
    return text;
  };

  const handleCopyDiagnostics = async () => {
    if (diagBusy) return;
    setDiagBusy(true);
    setDiagNotice(null);
    let generated = Boolean(diagPreviewText);
    try {
      // Use pre-warmed snapshot when available so clipboard.writeText runs
      // within the active click gesture on macOS WKWebView, then refresh in background.
      const text = diagPreviewText ?? (await generateDiagnosticText());
      generated = true;
      const ok = await copyDiagnosticReport(text);
      if (diagPreviewText) {
        void generateDiagnosticText().catch(() => {});
      }
      if (ok) {
        setDiagCopied(true);
        setDiagNotice({ tone: 'ok', text: '已复制脱敏诊断信息，可直接粘贴发给开发者或支持渠道。' });
        if (diagCopiedTimerRef.current !== null) {
          window.clearTimeout(diagCopiedTimerRef.current);
        }
        diagCopiedTimerRef.current = window.setTimeout(() => {
          setDiagCopied(false);
          diagCopiedTimerRef.current = null;
        }, 2000);
      } else {
        setDiagPreviewOpen(true);
        setDiagNotice({ tone: 'warn', text: '当前环境不支持自动复制，已在下方展开预览供手动复制。' });
      }
    } catch {
      if (generated) {
        setDiagPreviewOpen(true);
        setDiagNotice({ tone: 'warn', text: '自动复制失败，已在下方展开预览供手动全选复制。' });
      } else {
        setDiagNotice({ tone: 'warn', text: '生成诊断信息失败，请稍后重试。' });
      }
    } finally {
      setDiagBusy(false);
    }
  };

  const handleExportDiagnostics = async () => {
    if (diagBusy) return;
    setDiagBusy(true);
    setDiagNotice(null);
    try {
      const text = await generateDiagnosticText();
      const res = await exportDiagnosticReport(text);
      if (res.method === 'tauri') {
        setDiagNotice({ tone: 'ok', text: '已导出脱敏诊断文件。' });
      } else if (res.method === 'browser') {
        setDiagNotice({ tone: 'ok', text: '已开始下载脱敏诊断文件。' });
      }
    } catch {
      setDiagNotice({ tone: 'warn', text: '导出诊断文件失败，请尝试改用「复制诊断信息」。' });
    } finally {
      setDiagBusy(false);
    }
  };

  const handleToggleDiagPreview = async () => {
    if (diagPreviewOpen) {
      setDiagPreviewOpen(false);
      return;
    }
    if (diagBusy) return;
    setDiagBusy(true);
    try {
      await generateDiagnosticText();
      setDiagPreviewOpen(true);
    } catch {
      setDiagNotice({ tone: 'warn', text: '生成诊断预览失败，请稍后重试。' });
    } finally {
      setDiagBusy(false);
    }
  };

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
          placeholder="搜索功能或问题，如：AI 教练、引擎、评分、连线、权限、截图、备份、快捷键…"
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
                  <p className="text-xs xq-text-secondary whitespace-pre-line">{hit.summary}</p>
                </div>
              ))}
            </div>
          ) : (
            <div className="p-5 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] text-center space-y-2.5">
              <div className="font-medium xq-text-primary">没有找到和「{searchQuery.trim()}」直接匹配的内容</div>
              <p className="text-xs xq-text-muted">
                可以试试更简短的关键词（如「引擎」「教练」「评分」「连线」「备份」），或查看常见问题排查。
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
            {/* Engine Status Card */}
            {engineStatus === 'ready' ? (
              <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] flex items-center justify-between flex-wrap gap-2">
                <div className="flex items-start gap-2.5 min-w-0">
                  <CheckCircle2 className="w-4 h-4 text-[var(--xq-accent-jade)] shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <div className="font-semibold xq-text-primary">
                      AI 引擎已就绪（{engineLabel || '象棋X 引擎'}）
                    </div>
                    <p className="text-xs xq-text-secondary">
                      内置引擎开箱即用、完全离线。如需下载官方棋力资源或更换外部引擎，可随时打开引擎设置。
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
                    <div className="font-semibold xq-text-primary">AI 引擎正在导入中…</div>
                    <p className="text-xs xq-text-secondary">
                      导入完成后即可离线使用分析与对弈，可以先看看下方的界面认路。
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
                    <span>AI 引擎待就绪（支持内置与外部引擎）</span>
                  </div>
                  <button
                    type="button"
                    onClick={onOpenSettingsFromHelp}
                    className="px-2.5 py-1 rounded-md xq-btn-primary text-xs flex items-center gap-1 cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    <span>前往引擎设置</span>
                  </button>
                </div>
                <p className="text-xs xq-text-secondary">
                  软件内置开源引擎 <strong className="xq-text-primary font-medium">xiangqix-engine</strong>；也可在设置中下载官方棋力资源，或通过「导入本地引擎」接入第三方 UCI / UCCI 引擎。
                </p>
              </div>
            )}

            {/* Step 1: 10s Layout Orientation */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="font-semibold xq-text-primary">10 秒认清界面布局</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                <div className="p-2 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-0.5">
                  <div className="font-medium xq-text-primary">左侧工具轨</div>
                  <p className="xq-text-secondary leading-snug">
                    棋谱库、导入/导出、宽屏三栏，底部为音效、主题、帮助与设置。
                  </p>
                </div>
                <div className="p-2 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-0.5">
                  <div className="font-medium xq-text-primary">顶栏</div>
                  <p className="xq-text-secondary leading-snug">
                    切换三大模式、打开命令面板（⌘K），右侧放连线、消息中心与云同步。
                  </p>
                </div>
                <div className="p-2 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-0.5">
                  <div className="font-medium xq-text-primary">右侧分析栏</div>
                  <p className="xq-text-secondary leading-snug">
                    上方为引擎实时分析，下方切换回合棋谱、定式参考、复盘报告与 AI 教练。
                  </p>
                </div>
              </div>
            </div>

            {/* Step 2: 3 Core Modes */}
            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="font-semibold xq-text-primary">按你的目的选一个模式（顶栏随时切换）</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] flex flex-col justify-between gap-2">
                  <div className="space-y-1">
                    <div className="flex items-center gap-1.5 font-medium xq-text-primary">
                      <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                      <span>拆棋复盘</span>
                    </div>
                    <p className="text-xs xq-text-secondary leading-snug">
                      看 AI 推荐、试走分支、听 AI 教练讲棋，给整盘棋打分找漏招。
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
                      和不同棋力的电脑练棋或朋友同屏对下，支持让子与加秒棋钟。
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
                      自由摆残局或贴入 FEN，摆完一键拿去复盘或直接跟电脑开杀。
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
              <div className="font-semibold xq-text-primary">30 秒看懂 AI 评分与两种分析</div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-1">
                  <div className="font-medium xq-text-primary">盘面分值怎么读？</div>
                  <ul className="space-y-0.5 xq-text-secondary list-disc pl-4">
                    <li>
                      <code className="font-mono-tabular xq-text-primary">均势</code>：双方旗鼓相当
                    </li>
                    <li>
                      <code className="font-mono-tabular xq-text-primary">红+1.00</code> /{' '}
                      <code className="font-mono-tabular xq-text-primary">黑+1.00</code>：约领先一兵（+3.00 以上常为胜势）
                    </li>
                    <li>
                      <code className="font-mono-tabular xq-text-primary">杀3</code>：已算清 3 步内必杀着法
                    </li>
                  </ul>
                </div>

                <div className="p-2.5 rounded-md border xq-border bg-[var(--xq-bg-elevated)] space-y-1">
                  <div className="font-medium xq-text-primary">「开始分析」和「复盘报告」选哪个？</div>
                  <ul className="space-y-0.5 xq-text-secondary list-disc pl-4">
                    <li>
                      <strong className="xq-text-primary font-medium">开始分析</strong>：看
                      <strong className="xq-text-primary font-medium">当前这一步</strong>，实时画箭头推荐着法。
                    </li>
                    <li>
                      <strong className="xq-text-primary font-medium">复盘报告</strong>：给
                      <strong className="xq-text-primary font-medium">整盘棋体检</strong>，画局势图并标出漏招败着。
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
                <span className="font-semibold xq-text-primary">拆棋复盘：分支、标注与推演</span>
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
                  <strong className="xq-text-primary font-medium">试走不覆盖原谱</strong>：历史步改走自动生分支；按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">↑</kbd> /{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">↓</kbd> 切换同手变着，支持升为主变或删除。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">画线写批注</strong>：右键拖拽画战术箭头、右键单击交点画圆圈；每步可写文字笔记与棋评符号，导出 PGN 完整保留。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">默认 24 层自动停手</strong>：兼顾棋力与发热，深挖残局可在设置切 30 层或不封顶；悬停候选着法即时预览，按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">Space</kbd> 走最佳着。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">讲棋与双擎工具</strong>：按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">G</kbd> 开关防剧透遮罩，
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">X</kbd> 左右镜像整谱，挂载副引擎后按{' '}
                  <kbd className="px-1 rounded border xq-border font-mono-tabular text-xs">C</kbd> 开启双擎对比。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                  <Sparkles className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>AI 教练讲棋与直播推流</span>
                </div>
                <button
                  type="button"
                  onClick={onOpenSettingsFromHelp}
                  className="px-2 py-0.5 rounded xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <span>配置模型</span>
                  <ArrowRight className="w-3 h-3" />
                </button>
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">看懂每一步为什么好</strong>（Pro 会员）：右侧「AI 教练」页签结合引擎主变，提供单步攻防讲解、自由追问与整盘复盘总结，支持要点 / 教学 / 解说三种风格。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">密钥仅存本机</strong>：在「设置 → AI 教练与模型」选择模型商并填入 API Key，直连模型商不经第三方中转。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">直播 AI 讲棋推流</strong>（年卡 / 终身版）：一键开播后落子自动解说，支持观战/自弈防作弊切换；未配模型时也能用本地模板零延迟播报。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <span className="font-semibold xq-text-primary">实战对弈、残局开局与定式参考</span>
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
                  <strong className="xq-text-primary font-medium">灵活练棋</strong>：人机（6 档棋力：入门/新手/业余/进阶/大师/全力，全力支持单步用时与「立即落子」）或本地双人；支持分先 / 让先 / 让左马 / 让双马与加秒棋钟，终局一键转入复盘。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">残局直接对攻</strong>：在「局面编辑」摆好局面或贴入 FEN 后，可一键带入实战或拆棋。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">四源开局定式</strong>：支持内置库（含左右镜像）、私人树（汇总个人谱库）、外挂{' '}
                  <code className="font-mono-tabular text-xs">.bin/.obk</code> 与设置内按需开启的公开云库；宽屏可点左侧工具轨开启三栏常驻。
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
                  <strong className="xq-text-primary font-medium">拖入即开</strong>：把{' '}
                  <code className="font-mono-tabular text-xs">.pgn / .xqf / .fen / .txt / .json</code> 文件直接拖进窗口即可打开，自动兼容 UTF-8 与老棋谱中文编码。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">截图自动摆盘</strong>：在「导入 / 识盘 → 图片识别局面」粘贴或选择网页/聊天里的残局截图即可自动还原。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                  <BookOpen className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>棋谱库、错题本与战报分享</span>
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
                  <strong className="xq-text-primary font-medium">典籍与全库搜同形</strong>：内置名局古谱与残局排局；自存谱库支持文件夹与标签整理，并可按当前盘面全库搜同形（含左右镜像）。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">错题本盲走特训</strong>：把复盘发现的漏招存入错题本，随时盲测重练。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">棋谱与局面分享</strong>：「分享与导出」可复制分享链接、微信纯中文棋谱、标准 PGN 与 FEN。
                </li>
              </ul>
            </div>

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-1.5">
              <div className="flex items-center justify-between gap-2 flex-wrap">
                <div className="flex items-center gap-1.5 font-semibold xq-text-primary">
                  <Link2 className="w-3.5 h-3.5 text-[var(--xq-accent-gold)] shrink-0" />
                  <span>连线外部棋盘、备份与云同步</span>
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
                        <span>账号与同步</span>
                      </button>
                    </>
                  )}
                </div>
              </div>
              <ul className="space-y-1 xq-text-secondary list-disc pl-4">
                <li>
                  <strong className="xq-text-primary font-medium">观棋与自动走棋</strong>：登录免费账号即可观棋分析双方着法（拆变着时主谱后台同步，点「回主谱」对齐）；年卡 / 终身版支持自动走棋（思考节奏「快棋 / 均衡 / 全力」同时决定单步思考上限，支持新局自动续走）。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">权限一键引导</strong>：macOS 开启屏幕录制后点弹窗内「已开启，立即重启」（辅助功能勾选即生效）；Windows 遇管理员窗口可点弹窗「以管理员身份重启」；深色皮肤可按需下载 AI 识别模型。
                </li>
                <li>
                  <strong className="xq-text-primary font-medium">本地优先与跨端互通</strong>：本地分析、对弈、复盘与谱库永久离线可用；换机可在棋谱库导出备份，或登录账号与手机端云同步。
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
                <div className="font-semibold xq-text-primary">全局与界面</div>
                <div className="space-y-1 text-xs">
                  {[
                    ['Ctrl/Cmd + K', '打开 / 关闭命令面板'],
                    ['F1 / ?', '打开帮助与用户手册'],
                    ['F', '上下翻转棋盘视角'],
                    ['N', '显示 / 隐藏路数坐标'],
                    ['H', '请求引擎支招'],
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
                <div className="font-semibold xq-text-primary">拆棋与看谱</div>
                <div className="space-y-1 text-xs">
                  {[
                    ['← / → / 滚轮', '退一步 / 进一步（棋盘滚轮步进）'],
                    ['Home / End', '跳至开局 / 终局'],
                    ['↑ / ↓', '切换同层兄弟变着'],
                    ['Alt + 1~4', '快速切换右栏四大标签'],
                    ['Ctrl/Cmd + Shift + C', '复制当前局面 FEN'],
                    ['A', '开关实时分析'],
                    ['Space', '走出当前引擎最佳着'],
                    ['C', '开关双擎对比'],
                    ['G / X', '防剧透遮罩 / 左右镜像整谱'],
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
                <div className="font-semibold xq-text-primary">命令面板单键直达（先按 ⌘K）</div>
                <div className="space-y-1 text-xs">
                  {[
                    ['1 / 2 / 3', '复盘 / 实战 / 局面编辑'],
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
                  <li>左键点击或拖拽走子；右键拖拽画战术箭头，右键单击交点画圆圈。</li>
                  <li>将 <code className="font-mono-tabular">.pgn / .xqf / .fen / .json</code> 文件直接拖入窗口即可导入。</li>
                  <li>鼠标悬停在候选主变上，可在棋盘即时预览后续走法。</li>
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
                    本地优先 · 跨平台象棋复盘、AI 讲棋、对弈与棋谱管理桌面工具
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

            <div className="p-3 rounded-lg border xq-border bg-[var(--xq-bg-canvas)] space-y-2">
              <div className="flex items-start justify-between flex-wrap gap-2">
                <div className="space-y-0.5 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold xq-text-primary">问题排查与脱敏诊断</span>
                    {recentDiagCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded bg-[var(--xq-bg-elevated)] border xq-border text-[11px] xq-text-muted font-mono-tabular">
                        近期异常 {recentDiagCount} 条
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] xq-text-muted leading-snug">
                    仅包含版本、系统环境、权限/模型状态与脱敏运行异常，不含棋谱内容、账号邮箱或登录令牌。
                  </p>
                </div>

                <div className="flex items-center flex-wrap gap-1.5">
                  <button
                    type="button"
                    disabled={diagBusy}
                    onClick={() => void handleCopyDiagnostics()}
                    className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    {diagCopied ? (
                      <Check className="w-3.5 h-3.5 text-[var(--xq-accent-jade)]" />
                    ) : (
                      <Copy className="w-3.5 h-3.5" />
                    )}
                    <span>{diagCopied ? '已复制' : '复制诊断信息'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={diagBusy}
                    onClick={() => void handleExportDiagnostics()}
                    className="px-2.5 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                  >
                    <FileText className="w-3.5 h-3.5" />
                    <span>导出诊断文件</span>
                  </button>
                  <button
                    type="button"
                    disabled={diagBusy}
                    onClick={() => void handleToggleDiagPreview()}
                    className="px-2 py-1.5 rounded-md xq-btn-secondary text-xs flex items-center gap-1 cursor-pointer disabled:opacity-60"
                  >
                    {diagPreviewOpen ? (
                      <EyeOff className="w-3.5 h-3.5" />
                    ) : (
                      <Eye className="w-3.5 h-3.5" />
                    )}
                    <span>{diagPreviewOpen ? '收起预览' : '预览内容'}</span>
                  </button>
                </div>
              </div>

              {diagNotice && (
                <div
                  className={`text-xs ${
                    diagNotice.tone === 'ok'
                      ? 'text-[var(--xq-accent-jade)]'
                      : 'text-[var(--xq-accent-amber)]'
                  }`}
                >
                  {diagNotice.text}
                </div>
              )}

              {diagPreviewOpen && diagPreviewText && (
                <pre className="p-2.5 rounded border xq-border bg-[var(--xq-bg-elevated)] text-[11px] leading-relaxed xq-text-secondary font-mono-tabular max-h-48 overflow-auto xq-scrollbar whitespace-pre-wrap break-all select-text">
                  {diagPreviewText}
                </pre>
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
