import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  BookOpen,
  Calendar,
  ChevronDown,
  ChevronRight,
  Clock,
  ImagePlus,
  LogOut,
  Pin,
  Plus,
  RefreshCw,
  Sparkles,
  Trash2,
} from 'lucide-react';
import type {
  CalendarEvent,
  ChatMessage,
  DiaryEntry,
  GroupRoom,
  JournalEntry,
  Soul,
} from '../types/soul';
import { buildTimeAwarenessContext, filterActiveCalendarEvents } from '../utils/memoryEngine';
import { formatLorebooksAndDiaryCount } from '../utils/cardFormat';
import { resolveSoulPortraitStage } from '../data/starterPortraits';
import type { PendingCalendarAction } from './ConfirmCalendarModal';
import { GoogleSignInButton } from './GoogleSignInButton';
import { HelpTip } from './HelpTip';
import { SoulAvatar } from './SoulAvatar';

interface ControlCenterSidebarProps {
  souls: Soul[];
  activeSoul: Soul | null;
  groups?: GroupRoom[];
  activeGroup?: GroupRoom | null;
  messages: ChatMessage[];
  journals: JournalEntry[];
  diaries: DiaryEntry[];
  calendarEvents: CalendarEvent[];
  calendarUserEmail: string | null;
  isSyncingCalendar: boolean;
  isGeneratingDiary: boolean;
  onSelectSoul: (soulId: string) => void;
  onSelectGroup?: (groupId: string) => void;
  onCreateSoul: () => void;
  onCreateGroup?: () => void;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onUpdateGroupRoom?: (groupId: string, patch: Partial<GroupRoom>) => void;
  onAddJournal: (entry: Omit<JournalEntry, 'id' | 'createdAt'>) => void;
  onToggleJournalPin: (id: string) => void;
  onDeleteJournal: (id: string) => void;
  onGenerateDiaryNow: () => void;
  onGoogleSignIn: () => void;
  onGoogleSignOut: () => void;
  onSyncGoogleCalendar: () => void;
  onRequestCalendarAction: (action: PendingCalendarAction) => void;
}

export const ControlCenterSidebar: React.FC<ControlCenterSidebarProps> = ({
  souls,
  activeSoul,
  activeGroup,
  messages,
  journals,
  diaries,
  calendarEvents,
  calendarUserEmail,
  isSyncingCalendar,
  isGeneratingDiary,
  onSelectSoul,
  onCreateSoul,
  onUpdateSoulPatch,
  onAddJournal,
  onToggleJournalPin,
  onDeleteJournal,
  onGenerateDiaryNow,
  onGoogleSignIn,
  onGoogleSignOut,
  onSyncGoogleCalendar,
  onRequestCalendarAction,
}) => {
  const [loreOpen, setLoreOpen] = useState(false);
  const [schedulerOpen, setSchedulerOpen] = useState(false);

  const [showAddJournal, setShowAddJournal] = useState(false);
  const [jTitle, setJTitle] = useState('');
  const [jKeywords, setJKeywords] = useState('');
  const [jContent, setJContent] = useState('');
  const [jGlobal, setJGlobal] = useState(false);
  const [jPhoto, setJPhoto] = useState<string | undefined>(undefined);

  const [evTitle, setEvTitle] = useState('');
  const [evTime, setEvTime] = useState('');

  const soulJournals = useMemo(() => {
    if (!activeSoul) return journals.filter((j) => j.soulId === 'global');
    return journals.filter((j) => j.soulId === activeSoul.id || j.soulId === 'global');
  }, [journals, activeSoul]);

  const soulDiaries = useMemo(
    () => (activeSoul ? diaries.filter((d) => d.soulId === activeSoul.id) : []),
    [diaries, activeSoul]
  );

  const loreCounts = useMemo(
    () => formatLorebooksAndDiaryCount(soulJournals.length, soulDiaries.length),
    [soulJournals.length, soulDiaries.length]
  );

  const soulEvents = useMemo(
    () =>
      activeSoul
        ? filterActiveCalendarEvents(calendarEvents.filter((c) => c.soulId === activeSoul.id))
        : [],
    [calendarEvents, activeSoul]
  );

  const timeAwareness = useMemo(() => {
    if (!activeSoul) return null;
    return buildTimeAwarenessContext({
      lastMessageAt: messages[messages.length - 1]?.createdAt,
      sleepStart: activeSoul.proactive.sleepStart,
      wakeTime: activeSoul.proactive.wakeTime,
      calendarEvents: soulEvents,
    });
  }, [messages, activeSoul, soulEvents]);

  const handleJournalPhoto = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setJPhoto(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleCreateJournal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!jTitle.trim() || !jContent.trim()) return;
    onAddJournal({
      soulId: jGlobal || !activeSoul ? 'global' : activeSoul.id,
      title: jTitle.trim(),
      keywords: jKeywords
        .split(',')
        .map((k) => k.trim())
        .filter(Boolean),
      content: jContent.trim(),
      photoUrl: jPhoto,
      pinnedAlways: false,
    });
    setJTitle('');
    setJKeywords('');
    setJContent('');
    setJPhoto(undefined);
    setShowAddJournal(false);
  };

  const handleAddEventClick = (e: React.FormEvent) => {
    e.preventDefault();
    if (!evTitle.trim() || !activeSoul) return;
    const iso = evTime
      ? new Date(evTime).toISOString()
      : new Date(Date.now() + 3600000).toISOString();
    onRequestCalendarAction({
      type: 'create',
      title: evTitle.trim(),
      dateTimeISO: iso,
      notes: `Shared reminder with ${activeSoul.name}`,
      syncToGoogle: Boolean(calendarUserEmail && activeSoul.proactive.googleCalendarSync),
    });
    setEvTitle('');
    setEvTime('');
  };

  const updateProactive = (patch: Partial<Soul['proactive']>) => {
    if (!activeSoul) return;
    onUpdateSoulPatch(activeSoul.id, {
      proactive: { ...activeSoul.proactive, ...patch },
    });
  };

  return (
    <aside className="hidden lg:flex flex-col w-72 shrink-0 border-r border-[#E1E6F0] dark:border-[#272730] bg-[#F1F4FA] dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] overflow-hidden">
      <div className="p-3 border-b border-[#E1E6F0] dark:border-[#272730] shrink-0">
        <div className="flex items-center justify-between px-1">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-[#111318] dark:text-[#F2F2F5]">
            <span className="tabular-nums">Souls ({souls.length})</span>
            <HelpTip
              title="Your Souls"
              body="Select a 1-on-1 Soul companion to text, or create a new companion in Manual Studio."
            />
          </div>
          <button
            type="button"
            onClick={onCreateSoul}
            aria-label="Create new Soul"
            className="px-2.5 py-1 rounded-lg bg-[#D94A56]/15 text-[#D94A56] text-[11px] font-semibold flex items-center gap-1 hover:bg-[#D94A56]/25 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3 h-3" />
            New
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto divide-y divide-[#E1E6F0] dark:divide-[#272730]">
        <div className="p-2.5 space-y-1">
          {souls.length === 0 ? (
            <div className="rounded-xl border border-dashed border-[#E1E6F0] dark:border-[#2C2C36] p-4 text-center space-y-2">
              <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                No Souls created yet.
              </p>
              <button
                type="button"
                onClick={onCreateSoul}
                className="w-full min-h-[34px] rounded-lg bg-[#D94A56] text-white text-[11px] font-semibold"
              >
                Create First Soul
              </button>
            </div>
          ) : (
            souls.map((soul) => {
              const selected = !activeGroup && activeSoul?.id === soul.id;
              return (
                <button
                  key={soul.id}
                  type="button"
                  onClick={() => onSelectSoul(soul.id)}
                  className={`w-full p-2 rounded-xl flex items-center gap-2.5 text-left transition-colors ${
                    selected
                      ? 'bg-white dark:bg-[#1C1C22] border border-[#E1E6F0] dark:border-[#343440]'
                      : 'hover:bg-slate-900/5 dark:hover:bg-white/5 border border-transparent'
                  }`}
                >
                  <SoulAvatar
                    name={soul.name}
                    src={resolveSoulPortraitStage(soul).portraitSrc}
                    size="sm"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-xs font-semibold truncate">{soul.name}</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate">
                      {soul.tagline}
                    </div>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {activeSoul && (
          <>
            <section className="p-3 space-y-2.5">
              <div className="w-full flex items-center justify-between gap-2 text-xs font-semibold">
                <div className="flex items-center gap-1.5 min-w-0 flex-wrap">
                  <button
                    type="button"
                    onClick={() => setLoreOpen((v) => !v)}
                    aria-expanded={loreOpen}
                    className="flex items-center gap-1.5 text-left hover:text-[#D94A56] transition-colors"
                  >
                    <BookOpen className="w-3.5 h-3.5 text-[#D94A56] shrink-0" />
                    <span>Lorebooks &amp; Diary ({loreCounts.total})</span>
                  </button>
                  <span className="text-[10px] font-normal px-1.5 py-0.5 rounded-md bg-[#D94A56]/10 text-[#C33B47] dark:text-[#E0606B] whitespace-nowrap">
                    {loreCounts.breakdown}
                  </span>
                  <HelpTip
                    title="Keyword Lore & Auto-Diary"
                    body="Keyword entries automatically inject context when triggered in chat. Enable Auto Daily Diary to let this Soul reflect on your day."
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setLoreOpen((v) => !v)}
                  aria-label={loreOpen ? 'Collapse Lorebooks and Diary' : 'Expand Lorebooks and Diary'}
                  className="p-0.5 rounded hover:bg-slate-900/5 dark:hover:bg-white/5"
                >
                  {loreOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
              </div>

              {loreOpen && (
                <div className="space-y-2.5 text-xs">
                  <div>
                    <label
                      htmlFor="ctrl-shared-notes"
                      className="block text-[11px] text-[#5F677A] dark:text-[#9898A6] mb-1"
                    >
                      Shared Key Notes
                    </label>
                    <textarea
                      id="ctrl-shared-notes"
                      rows={2}
                      value={activeSoul.sharedNotes}
                      onChange={(e) => onUpdateSoulPatch(activeSoul.id, { sharedNotes: e.target.value })}
                      placeholder="Ongoing projects, inside jokes, shared reminders..."
                      className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2 text-[11px]"
                    />
                  </div>

                  <div className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2.5 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="flex items-center gap-2 text-[11px] font-medium cursor-pointer">
                        <input
                          type="checkbox"
                          checked={activeSoul.proactive.autoDiaryEnabled}
                          onChange={(e) => updateProactive({ autoDiaryEnabled: e.target.checked })}
                          className="accent-[#D94A56]"
                        />
                        Auto Daily Diary ({soulDiaries.length})
                      </label>
                      <button
                        type="button"
                        onClick={onGenerateDiaryNow}
                        disabled={isGeneratingDiary}
                        className="px-2 py-1 rounded-lg bg-[#D94A56]/15 text-[#D94A56] text-[10px] font-semibold flex items-center gap-1"
                      >
                        <Sparkles className="w-3 h-3" />
                        {isGeneratingDiary ? 'Writing...' : 'Write Now'}
                      </button>
                    </div>
                    {soulDiaries[0] && (
                      <p className="text-[10px] text-[#5F677A] dark:text-[#9898A6] line-clamp-2">
                        Latest ({soulDiaries[0].dateStr}): {soulDiaries[0].entry}
                      </p>
                    )}
                  </div>

                  <div className="flex items-center justify-between">
                    <span className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                      Keyword & Global Entries
                    </span>
                    <button
                      type="button"
                      onClick={() => setShowAddJournal((s) => !s)}
                      className="text-[11px] font-semibold text-[#D94A56]"
                    >
                      {showAddJournal ? 'Close' : '+ Add Entry'}
                    </button>
                  </div>

                  {showAddJournal && (
                    <form
                      onSubmit={handleCreateJournal}
                      className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2.5 space-y-2"
                    >
                      <input
                        type="text"
                        value={jTitle}
                        onChange={(e) => setJTitle(e.target.value)}
                        placeholder="Title..."
                        className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-2 py-1 text-[11px]"
                      />
                      <input
                        type="text"
                        value={jKeywords}
                        onChange={(e) => setJKeywords(e.target.value)}
                        placeholder="Keywords (comma separated)"
                        className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-2 py-1 text-[11px]"
                      />
                      <textarea
                        rows={2}
                        value={jContent}
                        onChange={(e) => setJContent(e.target.value)}
                        placeholder="Lore details..."
                        className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent p-1.5 text-[11px]"
                      />
                      <div className="flex items-center justify-between text-[11px]">
                        <label className="flex items-center gap-1 cursor-pointer text-[#5F677A] dark:text-[#9898A6]">
                          <ImagePlus className="w-3.5 h-3.5 text-[#D94A56]" />
                          <span>{jPhoto ? 'Photo ready' : 'Photo'}</span>
                          <input type="file" accept="image/*" onChange={handleJournalPhoto} className="hidden" />
                        </label>
                        <label className="flex items-center gap-1 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={jGlobal}
                            onChange={(e) => setJGlobal(e.target.checked)}
                            className="accent-[#D94A56]"
                          />
                          Global
                        </label>
                        <button
                          type="submit"
                          className="px-2.5 py-1 rounded-lg bg-[#D94A56] text-white font-semibold"
                        >
                          Save
                        </button>
                      </div>
                    </form>
                  )}

                  <div className="space-y-1.5 max-h-40 overflow-y-auto pr-0.5">
                    {soulJournals.map((entry) => (
                      <div
                        key={entry.id}
                        className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2 space-y-1"
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-semibold text-[11px] truncate">
                            {entry.soulId === 'global' ? 'Global · ' : ''}
                            {entry.title}
                          </span>
                          <div className="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => onToggleJournalPin(entry.id)}
                              aria-label={`Pin ${entry.title}`}
                              className={`p-0.5 rounded ${entry.pinnedAlways ? 'text-[#D94A56]' : 'text-[#5F677A] dark:text-[#9898A6]'}`}
                            >
                              <Pin className="w-3 h-3" />
                            </button>
                            <button
                              type="button"
                              onClick={() => onDeleteJournal(entry.id)}
                              aria-label={`Delete ${entry.title}`}
                              className="p-0.5 text-[#5F677A] dark:text-[#9898A6] hover:text-red-500 dark:hover:text-red-400"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                        {entry.photoUrl && (
                          <img
                            src={entry.photoUrl}
                            alt={entry.title}
                            className="h-14 w-full object-cover rounded-lg"
                          />
                        )}
                        <p className="text-[10px] text-[#5F677A] dark:text-[#9898A6] line-clamp-2">
                          {entry.content}
                        </p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </section>

            <section className="p-3 space-y-2.5">
              <div className="w-full flex items-center justify-between gap-2 text-xs font-semibold">
                <div className="flex items-center gap-1.5 min-w-0">
                  <button
                    type="button"
                    onClick={() => setSchedulerOpen((v) => !v)}
                    aria-expanded={schedulerOpen}
                    className="flex items-center gap-1.5 text-left hover:text-[#D94A56] transition-colors"
                  >
                    <Clock className="w-3.5 h-3.5 text-[#D94A56] shrink-0" />
                    <span>Outreach &amp; Calendar</span>
                  </button>
                  <HelpTip
                    title="Proactive Outreach & Quiet Hours"
                    body="Controls how often this Soul reaches out unprompted, respects Quiet Hours, and syncs shared reminders with Google Calendar."
                  />
                </div>
                <button
                  type="button"
                  onClick={() => setSchedulerOpen((v) => !v)}
                  aria-label={schedulerOpen ? 'Collapse Outreach and Calendar' : 'Expand Outreach and Calendar'}
                  className="p-0.5 rounded hover:bg-slate-900/5 dark:hover:bg-white/5"
                >
                  {schedulerOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                </button>
              </div>

              {schedulerOpen && timeAwareness && (
                <div className="space-y-2.5 text-[11px]">
                  <div className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2.5 space-y-1">
                    <div className="text-[#5F677A] dark:text-[#C5C5D2] leading-snug">
                      {timeAwareness.summaryLine}
                    </div>
                    {timeAwareness.conflicts.length > 0 && (
                      <div className="flex items-start gap-1.5 text-amber-700 dark:text-amber-500 pt-1">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                        <span>{timeAwareness.conflicts[0]}</span>
                      </div>
                    )}
                  </div>

                  <div className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-medium">Check-In Frequency</span>
                      <select
                        value={activeSoul.proactive.frequencyMinutes}
                        onChange={(e) =>
                          updateProactive({ frequencyMinutes: Number(e.target.value) })
                        }
                        aria-label="Proactive check-in frequency"
                        className="rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-1.5 py-0.5 text-[11px]"
                      >
                        <option value={0}>Off</option>
                        <option value={1}>1 min (Live)</option>
                        <option value={15}>15 min</option>
                        <option value={30}>30 min</option>
                        <option value={60}>1 hour</option>
                        <option value={180}>3 hours</option>
                        <option value={360}>6 hours</option>
                        <option value={1440}>Daily</option>
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5">
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-[#5F677A] dark:text-[#9898A6]">Quiet Start</span>
                        <input
                          type="time"
                          value={activeSoul.proactive.quietStart}
                          onChange={(e) => updateProactive({ quietStart: e.target.value })}
                          className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-1.5 py-1 text-[10px]"
                        />
                      </label>
                      <label className="space-y-0.5">
                        <span className="text-[10px] text-[#5F677A] dark:text-[#9898A6]">Quiet End</span>
                        <input
                          type="time"
                          value={activeSoul.proactive.quietEnd}
                          onChange={(e) => updateProactive({ quietEnd: e.target.value })}
                          className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-1.5 py-1 text-[10px]"
                        />
                      </label>
                    </div>

                    <div className="grid grid-cols-2 gap-1 pt-1">
                      {(
                        [
                          ['allowVoiceNotes', 'Voice'],
                          ['allowCalls', 'Calls'],
                        ] as const
                      ).map(([field, label]) => (
                        <label
                          key={field}
                          className={`flex items-center justify-center gap-1 py-1 rounded-lg border cursor-pointer text-[10px] font-medium ${
                            activeSoul.proactive[field]
                              ? 'border-[#D94A56] bg-[#D94A56]/12 text-[#C33B47] dark:bg-[#D94A56]/15 dark:text-[#D94A56]'
                              : 'border-[#E1E6F0] dark:border-[#272730] text-[#5F677A] dark:text-[#9898A6]'
                          }`}
                        >
                          <input
                            type="checkbox"
                            checked={activeSoul.proactive[field]}
                            onChange={(e) => updateProactive({ [field]: e.target.checked })}
                            className="sr-only"
                          />
                          {label}
                        </label>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-2.5 space-y-2">
                    <div className="flex items-center justify-between">
                      <span className="font-semibold flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-[#D94A56]" />
                        Google Calendar
                      </span>
                      {calendarUserEmail && (
                        <button
                          type="button"
                          onClick={onGoogleSignOut}
                          aria-label="Disconnect Google Calendar"
                          className="text-[10px] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56] flex items-center gap-1"
                        >
                          <LogOut className="w-3 h-3" />
                          Disconnect
                        </button>
                      )}
                    </div>

                    {!calendarUserEmail ? (
                      <GoogleSignInButton onClick={onGoogleSignIn} label="Connect Google Calendar" />
                    ) : (
                      <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[10px] text-[#5F677A] dark:text-[#9898A6]">
                          <span className="truncate">{calendarUserEmail}</span>
                          <button
                            type="button"
                            onClick={onSyncGoogleCalendar}
                            disabled={isSyncingCalendar}
                            className="text-[#D94A56] font-semibold flex items-center gap-1 shrink-0"
                          >
                            <RefreshCw className={`w-3 h-3 ${isSyncingCalendar ? 'animate-spin' : ''}`} />
                            Sync
                          </button>
                        </div>
                        <label className="flex items-center gap-1.5 text-[10px] cursor-pointer">
                          <input
                            type="checkbox"
                            checked={activeSoul.proactive.googleCalendarSync}
                            onChange={(e) =>
                              updateProactive({ googleCalendarSync: e.target.checked })
                            }
                            className="accent-[#D94A56]"
                          />
                          <span>Two-way sync reminders with Google Calendar</span>
                        </label>
                      </div>
                    )}

                    <form onSubmit={handleAddEventClick} className="space-y-1.5 pt-1">
                      <input
                        type="text"
                        value={evTitle}
                        onChange={(e) => setEvTitle(e.target.value)}
                        placeholder="Add shared reminder..."
                        className="w-full rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-2 py-1 text-[11px]"
                      />
                      <div className="flex gap-1">
                        <input
                          type="datetime-local"
                          value={evTime}
                          onChange={(e) => setEvTime(e.target.value)}
                          className="flex-1 rounded-lg border border-[#E1E6F0] dark:border-[#272730] bg-transparent px-1.5 py-1 text-[10px]"
                        />
                        <button
                          type="submit"
                          disabled={!evTitle.trim()}
                          className="px-2.5 py-1 rounded-lg bg-[#D94A56] text-white font-semibold text-[10px] disabled:opacity-40"
                        >
                          Add
                        </button>
                      </div>
                    </form>

                    {soulEvents.length > 0 && (
                      <div className="space-y-1 max-h-28 overflow-y-auto pt-1">
                        {soulEvents.slice(0, 4).map((ev) => (
                          <div
                            key={ev.id}
                            className="flex items-center justify-between gap-1 rounded-lg bg-[#F4F6FB] dark:bg-[#16161B] px-2 py-1 text-[10px]"
                          >
                            <div className="min-w-0">
                              <div className="truncate font-medium">
                                {ev.source === 'google' ? 'GCal · ' : ''}
                                {ev.title}
                              </div>
                              <div className="font-mono-tabular text-[#5F677A] dark:text-[#9898A6]">
                                {new Date(ev.dateTimeISO).toLocaleTimeString([], {
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() =>
                                onRequestCalendarAction({
                                  type: 'delete',
                                  title: ev.title,
                                  dateTimeISO: ev.dateTimeISO,
                                  eventId: ev.id,
                                  googleEventId: ev.googleEventId,
                                  syncToGoogle: Boolean(ev.googleEventId),
                                })
                              }
                              aria-label={`Remove ${ev.title}`}
                              className="p-1 text-[#5F677A] dark:text-[#9898A6] hover:text-red-500 dark:hover:text-red-400 shrink-0"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              )}
            </section>
          </>
        )}
      </div>
    </aside>
  );
};
