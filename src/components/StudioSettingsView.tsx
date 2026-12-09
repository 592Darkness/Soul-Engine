import React, { useState } from 'react';
import {
  AlertCircle,
  Bell,
  Check,
  Cloud,
  CloudOff,
  Command,
  Copy,
  Download,
  Globe,
  Key,
  Layout,
  Link2,
  LogIn,
  LogOut,
  Moon,
  Plus,
  RefreshCw,
  ShieldCheck,
  Smartphone,
  Sun,
  Trash2,
  User,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  ChatShortcut,
  DisplayPreset,
  GeminiModelId,
  Soul,
  ThinkingMode,
  UserPersona,
} from '../types/soul';
import { usePWAInstall } from '../hooks/usePWAInstall';
import { PWAInstallModal } from './PWAInstallModal';
import type { CloudSyncState } from '../hooks/useSoulEngineStore';
import {
  TEXT_GENERATION_MODELS,
  VOICE_NOTE_TTS_MODELS,
  REALTIME_LIVE_CALL_MODELS,
  MEMORY_EMBEDDING_MODELS,
} from '../constants/modelRegistry';
import {
  SUPABASE_INDEX_OPTIMIZATION_SQL,
  SUPABASE_SCHEMA_SQL,
} from '../services/supabaseStorageService';
import { useAuth } from '../context/AuthContext';
import {
  buildSoulNotificationPayload,
  dispatchSoulNotification,
  getNotificationPermissionState,
  registerPushSubscription,
  requestBrowserNotificationPermission,
  unregisterPushSubscription,
} from '../utils/notifications';
import { HelpTip } from './HelpTip';

interface StudioSettingsViewProps {
  personas: UserPersona[];
  activePersona: UserPersona;
  shortcuts: ChatShortcut[];
  settings: AppSettings;
  activeSoul?: Soul | null;
  cloudSync?: CloudSyncState;
  onRetryCloudSync?: () => void;
  onSelectPersona: (id: string) => void;
  onAddPersona: (p: Omit<UserPersona, 'id'>) => void;
  onUpdatePersona: (patch: Partial<UserPersona>, id?: string) => void;
  onDeletePersona: (id: string) => void;
  onAddShortcut: (s: Omit<ChatShortcut, 'id'>) => void;
  onDeleteShortcut: (id: string) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenSoulFromNotification?: (soulId: string) => void;
  onOpenConnectedAccounts?: () => void;
}

const DISPLAY_PRESETS: Array<{ id: DisplayPreset; label: string; desc: string }> = [
  { id: 'balanced', label: 'Balanced', desc: 'Clean WhatsApp thread with crisp avatars' },
  { id: 'focused', label: 'Focused', desc: 'Live animated companion sprite beside texts' },
  { id: 'immersive', label: 'Immersive', desc: 'Full 2.5D Living Portrait backdrop behind chat' },
];

export const StudioSettingsView: React.FC<StudioSettingsViewProps> = ({
  personas,
  activePersona,
  shortcuts,
  settings,
  activeSoul,
  cloudSync,
  onRetryCloudSync,
  onSelectPersona,
  onAddPersona,
  onUpdatePersona,
  onDeletePersona,
  onAddShortcut,
  onDeleteShortcut,
  onUpdateSettings,
  onOpenSoulFromNotification,
  onOpenConnectedAccounts,
}) => {
  const { user, profile, isConfigured, setAuthModalOpen, setConfigModalOpen, signOut } = useAuth();
  const { isInstallable, isInstalled, isAndroid, isIOS, isInAppBrowser, install } =
    usePWAInstall();
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [copiedSchema, setCopiedSchema] = useState(false);
  const [copiedIndexes, setCopiedIndexes] = useState(false);

  const [scLabel, setScLabel] = useState('');
  const [scCommand, setScCommand] = useState('');
  const [scPrompt, setScPrompt] = useState('');
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [notifStatusMsg, setNotifStatusMsg] = useState<string | null>(null);

  const handleCopySchemaSql = () => {
    void navigator.clipboard.writeText(SUPABASE_SCHEMA_SQL);
    setCopiedSchema(true);
    window.setTimeout(() => setCopiedSchema(false), 2000);
  };

  const handleCopyIndexSql = () => {
    void navigator.clipboard.writeText(SUPABASE_INDEX_OPTIMIZATION_SQL);
    setCopiedIndexes(true);
    window.setTimeout(() => setCopiedIndexes(false), 2000);
  };

  const handleAddShortcutSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!scLabel.trim() || !scPrompt.trim()) return;
    onAddShortcut({
      label: scLabel.trim(),
      command: scCommand.trim() || `/${scLabel.trim().toLowerCase().replace(/\s+/g, '')}`,
      prompt: scPrompt.trim(),
    });
    setScLabel('');
    setScCommand('');
    setScPrompt('');
  };

  const handleToggleNotifications = async (enable: boolean) => {
    setNotifStatusMsg(null);
    if (!enable) {
      onUpdateSettings({ notificationsEnabled: false });
      void unregisterPushSubscription();
      return;
    }
    const perm = await requestBrowserNotificationPermission();
    setNotifPerm(perm);
    if (perm === 'granted') {
      onUpdateSettings({ notificationsEnabled: true });
      const pushOk = await registerPushSubscription();
      setNotifStatusMsg(
        pushOk
          ? 'Text notifications & background Web Push enabled.'
          : 'Text notifications enabled.'
      );
    } else if (perm === 'unsupported') {
      setNotifStatusMsg('Notifications are not supported in this browser.');
    } else {
      onUpdateSettings({ notificationsEnabled: false });
      setNotifStatusMsg('Permission denied by browser settings.');
    }
  };

  const handleSendTestNotification = async () => {
    setNotifStatusMsg(null);
    let perm = getNotificationPermissionState();
    if (perm === 'default') {
      perm = await requestBrowserNotificationPermission();
    }
    setNotifPerm(perm);
    if (perm !== 'granted') {
      setNotifStatusMsg('Grant browser notification permission first.');
      return;
    }
    void registerPushSubscription();
    const payload = buildSoulNotificationPayload({
      soul: activeSoul || { id: '', name: 'Soul Engine', avatarUrl: '/pwa-192x192.png' },
      previewText: activeSoul
        ? `Hey! Just checking in—tap to jump straight into our text thread.`
        : 'Soul Engine notifications are active! Tap to return to the app.',
    });
    const dispatched = await dispatchSoulNotification(payload, onOpenSoulFromNotification);
    setNotifStatusMsg(
      dispatched
        ? 'Test notification dispatched!'
        : 'Could not dispatch notification in this preview frame.'
    );
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-6 py-5">
      <div className="max-w-2xl mx-auto space-y-6 pb-8">
        <div className="flex items-center justify-between gap-3">
          <div>
            <h2 className="font-display text-2xl font-semibold tracking-tight">
              Studio Settings
            </h2>
            <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
              User personas, PWA text alerts, display presets, and Gemini 3.5 Flash Lite tuning
            </p>
          </div>

          {!isInstalled && (
            <button
              type="button"
              onClick={async () => {
                if (isInstallable) {
                  const accepted = await install();
                  if (accepted) return;
                }
                setShowInstallGuide(true);
              }}
              className="min-h-[42px] px-4 rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap hover:bg-[#C33B47]"
            >
              <Download className="w-4 h-4" />
              {isInstallable ? 'Install Soul Engine' : 'Install on Device'}
            </button>
          )}
        </div>

        {/* User Account & Production Auth */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <ShieldCheck className="w-4 h-4 text-[#D94A56]" />
              User Authentication &amp; Production Identity
              <HelpTip
                title="Production Supabase & GIS"
                body="Every Soul, 6-layer Mind Map, and conversation is securely scoped to your authenticated account."
              />
            </div>
            {user ? (
              <div className="flex items-center gap-2.5 flex-wrap justify-end">
                {cloudSync && (
                  <span
                    className={`inline-flex items-center gap-1.5 text-[11px] font-medium ${
                      cloudSync.status === 'syncing'
                        ? 'text-amber-700 dark:text-amber-400'
                        : cloudSync.status === 'error'
                          ? 'text-rose-700 dark:text-rose-400'
                          : 'text-emerald-700 dark:text-emerald-400'
                    }`}
                  >
                    {cloudSync.status === 'syncing' ? (
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                    ) : cloudSync.status === 'error' ? (
                      <CloudOff className="w-3.5 h-3.5" />
                    ) : (
                      <Cloud className="w-3.5 h-3.5" />
                    )}
                    <span>
                      {cloudSync.status === 'syncing'
                        ? 'Syncing...'
                        : cloudSync.status === 'error'
                          ? 'Sync error'
                          : cloudSync.lastSyncedAt
                            ? `Synced · ${new Date(cloudSync.lastSyncedAt).toLocaleTimeString([], {
                                hour: '2-digit',
                                minute: '2-digit',
                              })}`
                            : 'Synced'}
                    </span>
                  </span>
                )}
                {onRetryCloudSync && (
                  <button
                    type="button"
                    onClick={onRetryCloudSync}
                    className="text-[11px] font-medium text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] flex items-center gap-1"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>Sync Now</span>
                  </button>
                )}
              </div>
            ) : (
              <span className="text-[11px] font-medium text-[#5F677A] dark:text-[#71717A]">
                {isConfigured ? 'Not Signed In' : 'Setup Required'}
              </span>
            )}
          </div>

          {user && cloudSync?.status === 'error' && cloudSync.error && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/20 p-3 text-xs dark:text-rose-300 space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2">
                  <AlertCircle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <span className="break-words">{cloudSync.error}</span>
                </div>
                <button
                  type="button"
                  onClick={handleCopySchemaSql}
                  className="px-2.5 py-1 rounded-lg border border-rose-200 bg-white text-[#111318] dark:border-rose-800/60 dark:bg-[#09090B] hover:border-[#D94A56] text-[11px] font-semibold dark:text-[#F2F2F5] flex items-center gap-1 whitespace-nowrap shrink-0"
                >
                  {copiedSchema ? <Check className="w-3 h-3 text-emerald-600 dark:text-emerald-400" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedSchema ? 'Copied SQL' : 'Copy RLS SQL'}</span>
                </button>
              </div>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217]">
            {user && profile ? (
              <div className="flex items-center gap-3 min-w-0">
                {profile.avatarUrl ? (
                  <img
                    src={profile.avatarUrl}
                    alt={profile.fullName}
                    referrerPolicy="no-referrer"
                    className="w-10 h-10 rounded-xl object-cover bg-slate-200 dark:bg-black/40 border border-[#E1E6F0] dark:border-[#272730] shrink-0"
                  />
                ) : (
                  <span className="w-10 h-10 rounded-xl bg-[#D94A56]/15 text-[#C33B47] dark:bg-[#D94A56]/20 dark:text-[#D94A56] border border-[#D94A56]/30 flex items-center justify-center text-sm font-semibold shrink-0">
                    {(profile.fullName || profile.email || 'S').charAt(0).toUpperCase()}
                  </span>
                )}
                <div className="min-w-0">
                  <div className="font-semibold text-xs truncate text-[#111318] dark:text-[#F2F2F5]">
                    {profile.fullName}
                  </div>
                  <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                    {profile.email}
                  </div>
                  <div className="text-[10px] font-mono-tabular text-[#5F677A] dark:text-[#71717A] truncate mt-0.5">
                    UID: {user.id}
                  </div>
                </div>
              </div>
            ) : (
              <div className="space-y-0.5">
                <div className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5]">
                  Not signed in
                </div>
                <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                  Sign in with Email or Google to sync Souls, threads, Mind Maps, and non-secret settings to Supabase Postgres.
                </p>
              </div>
            )}

            <div className="flex items-center gap-2 shrink-0">
              {user ? (
                <button
                  type="button"
                  onClick={() => void signOut()}
                  className="min-h-[36px] px-3.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/20 dark:hover:bg-rose-950/40 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <LogOut className="w-3.5 h-3.5" />
                  Sign Out
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setAuthModalOpen(true, 'sign_in')}
                  className="min-h-[36px] px-4 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  Sign In / Sign Up
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 pt-1">
            <button
              type="button"
              onClick={onOpenConnectedAccounts}
              className="p-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] hover:border-[#D94A56] text-left transition-all flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
                  <Link2 className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-xs truncate text-[#111318] dark:text-[#F2F2F5]">
                    Connected Accounts
                  </div>
                  <div className="text-[10px] truncate text-[#5F677A] dark:text-[#9898A6]">
                    Google &amp; External slots
                  </div>
                </div>
              </div>
              <Zap className="w-3.5 h-3.5 text-[#D94A56] shrink-0" />
            </button>

            <button
              type="button"
              onClick={() => setConfigModalOpen(true)}
              className="p-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] hover:border-[#D94A56] text-left transition-all flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-white dark:bg-[#18181B] border border-[#E1E6F0] dark:border-[#272730] text-[#5F677A] dark:text-[#9898A6] flex items-center justify-center shrink-0">
                  <Key className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-xs truncate text-[#111318] dark:text-[#F2F2F5]">
                    API &amp; OAuth Keys
                  </div>
                  <div className="text-[10px] truncate text-[#5F677A] dark:text-[#9898A6]">
                    {isConfigured ? 'Keys Configured' : 'Configure Credentials'}
                  </div>
                </div>
              </div>
              <Key className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
            </button>

            <button
              type="button"
              onClick={handleCopySchemaSql}
              className="p-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] hover:border-[#D94A56] text-left transition-all flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-white dark:bg-[#18181B] border border-[#E1E6F0] dark:border-[#272730] text-[#5F677A] dark:text-[#9898A6] flex items-center justify-center shrink-0">
                  {copiedSchema ? (
                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-xs truncate text-[#111318] dark:text-[#F2F2F5]">
                    {copiedSchema ? 'Schema SQL Copied' : 'Copy Schema SQL'}
                  </div>
                  <div className="text-[10px] truncate text-[#5F677A] dark:text-[#9898A6]">
                    Tables, Workspace OAuth &amp; RLS
                  </div>
                </div>
              </div>
              {copiedSchema ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
              )}
            </button>

            <button
              type="button"
              onClick={handleCopyIndexSql}
              className="p-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] hover:border-[#D94A56] text-left transition-all flex items-center justify-between gap-2"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="h-8 w-8 rounded-lg bg-white dark:bg-[#18181B] border border-[#E1E6F0] dark:border-[#272730] text-[#5F677A] dark:text-[#9898A6] flex items-center justify-center shrink-0">
                  {copiedIndexes ? (
                    <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                  ) : (
                    <Copy className="w-4 h-4" />
                  )}
                </div>
                <div className="min-w-0">
                  <div className="font-semibold text-xs truncate text-[#111318] dark:text-[#F2F2F5]">
                    {copiedIndexes ? 'Index SQL Copied' : 'Copy Index SQL'}
                  </div>
                  <div className="text-[10px] truncate text-[#5F677A] dark:text-[#9898A6]">
                    Fast Soul &amp; chat indexes
                  </div>
                </div>
              </div>
              {copiedIndexes ? (
                <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
              )}
            </button>
          </div>
        </section>

        {/* Android & Mobile App Install */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Smartphone className="w-4 h-4 text-[#D94A56]" />
              Android &amp; Mobile App Install (PWA)
            </div>
            <span
              className={`text-[11px] font-medium ${
                isInstalled
                  ? 'text-emerald-600 dark:text-emerald-400'
                  : isInAppBrowser
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-[#5F677A] dark:text-[#9898A6]'
              }`}
            >
              {isInstalled
                ? 'Installed'
                : isInstallable
                  ? 'Ready to Install'
                  : isInAppBrowser
                    ? 'In-App Browser'
                    : 'Manual Chrome Install'}
            </span>
          </div>

          <p className="text-xs text-[#5F677A] dark:text-[#9898A6] leading-relaxed">
            {isInstalled
              ? 'Soul Engine is running as an installed standalone app on this device.'
              : isInAppBrowser
                ? 'You opened this link inside an in-app browser. Open it in Google Chrome to install Soul Engine to your Android home screen.'
                : 'Install Soul Engine to your Android home screen and app drawer for a full-screen experience with zero Play Store download required.'}
          </p>

          {!isInstalled && (
            <div className="flex flex-wrap gap-2">
              {isInstallable && (
                <button
                  type="button"
                  onClick={() => void install()}
                  className="min-h-[40px] px-4 rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-2 hover:bg-[#C33B47]"
                >
                  <Download className="w-4 h-4" />
                  Install Now
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowInstallGuide(true)}
                className="min-h-[40px] px-4 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56]"
              >
                {isInstallable ? 'Install Steps' : 'How to Install on Android / iOS'}
              </button>
            </div>
          )}
        </section>

        {/* Installed-PWA Text-Message Notifications */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <Bell className="w-4 h-4 text-[#D94A56]" />
              PWA Text Notifications
              <HelpTip
                title="Autonomous Text Notifications"
                body="When Soul Engine is installed as an app or open in your browser, Souls with Autonomous Messaging enabled send real system notifications showing their name, portrait, and message preview."
              />
            </div>
            <span className="text-[11px] font-mono-tabular text-[#5F677A] dark:text-[#9898A6]">
              Permission: {notifPerm}
            </span>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <label className="flex items-center gap-2.5 text-xs font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={settings.notificationsEnabled && notifPerm === 'granted'}
                onChange={(e) => void handleToggleNotifications(e.target.checked)}
                className="accent-[#D94A56] h-4 w-4"
              />
              <span>Notify me when a Soul texts autonomously</span>
            </label>

            <button
              type="button"
              onClick={() => void handleSendTestNotification()}
              className="min-h-[38px] px-3.5 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56]"
            >
              Test Notification
            </button>
          </div>
          {notifStatusMsg && (
            <p className="text-[11px] text-[#D94A56]">{notifStatusMsg}</p>
          )}
        </section>

        {/* Multi-Persona User Profiles */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-sm font-semibold">
              <User className="w-4 h-4 text-[#D94A56]" />
              Multi-Persona Profiles
              <HelpTip
                title="User Personas"
                body="Switch who you are texting as across different Souls. Replaces {{user}} placeholders and injects your persona bio."
              />
            </div>
            <button
              type="button"
              onClick={() =>
                onAddPersona({
                  name: `Persona ${personas.length + 1}`,
                  pronouns: 'they/them',
                  bio: '',
                })
              }
              className="px-3 py-1.5 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] text-xs font-semibold flex items-center gap-1 hover:border-[#D94A56]"
            >
              <Plus className="w-3.5 h-3.5" />
              New Persona
            </button>
          </div>

          <div className="flex flex-wrap gap-1.5">
            {personas.map((p) => (
              <div
                key={p.id}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs ${
                  p.id === activePersona.id
                    ? 'border-[#D94A56] bg-[#D94A56]/10 text-[#D94A56] font-semibold'
                    : 'border-[#E1E6F0] dark:border-[#2C2C36]'
                }`}
              >
                <button type="button" onClick={() => onSelectPersona(p.id)}>
                  {p.name || 'Unnamed'}
                </button>
                {personas.length > 1 && (
                  <button
                    type="button"
                    onClick={() => onDeletePersona(p.id)}
                    aria-label={`Delete ${p.name}`}
                    className="opacity-60 hover:text-red-500"
                  >
                    ×
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="persona-name" className="block text-xs font-medium mb-1">
                Active Persona Name
              </label>
              <input
                id="persona-name"
                type="text"
                value={activePersona.name}
                onChange={(e) => onUpdatePersona({ name: e.target.value })}
                className="w-full min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-sm"
              />
            </div>
            <div>
              <label htmlFor="persona-pronouns" className="block text-xs font-medium mb-1">
                Pronouns
              </label>
              <input
                id="persona-pronouns"
                type="text"
                value={activePersona.pronouns}
                onChange={(e) => onUpdatePersona({ pronouns: e.target.value })}
                className="w-full min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-sm"
              />
            </div>
          </div>
          <div>
            <label htmlFor="persona-bio" className="block text-xs font-medium mb-1">
              Persona Bio & Context
            </label>
            <textarea
              id="persona-bio"
              rows={2}
              value={activePersona.bio}
              onChange={(e) => onUpdatePersona({ bio: e.target.value })}
              className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] p-3 text-sm"
            />
          </div>
        </section>

        {/* Background Display Presets */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Layout className="w-4 h-4 text-[#D94A56]" />
            Background Display Preset
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {DISPLAY_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                onClick={() => onUpdateSettings({ displayPreset: preset.id })}
                className={`p-3 rounded-xl border text-left transition-colors ${
                  settings.displayPreset === preset.id
                    ? 'border-[#D94A56] bg-[#D94A56]/10'
                    : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                }`}
              >
                <div className="text-xs font-semibold">{preset.label}</div>
                <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] mt-0.5">
                  {preset.desc}
                </div>
              </button>
            ))}
          </div>
        </section>

        {/* Custom Chat Shortcuts */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-3">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Command className="w-4 h-4 text-[#D94A56]" />
            Custom Chat Shortcuts
          </div>
          <div className="space-y-2">
            {shortcuts.map((sc) => (
              <div
                key={sc.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
              >
                <div className="min-w-0">
                  <span className="font-mono-tabular font-semibold text-[#D94A56] mr-2">
                    {sc.command}
                  </span>
                  <span className="font-medium mr-2">{sc.label}</span>
                  <span className="text-[#5F677A] dark:text-[#9898A6] truncate">
                    — {sc.prompt}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteShortcut(sc.id)}
                  aria-label={`Delete shortcut ${sc.label}`}
                  className="p-1.5 rounded-lg hover:bg-red-500/10 hover:text-red-500 shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
          <form onSubmit={handleAddShortcutSubmit} className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1">
            <input
              type="text"
              value={scLabel}
              onChange={(e) => setScLabel(e.target.value)}
              placeholder="Label (e.g. Goodnight)"
              className="rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
            />
            <input
              type="text"
              value={scCommand}
              onChange={(e) => setScCommand(e.target.value)}
              placeholder="/command (optional)"
              className="rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs font-mono-tabular"
            />
            <div className="flex gap-1.5">
              <input
                type="text"
                value={scPrompt}
                onChange={(e) => setScPrompt(e.target.value)}
                placeholder="Text sent..."
                className="flex-1 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={!scLabel.trim() || !scPrompt.trim()}
                className="px-3 rounded-xl bg-[#D94A56] text-white text-xs font-semibold disabled:opacity-40"
              >
                Add
              </button>
            </div>
          </form>
        </section>

        {/* Per-Category Model Pickers & Quotas */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-6">
          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold mb-1">
              <span>1. Text Generation (Chat, Soul Forge &amp; Autonomy)</span>
              <HelpTip
                title="Text Generation Model"
                body="Controls model used for 1-on-1 chat, group orchestration, daily diaries, and Mind Map updates."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 mt-3">
              {TEXT_GENERATION_MODELS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateSettings({ model: m.id })}
                  className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between ${
                    settings.model === m.id
                      ? 'border-[#D94A56] bg-[#D94A56]/10'
                      : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">{m.description}</div>
                  </div>
                  <div className="mt-2 text-[10px] font-mono-tabular px-2 py-0.5 rounded bg-[#D94A56]/10 dark:bg-black/20 text-[#C33B47] dark:text-[#D94A56] self-start">
                    {m.quota}
                  </div>
                </button>
              ))}
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-2.5">
              <input
                type="text"
                placeholder="Custom model ID override (e.g. custom-text-model)"
                defaultValue={settings.model}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  if (val) onUpdateSettings({ model: val });
                }}
                className="w-full sm:max-w-md min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
              />
              <div className="flex items-center gap-2">
                <label htmlFor="vision-model-select" className="text-[11px] font-medium text-[#5F677A] dark:text-[#9898A6] whitespace-nowrap">
                  Vision / Screenshot Model:
                </label>
                <select
                  id="vision-model-select"
                  value={settings.visionModel || ''}
                  onChange={(e) =>
                    onUpdateSettings({ visionModel: e.target.value ? e.target.value : undefined })
                  }
                  className="min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2.5 text-xs"
                >
                  <option value="">Same as active text model</option>
                  {TEXT_GENERATION_MODELS.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          </div>

          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold mb-1">
              <span>2. Voice Notes TTS (Audio Synthesis &amp; 4-Model Fallback)</span>
              <HelpTip
                title="Voice Notes TTS"
                body="Synthesizes voice notes with automatic 429 / 503 rotation across all 4 candidate models keeping locked voice."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
              {VOICE_NOTE_TTS_MODELS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateSettings({ ttsModel: m.id })}
                  className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between ${
                    (settings.ttsModel || 'gemini-3.8-flash-lite-tts') === m.id
                      ? 'border-[#D94A56] bg-[#D94A56]/10'
                      : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">{m.description}</div>
                  </div>
                  <div className="mt-2 text-[10px] font-mono-tabular px-2 py-0.5 rounded bg-[#D94A56]/10 dark:bg-black/20 text-[#C33B47] dark:text-[#D94A56] self-start">
                    {m.quota}
                  </div>
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2">
              <input
                type="text"
                placeholder="Custom TTS model ID override"
                defaultValue={settings.ttsModel || ''}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  onUpdateSettings({ ttsModel: val || undefined });
                }}
                className="w-full sm:max-w-md min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold mb-1">
              <span>3. Real-Time Voice Calls (Live API)</span>
              <HelpTip
                title="Real-Time Voice Calls"
                body="Controls bidirectional real-time audio dialogue streaming model for Voice Calls."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
              {REALTIME_LIVE_CALL_MODELS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateSettings({ liveCallModel: m.id })}
                  className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between ${
                    (settings.liveCallModel || 'gemini-4-live') === m.id
                      ? 'border-[#D94A56] bg-[#D94A56]/10'
                      : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">{m.description}</div>
                  </div>
                  <div className="mt-2 text-[10px] font-mono-tabular px-2 py-0.5 rounded bg-[#D94A56]/10 dark:bg-black/20 text-[#C33B47] dark:text-[#D94A56] self-start">
                    {m.quota}
                  </div>
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2">
              <input
                type="text"
                placeholder="Custom live model ID override"
                defaultValue={settings.liveCallModel || ''}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  onUpdateSettings({ liveCallModel: val || undefined });
                }}
                className="w-full sm:max-w-md min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
              />
            </div>
          </div>

          <div>
            <div className="flex items-center gap-1.5 text-sm font-semibold mb-1">
              <span>4. Memory Embeddings</span>
              <HelpTip
                title="Memory Embeddings"
                body="High-dimensional vector embedding model for long-term semantic memory retrieval."
              />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
              {MEMORY_EMBEDDING_MODELS.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => onUpdateSettings({ embeddingModel: m.id })}
                  className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between ${
                    (settings.embeddingModel || 'gemini-embedding-2') === m.id
                      ? 'border-[#D94A56] bg-[#D94A56]/10'
                      : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                  }`}
                >
                  <div className="space-y-0.5">
                    <div className="text-xs font-semibold">{m.label}</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">{m.description}</div>
                  </div>
                  <div className="mt-2 text-[10px] font-mono-tabular px-2 py-0.5 rounded bg-[#D94A56]/10 dark:bg-black/20 text-[#C33B47] dark:text-[#D94A56] self-start">
                    {m.quota}
                  </div>
                </button>
              ))}
            </div>
            <div className="mt-3 flex items-center gap-2">
              <input
                type="text"
                placeholder="Custom embedding model ID override"
                defaultValue={settings.embeddingModel || ''}
                onBlur={(e) => {
                  const val = e.target.value.trim();
                  onUpdateSettings({ embeddingModel: val || undefined });
                }}
                className="w-full sm:max-w-md min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
              />
            </div>
          </div>
        </section>

        {/* General Engine Preferences */}
        <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-4">
          <div className="flex items-center gap-2 text-sm font-semibold">
            <Zap className="w-4 h-4 text-[#D94A56]" />
            Reasoning Depth &amp; Context Window
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="thinking-mode" className="block text-xs font-medium mb-1">
                Reasoning Depth
              </label>
              <select
                id="thinking-mode"
                value={settings.thinkingMode}
                onChange={(e) =>
                  onUpdateSettings({ thinkingMode: e.target.value as ThinkingMode })
                }
                className="w-full min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-sm"
              >
                <option value="LOW">Fast (Low Thinking)</option>
                <option value="MEDIUM">Balanced (Medium)</option>
                <option value="HIGH">Deep Nuance (High)</option>
              </select>
            </div>

            <div>
              <label htmlFor="auto-consolidate" className="block text-xs font-medium mb-1">
                Auto-Consolidate Memory &amp; Mind Map
              </label>
              <select
                id="auto-consolidate"
                value={settings.autoConsolidateEvery}
                onChange={(e) =>
                  onUpdateSettings({ autoConsolidateEvery: Number(e.target.value) })
                }
                className="w-full min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-sm"
              >
                <option value={4}>Every 4 turns (Recommended)</option>
                <option value={6}>Every 6 turns</option>
                <option value={10}>Every 10 turns</option>
                <option value={0}>Manual only</option>
              </select>
            </div>
          </div>

          <div>
            <label htmlFor="ctx-window" className="flex justify-between text-xs font-medium mb-1">
              <span>Short-Term Context Window</span>
              <span className="font-mono-tabular">{settings.contextWindowMessages} messages</span>
            </label>
            <input
              id="ctx-window"
              type="range"
              min={8}
              max={40}
              step={2}
              value={settings.contextWindowMessages}
              onChange={(e) =>
                onUpdateSettings({ contextWindowMessages: Number(e.target.value) })
              }
              className="w-full accent-[#D94A56]"
            />
          </div>

          <div className="space-y-3 pt-2 border-t border-[#E1E6F0] dark:border-[#272730]">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <label className="flex items-center gap-2 text-xs font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={settings.webSearchEnabled}
                  onChange={(e) => onUpdateSettings({ webSearchEnabled: e.target.checked })}
                  className="accent-[#D94A56] h-4 w-4"
                />
                <Globe className="w-3.5 h-3.5 text-[#D94A56]" />
                Live Google Search &amp; URL Reading
              </label>

              <button
                type="button"
                onClick={() =>
                  onUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })
                }
                className="min-h-[40px] px-3.5 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] text-xs font-semibold flex items-center gap-2 hover:border-[#D94A56]"
              >
                {settings.theme === 'dark' ? (
                  <>
                    <Sun className="w-4 h-4" />
                    Switch to Light
                  </>
                ) : (
                  <>
                    <Moon className="w-4 h-4" />
                    Switch to Dark
                  </>
                )}
              </button>
            </div>
          </div>
        </section>
      </div>

      <PWAInstallModal
        open={showInstallGuide}
        isInstallable={isInstallable}
        isAndroid={isAndroid}
        isIOS={isIOS}
        isInAppBrowser={isInAppBrowser}
        onInstallNative={install}
        onClose={() => setShowInstallGuide(false)}
      />
    </div>
  );
};
