import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import type { GameMetadata } from '../../types/xiangqi';

export interface GameMetadataModalProps {
  metadata: GameMetadata;
  onSaveMetadata: (meta: GameMetadata) => void;
  onClose: () => void;
}

export const GameMetadataModal: React.FC<GameMetadataModalProps> = ({
  metadata,
  onSaveMetadata,
  onClose,
}) => {
  const [metaDraft, setMetaDraft] = useState<GameMetadata>(metadata);

  useEffect(() => {
    setMetaDraft(metadata);
  }, [metadata]);

  return (
    <div className="p-5 space-y-4">
      <div className="flex items-center justify-between border-b xq-border pb-3">
        <h3 className="text-base font-semibold">编辑对局信息</h3>
        <button
          type="button"
          onClick={onClose}
          className="p-1 rounded hover:bg-[var(--xq-bg-hover)] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-2 gap-3 text-[0.8125rem]">
        <div>
          <label className="block xq-text-secondary mb-1 font-medium">红方棋手</label>
          <input
            type="text"
            value={metaDraft.redPlayer}
            onChange={(e) => setMetaDraft({ ...metaDraft, redPlayer: e.target.value })}
            className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
          />
        </div>
        <div>
          <label className="block xq-text-secondary mb-1 font-medium">黑方棋手</label>
          <input
            type="text"
            value={metaDraft.blackPlayer}
            onChange={(e) => setMetaDraft({ ...metaDraft, blackPlayer: e.target.value })}
            className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
          />
        </div>
        <div>
          <label className="block xq-text-secondary mb-1 font-medium">赛事名称</label>
          <input
            type="text"
            value={metaDraft.event}
            onChange={(e) => setMetaDraft({ ...metaDraft, event: e.target.value })}
            className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
          />
        </div>
        <div>
          <label className="block xq-text-secondary mb-1 font-medium">开局体系</label>
          <input
            type="text"
            value={metaDraft.opening}
            onChange={(e) => setMetaDraft({ ...metaDraft, opening: e.target.value })}
            className="w-full px-2.5 py-1.5 rounded-md border xq-border bg-[var(--xq-bg-canvas)]"
          />
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-3 border-t xq-border text-[0.8125rem]">
        <button
          type="button"
          onClick={onClose}
          className="px-3.5 py-1.5 rounded-md xq-btn-secondary cursor-pointer"
        >
          取消
        </button>
        <button
          type="button"
          onClick={() => {
            onSaveMetadata(metaDraft);
            onClose();
          }}
          className="px-4 py-1.5 rounded-md xq-btn-primary cursor-pointer"
        >
          保存修改
        </button>
      </div>
    </div>
  );
};
