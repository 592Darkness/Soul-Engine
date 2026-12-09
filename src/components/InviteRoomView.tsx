import { useEffect, useRef, useState } from 'react';
import { Check, Copy, Link2, Send, Sparkles, Users, X } from 'lucide-react';
import type { Soul } from '../types/soul';
import { createInviteRoom } from '../services/geminiClient';
import { getSupabaseClient } from '../services/supabaseClient';

interface RoomParticipant {
  clientId: string;
  name: string;
  joinedAt: number;
}

interface RoomMessage {
  id: string;
  senderType: 'human' | 'soul';
  senderName: string;
  text: string;
  createdAt: number;
}

interface InviteRoomViewProps {
  open: boolean;
  initialRoomCode?: string;
  userName: string;
  souls: Soul[];
  onClose: () => void;
}

export function InviteRoomView({
  open,
  initialRoomCode = '',
  userName,
  souls,
  onClose,
}: InviteRoomViewProps) {
  const [roomCode, setRoomCode] = useState(initialRoomCode);
  const [roomTitle, setRoomTitle] = useState('');
  const [joinedCode, setJoinedCode] = useState<string | null>(null);
  const [participants, setParticipants] = useState<RoomParticipant[]>([]);
  const [messages, setMessages] = useState<RoomMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [summonSoulId, setSummonSoulId] = useState(souls[0]?.id || '');
  const [copied, setCopied] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (souls.length > 0 && !souls.some((s) => s.id === summonSoulId)) {
      setSummonSoulId(souls[0].id);
    }
  }, [souls, summonSoulId]);

  useEffect(() => {
    if (initialRoomCode && open) {
      setRoomCode(initialRoomCode.toUpperCase());
      connectToRoom(initialRoomCode.toUpperCase());
    }
    return () => {
      wsRef.current?.close();
      wsRef.current = null;
    };
  }, [open, initialRoomCode]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const connectToRoom = (code: string) => {
    const clean = code.trim().toUpperCase();
    if (!clean) return;
    setErrorMsg(null);
    wsRef.current?.close();

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${window.location.host}/ws/rooms`);
    wsRef.current = ws;

    ws.onopen = async () => {
      const supabase = getSupabaseClient();
      const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
      const authToken = data?.session?.access_token;
      if (ws.readyState !== WebSocket.OPEN) return;
      ws.send(
        JSON.stringify({
          type: 'join',
          ...(authToken ? { authToken } : {}),
          code: clean,
          name: userName || 'Guest',
        })
      );
    };

    ws.onmessage = (ev) => {
      const payload = JSON.parse(ev.data) as {
        type?: string;
        code?: string;
        title?: string;
        participants?: RoomParticipant[];
        messages?: RoomMessage[];
        message?: RoomMessage;
        error?: string;
      };
      if (payload.error) {
        setErrorMsg(payload.error);
        return;
      }
      if (payload.type === 'room:state') {
        setJoinedCode(payload.code || clean);
        setRoomTitle(payload.title || `Room ${clean}`);
        setParticipants(payload.participants || []);
        setMessages(payload.messages || []);
      } else if (payload.type === 'participants:update') {
        setParticipants(payload.participants || []);
      } else if (payload.type === 'message:created' && payload.message) {
        setMessages((prev) =>
          prev.some((m) => m.id === payload.message!.id) ? prev : [...prev, payload.message!]
        );
      }
    };

    ws.onerror = () => {
      setErrorMsg('Could not connect to invite room socket.');
    };
  };

  const handleCreate = async () => {
    setCreating(true);
    setErrorMsg(null);
    try {
      const created = await createInviteRoom(
        roomTitle.trim() || `${userName}'s Hangout`,
        userName
      );
      setRoomCode(created.code);
      connectToRoom(created.code);
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  const handleSendText = () => {
    const text = draft.trim();
    if (!text || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(JSON.stringify({ type: 'message', text, name: userName }));
    setDraft('');
  };

  const handleSummonSoul = () => {
    const soul = souls.find((s) => s.id === summonSoulId);
    if (!soul || !wsRef.current || wsRef.current.readyState !== WebSocket.OPEN) return;
    wsRef.current.send(
      JSON.stringify({
        type: 'summon-soul',
        soulName: soul.name,
        soulDirective: `${soul.tagline}. ${soul.responseDirective}`,
      })
    );
  };

  const copyInviteLink = () => {
    if (!joinedCode) return;
    const link = `${window.location.origin}/?room=${joinedCode}`;
    navigator.clipboard?.writeText(link).catch(() => {});
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  if (!open) return null;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Invite-Only Multi-User Room"
      className="fixed inset-0 z-50 pt-safe bg-slate-900/45 dark:bg-black/70 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-2xl h-[90dvh] max-h-full sm:h-[82dvh] rounded-t-3xl sm:rounded-3xl bg-[#F7F9FC] dark:bg-[#16161B] text-[#111318] dark:text-[#F2F2F5] border border-[#E1E6F0] dark:border-[#272730] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-3.5 border-b border-[#E1E6F0] bg-white dark:bg-[#121217] dark:border-[#272730] flex items-center justify-between">
          <div>
            <h2 className="font-display text-lg font-semibold flex items-center gap-2">
              <Users className="w-5 h-5 text-[#D94A56]" />
              {joinedCode ? roomTitle : 'Invite-Only Multi-User Rooms'}
            </h2>
            <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
              {joinedCode
                ? `Code: ${joinedCode} · ${participants.length} online`
                : 'Real-time shared room with friends and your Souls'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close invite room"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-xl text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-white/5"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {!joinedCode ? (
          <div className="p-5 space-y-5 overflow-y-auto flex-1">
            {errorMsg && (
              <div className="rounded-xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-red-500/30 dark:bg-red-500/10 p-3 text-xs dark:text-red-400">
                {errorMsg}
              </div>
            )}

            <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-4 space-y-3 shadow-xs">
              <h3 className="text-sm font-semibold">Create a New Private Invite Room</h3>
              <input
                type="text"
                value={roomTitle}
                onChange={(e) => setRoomTitle(e.target.value)}
                placeholder="Room name (e.g. Friday Hangout)"
                className="w-full min-h-[42px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] px-3 text-sm"
              />
              <button
                type="button"
                onClick={handleCreate}
                disabled={creating}
                className="min-h-[42px] px-4 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold"
              >
                {creating ? 'Creating Room...' : 'Create & Generate Invite Code'}
              </button>
            </div>

            <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#0E0E11] p-4 space-y-3 shadow-xs">
              <h3 className="text-sm font-semibold">Join via Invite Code</h3>
              <div className="flex gap-2">
                <input
                  type="text"
                  value={roomCode}
                  onChange={(e) => setRoomCode(e.target.value.toUpperCase())}
                  placeholder="Enter 6-character code"
                  className="flex-1 min-h-[42px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#16161B] px-3 text-sm font-mono-tabular uppercase"
                />
                <button
                  type="button"
                  onClick={() => connectToRoom(roomCode)}
                  disabled={!roomCode.trim()}
                  className="min-h-[42px] px-4 rounded-xl bg-[#111318] dark:bg-[#F2F2F5] text-white dark:text-[#0E0E11] text-xs font-semibold disabled:opacity-40"
                >
                  Join Room
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {/* Invite Link & Online Strip */}
            <div className="px-4 py-2.5 border-b border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#121217] flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 overflow-x-auto">
                <span className="font-semibold text-[#C33B47] dark:text-[#D94A56] font-mono-tabular">
                  #{joinedCode}
                </span>
                <span className="text-[#5F677A] dark:text-[#9898A6]">
                  Online: {participants.map((p) => p.name).join(', ') || userName}
                </span>
              </div>
              <button
                type="button"
                onClick={copyInviteLink}
                className="px-3 py-1.5 rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:bg-transparent dark:border-[#272730] flex items-center gap-1.5 hover:border-[#D94A56]"
              >
                {copied ? <Check className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-500" /> : <Link2 className="w-3.5 h-3.5" />}
                {copied ? 'Link Copied' : 'Copy Invite Link'}
                {!copied && <Copy className="w-3 h-3 opacity-60" />}
              </button>
            </div>

            {errorMsg && (
              <div className="mx-4 mt-2 rounded-xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-red-500/30 dark:bg-red-500/10 p-2.5 text-xs dark:text-red-400">
                {errorMsg}
              </div>
            )}

            {/* Shared Live Messages */}
            <div className="flex-1 overflow-y-auto p-4 space-y-3">
              {messages.map((m) => {
                const isSelf = m.senderType === 'human' && m.senderName === userName;
                return (
                  <div
                    key={m.id}
                    className={`flex flex-col ${isSelf ? 'items-end' : 'items-start'}`}
                  >
                    <span className="text-[11px] text-[#5F677A] dark:text-[#9898A6] px-1 mb-0.5">
                      {m.senderName} {m.senderType === 'soul' ? '· Soul' : ''}
                    </span>
                    <div
                      className={`max-w-[82%] rounded-2xl px-3.5 py-2.5 text-sm ${
                        isSelf
                          ? 'bg-[#D94A56] text-white'
                          : m.senderType === 'soul'
                            ? 'bg-amber-50 border border-amber-200 text-[#111318] dark:bg-amber-500/10 dark:border-amber-500/25 dark:text-[#F2F2F5]'
                            : 'bg-white dark:bg-[#1C1C22] border border-[#E1E6F0] dark:border-[#272730]'
                      }`}
                    >
                      {m.text}
                    </div>
                  </div>
                );
              })}
              <div ref={endRef} />
            </div>

            {/* Summon Soul + Composer */}
            <div className="p-3 border-t border-[#E1E6F0] dark:border-[#272730] space-y-2 bg-white dark:bg-[#121217]">
              {souls.length > 0 && (
                <div className="flex items-center gap-2">
                  <select
                    value={summonSoulId}
                    onChange={(e) => setSummonSoulId(e.target.value)}
                    aria-label="Choose Soul to reply in room"
                    className="min-h-[36px] rounded-xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] px-2.5 text-xs"
                  >
                    {souls.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={handleSummonSoul}
                    className="min-h-[36px] px-3 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#1C1C22] text-xs font-medium flex items-center gap-1.5 hover:border-[#D94A56]"
                  >
                    <Sparkles className="w-3.5 h-3.5 text-[#D94A56]" />
                    Ask Soul to Jump In
                  </button>
                </div>
              )}

              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSendText();
                  }}
                  placeholder="Text everyone in the invite room..."
                  className="flex-1 min-h-[44px] rounded-2xl border border-[#D9E0EC] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-4 text-sm"
                />
                <button
                  type="button"
                  onClick={handleSendText}
                  disabled={!draft.trim()}
                  aria-label="Send message to room"
                  className="min-h-[44px] min-w-[44px] rounded-2xl bg-[#D94A56] hover:bg-[#C33B47] text-white flex items-center justify-center disabled:opacity-40"
                >
                  <Send className="w-4 h-4" />
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
