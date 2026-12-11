import React, { useState } from 'react';
import { Mail, Send, FileEdit, Trash2, Check, AlertCircle, Loader2 } from 'lucide-react';
import type { GmailComposeCardState } from '../types/soul';

interface GmailComposeCardProps {
  card: GmailComposeCardState;
  onSend: (
    cardId: string,
    payload: {
      to: string;
      cc: string;
      bcc: string;
      subject: string;
      body: string;
      threadId?: string;
      inReplyTo?: string;
      references?: string;
    }
  ) => Promise<void>;
  onSaveDraft: (
    cardId: string,
    payload: {
      to: string;
      cc: string;
      bcc: string;
      subject: string;
      body: string;
    }
  ) => Promise<void>;
  onDiscard: (cardId: string) => void;
}

export const GmailComposeCard: React.FC<GmailComposeCardProps> = ({
  card,
  onSend,
  onSaveDraft,
  onDiscard,
}) => {
  const [to, setTo] = useState(card.to || '');
  const [cc, setCc] = useState(card.cc || '');
  const [subject, setSubject] = useState(card.subject || '');
  const [body, setBody] = useState(card.body || '');

  const isLocked =
    card.status === 'sending' ||
    card.status === 'sent' ||
    card.status === 'saved_draft' ||
    card.status === 'discarded';

  const modeLabel =
    card.mode === 'reply_all'
      ? 'Reply All'
      : card.mode === 'reply'
        ? 'Reply'
        : card.mode === 'forward'
          ? 'Forward'
          : 'New Email';

  return (
    <div className="w-full rounded-xl border border-[#272730] bg-[#0B0C10] text-[#E4E6EF] shadow-lg overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-2.5 border-b border-[#1E2028] bg-[#111218]">
        <div className="flex items-center gap-2 text-xs font-medium text-[#A5B4FC]">
          <Mail className="w-3.5 h-3.5" />
          <span>Gmail · {modeLabel}</span>
        </div>
        {card.status === 'sent' && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-emerald-400">
            <Check className="w-3 h-3" /> Sent
          </span>
        )}
        {card.status === 'saved_draft' && (
          <span className="inline-flex items-center gap-1 text-[11px] font-medium text-amber-400">
            <Check className="w-3 h-3" /> Saved Draft
          </span>
        )}
        {card.status === 'discarded' && (
          <span className="text-[11px] text-[#7A7E92]">Discarded</span>
        )}
      </div>

      <div className="p-3.5 space-y-2.5 text-xs">
        <div className="flex items-center gap-2">
          <label className="w-14 shrink-0 text-[#8A8F9E]">To</label>
          <input
            type="text"
            value={to}
            disabled={isLocked}
            onChange={(e) => setTo(e.target.value)}
            placeholder="recipient@example.com"
            className="flex-1 rounded-md border border-[#232530] bg-[#14151C] px-2.5 py-1.5 text-xs text-[#E4E6EF] placeholder-[#5B6070] focus:border-[#6366F1] focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="flex items-center gap-2">
          <label className="w-14 shrink-0 text-[#8A8F9E]">Cc</label>
          <input
            type="text"
            value={cc}
            disabled={isLocked}
            onChange={(e) => setCc(e.target.value)}
            placeholder="cc@example.com"
            className="flex-1 rounded-md border border-[#232530] bg-[#14151C] px-2.5 py-1.5 text-xs text-[#E4E6EF] placeholder-[#5B6070] focus:border-[#6366F1] focus:outline-none disabled:opacity-60"
          />
        </div>

        <div className="flex items-center gap-2">
          <label className="w-14 shrink-0 text-[#8A8F9E]">Subject</label>
          <input
            type="text"
            value={subject}
            disabled={isLocked}
            onChange={(e) => setSubject(e.target.value)}
            placeholder="Subject"
            className="flex-1 rounded-md border border-[#232530] bg-[#14151C] px-2.5 py-1.5 text-xs text-[#E4E6EF] placeholder-[#5B6070] focus:border-[#6366F1] focus:outline-none disabled:opacity-60"
          />
        </div>

        <div>
          <textarea
            value={body}
            disabled={isLocked}
            onChange={(e) => setBody(e.target.value)}
            rows={5}
            placeholder="Write your message..."
            className="w-full rounded-md border border-[#232530] bg-[#14151C] px-2.5 py-2 text-xs text-[#E4E6EF] placeholder-[#5B6070] focus:border-[#6366F1] focus:outline-none resize-y disabled:opacity-60"
          />
        </div>

        {card.error && (
          <div className="flex items-center gap-1.5 text-[11px] text-rose-400">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{card.error}</span>
          </div>
        )}

        {!isLocked && (
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => onDiscard(card.id)}
              className="inline-flex items-center gap-1 rounded-md border border-[#272730] bg-[#14151C] px-2.5 py-1.5 text-xs font-medium text-[#9898A6] hover:text-white hover:border-[#3A3D4D] transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Discard
            </button>
            <button
              type="button"
              onClick={() =>
                onSaveDraft(card.id, {
                  to,
                  cc,
                  bcc: card.bcc || '',
                  subject,
                  body,
                })
              }
              className="inline-flex items-center gap-1 rounded-md border border-[#272730] bg-[#181A24] px-2.5 py-1.5 text-xs font-medium text-[#D1D5DB] hover:bg-[#222533] transition-colors"
            >
              <FileEdit className="w-3.5 h-3.5" />
              Save Draft
            </button>
            <button
              type="button"
              onClick={() =>
                onSend(card.id, {
                  to,
                  cc,
                  bcc: card.bcc || '',
                  subject,
                  body,
                  threadId: card.threadId,
                  inReplyTo: card.inReplyTo,
                  references: card.references,
                })
              }
              disabled={!to.trim() || !subject.trim()}
              className="inline-flex items-center gap-1.5 rounded-md bg-[#4F46E5] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#4338CA] disabled:opacity-50 transition-colors"
            >
              {card.status === 'sending' ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Send className="w-3.5 h-3.5" />
              )}
              Send
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
