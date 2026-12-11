import type { GeminiVoiceId } from '../constants/geminiVoices.ts';

export type VoiceName = GeminiVoiceId;

export type GeminiModelId = string;

export type ThinkingMode = 'LOW' | 'MEDIUM' | 'HIGH';

export type DisplayPreset = 'balanced' | 'focused' | 'immersive';

export type ExpressionState =
  | 'neutral'
  | 'happy'
  | 'curious'
  | 'thoughtful'
  | 'amused'
  | 'caring'
  | 'surprised';

export type OutfitPreset = 'knit' | 'blazer' | 'hoodie' | 'linen';
export type AccessoryPreset = 'none' | 'glasses' | 'headphones';
export type RoomPreset = 'studio' | 'cafe' | 'conservatory' | 'loft';

export type AnchorAngle = 'front' | 'left' | 'right' | 'back';

export interface SoulVisualAnchors {
  front?: string;
  left?: string;
  right?: string;
  back?: string;
}

export interface AvatarConfig {
  hairColor: string;
  skinTone: string;
  eyeColor: string;
  outfit: OutfitPreset;
  accessory: AccessoryPreset;
  room: RoomPreset;
  expression: ExpressionState;
  portraitUrl?: string;
  starterPortraitId?: string;
  eyeY?: number;
  mouthY?: number;
  anchors?: SoulVisualAnchors;
  visualAnchorSpec?: string;
  visualSeed?: number;
  anchorLocked?: boolean;
}

export interface SoulTrait {
  label: string;
  locked: boolean;
}

export type VoiceNoteFrequency = 'off' | 'rare' | 'occasional' | 'frequent';

export interface ProactiveConfig {
  actOnItsOwn: boolean;
  directive: string;
  outreachDirective?: string;
  frequencyMinutes: number; // 0 = off, 1 = 1m demo, 15, 30, 60, 180, 360, 1440
  quietStart: string; // HH:MM
  quietEnd: string; // HH:MM
  sleepStart: string; // HH:MM
  wakeTime: string; // HH:MM
  allowVoiceNotes: boolean;
  voiceNoteFrequency: VoiceNoteFrequency;
  allowCalls: boolean;
  autoDiaryEnabled: boolean;
  googleCalendarSync: boolean;
  autoTrackPrune?: boolean;
}

export type MindMapLayerKey =
  | 'coreBeliefs'
  | 'emotionalTrajectory'
  | 'activeGoals'
  | 'relationshipDynamic'
  | 'openThreads'
  | 'learnedFacts';

export interface MindMapEvolutionEntry {
  id: string;
  timestamp: number;
  summary: string;
  layersChanged: MindMapLayerKey[];
}

export interface MindMapState {
  coreBeliefs: string[];
  emotionalTrajectory: string;
  activeGoals: string[];
  relationshipDynamic: string;
  openThreads: string[];
  learnedFacts: string[];
  evolutionLog: MindMapEvolutionEntry[];
  lastUpdatedAt: number;
}

export type ServicePermissionLevel = 'off' | 'read' | 'propose_actions';

export interface SoulServicePermissions {
  gmail: ServicePermissionLevel;
  calendar: ServicePermissionLevel;
  tasks: ServicePermissionLevel;
  drive: ServicePermissionLevel;
  contacts: ServicePermissionLevel;
  icsCalendar: ServicePermissionLevel;
  github: ServicePermissionLevel;
  localNotes: ServicePermissionLevel;
  customWebhook: ServicePermissionLevel;
}

export const DEFAULT_SOUL_PERMISSIONS: SoulServicePermissions = {
  gmail: 'off',
  calendar: 'read',
  tasks: 'read',
  drive: 'off',
  contacts: 'read',
  icsCalendar: 'off',
  github: 'off',
  localNotes: 'off',
  customWebhook: 'off',
};

export interface SoulPsychologyProfile {
  emotionalBaseline: string;
  attachmentStyle: string;
  triggers: string;
  stressResponse: string;
  copingMechanisms: string;
  vices: string;
  lovesObsessions: string;
  petPeeves: string;
  hardBoundaries: string;
}

export type TextCapitalizationStyle = 'natural' | 'lowercase' | 'expressive_caps' | 'proper';
export type TextPunctuationStyle = 'casual_minimal' | 'standard' | 'ellipses_dashes' | 'sharp_periods';
export type TextSlangLevel = 'none' | 'subtle' | 'moderate' | 'heavy';
export type TextLengthPreference = 'short_bursts' | 'balanced' | 'detailed';
export type EmojiRestraintLevel = 'never' | 'rare' | 'occasional' | 'expressive';

export interface SoulCadenceProfile {
  capitalization: TextCapitalizationStyle;
  punctuation: TextPunctuationStyle;
  slangLevel: TextSlangLevel;
  messageLength: TextLengthPreference;
  emojiRestraint: EmojiRestraintLevel;
  humorStyle: string;
  emotionalReactivity: string;
  signatureMannerisms: string;
}

export interface Soul {
  id: string;
  name: string;
  aliases?: string;
  agePresence?: string;
  tagline: string;
  avatarUrl: string;
  pronouns: string;
  relationship: string;
  category: string;
  // Fine-tuning, roots & core memory anchors
  backstory: string;
  worldview?: string;
  astrologySign?: string;
  temperament?: string;
  shadowTraits?: string;
  keyMemories: string;
  responseDirective: string;
  exampleMessage: string;
  greeting: string;
  // Identity, locked traits, psychology & learned context
  appearance: string;
  traits: SoulTrait[];
  interests: string[];
  psychology?: SoulPsychologyProfile;
  cadence?: SoulCadenceProfile;
  learnedContext: string;
  sharedNotes: string;
  authorsNote: string;
  mindMap: MindMapState;
  // Texting cadence & system tuning
  systemPromptOverride: string;
  dynamism: number; // 0.1 to 1.0
  // Voice (TTS & Live Call + Style Clone)
  voiceName: VoiceName;
  voiceStyle: string;
  vocalDelivery?: string;
  voiceLanguage: string;
  clonedVoiceProfile?: string;
  // Living Portrait + Proactive settings
  avatarConfig: AvatarConfig;
  proactive: ProactiveConfig;
  permissions?: SoulServicePermissions;
  isImportedCard?: boolean;
  createdAt: number;
  updatedAt: number;
}

export type MemoryCategory = 'fact' | 'episode' | 'preference' | 'relationship';
export type MemoryTier =
  | 'medium'
  | 'long'
  | 'cascaded'
  | 'archived_lorebook'
  | 'rolled_into_diary';

export interface MemoryItem {
  id: string;
  soulId: string;
  summary: string;
  category: MemoryCategory;
  tier: MemoryTier;
  importance: 1 | 2 | 3;
  pinned: boolean;
  embedding?: number[];
  createdAt: number;
  updatedAt?: number;
}

export interface DiaryEntry {
  id: string;
  soulId: string;
  dateStr: string;
  title: string;
  entry: string;
  mood: string;
  createdAt: number;
}

export interface JournalEntry {
  id: string;
  soulId: string; // 'global' or specific soul id
  title: string;
  keywords: string[];
  content: string;
  photoUrl?: string;
  pinnedAlways: boolean;
  createdAt: number;
}

export interface CalendarEvent {
  id: string;
  soulId: string;
  title: string;
  dateTimeISO: string;
  endDateTimeISO?: string;
  notes: string;
  source?: 'local' | 'google';
  googleEventId?: string;
}

export interface UrlPreviewCard {
  url: string;
  title: string;
  description: string;
  image?: string;
  siteName?: string;
}

export type ProposedActionType =
  | 'create_task'
  | 'complete_task'
  | 'create_calendar_event'
  | 'create_email_draft'
  | 'send_email'
  | 'gmail_compose_card'
  | 'gmail_confirm_action'
  | 'gmail_scope_upgrade'
  | 'calendar_events_card'
  | 'calendar_confirm_action'
  | 'tasks_checklist_card'
  | 'tasks_confirm_action'
  | 'workspace_scope_upgrade';

export interface GmailActionAttachmentMeta {
  filename: string;
  mimeType?: string;
  contentText?: string;
  contentBase64?: string;
  attachmentId?: string;
  sourceMessageId?: string;
  size?: number;
}

export interface GmailConfirmItemMeta {
  id: string;
  subject?: string;
  sender?: string;
  to?: string;
  date?: string;
  snippet?: string;
}

export interface CalendarCardAttendeeMeta {
  email: string;
  displayName?: string;
  responseStatus: string;
  self?: boolean;
  organizer?: boolean;
  optional?: boolean;
  comment?: string;
}

export interface CalendarCardEventMeta {
  id: string;
  calendarId: string;
  calendarSummary?: string;
  title: string;
  description?: string;
  location?: string;
  start: string;
  end: string;
  isAllDay: boolean;
  timeZone: string;
  formattedDate: string;
  formattedTimeRange: string;
  hangoutLink?: string;
  htmlLink?: string;
  status: string;
  recurrence?: string[];
  colorId?: string;
  attendees: CalendarCardAttendeeMeta[];
  selfResponseStatus?: string;
}

export interface TasksCardItemMeta {
  id: string;
  tasklistId: string;
  title: string;
  notes?: string;
  status: 'needsAction' | 'completed';
  dueDate?: string;
  dueTime?: string;
  due?: string;
  completed?: string;
  recurrenceRule?: string;
  recurrenceSummary?: string;
  matchedOccurrenceDate?: string;
}

export interface ProposedActionPayload {
  actionId: string;
  type: ProposedActionType;
  title?: string;
  notes?: string;
  due?: string; // ISO date / string
  taskId?: string; // for complete_task
  start?: string; // ISO string
  end?: string; // ISO string
  description?: string;
  location?: string;
  to?: string;
  cc?: string;
  bcc?: string;
  subject?: string;
  body?: string;
  // Gmail compose/reply/forward card fields
  mode?: 'compose' | 'reply' | 'forward';
  threadId?: string;
  replyToMessageId?: string;
  sourceMessageId?: string;
  inReplyTo?: string;
  references?: string;
  replyAll?: boolean;
  draftId?: string;
  originalSender?: string;
  originalDate?: string;
  isHtml?: boolean;
  attachments?: GmailActionAttachmentMeta[];
  // Gmail destructive confirmation card fields
  gmailAction?: 'delete_draft' | 'trash_threads' | 'mark_spam' | 'unsubscribe';
  summary?: string;
  threadIds?: string[];
  items?: GmailConfirmItemMeta[];
  senderEmail?: string;
  senderName?: string;
  latestSubject?: string;
  supportsOneClickPost?: boolean;
  unsubscribeUrl?: string;
  unsubscribeMailto?: string;
  // Gmail / Workspace scope upgrade card fields
  service?: 'gmail' | 'calendar' | 'tasks';
  requiredScope?: string;
  needsReconnect?: boolean;
  message?: string;
  // Calendar card & confirm action fields
  calendarMode?: 'list' | 'created' | 'updated' | 'rsvp' | 'detail' | 'deleted';
  calendarAction?: 'delete_event' | 'create_event';
  calendarId?: string;
  eventId?: string;
  timeZone?: string;
  rangeLabel?: string;
  events?: CalendarCardEventMeta[];
  eventPreview?: CalendarCardEventMeta;
  createPayload?: Record<string, unknown>;
  // Tasks checklist & confirm action fields
  tasksMode?: 'list' | 'created' | 'updated';
  tasksAction?: 'delete_task';
  tasklistId?: string;
  tasks?: TasksCardItemMeta[];
  taskPreview?: TasksCardItemMeta;
}

export type ActionStatus = 'pending' | 'executing' | 'executed' | 'failed' | 'dismissed';

export interface ProposedActionState {
  id: string;
  payload: ProposedActionPayload;
  status: ActionStatus;
  resultMessage?: string;
  error?: string;
  executedAt?: number;
}

export interface VoiceNoteAttachment {
  audioUrl?: string;
  audioDataUrl?: string;
  durationSec: number;
  transcript: string;
  voiceName: string;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'soul';
  speakerSoulId?: string;
  variants: string[];
  activeVariantIndex: number;
  createdAt: number;
  imageUrl?: string;
  videoUrl?: string;
  audioUrl?: string;
  voiceNote?: VoiceNoteAttachment;
  reactions?: string[];
  replyToId?: string;
  isOOC?: boolean;
  sources?: Array<{ title: string; uri: string }>;
  urlPreviews?: UrlPreviewCard[];
  thoughtBubble?: string;
  actionProposals?: ProposedActionState[];
  callTranscript?: string;
  callDurationSec?: number;
}

export interface ChatBranch {
  id: string;
  soulId: string;
  title: string;
  messages: ChatMessage[];
  createdAt: number;
}

export interface GroupRoom {
  id: string;
  title: string;
  soulIds: string[];
  backstory: string;
  directive: string;
  scenario: string;
  turnMode: 'auto' | 'round-robin' | 'manual';
  focusSoulId: string | null;
  messages: ChatMessage[];
  updatedAt: number;
}

export interface UserPersona {
  id: string;
  name: string;
  pronouns: string;
  bio: string;
  avatarUrl?: string;
}

export interface ChatShortcut {
  id: string;
  label: string;
  command: string;
  prompt: string;
}

export interface AppSettings {
  model: GeminiModelId;
  visionModel?: GeminiModelId;
  ttsModel?: string;
  liveCallModel?: string;
  embeddingModel?: string;
  thinkingMode: ThinkingMode;
  autoConsolidateEvery: number;
  contextWindowMessages: number;
  displayPreset: DisplayPreset;
  webSearchEnabled: boolean;
  notificationsEnabled: boolean;
  theme: 'dark' | 'light';
  timeZone?: string;
}

export interface ParsedIcsEvent {
  uid: string;
  summary: string;
  start: string;
  end: string;
  location?: string;
  description?: string;
}

export interface IcsCalendarConfig {
  url: string;
  label?: string;
  lastSynced?: number;
  cachedEvents?: ParsedIcsEvent[];
}

export interface GitHubConnectorConfig {
  username: string;
  token?: string;
  lastSynced?: number;
  cachedData?: {
    repos: Array<{ name: string; description?: string; language?: string; pushed_at: string; html_url: string }>;
    recentEvents: Array<{ type: string; repo: string; created_at: string }>;
  };
}

export interface LocalNoteFile {
  id: string;
  name: string;
  content: string;
  sizeBytes: number;
  lastModified: number;
}

export interface CustomWebhookConfig {
  url: string;
  bearerToken?: string;
  lastSynced?: number;
  cachedData?: string;
}

export interface PersonalContextHubState {
  icsCalendar: IcsCalendarConfig;
  github: GitHubConnectorConfig;
  localNotes: LocalNoteFile[];
  customWebhook: CustomWebhookConfig;
}

export interface SoulEngineState {
  souls: Soul[];
  activeSoulId: string;
  threads: Record<string, ChatMessage[]>;
  branches: ChatBranch[];
  memories: MemoryItem[];
  diaries: DiaryEntry[];
  journals: JournalEntry[];
  calendarEvents: CalendarEvent[];
  groups: GroupRoom[];
  activeGroupId: string | null;
  personas: UserPersona[];
  activePersonaId: string;
  shortcuts: ChatShortcut[];
  settings: AppSettings;
  personalContext?: PersonalContextHubState;
}

export interface SoulEngineMetaState {
  version: 1;
  activeSoulId: string;
  activeGroupId: string | null;
  activePersonaId: string;
  settings: AppSettings;
  personas: UserPersona[];
  shortcuts: ChatShortcut[];
  groups: GroupRoom[]; // Always with messages: []
  personalContext?: PersonalContextHubState;
  souls: Soul[];
}

