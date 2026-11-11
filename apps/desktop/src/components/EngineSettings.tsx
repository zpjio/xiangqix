type EngineSettingsProps = {
  open: boolean;
  path: string;
  workDir: string;
  evalFile: string;
  threads: string;
  hashMb: string;
  rememberFen: boolean;
  onPath: (v: string) => void;
  onWorkDir: (v: string) => void;
  onEvalFile: (v: string) => void;
  onThreads: (v: string) => void;
  onHashMb: (v: string) => void;
  onRememberFen: (v: boolean) => void;
  onPickBinary: () => void;
  onPickEval: () => void;
  onSave: () => void;
  onClose: () => void;
};

export function EngineSettings({
  open,
  path,
  workDir,
  evalFile,
  threads,
  hashMb,
  rememberFen,
  onPath,
  onWorkDir,
  onEvalFile,
  onThreads,
  onHashMb,
  onRememberFen,
  onPickBinary,
  onPickEval,
  onSave,
  onClose,
}: EngineSettingsProps) {
  if (!open) return null;
  return (
    <div className="xq-modal" role="dialog" aria-modal="true" aria-label="配置引擎">
      <div className="xq-modal__card">
        <header className="xq-panel__head">
          <h2>配置引擎</h2>
          <button type="button" className="xq-btn" onClick={onClose}>
            关闭
          </button>
        </header>
        <p className="xq-engine__hint">
          引擎与 NNUE 需自备（不随安装包分发）。推荐 Pikafish + pikafish.nnue。
        </p>
        <div className="xq-engine__opts xq-engine__opts--engine">
          <label>
            可执行文件
            <input type="text" value={path} onChange={(e) => onPath(e.target.value)} />
          </label>
          <button type="button" className="xq-btn" onClick={onPickBinary}>
            浏览…
          </button>
          <label>
            工作目录
            <input
              type="text"
              value={workDir}
              onChange={(e) => onWorkDir(e.target.value)}
              placeholder="默认同引擎目录"
            />
          </label>
          <label>
            EvalFile (NNUE)
            <input
              type="text"
              value={evalFile}
              onChange={(e) => onEvalFile(e.target.value)}
            />
          </label>
          <button type="button" className="xq-btn" onClick={onPickEval}>
            浏览 NNUE…
          </button>
          <label>
            Threads
            <input type="text" value={threads} onChange={(e) => onThreads(e.target.value)} />
          </label>
          <label>
            Hash (MB)
            <input type="text" value={hashMb} onChange={(e) => onHashMb(e.target.value)} />
          </label>
          <label className="xq-engine__check">
            <input
              type="checkbox"
              checked={rememberFen}
              onChange={(e) => onRememberFen(e.target.checked)}
            />
            记住最后局面
          </label>
        </div>
        <div className="xq-engine__actions">
          <button type="button" className="xq-btn xq-btn--primary" onClick={onSave}>
            保存并应用
          </button>
        </div>
      </div>
    </div>
  );
}
