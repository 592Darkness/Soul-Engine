import React, { useEffect, useState } from 'react';
import {
  Bell,
  Check,
  Cloud,
  CloudOff,
  Copy,
  Cpu,
  Download,
  Key,
  Layout,
  Link2,
  LogIn,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Smartphone,
  Upload,
  User,
  Zap,
} from 'lucide-react';
import type {
  AppSettings,
  DisplayPreset,
  Soul,
  SoulEngineState,
  UserPersona,
} from '../types/soul';
import type { CloudSyncState } from '../hooks/useSoulEngineStore';
import {
  DEFAULT_TEXT_MODEL,
  TEXT_GENERATION_MODELS,
  VOICE_NOTE_TTS_MODELS,
  isExcludedLegacyModel,
  normalizeTextModel,
  normalizeTtsModel,
} from '../constants/modelRegistry';
import {
  SUPABASE_INDEX_OPTIMIZATION_SQL,
  SUPABASE_SCHEMA_SQL,
} from '../services/supabaseStorageService';
import { getSupabaseClient } from '../services/supabaseClient';
import {
  buildFullVaultExportSnapshot,
  buildVaultBackupFilename,
  fetchFullVaultSnapshotFromCloud,
} from '../utils/vaultExport';
import { useAuth } from '../context/AuthContext';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  buildSoulNotificationPayload,
  dispatchSoulNotification,
  getNotificationPermissionState,
  requestBrowserNotificationPermission,
  registerPushSubscription,
  unregisterPushSubscription,
} from '../utils/notifications';
import { HelpTip } from './HelpTip';
import { PWAInstallModal } from './PWAInstallModal';

export type EngineSettingsTab =
  | 'general'
  | 'connected_accounts'
  | 'personas'
  | 'install';

export interface EngineSettingsViewProps {
  personas: UserPersona[];
  activePersona: UserPersona;
  settings: AppSettings;
  activeSoul?: Soul | null;
  cloudSync?: CloudSyncState;
  state?: SoulEngineState;
  initialTab?: EngineSettingsTab;
  onRetryCloudSync?: () => void;
  onSelectPersona: (id: string) => void;
  onAddPersona: (p: Omit<UserPersona, 'id'>) => void;
  onUpdatePersona: (patch: Partial<UserPersona>, id?: string) => void;
  onDeletePersona: (id: string) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenSoulFromNotification?: (soulId: string) => void;
  onOpenConnectedAccounts?: () => void;
  onRestoreBackup?: (backupState: SoulEngineState) => void;
  onSwitchToChat?: () => void;
}

const DISPLAY_PRESETS: Array<{ id: DisplayPreset; label: string; desc: string }> = [
  { id: 'balanced', label: 'Balanced', desc: 'Clean WhatsApp thread with crisp avatars' },
  { id: 'focused', label: 'Focused', desc: 'Live animated companion portrait beside texts' },
  { id: 'immersive', label: 'Immersive', desc: 'Full Living Portrait backdrop behind chat' },
];

export const EngineSettingsView: React.FC<EngineSettingsViewProps> = ({
  personas,
  activePersona,
  settings,
  activeSoul,
  cloudSync,
  state,
  initialTab = 'general',
  onRetryCloudSync,
  onSelectPersona,
  onAddPersona,
  onUpdatePersona,
  onDeletePersona,
  onUpdateSettings,
  onOpenSoulFromNotification,
  onOpenConnectedAccounts,
  onRestoreBackup,
  onSwitchToChat,
}) => {
  const [activeTab, setActiveTab] = useState<EngineSettingsTab>(initialTab);
  const { user, profile, isConfigured, setAuthModalOpen, setConfigModalOpen, signOut } = useAuth();
  const { isInstallable, isInstalled, isAndroid, isIOS, isInAppBrowser, install } = usePWAInstall();
  const [showInstallGuide, setShowInstallGuide] = useState(false);
  const [copiedSchema, setCopiedSchema] = useState(false);
  const [copiedIndexes, setCopiedIndexes] = useState(false);
  const [isExportingVault, setIsExportingVault] = useState(false);
  const [vaultStatusMsg, setVaultStatusMsg] = useState<string | null>(null);

  // Notifications
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() =>
    getNotificationPermissionState()
  );
  const [notifStatusMsg, setNotifStatusMsg] = useState<string | null>(null);

  const normalizedModel = normalizeTextModel(settings.model);
  const [customModelInput, setCustomModelInput] = useState(normalizedModel);
  const [customModelError, setCustomModelError] = useState<string | null>(null);

  useEffect(() => {
    setCustomModelInput(normalizeTextModel(settings.model));
  }, [settings.model]);

  const commitCustomModelInput = () => {
    const val = customModelInput.trim();
    if (!val) {
      setCustomModelError(null);
      setCustomModelInput(normalizedModel);
      return;
    }
    if (isExcludedLegacyModel(val)) {
      setCustomModelError(
        `Model "${val}" is deprecated or excluded on the active 3.1+ free tier. Reverted to ${DEFAULT_TEXT_MODEL}.`
      );
      onUpdateSettings({ model: DEFAULT_TEXT_MODEL });
      setCustomModelInput(DEFAULT_TEXT_MODEL);
      return;
    }
    const nextModel = normalizeTextModel(val);
    setCustomModelError(null);
    setCustomModelInput(nextModel);
    if (nextModel !== settings.model) {
      onUpdateSettings({ model: nextModel });
    }
  };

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

  const handleExportFullVault = async () => {
    if (!state || isExportingVault) return;
    setIsExportingVault(true);
    setVaultStatusMsg(null);
    try {
      const client = getSupabaseClient();
      let snapshot;
      if (user && client) {
        try {
          snapshot = await fetchFullVaultSnapshotFromCloud(client, user.id, state);
        } catch {
          snapshot = buildFullVaultExportSnapshot(state);
        }
      } else {
        snapshot = buildFullVaultExportSnapshot(state);
      }
      const blob = new Blob([JSON.stringify(snapshot, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = buildVaultBackupFilename();
      a.click();
      URL.revokeObjectURL(url);
      setVaultStatusMsg(
        `Exported ${snapshot.souls.length} Soul(s), ${snapshot.messages.length} message(s), and ${snapshot.memories.length} memories.`
      );
    } finally {
      setIsExportingVault(false);
    }
  };

  const handleExportBackup = () => {
    if (!state) return;
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `soul-engine-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportBackup = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !onRestoreBackup) return;
    e.target.value = '';
    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(String(event.target?.result || '{}'));
        if (parsed && typeof parsed === 'object') {
          onRestoreBackup(parsed as SoulEngineState);
        }
      } catch {
        alert('Invalid backup JSON file.');
      }
    };
    reader.readAsText(file);
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-[#F7F9FC] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5]">
      {/* Settings Header & Section Navigation Bar */}
      <div className="shrink-0 border-b border-[#E1E6F0] dark:border-[#272730] bg-white/90 dark:bg-[#16161B]/95 backdrop-blur px-3 sm:px-6 py-2.5 sm:py-3.5 space-y-2.5 sm:space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl sm:rounded-2xl bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
              <Settings className="w-4 h-4 sm:w-5 sm:h-5" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-base sm:text-lg font-bold tracking-tight text-[#111318] dark:text-[#F2F2F5] truncate">
                Engine Settings
              </h1>
              <p className="hidden sm:block text-xs text-[#5F677A] dark:text-[#9898A6]">
                General &amp; Models, Connected Accounts, Personas, and App Install
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onSwitchToChat && (
              <button
                type="button"
                onClick={onSwitchToChat}
                className="min-h-[34px] sm:min-h-[36px] px-3 sm:px-3.5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap"
              >
                <span>Back to Chat</span>
              </button>
            )}
          </div>
        </div>

        {/* Mobile Category Selector Dropdown */}
        <div className="sm:hidden">
          <label htmlFor="engine-settings-mobile-tab" className="sr-only">
            Settings Category
          </label>
          <select
            id="engine-settings-mobile-tab"
            value={activeTab}
            onChange={(e) => setActiveTab(e.target.value as EngineSettingsTab)}
            className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs font-semibold"
          >
            <option value="general">General &amp; Models</option>
            <option value="connected_accounts">Connected Accounts</option>
            <option value="personas">User Personas</option>
            <option value="install">Install App / PWA</option>
          </select>
        </div>

        {/* Desktop Focused Sections */}
        <div className="hidden sm:flex items-center gap-1.5 overflow-x-auto pb-0.5 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setActiveTab('general')}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all whitespace-nowrap ${
              activeTab === 'general'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <Cpu className="w-4 h-4 shrink-0" />
            <span>General &amp; Models</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('connected_accounts')}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all whitespace-nowrap ${
              activeTab === 'connected_accounts'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <Link2 className="w-4 h-4 shrink-0" />
            <span>Connected Accounts</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('personas')}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all whitespace-nowrap ${
              activeTab === 'personas'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <User className="w-4 h-4 shrink-0" />
            <span>User Personas</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('install')}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all whitespace-nowrap ${
              activeTab === 'install'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <Smartphone className="w-4 h-4 shrink-0" />
            <span>Install App / PWA</span>
          </button>
        </div>
      </div>

      {/* Main Settings Content Area */}
      <div className="flex-1 min-h-0 overflow-y-auto px-3 sm:px-6 py-3.5 sm:py-5">
        <div className="max-w-3xl mx-auto space-y-4 sm:space-y-6 pb-10 sm:pb-12">
          {/* TAB 1: GENERAL & MODELS */}
          {activeTab === 'general' && (
            <div className="space-y-4 sm:space-y-6">
              {/* Text Generation Models */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold">
                  <Cpu className="w-4 h-4 text-[#D94A56]" />
                  <span>1. Text Generation Models</span>
                  <HelpTip
                    title="Primary Chat Model"
                    body="Gemini 3.8 Flash is the default model for balanced frontier speed, nuance, and texting prose alongside Gemini 4 Hydrogen, Gemini 3.6 Flash, Flash-Lite, and Gemma 4."
                  />
                </div>

                {/* Compact Mobile Model Select */}
                <div className="sm:hidden">
                  <label htmlFor="mobile-text-model-select" className="block text-[11px] font-medium text-[#5F677A] dark:text-[#9898A6] mb-1">
                    Primary Text Model
                  </label>
                  <select
                    id="mobile-text-model-select"
                    value={normalizedModel}
                    onChange={(e) => {
                      setCustomModelError(null);
                      onUpdateSettings({ model: normalizeTextModel(e.target.value) });
                    }}
                    className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs font-medium"
                  >
                    {TEXT_GENERATION_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} · {m.quota}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="hidden sm:grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {TEXT_GENERATION_MODELS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setCustomModelError(null);
                        onUpdateSettings({ model: m.id });
                      }}
                      className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between ${
                        normalizedModel === m.id
                          ? 'border-[#D94A56] bg-[#D94A56]/10'
                          : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                      }`}
                    >
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold">{m.label}</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                          {m.description}
                        </div>
                      </div>
                      <div className="mt-2 text-[10px] font-mono-tabular px-2 py-0.5 rounded bg-[#D94A56]/10 dark:bg-black/20 text-[#C33B47] dark:text-[#D94A56] self-start">
                        {m.quota}
                      </div>
                    </button>
                  ))}
                </div>

                <div className="mt-2 sm:mt-3 space-y-1.5">
                  <div className="flex flex-wrap items-center gap-2.5">
                    <input
                      type="text"
                      aria-label="Custom model ID override"
                      placeholder="Custom model ID override (e.g. gemini-3.8-flash)"
                      value={customModelInput}
                      onChange={(e) => {
                        setCustomModelInput(e.target.value);
                        if (customModelError) setCustomModelError(null);
                      }}
                      onBlur={commitCustomModelInput}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          commitCustomModelInput();
                        }
                      }}
                      className="w-full sm:max-w-md min-h-[36px] sm:min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
                    />
                    <div className="flex items-center gap-2 w-full sm:w-auto">
                      <label
                        htmlFor="vision-model-select"
                        className="text-[11px] font-medium text-[#5F677A] dark:text-[#9898A6] whitespace-nowrap"
                      >
                        Vision Model:
                      </label>
                      <select
                        id="vision-model-select"
                        value={settings.visionModel ? normalizeTextModel(settings.visionModel) : ''}
                        onChange={(e) =>
                          onUpdateSettings({
                            visionModel: e.target.value ? normalizeTextModel(e.target.value) : undefined,
                          })
                        }
                        className="flex-1 sm:flex-initial min-h-[36px] sm:min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2.5 text-xs"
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
                  {customModelError && (
                    <p role="alert" className="text-[11px] text-rose-600 dark:text-rose-400">
                      {customModelError}
                    </p>
                  )}
                </div>
              </section>

              {/* Voice Notes TTS Models */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold">
                  <span>2. Voice Notes TTS &amp; Audio Synthesis</span>
                  <HelpTip
                    title="Audio Fallback Rotation"
                    body="Synthesizes voice notes with automatic 404/429 fallback across Gemini 3.8 Flash-Lite TTS and Gemini 3.8 Flash TTS while keeping the chosen voice print."
                  />
                </div>

                {/* Compact Mobile TTS Model Select */}
                <div className="sm:hidden">
                  <label htmlFor="mobile-tts-model-select" className="sr-only">
                    TTS Model
                  </label>
                  <select
                    id="mobile-tts-model-select"
                    value={normalizeTtsModel(settings.ttsModel)}
                    onChange={(e) => onUpdateSettings({ ttsModel: e.target.value })}
                    className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs font-medium"
                  >
                    {VOICE_NOTE_TTS_MODELS.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.label} · {m.quota}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="hidden sm:grid sm:grid-cols-2 gap-2.5">
                  {VOICE_NOTE_TTS_MODELS.map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => onUpdateSettings({ ttsModel: m.id })}
                      className={`p-3 rounded-xl border text-left transition-colors flex flex-col justify-between ${
                        normalizeTtsModel(settings.ttsModel) === m.id
                          ? 'border-[#D94A56] bg-[#D94A56]/10'
                          : 'border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                      }`}
                    >
                      <div className="space-y-0.5">
                        <div className="text-xs font-semibold">{m.label}</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                          {m.description}
                        </div>
                      </div>
                      <div className="mt-2 text-[10px] font-mono-tabular px-2 py-0.5 rounded bg-[#D94A56]/10 dark:bg-black/20 text-[#C33B47] dark:text-[#D94A56] self-start">
                        {m.quota}
                      </div>
                    </button>
                  ))}
                </div>
              </section>

              {/* Background Display Presets */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3.5 sm:p-5 space-y-2.5 sm:space-y-3">
                <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold">
                  <Layout className="w-4 h-4 text-[#D94A56]" />
                  <span>3. Background Display Preset</span>
                </div>

                {/* Compact Mobile Display Preset Select */}
                <div className="sm:hidden">
                  <label htmlFor="mobile-display-preset-select" className="sr-only">
                    Display Preset
                  </label>
                  <select
                    id="mobile-display-preset-select"
                    value={settings.displayPreset}
                    onChange={(e) => onUpdateSettings({ displayPreset: e.target.value as DisplayPreset })}
                    className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs font-medium"
                  >
                    {DISPLAY_PRESETS.map((preset) => (
                      <option key={preset.id} value={preset.id}>
                        {preset.label} — {preset.desc}
                      </option>
                    ))}
                  </select>
                </div>

                <div className="hidden sm:grid sm:grid-cols-3 gap-2">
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

              {/* PWA Text Notifications */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3.5 sm:p-5 space-y-2.5 sm:space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Bell className="w-4 h-4 text-[#D94A56]" />
                    <span>4. PWA Text Notifications</span>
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

              {/* Database Backup & Restore */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Download className="w-4 h-4 text-[#D94A56]" />
                    <span>5. Database Backup &amp; Supabase SQL</span>
                  </div>
                </div>

                <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                  Download a full offline JSON snapshot of all Souls, conversation threads, 6-layer Mind Maps, and Lorebooks.
                </p>

                <div className="flex flex-wrap gap-2 pt-1">
                  {state && (
                    <>
                      <button
                        type="button"
                        disabled={isExportingVault}
                        onClick={() => void handleExportFullVault()}
                        className="px-3.5 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] disabled:opacity-60 text-white text-xs font-semibold flex items-center gap-2"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>{isExportingVault ? 'Exporting Vault…' : 'Export Full Vault (.json)'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleExportBackup}
                        className="px-3.5 py-2 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56] flex items-center gap-2"
                      >
                        <Download className="w-3.5 h-3.5" />
                        <span>Export App State Backup</span>
                      </button>
                    </>
                  )}

                  <label className="px-3.5 py-2 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56] flex items-center gap-2 cursor-pointer">
                    <Upload className="w-3.5 h-3.5" />
                    <span>Restore Backup JSON</span>
                    <input
                      type="file"
                      accept=".json"
                      onChange={handleImportBackup}
                      className="hidden"
                    />
                  </label>

                  <button
                    type="button"
                    onClick={handleCopySchemaSql}
                    className="px-3.5 py-2 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56] flex items-center gap-2"
                  >
                    {copiedSchema ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedSchema ? 'Copied Schema SQL' : 'Copy Schema SQL'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleCopyIndexSql}
                    className="px-3.5 py-2 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56] flex items-center gap-2"
                  >
                    {copiedIndexes ? <Check className="w-3.5 h-3.5 text-emerald-500" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>{copiedIndexes ? 'Copied Index SQL' : 'Copy Index SQL'}</span>
                  </button>
                </div>
                {vaultStatusMsg && (
                  <p className="text-[11px] text-[#D94A56]">{vaultStatusMsg}</p>
                )}
              </section>
            </div>
          )}

          {/* TAB 2: CONNECTED ACCOUNTS */}
          {activeTab === 'connected_accounts' && (
            <div className="space-y-6">
              {/* User Identity & Auth Status */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <ShieldCheck className="w-4 h-4 text-[#D94A56]" />
                    <span>User Authentication &amp; Production Identity</span>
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
                      </div>
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      <div className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5]">
                        Not signed in
                      </div>
                      <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                        Sign in with Google or Email to sync your Souls and settings across devices.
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
              </section>

              {/* Google Workspace & Connected Integrations */}
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-5 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Link2 className="w-4 h-4 text-[#D94A56]" />
                    <span>Google Workspace &amp; External Integrations</span>
                  </div>
                </div>

                <p className="text-xs text-[#5F677A] dark:text-[#9898A6] leading-relaxed">
                  Connect your Google account via client-side GIS OAuth to safely inject Google Calendar events, unread Gmail threads, Google Tasks, and Drive docs into your Souls&apos; temporal awareness.
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <button
                    type="button"
                    onClick={onOpenConnectedAccounts}
                    className="p-4 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] hover:border-[#D94A56] text-left transition-all flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <div className="h-9 w-9 rounded-xl bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
                        <Link2 className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-semibold text-xs">Manage Google Workspace</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                          Calendar, Gmail, Tasks &amp; Drive
                        </div>
                      </div>
                    </div>
                    <Zap className="w-4 h-4 text-[#D94A56] shrink-0" />
                  </button>

                  <button
                    type="button"
                    onClick={() => setConfigModalOpen(true)}
                    className="p-4 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] hover:border-[#D94A56] text-left transition-all flex items-center justify-between gap-3"
                  >
                    <div className="flex items-center gap-3">
                      <div className="h-9 w-9 rounded-xl bg-white dark:bg-[#18181B] border border-[#E1E6F0] dark:border-[#272730] text-[#5F677A] dark:text-[#9898A6] flex items-center justify-center shrink-0">
                        <Key className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="font-semibold text-xs">API Credentials</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                          {isConfigured ? 'Keys Configured' : 'Setup Credentials'}
                        </div>
                      </div>
                    </div>
                    <Key className="w-4 h-4 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
                  </button>
                </div>
              </section>
            </div>
          )}

          {/* TAB 3: USER PERSONAS */}
          {activeTab === 'personas' && (
            <div className="space-y-4 sm:space-y-6">
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs sm:text-sm font-semibold">
                    <User className="w-4 h-4 text-[#D94A56]" />
                    <span>Multi-Persona Profiles</span>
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

                {/* Compact Mobile Persona Selector */}
                <div className="sm:hidden flex items-center gap-2">
                  <label htmlFor="mobile-settings-persona-select" className="sr-only">
                    Select Active Persona
                  </label>
                  <select
                    id="mobile-settings-persona-select"
                    value={activePersona.id}
                    onChange={(e) => onSelectPersona(e.target.value)}
                    className="flex-1 min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs font-semibold"
                  >
                    {personas.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name || 'Unnamed'} ({p.pronouns})
                      </option>
                    ))}
                  </select>
                  {personas.length > 1 && (
                    <button
                      type="button"
                      onClick={() => onDeletePersona(activePersona.id)}
                      aria-label={`Delete ${activePersona.name}`}
                      className="min-h-[38px] px-3 rounded-xl border border-red-200 dark:border-red-500/30 text-xs font-semibold text-red-600 dark:text-red-400"
                    >
                      Delete
                    </button>
                  )}
                </div>

                <div className="hidden sm:flex flex-wrap gap-1.5">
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
                    <label htmlFor="active-persona-name" className="block text-xs font-medium mb-1">
                      Active Persona Name
                    </label>
                    <input
                      id="active-persona-name"
                      type="text"
                      value={activePersona.name}
                      onChange={(e) => onUpdatePersona({ name: e.target.value })}
                      className="w-full min-h-[38px] sm:min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs sm:text-sm"
                    />
                  </div>
                  <div>
                    <label htmlFor="active-persona-pronouns" className="block text-xs font-medium mb-1">
                      Pronouns
                    </label>
                    <input
                      id="active-persona-pronouns"
                      type="text"
                      value={activePersona.pronouns}
                      onChange={(e) => onUpdatePersona({ pronouns: e.target.value })}
                      className="w-full min-h-[38px] sm:min-h-[42px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs sm:text-sm"
                    />
                  </div>
                </div>

                <div>
                  <label htmlFor="active-persona-bio" className="block text-xs font-medium mb-1">
                    Persona Bio &amp; Context
                  </label>
                  <textarea
                    id="active-persona-bio"
                    rows={3}
                    value={activePersona.bio}
                    onChange={(e) => onUpdatePersona({ bio: e.target.value })}
                    placeholder="Tell your Souls who you are, your background, daily routines..."
                    className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2.5 sm:p-3 text-xs sm:text-sm"
                  />
                </div>
              </section>
            </div>
          )}

          {/* TAB 4: INSTALL APP / PWA */}
          {activeTab === 'install' && (
            <div className="space-y-4 sm:space-y-6">
              <section className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3.5 sm:p-5 space-y-3 sm:space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold">
                    <Smartphone className="w-4 h-4 text-[#D94A56]" />
                    <span>Android &amp; Mobile App Install (PWA)</span>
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
                    ? 'Soul Engine is running as an installed standalone app on this device with full screen and offline cache.'
                    : isInAppBrowser
                      ? 'You opened this link inside an in-app browser. Open it in Google Chrome to install Soul Engine to your Android home screen.'
                      : 'Install Soul Engine to your Android home screen and app drawer for a full-screen, native-feeling experience with zero app store download required.'}
                </p>

                <div className="flex flex-wrap gap-2 pt-1">
                  {!isInstalled && isInstallable && (
                    <button
                      type="button"
                      onClick={() => void install()}
                      className="min-h-[40px] px-4 rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-2 hover:bg-[#C33B47]"
                    >
                      <Download className="w-4 h-4" />
                      Install Soul Engine
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setShowInstallGuide(true)}
                    className="min-h-[40px] px-4 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-[#F4F6FB] dark:bg-[#0E0E11] text-xs font-semibold hover:border-[#D94A56]"
                  >
                    View Installation Guide (Android / iOS)
                  </button>
                </div>
              </section>
            </div>
          )}
        </div>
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

export default EngineSettingsView;
