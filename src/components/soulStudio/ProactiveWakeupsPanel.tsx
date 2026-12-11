import React, { useCallback, useEffect, useState } from 'react';
import { BellRing, CalendarClock, Loader2, Mic, Play, Plus, Trash2, Volume2 } from 'lucide-react';
import type { SoulSchedule, SoulScheduleCronType } from '../../types/soul';
import {
  createSoulSchedule,
  deleteSoulSchedule,
  fetchSoulSchedules,
  runSoulScheduleNow,
  updateSoulSchedule,
} from '../../services/geminiClient';
import { HelpTip } from '../HelpTip';

interface ProactiveWakeupsPanelProps {
  soulId?: string;
  soulName: string;
}

interface SchedulePreset {
  label: string;
  timeOfDay: string;
  cronType: SoulScheduleCronType;
  prompt: string;
}

const WAKEUP_PRESETS: SchedulePreset[] = [
  {
    label: 'Morning Check-In',
    timeOfDay: '08:30',
    cronType: 'daily',
    prompt:
      'Send a warm morning check-in asking about rest, today’s priorities, or any upcoming schedule items.',
  },
  {
    label: 'Afternoon Pulse',
    timeOfDay: '15:00',
    cronType: 'weekdays',
    prompt:
      'Check in mid-afternoon with a brief pulse check on focus, energy, and any urgent emails or tasks.',
  },
  {
    label: 'Evening Debrief',
    timeOfDay: '20:30',
    cronType: 'daily',
    prompt:
      'Send an evening reflection checking how the day went and touching on open threads or goals.',
  },
  {
    label: 'Late-Night Wind-Down',
    timeOfDay: '01:00',
    cronType: 'daily',
    prompt:
      'Send a gentle late-night check-in keeping things calm, warm, and unhurried.',
  },
];

const CRON_LABELS: Record<SoulScheduleCronType, string> = {
  daily: 'Daily',
  weekdays: 'Weekdays',
  weekends: 'Weekends',
  once: 'Once',
};

const inputClass =
  'w-full min-h-[40px] rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] px-3 text-xs sm:text-sm text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56] transition-colors';

function getDefaultTimeZone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
}

function formatRunTimestamp(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return '—';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  try {
    return new Intl.DateTimeFormat(undefined, {
      timeZone,
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(ms));
  } catch {
    return new Date(ms).toLocaleString();
  }
}

export const ProactiveWakeupsPanel: React.FC<ProactiveWakeupsPanelProps> = ({
  soulId,
  soulName,
}) => {
  const [schedules, setSchedules] = useState<SoulSchedule[]>([]);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [noticeMsg, setNoticeMsg] = useState<string | null>(null);

  const [formOpen, setFormOpen] = useState(false);
  const [label, setLabel] = useState('Morning Check-In');
  const [timeOfDay, setTimeOfDay] = useState('08:30');
  const [cronType, setCronType] = useState<SoulScheduleCronType>('daily');
  const [timezone, setTimezone] = useState(() => getDefaultTimeZone());
  const [prompt, setPrompt] = useState(WAKEUP_PRESETS[0].prompt);
  const [includeWorkspaceContext, setIncludeWorkspaceContext] = useState(true);
  const [voiceNoteEnabled, setVoiceNoteEnabled] = useState(false);

  const loadSchedules = useCallback(async () => {
    if (!soulId) return;
    setLoading(true);
    setErrorMsg(null);
    try {
      const items = await fetchSoulSchedules(soulId);
      setSchedules(items);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load scheduled wake-ups.');
    } finally {
      setLoading(false);
    }
  }, [soulId]);

  useEffect(() => {
    void loadSchedules();
  }, [loadSchedules]);

  useEffect(() => {
    const handleUpdated = () => {
      void loadSchedules();
    };
    window.addEventListener('soul:schedules-updated', handleUpdated);
    return () => window.removeEventListener('soul:schedules-updated', handleUpdated);
  }, [loadSchedules]);

  const handlePresetAdd = async (preset: SchedulePreset) => {
    if (!soulId || saving) return;
    setSaving(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await createSoulSchedule({
        soulId,
        label: preset.label,
        timeOfDay: preset.timeOfDay,
        cronType: preset.cronType,
        timezone: getDefaultTimeZone(),
        prompt: preset.prompt,
        includeWorkspaceContext: true,
        enabled: true,
      });
      setSchedules((prev) => [...prev, created]);
      setNoticeMsg(`Scheduled "${created.label}" at ${created.timeOfDay}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save schedule.');
    } finally {
      setSaving(false);
    }
  };

  const handleCreateCustom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!soulId || saving) return;
    setSaving(true);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const created = await createSoulSchedule({
        soulId,
        label: label.trim() || 'Scheduled Check-In',
        timeOfDay,
        cronType,
        timezone: timezone.trim() || getDefaultTimeZone(),
        prompt:
          prompt.trim() ||
          'Check in warmly based on recent context, upcoming calendar events, and active goals.',
        includeWorkspaceContext,
        voiceNoteEnabled,
        enabled: true,
      });
      setSchedules((prev) => [...prev, created]);
      setFormOpen(false);
      setNoticeMsg(`Scheduled "${created.label}" at ${created.timeOfDay}.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not create schedule.');
    } finally {
      setSaving(false);
    }
  };

  const handleToggleEnabled = async (item: SoulSchedule) => {
    if (busyId) return;
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const updated = await updateSoulSchedule(item.id, { enabled: !item.enabled });
      setSchedules((prev) => prev.map((s) => (s.id === item.id ? updated : s)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update schedule.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleVoiceNote = async (item: SoulSchedule) => {
    if (busyId) return;
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const updated = await updateSoulSchedule(item.id, {
        voiceNoteEnabled: !item.voiceNoteEnabled,
      });
      setSchedules((prev) => prev.map((s) => (s.id === item.id ? updated : s)));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not update voice note setting.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: string) => {
    if (busyId) return;
    setBusyId(id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      await deleteSoulSchedule(id);
      setSchedules((prev) => prev.filter((s) => s.id !== id));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete schedule.');
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (item: SoulSchedule) => {
    if (busyId) return;
    setBusyId(item.id);
    setErrorMsg(null);
    setNoticeMsg(null);
    try {
      const res = await runSoulScheduleNow(item.id);
      if (res.schedule) {
        setSchedules((prev) => prev.map((s) => (s.id === item.id ? res.schedule! : s)));
      }
      if (res.skipped) {
        setNoticeMsg(`${soulName} chose not to interrupt right now.`);
      } else {
        setNoticeMsg(
          `Dispatched "${item.label}" to chat${typeof res.pushSent === 'number' && res.pushSent > 0 ? ` (${res.pushSent} push sent)` : ''}.`
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not trigger scheduled wake-up.');
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-2">
            <CalendarClock className="w-4 h-4 text-[#D94A56]" />
            <h3 className="text-sm font-semibold text-[#111318] dark:text-white">
              Proactive Wake-Ups (Cron Schedules)
            </h3>
            <HelpTip
              title="Proactive Wake-Ups"
              body="Server-side scheduled wake-ups for this Soul. Scheduled times run even during Quiet Hours and deliver a message + Web Push notification."
            />
          </div>
          <p className="text-xs text-[#5F677A] dark:text-[#71717A] mt-0.5">
            Triggers {soulName || 'this Soul'} at exact local times even during Quiet Hours.
          </p>
        </div>

        {soulId && (
          <button
            type="button"
            onClick={() => setFormOpen((o) => !o)}
            className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#E4E4EC] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Plus className="w-3.5 h-3.5 text-[#D94A56]" />
            <span>{formOpen ? 'Close Form' : 'Custom Wake-Up'}</span>
          </button>
        )}
      </div>

      {!soulId ? (
        <div className="rounded-xl border border-[#D9E0EC] dark:border-[#27272F] bg-[#F4F6FB] dark:bg-[#09090B] px-3.5 py-3 text-xs text-[#5F677A] dark:text-[#A1A1AA]">
          Save this Soul first to add server-side scheduled wake-ups.
        </div>
      ) : (
        <>
          {/* 1-Click Presets */}
          <div className="space-y-1.5">
            <div className="text-[11px] font-medium uppercase tracking-wide text-[#5F677A] dark:text-[#8E8E9E]">
              1-Click Presets
            </div>
            <div className="flex flex-wrap gap-2">
              {WAKEUP_PRESETS.map((preset) => (
                <button
                  key={preset.label}
                  type="button"
                  disabled={saving}
                  onClick={() => void handlePresetAdd(preset)}
                  className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#E4E4EC] flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  <BellRing className="w-3 h-3 text-[#D94A56]" />
                  <span>{preset.label}</span>
                  <span className="text-[11px] text-[#5F677A] dark:text-[#8E8E9E] tabular-nums">
                    {preset.timeOfDay}
                  </span>
                </button>
              ))}
            </div>
          </div>

          {/* Custom Schedule Builder */}
          {formOpen && (
            <form
              onSubmit={handleCreateCustom}
              className="rounded-xl border border-[#D9E0EC] dark:border-[#27272F] bg-[#F4F6FB] dark:bg-[#09090B] p-3.5 space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="font-medium text-[#111318] dark:text-[#E4E4EC]">Label</span>
                  <input
                    type="text"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    placeholder="Morning Check-In"
                    required
                    className={inputClass}
                  />
                </label>

                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-[#111318] dark:text-[#E4E4EC]">Time</span>
                    <input
                      type="time"
                      value={timeOfDay}
                      onChange={(e) => setTimeOfDay(e.target.value)}
                      required
                      className={`${inputClass} tabular-nums`}
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="font-medium text-[#111318] dark:text-[#E4E4EC]">Cadence</span>
                    <select
                      value={cronType}
                      onChange={(e) => setCronType(e.target.value as SoulScheduleCronType)}
                      className={inputClass}
                    >
                      <option value="daily">Daily</option>
                      <option value="weekdays">Weekdays</option>
                      <option value="weekends">Weekends</option>
                      <option value="once">Once</option>
                    </select>
                  </label>
                </div>
              </div>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[#111318] dark:text-[#E4E4EC]">
                  Timezone (IANA)
                </span>
                <input
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="America/New_York"
                  required
                  className={inputClass}
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-[#111318] dark:text-[#E4E4EC]">
                  Wake-Up Prompt
                </span>
                <textarea
                  rows={2}
                  value={prompt}
                  onChange={(e) => setPrompt(e.target.value)}
                  placeholder="What should they check in about at this time?"
                  className="w-full rounded-xl border border-[#D9E0EC] bg-white p-2.5 text-xs sm:text-sm text-[#111318] dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#F4F4F5] focus:outline-none focus:border-[#D94A56]"
                />
              </label>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                <div className="flex flex-wrap items-center gap-4">
                  <label className="flex items-center gap-2 text-xs text-[#111318] dark:text-[#E4E4EC] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={includeWorkspaceContext}
                      onChange={(e) => setIncludeWorkspaceContext(e.target.checked)}
                      className="h-4 w-4 accent-[#D94A56]"
                    />
                    <span>Include Google Calendar, Gmail &amp; Tasks context</span>
                  </label>

                  <label className="flex items-center gap-2 text-xs text-[#111318] dark:text-[#E4E4EC] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={voiceNoteEnabled}
                      onChange={(e) => setVoiceNoteEnabled(e.target.checked)}
                      className="h-4 w-4 accent-[#D94A56]"
                    />
                    <span className="inline-flex items-center gap-1">
                      <Mic className="w-3.5 h-3.5 text-[#D94A56]" />
                      <span>Deliver as Voice Note</span>
                    </span>
                  </label>
                </div>

                <button
                  type="submit"
                  disabled={saving}
                  className="px-4 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 whitespace-nowrap shrink-0"
                >
                  {saving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Save Schedule</span>
                </button>
              </div>
            </form>
          )}

          {errorMsg && (
            <div className="rounded-xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3 py-2 text-xs text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}

          {noticeMsg && (
            <div className="rounded-xl border border-emerald-200 dark:border-emerald-500/30 bg-emerald-50 dark:bg-emerald-500/10 px-3 py-2 text-xs text-emerald-700 dark:text-emerald-300">
              {noticeMsg}
            </div>
          )}

          {/* Active Schedules List */}
          {loading ? (
            <div className="flex items-center gap-2 text-xs text-[#5F677A] dark:text-[#8E8E9E] py-2">
              <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56]" />
              <span>Loading schedules…</span>
            </div>
          ) : schedules.length === 0 ? (
            <div className="text-xs text-[#5F677A] dark:text-[#71717A] py-1">
              No scheduled wake-ups configured yet. Pick a preset above or add a custom schedule.
            </div>
          ) : (
            <div className="space-y-2">
              {schedules.map((item) => {
                const isBusy = busyId === item.id;
                return (
                  <div
                    key={item.id}
                    className="rounded-xl border border-[#D9E0EC] dark:border-[#27272F] bg-[#F4F6FB] dark:bg-[#09090B] p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs sm:text-sm font-semibold text-[#111318] dark:text-white">
                          {item.label}
                        </span>
                        <span className="rounded-md border border-[#D9E0EC] dark:border-[#27272F] bg-white dark:bg-[#18181B] px-1.5 py-0.5 text-[11px] font-medium text-[#111318] dark:text-[#E4E4EC] tabular-nums">
                          {item.timeOfDay} · {CRON_LABELS[item.cronType]}
                        </span>
                        <span className="text-[11px] text-[#5F677A] dark:text-[#8E8E9E]">
                          {item.timezone}
                        </span>
                      </div>

                      <p className="text-xs text-[#5F677A] dark:text-[#A1A1AA] line-clamp-2">
                        {item.prompt}
                      </p>

                      <div className="flex flex-wrap items-center gap-3 text-[11px] text-[#5F677A] dark:text-[#8E8E9E] tabular-nums">
                        <span>
                          Next run:{' '}
                          {item.enabled
                            ? formatRunTimestamp(item.nextRunAt, item.timezone)
                            : 'Paused'}
                        </span>
                        {item.lastRunAt && (
                          <span>Last run: {formatRunTimestamp(item.lastRunAt, item.timezone)}</span>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleToggleVoiceNote(item)}
                        aria-pressed={Boolean(item.voiceNoteEnabled)}
                        title="Toggle spoken TTS voice note delivery"
                        className={`px-2 py-1 rounded-lg border text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap shrink-0 disabled:opacity-50 ${
                          item.voiceNoteEnabled
                            ? 'border-[#D94A56] bg-[#D94A56]/15 text-[#D94A56]'
                            : 'border-[#D9E0EC] dark:border-[#27272F] bg-white dark:bg-[#18181B] text-[#5F677A] dark:text-[#9898A6] hover:border-[#D94A56]'
                        }`}
                      >
                        <Volume2 className="w-3 h-3 shrink-0" />
                        <span>Voice Note</span>
                      </button>

                      <label className="flex items-center gap-1.5 text-xs text-[#5F677A] dark:text-[#A1A1AA] cursor-pointer whitespace-nowrap">
                        <input
                          type="checkbox"
                          checked={item.enabled}
                          disabled={isBusy}
                          onChange={() => void handleToggleEnabled(item)}
                          aria-label={`Enable ${item.label}`}
                          className="h-4 w-4 accent-[#D94A56] cursor-pointer"
                        />
                        <span>{item.enabled ? 'On' : 'Off'}</span>
                      </label>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleRunNow(item)}
                        className="px-2.5 py-1.5 rounded-lg border border-[#D9E0EC] dark:border-[#27272F] bg-white dark:bg-[#18181B] hover:border-[#D94A56] text-xs font-medium text-[#111318] dark:text-[#E4E4EC] flex items-center gap-1 disabled:opacity-50 whitespace-nowrap shrink-0"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3 h-3 animate-spin text-[#D94A56]" />
                        ) : (
                          <Play className="w-3 h-3 text-[#D94A56]" />
                        )}
                        <span>Test Now</span>
                      </button>

                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => void handleDelete(item.id)}
                        aria-label={`Delete ${item.label}`}
                        className="p-1.5 rounded-lg text-[#5F677A] hover:text-red-500 hover:bg-red-500/10 disabled:opacity-50 shrink-0"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </>
      )}
    </div>
  );
};
