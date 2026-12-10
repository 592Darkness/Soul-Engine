import React, { useMemo, useState } from 'react';
import {
  BookOpen,
  Brain,
  Calendar,
  Download,
  ImagePlus,
  NotebookPen,
  Pin,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type {
  CalendarEvent,
  ChatMessage,
  DiaryEntry,
  JournalEntry,
  MemoryCategory,
  MemoryItem,
  MemoryTier,
  Soul,
} from '../types/soul';
import {
  estimateContextTokens,
  filterActiveCalendarEvents,
  getActiveMessageText,
  matchJournalEntries,
} from '../utils/memoryEngine';
import { tryUploadSoulAsset } from '../services/supabaseStorageService';
import { ConfirmModal } from './ConfirmModal';
import { MindMapInspector } from './MindMapInspector';

interface MemoryDrawerProps {
  soul: Soul;
  messages: ChatMessage[];
  memories: MemoryItem[];
  diaries: DiaryEntry[];
  journals: JournalEntry[];
  calendarEvents: CalendarEvent[];
  isConsolidating: boolean;
  isGeneratingDiary: boolean;
  onConsolidateNow: () => void;
  onResetMindMap: () => void;
  onClearMemories: () => void;
  onGenerateDiaryNow: () => void;
  onAddDiary?: (entry: Omit<DiaryEntry, 'id' | 'createdAt'>) => void;
  onDeleteDiary: (id: string) => void;
  onAddMemory: (item: Omit<MemoryItem, 'id' | 'createdAt'>) => void;
  onToggleMemoryPin: (memoryId: string) => void;
  onDeleteMemory: (memoryId: string) => void;
  onAddJournal: (entry: Omit<JournalEntry, 'id' | 'createdAt'>) => void;
  onToggleJournalPin: (journalId: string) => void;
  onDeleteJournal: (journalId: string) => void;
  onAddCalendarEvent: (ev: Omit<CalendarEvent, 'id'>) => void;
  onDeleteCalendarEvent: (id: string) => void;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onGraduateMemories?: (soulId: string, memoryIds?: string[]) => void;
  onCloseMobile?: () => void;
}

type MemorySubTab = 'mindmap' | 'ltm' | 'lore_journals' | 'calendar';
type EntryKindFilter = 'all' | 'lore' | 'diary';

export const MemoryDrawer: React.FC<MemoryDrawerProps> = ({
  soul,
  messages,
  memories,
  diaries,
  journals,
  calendarEvents,
  isConsolidating,
  isGeneratingDiary,
  onConsolidateNow,
  onResetMindMap,
  onClearMemories,
  onGenerateDiaryNow,
  onAddDiary,
  onDeleteDiary,
  onAddMemory,
  onToggleMemoryPin,
  onDeleteMemory,
  onGraduateMemories,
  onAddJournal,
  onToggleJournalPin,
  onDeleteJournal,
  onAddCalendarEvent,
  onDeleteCalendarEvent,
  onUpdateSoulPatch,
  onCloseMobile,
}) => {
  const [subTab, setSubTab] = useState<MemorySubTab>('mindmap');
  const [search, setSearch] = useState('');
  const [tierFilter, setTierFilter] = useState<'all' | MemoryTier>('all');
  const [kindFilter, setKindFilter] = useState<EntryKindFilter>('all');
  const [addEntryOpen, setAddEntryOpen] = useState(false);
  const [newEntryKind, setNewEntryKind] = useState<'lore' | 'diary'>('lore');
  const [confirmClearMemOpen, setConfirmClearMemOpen] = useState(false);

  const [memSummary, setMemSummary] = useState('');
  const [memCategory, setMemCategory] = useState<MemoryCategory>('episode');
  const [memTier, setMemTier] = useState<MemoryTier>('long');
  const [memImportance, setMemImportance] = useState<1 | 2 | 3>(2);
  const [memPinned, setMemPinned] = useState(false);

  const [jourTitle, setJourTitle] = useState('');
  const [jourKeywords, setJourKeywords] = useState('');
  const [jourContent, setJourContent] = useState('');
  const [jourPhotoUrl, setJourPhotoUrl] = useState('');
  const [jourScope, setJourScope] = useState<'soul' | 'global'>('soul');
  const [jourPinned, setJourPinned] = useState(false);

  const [diaryDateStr, setDiaryDateStr] = useState(() => new Date().toISOString().slice(0, 10));
  const [diaryTitle, setDiaryTitle] = useState('');
  const [diaryMood, setDiaryMood] = useState('');
  const [diaryBody, setDiaryBody] = useState('');

  const [calTitle, setCalTitle] = useState('');
  const [calWhen, setCalWhen] = useState(() => new Date(Date.now() + 3600000).toISOString().slice(0, 16));
  const [calNotes, setCalNotes] = useState('');

  const soulMemories = useMemo(
    () =>
      memories
        .filter((m) => m.soulId === soul.id)
        .filter((m) =>
          tierFilter === 'all'
            ? m.tier !== 'archived_lorebook' && m.tier !== 'rolled_into_diary'
            : (m.tier || 'long') === tierFilter
        )
        .filter((m) =>
          search.trim() ? m.summary.toLowerCase().includes(search.toLowerCase()) : true
        ),
    [memories, soul.id, search, tierFilter]
  );

  const soulDiaries = useMemo(() => {
    const q = search.trim().toLowerCase();
    return diaries
      .filter((d) => d.soulId === soul.id)
      .filter((d) =>
        q
          ? d.title.toLowerCase().includes(q) ||
            d.mood.toLowerCase().includes(q) ||
            d.entry.toLowerCase().includes(q) ||
            d.dateStr.toLowerCase().includes(q)
          : true
      );
  }, [diaries, soul.id, search]);

  const settledGraduationCount = useMemo(() => {
    const now = Date.now();
    const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;
    return memories.filter(
      (m) =>
        m.soulId === soul.id &&
        !m.pinned &&
        (m.tier === 'long' || m.tier === 'cascaded') &&
        now - m.createdAt >= SEVEN_DAYS_MS
    ).length;
  }, [memories, soul.id]);

  const soulJournals = useMemo(() => {
    const q = search.trim().toLowerCase();
    return journals
      .filter((j) => j.soulId === soul.id || j.soulId === 'global')
      .filter((j) =>
        q
          ? j.title.toLowerCase().includes(q) ||
            j.content.toLowerCase().includes(q) ||
            j.keywords.some((k) => k.toLowerCase().includes(q))
          : true
      );
  }, [journals, soul.id, search]);

  const unifiedEntries = useMemo(() => {
    type UnifiedEntry =
      | { kind: 'lore'; id: string; createdAt: number; journal: JournalEntry }
      | { kind: 'diary'; id: string; createdAt: number; diary: DiaryEntry };

    const items: UnifiedEntry[] = [];
    if (kindFilter === 'all' || kindFilter === 'lore') {
      for (const journal of soulJournals) {
        items.push({ kind: 'lore', id: `lore:${journal.id}`, createdAt: journal.createdAt, journal });
      }
    }
    if (kindFilter === 'all' || kindFilter === 'diary') {
      for (const diary of soulDiaries) {
        items.push({ kind: 'diary', id: `diary:${diary.id}`, createdAt: diary.createdAt, diary });
      }
    }
    return items.sort((a, b) => b.createdAt - a.createdAt);
  }, [soulJournals, soulDiaries, kindFilter]);

  const soulCalendar = useMemo(
    () => filterActiveCalendarEvents(calendarEvents.filter((c) => c.soulId === soul.id)),
    [calendarEvents, soul.id]
  );

  const recentText = useMemo(
    () => messages.slice(-4).map((m) => getActiveMessageText(m)).join('\n'),
    [messages]
  );

  const triggeredJournals = useMemo(
    () => matchJournalEntries(journals, recentText, soul.id, 6),
    [journals, recentText, soul.id]
  );

  const estimatedPromptTokens = useMemo(() => {
    const baseText = [
      soul.backstory,
      soul.keyMemories,
      soul.learnedContext,
      soul.sharedNotes,
      recentText,
    ].join('\n');
    return estimateContextTokens(baseText);
  }, [soul, recentText]);

  const handleAddMemorySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!memSummary.trim()) return;
    onAddMemory({
      soulId: soul.id,
      summary: memSummary.trim(),
      category: memCategory,
      tier: memTier,
      importance: memImportance,
      pinned: memPinned,
    });
    setMemSummary('');
    setMemPinned(false);
  };

  const handleJournalPhoto = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const remoteUrl = await tryUploadSoulAsset('journals', file, file.name);
    if (remoteUrl) {
      setJourPhotoUrl(remoteUrl);
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setJourPhotoUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleAddJournalSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jourTitle.trim() || !jourContent.trim()) return;
    onAddJournal({
      soulId: jourScope === 'global' ? 'global' : soul.id,
      title: jourTitle.trim(),
      keywords: jourKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
      content: jourContent.trim(),
      ...(jourPhotoUrl ? { photoUrl: jourPhotoUrl } : {}),
      pinnedAlways: jourPinned,
    });
    setJourTitle('');
    setJourKeywords('');
    setJourContent('');
    setJourPhotoUrl('');
    setJourPinned(false);
    setAddEntryOpen(false);
  };

  const handleAddDiarySubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onAddDiary || !diaryTitle.trim() || !diaryBody.trim()) return;
    onAddDiary({
      soulId: soul.id,
      dateStr: diaryDateStr.trim() || new Date().toISOString().slice(0, 10),
      title: diaryTitle.trim(),
      mood: diaryMood.trim() || 'Reflective',
      entry: diaryBody.trim(),
    });
    setDiaryTitle('');
    setDiaryMood('');
    setDiaryBody('');
    setAddEntryOpen(false);
  };

  const handleAddCalendarSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!calTitle.trim()) return;
    onAddCalendarEvent({
      soulId: soul.id,
      title: calTitle.trim(),
      dateTimeISO: new Date(calWhen).toISOString(),
      notes: calNotes.trim(),
    });
    setCalTitle('');
    setCalNotes('');
  };

  const exportCalendarICS = () => {
    const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Soul Engine//Shared Schedule//EN'];
    for (const ev of soulCalendar) {
      const start = new Date(ev.dateTimeISO).toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
      lines.push(
        'BEGIN:VEVENT',
        `UID:${ev.id}@soulengine`,
        `DTSTART:${start}`,
        `SUMMARY:${soul.name}: ${ev.title}`,
        `DESCRIPTION:${ev.notes || ''}`,
        'END:VEVENT'
      );
    }
    lines.push('END:VCALENDAR');
    const blob = new Blob([lines.join('\r\n')], { type: 'text/calendar' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${soul.name.toLowerCase().replace(/\s+/g, '_')}_schedule.ics`;
    a.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="flex flex-col h-full bg-[#F7F9FC] dark:bg-[#141317] text-[#111318] dark:text-[#F2F2F5]">
      <div className="shrink-0 px-3 sm:px-4 py-2.5 sm:py-3 border-b border-[#E1E6F0] dark:border-[#272730] flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="font-display text-sm sm:text-base font-semibold truncate">
            {soul.name} · Mind & Memory
          </h3>
          <p className="text-[11px] sm:text-xs text-[#5F677A] dark:text-[#9898A6] font-mono-tabular">
            {memories.filter((m) => m.soulId === soul.id && m.tier !== 'archived_lorebook' && m.tier !== 'rolled_into_diary').length} Memories · {soulDiaries.length} Diaries · ~{estimatedPromptTokens} tok
          </p>
        </div>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            aria-label="Close memory inspector"
            className="min-h-[40px] min-w-[40px] flex items-center justify-center rounded-xl hover:bg-slate-900/5 dark:hover:bg-white/5"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Compact Mobile Section Select */}
      <div className="sm:hidden px-3 py-2 border-b border-[#E1E6F0] dark:border-[#272730]">
        <label htmlFor="memory-drawer-mobile-tab" className="sr-only">
          Memory Section
        </label>
        <select
          id="memory-drawer-mobile-tab"
          value={subTab}
          onChange={(e) => setSubTab(e.target.value as MemorySubTab)}
          className="w-full min-h-[36px] rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#1A1A22] px-3 text-xs font-semibold"
        >
          <option value="mindmap">6-Layer Mind Map</option>
          <option value="ltm">Long-Term Memory Stream</option>
          <option value="lore_journals">Lore &amp; Daily Diaries</option>
          <option value="calendar">Shared Schedule</option>
        </select>
      </div>

      <div className="hidden sm:flex px-3 pt-2 pb-2 items-center gap-1 border-b border-[#E1E6F0] dark:border-[#272730] overflow-x-auto">
        {(
          [
            ['mindmap', 'Mind Map'],
            ['ltm', 'Memory'],
            ['lore_journals', 'Lore & Journals'],
            ['calendar', 'Schedule'],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            onClick={() => setSubTab(key)}
            className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors whitespace-nowrap shrink-0 ${
              subTab === key
                ? 'bg-[#D94A56] text-white'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-3 sm:space-y-4">
        {subTab === 'mindmap' && (
          <MindMapInspector
            soulName={soul.name}
            mindMap={soul.mindMap}
            isConsolidating={isConsolidating}
            onConsolidateNow={onConsolidateNow}
            onResetMindMap={onResetMindMap}
          />
        )}

        {(subTab === 'ltm' || subTab === 'lore_journals') && (
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2 text-[#5F677A] dark:text-[#9898A6]" />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={
                subTab === 'ltm'
                  ? 'Filter memories...'
                  : 'Filter lore keywords, titles, or diary reflections...'
              }
              aria-label="Search memory records"
              className="w-full min-h-[38px] rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#1A1A22] pl-9 pr-3 text-xs"
            />
          </div>
        )}

        {subTab === 'ltm' && (
          <>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={onConsolidateNow}
                disabled={isConsolidating || messages.length < 2}
                className="flex-1 min-h-[42px] px-4 rounded-xl bg-[#111318] dark:bg-[#F2F2F5] text-white dark:text-[#111010] text-xs font-semibold flex items-center justify-center gap-2 hover:opacity-90 disabled:opacity-40"
              >
                <Sparkles className="w-3.5 h-3.5" />
                {isConsolidating ? 'Consolidating...' : 'Consolidate Chat'}
              </button>
              {memories.some((m) => m.soulId === soul.id) && (
                <button
                  type="button"
                  onClick={() => setConfirmClearMemOpen(true)}
                  className="min-h-[42px] px-3 rounded-xl border border-red-200 dark:border-red-500/30 text-xs font-semibold text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-500/10"
                >
                  Clear All
                </button>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              {/* Compact Mobile Tier Dropdown */}
              <select
                value={tierFilter}
                onChange={(e) => setTierFilter(e.target.value as 'all' | MemoryTier)}
                aria-label="Filter memory tier"
                className="sm:hidden min-h-[32px] rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] px-2 text-[11px] font-medium"
              >
                <option value="all">All Tiers</option>
                <option value="cascaded">Cascaded</option>
                <option value="long">Long-Term</option>
                <option value="medium">Medium</option>
              </select>

              <div className="hidden sm:flex items-center gap-1.5 overflow-x-auto">
                {(
                  [
                    ['all', 'All Tiers'],
                    ['cascaded', 'Cascaded'],
                    ['long', 'Long-Term'],
                    ['medium', 'Medium'],
                  ] as const
                ).map(([tier, label]) => (
                  <button
                    key={tier}
                    type="button"
                    onClick={() => setTierFilter(tier)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium shrink-0 ${
                      tierFilter === tier
                        ? 'bg-[#E1E6F0] text-[#111318] dark:bg-white/15 dark:text-[#F2F2F5] font-semibold'
                        : 'text-[#5F677A] dark:text-[#9898A6]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              {onGraduateMemories && (
                <button
                  type="button"
                  onClick={() => onGraduateMemories(soul.id)}
                  title={
                    settledGraduationCount > 0
                      ? `Graduate ${settledGraduationCount} settled memories (>7 days) to Lorebooks`
                      : 'Graduate Old Memories (>7 days) to keyword Lorebooks'
                  }
                  aria-label="Graduate Old Memories"
                  className="ml-auto px-2.5 py-1 rounded-lg border border-[#D94A56]/40 bg-[#D94A56]/10 text-[#D94A56] hover:bg-[#D94A56]/20 text-[11px] font-semibold flex items-center gap-1.5 transition-colors shrink-0"
                >
                  <BookOpen className="w-3.5 h-3.5" />
                  <span>Graduate Old</span>
                  {settledGraduationCount > 0 && (
                    <span className="px-1.5 py-0.2 rounded-full bg-[#D94A56] text-white text-[9px] font-bold">
                      {settledGraduationCount}
                    </span>
                  )}
                </button>
              )}
            </div>

            <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3.5 space-y-2.5">
              <div className="flex items-center gap-1.5 text-xs font-semibold">
                <Brain className="w-3.5 h-3.5 text-[#D94A56]" />
                Learned Context & Shared Notes
              </div>
              <textarea
                rows={2}
                value={soul.learnedContext}
                onChange={(e) => onUpdateSoulPatch(soul.id, { learnedContext: e.target.value })}
                placeholder="Auto-updated evolving context about your dynamic..."
                aria-label="Learned Context"
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2 text-xs"
              />
              <textarea
                rows={2}
                value={soul.sharedNotes}
                onChange={(e) => onUpdateSoulPatch(soul.id, { sharedNotes: e.target.value })}
                placeholder="Shared notes between you and this Soul..."
                aria-label="Shared Notes"
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2 text-xs"
              />
            </div>

            <form
              onSubmit={handleAddMemorySubmit}
              className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3.5 space-y-2.5"
            >
              <label htmlFor="new-mem-summary" className="block text-xs font-semibold">
                Add Tiered Memory
              </label>
              <textarea
                id="new-mem-summary"
                rows={2}
                value={memSummary}
                onChange={(e) => setMemSummary(e.target.value)}
                placeholder="e.g. You both planned to test out that downtown espresso spot."
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2.5 text-xs"
              />
              <div className="grid grid-cols-3 gap-1.5">
                <select
                  value={memTier}
                  onChange={(e) => setMemTier(e.target.value as MemoryTier)}
                  aria-label="Memory tier"
                  className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-1.5 py-1.5 text-[11px]"
                >
                  <option value="medium">Medium</option>
                  <option value="long">Long</option>
                  <option value="cascaded">Cascaded</option>
                </select>
                <select
                  value={memCategory}
                  onChange={(e) => setMemCategory(e.target.value as MemoryCategory)}
                  aria-label="Memory category"
                  className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-1.5 py-1.5 text-[11px]"
                >
                  <option value="episode">Episode</option>
                  <option value="fact">Fact</option>
                  <option value="preference">Preference</option>
                  <option value="relationship">Relation</option>
                </select>
                <select
                  value={memImportance}
                  onChange={(e) => setMemImportance(Number(e.target.value) as 1 | 2 | 3)}
                  aria-label="Memory importance"
                  className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-1.5 py-1.5 text-[11px]"
                >
                  <option value={1}>Casual</option>
                  <option value={2}>Notable</option>
                  <option value={3}>Core</option>
                </select>
              </div>
              <div className="flex items-center justify-between gap-2 pt-0.5">
                <label className="flex items-center gap-1.5 text-xs cursor-pointer">
                  <input
                    type="checkbox"
                    checked={memPinned}
                    onChange={(e) => setMemPinned(e.target.checked)}
                    className="accent-[#D94A56]"
                  />
                  Pin always
                </label>
                <button
                  type="submit"
                  disabled={!memSummary.trim()}
                  className="px-3.5 py-1.5 rounded-lg bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Save
                </button>
              </div>
            </form>

            <div className="space-y-2.5">
              {soulMemories.map((m) => (
                <div
                  key={m.id}
                  className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3 space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-2 text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                    <span>
                      {(m.tier || 'long').toUpperCase()} · {m.category}
                      {m.pinned ? ' · Pinned' : ''}
                    </span>
                    <div className="flex items-center gap-1">
                      {m.tier !== 'archived_lorebook' && m.tier !== 'rolled_into_diary' && onGraduateMemories && (
                        <button
                          type="button"
                          onClick={() => onGraduateMemories(soul.id, [m.id])}
                          title="Convert to Lorebook"
                          aria-label={`Convert to Lorebook: ${m.summary.slice(0, 20)}`}
                          className="p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5 text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] transition-colors"
                        >
                          <BookOpen className="w-3.5 h-3.5" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => onToggleMemoryPin(m.id)}
                        aria-label={m.pinned ? 'Unpin memory' : 'Pin memory'}
                        className={`p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5 ${
                          m.pinned ? 'text-[#D94A56]' : ''
                        }`}
                      >
                        <Pin className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => onDeleteMemory(m.id)}
                        aria-label="Delete memory"
                        className="p-1.5 rounded-lg hover:bg-red-500/10 hover:text-red-500"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  <p className="text-xs leading-relaxed">{m.summary}</p>
                </div>
              ))}
            </div>
          </>
        )}

        {subTab === 'lore_journals' && (
          <div className="space-y-3">
            {/* Kind Filter + Unified Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="inline-flex items-center rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-0.5">
                {(
                  [
                    ['all', `All (${soulJournals.length + soulDiaries.length})`],
                    ['lore', `Lore (${soulJournals.length})`],
                    ['diary', `Diary (${soulDiaries.length})`],
                  ] as const
                ).map(([kind, label]) => (
                  <button
                    key={kind}
                    type="button"
                    onClick={() => setKindFilter(kind)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                      kindFilter === kind
                        ? 'bg-[#D94A56] text-white'
                        : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  onClick={onGenerateDiaryNow}
                  disabled={isGeneratingDiary}
                  className="min-h-[34px] px-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] hover:border-[#D94A56] text-[11px] font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 disabled:opacity-40"
                >
                  <NotebookPen className="w-3.5 h-3.5 text-[#D94A56]" />
                  <span>{isGeneratingDiary ? 'Writing Diary...' : "Generate Today's Diary"}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setAddEntryOpen((open) => !open)}
                  className="min-h-[34px] px-3 rounded-xl bg-[#D94A56] text-white text-[11px] font-semibold flex items-center gap-1 whitespace-nowrap shrink-0 hover:bg-[#C33B47]"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{addEntryOpen ? 'Close' : 'Add Entry'}</span>
                </button>
              </div>
            </div>

            {addEntryOpen && (
              <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-semibold flex items-center gap-1.5">
                    {newEntryKind === 'lore' ? (
                      <BookOpen className="w-3.5 h-3.5 text-[#D94A56]" />
                    ) : (
                      <NotebookPen className="w-3.5 h-3.5 text-[#D94A56]" />
                    )}
                    New {newEntryKind === 'lore' ? 'Keyword Lore Entry' : 'Diary Reflection'}
                  </span>
                  <div className="inline-flex items-center rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-0.5">
                    <button
                      type="button"
                      onClick={() => setNewEntryKind('lore')}
                      className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                        newEntryKind === 'lore'
                          ? 'bg-[#D94A56] text-white'
                          : 'text-[#5F677A] dark:text-[#9898A6]'
                      }`}
                    >
                      Lore
                    </button>
                    {onAddDiary && (
                      <button
                        type="button"
                        onClick={() => setNewEntryKind('diary')}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-semibold transition-colors ${
                          newEntryKind === 'diary'
                            ? 'bg-[#D94A56] text-white'
                            : 'text-[#5F677A] dark:text-[#9898A6]'
                        }`}
                      >
                        Diary
                      </button>
                    )}
                  </div>
                </div>

                {newEntryKind === 'lore' ? (
                  <form onSubmit={handleAddJournalSubmit} className="space-y-2.5">
                    <input
                      type="text"
                      value={jourTitle}
                      onChange={(e) => setJourTitle(e.target.value)}
                      placeholder="Lore title (e.g. Studio Desk)"
                      className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
                    />
                    <input
                      type="text"
                      value={jourKeywords}
                      onChange={(e) => setJourKeywords(e.target.value)}
                      placeholder="Keywords, comma-separated (e.g. guitar, desk, studio)"
                      className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
                    />
                    <textarea
                      rows={3}
                      value={jourContent}
                      onChange={(e) => setJourContent(e.target.value)}
                      placeholder="Lore injected automatically whenever a keyword appears in chat..."
                      className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2.5 text-xs"
                    />
                    <div className="flex items-center gap-2">
                      <label className="px-3 py-1.5 rounded-lg border border-[#E1E6F0] dark:border-[#272730] text-xs cursor-pointer flex items-center gap-1.5">
                        <ImagePlus className="w-3.5 h-3.5" />
                        <span>{jourPhotoUrl ? 'Photo Attached' : 'Attach Photo'}</span>
                        <input
                          type="file"
                          accept="image/*"
                          onChange={handleJournalPhoto}
                          className="hidden"
                        />
                      </label>
                      {jourPhotoUrl && (
                        <img
                          src={jourPhotoUrl}
                          alt="Lore attachment preview"
                          className="h-8 w-8 rounded-lg object-cover"
                        />
                      )}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <select
                          value={jourScope}
                          onChange={(e) => setJourScope(e.target.value as 'soul' | 'global')}
                          aria-label="Lore scope"
                          className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-2 py-1 text-xs"
                        >
                          <option value="soul">{soul.name} only</option>
                          <option value="global">Global (All Souls)</option>
                        </select>
                        <label className="flex items-center gap-1 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={jourPinned}
                            onChange={(e) => setJourPinned(e.target.checked)}
                            className="accent-[#D94A56]"
                          />
                          Always on
                        </label>
                      </div>
                      <button
                        type="submit"
                        disabled={!jourTitle.trim() || !jourContent.trim()}
                        className="px-3.5 py-1.5 rounded-lg bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Save Lore
                      </button>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleAddDiarySubmit} className="space-y-2.5">
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="date"
                        value={diaryDateStr}
                        onChange={(e) => setDiaryDateStr(e.target.value)}
                        aria-label="Diary date"
                        className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs font-mono-tabular"
                      />
                      <input
                        type="text"
                        value={diaryMood}
                        onChange={(e) => setDiaryMood(e.target.value)}
                        placeholder="Mood (e.g. Reflective)"
                        className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
                      />
                    </div>
                    <input
                      type="text"
                      value={diaryTitle}
                      onChange={(e) => setDiaryTitle(e.target.value)}
                      placeholder="Diary headline..."
                      className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
                    />
                    <textarea
                      rows={3}
                      value={diaryBody}
                      onChange={(e) => setDiaryBody(e.target.value)}
                      placeholder={`Write a personal diary entry from ${soul.name}'s perspective...`}
                      className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-2.5 text-xs"
                    />
                    <div className="flex justify-end">
                      <button
                        type="submit"
                        disabled={!diaryTitle.trim() || !diaryBody.trim()}
                        className="px-3.5 py-1.5 rounded-lg bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-1 disabled:opacity-40 whitespace-nowrap"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        Save Diary
                      </button>
                    </div>
                  </form>
                )}
              </div>
            )}

            {unifiedEntries.length === 0 ? (
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6] py-6 text-center">
                No lore or diary entries match this filter yet.
              </p>
            ) : (
              <div className="space-y-2.5">
                {unifiedEntries.map((item) => {
                  if (item.kind === 'lore') {
                    const j = item.journal;
                    const isTriggered = triggeredJournals.some((t) => t.id === j.id);
                    return (
                      <article
                        key={item.id}
                        className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3.5 space-y-2"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="text-xs font-semibold truncate">{j.title}</div>
                            <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                              Lore · {j.soulId === 'global' ? 'Global' : soul.name} ·{' '}
                              {j.keywords.join(', ') || 'No keywords'}
                              {j.pinnedAlways ? ' · Always on' : ''}
                              {isTriggered ? ' · Triggered' : ''}
                            </div>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => onToggleJournalPin(j.id)}
                              aria-label="Toggle always active lore"
                              className={`p-1.5 rounded-lg hover:bg-slate-900/5 dark:hover:bg-white/5 ${
                                j.pinnedAlways ? 'text-[#D94A56]' : ''
                              }`}
                            >
                              <Pin className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteJournal(j.id)}
                              aria-label={`Delete lore ${j.title}`}
                              className="p-1.5 rounded-lg hover:bg-red-500/10 hover:text-red-500"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                        {j.photoUrl && (
                          <img
                            src={j.photoUrl}
                            alt={j.title}
                            className="w-full max-h-36 rounded-xl object-cover"
                          />
                        )}
                        <p className="text-xs text-[#5F677A] dark:text-[#C5C5D2] leading-relaxed">
                          {j.content}
                        </p>
                      </article>
                    );
                  }

                  const d = item.diary;
                  return (
                    <article
                      key={item.id}
                      className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3.5 space-y-1.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold truncate">{d.title}</div>
                          <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] font-mono-tabular">
                            Diary · {d.dateStr} · Mood: {d.mood}
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => onDeleteDiary(d.id)}
                          aria-label={`Delete diary ${d.title}`}
                          className="p-1.5 rounded-lg hover:bg-red-500/10 hover:text-red-500 shrink-0"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <p className="text-xs text-[#3B4252] dark:text-[#C5C5D2] leading-relaxed">
                        {d.entry}
                      </p>
                    </article>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {subTab === 'calendar' && (
          <div className="space-y-4">
            <form
              onSubmit={handleAddCalendarSubmit}
              className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3.5 space-y-2.5"
            >
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold flex items-center gap-1.5">
                  <Calendar className="w-3.5 h-3.5 text-[#D94A56]" />
                  Shared Calendar with {soul.name}
                </span>
                {soulCalendar.length > 0 && (
                  <button
                    type="button"
                    onClick={exportCalendarICS}
                    className="text-[11px] font-medium text-[#D94A56] flex items-center gap-1"
                  >
                    <Download className="w-3 h-3" />
                    .ICS
                  </button>
                )}
              </div>
              <input
                type="text"
                value={calTitle}
                onChange={(e) => setCalTitle(e.target.value)}
                placeholder="Event title (e.g. Evening check-in call)"
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
              />
              <input
                type="datetime-local"
                value={calWhen}
                onChange={(e) => setCalWhen(e.target.value)}
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
              />
              <input
                type="text"
                value={calNotes}
                onChange={(e) => setCalNotes(e.target.value)}
                placeholder="Optional notes..."
                className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 py-2 text-xs"
              />
              <button
                type="submit"
                disabled={!calTitle.trim()}
                className="w-full py-2 rounded-xl bg-[#D94A56] text-white text-xs font-semibold disabled:opacity-40"
              >
                Add to Shared Schedule
              </button>
            </form>

            <div className="space-y-2">
              {soulCalendar.map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#17171C] p-3 flex items-center justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-xs font-semibold truncate">{ev.title}</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                      {new Date(ev.dateTimeISO).toLocaleString([], {
                        month: 'short',
                        day: 'numeric',
                        hour: '2-digit',
                        minute: '2-digit',
                      })}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeleteCalendarEvent(ev.id)}
                    aria-label="Delete calendar event"
                    className="p-1.5 rounded-lg hover:bg-red-500/10 hover:text-red-500"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      <ConfirmModal
        open={confirmClearMemOpen}
        title={`Clear all memories for ${soul.name}?`}
        description="This permanently removes all stored medium, long-term, and cascaded memories for this Soul. Their 6-layer Mind Map and chat history remain untouched."
        confirmLabel="Clear Memories"
        onConfirm={() => {
          setConfirmClearMemOpen(false);
          onClearMemories();
        }}
        onCancel={() => setConfirmClearMemOpen(false)}
      />
    </div>
  );
};
