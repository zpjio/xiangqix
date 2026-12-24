import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CircleHelp } from 'lucide-react';

export interface FieldHintProps {
  text: string;
  align?: 'center' | 'left' | 'right';
  placement?: 'auto' | 'top' | 'bottom';
}

interface TooltipCoords {
  top: number;
  left: number;
  side: 'top' | 'bottom';
}

const TOOLTIP_MAX_WIDTH = 272;
const VIEWPORT_MARGIN = 12;

/** 轻量问号提示图标（Portal 定位 + 视口自动翻转，避免被滚动容器裁剪） */
export const FieldHint: React.FC<FieldHintProps> = ({
  text,
  align = 'center',
  placement = 'auto',
}) => {
  const triggerRef = useRef<HTMLSpanElement | null>(null);
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<TooltipCoords | null>(null);

  const updatePosition = useCallback(() => {
    const el = triggerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = window.innerWidth;
    const preferBottom = placement === 'bottom' || (placement === 'auto' && rect.top < 96);
    const side: 'top' | 'bottom' = preferBottom ? 'bottom' : 'top';
    const top = side === 'bottom' ? rect.bottom + 6 : rect.top - 6;

    let rawLeft =
      align === 'left'
        ? rect.left
        : align === 'right'
          ? rect.right - TOOLTIP_MAX_WIDTH
          : rect.left + rect.width / 2 - TOOLTIP_MAX_WIDTH / 2;

    const maxLeft = Math.max(VIEWPORT_MARGIN, vw - TOOLTIP_MAX_WIDTH - VIEWPORT_MARGIN);
    rawLeft = Math.min(Math.max(rawLeft, VIEWPORT_MARGIN), maxLeft);
    setCoords({ top, left: rawLeft, side });
  }, [align, placement]);

  useLayoutEffect(() => {
    if (!open) return;
    updatePosition();
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('resize', updatePosition);
    return () => {
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('resize', updatePosition);
    };
  }, [open, updatePosition]);

  return (
    <span
      ref={triggerRef}
      className="relative inline-flex items-center align-middle"
      tabIndex={0}
      aria-label={text}
      onMouseEnter={() => setOpen(true)}
      onMouseLeave={() => setOpen(false)}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
    >
      <CircleHelp
        className="w-3.5 h-3.5 xq-text-muted hover:text-[var(--xq-accent-gold)] cursor-help shrink-0 transition-colors"
        aria-hidden="true"
      />
      {open &&
        coords &&
        typeof document !== 'undefined' &&
        createPortal(
          <span
            role="tooltip"
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              maxWidth: TOOLTIP_MAX_WIDTH,
              transform: coords.side === 'top' ? 'translateY(-100%)' : undefined,
            }}
            className="pointer-events-none z-[9999] w-max rounded-md border xq-border-strong bg-[var(--xq-bg-elevated,var(--xq-bg-surface))] px-2.5 py-1.5 text-xs font-normal leading-snug xq-text-secondary shadow-xl whitespace-normal"
          >
            {text}
          </span>,
          document.body,
        )}
    </span>
  );
};
