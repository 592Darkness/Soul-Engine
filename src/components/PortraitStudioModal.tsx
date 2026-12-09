import React, { useRef, useState } from 'react';
import { ImagePlus, Loader2, Sparkles, Trash2, X } from 'lucide-react';
import type { Soul } from '../types/soul';
import { uploadOrCompressPortrait } from '../utils/assetUpload';
import { SoulAvatar } from './SoulAvatar';

export const AvatarStudioModal: React.FC<{
  open: boolean;
  soul: Soul | null;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onClose: () => void;
}> = ({ open, soul, onUpdateSoulPatch, onClose }) => {
  const portraitFileRef = useRef<HTMLInputElement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open || !soul) return null;

  const portraitSrc = soul.avatarConfig?.portraitUrl || soul.avatarUrl || '';

  const handleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setErrorMsg(null);
    setUploading(true);
    try {
      const result = await uploadOrCompressPortrait(file, { soulId: soul.id });
      onUpdateSoulPatch(soul.id, {
        avatarUrl: result.url,
        avatarConfig: {
          ...soul.avatarConfig,
          portraitUrl: result.url,
        },
      });
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not upload profile picture.');
    } finally {
      setUploading(false);
    }
  };

  const handleClear = () => {
    onUpdateSoulPatch(soul.id, {
      avatarUrl: '',
      avatarConfig: {
        ...soul.avatarConfig,
        portraitUrl: undefined,
      },
    });
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Portrait Studio"
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-xl max-h-[90dvh] rounded-t-3xl sm:rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center">
              <Sparkles className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold">
                Profile Portrait &amp; Visuals · {soul.name}
              </h2>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Static profile picture &amp; physical appearance description
              </p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Close Portrait Studio"
            className="p-2 rounded-xl text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Profile Picture Section */}
          <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#0E0E11] p-4 space-y-4">
            <h3 className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
              Static Profile Picture
            </h3>

            <div className="flex items-center gap-4">
              <div className="h-20 w-20 rounded-2xl overflow-hidden border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#1C1C22] shrink-0">
                {portraitSrc ? (
                  <img
                    src={portraitSrc}
                    alt={soul.name}
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <div className="h-full w-full flex items-center justify-center text-xl font-bold text-[#D94A56]">
                    {soul.name.slice(0, 2).toUpperCase()}
                  </div>
                )}
              </div>

              <div className="flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => portraitFileRef.current?.click()}
                    disabled={uploading}
                    className="px-3.5 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-2 disabled:opacity-60 transition-colors"
                  >
                    {uploading ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ImagePlus className="w-3.5 h-3.5" />}
                    <span>{uploading ? 'Processing…' : 'Upload Portrait'}</span>
                  </button>
                  <input
                    ref={portraitFileRef}
                    type="file"
                    accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                    onChange={handleUpload}
                    className="hidden"
                  />

                  {portraitSrc && (
                    <button
                      type="button"
                      onClick={handleClear}
                      className="px-3 py-2 rounded-xl border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-rose-600 dark:border-[#272730] dark:bg-[#16161B] text-xs dark:text-[#9898A6] dark:hover:text-red-400 flex items-center gap-1.5 transition-colors"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Remove</span>
                    </button>
                  )}
                </div>

                <p className="text-[11px] text-[#5F677A] dark:text-[#8E8E9E]">
                  Compressed automatically to lightweight WebP (&lt;180 KB) for fast mobile rendering.
                </p>

                {errorMsg && (
                  <p role="alert" className="text-xs text-rose-600 dark:text-red-400">
                    {errorMsg}
                  </p>
                )}
              </div>
            </div>
          </div>

          {/* Visual Description Section */}
          <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#0E0E11] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <label htmlFor="modal-appearance" className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
                Physical Appearance &amp; Aesthetic
              </label>
            </div>
            <textarea
              id="modal-appearance"
              rows={3}
              value={soul.appearance || ''}
              onChange={(e) => onUpdateSoulPatch(soul.id, { appearance: e.target.value })}
              placeholder="e.g. Dark wavy hair, amber eyes, charcoal ribbed knit sweater, silver ring..."
              className="w-full rounded-xl border border-[#D9E0EC] bg-white text-[#111318] placeholder:text-[#5F677A] dark:border-[#272730] dark:bg-[#16161B] p-3 text-sm dark:text-[#F2F2F5] dark:placeholder:text-[#686878] focus:outline-none focus:border-[#D94A56]"
            />
          </div>
        </div>

        <div className="px-5 py-3.5 border-t border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#0E0E11] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};

export const PortraitStudio = AvatarStudioModal;
export default AvatarStudioModal;
