import type { UserProfileData } from '../services/supabaseClient';
import type {
  CalendarEvent,
  ChatBranch,
  ChatMessage,
  ChatShortcut,
  DiaryEntry,
  GroupRoom,
  JournalEntry,
  MemoryItem,
  MindMapState,
  Soul,
  SoulEngineState,
  UserPersona,
} from '../types/soul';
import {
  sanitizeUserSettingsForCloud,
  type CloudUserSettingsPayload,
} from './supabaseSyncUtils';

export const CLOUD_SYNC_DEBOUNCE_MS = 1500;

export function fnv1aHash(input: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i += 1) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(36);
}

export function hashSoulPortrait(soul: Pick<Soul, 'avatarUrl' | 'avatarConfig'>): string {
  return fnv1aHash(
    JSON.stringify({
      avatarUrl: soul.avatarUrl || '',
      portraitUrl: soul.avatarConfig?.portraitUrl || '',
    })
  );
}

/**
 * Computes a deterministic hash of Soul metadata excluding `avatarUrl`, `portraitUrl`,
 * transient `expression`, `mindMap` (synced independently via `mind_maps`), and `updatedAt`.
 */
export function hashSoulMetadata(soul: Soul): string {
  const {
    avatarUrl: _ignoredAvatar,
    mindMap: _ignoredMindMap,
    updatedAt: _ignoredUpdatedAt,
    avatarConfig,
    ...rest
  } = soul;

  const {
    portraitUrl: _ignoredPortrait,
    expression: _ignoredExpression,
    ...restAvatarConfig
  } = avatarConfig;

  return fnv1aHash(
    JSON.stringify({
      ...rest,
      avatarConfig: restAvatarConfig,
    })
  );
}

export function hashMindMap(mindMap: MindMapState): string {
  return fnv1aHash(JSON.stringify(mindMap));
}

export function hashMessage(msg: ChatMessage): string {
  return fnv1aHash(JSON.stringify(msg));
}

export function hashGroupMeta(group: GroupRoom): string {
  const { messages: _ignoredMessages, ...meta } = group;
  return fnv1aHash(JSON.stringify(meta));
}

export function hashMemory(item: MemoryItem): string {
  return fnv1aHash(JSON.stringify(item));
}

export function hashJournal(entry: JournalEntry): string {
  return fnv1aHash(JSON.stringify(entry));
}

export function hashDiary(entry: DiaryEntry): string {
  return fnv1aHash(JSON.stringify(entry));
}

export function hashCalendarEvent(ev: CalendarEvent): string {
  return fnv1aHash(JSON.stringify(ev));
}

export function hashBranch(branch: ChatBranch): string {
  return fnv1aHash(JSON.stringify(branch));
}

export function hashPersona(persona: UserPersona): string {
  return fnv1aHash(JSON.stringify(persona));
}

export function hashShortcut(shortcut: ChatShortcut): string {
  return fnv1aHash(JSON.stringify(shortcut));
}

export function hashSettingsPayload(payload: CloudUserSettingsPayload): string {
  return fnv1aHash(JSON.stringify(payload));
}

export function hashProfileMetadata(profile: UserProfileData): string {
  return fnv1aHash(
    JSON.stringify({
      id: profile.id,
      email: profile.email,
      fullName: profile.fullName,
    })
  );
}

export function hashProfileAvatar(profile: UserProfileData): string {
  return fnv1aHash(profile.avatarUrl || '');
}

export interface DirtySoulSyncItem {
  soul: Soul;
  includePortrait: boolean;
}

export interface ExtractedSyncBatch {
  souls: DirtySoulSyncItem[];
  mindMaps: Array<{ soulId: string; mindMap: MindMapState }>;
  messages: Array<{ soulId: string; msg: ChatMessage }>;
  groups: GroupRoom[];
  groupMessages: Array<{ groupId: string; msg: ChatMessage }>;
  memories: MemoryItem[];
  journals: JournalEntry[];
  diaries: DiaryEntry[];
  calendarEvents: CalendarEvent[];
  branches: ChatBranch[];
  personas: UserPersona[];
  shortcuts: ChatShortcut[];
  settings: CloudUserSettingsPayload | null;
  pendingHashes: Array<[string, string]>;
  dirtyBackup: {
    soulIds: string[];
    portraitSoulIds: string[];
    mindMapSoulIds: string[];
    messageEntries: Array<[string, string]>;
    groupIds: string[];
    groupMessageEntries: Array<[string, string]>;
    memoryIds: string[];
    journalIds: string[];
    diaryIds: string[];
    calendarEventIds: string[];
    branchIds: string[];
    personaIds: string[];
    shortcutIds: string[];
    settingsDirty: boolean;
  };
  hasChanges: boolean;
}

/**
 * Tracks dirty entity IDs and in-memory payload hashes so background Supabase sync
 * only upserts records that actually changed, excludes portrait URLs on routine metadata
 * updates unless the portrait itself changed, and coalesces rapid state mutations.
 */
export class DirtySyncTracker {
  private lastHashes = new Map<string, string>();
  private dirtySouls = new Set<string>();
  private dirtyPortraitSouls = new Set<string>();
  private dirtyMindMaps = new Set<string>();
  private dirtyMessages = new Map<string, string>(); // messageId -> soulId
  private inFlightMessages = new Map<string, string>(); // messageId -> soulId
  private dirtyGroups = new Set<string>();
  private dirtyGroupMessages = new Map<string, string>(); // messageId -> groupId
  private dirtyMemories = new Set<string>();
  private dirtyJournals = new Set<string>();
  private dirtyDiaries = new Set<string>();
  private dirtyCalendarEvents = new Set<string>();
  private dirtyBranches = new Set<string>();
  private dirtyPersonas = new Set<string>();
  private dirtyShortcuts = new Set<string>();
  private settingsDirty = false;

  public resetAll(): void {
    this.lastHashes.clear();
    this.inFlightMessages.clear();
    this.clearDirtyQueues();
  }

  public clearDirtyQueues(): void {
    this.dirtySouls.clear();
    this.dirtyPortraitSouls.clear();
    this.dirtyMindMaps.clear();
    this.dirtyMessages.clear();
    this.dirtyGroups.clear();
    this.dirtyGroupMessages.clear();
    this.dirtyMemories.clear();
    this.dirtyJournals.clear();
    this.dirtyDiaries.clear();
    this.dirtyCalendarEvents.clear();
    this.dirtyBranches.clear();
    this.dirtyPersonas.clear();
    this.dirtyShortcuts.clear();
    this.settingsDirty = false;
  }

  public hasPendingDirty(): boolean {
    return (
      this.dirtySouls.size > 0 ||
      this.dirtyPortraitSouls.size > 0 ||
      this.dirtyMindMaps.size > 0 ||
      this.dirtyMessages.size > 0 ||
      this.dirtyGroups.size > 0 ||
      this.dirtyGroupMessages.size > 0 ||
      this.dirtyMemories.size > 0 ||
      this.dirtyJournals.size > 0 ||
      this.dirtyDiaries.size > 0 ||
      this.dirtyCalendarEvents.size > 0 ||
      this.dirtyBranches.size > 0 ||
      this.dirtyPersonas.size > 0 ||
      this.dirtyShortcuts.size > 0 ||
      this.settingsDirty
    );
  }

  public getPendingMessageIds(soulId?: string): Set<string> {
    const pending = new Set<string>();
    for (const [msgId, sid] of this.dirtyMessages.entries()) {
      if (!soulId || sid === soulId) pending.add(msgId);
    }
    for (const [msgId, sid] of this.inFlightMessages.entries()) {
      if (!soulId || sid === soulId) pending.add(msgId);
    }
    return pending;
  }

  /**
   * Seeds hashes from hydrated cloud state so unchanged records are never re-upserted.
   */
  public seedFromState(
    state: SoulEngineState,
    options?: { skipMessageIds?: ReadonlySet<string> }
  ): void {
    for (const soul of state.souls) {
      this.lastHashes.set(`soul_meta:${soul.id}`, hashSoulMetadata(soul));
      this.lastHashes.set(`soul_portrait:${soul.id}`, hashSoulPortrait(soul));
      this.lastHashes.set(`mind_map:${soul.id}`, hashMindMap(soul.mindMap));
    }
    for (const [soulId, msgs] of Object.entries(state.threads)) {
      for (const msg of msgs) {
        if (
          options?.skipMessageIds?.has(msg.id) ||
          this.dirtyMessages.has(msg.id) ||
          this.inFlightMessages.has(msg.id)
        ) {
          continue;
        }
        this.lastHashes.set(`msg:${soulId}:${msg.id}`, hashMessage(msg));
      }
    }
    for (const group of state.groups) {
      this.lastHashes.set(`group:${group.id}`, hashGroupMeta(group));
      for (const msg of group.messages) {
        this.lastHashes.set(`gmsg:${group.id}:${msg.id}`, hashMessage(msg));
      }
    }
    for (const mem of state.memories) {
      this.lastHashes.set(`mem:${mem.id}`, hashMemory(mem));
    }
    for (const jour of state.journals) {
      this.lastHashes.set(`jour:${jour.id}`, hashJournal(jour));
    }
    for (const diary of state.diaries) {
      this.lastHashes.set(`diary:${diary.id}`, hashDiary(diary));
    }
    for (const ev of state.calendarEvents) {
      this.lastHashes.set(`cal:${ev.id}`, hashCalendarEvent(ev));
    }
    for (const branch of state.branches) {
      this.lastHashes.set(`branch:${branch.id}`, hashBranch(branch));
    }
    for (const persona of state.personas) {
      this.lastHashes.set(`persona:${persona.id}`, hashPersona(persona));
    }
    for (const shortcut of state.shortcuts) {
      this.lastHashes.set(`shortcut:${shortcut.id}`, hashShortcut(shortcut));
    }
    this.lastHashes.set('settings', hashSettingsPayload(sanitizeUserSettingsForCloud(state)));
  }

  public markSoulDirty(soulId: string, options?: { portraitChanged?: boolean }): void {
    if (!soulId) return;
    this.dirtySouls.add(soulId);
    if (options?.portraitChanged) {
      this.dirtyPortraitSouls.add(soulId);
    }
  }

  public markMindMapDirty(soulId: string): void {
    if (soulId) this.dirtyMindMaps.add(soulId);
  }

  public markMessageDirty(soulId: string, messageId: string): void {
    if (soulId && messageId) {
      this.dirtyMessages.set(messageId, soulId);
    }
  }

  public unmarkMessage(messageId: string): void {
    this.dirtyMessages.delete(messageId);
  }

  public unmarkSoulMessages(soulId: string): void {
    for (const [msgId, sid] of this.dirtyMessages.entries()) {
      if (sid === soulId) this.dirtyMessages.delete(msgId);
    }
  }

  public markGroupDirty(groupId: string): void {
    if (groupId) this.dirtyGroups.add(groupId);
  }

  public markGroupMessageDirty(groupId: string, messageId: string): void {
    if (groupId && messageId) {
      this.dirtyGroupMessages.set(messageId, groupId);
    }
  }

  public unmarkGroupMessage(messageId: string): void {
    this.dirtyGroupMessages.delete(messageId);
  }

  public unmarkGroupMessages(groupId: string): void {
    for (const [msgId, gid] of this.dirtyGroupMessages.entries()) {
      if (gid === groupId) this.dirtyGroupMessages.delete(msgId);
    }
  }

  public markMemoryDirty(id: string): void {
    if (id) this.dirtyMemories.add(id);
  }

  public unmarkMemory(id: string): void {
    this.dirtyMemories.delete(id);
  }

  public unmarkSoulMemories(soulId: string, state: SoulEngineState): void {
    for (const mem of state.memories) {
      if (mem.soulId === soulId) this.dirtyMemories.delete(mem.id);
    }
  }

  public markJournalDirty(id: string): void {
    if (id) this.dirtyJournals.add(id);
  }

  public unmarkJournal(id: string): void {
    this.dirtyJournals.delete(id);
  }

  public markDiaryDirty(id: string): void {
    if (id) this.dirtyDiaries.add(id);
  }

  public unmarkDiary(id: string): void {
    this.dirtyDiaries.delete(id);
  }

  public markCalendarEventDirty(id: string): void {
    if (id) this.dirtyCalendarEvents.add(id);
  }

  public unmarkCalendarEvent(id: string): void {
    this.dirtyCalendarEvents.delete(id);
  }

  public markBranchDirty(id: string): void {
    if (id) this.dirtyBranches.add(id);
  }

  public unmarkBranch(id: string): void {
    this.dirtyBranches.delete(id);
  }

  public markPersonaDirty(id: string): void {
    if (id) this.dirtyPersonas.add(id);
  }

  public unmarkPersona(id: string): void {
    this.dirtyPersonas.delete(id);
  }

  public markShortcutDirty(id: string): void {
    if (id) this.dirtyShortcuts.add(id);
  }

  public unmarkShortcut(id: string): void {
    this.dirtyShortcuts.delete(id);
  }

  public markSettingsDirty(): void {
    this.settingsDirty = true;
  }

  public unmarkSoulCascade(soulId: string): void {
    this.dirtySouls.delete(soulId);
    this.dirtyPortraitSouls.delete(soulId);
    this.dirtyMindMaps.delete(soulId);
    this.unmarkSoulMessages(soulId);
  }

  public unmarkGroupCascade(groupId: string): void {
    this.dirtyGroups.delete(groupId);
    this.unmarkGroupMessages(groupId);
  }

  /**
   * Computes the minimal diffed batch of dirty entities against `lastHashes` and
   * clears the active dirty queues (providing a backup for retry on failure).
   */
  public extractSyncBatch(state: SoulEngineState): ExtractedSyncBatch {
    const dirtyBackup: ExtractedSyncBatch['dirtyBackup'] = {
      soulIds: Array.from(this.dirtySouls),
      portraitSoulIds: Array.from(this.dirtyPortraitSouls),
      mindMapSoulIds: Array.from(this.dirtyMindMaps),
      messageEntries: Array.from(this.dirtyMessages.entries()),
      groupIds: Array.from(this.dirtyGroups),
      groupMessageEntries: Array.from(this.dirtyGroupMessages.entries()),
      memoryIds: Array.from(this.dirtyMemories),
      journalIds: Array.from(this.dirtyJournals),
      diaryIds: Array.from(this.dirtyDiaries),
      calendarEventIds: Array.from(this.dirtyCalendarEvents),
      branchIds: Array.from(this.dirtyBranches),
      personaIds: Array.from(this.dirtyPersonas),
      shortcutIds: Array.from(this.dirtyShortcuts),
      settingsDirty: this.settingsDirty,
    };

    const pendingHashes: Array<[string, string]> = [];
    const knownSoulIds = new Set(state.souls.map((s) => s.id));
    const soulsById = new Map(state.souls.map((s) => [s.id, s]));

    const souls: DirtySoulSyncItem[] = [];
    const candidateSoulIds = new Set([...this.dirtySouls, ...this.dirtyPortraitSouls]);
    for (const soulId of candidateSoulIds) {
      const soul = soulsById.get(soulId);
      if (!soul) continue;
      const metaKey = `soul_meta:${soulId}`;
      const portraitKey = `soul_portrait:${soulId}`;
      const metaHash = hashSoulMetadata(soul);
      const portraitHash = hashSoulPortrait(soul);

      const isNewRemote = !this.lastHashes.has(metaKey);
      const metaChanged = isNewRemote || this.lastHashes.get(metaKey) !== metaHash;
      const portraitChanged =
        isNewRemote ||
        this.dirtyPortraitSouls.has(soulId) ||
        this.lastHashes.get(portraitKey) !== portraitHash;

      if (metaChanged || portraitChanged) {
        souls.push({ soul, includePortrait: portraitChanged });
        pendingHashes.push([metaKey, metaHash]);
        if (portraitChanged) {
          pendingHashes.push([portraitKey, portraitHash]);
        }
      }
    }

    const mindMaps: Array<{ soulId: string; mindMap: MindMapState }> = [];
    for (const soulId of this.dirtyMindMaps) {
      const soul = soulsById.get(soulId);
      if (!soul) continue;
      const key = `mind_map:${soulId}`;
      const h = hashMindMap(soul.mindMap);
      if (this.lastHashes.get(key) !== h) {
        mindMaps.push({ soulId, mindMap: soul.mindMap });
        pendingHashes.push([key, h]);
      }
    }

    const messages: Array<{ soulId: string; msg: ChatMessage }> = [];
    for (const [msgId, soulId] of this.dirtyMessages.entries()) {
      if (!knownSoulIds.has(soulId)) continue;
      const msg = (state.threads[soulId] || []).find((m) => m.id === msgId);
      if (!msg) continue;
      const key = `msg:${soulId}:${msgId}`;
      const h = hashMessage(msg);
      if (this.lastHashes.get(key) !== h) {
        messages.push({ soulId, msg });
        this.inFlightMessages.set(msgId, soulId);
        pendingHashes.push([key, h]);
      }
    }

    const groupsById = new Map(state.groups.map((g) => [g.id, g]));
    const groups: GroupRoom[] = [];
    for (const groupId of this.dirtyGroups) {
      const group = groupsById.get(groupId);
      if (!group) continue;
      const key = `group:${groupId}`;
      const h = hashGroupMeta(group);
      if (this.lastHashes.get(key) !== h) {
        groups.push(group);
        pendingHashes.push([key, h]);
      }
    }

    const groupMessages: Array<{ groupId: string; msg: ChatMessage }> = [];
    for (const [msgId, groupId] of this.dirtyGroupMessages.entries()) {
      const group = groupsById.get(groupId);
      if (!group) continue;
      const msg = group.messages.find((m) => m.id === msgId);
      if (!msg) continue;
      const key = `gmsg:${groupId}:${msgId}`;
      const h = hashMessage(msg);
      if (this.lastHashes.get(key) !== h) {
        groupMessages.push({ groupId, msg });
        pendingHashes.push([key, h]);
      }
    }

    const memoriesById = new Map(state.memories.map((m) => [m.id, m]));
    const memories: MemoryItem[] = [];
    for (const id of this.dirtyMemories) {
      const item = memoriesById.get(id);
      if (!item || !knownSoulIds.has(item.soulId)) continue;
      const key = `mem:${id}`;
      const h = hashMemory(item);
      if (this.lastHashes.get(key) !== h) {
        memories.push(item);
        pendingHashes.push([key, h]);
      }
    }

    const journalsById = new Map(state.journals.map((j) => [j.id, j]));
    const journals: JournalEntry[] = [];
    for (const id of this.dirtyJournals) {
      const entry = journalsById.get(id);
      if (!entry || (entry.soulId !== 'global' && !knownSoulIds.has(entry.soulId))) continue;
      const key = `jour:${id}`;
      const h = hashJournal(entry);
      if (this.lastHashes.get(key) !== h) {
        journals.push(entry);
        pendingHashes.push([key, h]);
      }
    }

    const diariesById = new Map(state.diaries.map((d) => [d.id, d]));
    const diaries: DiaryEntry[] = [];
    for (const id of this.dirtyDiaries) {
      const entry = diariesById.get(id);
      if (!entry || !knownSoulIds.has(entry.soulId)) continue;
      const key = `diary:${id}`;
      const h = hashDiary(entry);
      if (this.lastHashes.get(key) !== h) {
        diaries.push(entry);
        pendingHashes.push([key, h]);
      }
    }

    const eventsById = new Map(state.calendarEvents.map((e) => [e.id, e]));
    const calendarEvents: CalendarEvent[] = [];
    for (const id of this.dirtyCalendarEvents) {
      const ev = eventsById.get(id);
      if (!ev || !knownSoulIds.has(ev.soulId)) continue;
      const key = `cal:${id}`;
      const h = hashCalendarEvent(ev);
      if (this.lastHashes.get(key) !== h) {
        calendarEvents.push(ev);
        pendingHashes.push([key, h]);
      }
    }

    const branchesById = new Map(state.branches.map((b) => [b.id, b]));
    const branches: ChatBranch[] = [];
    for (const id of this.dirtyBranches) {
      const branch = branchesById.get(id);
      if (!branch || !knownSoulIds.has(branch.soulId)) continue;
      const key = `branch:${id}`;
      const h = hashBranch(branch);
      if (this.lastHashes.get(key) !== h) {
        branches.push(branch);
        pendingHashes.push([key, h]);
      }
    }

    const personasById = new Map(state.personas.map((p) => [p.id, p]));
    const personas: UserPersona[] = [];
    for (const id of this.dirtyPersonas) {
      const persona = personasById.get(id);
      if (!persona) continue;
      const key = `persona:${id}`;
      const h = hashPersona(persona);
      if (this.lastHashes.get(key) !== h) {
        personas.push(persona);
        pendingHashes.push([key, h]);
      }
    }

    const shortcutsById = new Map(state.shortcuts.map((s) => [s.id, s]));
    const shortcuts: ChatShortcut[] = [];
    for (const id of this.dirtyShortcuts) {
      const sc = shortcutsById.get(id);
      if (!sc) continue;
      const key = `shortcut:${id}`;
      const h = hashShortcut(sc);
      if (this.lastHashes.get(key) !== h) {
        shortcuts.push(sc);
        pendingHashes.push([key, h]);
      }
    }

    let settings: CloudUserSettingsPayload | null = null;
    if (this.settingsDirty) {
      const candidate = sanitizeUserSettingsForCloud(state);
      const h = hashSettingsPayload(candidate);
      if (this.lastHashes.get('settings') !== h) {
        settings = candidate;
        pendingHashes.push(['settings', h]);
      }
    }

    this.clearDirtyQueues();

    const hasChanges =
      souls.length > 0 ||
      mindMaps.length > 0 ||
      messages.length > 0 ||
      groups.length > 0 ||
      groupMessages.length > 0 ||
      memories.length > 0 ||
      journals.length > 0 ||
      diaries.length > 0 ||
      calendarEvents.length > 0 ||
      branches.length > 0 ||
      personas.length > 0 ||
      shortcuts.length > 0 ||
      settings !== null;

    return {
      souls,
      mindMaps,
      messages,
      groups,
      groupMessages,
      memories,
      journals,
      diaries,
      calendarEvents,
      branches,
      personas,
      shortcuts,
      settings,
      pendingHashes,
      dirtyBackup,
      hasChanges,
    };
  }

  public commitHashes(pendingHashes: Array<[string, string]>): void {
    for (const [key, hash] of pendingHashes) {
      this.lastHashes.set(key, hash);
      if (key.startsWith('msg:')) {
        const secondColon = key.indexOf(':', 4);
        if (secondColon > 0) {
          this.inFlightMessages.delete(key.slice(secondColon + 1));
        }
      }
    }
  }

  public restoreDirtyBatch(backup: ExtractedSyncBatch['dirtyBackup']): void {
    for (const id of backup.soulIds) this.dirtySouls.add(id);
    for (const id of backup.portraitSoulIds) this.dirtyPortraitSouls.add(id);
    for (const id of backup.mindMapSoulIds) this.dirtyMindMaps.add(id);
    for (const [msgId, soulId] of backup.messageEntries) {
      this.inFlightMessages.delete(msgId);
      if (!this.dirtyMessages.has(msgId)) this.dirtyMessages.set(msgId, soulId);
    }
    for (const id of backup.groupIds) this.dirtyGroups.add(id);
    for (const [msgId, groupId] of backup.groupMessageEntries) {
      if (!this.dirtyGroupMessages.has(msgId)) this.dirtyGroupMessages.set(msgId, groupId);
    }
    for (const id of backup.memoryIds) this.dirtyMemories.add(id);
    for (const id of backup.journalIds) this.dirtyJournals.add(id);
    for (const id of backup.diaryIds) this.dirtyDiaries.add(id);
    for (const id of backup.calendarEventIds) this.dirtyCalendarEvents.add(id);
    for (const id of backup.branchIds) this.dirtyBranches.add(id);
    for (const id of backup.personaIds) this.dirtyPersonas.add(id);
    for (const id of backup.shortcutIds) this.dirtyShortcuts.add(id);
    if (backup.settingsDirty) this.settingsDirty = true;
  }

  public shouldSyncProfile(profile: UserProfileData): {
    changed: boolean;
    includeAvatar: boolean;
    commit: () => void;
  } {
    const metaHash = hashProfileMetadata(profile);
    const avatarHash = hashProfileAvatar(profile);
    const metaChanged = this.lastHashes.get('profile_meta') !== metaHash;
    const avatarChanged = this.lastHashes.get('profile_avatar') !== avatarHash;
    return {
      changed: metaChanged || avatarChanged,
      includeAvatar: avatarChanged,
      commit: () => {
        this.lastHashes.set('profile_meta', metaHash);
        this.lastHashes.set('profile_avatar', avatarHash);
      },
    };
  }
}
