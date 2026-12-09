import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, Package, Smartphone, X } from 'lucide-react';

interface PWAInstallModalProps {
  open: boolean;
  isInstallable: boolean;
  isAndroid: boolean;
  isIOS: boolean;
  isInAppBrowser: boolean;
  onInstallNative: () => Promise<boolean>;
  onClose: () => void;
}

export const PWAInstallModal: React.FC<PWAInstallModalProps> = ({
  open,
  isInstallable,
  isAndroid,
  isIOS,
  isInAppBrowser,
  onInstallNative,
  onClose,
}) => {
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [apkUrl, setApkUrl] = useState<string>('');

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch('/api/pwa/distribution')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { apkUrl?: string } | null) => {
        if (!cancelled && data?.apkUrl) {
          setApkUrl(data.apkUrl);
        }
      })
      .catch(() => {
        // ignore network errors when offline
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  if (!open) return null;

  const currentUrl = typeof window !== 'undefined' ? window.location.origin : '';

  const handleCopyUrl = () => {
    if (!currentUrl) return;
    void navigator.clipboard.writeText(currentUrl);
    setCopiedUrl(true);
    window.setTimeout(() => setCopiedUrl(false), 2000);
  };

  const handleNativeClick = async () => {
    const accepted = await onInstallNative();
    if (accepted) {
      onClose();
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Install Soul Engine on your device"
      className="fixed inset-0 z-50 pt-safe bg-slate-900/50 dark:bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-md max-h-full rounded-t-3xl sm:rounded-3xl bg-white dark:bg-[#17171C] border border-[#E1E6F0] dark:border-[#2C2C36] p-6 pb-[calc(1.5rem+env(safe-area-inset-bottom,0px))] space-y-4 shadow-2xl overflow-y-auto">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="w-10 h-10 rounded-2xl bg-[#D94A56]/12 text-[#D94A56] flex items-center justify-center shrink-0">
              <Smartphone className="w-5 h-5" />
            </div>
            <div>
              <h3 className="font-display text-lg font-semibold leading-tight">
                Install Soul Engine
              </h3>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Full-screen app icon, faster startup &amp; push alerts
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close install guide"
            className="h-9 w-9 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] flex items-center justify-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {isInstallable && (
          <div className="rounded-2xl border border-[#D94A56]/30 bg-[#D94A56]/8 p-4 space-y-3">
            <p className="text-xs text-[#111318] dark:text-[#F2F2F5] leading-relaxed">
              Your browser is ready to install Soul Engine directly onto your home screen and app drawer.
            </p>
            <button
              type="button"
              onClick={() => void handleNativeClick()}
              className="w-full min-h-[44px] rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center justify-center gap-2 hover:bg-[#C33B47] transition-colors"
            >
              <Download className="w-4 h-4" />
              Install Soul Engine Now
            </button>
          </div>
        )}

        {apkUrl && !isIOS && (
          <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#111116] p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold">
              <Package className="w-4 h-4 text-[#D94A56]" />
              Android APK Package Available
            </div>
            <p className="text-xs text-[#5F677A] dark:text-[#C5C7D3] leading-relaxed">
              Prefer sideloading directly? Download the signed Android APK wrapper.
            </p>
            <a
              href={apkUrl}
              download="soul-engine.apk"
              className="w-full min-h-[42px] rounded-xl border border-[#D94A56]/40 bg-[#D94A56]/10 text-[#D94A56] text-xs font-semibold flex items-center justify-center gap-2 hover:bg-[#D94A56]/15 transition-colors"
            >
              <Download className="w-4 h-4" />
              Download Android APK
            </a>
          </div>
        )}

        {isInAppBrowser && (
          <div className="rounded-2xl border border-amber-500/35 bg-amber-500/10 p-4 space-y-2.5">
            <div className="flex items-center gap-2 text-xs font-semibold text-amber-800 dark:text-amber-300">
              <ExternalLink className="w-4 h-4 shrink-0" />
              Opened inside an in-app browser
            </div>
            <p className="text-xs text-[#5F677A] dark:text-[#C5C7D3] leading-relaxed">
              In-app browsers (WhatsApp, Instagram, Discord, Gmail) block Android app installation.
              Tap the <strong>⋮</strong> menu in the top corner and choose{' '}
              <strong>Open in Chrome</strong>, or copy the link below and open it in Chrome.
            </p>
            {currentUrl && (
              <button
                type="button"
                onClick={handleCopyUrl}
                className="w-full min-h-[40px] px-3 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#0E0E11] text-xs font-semibold flex items-center justify-center gap-2 hover:border-[#D94A56]"
              >
                {copiedUrl ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                    Link Copied — Paste in Chrome
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy App Link
                  </>
                )}
              </button>
            )}
          </div>
        )}

        {!isInstallable && isIOS && (
          <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#111116] p-4 space-y-2">
            <div className="text-xs font-semibold">Install on iPhone / iPad (Safari)</div>
            <ol className="list-decimal list-inside space-y-1.5 text-xs text-[#5F677A] dark:text-[#C5C7D3] leading-relaxed">
              <li>
                Tap the <strong>Share</strong> icon in Safari&apos;s toolbar.
              </li>
              <li>
                Scroll down and select <strong>Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong>Add</strong> in the top-right corner.
              </li>
            </ol>
          </div>
        )}

        {!isInstallable && !isIOS && (isAndroid || !isInAppBrowser) && (
          <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#111116] p-4 space-y-2">
            <div className="text-xs font-semibold">
              {isAndroid ? 'Install on Android (Chrome)' : 'Install from Browser'}
            </div>
            <ol className="list-decimal list-inside space-y-1.5 text-xs text-[#5F677A] dark:text-[#C5C7D3] leading-relaxed">
              {isAndroid ? (
                <>
                  <li>
                    Open this page in <strong>Google Chrome</strong>.
                  </li>
                  <li>
                    Tap the <strong>⋮</strong> menu in the top-right corner.
                  </li>
                  <li>
                    Tap <strong>Install app</strong> (or <strong>Add to Home screen</strong>) and confirm <strong>Install</strong>.
                  </li>
                </>
              ) : (
                <>
                  <li>
                    Click the <strong>Install</strong> icon in your browser&apos;s address bar (Chrome / Edge).
                  </li>
                  <li>
                    Or open the browser menu <strong>⋮ → Cast, save, and share → Install page as app</strong>.
                  </li>
                </>
              )}
            </ol>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] text-xs font-semibold hover:border-[#D94A56]"
        >
          Close
        </button>
      </div>
    </div>
  );
};
