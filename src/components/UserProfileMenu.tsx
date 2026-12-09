import React, { useState, useRef, useEffect } from 'react';
import {
  AlertCircle,
  Check,
  ChevronDown,
  Cloud,
  CloudOff,
  Copy,
  Key,
  Link2,
  LogIn,
  LogOut,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import type { CloudSyncState } from '../hooks/useSoulEngineStore';

export const UserProfileMenu: React.FC<{
  onOpenConnectedAccounts: () => void;
  cloudSync?: CloudSyncState;
  onRetryCloudSync?: () => void;
  className?: string;
  compact?: boolean;
  fullWidth?: boolean;
  align?: 'left' | 'right';
}> = ({
  onOpenConnectedAccounts,
  cloudSync,
  onRetryCloudSync,
  className = '',
  compact = false,
  fullWidth = false,
  align,
}) => {
  const { user, profile, setAuthModalOpen, setConfigModalOpen, signOut } = useAuth();
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  const menuAlign = align ?? (compact ? 'left' : 'right');

  useEffect(() => {
    setAvatarFailed(false);
  }, [profile?.avatarUrl]);

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setDropdownOpen(false);
      }
    };
    if (dropdownOpen) {
      document.addEventListener('mousedown', handleClickOutside);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
    };
  }, [dropdownOpen]);

  const handleCopyUserId = () => {
    if (!user?.id) return;
    void navigator.clipboard.writeText(user.id);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 2000);
  };

  if (!user || !profile) {
    return (
      <div className={`relative ${className}`}>
        <button
          type="button"
          onClick={() => setAuthModalOpen(true, 'sign_in')}
          className={`flex items-center justify-center gap-1.5 rounded-xl border border-[#E1E6F0] bg-white text-[#111318] hover:border-[#D94A56] hover:bg-[#D94A56]/10 dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] dark:hover:bg-[#D94A56]/15 transition-colors text-xs font-semibold whitespace-nowrap shrink-0 ${
            compact ? 'h-10 w-10 p-0' : fullWidth ? 'h-10 w-full px-3' : 'h-9 px-3'
          }`}
          title="Sign in / Sign up to Soul Engine"
          aria-label="Sign in"
        >
          <LogIn className="w-4 h-4 text-[#D94A56]" />
          {!compact && <span>Sign In</span>}
        </button>
      </div>
    );
  }

  const initial = (profile.fullName || profile.email || 'S').charAt(0).toUpperCase();
  const showAvatarImg = Boolean(profile.avatarUrl && !avatarFailed);
  const syncStatus = cloudSync?.status || 'idle';
  const syncLabel =
    syncStatus === 'syncing'
      ? 'Syncing...'
      : syncStatus === 'error'
        ? 'Sync error'
        : 'Synced';

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        type="button"
        onClick={() => setDropdownOpen((o) => !o)}
        aria-expanded={dropdownOpen}
        aria-haspopup="true"
        aria-label="User Account Menu"
        title={`${profile.fullName} · ${syncStatus !== 'idle' ? syncLabel : 'Signed in'}`}
        className={`relative flex items-center gap-2 rounded-xl border border-[#E1E6F0] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] transition-colors shrink-0 ${
          compact ? 'h-10 w-10 p-0.5 justify-center' : fullWidth ? 'h-10 w-full px-2.5 justify-between' : 'h-9 px-2.5'
        }`}
      >
        {showAvatarImg ? (
          <img
            src={profile.avatarUrl}
            alt={profile.fullName}
            referrerPolicy="no-referrer"
            onError={() => setAvatarFailed(true)}
            className="w-7 h-7 rounded-lg object-cover bg-[#F4F6FB] border border-[#E1E6F0] dark:bg-[#09090B] dark:border-[#272730] shrink-0"
          />
        ) : (
          <span className="w-7 h-7 rounded-lg bg-[#D94A56]/15 text-[#C33B47] dark:bg-[#D94A56]/20 dark:text-[#D94A56] border border-[#D94A56]/30 flex items-center justify-center text-xs font-semibold shrink-0">
            {initial}
          </span>
        )}
        {compact && syncStatus !== 'idle' && (
          <span
            aria-label={`Cloud status: ${syncLabel}`}
            className={`absolute -bottom-0.5 -right-0.5 h-2.5 w-2.5 rounded-full border-2 border-white dark:border-[#121217] ${
              syncStatus === 'syncing'
                ? 'bg-amber-400 animate-pulse'
                : syncStatus === 'error'
                  ? 'bg-rose-500'
                  : 'bg-emerald-500 dark:bg-emerald-400'
            }`}
          />
        )}
        {!compact && (
          <>
            <div className="text-left max-w-[115px] truncate">
              <div className="text-xs font-semibold truncate leading-none">{profile.fullName}</div>
              <div className="text-[10px] text-[#5F677A] dark:text-[#9898A6] truncate mt-0.5 flex items-center gap-1">
                {syncStatus === 'syncing' ? (
                  <span className="text-amber-700 dark:text-amber-300">Syncing...</span>
                ) : syncStatus === 'error' ? (
                  <span className="text-rose-600 dark:text-rose-400">Sync error</span>
                ) : (
                  <span className="text-emerald-700 dark:text-emerald-400">Synced</span>
                )}
              </div>
            </div>
            <ChevronDown className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
          </>
        )}
      </button>

      {/* Popover Menu */}
      {dropdownOpen && (
        <div
          className={`absolute ${
            menuAlign === 'left' ? 'left-0' : 'right-0'
          } top-full mt-2 w-64 rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] dark:text-[#F2F2F5] p-2 shadow-2xl z-50`}
        >
          {/* User info card */}
          <div className="p-2.5 rounded-xl bg-[#F4F6FB] border border-[#E1E6F0] dark:bg-[#18181B] dark:border-[#272730] space-y-2">
            <div className="flex items-center gap-2.5">
              {showAvatarImg ? (
                <img
                  src={profile.avatarUrl}
                  alt={profile.fullName}
                  referrerPolicy="no-referrer"
                  onError={() => setAvatarFailed(true)}
                  className="w-9 h-9 rounded-xl object-cover bg-white border border-[#E1E6F0] dark:bg-[#09090B] dark:border-[#272730] shrink-0"
                />
              ) : (
                <span className="w-9 h-9 rounded-xl bg-[#D94A56]/15 text-[#C33B47] dark:bg-[#D94A56]/20 dark:text-[#D94A56] border border-[#D94A56]/30 flex items-center justify-center text-sm font-semibold shrink-0">
                  {initial}
                </span>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold truncate">{profile.fullName}</div>
                <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">{profile.email}</div>
                <div className="mt-1 flex items-center gap-1 text-[10px] text-emerald-700 dark:text-emerald-400 font-medium">
                  <ShieldCheck className="w-3 h-3 shrink-0" />
                  <span>{profile.provider === 'google' ? 'Google Auth' : 'Verified Email'}</span>
                </div>
              </div>
            </div>

            {/* Cloud Sync Status row */}
            {cloudSync && (
              <div className="pt-1.5 border-t border-[#E1E6F0] dark:border-[#272730] flex items-center justify-between gap-2 text-[10px]">
                <div className="flex items-center gap-1.5 min-w-0">
                  {syncStatus === 'syncing' ? (
                    <RefreshCw className="w-3 h-3 text-amber-600 dark:text-amber-400 animate-spin shrink-0" />
                  ) : syncStatus === 'error' ? (
                    <CloudOff className="w-3 h-3 text-rose-600 dark:text-rose-400 shrink-0" />
                  ) : (
                    <Cloud className="w-3 h-3 text-emerald-600 dark:text-emerald-400 shrink-0" />
                  )}
                  <span
                    className={`truncate font-medium ${
                      syncStatus === 'syncing'
                        ? 'text-amber-700 dark:text-amber-300'
                        : syncStatus === 'error'
                          ? 'text-rose-700 dark:text-rose-300'
                          : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {syncLabel}
                  </span>
                </div>
                {onRetryCloudSync && (
                  <button
                    type="button"
                    onClick={onRetryCloudSync}
                    className="text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5] flex items-center gap-1 shrink-0"
                    title={cloudSync.error || 'Sync now'}
                  >
                    <RefreshCw className="w-2.5 h-2.5" />
                    <span>{syncStatus === 'error' ? 'Retry' : 'Sync'}</span>
                  </button>
                )}
              </div>
            )}

            {cloudSync?.status === 'error' && cloudSync.error && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/25 px-2 py-1 text-[10px] dark:text-rose-300 flex items-start gap-1">
                <AlertCircle className="w-3 h-3 shrink-0 mt-0.5 text-rose-600 dark:text-rose-400" />
                <span className="break-words line-clamp-2">{cloudSync.error}</span>
              </div>
            )}

            {/* Truncated User ID with copy button */}
            <div className="pt-1.5 border-t border-[#E1E6F0] dark:border-[#272730] flex items-center justify-between text-[10px] text-[#5F677A] dark:text-[#71717A]">
              <span className="font-mono-tabular truncate max-w-[150px]">
                UID: {profile.id.slice(0, 14)}...
              </span>
              <button
                type="button"
                onClick={handleCopyUserId}
                className="text-[#D94A56] hover:underline flex items-center gap-1 font-medium whitespace-nowrap"
              >
                {copiedId ? <Check className="w-2.5 h-2.5" /> : <Copy className="w-2.5 h-2.5" />}
                {copiedId ? 'Copied' : 'Copy'}
              </button>
            </div>
          </div>

          <div className="my-1.5 h-px bg-[#E1E6F0] dark:bg-[#272730]" />

          {/* Menu items */}
          <div className="space-y-0.5">
            <button
              type="button"
              onClick={() => {
                setDropdownOpen(false);
                onOpenConnectedAccounts();
              }}
              className="w-full px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[#3B4252] hover:text-[#111318] hover:bg-[#F4F6FB] dark:text-[#D4D4D8] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B] flex items-center gap-2 whitespace-nowrap"
            >
              <Link2 className="w-4 h-4 text-[#D94A56] shrink-0" />
              <span>Connected Accounts &amp; Context</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setDropdownOpen(false);
                setConfigModalOpen(true);
              }}
              className="w-full px-2.5 py-2 rounded-xl text-left text-xs font-medium text-[#3B4252] hover:text-[#111318] hover:bg-[#F4F6FB] dark:text-[#D4D4D8] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B] flex items-center gap-2 whitespace-nowrap"
            >
              <Key className="w-4 h-4 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
              <span>API &amp; OAuth Configuration</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                setDropdownOpen(false);
                await signOut();
              }}
              className="w-full px-2.5 py-2 rounded-xl text-left text-xs font-medium text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/30 flex items-center gap-2 whitespace-nowrap"
            >
              <LogOut className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0" />
              <span>Sign Out</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
