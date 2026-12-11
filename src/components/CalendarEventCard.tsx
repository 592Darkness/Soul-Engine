import React from 'react';
import { Calendar, Clock, MapPin, Video, Users } from 'lucide-react';
import type { CalendarEventCardState } from '../types/soul';

interface CalendarEventCardProps {
  event: CalendarEventCardState;
}

function formatLocalRange(
  startTime: string,
  endTime: string,
  isAllDay?: boolean,
  timeZone?: string
): string {
  if (!startTime) return '';
  if (isAllDay || /^\d{4}-\d{2}-\d{2}$/.test(startTime)) {
    return endTime && endTime !== startTime ? `${startTime} – ${endTime} (All day)` : `${startTime} (All day)`;
  }
  const start = new Date(startTime);
  const end = endTime ? new Date(endTime) : null;
  if (Number.isNaN(start.getTime())) return startTime;

  const optsDate: Intl.DateTimeFormatOptions = {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    ...(timeZone ? { timeZone } : {}),
  };
  const optsTime: Intl.DateTimeFormatOptions = {
    hour: 'numeric',
    minute: '2-digit',
    ...(timeZone ? { timeZone } : {}),
  };

  const dateStr = start.toLocaleDateString([], optsDate);
  const startStr = start.toLocaleTimeString([], optsTime);
  if (!end || Number.isNaN(end.getTime())) {
    return `${dateStr} · ${startStr}`;
  }
  const endStr = end.toLocaleTimeString([], optsTime);
  return `${dateStr} · ${startStr} – ${endStr}`;
}

export const CalendarEventCard: React.FC<CalendarEventCardProps> = ({ event }) => {
  const badgeColor =
    event.operation === 'deleted'
      ? 'text-rose-400 border-rose-500/30 bg-rose-500/10'
      : event.operation === 'created'
        ? 'text-emerald-400 border-emerald-500/30 bg-emerald-500/10'
        : event.operation === 'updated'
          ? 'text-amber-400 border-amber-500/30 bg-amber-500/10'
          : 'text-[#A5B4FC] border-[#6366F1]/30 bg-[#6366F1]/10';

  const timeRange = formatLocalRange(
    event.startTime,
    event.endTime,
    event.isAllDay,
    event.timeZone
  );

  return (
    <div className="w-full rounded-xl border border-[#272730] bg-[#0B0C10] px-3.5 py-2.5 text-[#E4E6EF] shadow-md">
      <div className="flex items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <Calendar className="w-3.5 h-3.5 shrink-0 text-[#818CF8]" />
          <span className="text-xs font-semibold truncate">{event.title}</span>
        </div>
        <span
          className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-medium capitalize ${badgeColor}`}
        >
          {event.operation}
        </span>
      </div>

      {timeRange && (
        <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-[#A0A5B8]">
          <Clock className="w-3 h-3 shrink-0" />
          <span>{timeRange}</span>
        </div>
      )}

      {(event.location || event.meetLink) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-2 text-[11px]">
          {event.location && (
            <span className="inline-flex items-center gap-1 text-[#A0A5B8] truncate max-w-[240px]">
              <MapPin className="w-3 h-3 shrink-0" />
              {event.location}
            </span>
          )}
          {event.meetLink && (
            <a
              href={event.meetLink}
              target="_blank"
              rel="noreferrer"
              className="inline-flex items-center gap-1 rounded-md bg-[#4F46E5]/20 border border-[#6366F1]/40 px-2 py-0.5 text-[11px] font-medium text-[#A5B4FC] hover:bg-[#4F46E5]/30 transition-colors"
            >
              <Video className="w-3 h-3" />
              Join Meet
            </a>
          )}
        </div>
      )}

      {event.attendees && event.attendees.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-1">
          <Users className="w-3 h-3 text-[#7A7E92] mr-0.5" />
          {event.attendees.slice(0, 6).map((att, idx) => (
            <span
              key={idx}
              className="rounded-full border border-[#232530] bg-[#14151C] px-2 py-0.5 text-[10px] text-[#C4C8D8]"
            >
              {att.email}
            </span>
          ))}
          {event.attendees.length > 6 && (
            <span className="text-[10px] text-[#7A7E92]">
              +{event.attendees.length - 6} more
            </span>
          )}
        </div>
      )}
    </div>
  );
};
