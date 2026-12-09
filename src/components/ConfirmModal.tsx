import React, { useEffect } from 'react';
import { AlertTriangle, X } from 'lucide-react';

interface ConfirmModalProps {
  open: boolean;
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'warning';
  onConfirm: () => void;
  onCancel: () => void;
}

export const ConfirmModal: React.FC<ConfirmModalProps> = ({
  open,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  onConfirm,
  onCancel,
}) => {
  useEffect(() => {
    if (!open) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [open, onCancel]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div className="w-full max-w-md rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#2C2C36] dark:bg-[#17171C] dark:text-[#F2F2F5] shadow-2xl overflow-hidden">
        <div className="flex items-start justify-between gap-3 px-5 pt-5 pb-3">
          <div className="flex items-start gap-3">
            <div
              className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                tone === 'danger'
                  ? 'bg-[#D94A56]/12 text-[#C33B47] dark:bg-[#D94A56]/15 dark:text-[#FF6B77]'
                  : 'bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300'
              }`}
            >
              <AlertTriangle className="h-4 w-4" />
            </div>
            <div>
              <h3 id="confirm-modal-title" className="text-base font-semibold tracking-tight">
                {title}
              </h3>
              <p className="mt-1.5 text-xs leading-relaxed text-[#5F677A] dark:text-[#A7A7B5]">{description}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close confirmation dialog"
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#5F677A] hover:bg-slate-900/5 hover:text-[#111318] dark:text-[#9898A6] dark:hover:bg-white/10 dark:hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-2 flex items-center justify-end gap-2 border-t border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#26262F] dark:bg-[#131318] px-5 py-3.5">
          <button
            type="button"
            onClick={onCancel}
            className="min-h-[40px] rounded-xl border border-[#E1E6F0] bg-white px-4 text-xs font-medium text-[#3B4252] hover:bg-[#F4F6FB] dark:border-[#2E2E3A] dark:bg-[#1C1C23] dark:text-[#D6D6DF] dark:hover:bg-[#24242D]"
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className={`min-h-[40px] rounded-xl px-4 text-xs font-semibold text-white transition-colors ${
              tone === 'danger'
                ? 'bg-[#D94A56] hover:bg-[#C33B47]'
                : 'bg-amber-600 hover:bg-amber-500'
            }`}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
};
