import type { SoulEngineState } from '../types/soul.ts';

export const INITIAL_SOUL_ENGINE_STATE: SoulEngineState = {
  souls: [],
  activeSoulId: '',
  threads: {},
  branches: [],
  memories: [],
  diaries: [],
  journals: [],
  calendarEvents: [],
  groups: [],
  activeGroupId: null,
  personas: [
    {
      id: 'persona-default',
      name: 'You',
      pronouns: 'they/them',
      bio: '',
    },
  ],
  activePersonaId: 'persona-default',
  shortcuts: [],
  settings: {
    model: 'gemini-3.1-flash-lite',
    ttsModel: 'gemini-2.5-flash-preview-tts',
    liveCallModel: 'gemini-4-live',
    embeddingModel: 'gemini-embedding-2',
    thinkingMode: 'LOW',
    autoConsolidateEvery: 4,
    contextWindowMessages: 28,
    displayPreset: 'balanced',
    webSearchEnabled: false,
    notificationsEnabled: false,
    theme: 'dark',
  },
  personalContext: {
    icsCalendar: { url: '', label: '', cachedEvents: [] },
    github: { username: '', token: '' },
    localNotes: [],
    customWebhook: { url: '', bearerToken: '' },
  },
};
