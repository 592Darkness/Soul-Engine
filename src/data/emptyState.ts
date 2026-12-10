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
    model: 'gemini-3.8-flash',
    ttsModel: 'gemini-3.8-flash-lite-tts',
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
