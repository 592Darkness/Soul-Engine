import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  FileText,
  FolderGit2,
  Globe,
  Key,
  Link2,
  Mail,
  RefreshCw,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Terminal,
  Trash2,
  Unlink,
  Upload,
  Users,
  Webhook,
  X,
  Zap,
} from 'lucide-react';
import {
  GOOGLE_WORKSPACE_SERVICES,
  authorizeAllGoogleWorkspace,
  authorizeGoogleService,
  clearDiagnosticLogs,
  getDiagnosticLogs,
  getGoogleOAuthState,
  getServiceConnectionStatus,
  revokeGoogleAccessToken,
  subscribeOAuthLogs,
  subscribeOAuthState,
  type GoogleOAuthState,
  type GoogleWorkspaceServiceId,
  type OAuthDiagnosticEntry,
} from '../utils/googleOAuthManager';
import {
  exportGoogleDriveFileText,
  fetchGmailInbox,
  fetchGoogleCalendarEvents,
  fetchGoogleContacts,
  fetchGoogleDriveFiles,
  fetchGoogleTasks,
  getWorkspaceSnapshot,
  subscribeWorkspaceSnapshot,
  syncAllWorkspaceContext,
  toggleSelectedDriveFileId,
  type WorkspaceContextSnapshot,
} from '../services/workspaceContextService';
import {
  fetchCustomWebhook,
  fetchGitHubActivity,
  fetchIcsCalendar,
  readLocalNoteFile,
} from '../services/personalContextService';
import type {
  CustomWebhookConfig,
  GitHubConnectorConfig,
  IcsCalendarConfig,
  LocalNoteFile,
  PersonalContextHubState,
} from '../types/soul';
import { useAuth } from '../context/AuthContext';
import { getAuthConfigWarnings } from '../services/supabaseClient';
import { SUPABASE_WORKSPACE_TOKENS_SQL } from '../services/supabaseStorageService';

interface ConnectedAccountsModalProps {
  open: boolean;
  onClose: () => void;
  personalContext?: PersonalContextHubState;
  onUpdateIcsConfig?: (patch: Partial<IcsCalendarConfig>) => void;
  onUpdateGitHubConfig?: (patch: Partial<GitHubConnectorConfig>) => void;
  onAddLocalNote?: (note: LocalNoteFile) => void;
  onDeleteLocalNote?: (id: string) => void;
  onUpdateWebhookConfig?: (patch: Partial<CustomWebhookConfig>) => void;
}

type HubTab = 'workspace' | 'personal';

function formatLastSynced(ts?: number | null): string {
  if (!ts) return 'Never synced';
  return new Date(ts).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const ConnectedAccountsModal: React.FC<ConnectedAccountsModalProps> = ({
  open,
  onClose,
  personalContext,
  onUpdateIcsConfig,
  onUpdateGitHubConfig,
  onAddLocalNote,
  onDeleteLocalNote,
  onUpdateWebhookConfig,
}) => {
  const { user, config, setAuthModalOpen, setConfigModalOpen } = useAuth();
  const [hubTab, setHubTab] = useState<HubTab>('workspace');
  const [oauthState, setOauthState] = useState<GoogleOAuthState>(() => getGoogleOAuthState());
  const [snapshot, setSnapshot] = useState<WorkspaceContextSnapshot>(() => getWorkspaceSnapshot());
  const [diagnosticsOpen, setDiagnosticsOpen] = useState(false);
  const [diagnosticLogs, setDiagnosticLogs] = useState<OAuthDiagnosticEntry[]>(() =>
    getDiagnosticLogs()
  );
  const [connectingService, setConnectingService] = useState<string | null>(null);
  const [syncingService, setSyncingService] = useState<string | null>(null);
  const [exportingDriveId, setExportingDriveId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [expandedPreview, setExpandedPreview] = useState<GoogleWorkspaceServiceId | null>(null);
  const [copiedOrigin, setCopiedOrigin] = useState(false);
  const [copiedClientId, setCopiedClientId] = useState(false);
  const [copiedLogs, setCopiedLogs] = useState(false);
  const [copiedWorkspaceSql, setCopiedWorkspaceSql] = useState(false);
  const [timeRemaining, setTimeRemaining] = useState<string>('No Token');

  // Personal Context inputs
  const [icsUrl, setIcsUrl] = useState(personalContext?.icsCalendar.url || '');
  const [icsLabel, setIcsLabel] = useState(personalContext?.icsCalendar.label || '');
  const [icsSyncing, setIcsSyncing] = useState(false);
  const [icsError, setIcsError] = useState<string | null>(null);

  const [ghUsername, setGhUsername] = useState(personalContext?.github.username || '');
  const [ghToken, setGhToken] = useState(personalContext?.github.token || '');
  const [ghSyncing, setGhSyncing] = useState(false);
  const [ghError, setGhError] = useState<string | null>(null);

  const [noteError, setNoteError] = useState<string | null>(null);
  const noteInputRef = useRef<HTMLInputElement | null>(null);

  const [webhookUrl, setWebhookUrl] = useState(personalContext?.customWebhook.url || '');
  const [webhookBearer, setWebhookBearer] = useState(
    personalContext?.customWebhook.bearerToken || ''
  );
  const [webhookSyncing, setWebhookSyncing] = useState(false);
  const [webhookStatus, setWebhookStatus] = useState<number | null>(null);
  const [webhookError, setWebhookError] = useState<string | null>(null);

  const diagnosticsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const unsubState = subscribeOAuthState(setOauthState);
    const unsubLogs = subscribeOAuthLogs(setDiagnosticLogs);
    const unsubSnap = subscribeWorkspaceSnapshot(setSnapshot);
    return () => {
      unsubState();
      unsubLogs();
      unsubSnap();
    };
  }, []);

  useEffect(() => {
    if (open) {
      setActionError(null);
      setIcsUrl(personalContext?.icsCalendar.url || '');
      setIcsLabel(personalContext?.icsCalendar.label || '');
      setGhUsername(personalContext?.github.username || '');
      setGhToken(personalContext?.github.token || '');
      setWebhookUrl(personalContext?.customWebhook.url || '');
      setWebhookBearer(personalContext?.customWebhook.bearerToken || '');
    }
  }, [open, personalContext]);

  useEffect(() => {
    if (diagnosticsOpen && diagnosticsRef.current) {
      diagnosticsRef.current.scrollIntoView({ behavior: 'smooth', block: 'end' });
    }
  }, [diagnosticsOpen]);

  useEffect(() => {
    const updateCountdown = () => {
      if (oauthState.isHydrating) {
        setTimeRemaining('Restoring...');
        return;
      }
      if (!oauthState.hasStoredConnection || oauthState.needsReconnect || !oauthState.expiresAt) {
        setTimeRemaining(
          oauthState.hasStoredConnection && !oauthState.needsReconnect ? 'Server Managed' : 'Disconnected'
        );
        return;
      }
      const diff = oauthState.expiresAt - Date.now();
      if (diff <= 0) {
        setTimeRemaining(oauthState.hasStoredConnection ? 'Auto-Refresh on Call' : 'Expired');
        return;
      }
      const mins = Math.floor(diff / 60000);
      const secs = Math.floor((diff % 60000) / 1000);
      setTimeRemaining(`${mins}m ${secs < 10 ? '0' : ''}${secs}s`);
    };

    updateCountdown();
    const interval = setInterval(updateCountdown, 1000);
    return () => clearInterval(interval);
  }, [oauthState.expiresAt, oauthState.hasStoredConnection, oauthState.needsReconnect, oauthState.isHydrating]);

  if (!open) return null;

  const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const handleConnectAll = async () => {
    setActionError(null);
    setConnectingService('batch');
    try {
      await authorizeAllGoogleWorkspace();
    } catch (e) {
      setActionError((e as Error).message || 'Google Workspace authorization failed.');
    } finally {
      setConnectingService(null);
    }
  };

  const handleConnectSingle = async (serviceId: GoogleWorkspaceServiceId) => {
    setActionError(null);
    setConnectingService(serviceId);
    try {
      await authorizeGoogleService(serviceId);
    } catch (e) {
      setActionError((e as Error).message || `Failed to authorize ${serviceId}.`);
    } finally {
      setConnectingService(null);
    }
  };

  const handleDisconnect = async () => {
    setActionError(null);
    setConnectingService('disconnect');
    try {
      await revokeGoogleAccessToken();
    } catch (e) {
      setActionError((e as Error).message || 'Failed to revoke Google OAuth token.');
    } finally {
      setConnectingService(null);
    }
  };

  const handleSyncAll = async () => {
    setActionError(null);
    setSyncingService('all');
    try {
      await syncAllWorkspaceContext();
    } catch (e) {
      setActionError((e as Error).message || 'Workspace sync failed.');
    } finally {
      setSyncingService(null);
    }
  };

  const handleSyncSingle = async (serviceId: GoogleWorkspaceServiceId) => {
    setActionError(null);
    setSyncingService(serviceId);
    try {
      if (serviceId === 'gmail') await fetchGmailInbox(10);
      else if (serviceId === 'calendar') await fetchGoogleCalendarEvents();
      else if (serviceId === 'tasks') await fetchGoogleTasks(false);
      else if (serviceId === 'drive') await fetchGoogleDriveFiles(10);
      else if (serviceId === 'contacts') await fetchGoogleContacts(100);
      setExpandedPreview(serviceId);
    } catch (e) {
      setActionError((e as Error).message || `Failed to sync ${serviceId}.`);
    } finally {
      setSyncingService(null);
    }
  };

  const handleExportDriveText = async (fileId: string) => {
    setActionError(null);
    setExportingDriveId(fileId);
    try {
      await exportGoogleDriveFileText(fileId, 'text/plain');
      const selected = new Set(snapshot.drive.selectedIds || []);
      if (!selected.has(fileId)) {
        toggleSelectedDriveFileId(fileId);
      }
    } catch (e) {
      setActionError((e as Error).message || 'Failed to export Google Drive document text.');
    } finally {
      setExportingDriveId(null);
    }
  };

  const handleSyncIcs = async (e: React.FormEvent) => {
    e.preventDefault();
    setIcsError(null);
    setIcsSyncing(true);
    try {
      const { events, syncedAt } = await fetchIcsCalendar(icsUrl);
      onUpdateIcsConfig?.({
        url: icsUrl.trim(),
        label: icsLabel.trim() || 'External Calendar',
        lastSynced: syncedAt,
        cachedEvents: events,
      });
    } catch (err) {
      setIcsError((err as Error).message || 'Failed to sync .ics calendar feed.');
    } finally {
      setIcsSyncing(false);
    }
  };

  const handleSyncGitHub = async (e: React.FormEvent) => {
    e.preventDefault();
    setGhError(null);
    setGhSyncing(true);
    try {
      const { repos, recentEvents, syncedAt } = await fetchGitHubActivity(ghUsername, ghToken);
      onUpdateGitHubConfig?.({
        username: ghUsername.trim(),
        token: ghToken.trim() || undefined,
        lastSynced: syncedAt,
        cachedData: { repos, recentEvents },
      });
    } catch (err) {
      setGhError((err as Error).message || 'Failed to fetch GitHub activity.');
    } finally {
      setGhSyncing(false);
    }
  };

  const handleUploadLocalNotes = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    if (files.length === 0) return;
    setNoteError(null);
    try {
      for (const file of files) {
        const parsed = await readLocalNoteFile(file);
        onAddLocalNote?.(parsed);
      }
    } catch (err) {
      setNoteError((err as Error).message || 'Failed to read local file.');
    } finally {
      e.target.value = '';
    }
  };

  const handleSyncWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    setWebhookError(null);
    setWebhookSyncing(true);
    try {
      const res = await fetchCustomWebhook(webhookUrl, webhookBearer);
      setWebhookStatus(res.status);
      onUpdateWebhookConfig?.({
        url: webhookUrl.trim(),
        bearerToken: webhookBearer.trim() || undefined,
        lastSynced: res.syncedAt,
        cachedData: res.rawText,
      });
    } catch (err) {
      setWebhookError((err as Error).message || 'Webhook request failed.');
    } finally {
      setWebhookSyncing(false);
    }
  };

  const handleCopyOrigin = () => {
    if (!currentOrigin) return;
    void navigator.clipboard.writeText(currentOrigin);
    setCopiedOrigin(true);
    setTimeout(() => setCopiedOrigin(false), 2000);
  };

  const handleCopyClientId = () => {
    if (!config.googleClientId) return;
    void navigator.clipboard.writeText(config.googleClientId);
    setCopiedClientId(true);
    setTimeout(() => setCopiedClientId(false), 2000);
  };

  const handleCopyLogs = () => {
    const text = JSON.stringify(diagnosticLogs, null, 2);
    void navigator.clipboard.writeText(text);
    setCopiedLogs(true);
    setTimeout(() => setCopiedLogs(false), 2000);
  };

  const handleCopyWorkspaceSql = () => {
    void navigator.clipboard.writeText(SUPABASE_WORKSPACE_TOKENS_SQL);
    setCopiedWorkspaceSql(true);
    setTimeout(() => setCopiedWorkspaceSql(false), 2000);
  };

  const getServiceStatusMeta = (serviceId: GoogleWorkspaceServiceId) => {
    const status = getServiceConnectionStatus(serviceId);
    if (status === 'connected') {
      return { status, label: 'Connected', textClass: 'text-emerald-700 dark:text-emerald-400', Icon: ShieldCheck };
    }
    if (status === 'partial') {
      return { status, label: 'Partial Scope', textClass: 'text-amber-700 dark:text-amber-400', Icon: ShieldAlert };
    }
    return { status, label: 'Disconnected', textClass: 'text-[#5F677A] dark:text-[#71717A]', Icon: Shield };
  };

  const getServiceIcon = (id: GoogleWorkspaceServiceId) => {
    switch (id) {
      case 'gmail':
        return <Mail className="w-4 h-4 text-rose-600 dark:text-rose-400" />;
      case 'calendar':
        return <Calendar className="w-4 h-4 text-sky-600 dark:text-sky-400" />;
      case 'tasks':
        return <Check className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
      case 'drive':
        return <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400" />;
      case 'contacts':
        return <Users className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />;
    }
  };

  const allConnected = Object.keys(GOOGLE_WORKSPACE_SERVICES).every(
    (k) => getServiceConnectionStatus(k as GoogleWorkspaceServiceId) === 'connected'
  );

  const clientIdMissing = !config.googleClientId.trim();
  const googleClientWarning = getAuthConfigWarnings(config).find((w) =>
    w.toLowerCase().includes('google client id')
  );

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Connected Accounts and Context"
      className="fixed inset-0 z-50 pt-safe bg-slate-900/45 dark:bg-black/85 flex items-end sm:items-center justify-center p-0 sm:p-4 backdrop-blur-sm"
    >
      <div className="w-full sm:max-w-4xl max-h-full sm:max-h-[92dvh] rounded-t-3xl sm:rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] dark:text-[#F2F2F5] shadow-2xl flex flex-col overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="h-9 w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
              <Link2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-[#111318] dark:text-[#F2F2F5] truncate">
                Connected Accounts &amp; Context
              </h2>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6] truncate">
                Live Google Workspace REST APIs · External Feeds · Personal Context Connectors
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close connected accounts"
            className="p-2 rounded-lg text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B] shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Navigation Tabs */}
        <div className="px-5 pt-2.5 flex items-center gap-1 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217]">
          <button
            type="button"
            onClick={() => setHubTab('workspace')}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              hubTab === 'workspace'
                ? 'border-[#D94A56] text-[#C33B47] dark:text-[#D94A56]'
                : 'border-transparent text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5]'
            }`}
          >
            Google Workspace (5)
          </button>
          <button
            type="button"
            onClick={() => setHubTab('personal')}
            className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
              hubTab === 'personal'
                ? 'border-[#D94A56] text-[#C33B47] dark:text-[#D94A56]'
                : 'border-transparent text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5]'
            }`}
          >
            Personal Context Connectors (4)
          </button>
        </div>

        {/* Modal Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5 text-xs">
          {hubTab === 'workspace' && (
            <>
              {(clientIdMissing || googleClientWarning) && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                    <AlertCircle className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold text-xs">
                        {clientIdMissing ? 'Google Client ID Required' : 'Check Google OAuth Client ID'}
                      </div>
                      <p className="text-[11px] text-amber-800/85 dark:text-amber-300/80">
                        {clientIdMissing
                          ? 'Set NEXT_PUBLIC_GOOGLE_CLIENT_ID in environment variables or API & OAuth Configuration before authorizing Google Workspace.'
                          : googleClientWarning}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      setConfigModalOpen(true);
                    }}
                    className="min-h-[34px] px-3 rounded-lg border border-amber-300 bg-amber-100 hover:bg-amber-200 text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:hover:bg-amber-500/25 dark:text-amber-200 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Key className="w-3.5 h-3.5" />
                    Configure Client ID
                  </button>
                </div>
              )}

              {!user && (
                <div className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-900/60 dark:bg-amber-950/25 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div className="flex items-start gap-2 text-amber-900 dark:text-amber-200">
                    <ShieldAlert className="w-4 h-4 shrink-0 text-amber-600 dark:text-amber-400 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold text-xs">
                        Sign In Required for Persistent Workspace Sync
                      </div>
                      <p className="text-[11px] text-amber-800/85 dark:text-amber-300/80">
                        Sign in to your Soul Engine account first so offline Google Workspace refresh tokens are stored securely and stay connected across reloads and PWA restarts.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      setAuthModalOpen(true, 'sign_in');
                    }}
                    className="min-h-[34px] px-3.5 rounded-lg bg-amber-100 hover:bg-amber-200 border border-amber-300 text-amber-900 dark:bg-amber-500/20 dark:hover:bg-amber-500/30 dark:border-amber-500/40 dark:text-amber-100 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Sign In
                  </button>
                </div>
              )}

              {oauthState.needsReconnect && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 dark:border-rose-900/70 dark:bg-rose-950/35 p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2 text-rose-900 dark:text-rose-200">
                    <ShieldAlert className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                    <div className="space-y-0.5">
                      <div className="font-semibold text-xs">
                        Google Workspace Connection Expired or Revoked
                      </div>
                      <p className="text-[11px] text-rose-800/90 dark:text-rose-300/85">
                        Your offline refresh token is no longer valid (invalid_grant). Reconnect in one click to restore Gmail, Calendar, Tasks, Drive, and Contacts.
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={handleConnectAll}
                    disabled={Boolean(connectingService)}
                    className="min-h-[36px] px-4 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${connectingService === 'batch' ? 'animate-spin' : ''}`} />
                    <span>Reconnect Google Workspace</span>
                  </button>
                </div>
              )}

              {actionError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 dark:text-rose-200"
                >
                  <div className="flex items-start gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-rose-600 dark:text-rose-400 mt-0.5" />
                    <span className="text-xs leading-relaxed">{actionError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setDiagnosticsOpen(true)}
                    className="text-[11px] text-rose-700 hover:text-rose-950 dark:text-rose-300 underline dark:hover:text-white whitespace-nowrap shrink-0 self-start sm:self-center"
                  >
                    Inspect Diagnostics
                  </button>
                </div>
              )}

              {/* Batch Authorization & Sync Bar */}
              <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-semibold text-sm text-[#111318] dark:text-[#F2F2F5]">
                      Google Workspace OAuth 2.0 &amp; Live Sync
                    </span>
                    <span className="text-slate-400 dark:text-[#52525B]" aria-hidden="true">·</span>
                    <span className={`inline-flex items-center gap-1 text-[11px] font-medium ${
                      oauthState.isHydrating
                        ? 'text-sky-700 dark:text-sky-400'
                        : allConnected
                          ? 'text-emerald-700 dark:text-emerald-400'
                          : oauthState.hasStoredConnection
                            ? 'text-emerald-700 dark:text-emerald-300'
                            : 'text-[#5F677A] dark:text-[#9898A6]'
                    }`}>
                      {oauthState.isHydrating ? (
                        <>
                          <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                          Restoring Workspace Session…
                        </>
                      ) : allConnected ? (
                        <>
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Persisted Across Restarts
                        </>
                      ) : oauthState.hasStoredConnection ? (
                        <>
                          <ShieldCheck className="w-3.5 h-3.5" />
                          Offline Refresh Active
                        </>
                      ) : (
                        <>
                          <Shield className="w-3.5 h-3.5" />
                          Offline Consent Ready
                        </>
                      )}
                    </span>
                  </div>
                  <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6] max-w-xl leading-relaxed">
                    Uses Google Authorization Code flow with server-side token exchange and automatic silent refresh so Gmail, Calendar, Tasks, Drive, and Contacts remain connected across reloads and PWA restarts.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {oauthState.hasStoredConnection && (
                    <>
                      <button
                        type="button"
                        onClick={handleSyncAll}
                        disabled={Boolean(syncingService)}
                        className="min-h-[38px] px-3.5 rounded-xl border border-[#E1E6F0] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                      >
                        <RefreshCw className={`w-3.5 h-3.5 text-[#D94A56] ${syncingService === 'all' ? 'animate-spin' : ''}`} />
                        <span>{syncingService === 'all' ? 'Syncing...' : 'Sync All Now'}</span>
                      </button>

                      <button
                        type="button"
                        onClick={handleDisconnect}
                        disabled={Boolean(connectingService)}
                        className="min-h-[38px] px-3.5 rounded-xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:hover:bg-rose-950/60 dark:text-rose-300 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                      >
                        <Unlink className="w-3.5 h-3.5" />
                        <span>Disconnect All</span>
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={handleConnectAll}
                    disabled={Boolean(connectingService)}
                    className="min-h-[38px] px-4 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-2 whitespace-nowrap disabled:opacity-50"
                  >
                    <Zap className="w-3.5 h-3.5" />
                    <span>
                      {connectingService === 'batch'
                        ? 'Connecting...'
                        : oauthState.needsReconnect
                          ? 'Reconnect All Workspace'
                          : 'Connect All Google Workspace'}
                    </span>
                  </button>
                </div>
              </div>

              {/* Workspace Service Cards */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {Object.values(GOOGLE_WORKSPACE_SERVICES).map((service) => {
                  const st = getServiceStatusMeta(service.id);
                  const StatusIcon = st.Icon;
                  const isConnecting = connectingService === service.id;
                  const isSyncing = syncingService === service.id || syncingService === 'all';
                  const isConnectedOrPartial = st.status === 'connected' || st.status === 'partial';
                  const snapData = snapshot[service.id];
                  const itemCount = snapData.items.length;
                  const isExpanded = expandedPreview === service.id;

                  return (
                    <div
                      key={service.id}
                      className="p-4 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-3 flex flex-col justify-between"
                    >
                      <div className="space-y-2.5">
                        <div className="flex items-start justify-between gap-2">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <div className="h-8 w-8 rounded-lg bg-white border border-[#E1E6F0] dark:bg-[#18181B] dark:border-[#272730] flex items-center justify-center shrink-0">
                              {getServiceIcon(service.id)}
                            </div>
                            <div className="min-w-0">
                              <div className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5] truncate">
                                {service.name}
                              </div>
                              <div className="text-[11px] text-[#5F677A] dark:text-[#71717A] font-mono-tabular truncate">
                                {itemCount} synced · {formatLastSynced(snapData.lastSynced)}
                              </div>
                            </div>
                          </div>

                          <div className={`flex items-center gap-1 text-[11px] font-medium whitespace-nowrap shrink-0 ${st.textClass}`}>
                            <StatusIcon className="w-3.5 h-3.5" />
                            <span>{st.label}</span>
                          </div>
                        </div>

                        <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6] leading-relaxed">
                          {service.description}
                        </p>

                        {snapData.error && (
                          <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/20 px-2.5 py-1.5 text-[11px] dark:text-rose-300">
                            {snapData.error}
                          </div>
                        )}

                        <div className="space-y-1">
                          {service.scopes.map((s) => {
                            const hasActiveSession =
                              oauthState.hasStoredConnection && !oauthState.needsReconnect;
                            const isGranted =
                              hasActiveSession && oauthState.grantedScopes.includes(s);
                            const shortName = s.replace('https://www.googleapis.com/auth/', '');
                            return (
                              <div key={s} className="flex items-center gap-1.5 font-mono text-[10px]" title={s}>
                                <span className={isGranted ? 'text-emerald-700 dark:text-emerald-400' : 'text-slate-400 dark:text-[#52525B]'}>
                                  {isGranted ? '✓' : '○'}
                                </span>
                                <span className={isGranted ? 'text-emerald-700 dark:text-emerald-300' : 'text-[#5F677A] dark:text-[#71717A]'}>
                                  {shortName}
                                </span>
                              </div>
                            );
                          })}
                        </div>

                        {itemCount > 0 && (
                          <div>
                            <button
                              type="button"
                              onClick={() => setExpandedPreview(isExpanded ? null : service.id)}
                              className="text-[11px] text-[#C33B47] dark:text-[#D94A56] hover:underline flex items-center gap-1 font-medium"
                            >
                              {isExpanded ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                              <span>{isExpanded ? 'Hide' : 'Preview'} {itemCount} live items</span>
                            </button>

                            {isExpanded && (
                              <div className="mt-2 max-h-40 overflow-y-auto rounded-lg border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#09090B] p-2.5 space-y-1.5 text-[11px]">
                                {service.id === 'gmail' &&
                                  snapshot.gmail.items.map((m) => (
                                    <div key={m.id} className="border-b border-[#E1E6F0] dark:border-[#18181B] pb-1 last:border-0">
                                      <div className="font-medium text-[#111318] dark:text-[#F2F2F5] truncate">{m.subject}</div>
                                      <div className="text-[10px] text-[#5F677A] dark:text-[#71717A] truncate">{m.from}</div>
                                    </div>
                                  ))}
                                {service.id === 'calendar' &&
                                  snapshot.calendar.items.map((ev) => (
                                    <div key={ev.id} className="border-b border-[#E1E6F0] dark:border-[#18181B] pb-1 last:border-0">
                                      <div className="font-medium text-[#111318] dark:text-[#F2F2F5] truncate">{ev.summary}</div>
                                      <div className="text-[10px] font-mono-tabular text-[#5F677A] dark:text-[#71717A]">
                                        {formatLastSynced(new Date(ev.start).getTime())}
                                      </div>
                                    </div>
                                  ))}
                                {service.id === 'tasks' &&
                                  snapshot.tasks.items.map((t) => (
                                    <div key={t.id} className="flex items-center justify-between gap-2 border-b border-[#E1E6F0] dark:border-[#18181B] pb-1 last:border-0">
                                      <span className="truncate text-[#111318] dark:text-[#F2F2F5]">{t.title}</span>
                                      <span className="text-[10px] text-[#5F677A] dark:text-[#71717A] shrink-0">{t.status}</span>
                                    </div>
                                  ))}
                                {service.id === 'drive' &&
                                  snapshot.drive.items.map((f) => {
                                    const selected = (snapshot.drive.selectedIds || []).includes(f.id);
                                    return (
                                      <div key={f.id} className="flex items-center justify-between gap-2 border-b border-[#E1E6F0] dark:border-[#18181B] pb-1.5 last:border-0">
                                        <label className="flex items-center gap-1.5 min-w-0 cursor-pointer flex-1">
                                          <input
                                            type="checkbox"
                                            checked={selected}
                                            onChange={() => toggleSelectedDriveFileId(f.id)}
                                            className="accent-[#D94A56]"
                                          />
                                          <span className="truncate text-[#111318] dark:text-[#F2F2F5]">{f.name}</span>
                                        </label>
                                        <button
                                          type="button"
                                          onClick={() => void handleExportDriveText(f.id)}
                                          disabled={exportingDriveId === f.id}
                                          className="px-2 py-0.5 rounded border border-[#E1E6F0] bg-[#F4F6FB] text-[#3B4252] dark:border-[#272730] dark:bg-[#18181B] hover:border-[#D94A56] text-[10px] dark:text-[#D4D4D8] shrink-0"
                                        >
                                          {exportingDriveId === f.id
                                            ? 'Exporting...'
                                            : f.extractedText
                                              ? `${f.extractedText.length} chars`
                                              : 'Export Text'}
                                        </button>
                                      </div>
                                    );
                                  })}
                                {service.id === 'contacts' &&
                                  snapshot.contacts.items.map((c, idx) => (
                                    <div key={c.resourceName || idx} className="border-b border-[#E1E6F0] dark:border-[#18181B] pb-1 last:border-0 truncate">
                                      <span className="font-medium text-[#111318] dark:text-[#F2F2F5]">{c.displayName}</span>
                                      {c.email && <span className="text-[#5F677A] dark:text-[#71717A] ml-1.5">{c.email}</span>}
                                    </div>
                                  ))}
                              </div>
                            )}
                          </div>
                        )}
                      </div>

                      <div className="pt-2.5 border-t border-[#E1E6F0] dark:border-[#272730] flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => void handleSyncSingle(service.id)}
                          disabled={Boolean(syncingService)}
                          className="min-h-[32px] px-2.5 rounded-lg border border-[#E1E6F0] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50"
                        >
                          <RefreshCw className={`w-3 h-3 text-[#D94A56] ${isSyncing ? 'animate-spin' : ''}`} />
                          <span>Sync Now</span>
                        </button>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {isConnectedOrPartial && (
                            <button
                              type="button"
                              onClick={handleDisconnect}
                              disabled={Boolean(connectingService)}
                              aria-label={`Disconnect ${service.name}`}
                              className="min-h-[32px] px-2.5 rounded-lg border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 dark:border-rose-900/50 dark:bg-rose-950/20 dark:hover:bg-rose-950/40 dark:text-rose-300 text-[11px] font-semibold whitespace-nowrap disabled:opacity-50"
                            >
                              Disconnect
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => handleConnectSingle(service.id)}
                            disabled={Boolean(connectingService)}
                            className={`min-h-[32px] px-3 rounded-lg text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap disabled:opacity-50 ${
                              isConnectedOrPartial
                                ? 'border border-[#E1E6F0] bg-white text-[#3B4252] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#D4D4D8] hover:border-[#D94A56]'
                                : 'bg-[#D94A56] hover:bg-[#C33B47] text-white'
                            }`}
                          >
                            {isConnecting ? (
                              <RefreshCw className="w-3 h-3 animate-spin" />
                            ) : st.status === 'partial' && service.id === 'gmail' ? (
                              <>
                                <Zap className="w-3 h-3 text-[#D94A56]" />
                                <span>Upgrade</span>
                              </>
                            ) : isConnectedOrPartial ? (
                              <>
                                <RefreshCw className="w-3 h-3 text-[#5F677A] dark:text-[#9898A6]" />
                                <span>Re-Auth</span>
                              </>
                            ) : (
                              <>
                                <Zap className="w-3 h-3" />
                                <span>Connect</span>
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}

          {hubTab === 'personal' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {/* 1. External .ics Calendar URL */}
              <form
                onSubmit={handleSyncIcs}
                className="p-4 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-3 flex flex-col justify-between"
              >
                <div className="space-y-2.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Globe className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                      <div>
                        <h3 className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5]">External .ics Calendar URL</h3>
                        <p className="text-[11px] text-[#5F677A] dark:text-[#71717A] font-mono-tabular">
                          {(personalContext?.icsCalendar.cachedEvents || []).length} events · {formatLastSynced(personalContext?.icsCalendar.lastSynced)}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <input
                      type="text"
                      value={icsLabel}
                      onChange={(e) => setIcsLabel(e.target.value)}
                      placeholder="Feed label (e.g. University Schedule)"
                      aria-label="ICS feed label"
                      className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] px-3 text-xs dark:text-[#F2F2F5]"
                    />
                    <input
                      type="url"
                      required
                      value={icsUrl}
                      onChange={(e) => setIcsUrl(e.target.value)}
                      placeholder="https://calendar.example.com/feed.ics"
                      aria-label="ICS calendar URL"
                      className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] px-3 text-xs dark:text-[#F2F2F5]"
                    />
                  </div>

                  {icsError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/20 px-2.5 py-1.5 text-[11px] dark:text-rose-300">
                      {icsError}
                    </div>
                  )}

                  {(personalContext?.icsCalendar.cachedEvents || []).length > 0 && (
                    <div className="max-h-32 overflow-y-auto rounded-lg border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#09090B] p-2 space-y-1 text-[11px]">
                      {personalContext?.icsCalendar.cachedEvents?.slice(0, 6).map((ev) => (
                        <div key={ev.uid} className="truncate text-[#3B4252] dark:text-[#D4D4D8]">
                          <span className="font-mono-tabular text-[#5F677A] dark:text-[#71717A] mr-1.5">
                            {new Date(ev.start).toLocaleDateString()}
                          </span>
                          <span>{ev.summary}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[#E1E6F0] dark:border-[#272730] flex justify-end">
                  <button
                    type="submit"
                    disabled={icsSyncing || !icsUrl.trim()}
                    className="min-h-[34px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${icsSyncing ? 'animate-spin' : ''}`} />
                    <span>{icsSyncing ? 'Fetching...' : 'Sync .ics Feed'}</span>
                  </button>
                </div>
              </form>

              {/* 2. GitHub Live Activity */}
              <form
                onSubmit={handleSyncGitHub}
                className="p-4 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-3 flex flex-col justify-between"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <FolderGit2 className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                    <div>
                      <h3 className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5]">GitHub Live Activity</h3>
                      <p className="text-[11px] text-[#5F677A] dark:text-[#71717A] font-mono-tabular">
                        {(personalContext?.github.cachedData?.repos || []).length} repos · {formatLastSynced(personalContext?.github.lastSynced)}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <input
                      type="text"
                      required
                      value={ghUsername}
                      onChange={(e) => setGhUsername(e.target.value)}
                      placeholder="GitHub username (e.g. octocat)"
                      aria-label="GitHub username"
                      className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] px-3 text-xs dark:text-[#F2F2F5]"
                    />
                    <input
                      type="password"
                      value={ghToken}
                      onChange={(e) => setGhToken(e.target.value)}
                      placeholder="Optional Personal Access Token (higher rate limit)"
                      aria-label="GitHub Personal Access Token"
                      className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] px-3 text-xs dark:text-[#F2F2F5]"
                    />
                  </div>

                  {ghError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/20 px-2.5 py-1.5 text-[11px] dark:text-rose-300">
                      {ghError}
                    </div>
                  )}

                  {personalContext?.github.cachedData && (
                    <div className="max-h-32 overflow-y-auto rounded-lg border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#09090B] p-2 space-y-1 text-[11px]">
                      {personalContext.github.cachedData.repos.map((r) => (
                        <div key={r.name} className="flex items-center justify-between gap-2">
                          <span className="truncate font-medium text-[#111318] dark:text-[#F2F2F5]">{r.name}</span>
                          <span className="text-[10px] text-[#5F677A] dark:text-[#71717A] shrink-0">{r.language || 'Repo'}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-2 border-t border-[#E1E6F0] dark:border-[#272730] flex justify-end">
                  <button
                    type="submit"
                    disabled={ghSyncing || !ghUsername.trim()}
                    className="min-h-[34px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${ghSyncing ? 'animate-spin' : ''}`} />
                    <span>{ghSyncing ? 'Syncing...' : 'Sync GitHub'}</span>
                  </button>
                </div>
              </form>

              {/* 3. Local Notes (.md / .txt) */}
              <div className="p-4 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-3 flex flex-col justify-between">
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <FileText className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                      <div>
                        <h3 className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5]">Local Notes (.md / .txt)</h3>
                        <p className="text-[11px] text-[#5F677A] dark:text-[#71717A] font-mono-tabular">
                          {(personalContext?.localNotes || []).length} loaded files
                        </p>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => noteInputRef.current?.click()}
                      className="min-h-[32px] px-3 rounded-lg border border-[#E1E6F0] bg-white hover:border-[#D94A56] text-[#111318] dark:border-[#272730] dark:bg-[#18181B] dark:text-[#F2F2F5] text-[11px] font-semibold flex items-center gap-1.5"
                    >
                      <Upload className="w-3.5 h-3.5 text-[#D94A56]" />
                      <span>Upload .md / .txt</span>
                    </button>
                    <input
                      ref={noteInputRef}
                      type="file"
                      accept=".md,.txt,.markdown,text/markdown,text/plain"
                      multiple
                      onChange={handleUploadLocalNotes}
                      className="hidden"
                    />
                  </div>

                  {noteError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/20 px-2.5 py-1.5 text-[11px] dark:text-rose-300">
                      {noteError}
                    </div>
                  )}

                  <div className="max-h-40 overflow-y-auto rounded-lg border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#09090B] p-2 space-y-1.5 text-[11px]">
                    {(personalContext?.localNotes || []).length === 0 ? (
                      <div className="text-[#5F677A] dark:text-[#71717A] py-2 text-center">
                        No local markdown or text notes uploaded yet.
                      </div>
                    ) : (
                      personalContext?.localNotes.map((note) => (
                        <div key={note.id} className="flex items-center justify-between gap-2 border-b border-[#E1E6F0] dark:border-[#18181B] pb-1 last:border-0">
                          <div className="min-w-0">
                            <div className="font-medium text-[#111318] dark:text-[#F2F2F5] truncate">{note.name}</div>
                            <div className="text-[10px] font-mono-tabular text-[#5F677A] dark:text-[#71717A] truncate">
                              {note.sizeBytes} bytes · {note.content.slice(0, 60)}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => onDeleteLocalNote?.(note.id)}
                            aria-label={`Delete ${note.name}`}
                            className="p-1 text-[#5F677A] hover:text-rose-600 dark:text-[#71717A] dark:hover:text-rose-400 shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              {/* 4. Custom REST Webhook */}
              <form
                onSubmit={handleSyncWebhook}
                className="p-4 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-3 flex flex-col justify-between"
              >
                <div className="space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Webhook className="w-4 h-4 text-indigo-600 dark:text-indigo-400" />
                      <div>
                        <h3 className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5]">Custom REST Webhook</h3>
                        <p className="text-[11px] text-[#5F677A] dark:text-[#71717A] font-mono-tabular">
                          {webhookStatus ? `HTTP ${webhookStatus} · ` : ''}{formatLastSynced(personalContext?.customWebhook.lastSynced)}
                        </p>
                      </div>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <input
                      type="url"
                      required
                      value={webhookUrl}
                      onChange={(e) => setWebhookUrl(e.target.value)}
                      placeholder="https://api.example.com/my-context"
                      aria-label="Custom webhook REST URL"
                      className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] px-3 text-xs dark:text-[#F2F2F5]"
                    />
                    <input
                      type="password"
                      value={webhookBearer}
                      onChange={(e) => setWebhookBearer(e.target.value)}
                      placeholder="Optional Bearer token"
                      aria-label="Custom webhook Bearer token"
                      className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#09090B] px-3 text-xs dark:text-[#F2F2F5]"
                    />
                  </div>

                  {webhookError && (
                    <div className="rounded-lg border border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/20 px-2.5 py-1.5 text-[11px] dark:text-rose-300">
                      {webhookError}
                    </div>
                  )}

                  {personalContext?.customWebhook.cachedData && (
                    <pre className="max-h-28 overflow-y-auto rounded-lg border border-[#E1E6F0] bg-white text-[#3B4252] dark:border-[#272730] dark:bg-[#09090B] p-2 font-mono text-[10px] dark:text-[#A1A1AA] whitespace-pre-wrap">
                      {personalContext.customWebhook.cachedData.slice(0, 600)}
                    </pre>
                  )}
                </div>

                <div className="pt-2 border-t border-[#E1E6F0] dark:border-[#272730] flex justify-end">
                  <button
                    type="submit"
                    disabled={webhookSyncing || !webhookUrl.trim()}
                    className="min-h-[34px] px-3.5 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${webhookSyncing ? 'animate-spin' : ''}`} />
                    <span>{webhookSyncing ? 'Testing...' : 'Test & Sync Endpoint'}</span>
                  </button>
                </div>
              </form>
            </div>
          )}

          {/* Collapsible Connection Diagnostics & Error Log Drawer */}
          <div ref={diagnosticsRef} className="rounded-xl border border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#121217] overflow-hidden">
            <button
              type="button"
              onClick={() => setDiagnosticsOpen((o) => !o)}
              aria-expanded={diagnosticsOpen}
              className="w-full px-4 py-3.5 flex items-center justify-between gap-2 bg-[#F4F7FC] hover:bg-[#ECEFF6] dark:bg-[#18181B] dark:hover:bg-[#202026] text-left transition-colors"
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <Terminal className="w-4 h-4 text-[#D94A56] shrink-0" />
                <span className="font-semibold text-xs text-[#111318] dark:text-[#F2F2F5] truncate">
                  Connection Diagnostics &amp; Error Log
                </span>
                <span className="text-[11px] font-mono-tabular text-[#5F677A] dark:text-[#71717A] whitespace-nowrap shrink-0">
                  · {diagnosticLogs.length} events
                </span>
              </div>
              <div className="flex items-center gap-3 shrink-0">
                <span className="text-[11px] font-mono-tabular text-[#5F677A] dark:text-[#9898A6] flex items-center gap-1 whitespace-nowrap">
                  <Clock className="w-3 h-3 text-[#D94A56]" />
                  <span>{timeRemaining}</span>
                </span>
                {diagnosticsOpen ? (
                  <ChevronDown className="w-4 h-4 text-[#5F677A] dark:text-[#9898A6]" />
                ) : (
                  <ChevronRight className="w-4 h-4 text-[#5F677A] dark:text-[#9898A6]" />
                )}
              </div>
            </button>

            {diagnosticsOpen && (
              <div className="p-4 space-y-4 border-t border-[#E1E6F0] bg-white dark:border-[#272730] dark:bg-[#09090B]">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div className="p-3 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[#5F677A] dark:text-[#9898A6]">
                        Origin (window.location.origin)
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyOrigin}
                        className="text-[11px] text-[#C33B47] dark:text-[#D94A56] hover:underline flex items-center gap-1 font-medium whitespace-nowrap"
                      >
                        {copiedOrigin ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedOrigin ? 'Copied' : 'Copy'}
                      </button>
                    </div>
                    <div className="font-mono text-[11px] text-[#111318] dark:text-[#F2F2F5] select-all break-all">
                      {currentOrigin}
                    </div>
                  </div>

                  <div className="p-3 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-semibold text-[#5F677A] dark:text-[#9898A6]">
                        Active GOOGLE_CLIENT_ID
                      </span>
                      {config.googleClientId && (
                        <button
                          type="button"
                          onClick={handleCopyClientId}
                          className="text-[11px] text-[#C33B47] dark:text-[#D94A56] hover:underline flex items-center gap-1 font-medium whitespace-nowrap"
                        >
                          {copiedClientId ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                          {copiedClientId ? 'Copied' : 'Copy'}
                        </button>
                      )}
                    </div>
                    <div className="font-mono text-[11px] text-[#111318] dark:text-[#F2F2F5] break-all">
                      {config.googleClientId || 'Not configured'}
                    </div>
                  </div>
                </div>

                <div className="p-3 rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#121217] space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-semibold text-xs text-[#3B4252] dark:text-[#D4D4D8]">
                      Granted OAuth Scopes ({oauthState.grantedScopes.length})
                    </span>
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        type="button"
                        onClick={handleCopyWorkspaceSql}
                        className="text-[11px] text-[#C33B47] dark:text-[#D94A56] hover:underline flex items-center gap-1 font-medium whitespace-nowrap"
                      >
                        {copiedWorkspaceSql ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedWorkspaceSql ? 'Copied Tokens SQL' : 'Copy Workspace SQL'}
                      </button>
                      <span className="text-[11px] font-mono-tabular text-[#5F677A] dark:text-[#9898A6]">
                        Token:{' '}
                        <strong className={oauthState.hasStoredConnection && !oauthState.needsReconnect ? 'text-emerald-700 dark:text-emerald-400' : 'text-[#5F677A] dark:text-[#71717A]'}>
                          {oauthState.hasStoredConnection && !oauthState.needsReconnect ? 'Server Vault' : 'None'}
                        </strong>{' '}
                        · Countdown: <strong className="text-amber-700 dark:text-amber-400">{timeRemaining}</strong>
                      </span>
                    </div>
                  </div>

                  {oauthState.grantedScopes.length > 0 ? (
                    <div className="space-y-1 max-h-28 overflow-y-auto">
                      {oauthState.grantedScopes.map((scope) => (
                        <div key={scope} className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300 break-all">
                          ✓ {scope}
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#5F677A] dark:text-[#71717A]">
                      No OAuth scopes granted yet. Authorize a service above to inspect active scopes and token TTL.
                    </p>
                  )}
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-semibold text-xs text-[#3B4252] dark:text-[#D4D4D8]">
                      Raw OAuth Events &amp; HTTP Status Log
                    </span>
                    <div className="flex items-center gap-3">
                      {diagnosticLogs.length > 0 && (
                        <button
                          type="button"
                          onClick={() => clearDiagnosticLogs()}
                          className="text-[11px] text-[#5F677A] hover:text-[#111318] dark:text-[#9898A6] dark:hover:text-[#F2F2F5] flex items-center gap-1 whitespace-nowrap"
                        >
                          <Trash2 className="w-3 h-3" />
                          Clear
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={handleCopyLogs}
                        className="text-[11px] text-[#C33B47] dark:text-[#D94A56] hover:underline flex items-center gap-1 font-medium whitespace-nowrap"
                      >
                        {copiedLogs ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                        {copiedLogs ? 'Copied Log' : 'Copy JSON'}
                      </button>
                    </div>
                  </div>

                  <div className="h-48 overflow-y-auto rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#000000] p-3 font-mono-tabular text-[11px] space-y-2">
                    {diagnosticLogs.length === 0 ? (
                      <div className="text-[#5F677A] dark:text-[#52525B] py-2">
                        No OAuth or Workspace API events recorded yet.
                      </div>
                    ) : (
                      diagnosticLogs.map((log) => {
                        const isErr =
                          log.type === 'oauth_error' ||
                          log.type === 'api_error' ||
                          (typeof log.statusCode === 'number' && log.statusCode >= 400);

                        return (
                          <div
                            key={log.id}
                            className={`p-2.5 rounded-lg border leading-tight ${
                              isErr
                                ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/20 dark:text-rose-300'
                                : 'border-[#E1E6F0] bg-white text-[#3B4252] dark:border-[#272730] dark:bg-[#0E0E11] dark:text-[#A1A1AA]'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[#5F677A] dark:text-[#71717A]">{log.timestamp}</span>
                              <span className={`font-semibold text-[10px] ${isErr ? 'text-rose-700 dark:text-rose-300' : 'text-sky-700 dark:text-sky-400'}`}>
                                {log.type}
                                {log.statusCode !== undefined ? ` · HTTP ${log.statusCode}` : ''}
                              </span>
                            </div>
                            <div className="text-[#111318] dark:text-[#F2F2F5] mt-1 font-medium">{log.message}</div>
                            {log.payload !== undefined && log.payload !== null && (
                              <pre className="mt-1.5 text-[10px] text-[#3B4252] bg-[#F4F6FB] border-[#E1E6F0] dark:text-[#A1A1AA] overflow-x-auto p-1.5 dark:bg-black/70 rounded border dark:border-[#272730] max-h-24">
                                {typeof log.payload === 'string'
                                  ? log.payload
                                  : JSON.stringify(log.payload, null, 2)}
                              </pre>
                            )}
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Footer */}
        <div className="px-5 py-3 border-t border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => {
              onClose();
              setConfigModalOpen(true);
            }}
            className="text-xs text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] flex items-center gap-1.5 whitespace-nowrap"
          >
            <Key className="w-3.5 h-3.5" />
            <span>API &amp; OAuth Configuration</span>
          </button>

          <button
            type="button"
            onClick={onClose}
            className="min-h-[36px] px-4 rounded-xl bg-white hover:bg-[#ECEFF6] text-[#111318] border-[#E1E6F0] dark:bg-[#18181B] dark:hover:bg-[#202026] dark:text-[#F2F2F5] text-xs font-semibold border dark:border-[#272730] whitespace-nowrap"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
