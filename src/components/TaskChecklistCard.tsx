import React, { useState } from 'react';
import { CheckSquare, Square, Calendar, Repeat, Loader2 } from 'lucide-react';
import type { TaskChecklistCardState, TaskChecklistItemState } from '../types/soul';

interface TaskChecklistCardProps {
  card: TaskChecklistCardState;
  onToggleTask: (task: TaskChecklistItemState, nextCompleted: boolean) => Promise<void>;
}

function formatDueDate(due?: string, dueTime?: string): string {
  if (!due) return '';
  const dateOnly = due.slice(0, 10);
  return dueTime ? `${dateOnly} · ${dueTime}` : dateOnly;
}

export const TaskChecklistCard: React.FC<TaskChecklistCardProps> = ({
  card,
  onToggleTask,
}) => {
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const handleToggle = async (task: TaskChecklistItemState) => {
    if (togglingId) return;
    const nextCompleted = task.status !== 'completed';
    setTogglingId(task.id);
    try {
      await onToggleTask(task, nextCompleted);
    } finally {
      setTogglingId(null);
    }
  };

  return (
    <div className="w-full rounded-xl border border-[#272730] bg-[#0B0C10] text-[#E4E6EF] shadow-md overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2 border-b border-[#1E2028] bg-[#111218]">
        <div className="flex items-center gap-2 text-xs font-medium text-[#A5B4FC]">
          <CheckSquare className="w-3.5 h-3.5" />
          <span>Google Tasks</span>
        </div>
        <span className="text-[10px] capitalize text-[#8A8F9E]">
          {card.operation} · {card.tasks.length} {card.tasks.length === 1 ? 'item' : 'items'}
        </span>
      </div>

      <div className="divide-y divide-[#1A1C24]">
        {card.tasks.length === 0 ? (
          <div className="px-3.5 py-3 text-xs text-[#7A7E92]">No tasks found.</div>
        ) : (
          card.tasks.map((task) => {
            const isCompleted = task.status === 'completed';
            const isBusy = togglingId === task.id;
            const dueLabel = formatDueDate(task.due, task.dueTime);

            return (
              <button
                key={task.id}
                type="button"
                disabled={isBusy}
                onClick={() => handleToggle(task)}
                className="w-full flex items-start gap-2.5 px-3.5 py-2.5 text-left hover:bg-[#12141C] transition-colors disabled:opacity-60"
              >
                <span className="mt-0.5 shrink-0 text-[#818CF8]">
                  {isBusy ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : isCompleted ? (
                    <CheckSquare className="w-4 h-4 text-emerald-400" />
                  ) : (
                    <Square className="w-4 h-4 text-[#6B7280]" />
                  )}
                </span>
                <div className="min-w-0 flex-1">
                  <div
                    className={`text-xs font-medium ${
                      isCompleted ? 'line-through text-[#6B7280]' : 'text-[#E4E6EF]'
                    }`}
                  >
                    {task.title}
                  </div>
                  {task.notes && (
                    <div className="mt-0.5 text-[11px] text-[#8A8F9E] line-clamp-2">
                      {task.notes}
                    </div>
                  )}
                  {(dueLabel || task.recurrenceRule) && (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-[10px] text-[#9898A6]">
                      {dueLabel && (
                        <span className="inline-flex items-center gap-1">
                          <Calendar className="w-3 h-3" />
                          {dueLabel}
                        </span>
                      )}
                      {task.recurrenceRule && (
                        <span className="inline-flex items-center gap-1 text-[#A5B4FC]">
                          <Repeat className="w-3 h-3" />
                          Recurring
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </button>
            );
          })
        )}
      </div>
    </div>
  );
};
