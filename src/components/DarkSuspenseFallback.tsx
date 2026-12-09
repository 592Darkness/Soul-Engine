import React from 'react';
import { Loader2 } from 'lucide-react';

interface DarkSuspenseFallbackProps {
  variant?: 'modal' | 'panel' | 'sidebar';
  label?: string;
}

export const DarkSuspenseFallback: React.FC<DarkSuspenseFallbackProps> = ({
  variant = 'panel',
  label = 'Loading workspace module…',
}) => {
  if (variant === 'modal') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
      >
        <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] px-5 py-4 flex items-center gap-3 shadow-2xl">
          <Loader2 className="w-4 h-4 animate-spin text-[#D94A56] shrink-0" />
          <span className="text-xs font-medium text-[#3B4252] dark:text-[#E4E4EA]">{label}</span>
        </div>
      </div>
    );
  }

  if (variant === 'sidebar') {
    return (
      <div
        role="status"
        aria-live="polite"
        className="h-full w-full bg-[#F1F4FA] dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] flex flex-col items-center justify-center p-6 gap-2.5"
      >
        <Loader2 className="w-4 h-4 animate-spin text-[#D94A56]" />
        <span className="text-xs text-[#5F677A] dark:text-[#9898A6]">{label}</span>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="flex-1 min-h-[240px] w-full bg-[#F7F9FC] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5] flex flex-col items-center justify-center p-6 gap-3"
    >
      <div className="h-10 w-10 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] flex items-center justify-center">
        <Loader2 className="w-4 h-4 animate-spin text-[#D94A56]" />
      </div>
      <span className="text-xs font-medium text-[#5F677A] dark:text-[#9898A6]">{label}</span>
    </div>
  );
};
