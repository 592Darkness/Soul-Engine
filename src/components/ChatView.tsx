import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Calendar,
  CheckCheck,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Code2,
  Edit3,
  ExternalLink,
  FileText,
  GitBranch,
  Globe,
  ImagePlus,
  Layers,
  Loader2,
  Mic,
  MicOff,
  MoreVertical,
  PanelRightOpen,
  Paperclip,
  Phone,
  Pin,
  Plus,
  RefreshCw,
  Reply,
  RotateCcw,
  Send,
  Sliders,
  Smile,
  Sparkles,
  Square,
  Trash2,
  Volume2,
  X,
} from 'lucide-react';
import { VoiceNotePlayer } from './VoiceNotePlayer';
import { voiceNoteAudio } from '../utils/voiceNoteAudio';
import {
  extractVoiceNoteDirective,
  getVoiceNoteFrequencyProbability,
  isExplicitVoiceNoteRequest,
  normalizeVoiceNoteFrequency,
  stripLeadingTimestampBracket,
  stripStreamingVoiceNoteMarker,
  stripVoiceNoteTags,
} from '../utils/voiceNoteTriggers';
import type {
  AppSettings,
  CalendarEvent,
  ChatAttachment,
  ChatBranch,
  ChatMessage,
  ChatShortcut,
  DiaryEntry,
  DisplayPreset,
  GroupRoom,
  JournalEntry,
  MemoryItem,
  PersonalContextHubState,
  ProposedActionPayload,
  Soul,
  SoulActionEvent,
  UserPersona,
} from '../types/soul';
import { tryUploadChatAttachment, tryUploadSoulAsset } from '../services/supabaseStorageService';
import {
  ACCEPTED_CHAT_ATTACHMENT_TYPES,
  MAX_CHAT_ATTACHMENTS_PER_MESSAGE,
  formatAttachmentSize,
  processSingleChatAttachment,
  type PendingChatAttachment,
} from '../utils/chatAttachments';
import {
  MAX_ACTIVE_NON_PINNED_MEMORIES,
  buildGeminiContents,
  buildSoulSystemInstruction,
  buildTimeAwarenessContext,
  computeMinutesSinceLastUserMessage,
  extractUrls,
  filterActiveCalendarEvents,
  getActiveMessageText,
  inferExpressionFromText,
  isWithinQuietHours,
  matchJournalEntries,
  resolveLocalTimeZone,
  retrieveRelevantMemories,
} from '../utils/memoryEngine';
import {
  compileLiveSoulContext,
  parseActionProposalsFromReply,
  resolveSoulPermissions,
} from '../utils/liveContextCompiler';
import { stripUntrustedExternalData } from '../utils/promptSanitizer';
import {
  completeGoogleTask,
  createGmailDraft,
  createGoogleCalendarEvent,
  createGoogleTask,
  getWorkspaceSnapshot,
  isValidEmailAddress,
  sanitizeEmailRecipient,
  sendGmailMessage,
} from '../services/workspaceContextService';
import {
  MAX_AUTONOMOUS_TURNS_PER_SOUL,
  canSoulSpeakAutonomously,
  countAutonomousTurnsSinceUser,
  getEligibleAutonomousSouls,
  pickNextRoundRobinSoul,
  resolveDirectTargetSouls,
} from '../utils/groupOrchestrator';
import {
  embedTexts,
  extractPostTurnTracking,
  fetchProactiveThoughtOrOutreach,
  fetchSoulReaction,
  fetchUrlPreview,
  generateFreeAiPortrait,
  orchestrateGroupTurn,
  streamSoulReply,
  synthesizeVoiceNote,
  transcribeVoiceNote,
  type PostTurnExtractionResult,
  type RetryStatusInfo,
} from '../services/geminiClient';
import { uid } from '../hooks/useSoulEngineStore';
import { resolveSoulPortraitStage } from '../data/starterPortraits';
import {
  uploadChatPhotoToStorage,
  uploadOrCompressPortrait,
  uploadVoiceNoteToStorage,
} from '../utils/assetUpload';
import {
  buildContextualChatPhotoPrompt,
  buildUnanchoredPhotoExcuse,
  detectUserPhotoRequest,
  extractChatPhotoDirective,
  stripChatPhotoTags,
  stripStreamingChatPhotoMarker,
} from '../utils/chatPhotoSynthesis';
import { isVisualAnchorComplete } from '../utils/visualAnchor';
import { ActionProposalCard } from './ActionProposalCard';
import { GmailComposeCard } from './GmailComposeCard';
import { CalendarEventCard } from './CalendarEventCard';
import { TaskChecklistCard } from './TaskChecklistCard';
import { WorkspaceReconnectCard } from './WorkspaceReconnectCard';
import { ConfirmModal } from './ConfirmModal';
import { HelpTip } from './HelpTip';
import { LivingPortraitStage } from './LivingPortraitStage';
import { SoulAvatar } from './SoulAvatar';

interface ChatViewProps {
  activeSoul: Soul | null;
  activeGroup: GroupRoom | null;
  souls: Soul[];
  messages: ChatMessage[];
  hasOlderMessages?: boolean;
  isLoadingOlderMessages?: boolean;
  onLoadOlderMessages?: () => void;
  branches: ChatBranch[];
  memories: MemoryItem[];
  diaries?: DiaryEntry[];
  journals: JournalEntry[];
  calendarEvents: CalendarEvent[];
  persona: UserPersona;
  settings: AppSettings;
  personalContext?: PersonalContextHubState;
  onAppendMessage: (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    message: ChatMessage
  ) => void;
  onUpdateMessage: (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    messageId: string,
    updater: (msg: ChatMessage) => ChatMessage
  ) => void;
  onDeleteMessage: (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    messageId: string
  ) => void;
  onCreateBranch: (soulId: string, messageId: string, title?: string) => void;
  onSwitchBranch: (branchId: string) => void;
  onRewindToMessage: (
    target: { type: 'soul'; soulId: string } | { type: 'group'; groupId: string },
    messageId: string
  ) => void;
  onResetThread: (soulId: string) => void;
  onClearGroupMessages: (groupId: string) => void;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onUpdateGroupRoom: (groupId: string, patch: Partial<GroupRoom>) => void;
  onUpdateSettings: (patch: Partial<AppSettings>) => void;
  onOpenSoulEditor: (soul: Soul) => void;
  onOpenInspectContext?: (soul: Soul) => void;
  onCreateNewSoul: () => void;
  onOpenCommunity?: () => void;
  onOpenCall: () => void;
  onToggleInspector: () => void;
  onAutoConsolidate: (soul: Soul, recentMessages: ChatMessage[]) => void;
  onApplyPostTurnExtraction?: (soulId: string, extraction: PostTurnExtractionResult) => void;
  onOutreachDispatched?: (soul: Soul, previewText: string, messageId: string) => void;
  onActionEventsApplied?: (events: SoulActionEvent[]) => void;
}

const REACTION_CHOICES = ['❤️', '😂', '😮', '🔥', '👍', '🥺'];

export const ChatView: React.FC<ChatViewProps> = ({
  activeSoul,
  activeGroup,
  souls,
  messages,
  hasOlderMessages,
  isLoadingOlderMessages,
  onLoadOlderMessages,
  branches,
  memories,
  diaries = [],
  journals,
  calendarEvents,
  persona,
  settings,
  personalContext,
  onAppendMessage,
  onUpdateMessage,
  onDeleteMessage,
  onCreateBranch,
  onSwitchBranch,
  onResetThread,
  onClearGroupMessages,
  onUpdateSoulPatch,
  onUpdateGroupRoom,
  onUpdateSettings,
  onOpenSoulEditor,
  onOpenInspectContext,
  onCreateNewSoul,
  onOpenCall,
  onToggleInspector,
  onAutoConsolidate,
  onApplyPostTurnExtraction,
  onOutreachDispatched,
  onActionEventsApplied,
}) => {
  const [draft, setDraft] = useState('');
  const [oocMode, setOocMode] = useState(false);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [pendingImageUrl, setPendingImageUrl] = useState<string | null>(null);
  const [pendingAttachments, setPendingAttachments] = useState<PendingChatAttachment[]>([]);
  const [isProcessingAttachment, setIsProcessingAttachment] = useState(false);
  const [isDragOver, setIsDragOver] = useState(false);
  const [lightboxImage, setLightboxImage] = useState<{ src: string; alt: string } | null>(null);
  const [attachOpen, setAttachOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [thoughtBubble, setThoughtBubble] = useState<string | null>(null);

  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [streamingSpeaker, setStreamingSpeaker] = useState<Soul | null>(null);
  const [retryStatus, setRetryStatus] = useState<RetryStatusInfo | null>(null);
  const [queuedCount, setQueuedCount] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [reactPickerMsgId, setReactPickerMsgId] = useState<string | null>(null);
  const [actionMenuMsgId, setActionMenuMsgId] = useState<string | null>(null);
  const [isGeneratingVoiceNote, setIsGeneratingVoiceNote] = useState(false);
  const [isGeneratingChatPhoto, setIsGeneratingChatPhoto] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);

  const abortRef = useRef<AbortController | null>(null);
  const isProcessingRef = useRef(false);
  const pipelineRunIdRef = useRef(0);
  const postTurnRanIdsRef = useRef<Set<string>>(new Set());
  const lastFailedPromptRef = useRef<string | null>(null);
  const latestMessagesRef = useRef<ChatMessage[]>(messages);
  latestMessagesRef.current = messages;
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const longPressTimerRef = useRef<number | null>(null);
  const pointerStartRef = useRef<{ x: number; y: number; msgId: string } | null>(null);
  const suppressNextClickRef = useRef<string | null>(null);
  const pendingTurnQueueRef = useRef<
    Array<{
      targetKey: string;
      text: string;
      replyToId?: string;
      oocDirective?: string;
      attachments?: ChatAttachment[];
    }>
  >([]);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const scrollAnchorRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const prevScrollMetaRef = useRef<{
    targetKey: string | null;
    firstId: string | null;
    lastId: string | null;
    scrollHeight: number;
    scrollTop: number;
  }>({
    targetKey: null,
    firstId: null,
    lastId: null,
    scrollHeight: 0,
    scrollTop: 0,
  });
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const stagePortraitInputRef = useRef<HTMLInputElement | null>(null);
  const menuWrapRef = useRef<HTMLDivElement | null>(null);
  const [uploadingStagePortrait, setUploadingStagePortrait] = useState(false);
  const [expandedCallMsgIds, setExpandedCallMsgIds] = useState<Record<string, boolean>>({});

  const stageInfo = useMemo(() => resolveSoulPortraitStage(activeSoul), [activeSoul]);

  const handleStagePortraitUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !activeSoul) return;
    e.target.value = '';
    setUploadingStagePortrait(true);
    setErrorMsg(null);
    try {
      const result = await uploadOrCompressPortrait(file, { soulId: activeSoul.id });
      onUpdateSoulPatch(activeSoul.id, {
        avatarUrl: result.url,
        avatarConfig: {
          ...activeSoul.avatarConfig,
          portraitUrl: result.url,
        },
      });
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Could not upload portrait image.'
      );
    } finally {
      setUploadingStagePortrait(false);
    }
  };

  const target = useMemo(() => {
    if (activeGroup) return { type: 'group', groupId: activeGroup.id } as const;
    if (activeSoul) return { type: 'soul', soulId: activeSoul.id } as const;
    return null;
  }, [activeGroup, activeSoul]);

  const activeTargetKeyRef = useRef<string | null>(null);
  activeTargetKeyRef.current = target
    ? target.type === 'soul'
      ? `soul:${target.soulId}`
      : `group:${target.groupId}`
    : null;

  const soulsById = useMemo(() => {
    const map: Record<string, Soul> = {};
    for (const s of souls) map[s.id] = s;
    return map;
  }, [souls]);

  const groupSouls = useMemo(() => {
    if (!activeGroup) return [];
    return activeGroup.soulIds.map((id) => soulsById[id]).filter(Boolean);
  }, [activeGroup, soulsById]);

  const soulBranches = useMemo(
    () => (activeGroup || !activeSoul ? [] : branches.filter((b) => b.soulId === activeSoul.id)),
    [branches, activeSoul, activeGroup]
  );

  const mentionSuggestions = useMemo(() => {
    if (!activeGroup || groupSouls.length === 0) return [];
    const match = draft.match(/(?:^|\s)@([^\s]*)$/);
    if (!match) return [];
    const q = match[1].toLowerCase();
    return groupSouls.filter((s) => s.name.toLowerCase().includes(q));
  }, [draft, activeGroup, groupSouls]);

  useLayoutEffect(() => {
    const el = scrollContainerRef.current;
    const currentTargetKey = activeTargetKeyRef.current;
    const firstId = messages[0]?.id ?? null;
    const lastId = messages[messages.length - 1]?.id ?? null;
    const prev = prevScrollMetaRef.current;

    const targetChanged = prev.targetKey !== currentTargetKey;
    const prependedOlder =
      !targetChanged &&
      prev.firstId !== null &&
      firstId !== null &&
      firstId !== prev.firstId &&
      lastId === prev.lastId;

    if (el && prependedOlder) {
      const delta = el.scrollHeight - prev.scrollHeight;
      if (delta > 0) {
        el.scrollTop = prev.scrollTop + delta;
      }
    } else if (targetChanged || lastId !== prev.lastId || streamingText) {
      scrollAnchorRef.current?.scrollIntoView({
        behavior: targetChanged ? 'auto' : 'smooth',
        block: 'end',
      });
    }

    prevScrollMetaRef.current = {
      targetKey: currentTargetKey,
      firstId,
      lastId,
      scrollHeight: el ? el.scrollHeight : 0,
      scrollTop: el ? el.scrollTop : 0,
    };
  }, [messages, streamingText, activeSoul?.id, activeGroup?.id]);

  const lastSoulMessageIndex = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      if (messages[i].role === 'soul') return i;
    }
    return -1;
  }, [messages]);

  const clearLongPressTimer = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
  };

  useEffect(() => {
    pipelineRunIdRef.current += 1;
    abortRef.current?.abort();
    abortRef.current = null;
    isProcessingRef.current = false;
    pendingTurnQueueRef.current = [];
    voiceNoteAudio.stop();
    setIsStreaming(false);
    setStreamingText('');
    setStreamingSpeaker(null);
    setIsGeneratingVoiceNote(false);
    setIsGeneratingChatPhoto(false);
    setQueuedCount(0);
    setRetryStatus(null);
    setErrorMsg(null);
    setEditingId(null);
    setReplyTo(null);
    setActionMenuMsgId(null);
    setThoughtBubble(null);
    setMenuOpen(false);
    setAttachOpen(false);
  }, [activeSoul?.id, activeGroup?.id]);

  useEffect(() => {
    return () => {
      clearLongPressTimer();
      voiceNoteAudio.stop();
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDocClick = (e: MouseEvent) => {
      if (menuWrapRef.current && !menuWrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  useEffect(() => {
    if (!actionMenuMsgId) return;
    const msgIdx = messages.findIndex((m) => m.id === actionMenuMsgId);
    if (msgIdx < 0 || msgIdx <= lastSoulMessageIndex || messages[msgIdx].role !== 'user') {
      setActionMenuMsgId(null);
      return;
    }
    const onDocPointerDown = (e: PointerEvent) => {
      if (actionMenuRef.current && !actionMenuRef.current.contains(e.target as Node)) {
        setActionMenuMsgId(null);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActionMenuMsgId(null);
      }
    };
    document.addEventListener('pointerdown', onDocPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onDocPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [actionMenuMsgId, messages, lastSoulMessageIndex]);

  // Autonomous "Act on its own" proactive scheduler respecting quiet hours + PWA notifications
  useEffect(() => {
    if (
      activeGroup ||
      !activeSoul ||
      !target ||
      !activeSoul.proactive.actOnItsOwn ||
      !activeSoul.proactive.frequencyMinutes
    ) {
      return;
    }

    const ms = Math.max(1, activeSoul.proactive.frequencyMinutes) * 60000;
    const timer = window.setInterval(async () => {
      if (isStreaming) return;
      const now = new Date();
      if (
        isWithinQuietHours(
          activeSoul.proactive.quietStart,
          activeSoul.proactive.quietEnd,
          now,
          settings.timeZone
        )
      ) {
        return;
      }
      // Prevent duplicate ping if a recent message (e.g. from server 24/7 heartbeat via Realtime) arrived within this interval
      const latestMsg = messages[messages.length - 1];
      if (latestMsg && now.getTime() - latestMsg.createdAt < ms * 0.85) {
        return;
      }
      try {
        const recentTranscript = messages
          .slice(-6)
          .map((m) => `${m.role === 'user' ? persona.name || 'User' : activeSoul.name}: ${getActiveMessageText(m)}`)
          .join('\n');
        const permissions = resolveSoulPermissions(activeSoul);
        const workspaceSnapshot = getWorkspaceSnapshot();
        const minutesSinceLastUserMessage = computeMinutesSinceLastUserMessage(messages, now);
        const soulCalendarEvents = calendarEvents.filter((c) => c.soulId === activeSoul.id);

        const timeCtx = buildTimeAwarenessContext({
          lastMessageAt: messages[messages.length - 1]?.createdAt,
          minutesSinceLastUserMessage,
          sleepStart: activeSoul.proactive.sleepStart,
          wakeTime: activeSoul.proactive.wakeTime,
          calendarEvents: soulCalendarEvents,
          workspaceSnapshot,
          permissions,
          timeZone: settings.timeZone,
          now,
        });

        const liveContextResult = compileLiveSoulContext({
          soul: activeSoul,
          workspace: workspaceSnapshot,
          personalContext,
        });
        const outreachQuery =
          activeSoul.proactive.outreachDirective || activeSoul.proactive.directive || recentTranscript;
        const soulMemories = retrieveRelevantMemories(
          memories,
          activeSoul.id,
          outreachQuery,
          undefined,
          MAX_ACTIVE_NON_PINNED_MEMORIES
        );
        const soulJournals = matchJournalEntries(journals, recentTranscript, activeSoul.id);
        const systemInstruction = buildSoulSystemInstruction({
          soul: activeSoul,
          persona,
          settings,
          activeJournals: soulJournals,
          relevantMemories: soulMemories,
          diaries,
          allMemories: memories,
          currentTurnText: outreachQuery,
          calendarEvents: soulCalendarEvents,
          workspaceSnapshot,
          lastMessageAt: messages[messages.length - 1]?.createdAt,
          minutesSinceLastUserMessage,
          isProactiveOutreach: true,
          timeZone: settings.timeZone,
          now,
          liveContextBlock: liveContextResult.promptBlock,
        });

        const roll = Math.random();
        const activeDirective =
          activeSoul.proactive.outreachDirective || activeSoul.proactive.directive;

        const res = await fetchProactiveThoughtOrOutreach({
          soulName: activeSoul.name,
          userName: persona.name,
          mood: activeSoul.mindMap.emotionalTrajectory || 'Calm',
          directive: activeDirective,
          outreachDirective: activeDirective,
          timeSummary: timeCtx.liveTemporalBlock,
          upcomingSchedule: timeCtx.upcomingEventsText,
          sharedNotes: activeSoul.sharedNotes,
          minutesSinceLastUserMessage,
          systemInstruction,
          model: settings.model,
          mode: 'outreach',
          recentTranscript,
        });

        if (res.message) {
          const { isVoiceNote: taggedVoiceNote, cleanText: strippedVoice } =
            extractVoiceNoteDirective(res.message);
          const cleanOutreachMsg = stripChatPhotoTags(strippedVoice);
          if (!cleanOutreachMsg) return;
          const msgId = uid('msg');
          const voiceProb = getVoiceNoteFrequencyProbability(
            normalizeVoiceNoteFrequency(activeSoul.proactive.voiceNoteFrequency, 'occasional')
          );
          let voiceNote: ChatMessage['voiceNote'] | undefined;
          if (
            taggedVoiceNote ||
            res.requestedVoiceNote ||
            (activeSoul.proactive.allowVoiceNotes && voiceProb > 0 && roll < voiceProb)
          ) {
            try {
              const synth = await synthesizeVoiceNote({
                text: cleanOutreachMsg,
                voiceName: activeSoul.voiceName,
                voiceStyle: activeSoul.voiceStyle,
                vocalDelivery: activeSoul.vocalDelivery || activeSoul.voiceStyle,
                clonedVoiceProfile: activeSoul.clonedVoiceProfile,
                voiceLanguage: activeSoul.voiceLanguage,
                model: settings.ttsModel,
                soulId: activeSoul.id,
                messageId: msgId,
              });
              const uploaded = synth.audioUrl
                ? { audioUrl: synth.audioUrl, audioDataUrl: undefined }
                : await uploadVoiceNoteToStorage(
                    synth.audioDataUrl,
                    activeSoul.id,
                    msgId
                  );
              voiceNote = {
                ...(uploaded.audioUrl ? { audioUrl: uploaded.audioUrl } : {}),
                ...(uploaded.audioDataUrl ? { audioDataUrl: uploaded.audioDataUrl } : {}),
                durationSec: synth.durationSec,
                transcript: cleanOutreachMsg,
                voiceName: synth.voiceName,
              };
            } catch {
              // fallback cleanly to text
            }
          }
          onAppendMessage(target, {
            id: msgId,
            role: 'soul',
            speakerSoulId: activeSoul.id,
            variants: [cleanOutreachMsg],
            activeVariantIndex: 0,
            createdAt: Date.now(),
            ...(voiceNote ? { voiceNote } : {}),
          });
          onOutreachDispatched?.(activeSoul, cleanOutreachMsg, msgId);
        }
      } catch {
        // silent background check-in skip on transient error
      }
    }, ms);

    return () => window.clearInterval(timer);
  }, [
    activeGroup,
    activeSoul?.id,
    activeSoul?.proactive.actOnItsOwn,
    activeSoul?.proactive.frequencyMinutes,
    activeSoul?.proactive.quietStart,
    activeSoul?.proactive.quietEnd,
    activeSoul?.proactive.allowVoiceNotes,
    activeSoul?.proactive.voiceNoteFrequency,
    isStreaming,
  ]);

  useEffect(() => {
    return () => {
      voiceNoteAudio.stop();
    };
  }, []);

  // Empty Workspace State (0 Souls & 0 Active Groups)
  if (!activeSoul && !activeGroup) {
    return (
      <div className="flex flex-col items-center justify-center h-full px-6 text-center bg-[#F7F9FC] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5]">
        <div className="max-w-lg space-y-5">
          <div className="mx-auto h-14 w-14 rounded-2xl bg-[#D94A56]/12 border border-[#D94A56]/30 flex items-center justify-center text-[#D94A56]">
            <Sparkles className="w-7 h-7" />
          </div>
          <div className="space-y-2">
            <h1 className="font-display text-2xl font-semibold tracking-tight">
              Welcome to Soul Engine
            </h1>
            <p className="text-sm text-[#5F677A] dark:text-[#9898A6] leading-relaxed">
              Your workspace starts completely clean. Build a fine-tuned Soul from scratch,
              generate from a concept prompt, or import a V2 character card inside Manual Studio.
            </p>
          </div>
          <div className="flex items-center justify-center pt-1">
            <button
              type="button"
              onClick={onCreateNewSoul}
              className="w-full sm:w-auto min-h-[44px] px-5 rounded-xl bg-[#D94A56] text-white text-sm font-semibold whitespace-nowrap flex items-center justify-center gap-2 hover:bg-[#C33B47] transition-colors"
            >
              <Plus className="w-4 h-4 shrink-0" />
              Open Manual Studio
            </button>
          </div>
        </div>
      </div>
    );
  }

  const fallbackSoul = activeSoul || groupSouls[0] || souls[0];

  const cancelActivePipeline = () => {
    pipelineRunIdRef.current += 1;
    pendingTurnQueueRef.current = [];
    setQueuedCount(0);
    setRetryStatus(null);
    setStreamingText('');
    setIsGeneratingVoiceNote(false);
    setIsGeneratingChatPhoto(false);
    isProcessingRef.current = false;
    setIsStreaming(false);
    setStreamingSpeaker(null);
    abortRef.current?.abort();
    abortRef.current = null;
    voiceNoteAudio.stop();
  };

  const generateResponseForSoul = async (
    speaker: Soul,
    historyMessages: ChatMessage[],
    queryHint: string,
    options?: {
      regenerateMessageId?: string;
      oocDirective?: string;
      signal?: AbortSignal;
      keepBusy?: boolean;
      attachments?: ChatAttachment[];
    }
  ): Promise<ChatMessage | null> => {
    if (!target) return null;
    setErrorMsg(null);
    isProcessingRef.current = true;
    setIsStreaming(true);
    setStreamingText('');
    setRetryStatus(null);
    setStreamingSpeaker(speaker);

    const localController = options?.signal ? null : new AbortController();
    const signal = options?.signal || localController!.signal;
    const activeRunId = localController
      ? ++pipelineRunIdRef.current
      : pipelineRunIdRef.current;
    if (localController) {
      abortRef.current = localController;
    }

    try {
      const recentWindowText = [
        queryHint,
        ...historyMessages.slice(-4).map((m) => getActiveMessageText(m)),
      ].join('\n');

      const activeJournals = matchJournalEntries(journals, recentWindowText, speaker.id, 6);
      const urls = extractUrls(recentWindowText);

      let queryEmbedding: number[] | undefined;
      const hasEmbeddings = memories.some(
        (m) => m.soulId === speaker.id && m.embedding && m.embedding.length > 0
      );
      if (hasEmbeddings && queryHint.trim()) {
        try {
          const vecs = await embedTexts([queryHint], signal);
          queryEmbedding = vecs[0];
        } catch {
          // lexical fallback remains active
        }
      }

      const relevantMemories = retrieveRelevantMemories(
        memories,
        speaker.id,
        recentWindowText,
        queryEmbedding,
        MAX_ACTIVE_NON_PINNED_MEMORIES
      );

      const speakerEvents = calendarEvents.filter((c) => c.soulId === speaker.id);
      const lastEntry = historyMessages[historyMessages.length - 1];
      const isJustSentUserTurn =
        !options?.regenerateMessageId &&
        lastEntry?.role === 'user' &&
        Date.now() - lastEntry.createdAt < 15000;
      const previousThreadMsg = isJustSentUserTurn
        ? historyMessages[historyMessages.length - 2]
        : lastEntry;
      const lastMsgAt = previousThreadMsg?.createdAt;
      const workspaceSnapshot = getWorkspaceSnapshot();
      const compiledLive = compileLiveSoulContext({
        soul: speaker,
        workspace: workspaceSnapshot,
        personalContext,
        selectedDriveIds: workspaceSnapshot.drive.selectedIds,
      });

      const explicitVoiceNote =
        !activeGroup && !options?.oocDirective && isExplicitVoiceNoteRequest(queryHint);
      const userAskedForPhoto =
        !activeGroup && !options?.oocDirective && detectUserPhotoRequest(queryHint);
      const timeCtx = buildTimeAwarenessContext({
        lastMessageAt: lastMsgAt,
        sleepStart: speaker.proactive.sleepStart,
        wakeTime: speaker.proactive.wakeTime,
        calendarEvents: speakerEvents,
        workspaceSnapshot,
        permissions: resolveSoulPermissions(speaker),
        timeZone: settings.timeZone,
        now: new Date(),
      });

      const systemInstruction = buildSoulSystemInstruction({
        soul: speaker,
        persona,
        settings,
        activeJournals,
        relevantMemories,
        diaries,
        allMemories: memories,
        currentTurnText: recentWindowText,
        queryEmbedding,
        calendarEvents: speakerEvents,
        workspaceSnapshot,
        lastMessageAt: lastMsgAt,
        oocDirective: options?.oocDirective,
        liveContextBlock: compiledLive.promptBlock,
        explicitVoiceNoteRequest: explicitVoiceNote,
        groupContext: activeGroup
          ? {
              roomTitle: activeGroup.title,
              roomBackstory: activeGroup.backstory,
              roomDirective: activeGroup.directive,
              roomScenario: activeGroup.scenario,
              otherSouls: groupSouls.filter((s) => s.id !== speaker.id),
            }
          : undefined,
      });

      const contents = buildGeminiContents(
        historyMessages,
        speaker.id,
        soulsById,
        settings.contextWindowMessages
      );

      const replyMsgId = options?.regenerateMessageId || uid('msg');

      const {
        text: finalReply,
        sources,
        actionEvents: serverActionEvents,
        voiceNote: serverVoiceNote,
      } = await streamSoulReply({
        model: settings.model,
        visionModel: settings.visionModel,
        thinkingMode: settings.thinkingMode,
        systemInstruction,
        contents:
          contents.length > 0
            ? contents
            : [{ role: 'user', parts: [{ text: queryHint || 'Please inspect the attached file(s).' }] }],
        attachments: options?.attachments,
        webSearchEnabled: activeGroup
          ? settings.webSearchEnabled
          : (speaker.webSearchEnabled ?? settings.webSearchEnabled),
        hasUrls: urls.length > 0,
        soulId: activeGroup ? undefined : speaker.id,
        soulName: speaker.name,
        userName: persona.name.trim() || 'User',
        userMessage: queryHint || (options?.attachments?.length ? 'Please inspect the attached file(s).' : ''),
        replyMessageId: replyMsgId,
        timeZone: resolveLocalTimeZone(),
        skipExtraction: Boolean(
          activeGroup ||
            options?.oocDirective ||
            options?.regenerateMessageId ||
            speaker.proactive.autoTrackPrune === false
        ),
        voiceName: speaker.voiceName,
        ttsModel: settings.ttsModel,
        allowVoiceNotes: speaker.proactive.allowVoiceNotes,
        voiceNoteFrequency: speaker.proactive.voiceNoteFrequency,
        isOoc: Boolean(options?.oocDirective),
        skipVoiceNote: Boolean(activeGroup || options?.oocDirective),
        signal,
        onChunk: (partial) => {
          setRetryStatus(null);
          const idx = partial.indexOf('[[PROPOSED_ACTION');
          const visible = idx >= 0 ? partial.slice(0, idx).trimEnd() : partial;
          setStreamingText(
            stripUntrustedExternalData(
              stripLeadingTimestampBracket(
                stripStreamingChatPhotoMarker(stripStreamingVoiceNoteMarker(visible))
              )
            )
          );
        },
        onRetryStatus: (st) => setRetryStatus(st),
      });

      const { cleanText, proposals } = parseActionProposalsFromReply(
        stripUntrustedExternalData(finalReply),
        resolveSoulPermissions(speaker)
      );
      const { isVoiceNote: modelRequestedVoiceNote, cleanText: strippedVoiceText } =
        extractVoiceNoteDirective(stripLeadingTimestampBracket(cleanText));
      const {
        hasPhotoDirective,
        sceneHint,
        cleanText: strippedPhotoText,
      } = extractChatPhotoDirective(strippedVoiceText);
      let finalCleanReply =
        stripUntrustedExternalData(stripLeadingTimestampBracket(strippedPhotoText)).trim() ||
        (proposals.length > 0 ? 'Proposed a Workspace action below for your approval.' : '');

      const shouldSendChatPhoto =
        !activeGroup && !options?.oocDirective && (hasPhotoDirective || userAskedForPhoto);

      if (!finalCleanReply && !shouldSendChatPhoto) {
        throw new Error('The model returned an empty reply. Please try again.');
      }

      let generatedChatImageUrl: string | undefined;
      if (shouldSendChatPhoto) {
        if (!isVisualAnchorComplete(speaker.avatarConfig)) {
          if (
            userAskedForPhoto &&
            !/anchor|locked|soul studio|4.*photo|visual identity/i.test(finalCleanReply)
          ) {
            finalCleanReply = buildUnanchoredPhotoExcuse(speaker);
          }
        } else if (!signal.aborted) {
          setStreamingText('');
          setRetryStatus(null);
          setIsGeneratingChatPhoto(true);
          try {
            const photoPrompt = buildContextualChatPhotoPrompt({
              soul: speaker,
              userMessage: queryHint,
              assistantCaption: finalCleanReply,
              sceneHint,
              recentMessages: historyMessages.slice(-6),
              timeOfDayPhase: timeCtx.phase,
            });
            const photoRes = await generateFreeAiPortrait({
              mode: 'chat_photo',
              prompt: photoPrompt,
              soulId: speaker.id,
              soulName: speaker.name,
              anchorConfig: {
                anchors: speaker.avatarConfig?.anchors,
                visualAnchorSpec: speaker.avatarConfig?.visualAnchorSpec,
                visualSeed: speaker.avatarConfig?.visualSeed,
                anchorLocked: speaker.avatarConfig?.anchorLocked,
              },
              useFrontAnchorImg2Img: true,
              signal,
            });
            const uploaded = await uploadChatPhotoToStorage(
              photoRes.dataUrl,
              speaker.id,
              replyMsgId
            );
            generatedChatImageUrl = uploaded.url;
          } catch (photoErr) {
            if ((photoErr as Error).name !== 'AbortError') {
              setErrorMsg(
                photoErr instanceof Error
                  ? photoErr.message
                  : 'Photo synthesis failed; delivered text reply.'
              );
            }
          } finally {
            if (pipelineRunIdRef.current === activeRunId) {
              setIsGeneratingChatPhoto(false);
            }
          }
        }
      }

      const cleanReply = finalCleanReply || 'Here.';

      const recentAssistantMsgs = historyMessages
        .filter((m) => m.role === 'soul' && (!m.speakerSoulId || m.speakerSoulId === speaker.id))
        .slice(-2);
      const hasRecentVoiceNote = recentAssistantMsgs.some((m) => Boolean(m.voiceNote));
      const shouldGenerateVoiceNote =
        !activeGroup &&
        !options?.oocDirective &&
        (explicitVoiceNote ||
          (Boolean(speaker.proactive.allowVoiceNotes) &&
            speaker.proactive.voiceNoteFrequency !== 'off' &&
            !hasRecentVoiceNote &&
            modelRequestedVoiceNote));

      let voiceNoteAttachment: ChatMessage['voiceNote'] | undefined = serverVoiceNote
        ? {
            ...serverVoiceNote,
            transcript: stripLeadingTimestampBracket(
              stripChatPhotoTags(stripVoiceNoteTags(serverVoiceNote.transcript || cleanReply))
            ),
          }
        : undefined;
      if (!voiceNoteAttachment && shouldGenerateVoiceNote && !signal.aborted) {
        setStreamingText('');
        setRetryStatus(null);
        setIsGeneratingVoiceNote(true);
        try {
          const targetVoiceMsgId = options?.regenerateMessageId || replyMsgId;
          const synth = await synthesizeVoiceNote({
            text: cleanReply,
            voiceName: speaker.voiceName,
            voiceStyle: speaker.voiceStyle,
            vocalDelivery: speaker.vocalDelivery || speaker.voiceStyle,
            clonedVoiceProfile: speaker.clonedVoiceProfile,
            voiceLanguage: speaker.voiceLanguage,
            model: settings.ttsModel,
            soulId: speaker.id,
            messageId: targetVoiceMsgId,
            signal,
          });
          const uploaded = synth.audioUrl
            ? { audioUrl: synth.audioUrl, audioDataUrl: undefined }
            : await uploadVoiceNoteToStorage(
                synth.audioDataUrl,
                speaker.id,
                targetVoiceMsgId
              );
          voiceNoteAttachment = {
            ...(uploaded.audioUrl ? { audioUrl: uploaded.audioUrl } : {}),
            ...(uploaded.audioDataUrl ? { audioDataUrl: uploaded.audioDataUrl } : {}),
            durationSec: synth.durationSec,
            transcript: cleanReply,
            voiceName: synth.voiceName,
          };
        } catch (voiceErr) {
          if ((voiceErr as Error).name !== 'AbortError') {
            setErrorMsg(
              voiceErr instanceof Error
                ? voiceErr.message
                : 'Voice note audio synthesis failed; delivered as text.'
            );
          }
        } finally {
          if (pipelineRunIdRef.current === activeRunId) {
            setIsGeneratingVoiceNote(false);
          }
        }
      }

      const nextExpr = inferExpressionFromText(cleanReply);
      onUpdateSoulPatch(speaker.id, {
        avatarConfig: { ...speaker.avatarConfig, expression: nextExpr },
      });

      if (options?.regenerateMessageId) {
        onUpdateMessage(target, options.regenerateMessageId, (msg) => ({
          ...msg,
          variants: [...msg.variants, cleanReply],
          activeVariantIndex: msg.variants.length,
          sources: sources.length > 0 ? sources : msg.sources,
          ...(generatedChatImageUrl ? { imageUrl: generatedChatImageUrl } : {}),
          ...(voiceNoteAttachment ? { voiceNote: voiceNoteAttachment } : {}),
          ...(proposals.length > 0 ? { actionProposals: proposals } : {}),
          ...(serverActionEvents && serverActionEvents.length > 0
            ? { actionEvents: serverActionEvents }
            : {}),
        }));
        if (serverActionEvents && serverActionEvents.length > 0) {
          onActionEventsApplied?.(serverActionEvents);
        }
        return null;
      }

      const replyMsg: ChatMessage = {
        id: replyMsgId,
        role: 'soul',
        speakerSoulId: speaker.id,
        variants: [cleanReply],
        activeVariantIndex: 0,
        createdAt: Date.now(),
        ...(generatedChatImageUrl ? { imageUrl: generatedChatImageUrl } : {}),
        ...(voiceNoteAttachment ? { voiceNote: voiceNoteAttachment } : {}),
        ...(sources.length > 0 ? { sources } : {}),
        ...(proposals.length > 0 ? { actionProposals: proposals } : {}),
        ...(serverActionEvents && serverActionEvents.length > 0
          ? { actionEvents: serverActionEvents }
          : {}),
      };
      onAppendMessage(target, replyMsg);
      if (serverActionEvents && serverActionEvents.length > 0) {
        onActionEventsApplied?.(serverActionEvents);
      }

      const sanitizedExtractUserMsg = stripUntrustedExternalData(queryHint || '').trim();
      const sanitizedExtractReply = stripUntrustedExternalData(cleanReply || '').trim();
      if (
        !activeGroup &&
        !options?.oocDirective &&
        !options?.regenerateMessageId &&
        speaker.proactive.autoTrackPrune !== false &&
        onApplyPostTurnExtraction &&
        (sanitizedExtractUserMsg || sanitizedExtractReply) &&
        !postTurnRanIdsRef.current.has(replyMsg.id)
      ) {
        postTurnRanIdsRef.current.add(replyMsg.id);
        const currentTimeZone = resolveLocalTimeZone();
        const activeEventsForExtraction = filterActiveCalendarEvents(speakerEvents).map((ev) => ({
          id: ev.id,
          title: ev.title,
          dateTimeISO: ev.dateTimeISO,
          notes: ev.notes,
          source: ev.source || 'local',
        }));
        void extractPostTurnTracking({
          soulId: speaker.id,
          replyMessageId: replyMsg.id,
          persist: true,
          soulName: speaker.name || 'Soul',
          userName: persona.name.trim() || 'User',
          userMessage: sanitizedExtractUserMsg,
          assistantReply: sanitizedExtractReply,
          currentDateTimeISO: new Date().toISOString(),
          timeZone: currentTimeZone,
          existingMemories: memories
            .filter((m) => m.soulId === speaker.id)
            .slice(0, 24)
            .map((m) => m.summary),
          activeGoals: speaker.mindMap.activeGoals,
          openThreads: speaker.mindMap.openThreads,
          learnedFacts: speaker.mindMap.learnedFacts,
          sharedNotes: speaker.sharedNotes || '',
          activeEvents: activeEventsForExtraction,
        })
          .then((extraction) => {
            onApplyPostTurnExtraction(speaker.id, extraction);
          })
          .catch(() => {
            // Silent non-blocking post-turn tracking
          });
      }

      if (
        !activeGroup &&
        settings.autoConsolidateEvery > 0 &&
        (historyMessages.length + 1) % settings.autoConsolidateEvery === 0
      ) {
        onAutoConsolidate(speaker, [...historyMessages, replyMsg]);
      }

      return replyMsg;
    } catch (err) {
      if ((err as Error).name !== 'AbortError' && pipelineRunIdRef.current === activeRunId) {
        setErrorMsg((err as Error).message || 'Failed to generate reply.');
        lastFailedPromptRef.current = queryHint;
      }
      return null;
    } finally {
      if (pipelineRunIdRef.current === activeRunId) {
        setRetryStatus(null);
        setStreamingText('');
        if (!options?.keepBusy) {
          isProcessingRef.current = false;
          setIsStreaming(false);
          setStreamingSpeaker(null);
          if (localController && abortRef.current === localController) {
            abortRef.current = null;
          }
        }
      }
    }
  };

  const executeReplyPipeline = async (
    initialHistory: ChatMessage[],
    text: string,
    replyToId?: string,
    oocDirective?: string,
    attachments?: ChatAttachment[]
  ) => {
    if (!target) return;
    const expectedTargetKey = target.type === 'soul' ? `soul:${target.soulId}` : `group:${target.groupId}`;
    let pipelineToken = pipelineRunIdRef.current;

    if (oocDirective && fallbackSoul) {
      await generateResponseForSoul(fallbackSoul, initialHistory, oocDirective, {
        oocDirective,
        attachments,
      });
      pipelineToken = pipelineRunIdRef.current;
    } else if (activeGroup) {
      if (groupSouls.length === 0) {
        setErrorMsg('Add at least one Soul to this group chat.');
        return;
      }
      if (activeGroup.turnMode !== 'manual') {
        let runningHistory = [...initialHistory];
        const directTargets = resolveDirectTargetSouls({
          text,
          replyToId,
          room: activeGroup,
          members: groupSouls,
        });

        const groupController = new AbortController();
        const groupRunId = ++pipelineRunIdRef.current;
        pipelineToken = groupRunId;
        abortRef.current = groupController;
        isProcessingRef.current = true;
        setIsStreaming(true);

        try {
          if (directTargets.length > 0) {
            for (let i = 0; i < directTargets.length; i++) {
              if (groupController.signal.aborted) break;
              const targetSoul = directTargets[i];
              if (!canSoulSpeakAutonomously(runningHistory, targetSoul.id)) continue;
              if (i > 0) await new Promise((r) => setTimeout(r, 650));
              const reply = await generateResponseForSoul(targetSoul, runningHistory, text, {
                signal: groupController.signal,
                keepBusy: i < directTargets.length - 1,
                attachments: i === 0 ? attachments : undefined,
              });
              if (reply) runningHistory = [...runningHistory, reply];
            }
          } else if (activeGroup.turnMode === 'round-robin') {
            const eligible = getEligibleAutonomousSouls(
              { ...activeGroup, messages: runningHistory },
              souls,
              MAX_AUTONOMOUS_TURNS_PER_SOUL
            );
            const speaker = pickNextRoundRobinSoul(runningHistory, eligible);
            if (speaker) {
              await generateResponseForSoul(speaker, runningHistory, text, {
                signal: groupController.signal,
                attachments,
              });
            }
          } else {
            const eligible = getEligibleAutonomousSouls(
              { ...activeGroup, messages: runningHistory },
              souls,
              MAX_AUTONOMOUS_TURNS_PER_SOUL
            );
            if (eligible.length > 0) {
              setStreamingSpeaker(eligible[0]);
              const transcript = runningHistory
                .slice(-8)
                .map((m) => {
                  const who =
                    m.role === 'user'
                      ? persona.name
                      : soulsById[m.speakerSoulId || '']?.name || 'Soul';
                  return `${who}: ${getActiveMessageText(m)}`;
                })
                .join('\n');

              const { speakerIds } = await orchestrateGroupTurn({
                roomTitle: activeGroup.title,
                roomDirective: activeGroup.directive,
                candidates: eligible.map((s) => ({
                  id: s.id,
                  name: s.name,
                  tagline: s.tagline,
                  turnsSinceUser: countAutonomousTurnsSinceUser(runningHistory, s.id),
                })),
                recentTranscript: transcript,
                signal: groupController.signal,
                onRetryStatus: (st) => setRetryStatus(st),
              });
              setRetryStatus(null);

              const chosen = speakerIds
                .map((id) => soulsById[id])
                .filter((s): s is Soul => Boolean(s))
                .slice(0, 2);

              const finalSpeakers = chosen.length > 0 ? chosen : [eligible[0]];
              for (let i = 0; i < finalSpeakers.length; i++) {
                if (groupController.signal.aborted) break;
                const sp = finalSpeakers[i];
                if (!canSoulSpeakAutonomously(runningHistory, sp.id)) continue;
                if (i > 0) await new Promise((r) => setTimeout(r, 750));
                const reply = await generateResponseForSoul(sp, runningHistory, text, {
                  signal: groupController.signal,
                  keepBusy: i < finalSpeakers.length - 1,
                  attachments: i === 0 ? attachments : undefined,
                });
                if (reply) runningHistory = [...runningHistory, reply];
              }
            }
          }
        } catch (err) {
          if ((err as Error).name !== 'AbortError' && pipelineRunIdRef.current === groupRunId) {
            setErrorMsg((err as Error).message || 'Group reply failed.');
          }
        } finally {
          if (pipelineRunIdRef.current === groupRunId) {
            setRetryStatus(null);
            isProcessingRef.current = false;
            setIsStreaming(false);
            setStreamingSpeaker(null);
            if (abortRef.current === groupController) {
              abortRef.current = null;
            }
          }
        }
      }
    } else if (activeSoul) {
      await generateResponseForSoul(activeSoul, initialHistory, text, { attachments });
      pipelineToken = pipelineRunIdRef.current;
    }

    // Drain any queued user messages strictly in FIFO order
    if (pipelineRunIdRef.current === pipelineToken && pendingTurnQueueRef.current.length > 0) {
      await new Promise((r) => setTimeout(r, 40));
      if (pipelineRunIdRef.current !== pipelineToken) return;
      const nextItem = pendingTurnQueueRef.current.shift();
      setQueuedCount(pendingTurnQueueRef.current.length);
      if (nextItem && nextItem.targetKey === expectedTargetKey) {
        await executeReplyPipeline(
          latestMessagesRef.current,
          nextItem.text,
          nextItem.replyToId,
          nextItem.oocDirective,
          nextItem.attachments
        );
      }
    }
  };

  const handleSend = async () => {
    // Pause any playing voice note when user sends a new message
    voiceNoteAudio.stop();

    const text = draft.trim();
    const sentAttachments = [...pendingAttachments];
    if (!target || (!text && !pendingImageUrl && sentAttachments.length === 0)) return;
    const currentTargetKey =
      target.type === 'soul' ? `soul:${target.soulId}` : `group:${target.groupId}`;

    if (oocMode && text && fallbackSoul) {
      const oocMsg: ChatMessage = {
        id: uid('msg'),
        role: 'user',
        variants: [`[OOC Direction] ${text}`],
        activeVariantIndex: 0,
        createdAt: Date.now(),
        isOOC: true,
      };
      onAppendMessage(target, oocMsg);
      setDraft('');
      setOocMode(false);
      if (isProcessingRef.current) {
        pendingTurnQueueRef.current.push({
          targetKey: currentTargetKey,
          text,
          oocDirective: text,
        });
        setQueuedCount(pendingTurnQueueRef.current.length);
        return;
      }
      await executeReplyPipeline(messages, text, undefined, text);
      return;
    }

    const attachmentPayloads: ChatAttachment[] = sentAttachments.map((att) => ({
      id: att.id,
      name: att.name,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      ...(att.dataBase64 ? { dataBase64: att.dataBase64 } : {}),
      ...(att.textContent ? { textContent: att.textContent } : {}),
      ...(att.storageUrl ? { storageUrl: att.storageUrl } : {}),
    }));

    const fallbackLabel =
      sentAttachments.length > 0
        ? sentAttachments.every((a) => a.mimeType.startsWith('image/'))
          ? 'Sent a photo'
          : `Attached ${sentAttachments.map((a) => a.name).join(', ')}`
        : 'Sent a photo';

    const userMsg: ChatMessage = {
      id: uid('msg'),
      role: 'user',
      variants: [text || fallbackLabel],
      activeVariantIndex: 0,
      createdAt: Date.now(),
      ...(pendingImageUrl ? { imageUrl: pendingImageUrl } : {}),
      ...(attachmentPayloads.length > 0 ? { attachments: attachmentPayloads } : {}),
      ...(replyTo ? { replyToId: replyTo.id } : {}),
    };

    const replyToSnapshot = replyTo;
    setDraft('');
    setPendingImageUrl(null);
    setPendingAttachments([]);
    setReplyTo(null);
    onAppendMessage(target, userMsg);

    // Upload raw attachment blobs to Supabase Storage in the background so synced rows retain durable URLs
    if (sentAttachments.some((a) => a.uploadBlob)) {
      const currentTarget = target;
      void Promise.all(
        sentAttachments.map(async (att) => {
          if (!att.uploadBlob || att.storageUrl) return { id: att.id, storageUrl: att.storageUrl };
          const uploadedUrl = await tryUploadChatAttachment(att.uploadBlob, att.name);
          return { id: att.id, storageUrl: uploadedUrl || undefined };
        })
      ).then((results) => {
        const byId = new Map(results.filter((r) => Boolean(r.storageUrl)).map((r) => [r.id, r.storageUrl!]));
        if (byId.size === 0) return;
        onUpdateMessage(currentTarget, userMsg.id, (m) => ({
          ...m,
          attachments: (m.attachments || []).map((a) =>
            byId.has(a.id) ? { ...a, storageUrl: byId.get(a.id) } : a
          ),
        }));
      });
    }

    const urls = extractUrls(text);
    if (urls.length > 0) {
      Promise.all(urls.slice(0, 2).map((u) => fetchUrlPreview(u).catch(() => null))).then(
        (previews) => {
          const valid = previews.filter((p): p is NonNullable<typeof p> => Boolean(p && p.title));
          if (valid.length > 0) {
            onUpdateMessage(target, userMsg.id, (m) => ({
              ...m,
              urlPreviews: valid,
            }));
          }
        }
      );
    }

    if (isProcessingRef.current) {
      pendingTurnQueueRef.current.push({
        targetKey: currentTargetKey,
        text,
        replyToId: replyToSnapshot?.id,
        attachments: attachmentPayloads.length > 0 ? attachmentPayloads : undefined,
      });
      setQueuedCount(pendingTurnQueueRef.current.length);
      return;
    }

    const runningHistory = [...messages, userMsg];
    await executeReplyPipeline(
      runningHistory,
      text,
      replyToSnapshot?.id,
      undefined,
      attachmentPayloads.length > 0 ? attachmentPayloads : undefined
    );

    if (activeSoul && !activeGroup && text) {
      fetchSoulReaction({
        soulName: activeSoul.name,
        traits: activeSoul.traits.map((t) => t.label),
        userText: text,
      })
        .then((res) => {
          if (res.emoji && res.emoji !== 'none') {
            onUpdateMessage(target, userMsg.id, (m) => ({
              ...m,
              reactions: Array.from(new Set([...(m.reactions || []), res.emoji])),
            }));
          }
        })
        .catch(() => {});
    }
  };

  const handleRegenerate = async (msg: ChatMessage) => {
    if (isStreaming || !fallbackSoul) return;
    const idx = messages.findIndex((m) => m.id === msg.id);
    if (idx < 0) return;
    const preceding = messages.slice(0, idx);
    const speaker = (msg.speakerSoulId && soulsById[msg.speakerSoulId]) || fallbackSoul;
    const lastUser = [...preceding].reverse().find((m) => m.role === 'user' && !m.isOOC);
    await generateResponseForSoul(
      speaker,
      preceding,
      lastUser ? getActiveMessageText(lastUser) : speaker.tagline,
      { regenerateMessageId: msg.id }
    );
  };

  const handleRetryUserMessage = async (msg: ChatMessage) => {
    if (!target) return;
    setActionMenuMsgId(null);
    setErrorMsg(null);
    lastFailedPromptRef.current = null;

    // Cancel any stuck/in-flight turn before dispatching the fresh retry
    cancelActivePipeline();
    await new Promise((r) => setTimeout(r, 20));

    const currentMessages = latestMessagesRef.current;
    const rawText = getActiveMessageText(msg);

    if (msg.isOOC && fallbackSoul) {
      const cleanOoc = rawText.replace(/^\[OOC Direction\]\s*/i, '').trim() || rawText;
      await generateResponseForSoul(fallbackSoul, currentMessages, cleanOoc, {
        oocDirective: cleanOoc,
      });
      return;
    }

    const trailingUserTexts = currentMessages
      .slice(lastSoulMessageIndex + 1)
      .filter((m) => m.role === 'user' && !m.isOOC)
      .map((m) => getActiveMessageText(m))
      .filter(Boolean);
    const queryText = trailingUserTexts.length > 0 ? trailingUserTexts.join('\n') : rawText;

    if (activeGroup && activeGroup.turnMode === 'manual' && fallbackSoul) {
      await generateResponseForSoul(fallbackSoul, currentMessages, queryText);
      return;
    }

    await executeReplyPipeline(currentMessages, queryText, msg.replyToId);
  };

  const handleProactive = async (mode: 'thought' | 'outreach') => {
    if (isStreaming || activeGroup || !activeSoul || !target) return;
    setErrorMsg(null);
    setMenuOpen(false);
    setAttachOpen(false);

    const now = new Date();
    const recentTranscript = messages
      .slice(-6)
      .map((m) => `${m.role === 'user' ? persona.name || 'User' : activeSoul.name}: ${getActiveMessageText(m)}`)
      .join('\n');
    const permissions = resolveSoulPermissions(activeSoul);
    const workspaceSnapshot = getWorkspaceSnapshot();
    const soulCalendarEvents = calendarEvents.filter((c) => c.soulId === activeSoul.id);
    const minutesSinceLastUserMessage = computeMinutesSinceLastUserMessage(messages, now);

    const timeCtx = buildTimeAwarenessContext({
      lastMessageAt: messages[messages.length - 1]?.createdAt,
      minutesSinceLastUserMessage,
      sleepStart: activeSoul.proactive.sleepStart,
      wakeTime: activeSoul.proactive.wakeTime,
      calendarEvents: soulCalendarEvents,
      workspaceSnapshot,
      permissions,
      timeZone: settings.timeZone,
      now,
    });

    if (mode === 'thought') {
      try {
        const res = await fetchProactiveThoughtOrOutreach({
          soulName: activeSoul.name,
          userName: persona.name,
          mood: activeSoul.mindMap.emotionalTrajectory || 'Calm',
          timeSummary: timeCtx.liveTemporalBlock,
          upcomingSchedule: timeCtx.upcomingEventsText,
          sharedNotes: activeSoul.sharedNotes,
          minutesSinceLastUserMessage,
          model: settings.model,
          mode: 'thought',
        });
        if (res.thought) {
          const cleanThought = stripUntrustedExternalData(stripChatPhotoTags(stripVoiceNoteTags(res.thought))).trim();
          if (cleanThought) setThoughtBubble(cleanThought);
        }
      } catch (err) {
        setErrorMsg((err as Error).message);
      }
      return;
    }

    setIsStreaming(true);
    setStreamingSpeaker(activeSoul);
    try {
      const liveContextResult = compileLiveSoulContext({
        soul: activeSoul,
        workspace: workspaceSnapshot,
        personalContext,
      });
      const activeDirective =
        activeSoul.proactive.outreachDirective || activeSoul.proactive.directive;
      const outreachQuery = activeDirective || recentTranscript;
      const soulMemories = retrieveRelevantMemories(
        memories,
        activeSoul.id,
        outreachQuery,
        undefined,
        MAX_ACTIVE_NON_PINNED_MEMORIES
      );
      const soulJournals = matchJournalEntries(journals, recentTranscript, activeSoul.id);
      const systemInstruction = buildSoulSystemInstruction({
        soul: activeSoul,
        persona,
        settings,
        activeJournals: soulJournals,
        relevantMemories: soulMemories,
        diaries,
        allMemories: memories,
        currentTurnText: outreachQuery,
        calendarEvents: soulCalendarEvents,
        workspaceSnapshot,
        lastMessageAt: messages[messages.length - 1]?.createdAt,
        minutesSinceLastUserMessage,
        isProactiveOutreach: true,
        timeZone: settings.timeZone,
        now,
        liveContextBlock: liveContextResult.promptBlock,
      });

      const res = await fetchProactiveThoughtOrOutreach({
        soulName: activeSoul.name,
        userName: persona.name,
        mood: activeSoul.mindMap.emotionalTrajectory || 'Calm',
        directive: activeDirective,
        outreachDirective: activeDirective,
        timeSummary: timeCtx.liveTemporalBlock,
        upcomingSchedule: timeCtx.upcomingEventsText,
        sharedNotes: activeSoul.sharedNotes,
        minutesSinceLastUserMessage,
        systemInstruction,
        model: settings.model,
        mode: 'outreach',
        recentTranscript,
      });
      if (res.message) {
        const { cleanText: cleanOutreachMsg } = extractVoiceNoteDirective(res.message);
        if (cleanOutreachMsg) {
          const msgId = uid('msg');
          onAppendMessage(target, {
            id: msgId,
            role: 'soul',
            speakerSoulId: activeSoul.id,
            variants: [cleanOutreachMsg],
            activeVariantIndex: 0,
            createdAt: Date.now(),
          });
        }
      }
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIsStreaming(false);
      setStreamingSpeaker(null);
    }
  };

  const handleRequestVoiceNote = async () => {
    setAttachOpen(false);
    if (isStreaming || activeGroup || !activeSoul || !target) return;
    setErrorMsg(null);
    setIsGeneratingVoiceNote(true);
    try {
      const lastUser = [...messages].reverse().find((m) => m.role === 'user');
      const timeCtx = buildTimeAwarenessContext({
        lastMessageAt: messages[messages.length - 1]?.createdAt,
        sleepStart: activeSoul.proactive.sleepStart,
        wakeTime: activeSoul.proactive.wakeTime,
        calendarEvents: calendarEvents.filter((c) => c.soulId === activeSoul.id),
        workspaceSnapshot: getWorkspaceSnapshot(),
        permissions: resolveSoulPermissions(activeSoul),
      });
      const res = await fetchProactiveThoughtOrOutreach({
        soulName: activeSoul.name,
        userName: persona.name,
        mood: activeSoul.mindMap.emotionalTrajectory || 'Warm',
        directive:
          'Send a natural spoken WhatsApp voice note reply with warm conversational cadence.',
        timeSummary: timeCtx.liveTemporalBlock,
        upcomingSchedule: timeCtx.upcomingEventsText,
        sharedNotes: activeSoul.sharedNotes,
        mode: 'outreach',
        recentTranscript: lastUser ? getActiveMessageText(lastUser) : 'Just checking in',
      });
      const text =
        stripVoiceNoteTags(res.message || '') ||
        `Hey ${persona.name}, just sending a quick voice note!`;
      const msgId = uid('msg');
      const synth = await synthesizeVoiceNote({
        text,
        voiceName: activeSoul.voiceName,
        voiceStyle: activeSoul.voiceStyle,
        vocalDelivery: activeSoul.vocalDelivery || activeSoul.voiceStyle,
        clonedVoiceProfile: activeSoul.clonedVoiceProfile,
        voiceLanguage: activeSoul.voiceLanguage,
        model: settings.ttsModel,
        soulId: activeSoul.id,
        messageId: msgId,
      });
      const uploaded = synth.audioUrl
        ? { audioUrl: synth.audioUrl, audioDataUrl: undefined }
        : await uploadVoiceNoteToStorage(
            synth.audioDataUrl,
            activeSoul.id,
            msgId
          );
      onAppendMessage(target, {
        id: msgId,
        role: 'soul',
        speakerSoulId: activeSoul.id,
        variants: [text],
        activeVariantIndex: 0,
        createdAt: Date.now(),
        voiceNote: {
          ...(uploaded.audioUrl ? { audioUrl: uploaded.audioUrl } : {}),
          ...(uploaded.audioDataUrl ? { audioDataUrl: uploaded.audioDataUrl } : {}),
          durationSec: synth.durationSec,
          transcript: text,
          voiceName: synth.voiceName,
        },
      });
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIsGeneratingVoiceNote(false);
    }
  };

  const toggleVoiceRecording = async () => {
    if (isRecording && mediaRecorderRef.current) {
      mediaRecorderRef.current.stop();
      setIsRecording(false);
      return;
    }
    setErrorMsg(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const recorder = new MediaRecorder(stream);
      audioChunksRef.current = [];
      mediaRecorderRef.current = recorder;

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) audioChunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(audioChunksRef.current, { type: recorder.mimeType || 'audio/webm' });
        if (blob.size === 0) return;

        setIsTranscribing(true);
        try {
          const buffer = await blob.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = '';
          for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
          const transcript = await transcribeVoiceNote(btoa(binary), blob.type || 'audio/webm');
          if (transcript) {
            setDraft((prev) => (prev ? `${prev} ${transcript}` : transcript));
          }
        } catch (err) {
          setErrorMsg((err as Error).message);
        } finally {
          setIsTranscribing(false);
        }
      };

      recorder.start();
      setIsRecording(true);
    } catch {
      setErrorMsg('Microphone access was denied or unavailable on this device.');
    }
  };

  const addAttachmentFiles = async (rawFiles: File[]) => {
    if (rawFiles.length === 0) return;
    setErrorMsg(null);
    setAttachOpen(false);
    setIsProcessingAttachment(true);
    try {
      const remainingSlots = Math.max(0, MAX_CHAT_ATTACHMENTS_PER_MESSAGE - pendingAttachments.length);
      if (remainingSlots <= 0) {
        setErrorMsg(`Up to ${MAX_CHAT_ATTACHMENTS_PER_MESSAGE} attachments can be queued per message.`);
        return;
      }
      const nextItems: PendingChatAttachment[] = [];
      for (const file of rawFiles.slice(0, remainingSlots)) {
        try {
          const processed = await processSingleChatAttachment(file);
          nextItems.push(processed);
        } catch (err) {
          setErrorMsg(err instanceof Error ? err.message : `Could not attach "${file.name}".`);
        }
      }
      if (nextItems.length > 0) {
        setPendingAttachments((prev) => [...prev, ...nextItems].slice(0, MAX_CHAT_ATTACHMENTS_PER_MESSAGE));
      }
    } finally {
      setIsProcessingAttachment(false);
    }
  };

  const handlePhotoAttach = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    void addAttachmentFiles(files);
  };

  const handleComposerPaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    const items = Array.from(e.clipboardData?.items || []);
    const files = items
      .filter((item) => item.kind === 'file')
      .map((item) => item.getAsFile())
      .filter((f): f is File => Boolean(f));
    if (files.length === 0) return;
    const plainText = e.clipboardData?.getData('text/plain') || '';
    if (!plainText) {
      e.preventDefault();
    }
    void addAttachmentFiles(files);
  };

  const effectiveWebSearchEnabled = activeSoul
    ? (activeSoul.webSearchEnabled ?? settings.webSearchEnabled)
    : settings.webSearchEnabled;

  const handleToggleWebSearch = () => {
    const next = !effectiveWebSearchEnabled;
    if (activeSoul) {
      onUpdateSoulPatch(activeSoul.id, { webSearchEnabled: next });
    } else {
      onUpdateSettings({ webSearchEnabled: next });
    }
  };

  const cycleDisplayPreset = () => {
    const order: DisplayPreset[] = ['balanced', 'focused', 'immersive'];
    const idx = order.indexOf(settings.displayPreset);
    onUpdateSettings({ displayPreset: order[(idx + 1) % order.length] });
  };

  const handleApproveActionProposal = async (
    messageId: string,
    actionId: string,
    editedPayload: ProposedActionPayload
  ) => {
    if (!target) return;
    const normalizedPayload: ProposedActionPayload =
      editedPayload.type === 'create_email_draft' || editedPayload.type === 'send_email'
        ? { ...editedPayload, to: sanitizeEmailRecipient(editedPayload.to) }
        : editedPayload;

    onUpdateMessage(target, messageId, (m) => ({
      ...m,
      actionProposals: (m.actionProposals || []).map((p) =>
        p.id === actionId
          ? { ...p, payload: normalizedPayload, status: 'executing', error: undefined }
          : p
      ),
    }));

    try {
      let resultMessage = '';
      switch (normalizedPayload.type) {
        case 'create_task': {
          const task = await createGoogleTask({
            title: normalizedPayload.title || 'New Task',
            notes: normalizedPayload.notes,
            due: normalizedPayload.due,
          });
          resultMessage = `Created Google Task "${task.title}" (ID: ${task.id})`;
          break;
        }
        case 'complete_task': {
          const updated = await completeGoogleTask(normalizedPayload.taskId || '');
          resultMessage = `Completed task "${updated.title || normalizedPayload.title || updated.id}"`;
          break;
        }
        case 'create_calendar_event': {
          const created = await createGoogleCalendarEvent({
            title: normalizedPayload.title || 'Calendar Event',
            start: normalizedPayload.start || new Date().toISOString(),
            end: normalizedPayload.end,
            location: normalizedPayload.location,
            description: normalizedPayload.description,
          });
          resultMessage = `Scheduled event (ID: ${created.id})${created.htmlLink ? ` ${created.htmlLink}` : ''}`;
          break;
        }
        case 'create_email_draft': {
          const draftRes = await createGmailDraft({
            to: normalizedPayload.to || '',
            subject: normalizedPayload.subject || '',
            body: normalizedPayload.body || '',
          });
          resultMessage = `Saved Gmail Draft (ID: ${draftRes.draftId})`;
          break;
        }
        case 'send_email': {
          const recipient = normalizedPayload.to || '';
          if (!recipient || !isValidEmailAddress(recipient)) {
            throw new Error('A valid recipient email address is required before sending an email.');
          }
          const sendRes = await sendGmailMessage({
            to: recipient,
            subject: normalizedPayload.subject || '',
            body: normalizedPayload.body || '',
          });
          resultMessage = `Sent Gmail message (ID: ${sendRes.messageId})`;
          break;
        }
      }

      onUpdateMessage(target, messageId, (m) => ({
        ...m,
        actionProposals: (m.actionProposals || []).map((p) =>
          p.id === actionId
            ? {
                ...p,
                payload: normalizedPayload,
                status: 'executed',
                resultMessage,
                executedAt: Date.now(),
              }
            : p
        ),
      }));
    } catch (err) {
      const errMsg = (err as Error).message || 'Google Workspace API write call failed.';
      onUpdateMessage(target, messageId, (m) => ({
        ...m,
        actionProposals: (m.actionProposals || []).map((p) =>
          p.id === actionId ? { ...p, payload: normalizedPayload, status: 'failed', error: errMsg } : p
        ),
      }));
    }
  };

  const handleDismissActionProposal = (messageId: string, actionId: string) => {
    if (!target) return;
    onUpdateMessage(target, messageId, (m) => ({
      ...m,
      actionProposals: (m.actionProposals || []).map((p) =>
        p.id === actionId ? { ...p, status: 'dismissed' } : p
      ),
    }));
  };

  const renderWhatsAppText = (raw: string) => {
    const sanitized = stripUntrustedExternalData(
      stripChatPhotoTags(stripVoiceNoteTags(raw))
    ).trim();
    const parts = sanitized.split(/(https?:\/\/[^\s)>\]"']+)/gi);
    return (
      <p className="text-[13.5px] sm:text-[15px] leading-[1.5] sm:leading-[1.55] whitespace-pre-wrap break-words">
        {parts.map((part, i) =>
          /^https?:\/\//i.test(part) ? (
            <a
              key={i}
              href={part}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-2 opacity-90 hover:opacity-100"
            >
              {part}
            </a>
          ) : (
            <span key={i}>{part}</span>
          )
        )}
      </p>
    );
  };

  const isImmersive = settings.displayPreset === 'immersive' && !activeGroup && Boolean(activeSoul);
  const isFocused = settings.displayPreset === 'focused' && !activeGroup && Boolean(activeSoul);

  return (
    <div
      onDragOver={(e) => {
        if (Array.from(e.dataTransfer?.types || []).includes('Files')) {
          e.preventDefault();
          if (!isDragOver) setIsDragOver(true);
        }
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragOver(false);
        }
      }}
      onDrop={(e) => {
        if (e.dataTransfer?.files && e.dataTransfer.files.length > 0) {
          e.preventDefault();
          setIsDragOver(false);
          void addAttachmentFiles(Array.from(e.dataTransfer.files));
        } else {
          setIsDragOver(false);
        }
      }}
      className="relative flex flex-col h-full min-h-0 bg-[#F7F9FC] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5]"
    >
      {isDragOver && (
        <div className="absolute inset-0 z-40 flex items-center justify-center bg-black/65 backdrop-blur-xs pointer-events-none">
          <div className="rounded-2xl border-2 border-dashed border-[#D94A56] bg-[#18181B]/95 px-6 py-5 text-center shadow-xl">
            <Paperclip className="w-6 h-6 text-[#D94A56] mx-auto mb-2" />
            <div className="text-sm font-semibold text-white">Drop files to attach</div>
            <div className="text-xs text-[#A1A1AA] mt-0.5">
              Screenshots, photos, PDFs (up to 8 MB), or code &amp; text documents
            </div>
          </div>
        </div>
      )}
      {/* Immersive Living Portrait Background Stage */}
      {isImmersive && activeSoul && (
        <div className="absolute inset-0 z-0 pointer-events-none opacity-85">
          <LivingPortraitStage
            name={activeSoul.name}
            portraitSrc={stageInfo.portraitSrc}
            fallbackSrc={stageInfo.starterPreset.imageSrc}
            accentColor={stageInfo.accentColor}
            eyeY={stageInfo.eyeY}
            mouthY={stageInfo.mouthY}
            interactive
            className="h-full w-full"
          />
        </div>
      )}

      {/* Clean Top Presence Header (<= 54px) */}
      <div className="relative z-20 shrink-0 h-[50px] sm:h-[54px] px-3 sm:px-5 flex items-center justify-between gap-2 border-b border-[#E1E6F0] dark:border-[#272730] bg-white/95 backdrop-blur dark:bg-[#16161B]">
        <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
          <button
            type="button"
            onClick={() => !activeGroup && activeSoul && onOpenSoulEditor(activeSoul)}
            className="flex items-center gap-2 sm:gap-2.5 min-w-0 text-left min-h-[40px] rounded-xl pr-1"
            aria-label={
              activeGroup ? `Group ${activeGroup.title}` : `Edit ${activeSoul?.name || 'Soul'}`
            }
          >
            {activeGroup ? (
              <div className="flex -space-x-2 shrink-0">
                {groupSouls.slice(0, 3).map((s) => (
                  <SoulAvatar key={s.id} name={s.name} src={s.avatarUrl} size="xs" />
                ))}
              </div>
            ) : activeSoul ? (
              <SoulAvatar name={activeSoul.name} src={stageInfo.portraitSrc} size="sm" />
            ) : null}

            <div className="min-w-0">
              <h2 className="font-display text-sm sm:text-[15px] font-semibold truncate leading-tight">
                {activeGroup ? activeGroup.title : activeSoul?.name}
              </h2>
              <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                {isGeneratingChatPhoto
                  ? 'snapping a photo'
                  : isGeneratingVoiceNote
                    ? 'recording voice note'
                    : activeGroup
                      ? retryStatus
                        ? `retrying (${retryStatus.attempt})…`
                        : `${groupSouls.length} Souls · ${activeGroup.turnMode}`
                      : isStreaming
                        ? retryStatus
                          ? `retrying (${retryStatus.attempt})…`
                          : 'typing…'
                        : activeSoul
                          ? `${activeSoul.mindMap.emotionalTrajectory || 'Calm'} · ${activeSoul.voiceName}`
                          : ''}
              </p>
            </div>
          </button>

          {!activeGroup && thoughtBubble && (
            <button
              type="button"
              onClick={() => setThoughtBubble(null)}
              title="Tap to dismiss thought bubble"
              className="hidden md:inline-flex items-center gap-1.5 max-w-xs truncate rounded-xl border border-[#D94A56]/35 bg-[#D94A56]/10 px-2.5 py-1 text-[11px] text-[#C33B47] dark:text-[#D94A56]"
            >
              <Sparkles className="w-3 h-3 shrink-0" />
              <span className="truncate">{thoughtBubble}</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1 shrink-0">
          {!activeGroup && activeSoul && (
            <button
              type="button"
              onClick={() => {
                voiceNoteAudio.stop();
                onOpenCall();
              }}
              aria-label={`Voice call ${activeSoul.name}`}
              title="Gemini Live Voice Call"
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              <Phone className="w-4 h-4" />
            </button>
          )}

          {/* Overflow Thread & Controls Menu (declutters secondary toggles cleanly) */}
          <div ref={menuWrapRef} className="relative">
            <button
              type="button"
              onClick={() => setMenuOpen((v) => !v)}
              aria-label="Thread options and controls"
              aria-expanded={menuOpen}
              className="min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] hover:bg-slate-900/5 dark:hover:bg-white/5"
            >
              <MoreVertical className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div className="absolute right-0 top-full mt-2 w-72 rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] shadow-2xl p-2 space-y-1 text-xs z-50">
                {!activeGroup && activeSoul && (
                  <>
                    <div className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-900/5 dark:hover:bg-white/5">
                      <button
                        type="button"
                        onClick={() => {
                          cycleDisplayPreset();
                        }}
                        className="flex-1 text-left flex items-center gap-2 font-medium"
                      >
                        <Layers className="w-3.5 h-3.5 text-[#D94A56]" />
                        <span>
                          Stage: <span className="capitalize">{settings.displayPreset}</span>
                        </span>
                      </button>
                      <HelpTip
                        title="Stage Presets"
                        body="Balanced shows full sidebars; Focused hides sidebars with a Living Portrait card; Immersive renders the full living portrait behind chat."
                        align="right"
                      />
                    </div>

                    <div className="px-3 py-2 rounded-xl flex items-center justify-between hover:bg-slate-900/5 dark:hover:bg-white/5">
                      <label className="flex items-center gap-2 cursor-pointer flex-1 font-medium">
                        <input
                          type="checkbox"
                          checked={activeSoul.proactive.actOnItsOwn}
                          onChange={(e) =>
                            onUpdateSoulPatch(activeSoul.id, {
                              proactive: {
                                ...activeSoul.proactive,
                                actOnItsOwn: e.target.checked,
                                frequencyMinutes:
                                  e.target.checked && activeSoul.proactive.frequencyMinutes === 0
                                    ? 15
                                    : activeSoul.proactive.frequencyMinutes,
                              },
                            })
                          }
                          className="accent-[#D94A56]"
                        />
                        <span>Act on its own</span>
                      </label>
                      <HelpTip
                        title="Act On Its Own"
                        body="Allows this Soul to initiate check-in texts or voice notes on its schedule outside Quiet Hours."
                        align="right"
                      />
                    </div>

                    <div className="w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 hover:bg-slate-900/5 dark:hover:bg-white/5">
                      <button
                        type="button"
                        onClick={() => handleProactive('thought')}
                        disabled={isStreaming}
                        className="flex-1 text-left flex items-center gap-2 font-medium disabled:opacity-40"
                      >
                        <Sparkles className="w-3.5 h-3.5 text-[#D94A56]" />
                        <span>Peek Thought Bubble</span>
                      </button>
                      <HelpTip
                        title="Thought Bubble"
                        body="See what your Soul is quietly thinking right now without triggering a new message."
                        align="right"
                      />
                    </div>

                    <button
                      type="button"
                      onClick={() => {
                        setMenuOpen(false);
                        onOpenSoulEditor(activeSoul);
                      }}
                      className="w-full px-3 py-2 rounded-xl flex items-center gap-2 font-medium hover:bg-slate-900/5 dark:hover:bg-white/5"
                    >
                      <Sliders className="w-3.5 h-3.5 text-[#D94A56]" />
                      Fine-Tune {activeSoul.name}
                    </button>

                    {onOpenInspectContext && (
                      <button
                        type="button"
                        onClick={() => {
                          setMenuOpen(false);
                          onOpenInspectContext(activeSoul);
                        }}
                        className="w-full px-3 py-2 rounded-xl flex items-center gap-2 font-medium hover:bg-slate-900/5 dark:hover:bg-white/5"
                      >
                        <Code2 className="w-3.5 h-3.5 text-[#D94A56]" />
                        Inspect Raw Context
                      </button>
                    )}

                    <div className="my-1 h-px bg-[#E1E6F0] dark:bg-[#272730]" />
                  </>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setConfirmClearOpen(true);
                  }}
                  disabled={isStreaming}
                  className="w-full px-3 py-2 rounded-xl flex items-center gap-2 font-medium text-red-600 dark:text-red-500 hover:bg-red-500/10 disabled:opacity-40"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Clear Chat History
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={onToggleInspector}
            aria-label="Open Soul Inspector"
            title="Mind Map, Memory & Context"
            className="lg:hidden min-h-[38px] min-w-[38px] flex items-center justify-center rounded-xl text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]"
          >
            <PanelRightOpen className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* Focused Living Portrait Stage Card */}
      {isFocused && activeSoul && (
        <div className="relative z-10 mx-auto mt-2 px-3 sm:px-4 w-full max-w-2xl flex items-center justify-between gap-2.5 sm:gap-3 rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] py-2 shadow-sm">
          <div className="flex items-center gap-3 min-w-0">
            <LivingPortraitStage
              name={activeSoul.name}
              portraitSrc={stageInfo.portraitSrc}
              fallbackSrc={stageInfo.starterPreset.imageSrc}
              accentColor={stageInfo.accentColor}
              eyeY={stageInfo.eyeY}
              mouthY={stageInfo.mouthY}
              interactive
              compact
              className="h-14 w-14 rounded-xl border border-[#E1E6F0] dark:border-[#272730] shrink-0"
            />
            <div className="min-w-0">
              <div className="text-xs font-semibold truncate">
                {activeSoul.name} · {stageInfo.isCustomPortrait ? 'Custom Portrait' : stageInfo.starterPreset.label}
              </div>
              <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                {activeSoul.mindMap.activeGoals[0] || activeSoul.tagline}
              </div>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => stagePortraitInputRef.current?.click()}
              disabled={uploadingStagePortrait}
              title="Upload custom portrait"
              className="px-2.5 py-1.5 rounded-xl border border-[#E1E6F0] dark:border-[#272730] hover:border-[#D94A56] text-xs font-medium flex items-center gap-1.5"
            >
              {uploadingStagePortrait ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <ImagePlus className="w-3.5 h-3.5 text-[#D94A56]" />
              )}
              <span className="hidden sm:inline">Portrait</span>
            </button>
            <input
              ref={stagePortraitInputRef}
              type="file"
              accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
              onChange={handleStagePortraitUpload}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => handleProactive('outreach')}
              disabled={isStreaming}
              className="px-3 py-1.5 rounded-xl bg-[#D94A56]/12 text-[#C33B47] dark:text-[#D94A56] text-xs font-semibold shrink-0"
            >
              Ping Check-In
            </button>
          </div>
        </div>
      )}

      {/* Mobile Thought Bubble & Saved Branches Strip */}
      {(thoughtBubble || soulBranches.length > 0) && (
        <div className="relative z-10 px-4 pt-2 max-w-2xl mx-auto w-full flex flex-col gap-1.5">
          {thoughtBubble && activeSoul && (
            <div className="md:hidden rounded-2xl border border-[#D94A56]/35 bg-white dark:bg-[#16161B] px-3.5 py-2 text-xs flex items-center justify-between gap-2 shadow-sm">
              <span>
                <strong className="text-[#D94A56]">{activeSoul.name}:</strong> {thoughtBubble}
              </span>
              <button
                type="button"
                onClick={() => setThoughtBubble(null)}
                aria-label="Dismiss thought"
              >
                <X className="w-3.5 h-3.5 opacity-60" />
              </button>
            </div>
          )}
          {soulBranches.length > 0 && (
            <div className="flex items-center gap-1.5 overflow-x-auto text-[11px]">
              <GitBranch className="w-3.5 h-3.5 text-[#5F677A] dark:text-[#9898A6] shrink-0" />
              <span className="text-[#5F677A] dark:text-[#9898A6] shrink-0">Branches:</span>
              {soulBranches.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => onSwitchBranch(b.id)}
                  className="px-2.5 py-1 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] hover:border-[#D94A56] whitespace-nowrap shrink-0"
                >
                  {b.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Scrollable WhatsApp Stream */}
      <div
        ref={scrollContainerRef}
        onScroll={(e) => {
          prevScrollMetaRef.current.scrollTop = e.currentTarget.scrollTop;
          prevScrollMetaRef.current.scrollHeight = e.currentTarget.scrollHeight;
          if (actionMenuMsgId) setActionMenuMsgId(null);
        }}
        className="relative z-10 flex-1 overflow-y-auto px-2.5 sm:px-6 py-3 sm:py-4 space-y-2.5 sm:space-y-3.5"
      >
        {!activeGroup && hasOlderMessages && onLoadOlderMessages && (
          <div className="flex justify-center pb-1">
            <button
              type="button"
              onClick={onLoadOlderMessages}
              disabled={Boolean(isLoadingOlderMessages)}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] hover:border-[#D94A56] px-3 py-1.5 text-[11px] font-medium text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] disabled:opacity-60 transition-colors"
            >
              {isLoadingOlderMessages && <Loader2 className="w-3 h-3 animate-spin" />}
              <span>{isLoadingOlderMessages ? 'Loading earlier messages…' : 'Load earlier messages'}</span>
            </button>
          </div>
        )}

        {activeGroup && (
          <div className="mx-auto max-w-2xl rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] p-3 text-xs space-y-2 shadow-sm">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="min-w-0">
                <span className="font-semibold">{activeGroup.title}:</span>{' '}
                <span className="text-[#5F677A] dark:text-[#9898A6]">{activeGroup.scenario}</span>
              </div>
              <div className="flex items-center gap-1.5">
                <select
                  value={activeGroup.focusSoulId || ''}
                  onChange={(e) =>
                    onUpdateGroupRoom(activeGroup.id, { focusSoulId: e.target.value || null })
                  }
                  aria-label="Group focus mode"
                  className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2 py-1 text-[11px]"
                >
                  <option value="">Focus: Balanced</option>
                  {groupSouls.map((s) => (
                    <option key={s.id} value={s.id}>
                      Focus: {s.name}
                    </option>
                  ))}
                </select>
                <select
                  value={activeGroup.turnMode}
                  onChange={(e) =>
                    onUpdateGroupRoom(activeGroup.id, {
                      turnMode: e.target.value as GroupRoom['turnMode'],
                    })
                  }
                  aria-label="Group turn mode"
                  className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2 py-1 text-[11px]"
                >
                  <option value="auto">Auto Turn</option>
                  <option value="round-robin">Round-Robin</option>
                  <option value="manual">Manual</option>
                </select>
              </div>
            </div>
          </div>
        )}

        {messages.length === 0 && (
          <div className="max-w-md mx-auto py-10 text-center text-xs text-[#5F677A] dark:text-[#9898A6]">
            {activeGroup
              ? `No messages in ${activeGroup.title} yet. Say hi or @mention a Soul below.`
              : `Start texting ${activeSoul?.name}. Every conversation builds memories and evolves their Mind Map.`}
          </div>
        )}

        {messages.map((msg, idx) => {
          const isUser = msg.role === 'user';
          const speaker = (msg.speakerSoulId && soulsById[msg.speakerSoulId]) || fallbackSoul;
          const rawActiveText = stripChatPhotoTags(stripVoiceNoteTags(getActiveMessageText(msg)));
          const activeText = isUser ? rawActiveText : stripLeadingTimestampBracket(rawActiveText);
          const isEditing = editingId === msg.id;
          const canRetryMessage = isUser && idx > lastSoulMessageIndex;
          const isActionMenuOpen = actionMenuMsgId === msg.id && canRetryMessage && !isEditing;
          const quotedMsg = msg.replyToId
            ? messages.find((m) => m.id === msg.replyToId)
            : undefined;

          const prevMsg = messages[idx - 1];
          const showDayDivider =
            idx === 0 ||
            new Date(prevMsg.createdAt).toDateString() !== new Date(msg.createdAt).toDateString();

          return (
            <React.Fragment key={msg.id}>
              {showDayDivider && (
                <div className="flex justify-center py-1">
                  <span className="rounded-lg bg-white/90 dark:bg-[#16161B] border border-[#E1E6F0] dark:border-[#272730] px-2.5 py-0.5 text-[11px] text-[#5F677A] dark:text-[#9898A6] shadow-xs">
                    {new Date(msg.createdAt).toLocaleDateString([], {
                      weekday: 'short',
                      month: 'short',
                      day: 'numeric',
                    })}
                  </span>
                </div>
              )}

              <div
                className={`group flex gap-2 sm:gap-2.5 max-w-2xl mx-auto ${
                  isUser ? 'justify-end' : 'justify-start'
                }`}
              >
                {!isUser && speaker && (
                  <div className="pt-0.5 shrink-0">
                    <SoulAvatar name={speaker.name} src={speaker.avatarUrl} size="sm" />
                  </div>
                )}

                <div
                  className={`flex flex-col max-w-[85%] sm:max-w-[76%] ${
                    isUser ? 'items-end' : 'items-start'
                  }`}
                >
                  <div
                    ref={isActionMenuOpen ? actionMenuRef : undefined}
                    onPointerDown={(e) => {
                      if (!canRetryMessage || isEditing) return;
                      if ((e.target as HTMLElement).closest('a, button, input, textarea, audio, video')) {
                        return;
                      }
                      pointerStartRef.current = { x: e.clientX, y: e.clientY, msgId: msg.id };
                      clearLongPressTimer();
                      longPressTimerRef.current = window.setTimeout(() => {
                        suppressNextClickRef.current = msg.id;
                        setActionMenuMsgId(msg.id);
                        pointerStartRef.current = null;
                      }, 420);
                    }}
                    onPointerMove={(e) => {
                      if (!pointerStartRef.current || pointerStartRef.current.msgId !== msg.id) return;
                      const dist = Math.hypot(
                        e.clientX - pointerStartRef.current.x,
                        e.clientY - pointerStartRef.current.y
                      );
                      if (dist > 10) {
                        clearLongPressTimer();
                        pointerStartRef.current = null;
                      }
                    }}
                    onPointerUp={() => {
                      clearLongPressTimer();
                      pointerStartRef.current = null;
                    }}
                    onPointerCancel={() => {
                      clearLongPressTimer();
                      pointerStartRef.current = null;
                    }}
                    onClick={(e) => {
                      if (!canRetryMessage || isEditing) return;
                      if ((e.target as HTMLElement).closest('a, button, input, textarea, audio, video')) {
                        return;
                      }
                      if (suppressNextClickRef.current === msg.id) {
                        suppressNextClickRef.current = null;
                        return;
                      }
                      setActionMenuMsgId((prev) => (prev === msg.id ? null : msg.id));
                    }}
                    onContextMenu={(e) => {
                      if (!canRetryMessage || isEditing) return;
                      if ((e.target as HTMLElement).closest('a, button, input, textarea')) return;
                      e.preventDefault();
                      setActionMenuMsgId(msg.id);
                    }}
                    className={`relative rounded-2xl px-3 py-2 sm:px-3.5 sm:py-2.5 shadow-sm transition-shadow ${
                      canRetryMessage && !isEditing ? 'cursor-pointer select-none sm:select-text' : ''
                    } ${
                      isActionMenuOpen
                        ? 'ring-2 ring-[#D94A56]/55 ring-offset-2 ring-offset-[#F7F9FC] dark:ring-offset-[#0E0E11]'
                        : ''
                    } ${
                      msg.isOOC
                        ? 'bg-amber-50 dark:bg-amber-500/15 border border-amber-300 dark:border-amber-500/35 text-xs text-amber-900 dark:text-amber-200'
                        : isUser
                          ? 'bg-[#D94A56] text-white rounded-br-sm'
                          : 'bg-white dark:bg-[#1C1C22] text-[#111318] dark:text-[#F2F2F5] border border-[#E1E6F0] dark:border-[#272730] rounded-bl-sm'
                    }`}
                  >
                    {isActionMenuOpen && target && (
                      <div
                        role="menu"
                        aria-label="Message actions"
                        onClick={(e) => e.stopPropagation()}
                        onPointerDown={(e) => e.stopPropagation()}
                        className={`absolute right-0 ${
                          idx === 0 && messages.length > 1 ? 'top-full mt-2' : 'bottom-full mb-2'
                        } z-30 w-44 rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] shadow-xl p-1.5 space-y-0.5 text-xs`}
                      >
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => void handleRetryUserMessage(msg)}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 font-semibold text-[#D94A56] hover:bg-[#D94A56]/10 transition-colors text-left"
                        >
                          <RotateCcw className="w-4 h-4 shrink-0" />
                          <span>Retry</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActionMenuMsgId(null);
                            setReplyTo(msg);
                          }}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium text-[#3B4252] dark:text-[#D6D6DF] hover:bg-[#F4F6FB] dark:hover:bg-white/5 transition-colors text-left"
                        >
                          <Reply className="w-4 h-4 shrink-0" />
                          <span>Reply</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActionMenuMsgId(null);
                            setEditingId(msg.id);
                            setEditDraft(activeText);
                          }}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium text-[#3B4252] dark:text-[#D6D6DF] hover:bg-[#F4F6FB] dark:hover:bg-white/5 transition-colors text-left"
                        >
                          <Edit3 className="w-4 h-4 shrink-0" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setActionMenuMsgId(null);
                            onDeleteMessage(target, msg.id);
                          }}
                          className="w-full min-h-[40px] px-3 py-2 rounded-xl flex items-center gap-2.5 font-medium text-red-600 dark:text-red-400 hover:bg-red-500/10 transition-colors text-left"
                        >
                          <Trash2 className="w-4 h-4 shrink-0" />
                          <span>Delete</span>
                        </button>
                      </div>
                    )}
                    {!isUser && activeGroup && speaker && (
                      <div className="text-[11px] font-semibold text-[#D94A56] mb-0.5">
                        {speaker.name}
                      </div>
                    )}

                    {quotedMsg && (
                      <div
                        className={`mb-1.5 rounded-lg px-2.5 py-1 text-xs border-l-2 border-current opacity-85 line-clamp-1 ${
                          isUser ? 'bg-black/15' : 'bg-[#F4F6FB] dark:bg-black/15'
                        }`}
                      >
                        {stripChatPhotoTags(stripVoiceNoteTags(getActiveMessageText(quotedMsg)))}
                      </div>
                    )}

                    {/* Inline Image Attachment */}
                    {msg.imageUrl && (
                      <div className="relative mb-2">
                        <button
                          type="button"
                          onClick={() =>
                            setLightboxImage({ src: msg.imageUrl!, alt: 'Chat attachment' })
                          }
                          aria-label="Enlarge attached photo"
                          className="block w-full rounded-xl overflow-hidden focus:outline-none focus:ring-2 focus:ring-[#D94A56]"
                        >
                          <img
                            src={msg.imageUrl}
                            alt="Chat attachment"
                            className="max-h-72 w-full rounded-xl object-cover hover:opacity-95 transition-opacity"
                          />
                        </button>
                      </div>
                    )}

                    {/* Multimodal File & Image Attachments */}
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="mb-2 space-y-1.5">
                        {msg.attachments.map((att) => {
                          const isImg = att.mimeType.startsWith('image/');
                          const imgSrc =
                            att.storageUrl ||
                            (isImg && att.dataBase64
                              ? `data:${att.mimeType};base64,${att.dataBase64}`
                              : '');
                          if (isImg && imgSrc) {
                            return (
                              <button
                                key={att.id}
                                type="button"
                                onClick={() => setLightboxImage({ src: imgSrc, alt: att.name })}
                                aria-label={`Enlarge ${att.name}`}
                                className="block w-full rounded-xl overflow-hidden focus:outline-none focus:ring-2 focus:ring-[#D94A56]"
                              >
                                <img
                                  src={imgSrc}
                                  alt={att.name}
                                  className="max-h-72 w-full rounded-xl object-cover hover:opacity-95 transition-opacity"
                                />
                              </button>
                            );
                          }
                          const chipBody = (
                            <div
                              className={`flex items-center justify-between gap-2 rounded-xl border px-2.5 py-1.5 text-xs ${
                                isUser
                                  ? 'border-white/25 bg-black/15 text-white'
                                  : 'border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5]'
                              }`}
                            >
                              <div className="flex items-center gap-2 min-w-0">
                                <FileText className="w-3.5 h-3.5 shrink-0 opacity-85" />
                                <span className="truncate font-medium">{att.name}</span>
                              </div>
                              <span className="text-[10px] opacity-80 font-mono-tabular shrink-0">
                                {formatAttachmentSize(att.sizeBytes)}
                              </span>
                            </div>
                          );
                          return att.storageUrl ? (
                            <a
                              key={att.id}
                              href={att.storageUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="block hover:opacity-90 transition-opacity"
                            >
                              {chipBody}
                            </a>
                          ) : (
                            <div key={att.id}>{chipBody}</div>
                          );
                        })}
                      </div>
                    )}

                    {msg.videoUrl && (
                      <video
                        src={msg.videoUrl}
                        controls
                        autoPlay
                        loop
                        muted
                        playsInline
                        className="mb-2 max-h-72 w-full rounded-xl"
                      />
                    )}

                    {(() => {
                      const voiceNoteData =
                        msg.voiceNote ||
                        (msg.audioUrl
                          ? {
                              audioDataUrl: msg.audioUrl,
                              durationSec: 0,
                              transcript: activeText,
                              voiceName: speaker?.voiceName || '',
                            }
                          : undefined);

                      if (isEditing) {
                        return (
                          <div className="space-y-2 min-w-[220px] sm:min-w-[300px]">
                            <textarea
                              value={editDraft}
                              onChange={(e) => setEditDraft(e.target.value)}
                              rows={3}
                              aria-label="Edit message text"
                              className={`w-full rounded-xl p-2 text-sm ${
                                isUser
                                  ? 'bg-black/20 text-white placeholder:text-white/60'
                                  : 'bg-[#F4F6FB] dark:bg-black/20 text-[#111318] dark:text-[#F2F2F5] border border-[#E1E6F0] dark:border-[#272730]'
                              }`}
                            />
                            <div className="flex justify-end gap-2">
                              <button
                                type="button"
                                onClick={() => setEditingId(null)}
                                className="px-2.5 py-1 rounded-lg text-xs"
                              >
                                Cancel
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  if (editDraft.trim() && target) {
                                    onUpdateMessage(target, msg.id, (m) => ({
                                      ...m,
                                      variants: m.variants.map((v, idx2) =>
                                        idx2 === m.activeVariantIndex ? editDraft.trim() : v
                                      ),
                                    }));
                                  }
                                  setEditingId(null);
                                }}
                                className="px-3 py-1 rounded-lg text-xs font-semibold bg-[#111318] dark:bg-[#0E0E11] text-white"
                              >
                                Save
                              </button>
                            </div>
                          </div>
                        );
                      }

                      if (voiceNoteData) {
                        const voiceNoteSrc =
                          voiceNoteData.audioUrl || voiceNoteData.audioDataUrl || '';
                        if (voiceNoteSrc) {
                          return (
                            <VoiceNotePlayer
                              id={msg.id}
                              src={voiceNoteSrc}
                              durationSec={voiceNoteData.durationSec}
                              transcript={
                                isUser
                                  ? stripChatPhotoTags(stripVoiceNoteTags(voiceNoteData.transcript || activeText))
                                  : stripLeadingTimestampBracket(
                                      stripChatPhotoTags(stripVoiceNoteTags(voiceNoteData.transcript || activeText))
                                    )
                              }
                              voiceName={voiceNoteData.voiceName}
                              title={`${speaker?.name || 'Soul'} Voice Note`}
                              isUserBubble={isUser}
                              className="my-0.5 w-full"
                            />
                          );
                        }
                      }

                      if (msg.callTranscript) {
                        const isExpanded = Boolean(expandedCallMsgIds[msg.id]);
                        return (
                          <div className="space-y-1.5 min-w-[200px]">
                            <div className="flex items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5 font-medium text-xs sm:text-[13px]">
                                <Phone className="w-3.5 h-3.5 text-[#D94A56] shrink-0" />
                                <span>{activeText}</span>
                              </div>
                            </div>
                            <button
                              type="button"
                              aria-expanded={isExpanded}
                              onClick={() =>
                                setExpandedCallMsgIds((prev) => ({
                                  ...prev,
                                  [msg.id]: !prev[msg.id],
                                }))
                              }
                              className="inline-flex items-center gap-1 text-[11px] font-medium text-[#D94A56] hover:underline"
                            >
                              {isExpanded ? (
                                <>
                                  <ChevronUp className="w-3.5 h-3.5" />
                                  <span>Hide transcript</span>
                                </>
                              ) : (
                                <>
                                  <ChevronDown className="w-3.5 h-3.5" />
                                  <span>View transcript</span>
                                </>
                              )}
                            </button>
                            {isExpanded && (
                              <div className="mt-1 rounded-xl border border-[#E1E6F0] dark:border-[#2E2E3A] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2.5 py-2 text-[11px] leading-relaxed text-[#2C3240] dark:text-[#D5D5DF] whitespace-pre-wrap max-h-60 overflow-y-auto">
                                {msg.callTranscript}
                              </div>
                            )}
                          </div>
                        );
                      }

                      return renderWhatsAppText(activeText);
                    })()}

                    {msg.urlPreviews && msg.urlPreviews.length > 0 && (
                      <div className="mt-2 space-y-1.5">
                        {msg.urlPreviews.map((preview, pIdx) => (
                          <a
                            key={pIdx}
                            href={preview.url}
                            target="_blank"
                            rel="noreferrer"
                            className={`block rounded-xl border p-2.5 hover:border-[#D94A56] transition-colors ${
                              isUser
                                ? 'border-white/25 bg-black/15'
                                : 'border-[#E1E6F0] dark:border-[#2E2E3A] bg-[#F4F6FB] dark:bg-[#0E0E11]'
                            }`}
                          >
                            <div className="flex items-start justify-between gap-2 text-xs">
                              <div className="min-w-0">
                                <div className="text-[10px] font-semibold uppercase tracking-wide opacity-75">
                                  {preview.siteName || 'Link Reader'}
                                </div>
                                <div className="font-semibold line-clamp-1">{preview.title}</div>
                                <div className="text-[11px] opacity-80 line-clamp-2 mt-0.5">
                                  {preview.description}
                                </div>
                              </div>
                              <ExternalLink className="w-3.5 h-3.5 shrink-0 opacity-75 mt-0.5" />
                            </div>
                          </a>
                        ))}
                      </div>
                    )}

                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-2 pt-1.5 border-t border-black/10 dark:border-white/10 flex flex-wrap gap-1.5">
                        {msg.sources.map((src, sIdx) => (
                          <a
                            key={sIdx}
                            href={src.url || src.uri}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2 py-0.5 text-[10px] text-[#3B4252] dark:text-[#D4D4DF] hover:border-[#D94A56] transition-colors max-w-full"
                          >
                            <Globe className="w-2.5 h-2.5 text-[#D94A56] shrink-0" />
                            <span className="truncate max-w-[210px]">{src.title}</span>
                          </a>
                        ))}
                      </div>
                    )}

                    <div
                      className={`mt-1 flex items-center justify-end gap-1 text-[10px] font-mono-tabular ${
                        isUser ? 'text-white/80' : 'text-[#5F677A] dark:text-[#9898A6]'
                      }`}
                    >
                      <span>
                        {new Date(msg.createdAt).toLocaleTimeString([], {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </span>
                      {isUser && <CheckCheck className="w-3 h-3" />}
                    </div>

                    {msg.reactions && msg.reactions.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {msg.reactions.map((emoji, rIdx) => (
                          <span
                            key={rIdx}
                            className="rounded-full bg-[#F4F6FB] dark:bg-[#0E0E11] border border-[#E1E6F0] dark:border-[#272730] px-1.5 py-0.5 text-xs shadow-sm"
                          >
                            {emoji}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>

                  {!isUser && msg.actionEvents && msg.actionEvents.length > 0 && (
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      {msg.actionEvents.map((ev, evIdx) => {
                        const BadgeIcon =
                          ev.type === 'schedule_created'
                            ? Calendar
                            : ev.type === 'memory_pinned'
                              ? Pin
                              : BookOpen;
                        const prefix =
                          ev.type === 'schedule_created'
                            ? 'Scheduled'
                            : ev.type === 'memory_pinned'
                              ? 'Pinned memory'
                              : 'Lorebook updated';
                        return (
                          <span
                            key={`${ev.type}-${evIdx}`}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-[#E1E6F0] dark:border-[#D94A56]/35 bg-[#F4F6FB] dark:bg-[#0E0E11] px-2.5 py-1 text-[11px] text-[#3B4252] dark:text-[#E4E4EC]"
                          >
                            <BadgeIcon className="w-3 h-3 text-[#D94A56] shrink-0" />
                            <span className="font-semibold text-[#111318] dark:text-white">
                              {prefix}:
                            </span>
                            <span className="truncate max-w-[220px]">{ev.label}</span>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {!isUser && msg.actionProposals && msg.actionProposals.length > 0 && (
                    <div className="w-full space-y-2 mt-1">
                      {msg.actionProposals.map((prop) => (
                        <ActionProposalCard
                          key={prop.id}
                          proposal={prop}
                          soulName={speaker?.name || 'Soul'}
                          onApprove={(edited) =>
                            handleApproveActionProposal(msg.id, prop.id, edited)
                          }
                          onDismiss={() => handleDismissActionProposal(msg.id, prop.id)}
                        />
                      ))}
                    </div>
                  )}

                  {!isUser && msg.workspaceReconnectCards && msg.workspaceReconnectCards.length > 0 && (
                    <div className="w-full space-y-2 mt-1">
                      {msg.workspaceReconnectCards.map((card, wIdx) => (
                        <WorkspaceReconnectCard
                          key={wIdx}
                          card={card}
                          onReconnect={() => {
                            window.dispatchEvent(new CustomEvent('soul:open-connected-accounts'));
                          }}
                        />
                      ))}
                    </div>
                  )}

                  {!isUser && msg.taskCards && msg.taskCards.length > 0 && (
                    <div className="w-full space-y-2 mt-1">
                      {msg.taskCards.map((card, tIdx) => (
                        <TaskChecklistCard
                          key={tIdx}
                          card={card}
                          onToggleTask={async (task, nextCompleted) => {
                            if (!target) return;
                            const resp = await fetch('/api/workspace/tasks/toggle', {
                              method: 'POST',
                              headers: { 'Content-Type': 'application/json' },
                              credentials: 'include',
                              body: JSON.stringify({
                                taskId: task.id,
                                tasklistId: task.tasklistId,
                                completed: nextCompleted,
                              }),
                            });
                            if (!resp.ok) return;
                            onUpdateMessage(target, msg.id, (m) => ({
                              ...m,
                              taskCards: (m.taskCards || []).map((c, idx) =>
                                idx === tIdx
                                  ? {
                                      ...c,
                                      tasks: c.tasks.map((item) =>
                                        item.id === task.id
                                          ? {
                                              ...item,
                                              status: nextCompleted ? 'completed' : 'needsAction',
                                            }
                                          : item
                                      ),
                                    }
                                  : c
                              ),
                            }));
                          }}
                        />
                      ))}
                    </div>
                  )}

                  {!isUser && msg.calendarEventCards && msg.calendarEventCards.length > 0 && (
                    <div className="w-full space-y-2 mt-1">
                      {msg.calendarEventCards.map((ev, evIdx) => (
                        <CalendarEventCard key={evIdx} event={ev} />
                      ))}
                    </div>
                  )}

                  {!isUser && msg.gmailComposeCards && msg.gmailComposeCards.length > 0 && (
                    <div className="w-full space-y-2 mt-1">
                      {msg.gmailComposeCards.map((card) => (
                        <GmailComposeCard
                          key={card.id}
                          card={card}
                          onSend={async (cardId, payload) => {
                            if (!target) return;
                            onUpdateMessage(target, msg.id, (m) => ({
                              ...m,
                              gmailComposeCards: (m.gmailComposeCards || []).map((c) =>
                                c.id === cardId ? { ...c, status: 'sending', error: undefined } : c
                              ),
                            }));
                            try {
                              const resp = await fetch('/api/workspace/gmail/send', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                credentials: 'include',
                                body: JSON.stringify(payload),
                              });
                              const data = (await resp.json().catch(() => ({}))) as {
                                error?: string;
                              };
                              if (!resp.ok) {
                                throw new Error(data.error || `Send failed (${resp.status})`);
                              }
                              onUpdateMessage(target, msg.id, (m) => ({
                                ...m,
                                gmailComposeCards: (m.gmailComposeCards || []).map((c) =>
                                  c.id === cardId
                                    ? { ...c, ...payload, status: 'sent', error: undefined }
                                    : c
                                ),
                              }));
                            } catch (err) {
                              onUpdateMessage(target, msg.id, (m) => ({
                                ...m,
                                gmailComposeCards: (m.gmailComposeCards || []).map((c) =>
                                  c.id === cardId
                                    ? {
                                        ...c,
                                        status: 'failed',
                                        error: err instanceof Error ? err.message : String(err),
                                      }
                                    : c
                                ),
                              }));
                            }
                          }}
                          onSaveDraft={async (cardId, payload) => {
                            if (!target) return;
                            try {
                              const resp = await fetch('/api/workspace/gmail/draft', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                credentials: 'include',
                                body: JSON.stringify(payload),
                              });
                              const data = (await resp.json().catch(() => ({}))) as {
                                error?: string;
                              };
                              if (!resp.ok) {
                                throw new Error(data.error || `Save draft failed (${resp.status})`);
                              }
                              onUpdateMessage(target, msg.id, (m) => ({
                                ...m,
                                gmailComposeCards: (m.gmailComposeCards || []).map((c) =>
                                  c.id === cardId
                                    ? { ...c, ...payload, status: 'saved_draft', error: undefined }
                                    : c
                                ),
                              }));
                            } catch (err) {
                              onUpdateMessage(target, msg.id, (m) => ({
                                ...m,
                                gmailComposeCards: (m.gmailComposeCards || []).map((c) =>
                                  c.id === cardId
                                    ? {
                                        ...c,
                                        status: 'failed',
                                        error: err instanceof Error ? err.message : String(err),
                                      }
                                    : c
                                ),
                              }));
                            }
                          }}
                          onDiscard={(cardId) => {
                            if (!target) return;
                            onUpdateMessage(target, msg.id, (m) => ({
                              ...m,
                              gmailComposeCards: (m.gmailComposeCards || []).map((c) =>
                                c.id === cardId ? { ...c, status: 'discarded' } : c
                              ),
                            }));
                          }}
                        />
                      ))}
                    </div>
                  )}

                  {/* Message Action Toolbar (subtle, reveals on hover/touch) */}
                  {!isEditing && target && (
                    <div className="mt-1 flex flex-wrap items-center gap-0.5 px-1 text-xs text-[#5F677A] dark:text-[#9898A6] opacity-85 group-hover:opacity-100 transition-opacity">
                      {!isUser && msg.variants.length > 1 && (
                        <div className="flex items-center gap-0.5 mr-1">
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateMessage(target, msg.id, (m) => ({
                                ...m,
                                activeVariantIndex:
                                  (m.activeVariantIndex - 1 + m.variants.length) %
                                  m.variants.length,
                              }))
                            }
                            aria-label="Previous response variant"
                            className="p-1 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5"
                          >
                            <ChevronLeft className="w-3.5 h-3.5" />
                          </button>
                          <span className="font-mono-tabular text-[11px]">
                            {msg.activeVariantIndex + 1}/{msg.variants.length}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              onUpdateMessage(target, msg.id, (m) => ({
                                ...m,
                                activeVariantIndex:
                                  (m.activeVariantIndex + 1) % m.variants.length,
                              }))
                            }
                            aria-label="Next response variant"
                            className="p-1 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5"
                          >
                            <ChevronRight className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() =>
                          setReactPickerMsgId(reactPickerMsgId === msg.id ? null : msg.id)
                        }
                        aria-label="React with emoji"
                        className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5"
                      >
                        <Smile className="w-3.5 h-3.5" />
                      </button>

                      <button
                        type="button"
                        onClick={() => setReplyTo(msg)}
                        aria-label="Reply to message"
                        className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5"
                      >
                        <Reply className="w-3.5 h-3.5" />
                      </button>

                      {!isUser && speaker && (
                        <button
                          type="button"
                          onClick={() => handleRegenerate(msg)}
                          disabled={isStreaming}
                          aria-label={`Swipe regenerate ${speaker.name}`}
                          className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5 disabled:opacity-40"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => {
                          setEditingId(msg.id);
                          setEditDraft(activeText);
                        }}
                        aria-label="Edit message"
                        className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>

                      {!activeGroup && activeSoul && (
                        <button
                          type="button"
                          onClick={() => onCreateBranch(activeSoul.id, msg.id)}
                          aria-label="Fork new branch from here"
                          title="Fork chat branch from here"
                          className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5"
                        >
                          <GitBranch className="w-3.5 h-3.5" />
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => onDeleteMessage(target, msg.id)}
                        aria-label="Delete message"
                        className="p-1.5 rounded-lg hover:bg-red-500/10 hover:text-red-500 dark:hover:text-red-400"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>

                      {reactPickerMsgId === msg.id && (
                        <div className="ml-1 flex items-center gap-1 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] px-2 py-1 shadow-md">
                          {REACTION_CHOICES.map((em) => (
                            <button
                              key={em}
                              type="button"
                              onClick={() => {
                                onUpdateMessage(target, msg.id, (m) => ({
                                  ...m,
                                  reactions: Array.from(new Set([...(m.reactions || []), em])),
                                }));
                                setReactPickerMsgId(null);
                              }}
                              className="hover:scale-125 transition-transform"
                            >
                              {em}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            </React.Fragment>
          );
        })}

        {isStreaming &&
          !isGeneratingVoiceNote &&
          !isGeneratingChatPhoto &&
          (streamingSpeaker || fallbackSoul) && (
          <div className="flex gap-2 sm:gap-2.5 max-w-2xl mx-auto justify-start">
            <SoulAvatar
              name={(streamingSpeaker || fallbackSoul).name}
              src={(streamingSpeaker || fallbackSoul).avatarUrl}
              size="sm"
            />
            <div className="rounded-2xl rounded-bl-sm px-3.5 py-2 sm:px-4 sm:py-2.5 bg-white dark:bg-[#1C1C22] border border-[#E1E6F0] dark:border-[#272730] shadow-sm">
              {streamingText ? (
                renderWhatsAppText(streamingText)
              ) : retryStatus ? (
                <div className="flex items-center gap-2.5 text-xs">
                  <span className="h-2 w-2 rounded-full bg-amber-500 dark:bg-amber-400 animate-pulse shrink-0" />
                  <span className="text-[#5F677A] dark:text-[#9898A6]">
                    {retryStatus.reason} — retrying (attempt {retryStatus.attempt})…
                    {queuedCount > 0 ? ` · ${queuedCount} queued` : ''}
                  </span>
                  <button
                    type="button"
                    onClick={cancelActivePipeline}
                    className="px-2.5 py-1 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-white/5 text-[#111318] dark:text-[#F2F2F5] hover:border-[#D94A56] text-[11px] font-medium shrink-0"
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <span className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                  Typing…{queuedCount > 0 ? ` (${queuedCount} queued)` : ''}
                </span>
              )}
            </div>
          </div>
        )}

        {isGeneratingChatPhoto && (
          <div className="flex gap-2 sm:gap-2.5 max-w-2xl mx-auto justify-start">
            <SoulAvatar
              name={(streamingSpeaker || activeSoul)?.name || 'Soul'}
              src={(streamingSpeaker || activeSoul)?.avatarUrl}
              size="sm"
            />
            <div className="rounded-2xl rounded-bl-sm px-3.5 py-2 sm:px-4 sm:py-2.5 bg-white dark:bg-[#1C1C22] border border-[#E1E6F0] dark:border-[#272730] text-[#111318] dark:text-[#F2F2F5] shadow-sm">
              <div className="flex items-center gap-2 text-xs text-[#5F677A] dark:text-[#9898A6]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56] shrink-0" />
                <span>snapping a photo…</span>
              </div>
            </div>
          </div>
        )}

        {isGeneratingVoiceNote && (
          <div className="flex gap-2 sm:gap-2.5 max-w-2xl mx-auto justify-start">
            <SoulAvatar
              name={(streamingSpeaker || activeSoul)?.name || 'Soul'}
              src={(streamingSpeaker || activeSoul)?.avatarUrl}
              size="sm"
            />
            <div className="rounded-2xl rounded-bl-sm px-3.5 py-2 sm:px-4 sm:py-2.5 bg-white dark:bg-[#1C1C22] border border-[#E1E6F0] dark:border-[#272730] text-[#111318] dark:text-[#F2F2F5] shadow-sm">
              <div className="flex items-center gap-2 text-xs text-[#5F677A] dark:text-[#9898A6]">
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56] shrink-0" />
                <span>recording voice note</span>
              </div>
            </div>
          </div>
        )}

        {errorMsg && (
          <div
            role="alert"
            className="max-w-2xl mx-auto rounded-2xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-4 py-3 text-sm text-red-700 dark:text-red-300 flex items-center justify-between gap-3 shadow-sm"
          >
            <span>{errorMsg}</span>
            <div className="flex items-center gap-2 shrink-0">
              {lastFailedPromptRef.current && fallbackSoul && (
                <button
                  type="button"
                  onClick={() => {
                    const prompt = lastFailedPromptRef.current;
                    lastFailedPromptRef.current = null;
                    setErrorMsg(null);
                    if (prompt) {
                      void generateResponseForSoul(fallbackSoul, messages, prompt);
                    }
                  }}
                  className="px-3 py-1 rounded-lg text-xs font-semibold bg-[#D94A56] hover:bg-[#C33B47] text-white transition-colors"
                >
                  Retry
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  lastFailedPromptRef.current = null;
                  setErrorMsg(null);
                }}
                className="px-3 py-1 rounded-lg text-xs font-medium bg-red-500/15 hover:bg-red-500/25 transition-colors"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        <div ref={scrollAnchorRef} />
      </div>

      {/* Group Manual Speaker Cue (compact when manual mode or cueing a specific Soul) */}
      {activeGroup && groupSouls.length > 0 && activeGroup.turnMode === 'manual' && (
        <div className="relative z-10 shrink-0 px-3 sm:px-6 py-1.5 border-t border-[#E1E6F0] dark:border-[#272730] bg-white/95 dark:bg-[#16161B] flex items-center gap-2 overflow-x-auto">
          <span className="text-[11px] text-[#5F677A] dark:text-[#9898A6] shrink-0">Cue next:</span>
          {groupSouls.map((soul) => (
            <button
              key={soul.id}
              type="button"
              onClick={() => void generateResponseForSoul(soul, messages, activeGroup.scenario)}
              disabled={isStreaming}
              className="px-2.5 py-1 rounded-xl text-xs font-medium border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] text-[#111318] dark:text-[#F2F2F5] hover:border-[#D94A56] shrink-0 disabled:opacity-40"
            >
              {soul.name}
            </button>
          ))}
        </div>
      )}

      {/* Sleek Decluttered Composer */}
      <div className="relative z-10 shrink-0 px-2.5 sm:px-6 py-2 sm:py-2.5 border-t border-[#E1E6F0] dark:border-[#272730] bg-white/95 backdrop-blur dark:bg-[#16161B] space-y-2">

        {/* @Mention Autocomplete inside Group Chats */}
        {mentionSuggestions.length > 0 && (
          <div className="max-w-2xl mx-auto rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-1.5 flex flex-wrap gap-1.5 text-xs shadow-lg">
            {mentionSuggestions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() =>
                  setDraft((prev) => prev.replace(/@([^\s]*)$/, `@${s.name} `))
                }
                className="px-2.5 py-1 rounded-lg bg-[#F4F6FB] dark:bg-[#1C1C22] hover:border-[#D94A56] border border-[#E1E6F0] dark:border-[#272730] flex items-center gap-1.5 text-[#111318] dark:text-[#F2F2F5]"
              >
                <SoulAvatar name={s.name} src={s.avatarUrl} size="xs" />
                <span>@{s.name}</span>
              </button>
            ))}
          </div>
        )}

        {/* Active mode indicators & attachment queue (only rendered when active) */}
        {(oocMode || replyTo || pendingImageUrl || pendingAttachments.length > 0 || isProcessingAttachment) && (
          <div className="max-w-2xl mx-auto space-y-1.5">
            {(oocMode || replyTo || pendingImageUrl) && (
              <div className="flex items-center justify-between gap-2 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-1.5 text-xs">
                <div className="flex items-center gap-2 min-w-0">
                  {oocMode && (
                    <span className="px-2 py-0.5 rounded bg-amber-600 text-white font-semibold shrink-0">
                      OOC Direction
                    </span>
                  )}
                  {replyTo && (
                    <span className="truncate text-[#5F677A] dark:text-[#9898A6]">
                      Replying to: {stripVoiceNoteTags(getActiveMessageText(replyTo))}
                    </span>
                  )}
                  {pendingImageUrl && (
                    <div className="flex items-center gap-2">
                      <img
                        src={pendingImageUrl}
                        alt="Upload preview"
                        className="h-8 w-8 rounded-lg object-cover"
                      />
                      <span>Photo ready (Vision)</span>
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setOocMode(false);
                    setReplyTo(null);
                    setPendingImageUrl(null);
                  }}
                  aria-label="Clear mode or reply"
                >
                  <X className="w-4 h-4 text-[#5F677A] dark:text-[#9898A6]" />
                </button>
              </div>
            )}

            {(pendingAttachments.length > 0 || isProcessingAttachment) && (
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2.5 py-2 text-xs">
                {pendingAttachments.map((att) => (
                  <div
                    key={att.id}
                    className="flex items-center gap-2 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#18181B] px-2 py-1 max-w-[230px]"
                  >
                    {att.previewDataUrl ? (
                      <img
                        src={att.previewDataUrl}
                        alt={att.name}
                        className="h-7 w-7 rounded object-cover shrink-0"
                      />
                    ) : (
                      <FileText className="w-4 h-4 text-[#D94A56] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="truncate font-medium text-[#111318] dark:text-[#F2F2F5]">
                        {att.name}
                      </div>
                      <div className="text-[10px] text-[#5F677A] dark:text-[#9898A6] font-mono-tabular">
                        {formatAttachmentSize(att.sizeBytes)}
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setPendingAttachments((prev) => prev.filter((item) => item.id !== att.id))
                      }
                      aria-label={`Remove ${att.name}`}
                      className="p-0.5 rounded hover:bg-black/5 dark:hover:bg-white/10 text-[#5F677A] dark:text-[#9898A6]"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                ))}
                {isProcessingAttachment && (
                  <div className="flex items-center gap-1.5 text-[11px] text-[#5F677A] dark:text-[#9898A6] px-1">
                    <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56]" />
                    <span>Preparing file…</span>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Consolidated "+" Quick Actions & Media Tray */}
        {attachOpen && (
          <div className="max-w-2xl mx-auto rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-3 space-y-2.5 text-xs shadow-xl">
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                className="px-2.5 py-1.5 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] hover:border-[#D94A56] flex items-center gap-1.5"
              >
                <ImagePlus className="w-3.5 h-3.5 text-[#D94A56]" />
                <span>Attach Image / File</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setOocMode((m) => !m);
                  setAttachOpen(false);
                }}
                className={`px-2.5 py-1.5 rounded-lg font-medium border ${
                  oocMode
                    ? 'border-amber-400 bg-amber-50 text-amber-800 dark:border-amber-500 dark:bg-amber-500/20 dark:text-amber-200'
                    : 'border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] text-[#3B4252] dark:text-[#D6D6DF]'
                }`}
              >
                OOC Scene Cue
              </button>

              {!activeGroup && activeSoul && (
                <>
                  <button
                    type="button"
                    onClick={() => void handleRequestVoiceNote()}
                    className="px-2.5 py-1.5 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] text-[#C33B47] dark:text-[#D94A56] hover:border-[#D94A56] font-semibold flex items-center gap-1.5"
                  >
                    <Volume2 className="w-3.5 h-3.5" />
                    Voice Note
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleProactive('thought')}
                    className="px-2.5 py-1.5 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] text-[#3B4252] dark:text-[#D6D6DF] hover:border-[#D94A56] flex items-center gap-1.5"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#D94A56]" />
                    Thought Bubble
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        <input
          ref={photoInputRef}
          type="file"
          multiple
          accept={ACCEPTED_CHAT_ATTACHMENT_TYPES}
          onChange={handlePhotoAttach}
          className="hidden"
        />

        {/* Minimal WhatsApp/iMessage Composer Row */}
        <div className="max-w-2xl mx-auto flex items-end gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={() => setAttachOpen((o) => !o)}
            aria-label="Open media and quick actions"
            className="min-h-[44px] min-w-[40px] sm:min-w-[44px] shrink-0 rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] text-[#5F677A] dark:text-[#9898A6] flex items-center justify-center hover:text-[#D94A56]"
          >
            <Plus className={`w-5 h-5 transition-transform ${attachOpen ? 'rotate-45' : ''}`} />
          </button>

          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            disabled={isProcessingAttachment}
            aria-label="Attach screenshot, PDF, or file"
            title="Attach screenshot, photo, PDF, or code/text file"
            className="min-h-[44px] min-w-[40px] sm:min-w-[44px] shrink-0 rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] text-[#5F677A] dark:text-[#9898A6] flex items-center justify-center hover:text-[#D94A56] disabled:opacity-40"
          >
            <Paperclip className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          <button
            type="button"
            onClick={handleToggleWebSearch}
            aria-label="Toggle live web search"
            aria-pressed={effectiveWebSearchEnabled}
            title={
              effectiveWebSearchEnabled
                ? 'Live Web Search is ON for this Soul'
                : 'Enable Live Web Search for this Soul'
            }
            className={`min-h-[44px] min-w-[40px] sm:min-w-[44px] shrink-0 rounded-2xl flex items-center justify-center border transition-colors ${
              effectiveWebSearchEnabled
                ? 'bg-[#D94A56]/15 border-[#D94A56] text-[#D94A56]'
                : 'border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]'
            }`}
          >
            <Globe className="w-4 h-4 sm:w-5 sm:h-5" />
          </button>

          <button
            type="button"
            onClick={() => void toggleVoiceRecording()}
            disabled={isTranscribing || isStreaming}
            aria-label={isRecording ? 'Stop recording voice note' : 'Record voice note'}
            className={`min-h-[44px] min-w-[40px] sm:min-w-[44px] shrink-0 rounded-2xl flex items-center justify-center border transition-colors ${
              isRecording
                ? 'bg-[#D94A56] text-white border-[#D94A56]'
                : 'border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]'
            }`}
          >
            {isRecording ? <MicOff className="w-5 h-5" /> : <Mic className="w-5 h-5" />}
          </button>

          <div className="flex-1 relative">
            <textarea
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value);
                e.target.style.height = 'auto';
                e.target.style.height = `${Math.min(e.target.scrollHeight, 132)}px`;
              }}
              onPaste={handleComposerPaste}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  void handleSend();
                }
              }}
              rows={1}
              placeholder={
                oocMode
                  ? 'Live OOC scene direction…'
                  : isTranscribing
                    ? 'Transcribing voice note…'
                      : activeGroup
                        ? `Text ${activeGroup.title}…`
                        : `Text ${activeSoul?.name || 'Soul'}…`
              }
              aria-label="Message input"
              className="w-full min-h-[42px] sm:min-h-[44px] max-h-32 resize-none rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 sm:px-3.5 py-2 sm:py-2.5 text-[13.5px] sm:text-[15px] leading-[21px] sm:leading-[22px] placeholder:truncate focus:outline-none focus:ring-2 focus:ring-[#D94A56]"
            />
          </div>

          {isStreaming && !draft.trim() && !pendingImageUrl && pendingAttachments.length === 0 ? (
            <button
              type="button"
              onClick={cancelActivePipeline}
              aria-label="Stop generating response"
              className="min-h-[44px] min-w-[44px] shrink-0 rounded-2xl bg-[#111318] dark:bg-[#272730] text-white flex items-center justify-center"
            >
              <Square className="w-4 h-4 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => void handleSend()}
              disabled={(!draft.trim() && !pendingImageUrl && pendingAttachments.length === 0) || isProcessingAttachment}
              aria-label="Send message"
              className="min-h-[44px] min-w-[44px] shrink-0 rounded-2xl bg-[#D94A56] hover:bg-[#C33B47] text-white flex items-center justify-center disabled:opacity-40 shadow-sm"
            >
              <Send className="w-4 h-4" />
            </button>
          )}
        </div>
      </div>

      {/* Image Lightbox Modal */}
      {lightboxImage && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={lightboxImage.alt}
          onClick={() => setLightboxImage(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/85 p-4"
        >
          <button
            type="button"
            onClick={() => setLightboxImage(null)}
            aria-label="Close image preview"
            className="absolute top-4 right-4 min-h-[40px] min-w-[40px] rounded-xl bg-[#18181B] border border-[#27272F] text-white flex items-center justify-center hover:border-[#D94A56]"
          >
            <X className="w-5 h-5" />
          </button>
          <img
            src={lightboxImage.src}
            alt={lightboxImage.alt}
            onClick={(e) => e.stopPropagation()}
            className="max-h-[88vh] max-w-[92vw] rounded-2xl object-contain shadow-2xl border border-[#27272F]"
          />
        </div>
      )}

      {/* Confirm Clear Chat History */}
      <ConfirmModal
        open={confirmClearOpen}
        title={activeGroup ? `Clear ${activeGroup.title}?` : `Clear chat with ${activeSoul?.name}?`}
        description="This removes visible messages in this thread. Long-term memories and the Mind Map remain intact unless cleared separately."
        confirmLabel="Clear Chat"
        tone="warning"
        onCancel={() => setConfirmClearOpen(false)}
        onConfirm={() => {
          setConfirmClearOpen(false);
          if (activeGroup) {
            onClearGroupMessages(activeGroup.id);
          } else if (activeSoul) {
            onResetThread(activeSoul.id);
          }
        }}
      />
    </div>
  );
};
