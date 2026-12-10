import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react';
import {
  AudioLines,
  Brain,
  Command,
  Download,
  Link2,
  MessageCircle,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  Settings,
  ShieldCheck,
  Sparkles,
  UserCheck,
  Users,
  WifiOff,
} from 'lucide-react';
import { useSoulEngineStore } from './hooks/useSoulEngineStore';
import { useOnlineStatus, usePWAInstall } from './hooks/usePWAInstall';
import { useAuth } from './context/AuthContext';
import { AuthModal } from './components/AuthModal';
import { ApiConfigModal } from './components/ApiConfigModal';
import { DarkSuspenseFallback } from './components/DarkSuspenseFallback';
import { PWAInstallModal } from './components/PWAInstallModal';
import { UserProfileMenu } from './components/UserProfileMenu';
import {
  consolidateSoulMemories,
  embedTexts,
  generateDailyDiary,
} from './services/geminiClient';
import {
  createGoogleCalendarEvent,
  deleteGoogleCalendarEvent,
  fetchGoogleCalendarEvents,
  signInGoogleCalendar,
  signOutGoogleCalendar,
  subscribeCalendarAuth,
} from './services/googleCalendar';
import { getActiveMessageText } from './utils/memoryEngine';
import {
  buildSoulNotificationPayload,
  dispatchSoulNotification,
  getNotificationPermissionState,
  registerPushSubscription,
  shouldDispatchOutreachNotification,
} from './utils/notifications';
import { voiceNoteAudio } from './utils/voiceNoteAudio';
import { subscribeOAuthState } from './utils/googleOAuthManager';
import type { ChatMessage, Soul } from './types/soul';
import { ControlCenterSidebar } from './components/ControlCenterSidebar';
import { ChatView } from './components/ChatView';
import {
  ConfirmCalendarModal,
  type PendingCalendarAction,
} from './components/ConfirmCalendarModal';

// Code-split heavy studio, guided creator, inspector drawer, voice call, and import/export views
const PortraitStudio = lazy(() =>
  import('./components/PortraitStudioModal').then((m) => ({ default: m.AvatarStudioModal }))
);
const GuidedSoulCreator = lazy(() =>
  import('./components/SoulEditorModal').then((m) => ({ default: m.SoulEditorModal }))
);
const SoulInspectorDrawer = lazy(() =>
  import('./components/MemoryDrawer').then((m) => ({ default: m.MemoryDrawer }))
);
const MemoryHubSidebar = lazy(() =>
  import('./components/MemoryHubSidebar').then((m) => ({ default: m.MemoryHubSidebar }))
);
const VoiceCallModal = lazy(() =>
  import('./components/CallModal').then((m) => ({ default: m.CallModal }))
);
const SoulsRosterView = lazy(() =>
  import('./components/SoulsRosterView').then((m) => ({ default: m.SoulsRosterView }))
);
const StudioSettingsView = lazy(() =>
  import('./components/StudioSettingsView').then((m) => ({ default: m.StudioSettingsView }))
);
const GroupCreateModal = lazy(() =>
  import('./components/GroupCreateModal').then((m) => ({ default: m.GroupCreateModal }))
);
const CommunityHubModal = lazy(() =>
  import('./components/CommunityHubModal').then((m) => ({ default: m.CommunityHubModal }))
);
const InviteRoomView = lazy(() =>
  import('./components/InviteRoomView').then((m) => ({ default: m.InviteRoomView }))
);
const VoiceLabModal = lazy(() =>
  import('./components/VoiceLabModal').then((m) => ({ default: m.VoiceLabModal }))
);
const ConnectedAccountsModal = lazy(() =>
  import('./components/ConnectedAccountsModal').then((m) => ({
    default: m.ConnectedAccountsModal,
  }))
);
const InspectRawContextModal = lazy(() =>
  import('./components/InspectRawContextModal').then((m) => ({
    default: m.InspectRawContextModal,
  }))
);
const ShortcutsCheatSheetModal = lazy(() =>
  import('./components/StudioUtilityModals').then((m) => ({
    default: m.ShortcutsCheatSheetModal,
  }))
);
const SystemSettingsModal = lazy(() =>
  import('./components/StudioUtilityModals').then((m) => ({
    default: m.SystemSettingsModal,
  }))
);

type WorkspaceTab = 'chat' | 'souls' | 'memory' | 'studio';

export default function App() {
  const {
    user,
    profile,
    isConfigured,
    authNotice,
    clearAuthNotice,
    configModalOpen,
    setConfigModalOpen,
    setAuthModalOpen,
  } = useAuth();

  const {
    state,
    activeSoul,
    activeGroup,
    activePersona,
    cloudSync,
    hasOlderMessages,
    isLoadingOlderMessages,
    loadOlderMessages,
    retryCloudSync,
    selectSoul,
    selectGroup,
    saveSoul,
    updateSoulPatch,
    updateSoulPermissions,
    deleteSoul,
    appendMessage,
    updateMessageVariant,
    deleteMessage,
    createBranchFromMessage,
    switchToBranch,
    rewindToMessage,
    resetThread,
    clearGroupMessages,
    addMemories,
    toggleMemoryPin,
    deleteMemory,
    clearSoulMemories,
    updateMindMap,
    resetMindMap,
    addDiaryEntry,
    deleteDiaryEntry,
    addJournal,
    toggleJournalPinned,
    deleteJournal,
    addCalendarEvent,
    deleteCalendarEvent,
    upsertGoogleCalendarEvents,
    applyPostTurnExtraction,
    replaceEntireState,
    createGroupRoom,
    updateGroupRoom,
    deleteGroupRoom,
    selectPersona,
    addPersona,
    updatePersona,
    deletePersona,
    addShortcut,
    deleteShortcut,
    updateSettings,
    updateIcsConfig,
    updateGitHubConfig,
    addLocalNote,
    deleteLocalNote,
    updateWebhookConfig,
    importSoulWithExtras,
    graduateMemories,
  } = useSoulEngineStore(user?.id, {
    profile,
    isSupabaseConfigured: isConfigured,
  });

  const isOnline = useOnlineStatus();
  const { isInstallable, isInstalled, isAndroid, isIOS, isInAppBrowser, install } =
    usePWAInstall();
  const [installGuideOpen, setInstallGuideOpen] = useState(false);

  const [workspaceTab, setWorkspaceTab] = useState<WorkspaceTab>('chat');
  const [connectedAccountsOpen, setConnectedAccountsOpen] = useState(false);
  const [inspectContextSoul, setInspectContextSoul] = useState<Soul | null>(null);
  const [editorState, setEditorState] = useState<{ open: boolean; soul: Soul | null }>({
    open: false,
    soul: null,
  });
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [communityOpen, setCommunityOpen] = useState(false);
  const [voiceLabOpen, setVoiceLabOpen] = useState(false);
  const [avatarStudioOpen, setAvatarStudioOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [systemSettingsOpen, setSystemSettingsOpen] = useState(false);

  const handleInstallClick = useCallback(async () => {
    if (isInstallable) {
      const accepted = await install();
      if (accepted) return;
    }
    setInstallGuideOpen(true);
  }, [install, isInstallable]);

  const [inviteRoomState, setInviteRoomState] = useState<{ open: boolean; code: string }>({
    open: false,
    code: '',
  });
  const [callOpen, setCallOpen] = useState(false);
  const [mobileInspectorOpen, setMobileInspectorOpen] = useState(false);
  const [railExpanded, setRailExpanded] = useState<boolean>(() => {
    try {
      return localStorage.getItem('soul_engine_rail_expanded') === 'true';
    } catch {
      return false;
    }
  });
  const [isConsolidating, setIsConsolidating] = useState(false);
  const [isGeneratingDiary, setIsGeneratingDiary] = useState(false);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);

  useEffect(() => {
    try {
      localStorage.setItem('soul_engine_rail_expanded', String(railExpanded));
    } catch {
      // ignore storage quota errors
    }
  }, [railExpanded]);

  // Google Calendar OAuth state
  const [calendarUserEmail, setCalendarUserEmail] = useState<string | null>(null);
  const [isSyncingCalendar, setIsSyncingCalendar] = useState(false);
  const [pendingCalendarAction, setPendingCalendarAction] = useState<PendingCalendarAction | null>(
    null
  );
  const [calendarBusy, setCalendarBusy] = useState(false);

  const toastTimerRef = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setStatusNotice(msg);
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      toastTimerRef.current = null;
      setStatusNotice(null);
    }, 4500);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const openSoulFromNotification = useCallback(
    (soulId: string) => {
      if (!soulId) return;
      selectSoul(soulId);
      setWorkspaceTab('chat');
    },
    [selectSoul]
  );

  useEffect(() => {
    const unsub = subscribeCalendarAuth((user) => {
      setCalendarUserEmail(user?.email || null);
    });
    return unsub;
  }, []);

  useEffect(() => {
    let wasNeedingReconnect = false;
    const unsub = subscribeOAuthState((oauth) => {
      if (oauth.needsReconnect && !wasNeedingReconnect) {
        wasNeedingReconnect = true;
        showToast('Google Workspace session expired or was revoked. Open Connected Accounts to reconnect.');
      } else if (!oauth.needsReconnect) {
        wasNeedingReconnect = false;
      }
    });
    return unsub;
  }, [showToast]);

  // Support joining invite rooms (?room=CODE) and deep-linking from PWA notifications (?soulId=ID)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const code = params.get('room');
    if (code) {
      setInviteRoomState({ open: true, code: code.toUpperCase() });
    }
    const targetSoulId = params.get('soulId');
    if (targetSoulId) {
      openSoulFromNotification(targetSoulId);
    }
  }, [openSoulFromNotification]);

  // Listen for Service Worker notification clicks
  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    const handleSwMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; soulId?: string } | null;
      if (data?.type === 'OPEN_SOUL_THREAD' && data.soulId) {
        openSoulFromNotification(data.soulId);
      }
    };
    navigator.serviceWorker.addEventListener('message', handleSwMessage);
    return () => {
      navigator.serviceWorker.removeEventListener('message', handleSwMessage);
    };
  }, [openSoulFromNotification]);

  useEffect(() => {
    if (authNotice) {
      showToast(authNotice);
      clearAuthNotice();
    }
  }, [authNotice, clearAuthNotice, showToast]);

  useEffect(() => {
    if (
      user &&
      state.settings.notificationsEnabled &&
      getNotificationPermissionState() === 'granted'
    ) {
      void registerPushSubscription();
    }
  }, [user, state.settings.notificationsEnabled]);

  const activeMessages = activeGroup
    ? activeGroup.messages
    : activeSoul
      ? state.threads[activeSoul.id] || []
      : [];

  // Show sidebars ONLY in Balanced mode inside desktop Chat workspace
  const showSidePanels =
    workspaceTab === 'chat' && state.settings.displayPreset === 'balanced';

  const handleOpenVoiceCall = useCallback(() => {
    voiceNoteAudio.stop();
    setMobileInspectorOpen(false);
    setCallOpen(true);
  }, []);

  const handleConsolidateForSoul = async (soul: Soul, recentMessages: ChatMessage[]) => {
    if (isConsolidating || recentMessages.length < 2) return;
    setIsConsolidating(true);
    try {
      const transcript = recentMessages
        .slice(-12)
        .map(
          (m) =>
            `${m.role === 'user' ? activePersona.name : soul.name}: ${getActiveMessageText(m)}`
        )
        .join('\n');
      const soulMems = state.memories.filter((m) => m.soulId === soul.id);
      const existing = soulMems.map((m) => m.summary);
      const mediumToCascade = soulMems
        .filter((m) => m.tier === 'medium')
        .map((m) => m.summary);

      const result = await consolidateSoulMemories({
        soulName: soul.name,
        userName: activePersona.name,
        recentTranscript: transcript,
        existingMemories: existing,
        mediumMemoriesToCascade: mediumToCascade,
        currentMindMap: soul.mindMap,
        currentLearnedContext: soul.learnedContext,
      });

      const newItems = (result.memories || []).filter((m) => m.summary?.trim());
      const itemsToStore: Array<Omit<typeof state.memories[number], 'id' | 'createdAt'>> = [];

      if (newItems.length > 0) {
        let vectors: number[][] = [];
        try {
          vectors = await embedTexts(newItems.map((i) => i.summary), undefined, state.settings.embeddingModel);
        } catch {
          // lexical matching remains active
        }
        newItems.forEach((item, idx) => {
          itemsToStore.push({
            soulId: soul.id,
            summary: item.summary.trim(),
            category: item.category || 'episode',
            tier: item.tier === 'medium' ? 'medium' : 'long',
            importance: item.importance || 2,
            pinned: item.importance === 3,
            embedding: vectors[idx],
          });
        });
      }

      if (result.cascadedSummary?.trim()) {
        itemsToStore.push({
          soulId: soul.id,
          summary: result.cascadedSummary.trim(),
          category: 'episode',
          tier: 'cascaded',
          importance: 3,
          pinned: true,
        });
      }

      if (itemsToStore.length > 0) {
        addMemories(itemsToStore);
      }
      if (result.learnedContext) {
        updateSoulPatch(soul.id, { learnedContext: result.learnedContext });
      }
      if (result.mindMapPatch) {
        updateMindMap(soul.id, result.mindMapPatch);
      }

      showToast(`Updated memory stream & 6-layer Mind Map for ${soul.name}.`);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        showToast((err as Error).message);
      }
    } finally {
      setIsConsolidating(false);
    }
  };

  const handleGenerateDiaryForSoul = async (soul: Soul) => {
    if (isGeneratingDiary) return;
    setIsGeneratingDiary(true);
    try {
      const thread = state.threads[soul.id] || [];
      const recentTranscript = thread
        .slice(-10)
        .map((m) => `${m.role === 'user' ? activePersona.name : soul.name}: ${getActiveMessageText(m)}`)
        .join('\n');
      const res = await generateDailyDiary({
        soulName: soul.name,
        userName: activePersona.name,
        backstory: soul.backstory,
        mindMap: soul.mindMap,
        recentTranscript,
      });
      addDiaryEntry({
        soulId: soul.id,
        dateStr: new Date().toISOString().slice(0, 10),
        title: res.title || 'Daily Notes',
        entry: res.entry || '',
        mood: res.mood || soul.mindMap.emotionalTrajectory,
      });
      showToast(`Saved daily diary entry for ${soul.name}.`);
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setIsGeneratingDiary(false);
    }
  };

  const handleOutreachDispatched = useCallback(
    (soul: Soul, previewText: string, messageId: string) => {
      const permission = getNotificationPermissionState();
      if (
        !shouldDispatchOutreachNotification({
          notificationsEnabled: state.settings.notificationsEnabled,
          permission,
          quietStart: soul.proactive.quietStart,
          quietEnd: soul.proactive.quietEnd,
        })
      ) {
        return;
      }
      void dispatchSoulNotification(
        buildSoulNotificationPayload({ soul, previewText, messageId }),
        openSoulFromNotification
      );
    },
    [state.settings.notificationsEnabled, openSoulFromNotification]
  );

  const handleGoogleSignIn = async () => {
    if (!activeSoul) return;
    try {
      const { user } = await signInGoogleCalendar();
      setCalendarUserEmail(user.email || 'Connected');
      updateSoulPatch(activeSoul.id, {
        proactive: { ...activeSoul.proactive, googleCalendarSync: true },
      });
      const events = await fetchGoogleCalendarEvents(activeSoul.id);
      upsertGoogleCalendarEvents(activeSoul.id, events);
      showToast(`Synced ${events.length} upcoming Google Calendar events.`);
    } catch (err) {
      showToast((err as Error).message);
    }
  };

  const handleGoogleSignOut = async () => {
    await signOutGoogleCalendar();
    setCalendarUserEmail(null);
    showToast('Disconnected Google Calendar.');
  };

  const handleSyncGoogleCalendar = async () => {
    if (!activeSoul) return;
    setIsSyncingCalendar(true);
    try {
      const events = await fetchGoogleCalendarEvents(activeSoul.id);
      upsertGoogleCalendarEvents(activeSoul.id, events);
      showToast(`Synced ${events.length} Google Calendar events.`);
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setIsSyncingCalendar(false);
    }
  };

  const handleConfirmCalendarAction = async () => {
    if (!pendingCalendarAction || !activeSoul) return;
    setCalendarBusy(true);
    try {
      if (pendingCalendarAction.type === 'create') {
        let googleEventId: string | undefined;
        if (pendingCalendarAction.syncToGoogle) {
          const created = await createGoogleCalendarEvent({
            title: pendingCalendarAction.title,
            dateTimeISO: pendingCalendarAction.dateTimeISO,
            notes: pendingCalendarAction.notes || '',
          });
          googleEventId = created.id;
        }
        addCalendarEvent({
          soulId: activeSoul.id,
          title: pendingCalendarAction.title,
          dateTimeISO: pendingCalendarAction.dateTimeISO,
          notes: pendingCalendarAction.notes || '',
          source: googleEventId ? 'google' : 'local',
          googleEventId,
        });
        showToast(
          googleEventId
            ? `Added "${pendingCalendarAction.title}" to Google Calendar.`
            : `Saved "${pendingCalendarAction.title}" to schedule.`
        );
      } else if (pendingCalendarAction.type === 'delete') {
        if (pendingCalendarAction.googleEventId) {
          await deleteGoogleCalendarEvent(pendingCalendarAction.googleEventId);
        }
        if (pendingCalendarAction.eventId) {
          deleteCalendarEvent(pendingCalendarAction.eventId);
        }
        showToast(`Removed "${pendingCalendarAction.title}".`);
      }
      setPendingCalendarAction(null);
    } catch (err) {
      showToast((err as Error).message);
    } finally {
      setCalendarBusy(false);
    }
  };

  return (
    <div className="h-[100dvh] w-full flex flex-col bg-[#F7F9FC] text-[#111318] dark:bg-[#0E0E11] dark:text-[#F2F2F5] overflow-hidden">
      {/* Slim Mobile Top Header with iOS notch safe-area padding */}
      <header className="lg:hidden shrink-0 pt-safe px-safe border-b border-[#E1E6F0] dark:border-[#272730] bg-white/95 backdrop-blur dark:bg-[#121217]">
        <div className="h-11 px-3 flex items-center justify-between gap-2">
          <span className="font-display text-sm font-semibold tracking-tight whitespace-nowrap shrink-0">
            Soul Engine
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {!isInstalled && (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                aria-label="Install Soul Engine on device"
                title="Install App"
                className="h-9 px-2.5 rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#C33B47] transition-colors"
              >
                <Download className="w-3.5 h-3.5 shrink-0" />
                <span>Install</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setConnectedAccountsOpen(true)}
              aria-label="Connected Accounts and Context"
              title="Connected Accounts & Context"
              className="h-9 w-9 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#18181B] flex items-center justify-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]"
            >
              <ShieldCheck className="w-4 h-4" />
            </button>
            <UserProfileMenu
              cloudSync={cloudSync}
              onRetryCloudSync={() => void retryCloudSync()}
              onOpenConnectedAccounts={() => setConnectedAccountsOpen(true)}
              align="right"
            />
          </div>
        </div>
      </header>

      {/* Main Four-Zone Collapsible Workspace */}
      <div className="flex-1 min-h-0 flex overflow-hidden">
        {/* 1. Far-Left Collapsible Navigation Rail (Icon-only or Expanded with Labels) */}
        <nav
          aria-label="Global Studio Rail"
          className={`hidden lg:flex flex-col justify-between shrink-0 py-3 border-r border-[#E1E6F0] dark:border-[#272730] bg-[#ECEFF6] dark:bg-[#121217] transition-[width] duration-200 ease-out ${
            railExpanded ? 'w-60 px-3 items-stretch' : 'w-14 px-2 items-center'
          }`}
        >
          <div className={`flex flex-col gap-1.5 ${railExpanded ? 'items-stretch' : 'items-center'}`}>
            <div
              className={`flex items-center ${
                railExpanded ? 'justify-between px-1 mb-1' : 'justify-center mb-0.5'
              }`}
            >
              {railExpanded && (
                <span className="font-display text-sm font-semibold tracking-tight text-[#111318] dark:text-[#F2F2F5] truncate">
                  Soul Engine
                </span>
              )}
              <button
                type="button"
                onClick={() => setRailExpanded((prev) => !prev)}
                aria-expanded={railExpanded}
                aria-label={railExpanded ? 'Collapse navigation sidebar' : 'Expand navigation sidebar'}
                title={railExpanded ? 'Collapse sidebar' : 'Open sidebar with labels'}
                className="h-9 w-9 rounded-xl flex items-center justify-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors shrink-0"
              >
                {railExpanded ? (
                  <PanelLeftClose className="w-4 h-4" />
                ) : (
                  <PanelLeftOpen className="w-4 h-4" />
                )}
              </button>
            </div>

            <UserProfileMenu
              compact={!railExpanded}
              fullWidth={railExpanded}
              align="left"
              cloudSync={cloudSync}
              onRetryCloudSync={() => void retryCloudSync()}
              onOpenConnectedAccounts={() => setConnectedAccountsOpen(true)}
              className={`mb-0.5 ${railExpanded ? 'w-full' : ''}`}
            />

            <div
              className={`h-px bg-[#D9E0EC] dark:bg-[#272730] my-0.5 ${
                railExpanded ? 'w-full' : 'w-6'
              }`}
            />

            <button
              type="button"
              onClick={() => {
                if (activeGroup && activeSoul) selectSoul(activeSoul.id);
                setWorkspaceTab('chat');
              }}
              title="1-on-1 Soul Chats"
              aria-label="1-on-1 Soul Chats"
              className={`h-10 rounded-xl flex items-center transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              } ${
                workspaceTab === 'chat' && !activeGroup
                  ? 'bg-[#D94A56] text-white shadow-sm'
                  : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
              }`}
            >
              <MessageCircle className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Soul Chats</span>}
            </button>

            <button
              type="button"
              onClick={() => setConnectedAccountsOpen(true)}
              title="Connected Accounts & Context (GIS OAuth)"
              aria-label="Connected Accounts & Context (GIS OAuth)"
              className={`h-10 rounded-xl flex items-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              }`}
            >
              <ShieldCheck className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Connected Accounts</span>}
            </button>

            <button
              type="button"
              onClick={() => setInviteRoomState({ open: true, code: '' })}
              title="Invite-Only Multi-User Rooms"
              aria-label="Invite-Only Multi-User Rooms"
              className={`h-10 rounded-xl flex items-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              }`}
            >
              <Link2 className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Invite Rooms</span>}
            </button>

            <div
              className={`h-px bg-[#D9E0EC] dark:bg-[#272730] my-1 ${
                railExpanded ? 'w-full' : 'w-6'
              }`}
            />

            <button
              type="button"
              onClick={() => setAvatarStudioOpen(true)}
              title="2.5D Living Portrait Studio"
              aria-label="2.5D Living Portrait Studio"
              className={`h-10 rounded-xl flex items-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              }`}
            >
              <Sparkles className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Portrait Studio</span>}
            </button>

            <button
              type="button"
              onClick={() => setWorkspaceTab(workspaceTab === 'studio' ? 'chat' : 'studio')}
              title="Multi-Persona Profile Switcher"
              aria-label="Multi-Persona Profile Switcher"
              className={`h-10 rounded-xl flex items-center transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              } ${
                workspaceTab === 'studio'
                  ? 'bg-[#D94A56] text-white shadow-sm'
                  : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5'
              }`}
            >
              <UserCheck className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Personas &amp; Studio</span>}
            </button>

            <button
              type="button"
              onClick={() => setVoiceLabOpen(true)}
              title="Global Voice Lab (Design & Cloning)"
              aria-label="Global Voice Lab"
              className={`h-10 rounded-xl flex items-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              }`}
            >
              <AudioLines className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Voice Lab</span>}
            </button>

            <button
              type="button"
              onClick={() => setEditorState({ open: true, soul: null })}
              title="Manual Soul Studio"
              aria-label="Create New Soul"
              className={`h-10 rounded-xl border border-dashed border-[#D94A56]/55 bg-white/70 dark:bg-transparent text-[#D94A56] flex items-center hover:bg-[#D94A56]/15 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-semibold' : 'w-10 justify-center'
              }`}
            >
              <Plus className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">New Soul</span>}
            </button>
          </div>

          <div className={`flex flex-col gap-1.5 ${railExpanded ? 'items-stretch' : 'items-center'}`}>
            {!isInstalled && (
              <button
                type="button"
                onClick={() => void handleInstallClick()}
                title="Install Soul Engine App"
                aria-label="Install Soul Engine App"
                className={`h-10 rounded-xl flex items-center text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                  railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
                }`}
              >
                <Download className="w-4 h-4 shrink-0" />
                {railExpanded && <span className="truncate whitespace-nowrap">Install App</span>}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              title="Slash Commands & Keyboard Shortcuts"
              aria-label="Slash Commands & Keyboard Shortcuts"
              className={`h-10 rounded-xl flex items-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              }`}
            >
              <Command className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Shortcuts</span>}
            </button>
            <button
              type="button"
              onClick={() => setSystemSettingsOpen(true)}
              title="Engine Settings & Database Backup"
              aria-label="Engine Settings & Database Backup"
              className={`h-10 rounded-xl flex items-center text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5 transition-colors ${
                railExpanded ? 'w-full px-3 gap-3 justify-start text-[13px] font-medium' : 'w-10 justify-center'
              }`}
            >
              <Settings className="w-4 h-4 shrink-0" />
              {railExpanded && <span className="truncate whitespace-nowrap">Engine Settings</span>}
            </button>
          </div>
        </nav>

        {/* 2. Left Sidebar — Control Center (Collapses completely in Focused & Immersive) */}
        {showSidePanels && (
          <ControlCenterSidebar
            souls={state.souls}
            activeSoul={activeSoul}
            groups={state.groups}
            activeGroup={activeGroup}
            messages={activeMessages}
            journals={state.journals}
            diaries={state.diaries}
            calendarEvents={state.calendarEvents}
            calendarUserEmail={calendarUserEmail}
            isSyncingCalendar={isSyncingCalendar}
            isGeneratingDiary={isGeneratingDiary}
            onSelectSoul={(id) => {
              selectSoul(id);
              setWorkspaceTab('chat');
            }}
            onSelectGroup={(id) => {
              selectGroup(id);
              setWorkspaceTab('chat');
            }}
            onCreateSoul={() => setEditorState({ open: true, soul: null })}
            onCreateGroup={() => setGroupModalOpen(true)}
            onUpdateSoulPatch={updateSoulPatch}
            onUpdateGroupRoom={updateGroupRoom}
            onAddJournal={addJournal}
            onToggleJournalPin={toggleJournalPinned}
            onDeleteJournal={deleteJournal}
            onGenerateDiaryNow={() => {
              if (activeSoul) void handleGenerateDiaryForSoul(activeSoul);
            }}
            onGoogleSignIn={handleGoogleSignIn}
            onGoogleSignOut={handleGoogleSignOut}
            onSyncGoogleCalendar={handleSyncGoogleCalendar}
            onRequestCalendarAction={setPendingCalendarAction}
          />
        )}

        {/* 3. Center Stage — The Chat */}
        <main className="flex-1 min-w-0 h-full overflow-hidden flex flex-col">
          {workspaceTab === 'chat' && (
            <ChatView
              activeSoul={activeSoul}
              activeGroup={activeGroup}
              souls={state.souls}
              messages={activeMessages}
              hasOlderMessages={!activeGroup && hasOlderMessages}
              isLoadingOlderMessages={!activeGroup && isLoadingOlderMessages}
              onLoadOlderMessages={
                !activeGroup && activeSoul
                  ? () => void loadOlderMessages(activeSoul.id)
                  : undefined
              }
              branches={state.branches}
              memories={state.memories}
              journals={state.journals}
              calendarEvents={state.calendarEvents}
              persona={activePersona}
              shortcuts={state.shortcuts}
              settings={state.settings}
              personalContext={state.personalContext}
              onAppendMessage={appendMessage}
              onUpdateMessage={updateMessageVariant}
              onDeleteMessage={deleteMessage}
              onCreateBranch={createBranchFromMessage}
              onSwitchBranch={switchToBranch}
              onRewindToMessage={rewindToMessage}
              onResetThread={resetThread}
              onClearGroupMessages={clearGroupMessages}
              onUpdateSoulPatch={updateSoulPatch}
              onUpdateGroupRoom={updateGroupRoom}
              onUpdateSettings={updateSettings}
              onOpenSoulEditor={(soul) => setEditorState({ open: true, soul })}
              onOpenInspectContext={(soul) => setInspectContextSoul(soul)}
              onCreateNewSoul={() => setEditorState({ open: true, soul: null })}
              onOpenCommunity={() => setCommunityOpen(true)}
              onOpenCall={handleOpenVoiceCall}
              onToggleInspector={() => setMobileInspectorOpen(true)}
              onAutoConsolidate={handleConsolidateForSoul}
              onApplyPostTurnExtraction={applyPostTurnExtraction}
              onOutreachDispatched={handleOutreachDispatched}
            />
          )}

          {workspaceTab === 'souls' && (
            <Suspense fallback={<DarkSuspenseFallback variant="panel" label="Loading Souls Roster…" />}>
              <SoulsRosterView
                souls={state.souls}
                groups={state.groups}
                journals={state.journals}
                memories={state.memories}
                diaries={state.diaries}
                calendarEvents={state.calendarEvents}
                onSelectSoul={(id) => {
                  selectSoul(id);
                  setWorkspaceTab('chat');
                }}
                onSelectGroup={(id) => {
                  selectGroup(id);
                  setWorkspaceTab('chat');
                }}
                onCreateSoul={() => setEditorState({ open: true, soul: null })}
                onEditSoul={(soul) => setEditorState({ open: true, soul })}
                onDeleteSoul={(soulId) => {
                  deleteSoul(soulId);
                  showToast('Soul deleted.');
                }}
                onImportSoul={(payload) => {
                  importSoulWithExtras(payload);
                  setWorkspaceTab('chat');
                }}
                onCreateGroup={() => setGroupModalOpen(true)}
                onDeleteGroup={deleteGroupRoom}
                onOpenCommunity={() => setCommunityOpen(true)}
                onOpenInviteRoom={() => setInviteRoomState({ open: true, code: '' })}
              />
            </Suspense>
          )}

          {workspaceTab === 'memory' && (
            activeSoul ? (
              <Suspense
                fallback={
                  <DarkSuspenseFallback variant="panel" label="Loading Soul Inspector…" />
                }
              >
                <SoulInspectorDrawer
                  soul={activeSoul}
                  messages={state.threads[activeSoul.id] || []}
                  memories={state.memories}
                  diaries={state.diaries}
                  journals={state.journals}
                  calendarEvents={state.calendarEvents}
                  isConsolidating={isConsolidating}
                  isGeneratingDiary={isGeneratingDiary}
                  onConsolidateNow={() =>
                    void handleConsolidateForSoul(activeSoul, state.threads[activeSoul.id] || [])
                  }
                  onResetMindMap={() => {
                    resetMindMap(activeSoul.id);
                    showToast(`Reset Mind Map for ${activeSoul.name}.`);
                  }}
                  onClearMemories={() => {
                    clearSoulMemories(activeSoul.id);
                    showToast(`Cleared memories for ${activeSoul.name}.`);
                  }}
                  onGenerateDiaryNow={() => void handleGenerateDiaryForSoul(activeSoul)}
                  onAddDiary={addDiaryEntry}
                  onDeleteDiary={deleteDiaryEntry}
                  onAddMemory={(item) => addMemories([item])}
                  onToggleMemoryPin={toggleMemoryPin}
                  onDeleteMemory={deleteMemory}
                  onAddJournal={addJournal}
                  onToggleJournalPin={toggleJournalPinned}
                  onDeleteJournal={deleteJournal}
                  onAddCalendarEvent={addCalendarEvent}
                  onDeleteCalendarEvent={deleteCalendarEvent}
                  onUpdateSoulPatch={updateSoulPatch}
                />
              </Suspense>
            ) : (
              <div className="flex-1 flex flex-col items-center justify-center p-6 text-center space-y-3">
                <Brain className="w-10 h-10 text-[#D94A56]/70" />
                <div className="font-display text-lg font-semibold">No Soul Selected</div>
                <p className="text-xs text-[#5F677A] dark:text-[#9898A6] max-w-sm">
                  Create a Soul first to view its 6-layer Mind Map, long-term memories, diary entries, and lorebooks.
                </p>
                <button
                  type="button"
                  onClick={() => setEditorState({ open: true, soul: null })}
                  className="px-4 py-2.5 rounded-xl bg-[#D94A56] text-white text-xs font-semibold"
                >
                  Create a Soul
                </button>
              </div>
            )
          )}

          {workspaceTab === 'studio' && (
            <Suspense
              fallback={<DarkSuspenseFallback variant="panel" label="Loading Studio Settings…" />}
            >
              <StudioSettingsView
                personas={state.personas}
                activePersona={activePersona}
                shortcuts={state.shortcuts}
                settings={state.settings}
                activeSoul={activeSoul}
                cloudSync={cloudSync}
                onRetryCloudSync={() => void retryCloudSync()}
                onSelectPersona={selectPersona}
                onAddPersona={addPersona}
                onUpdatePersona={updatePersona}
                onDeletePersona={deletePersona}
                onAddShortcut={addShortcut}
                onDeleteShortcut={deleteShortcut}
                onUpdateSettings={updateSettings}
                onOpenSoulFromNotification={openSoulFromNotification}
                onOpenConnectedAccounts={() => setConnectedAccountsOpen(true)}
              />
            </Suspense>
          )}
        </main>

        {/* 4. Right Sidebar — Soul Inspector & Mind Map Hub */}
        {showSidePanels && (
          <aside className="hidden lg:block w-84 shrink-0 border-l border-[#E1E6F0] dark:border-[#272730]">
            <Suspense
              fallback={<DarkSuspenseFallback variant="sidebar" label="Loading Soul Inspector…" />}
            >
              <MemoryHubSidebar
                soul={activeSoul}
                messages={activeMessages}
                memories={state.memories}
                journals={state.journals}
                personas={state.personas}
                activePersona={activePersona}
                isConsolidating={isConsolidating}
                onConsolidateNow={() => {
                  if (activeSoul) {
                    void handleConsolidateForSoul(activeSoul, state.threads[activeSoul.id] || []);
                  }
                }}
                onResetMindMap={(soulId) => {
                  resetMindMap(soulId);
                  showToast('Mind Map reset.');
                }}
                onAddMemory={(item) => addMemories([item])}
                onToggleMemoryPin={toggleMemoryPin}
                onDeleteMemory={deleteMemory}
                onGraduateMemories={(sId, mIds) => {
                  const res = graduateMemories(sId, mIds);
                  if (res && res.graduatedMemoryIds.length > 0) {
                    showToast(`Graduated ${res.graduatedMemoryIds.length} memories into ${res.newJournals.length} keyword Lorebooks.`);
                  } else {
                    showToast('No eligible settled memories (>7 days) found for graduation.');
                  }
                }}
                onUpdateSoulPatch={updateSoulPatch}
                onUpdateSoulPermissions={updateSoulPermissions}
                onInspectRawContext={(soul) => setInspectContextSoul(soul)}
                onSelectPersona={selectPersona}
                onOpenAvatarStudio={() => setAvatarStudioOpen(true)}
                onOpenCall={handleOpenVoiceCall}
                onOpenSoulEditor={(soul) => setEditorState({ open: true, soul })}
              />
            </Suspense>
          </aside>
        )}
      </div>

      {/* Mobile Bottom Tab Bar with iOS home-indicator safe area */}
      <nav
        aria-label="Mobile Navigation"
        className="lg:hidden shrink-0 pb-safe px-safe border-t border-[#E1E6F0] dark:border-[#272730] bg-white/95 backdrop-blur dark:bg-[#16161B]"
      >
        <div className="h-14 grid grid-cols-4 items-center">
          {(
            [
              ['chat', 'Chats', MessageCircle],
              ['souls', 'Souls', Users],
              ['memory', 'Memory', Brain],
              ['studio', 'Studio', Settings],
            ] as const
          ).map(([key, label, Icon]) => {
            const active = workspaceTab === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setWorkspaceTab(key)}
                className={`h-full min-h-[44px] flex flex-col items-center justify-center gap-0.5 transition-colors ${
                  active ? 'text-[#D94A56]' : 'text-[#5F677A] dark:text-[#9898A6]'
                }`}
              >
                <Icon className="w-5 h-5" />
                <span className="text-[10px] font-semibold tracking-tight">{label}</span>
              </button>
            );
          })}
        </div>
      </nav>

      {/* Mobile Inspector Sheet */}
      {mobileInspectorOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Soul Inspector and Mind Map"
          className="lg:hidden fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/70 backdrop-blur-sm flex items-end"
        >
          <div className="w-full h-[85dvh] rounded-t-3xl overflow-hidden bg-[#F7F9FC] dark:bg-[#16161B] border-t border-[#E1E6F0] dark:border-[#272730]">
            <Suspense
              fallback={<DarkSuspenseFallback variant="sidebar" label="Loading Soul Inspector…" />}
            >
              <MemoryHubSidebar
                soul={activeSoul}
                messages={activeMessages}
                memories={state.memories}
                journals={state.journals}
                personas={state.personas}
                activePersona={activePersona}
                isConsolidating={isConsolidating}
                onConsolidateNow={() => {
                  if (activeSoul) {
                    void handleConsolidateForSoul(activeSoul, state.threads[activeSoul.id] || []);
                  }
                }}
                onResetMindMap={(soulId) => {
                  resetMindMap(soulId);
                  showToast('Mind Map reset.');
                }}
                onAddMemory={(item) => addMemories([item])}
                onToggleMemoryPin={toggleMemoryPin}
                onDeleteMemory={deleteMemory}
                onGraduateMemories={(sId, mIds) => {
                  const res = graduateMemories(sId, mIds);
                  if (res && res.graduatedMemoryIds.length > 0) {
                    showToast(`Graduated ${res.graduatedMemoryIds.length} memories into ${res.newJournals.length} keyword Lorebooks.`);
                  } else {
                    showToast('No eligible settled memories (>7 days) found for graduation.');
                  }
                }}
                onUpdateSoulPatch={updateSoulPatch}
                onUpdateSoulPermissions={updateSoulPermissions}
                onInspectRawContext={(soul) => setInspectContextSoul(soul)}
                onSelectPersona={selectPersona}
                onOpenAvatarStudio={() => {
                  setMobileInspectorOpen(false);
                  setAvatarStudioOpen(true);
                }}
                onOpenCall={handleOpenVoiceCall}
                onOpenSoulEditor={(soul) => {
                  setMobileInspectorOpen(false);
                  setEditorState({ open: true, soul });
                }}
                onCloseMobile={() => setMobileInspectorOpen(false)}
              />
            </Suspense>
          </div>
        </div>
      )}

      {/* Core Studio Drawers & Live Experiences (Lazy-loaded on demand) */}
      {editorState.open && (
        <Suspense
          fallback={<DarkSuspenseFallback variant="modal" label="Opening Soul Studio…" />}
        >
          <GuidedSoulCreator
            initialSoul={editorState.soul}
            journals={state.journals}
            memories={state.memories}
            onSave={(soulInput) => {
              saveSoul(soulInput);
              setWorkspaceTab('chat');
            }}
            onDelete={(soulId) => {
              deleteSoul(soulId);
              showToast('Soul deleted.');
            }}
            onInspectRawContext={(draftSoul) => setInspectContextSoul(draftSoul)}
            onClose={() => setEditorState({ open: false, soul: null })}
          />
        </Suspense>
      )}

      {groupModalOpen && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Loading Group Room…" />}>
          <GroupCreateModal
            souls={state.souls}
            onCreate={(room) => {
              createGroupRoom(room);
              setWorkspaceTab('chat');
            }}
            onClose={() => setGroupModalOpen(false)}
          />
        </Suspense>
      )}

      {callOpen && activeSoul && (
        <Suspense
          fallback={<DarkSuspenseFallback variant="modal" label="Connecting Voice Call…" />}
        >
          <VoiceCallModal
            open={callOpen}
            soul={activeSoul}
            userName={activePersona.name}
            model={state.settings.liveCallModel}
            onClose={() => setCallOpen(false)}
          />
        </Suspense>
      )}

      {communityOpen && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Loading Community Hub…" />}>
          <CommunityHubModal
            open={communityOpen}
            userSouls={state.souls}
            authorName={activePersona.name}
            onImportSoul={(soul) => {
              importSoulWithExtras({ soul });
              setWorkspaceTab('chat');
            }}
            onImportFullCard={(payload) => {
              importSoulWithExtras(payload);
              setWorkspaceTab('chat');
            }}
            onClose={() => setCommunityOpen(false)}
          />
        </Suspense>
      )}

      {inviteRoomState.open && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Loading Invite Room…" />}>
          <InviteRoomView
            open={inviteRoomState.open}
            initialRoomCode={inviteRoomState.code}
            userName={activePersona.name}
            souls={state.souls}
            onClose={() => setInviteRoomState({ open: false, code: '' })}
          />
        </Suspense>
      )}

      {voiceLabOpen && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Opening Voice Lab…" />}>
          <VoiceLabModal
            open={voiceLabOpen}
            souls={state.souls}
            activeSoul={activeSoul}
            onUpdateSoulPatch={updateSoulPatch}
            onClose={() => setVoiceLabOpen(false)}
          />
        </Suspense>
      )}

      {avatarStudioOpen && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Opening Portrait Studio…" />}>
          <PortraitStudio
            open={avatarStudioOpen}
            soul={activeSoul}
            onUpdateSoulPatch={updateSoulPatch}
            onClose={() => setAvatarStudioOpen(false)}
          />
        </Suspense>
      )}

      {shortcutsOpen && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Loading Shortcuts…" />}>
          <ShortcutsCheatSheetModal
            open={shortcutsOpen}
            shortcuts={state.shortcuts}
            onAddShortcut={addShortcut}
            onDeleteShortcut={deleteShortcut}
            onClose={() => setShortcutsOpen(false)}
          />
        </Suspense>
      )}

      {systemSettingsOpen && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Loading Engine Settings…" />}>
          <SystemSettingsModal
            open={systemSettingsOpen}
            state={state}
            activeSoul={activeSoul}
            onUpdateSettings={updateSettings}
            onRestoreBackup={(next) => {
              replaceEntireState(next);
              showToast('Restored full Soul Engine database.');
            }}
            onOpenSoulFromNotification={openSoulFromNotification}
            onClose={() => setSystemSettingsOpen(false)}
          />
        </Suspense>
      )}

      <ConfirmCalendarModal
        action={pendingCalendarAction}
        busy={calendarBusy}
        onConfirm={handleConfirmCalendarAction}
        onCancel={() => setPendingCalendarAction(null)}
      />

      {/* Production Authentication & Google Workspace Modals */}
      <AuthModal />

      <ApiConfigModal
        open={configModalOpen}
        onClose={() => setConfigModalOpen(false)}
      />

      {connectedAccountsOpen && (
        <Suspense
          fallback={<DarkSuspenseFallback variant="modal" label="Loading Connected Accounts…" />}
        >
          <ConnectedAccountsModal
            open={connectedAccountsOpen}
            onClose={() => setConnectedAccountsOpen(false)}
            personalContext={state.personalContext}
            onUpdateIcsConfig={updateIcsConfig}
            onUpdateGitHubConfig={updateGitHubConfig}
            onAddLocalNote={addLocalNote}
            onDeleteLocalNote={deleteLocalNote}
            onUpdateWebhookConfig={updateWebhookConfig}
          />
        </Suspense>
      )}

      {inspectContextSoul && (
        <Suspense fallback={<DarkSuspenseFallback variant="modal" label="Inspecting Raw Context…" />}>
          <InspectRawContextModal
            open={Boolean(inspectContextSoul)}
            soul={inspectContextSoul}
            personalContext={state.personalContext}
            onClose={() => setInspectContextSoul(null)}
            onOpenConnectedAccounts={() => setConnectedAccountsOpen(true)}
          />
        </Suspense>
      )}

      {!isOnline && (
        <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] lg:bottom-4 left-4 z-40 rounded-xl bg-amber-600 text-white px-3.5 py-2 text-xs font-medium flex items-center gap-2 shadow-lg">
          <WifiOff className="w-3.5 h-3.5" />
          Offline Mode — Local Souls & Memories remain accessible.
        </div>
      )}

      <PWAInstallModal
        open={installGuideOpen}
        isInstallable={isInstallable}
        isAndroid={isAndroid}
        isIOS={isIOS}
        isInAppBrowser={isInAppBrowser}
        onInstallNative={install}
        onClose={() => setInstallGuideOpen(false)}
      />

      {statusNotice && (
        <div className="fixed bottom-[calc(4.25rem+env(safe-area-inset-bottom,0px))] lg:bottom-4 right-4 z-40 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] px-4 py-2.5 text-xs font-medium shadow-xl">
          {statusNotice}
        </div>
      )}
    </div>
  );
}
