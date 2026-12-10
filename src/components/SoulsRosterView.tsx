import React, { useEffect, useRef, useState } from 'react';
import {
  Download,
  Link2,
  Loader2,
  MessageSquare,
  Plus,
  Search,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
} from 'lucide-react';
import type {
  CalendarEvent,
  DiaryEntry,
  GroupRoom,
  JournalEntry,
  MemoryItem,
  Soul,
} from '../types/soul';
import {
  exportSoulCard,
  importCharacterCardFile,
  parseImportedCard,
  renderExportPngBlob,
} from '../utils/cardFormat';
import { synthesizeSoulVoice } from '../services/geminiClient';
import { resolveSoulPortraitStage } from '../data/starterPortraits';
import { ConfirmModal } from './ConfirmModal';
import { HelpTip } from './HelpTip';
import { SoulAvatar } from './SoulAvatar';

interface SoulsRosterViewProps {
  souls: Soul[];
  groups?: GroupRoom[];
  journals: JournalEntry[];
  memories: MemoryItem[];
  diaries?: DiaryEntry[];
  calendarEvents?: CalendarEvent[];
  onSelectSoul: (soulId: string) => void;
  onSelectGroup?: (groupId: string) => void;
  onCreateSoul: () => void;
  onEditSoul: (soul: Soul) => void;
  onDeleteSoul: (soulId: string) => void;
  onImportSoul: (payload: ReturnType<typeof parseImportedCard>) => void;
  onCreateGroup?: () => void;
  onDeleteGroup?: (groupId: string) => void;
  onOpenCommunity?: () => void;
  onOpenInviteRoom: () => void;
}

export const SoulsRosterView: React.FC<SoulsRosterViewProps> = ({
  souls,
  journals,
  memories,
  diaries = [],
  calendarEvents = [],
  onSelectSoul,
  onCreateSoul,
  onEditSoul,
  onDeleteSoul,
  onImportSoul,
  onOpenInviteRoom,
}) => {
  const [query, setQuery] = useState('');
  const [importError, setImportError] = useState<string | null>(null);
  const [pendingDeleteSoul, setPendingDeleteSoul] = useState<Soul | null>(null);
  const [voiceStatusById, setVoiceStatusById] = useState<Record<string, 'loading' | 'playing'>>({});
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      voiceAudioRef.current?.pause();
      voiceAudioRef.current = null;
    };
  }, []);

  const filteredSouls = souls.filter(
    (s) =>
      s.name.toLowerCase().includes(query.toLowerCase()) ||
      s.tagline.toLowerCase().includes(query.toLowerCase()) ||
      s.traits.some((t) => t.label.toLowerCase().includes(query.toLowerCase()))
  );

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setImportError(null);
    try {
      const parsed = await importCharacterCardFile(file);
      onImportSoul(parsed);
    } catch (err) {
      setImportError((err as Error).message || 'Could not parse Character Card.');
    } finally {
      e.target.value = '';
    }
  };

  const handleExport = (soul: Soul) => {
    const card = exportSoulCard(soul, journals, memories, diaries, calendarEvents);
    const blob = new Blob([JSON.stringify(card, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${soul.name.toLowerCase().replace(/\s+/g, '_')}.soul.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportPng = async (soul: Soul) => {
    const blob = await renderExportPngBlob(soul, journals, memories, diaries, calendarEvents);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${soul.name.toLowerCase().replace(/\s+/g, '_')}.soul-card.png`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleToggleVoicePreview = async (soul: Soul) => {
    if (voiceStatusById[soul.id] === 'playing') {
      voiceAudioRef.current?.pause();
      voiceAudioRef.current = null;
      setVoiceStatusById({});
      return;
    }

    voiceAudioRef.current?.pause();
    voiceAudioRef.current = null;
    setVoiceError(null);
    setVoiceStatusById({ [soul.id]: 'loading' });

    try {
      const sample =
        soul.exampleMessage ||
        soul.greeting ||
        `Hey, it's ${soul.name}. Good to hear from you.`;
      const audioUrl = await synthesizeSoulVoice({
        text: sample,
        voiceName: soul.voiceName,
        voiceStyle: soul.voiceStyle,
        vocalDelivery: soul.vocalDelivery || soul.voiceStyle,
        emotive: true,
        clonedVoiceProfile: soul.clonedVoiceProfile,
        voiceLanguage: soul.voiceLanguage,
      });
      const audio = new Audio(audioUrl);
      voiceAudioRef.current = audio;
      audio.onplaying = () => setVoiceStatusById({ [soul.id]: 'playing' });
      audio.onended = () => {
        voiceAudioRef.current = null;
        setVoiceStatusById({});
      };
      audio.onerror = () => {
        voiceAudioRef.current = null;
        setVoiceStatusById({});
        setVoiceError(`Could not play voice preview for ${soul.name}.`);
      };
      await audio.play();
      setVoiceStatusById({ [soul.id]: 'playing' });
    } catch (err) {
      setVoiceStatusById({});
      setVoiceError((err as Error).message || `Voice preview failed for ${soul.name}.`);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-3 sm:px-6 py-3.5 sm:py-5 space-y-4 sm:space-y-6">
      <div className="max-w-4xl mx-auto flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
        <div>
          <div className="flex items-center gap-1.5">
            <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight">Souls</h2>
            <HelpTip
              title="1-on-1 Soul Companions"
              body="Souls are your custom AI texting companions with evolving 6-layer Mind Maps, custom voices, and living portraits. Import V2 cards or author directly in Manual Studio."
            />
          </div>
          <p className="text-xs text-[#5F677A] dark:text-[#9898A6] tabular-nums">
            {souls.length} {souls.length === 1 ? 'Soul' : 'Souls'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCreateSoul}
            className="min-h-[40px] px-3.5 sm:px-4 rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:bg-[#C33B47]"
          >
            <Plus className="w-4 h-4" />
            New Soul
          </button>
          <button
            type="button"
            onClick={onOpenInviteRoom}
            className="min-h-[40px] px-3 sm:px-3.5 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:border-[#D94A56]"
          >
            <Link2 className="w-4 h-4" />
            Invite Room
          </button>
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="min-h-[40px] px-3 sm:px-3.5 rounded-xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0 hover:border-[#D94A56]"
          >
            <Upload className="w-4 h-4" />
            Import V2 Card
          </button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,.png,application/json,image/png"
            onChange={handleImportFile}
            className="hidden"
          />
        </div>
      </div>

      {(importError || voiceError) && (
        <div className="max-w-4xl mx-auto rounded-2xl border border-red-200 dark:border-red-500/30 bg-red-50 dark:bg-red-500/10 px-3.5 py-2.5 text-xs text-red-700 dark:text-red-400">
          {importError || voiceError}
        </div>
      )}

      {souls.length === 0 ? (
        <div className="max-w-2xl mx-auto rounded-2xl sm:rounded-3xl border border-dashed border-[#E1E6F0] dark:border-[#2F2F3B] bg-white dark:bg-[#16161B] px-4 sm:px-6 py-8 sm:py-12 text-center space-y-3 sm:space-y-4">
          <div className="mx-auto flex h-11 w-11 sm:h-12 sm:w-12 items-center justify-center rounded-2xl bg-[#D94A56]/15 text-[#D94A56]">
            <Sparkles className="h-5 w-5 sm:h-6 sm:w-6" />
          </div>
          <div className="space-y-1.5">
            <h3 className="font-display text-lg sm:text-xl font-semibold">Create your first Soul</h3>
            <p className="text-xs leading-relaxed text-[#5F677A] dark:text-[#9898A6] max-w-md mx-auto">
              Soul Engine starts clean with zero pre-made bots. Craft a companion in Manual Studio, generate from a prompt, or import an existing V2 character card.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
            <button
              type="button"
              onClick={onCreateSoul}
              className="min-h-[44px] rounded-xl bg-[#D94A56] px-5 text-xs font-semibold text-white hover:bg-[#C33B47] flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Plus className="h-4 w-4" />
              Open Manual Studio
            </button>
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="min-h-[44px] rounded-xl border border-[#E1E6F0] dark:border-[#2E2E3A] bg-white dark:bg-[#1E1E26] px-4 text-xs font-semibold flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <Upload className="h-4 w-4" />
              Import .soul.json / PNG Card
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="max-w-4xl mx-auto relative">
            <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#5F677A] dark:text-[#9898A6]" />
            <input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search Souls by name, role, or trait..."
              aria-label="Search Souls"
              className="w-full min-h-[42px] sm:min-h-[44px] rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] pl-10 pr-4 text-xs sm:text-sm"
            />
          </div>

          <div className="max-w-4xl mx-auto grid grid-cols-1 md:grid-cols-2 gap-2.5 sm:gap-4">
            {filteredSouls.map((soul) => {
              const memCount = memories.filter((m) => m.soulId === soul.id).length;
              const voiceState = voiceStatusById[soul.id];
              return (
                <article
                  key={soul.id}
                  className="rounded-2xl border border-[#E1E6F0] dark:border-[#2C2C36] bg-white dark:bg-[#17171C] p-3 sm:p-4 flex flex-col justify-between gap-3 sm:gap-4"
                >
                  <div className="flex items-start gap-3.5">
                    <SoulAvatar
                      name={soul.name}
                      src={resolveSoulPortraitStage(soul).portraitSrc}
                      size="lg"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-start justify-between gap-2">
                        <h3 className="font-display text-lg font-semibold truncate">{soul.name}</h3>
                        <button
                          type="button"
                          onClick={() => setPendingDeleteSoul(soul)}
                          aria-label={`Delete ${soul.name}`}
                          title={`Delete ${soul.name}`}
                          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg text-[#5F677A] dark:text-[#8E8E9E] hover:bg-red-500/15 hover:text-red-600 dark:hover:text-red-400"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                      <p className="text-xs text-[#5F677A] dark:text-[#9898A6] truncate">
                        {soul.tagline} · {soul.relationship}
                      </p>
                      <p className="mt-2 text-xs leading-relaxed text-[#3B4252] dark:text-[#C5C5D2] line-clamp-2">
                        {soul.backstory}
                      </p>
                      <p className="mt-2 text-[11px] text-[#5F677A] dark:text-[#9898A6] truncate tabular-nums">
                        Voice: {soul.voiceName}
                        {soul.traits.length > 0
                          ? ` · ${soul.traits.slice(0, 3).map((t) => t.label).join(' · ')}`
                          : ''}
                        {memCount > 0
                          ? ` · ${memCount} ${memCount === 1 ? 'memory' : 'memories'}`
                          : ''}
                      </p>
                    </div>
                  </div>

                  <div className="pt-3 border-t border-[#E1E6F0] dark:border-[#25252E] flex flex-wrap items-center justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectSoul(soul.id)}
                      className="min-h-[40px] px-4 rounded-xl bg-[#111318] dark:bg-[#F2F2F5] text-white dark:text-[#111010] text-xs font-semibold flex items-center gap-1.5 hover:opacity-90 whitespace-nowrap shrink-0"
                    >
                      <MessageSquare className="w-3.5 h-3.5" />
                      Text
                    </button>
                    <div className="flex items-center gap-1 flex-wrap">
                      <button
                        type="button"
                        onClick={() => void handleToggleVoicePreview(soul)}
                        disabled={voiceState === 'loading'}
                        aria-label={`Preview voice for ${soul.name}`}
                        title="Preview Soul voice"
                        className="min-h-[40px] px-2.5 rounded-xl text-[11px] font-medium hover:bg-slate-900/5 dark:hover:bg-white/5 flex items-center gap-1 whitespace-nowrap shrink-0 disabled:opacity-50"
                      >
                        {voiceState === 'loading' ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56]" />
                        ) : voiceState === 'playing' ? (
                          <Square className="w-3.5 h-3.5 fill-current text-[#D94A56]" />
                        ) : (
                          <Volume2 className="w-3.5 h-3.5 text-[#D94A56]" />
                        )}
                        <span>{voiceState === 'playing' ? 'Stop' : 'Voice'}</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => onEditSoul(soul)}
                        aria-label={`Customize ${soul.name}`}
                        className="min-h-[40px] px-3 rounded-xl text-xs font-medium hover:bg-slate-900/5 dark:hover:bg-white/5 flex items-center gap-1.5 whitespace-nowrap shrink-0"
                      >
                        <Sliders className="w-3.5 h-3.5" />
                        Studio
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExport(soul)}
                        aria-label={`Export ${soul.name} JSON card`}
                        title="Export .soul.json Card"
                        className="min-h-[40px] px-2.5 flex items-center justify-center rounded-xl text-[11px] font-medium hover:bg-slate-900/5 dark:hover:bg-white/5 whitespace-nowrap shrink-0"
                      >
                        <Download className="w-3.5 h-3.5 mr-1" />
                        JSON
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExportPng(soul)}
                        aria-label={`Export ${soul.name} PNG card`}
                        title="Export V2 PNG Card"
                        className="min-h-[40px] px-2.5 flex items-center justify-center rounded-xl text-[11px] font-medium hover:bg-slate-900/5 dark:hover:bg-white/5 whitespace-nowrap shrink-0"
                      >
                        PNG
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}

      <ConfirmModal
        open={Boolean(pendingDeleteSoul)}
        title={pendingDeleteSoul ? `Delete ${pendingDeleteSoul.name}?` : 'Delete Soul?'}
        description="Deleting this Soul permanently removes their chat thread, saved branches, memories, daily diaries, Soul-specific lore journals, and removes them from any group chats."
        confirmLabel="Delete Soul"
        onConfirm={() => {
          if (pendingDeleteSoul) onDeleteSoul(pendingDeleteSoul.id);
          setPendingDeleteSoul(null);
        }}
        onCancel={() => setPendingDeleteSoul(null)}
      />
    </div>
  );
};
