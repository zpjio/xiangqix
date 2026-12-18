import React from 'react';
import { CircleHelp } from 'lucide-react';

export interface FieldHintProps {
  text: string;
  align?: 'center' | 'left' | 'right';
}

/** 轻量问号提示图标（悬停或键盘聚焦显示说明气泡，避免长说明占满界面） */
export const FieldHint: React.FC<FieldHintProps> = ({ text, align = 'center' }) => {
  const alignClass =
    align === 'left'
      ? 'left-0'
      : align === 'right'
        ? 'right-0'
        : 'left-1/2 -translate-x-1/2';

  return (
    <span
      className="relative inline-flex items-center group/hint align-middle"
      tabIndex={0}
      aria-label={text}
    >
      <CircleHelp
        className="w-3.5 h-3.5 xq-text-muted hover:text-[var(--xq-accent-gold)] cursor-help shrink-0 transition-colors"
        aria-hidden="true"
      />
      <span
        role="tooltip"
        className={`pointer-events-none absolute ${alignClass} bottom-full z-40 mb-1.5 hidden w-max max-w-[17rem] rounded-md border xq-border-strong bg-[var(--xq-bg-elevated,var(--xq-bg-surface))] px-2.5 py-1.5 text-xs font-normal leading-snug xq-text-secondary shadow-lg whitespace-normal group-hover/hint:block group-focus/hint:block`}
      >
        {text}
      </span>
    </span>
  );
};
