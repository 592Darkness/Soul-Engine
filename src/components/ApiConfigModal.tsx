import React, { useEffect, useState } from 'react';
import { AlertCircle, Check, Copy, ExternalLink, Key, RotateCcw, ShieldCheck, X } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getAuthConfigWarnings, getEnvAuthConfig } from '../services/supabaseClient';

export const ApiConfigModal: React.FC<{
  open: boolean;
  onClose: () => void;
}> = ({ open, onClose }) => {
  const { config, updateConfig, resetConfigToEnv, isConfigured } = useAuth();

  const [supabaseUrl, setSupabaseUrl] = useState(config.supabaseUrl);
  const [supabaseAnonKey, setSupabaseAnonKey] = useState(config.supabaseAnonKey);
  const [googleClientId, setGoogleClientId] = useState(config.googleClientId);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSupabaseUrl(config.supabaseUrl);
      setSupabaseAnonKey(config.supabaseAnonKey);
      setGoogleClientId(config.googleClientId);
      setValidationError(null);
      setSaveSuccess(false);
    }
  }, [open, config.supabaseUrl, config.supabaseAnonKey, config.googleClientId]);

  if (!open) return null;

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const envDefaults = getEnvAuthConfig();
  const hasLocalOverride =
    config.supabaseUrl !== envDefaults.supabaseUrl ||
    config.supabaseAnonKey !== envDefaults.supabaseAnonKey ||
    config.googleClientId !== envDefaults.googleClientId;

  const liveWarnings = getAuthConfigWarnings({
    supabaseUrl: supabaseUrl.trim(),
    supabaseAnonKey: supabaseAnonKey.trim(),
    googleClientId: googleClientId.trim(),
  });

  const handleCopyOrigin = () => {
    if (!currentOrigin) return;
    void navigator.clipboard.writeText(currentOrigin);
    setCopiedOrigin(true);
    setTimeout(() => setCopiedOrigin(false), 2000);
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);

    const trimmedUrl = supabaseUrl.trim();
    const trimmedKey = supabaseAnonKey.trim();
    const trimmedClientId = googleClientId.trim();

    if (trimmedUrl) {
      if (/\s/.test(trimmedUrl)) {
        setValidationError('Supabase Project URL must not contain spaces or extra environment variable lines.');
        return;
      }
      try {
        const u = new URL(trimmedUrl);
        if (u.protocol !== 'http:' && u.protocol !== 'https:') {
          setValidationError('Supabase URL must start with https:// or http://');
          return;
        }
      } catch {
        setValidationError('Invalid Supabase URL format.');
        return;
      }
      if (!trimmedKey) {
        setValidationError('Supabase Public Anon Key is required when Supabase URL is provided.');
        return;
      }
    } else if (trimmedKey) {
      setValidationError('Supabase Project URL is required when Anon Key is provided.');
      return;
    }

    if (trimmedClientId.startsWith('GOCSPX-')) {
      setValidationError(
        'That looks like a Google Client Secret (GOCSPX-...). Enter your OAuth Web Client ID ending in .apps.googleusercontent.com.'
      );
      return;
    }

    updateConfig({
      supabaseUrl: trimmedUrl,
      supabaseAnonKey: trimmedKey,
      googleClientId: trimmedClientId,
    });

    setSaveSuccess(true);
    setTimeout(() => {
      setSaveSuccess(false);
      onClose();
    }, 700);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="API & OAuth Configuration"
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/80 flex items-center justify-center p-4 backdrop-blur-sm"
    >
      <div className="w-full max-w-lg rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] dark:text-[#F2F2F5] shadow-2xl flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] flex items-center justify-between dark:bg-[#121217]">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center">
              <Key className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold text-[#111318] dark:text-[#F2F2F5]">
                API &amp; OAuth Configuration
              </h2>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Configure production Supabase Auth &amp; Google Identity Services
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close API configuration"
            className="p-2 rounded-lg text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Form Body */}
        <form onSubmit={handleSave} className="p-5 space-y-4 text-xs overflow-y-auto max-h-[80dvh]">
          {isConfigured && liveWarnings.length === 0 ? (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/20 p-3 flex items-center gap-2 dark:text-emerald-300">
              <ShieldCheck className="w-4 h-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
              <span>Supabase client initialized with active project credentials.</span>
            </div>
          ) : liveWarnings.length > 0 ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/25 p-3 dark:text-amber-200 space-y-1.5">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400" />
                <span>Credential Format Check</span>
              </div>
              <ul className="space-y-1 text-[11px] text-amber-800 dark:text-amber-300/85 leading-relaxed list-disc pl-4">
                {liveWarnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="rounded-xl border border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/20 p-3 dark:text-amber-200 space-y-1">
              <div className="font-semibold">Production Credentials Setup</div>
              <p className="text-[11px] text-amber-800 dark:text-amber-300/80 leading-relaxed">
                Environment variables were not injected at build time. Enter your real Supabase Project
                URL, Anon Key, and Google OAuth Client ID below to persist them in browser storage.
              </p>
            </div>
          )}

          {/* Authorized Origin Box */}
          <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-3 space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold text-[#3B4252] dark:text-[#9898A6]">Authorized JavaScript Origin</span>
              <button
                type="button"
                onClick={handleCopyOrigin}
                className="text-[11px] text-[#D94A56] hover:underline flex items-center gap-1 whitespace-nowrap shrink-0"
              >
                {copiedOrigin ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                {copiedOrigin ? 'Copied' : 'Copy Origin'}
              </button>
            </div>
            <div className="font-mono text-[11px] bg-white px-2.5 py-1.5 rounded border border-[#E1E6F0] select-all break-all text-[#111318] dark:bg-[#09090B] dark:border-[#272730] dark:text-[#F2F2F5]">
              {currentOrigin}
            </div>
            <p className="text-[11px] text-[#5F677A] dark:text-[#71717A]">
              Register this exact origin in Google Cloud Console and Supabase Auth Redirect URLs.
            </p>
          </div>

          {/* Supabase URL */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="cfg-supabase-url" className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
                Supabase Project URL
              </label>
              <a
                href="https://supabase.com/dashboard"
                target="_blank"
                rel="noreferrer"
                className="text-[10px] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] flex items-center gap-0.5"
              >
                Dashboard <ExternalLink className="w-2.5 h-2.5" />
              </a>
            </div>
            <input
              id="cfg-supabase-url"
              type="text"
              placeholder="https://your-project-id.supabase.co"
              value={supabaseUrl}
              onChange={(e) => setSupabaseUrl(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] px-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
            />
            <p className="text-[10px] text-[#5F677A] dark:text-[#71717A]">
              Env var: <code className="text-[#3B4252] dark:text-[#A1A1AA]">NEXT_PUBLIC_SUPABASE_URL</code>
            </p>
          </div>

          {/* Supabase Anon Key */}
          <div className="space-y-1">
            <label htmlFor="cfg-supabase-key" className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
              Supabase Public Anon Key
            </label>
            <input
              id="cfg-supabase-key"
              type="password"
              placeholder="eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9..."
              value={supabaseAnonKey}
              onChange={(e) => setSupabaseAnonKey(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] px-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
            />
            <p className="text-[10px] text-[#5F677A] dark:text-[#71717A]">
              Env var: <code className="text-[#3B4252] dark:text-[#A1A1AA]">NEXT_PUBLIC_SUPABASE_ANON_KEY</code>
            </p>
          </div>

          {/* Google Client ID */}
          <div className="space-y-1">
            <div className="flex items-center justify-between">
              <label htmlFor="cfg-google-client" className="font-medium text-[#3B4252] dark:text-[#D4D4D8]">
                Google OAuth Web Client ID
              </label>
              <a
                href="https://console.cloud.google.com/apis/credentials"
                target="_blank"
                rel="noreferrer"
                className="text-[10px] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] flex items-center gap-0.5"
              >
                GCP Credentials <ExternalLink className="w-2.5 h-2.5" />
              </a>
            </div>
            <input
              id="cfg-google-client"
              type="text"
              placeholder="1234567890-xxxxxx.apps.googleusercontent.com"
              value={googleClientId}
              onChange={(e) => setGoogleClientId(e.target.value)}
              className="w-full min-h-[40px] rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] px-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
            />
            <p className="text-[10px] text-[#5F677A] dark:text-[#71717A]">
              Env var: <code className="text-[#3B4252] dark:text-[#A1A1AA]">NEXT_PUBLIC_GOOGLE_CLIENT_ID</code>
            </p>
          </div>

          {validationError && (
            <div className="rounded-lg bg-rose-50 border border-rose-200 text-rose-800 dark:bg-rose-950/40 dark:border-rose-900/60 p-2.5 text-xs dark:text-rose-300">
              {validationError}
            </div>
          )}

          {saveSuccess && (
            <div className="rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 dark:bg-emerald-950/40 dark:border-emerald-900/60 p-2.5 text-xs dark:text-emerald-300 flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5" />
              Saved configuration to browser storage.
            </div>
          )}

          {/* Actions */}
          <div className="pt-3 flex items-center justify-between gap-2.5 border-t border-[#E1E6F0] dark:border-[#272730]">
            <div>
              {hasLocalOverride && (
                <button
                  type="button"
                  onClick={() => {
                    resetConfigToEnv();
                    setValidationError(null);
                  }}
                  className="min-h-[38px] px-3 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#9898A6] dark:hover:text-[#F2F2F5] text-xs font-medium flex items-center gap-1.5 whitespace-nowrap"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear Local Override
                </button>
              )}
            </div>
            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="min-h-[38px] px-4 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#9898A6] dark:hover:text-[#F2F2F5] text-xs font-medium whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="submit"
                className="min-h-[38px] px-5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold transition-colors whitespace-nowrap"
              >
                Save Credentials
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
};
