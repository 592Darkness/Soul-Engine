import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { HelpCircle } from 'lucide-react';

interface HelpTipProps {
  title: string;
  body: string;
  align?: 'left' | 'right';
}

export const HelpTip: React.FC<HelpTipProps> = ({ title, body, align = 'left' }) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; placement: 'bottom' | 'top' }>({
    top: 0,
    left: 0,
    placement: 'bottom',
  });
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!open) return;

    const updatePosition = () => {
      const btn = btnRef.current;
      if (!btn) return;
      const rect = btn.getBoundingClientRect();
      const popWidth = 272;
      const spaceBelow = window.innerHeight - rect.bottom;
      const placement: 'bottom' | 'top' = spaceBelow < 180 && rect.top > 180 ? 'top' : 'bottom';

      let left = align === 'right' ? rect.right - popWidth : rect.left;
      left = Math.max(12, Math.min(window.innerWidth - popWidth - 12, left));
      const top = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8;

      setCoords({ top, left, placement });
    };

    updatePosition();

    const onDocClick = (e: MouseEvent) => {
      const target = e.target as Node;
      if (
        btnRef.current &&
        !btnRef.current.contains(target) &&
        popRef.current &&
        !popRef.current.contains(target)
      ) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, align]);

  return (
    <span className="relative inline-flex items-center align-middle">
      <button
        ref={btnRef}
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setOpen((v) => !v);
        }}
        aria-label={`Explain ${title}`}
        aria-expanded={open}
        title={title}
        className={`inline-flex h-5 w-5 items-center justify-center rounded-full transition-colors ${
          open
            ? 'bg-[#D94A56]/15 text-[#C33B47] dark:bg-[#D94A56]/20 dark:text-[#D94A56]'
            : 'text-[#5F677A] hover:bg-slate-900/5 hover:text-[#111318] dark:text-[#8E8E9E] dark:hover:bg-white/10 dark:hover:text-white'
        }`}
      >
        <HelpCircle className="h-3.5 w-3.5" />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popRef}
            role="tooltip"
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: 272,
              transform: coords.placement === 'top' ? 'translateY(-100%)' : 'none',
            }}
            className="z-[100] rounded-xl border border-[#E1E6F0] bg-white p-3 text-left text-xs text-[#3B4252] shadow-2xl dark:border-[#2D2D38] dark:bg-[#141419] dark:text-[#E4E4EC]"
          >
            <div className="font-semibold text-[#111318] dark:text-white">{title}</div>
            <p className="mt-1 leading-relaxed text-[#5F677A] dark:text-[#A7A7B6]">{body}</p>
          </div>,
          document.body
        )}
    </span>
  );
};
