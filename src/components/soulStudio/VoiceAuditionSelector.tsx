import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  AudioWaveform,
  Check,
  Compass,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  Square,
  Volume2,
  Zap,
} from 'lucide-react';
import {
  VIBE_FILTERS,
  VOCAL_DELIVERY_PRESETS,
  filterVoicesByVibe,
  getVoiceMeta,
  normalizeCoreVoice,
  type VoiceName,
  type VoiceVibeFilter,
} from '../../constants/geminiVoices';
import { useVoiceAudition } from '../../hooks/useVoiceAudition';
import { HelpTip } from '../HelpTip';

export interface VoiceAuditionSelectorProps {
  selectedVoice: VoiceName;
  onSelectVoice: (voice: VoiceName) => void;
  vocalDelivery: string;
  onChangeVocalDelivery: (delivery: string) => void;
  spokenLanguage?: string;
  onChangeSpokenLanguage?: (lang: string) => void;
  compact?: boolean;
}

export const VoiceAuditionSelector: React.FC<VoiceAuditionSelectorProps> = ({
  selectedVoice,
  onSelectVoice,
  vocalDelivery,
  onChangeVocalDelivery,
  spokenLanguage = 'en-US',
  onChangeSpokenLanguage,
  compact = false,
}) => {
  const [activeFilter, setActiveFilter] = useState<VoiceVibeFilter>('All (8)');
  const [searchQuery, setSearchQuery] = useState('');
  const [customTestLine, setCustomTestLine] = useState('');

  const { isPlaying, isLoading, toggleVoice, clearError, auditionError } = useVoiceAudition();

  const filteredVoices = useMemo(() => {
    return filterVoicesByVibe(activeFilter, searchQuery);
  }, [activeFilter, searchQuery]);

  const activeMeta = useMemo(() => {
    return getVoiceMeta(selectedVoice);
  }, [selectedVoice]);

  const handleQuickChipClick = (label: string) => {
    if (vocalDelivery.includes(label)) {
      // Toggle off or clear
      const cleaned = vocalDelivery
        .replace(new RegExp(`\\b${label}\\b[,.]?\\s*`, 'gi'), '')
        .trim();
      onChangeVocalDelivery(cleaned);
    } else {
      // Set or append
      const updated = vocalDelivery.trim() ? `${label}. ${vocalDelivery.trim()}` : label;
      onChangeVocalDelivery(updated);
    }
  };

  const handlePreviewSelectedWithDirection = () => {
    toggleVoice(selectedVoice, {
      text: customTestLine.trim() || activeMeta.sampleLine,
      vocalDelivery,
    });
  };

  return (
    <div className="space-y-3 sm:space-y-4">
      {/* Top Banner / Title */}
      <div className="rounded-2xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#27272F] dark:bg-[#141418] p-3 sm:p-5 space-y-2.5 sm:space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 sm:gap-3">
          <div className="flex items-center gap-2.5">
            <div className="h-8 w-8 sm:h-9 sm:w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
              <Volume2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-xs sm:text-sm font-semibold text-[#111318] dark:text-white truncate">
                  Gemini Core Voice Catalog (8 Native Voices)
                </h3>
                <HelpTip
                  title="8 Core Native Gemini Voices"
                  body="All 8 core Gemini voices work natively across real-time streaming chat TTS, voice notes, previews, and Live calls—so your chosen voice always sounds consistent."
                />
              </div>
              <p className="text-[11px] sm:text-xs text-[#5F677A] dark:text-[#A1A1AA] truncate">
                Current: <span className="text-[#111318] dark:text-white font-semibold">{activeMeta.name}</span> ({activeMeta.tone})
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {onChangeSpokenLanguage && (
              <div className="flex items-center gap-1.5">
                <label htmlFor="voice-lang-select" className="text-[11px] text-[#5F677A] dark:text-[#71717A] whitespace-nowrap">
                  Language:
                </label>
                <select
                  id="voice-lang-select"
                  value={spokenLanguage}
                  onChange={(e) => onChangeSpokenLanguage(e.target.value)}
                  className="rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] px-2.5 py-1 text-xs dark:text-[#F4F4F5] focus:border-[#D94A56] focus:outline-none"
                >
                  <option value="en-US">English (US)</option>
                  <option value="es-ES">Spanish</option>
                  <option value="fr-FR">French</option>
                  <option value="ja-JP">Japanese</option>
                  <option value="ko-KR">Korean</option>
                  <option value="de-DE">German</option>
                </select>
              </div>
            )}
          </div>
        </div>

        {auditionError && (
          <div
            role="alert"
            className="rounded-xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-red-500/35 dark:bg-red-500/10 px-3 py-2 text-xs dark:text-red-300 flex items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2 min-w-0">
              <AlertCircle className="w-4 h-4 text-rose-600 dark:text-red-400 shrink-0" />
              <span className="truncate">{auditionError}</span>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handlePreviewSelectedWithDirection}
                className="text-[11px] text-rose-800 hover:text-rose-950 bg-rose-100 hover:bg-rose-200 dark:text-red-100 dark:hover:text-white dark:bg-red-500/20 dark:hover:bg-red-500/30 px-2 py-0.5 rounded flex items-center gap-1 font-medium transition-colors"
              >
                <RotateCcw className="w-2.5 h-2.5" />
                Retry
              </button>
              <button
                type="button"
                onClick={clearError}
                className="text-[11px] underline text-rose-700 hover:text-rose-950 dark:text-red-200 dark:hover:text-white"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Compact Mobile Dropdown Selectors (replaces bulky mobile chip/grid blocks) */}
        <div className="sm:hidden space-y-2.5 pt-1">
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label htmlFor="voice-vibe-select-mobile" className="block text-[11px] font-medium text-[#5F677A] dark:text-[#A1A1AA] mb-1">
                Vibe Filter
              </label>
              <select
                id="voice-vibe-select-mobile"
                value={activeFilter}
                onChange={(e) => setActiveFilter(e.target.value as VoiceVibeFilter)}
                className="w-full min-h-[38px] rounded-xl border border-[#D9E0EC] bg-white px-2.5 text-xs font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-white"
              >
                {VIBE_FILTERS.map((filter) => (
                  <option key={filter} value={filter}>
                    {filter}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="voice-select-mobile" className="block text-[11px] font-medium text-[#5F677A] dark:text-[#A1A1AA] mb-1">
                Voice Actor
              </label>
              <select
                id="voice-select-mobile"
                value={normalizeCoreVoice(selectedVoice)}
                onChange={(e) => onSelectVoice(e.target.value as VoiceName)}
                className="w-full min-h-[38px] rounded-xl border border-[#D9E0EC] bg-white px-2.5 text-xs font-semibold text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-white"
              >
                {(filteredVoices.length > 0 ? filteredVoices : [activeMeta]).map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name} — {v.tone}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="rounded-xl border border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#09090B] p-2.5 flex items-center justify-between gap-2.5">
            <div className="min-w-0">
              <div className="text-xs font-semibold text-[#111318] dark:text-white truncate">
                {activeMeta.name} · {activeMeta.tone}
              </div>
              <p className="text-[11px] text-[#5F677A] dark:text-[#A1A1AA] line-clamp-1">
                {activeMeta.tagline}
              </p>
            </div>
            <button
              type="button"
              onClick={() => toggleVoice(selectedVoice, { vocalDelivery })}
              disabled={isLoading(selectedVoice)}
              className="min-h-[34px] px-2.5 rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#27272F] dark:bg-[#18181B] text-xs font-semibold flex items-center gap-1.5 shrink-0"
            >
              {isLoading(selectedVoice) ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin text-[#D94A56]" />
              ) : isPlaying(selectedVoice) ? (
                <Square className="w-3 h-3 fill-current text-[#D94A56]" />
              ) : (
                <Play className="w-3 h-3 fill-current text-[#D94A56]" />
              )}
              <span>{isPlaying(selectedVoice) ? 'Stop' : 'Preview'}</span>
            </button>
          </div>
        </div>

        {/* Desktop Filter Chips by Vibe */}
        <div className="hidden sm:flex flex-wrap items-center gap-1.5 pt-1">
          {VIBE_FILTERS.map((filter) => {
            const isSelected = activeFilter === filter;
            return (
              <button
                key={filter}
                type="button"
                onClick={() => setActiveFilter(filter)}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium transition-all ${
                  isSelected
                    ? 'bg-[#D94A56] text-white shadow-sm shadow-[#D94A56]/30'
                    : 'border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white dark:hover:border-[#3F3F46]'
                }`}
              >
                {filter}
              </button>
            );
          })}

          <div className="relative ml-auto w-48">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 text-[#5F677A] dark:text-[#71717A]" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search 8 voices..."
              className="w-full pl-8 pr-3 py-1 rounded-xl border border-[#D9E0EC] bg-white text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-white dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
            />
          </div>
        </div>

        {/* Desktop Core 8 Voice Grid */}
        <div className="hidden sm:grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5 max-h-[380px] overflow-y-auto pr-1 pt-1">
          {filteredVoices.map((v) => {
            const isSelected = normalizeCoreVoice(selectedVoice) === v.id;
            const playing = isPlaying(v.id);
            const loading = isLoading(v.id);

            return (
              <div
                key={v.id}
                className={`group relative rounded-xl border p-3 flex flex-col justify-between gap-2.5 transition-all ${
                  isSelected
                    ? 'border-[#D94A56] bg-white dark:bg-[#D94A56]/12 shadow-sm shadow-[#D94A56]/15 dark:shadow-[#D94A56]/20'
                    : 'border-[#E1E6F0] bg-white hover:border-[#D94A56]/50 dark:border-[#27272F] dark:bg-[#09090B] dark:hover:border-[#3F3F46]'
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <button
                      type="button"
                      onClick={() => onSelectVoice(v.id as VoiceName)}
                      className="text-left flex-1"
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-sm font-semibold text-[#111318] dark:text-white group-hover:text-[#C33B47] dark:group-hover:text-[#F4A3AA] transition-colors">
                          {v.name}
                        </span>
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded-md bg-[#F1F4FA] text-[#3B4252] dark:bg-[#27272F] dark:text-[#D4D4D8]">
                          {v.tone}
                        </span>
                        {isSelected && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-[#C33B47] dark:text-[#D94A56] bg-[#D94A56]/12 dark:bg-[#D94A56]/20 px-1.5 py-0.5 rounded-md">
                            <Check className="w-2.5 h-2.5" />
                            Selected
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-[#5F677A] dark:text-[#A1A1AA] mt-1 leading-relaxed line-clamp-2">
                        {v.tagline}
                      </p>
                    </button>

                    {/* 1-Click Live Voice Preview Button */}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        toggleVoice(v.id, { vocalDelivery });
                      }}
                      disabled={loading}
                      aria-label={
                        playing
                          ? `Stop ${v.name} voice preview`
                          : loading
                          ? `Synthesizing ${v.name} preview`
                          : `Preview ${v.name} voice`
                      }
                      className={`min-h-[34px] px-2.5 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 transition-all shrink-0 ${
                        playing
                          ? 'border-[#D94A56] bg-[#D94A56] text-white animate-pulse'
                          : loading
                          ? 'border-amber-300 bg-amber-50 text-amber-800 dark:border-[#3F3F46] dark:bg-[#18181B] dark:text-amber-300'
                          : 'border-[#E1E6F0] bg-[#F4F6FB] text-[#111318] dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#E4E4EC] hover:border-[#D94A56] dark:hover:text-white'
                      }`}
                    >
                      {loading ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-600 dark:text-amber-400" />
                          <span className="text-[11px]">TTS...</span>
                        </>
                      ) : playing ? (
                        <>
                          <Square className="w-3 h-3 fill-current" />
                          <span className="text-[11px]">Stop</span>
                        </>
                      ) : (
                        <>
                          <Play className="w-3 h-3 fill-current text-[#D94A56]" />
                          <span className="text-[11px]">Preview</span>
                        </>
                      )}
                    </button>
                  </div>
                </div>

                {/* Bottom Card Footer: Live Twin and Sample Quote */}
                <div className="pt-2 border-t border-[#E1E6F0] dark:border-[#27272F]/60 flex items-center justify-between text-[10px] text-[#5F677A] dark:text-[#71717A] gap-2">
                  <span className="truncate italic">
                    "{v.sampleLine}"
                  </span>
                  <span className="shrink-0 font-mono text-[9px] px-1.5 py-0.5 rounded bg-[#F4F6FB] border border-[#E1E6F0] dark:bg-[#18181B] dark:border-[#27272F]">
                    Native Core
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Per-Soul Vocal Delivery & Cadence Direction Field */}
      <div className="rounded-2xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#27272F] dark:bg-[#18181B] p-3 sm:p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Mic className="w-4 h-4 text-[#D94A56]" />
            <h4 className="text-xs sm:text-sm font-semibold text-[#111318] dark:text-white">
              Vocal Style, Delivery &amp; Pacing Direction
            </h4>
          </div>
          <HelpTip
            title="Vocal Style & Pacing Direction"
            body="Injected into Gemini Live systemInstruction and Gemini TTS generation so voice delivery matches your Soul's emotional temperature, breath support, and conversational rhythm."
          />
        </div>

        <p className="text-[11px] sm:text-xs text-[#5F677A] dark:text-[#A1A1AA] leading-relaxed">
          Guide inflection, breathiness, pause timing, and emotional temperature.
        </p>

        {/* Mobile Preset Selector Dropdown */}
        <div className="sm:hidden">
          <label htmlFor="vocal-preset-mobile" className="block text-[11px] font-medium text-[#5F677A] dark:text-[#A1A1AA] mb-1">
            Apply Delivery Preset
          </label>
          <select
            id="vocal-preset-mobile"
            value=""
            onChange={(e) => {
              if (e.target.value) handleQuickChipClick(e.target.value);
            }}
            className="w-full min-h-[38px] rounded-xl border border-[#D9E0EC] bg-white px-2.5 text-xs font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-white"
          >
            <option value="">Choose preset to toggle…</option>
            {VOCAL_DELIVERY_PRESETS.map((chip) => (
              <option key={chip.label} value={chip.label}>
                {vocalDelivery.toLowerCase().includes(chip.label.toLowerCase()) ? `✓ ${chip.label}` : chip.label} — {chip.description}
              </option>
            ))}
          </select>
        </div>

        {/* Desktop Quick Chips */}
        <div className="hidden sm:flex flex-wrap gap-2">
          {VOCAL_DELIVERY_PRESETS.map((chip) => {
            const isChipActive = vocalDelivery.toLowerCase().includes(chip.label.toLowerCase());
            return (
              <button
                key={chip.label}
                type="button"
                onClick={() => handleQuickChipClick(chip.label)}
                title={chip.description}
                className={`px-3 py-1.5 rounded-xl text-xs font-medium border transition-colors flex items-center gap-1.5 ${
                  isChipActive
                    ? 'border-[#D94A56] bg-[#D94A56]/12 text-[#111318] dark:bg-[#D94A56]/20 dark:text-white'
                    : 'border-[#E1E6F0] bg-white text-[#3B4252] hover:border-[#D94A56]/60 hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#D4D4D8] dark:hover:border-[#3F3F46] dark:hover:text-white'
                }`}
              >
                {isChipActive && <Check className="w-3 h-3 text-[#D94A56]" />}
                <span>{chip.label}</span>
              </button>
            );
          })}
        </div>

        {/* Vocal Delivery Input */}
        <div>
          <label htmlFor="vocal-delivery-input" className="block text-xs font-medium text-[#5F677A] dark:text-[#A1A1AA] mb-1.5">
            Custom Vocal Delivery Instruction (Stored on Soul &amp; injected into Live/TTS calls)
          </label>
          <input
            id="vocal-delivery-input"
            type="text"
            value={vocalDelivery}
            onChange={(e) => onChangeVocalDelivery(e.target.value)}
            placeholder="e.g. Soft, late-night raspy whisper, deliberate pauses between sentences, dry intellectual humor..."
            className="w-full min-h-[42px] rounded-xl border border-[#D9E0EC] bg-white px-3.5 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#F4F4F5] dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
          />
          <p className="mt-1.5 text-[11px] text-[#5F677A] dark:text-[#A1A1AA] leading-relaxed">
            Guides <span className="font-semibold text-[#111318] dark:text-[#E4E4EC]">both</span> Voice Notes (<code className="font-mono text-[10px]">/api/ai/tts</code>) and Live Voice Calls (<code className="font-mono text-[10px]">/ws/live-call</code>). Custom uploaded voice samples apply to Voice Notes only—Live Calls use your selected Gemini Live voice paired with this Vocal Delivery Direction.
          </p>
        </div>

        {/* Optional Custom Test Phrase Audition Bar */}
        <div className="rounded-xl border border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#09090B] p-3 flex flex-col sm:flex-row items-center gap-2.5">
          <input
            type="text"
            value={customTestLine}
            onChange={(e) => setCustomTestLine(e.target.value)}
            placeholder={`Custom audition line (defaults to: "${activeMeta.sampleLine}")`}
            className="flex-1 w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] px-3 text-xs text-[#111318] placeholder-[#5F677A] dark:border-[#27272F] dark:bg-[#18181B] dark:text-white dark:placeholder-[#71717A] focus:border-[#D94A56] focus:outline-none"
          />
          <button
            type="button"
            onClick={handlePreviewSelectedWithDirection}
            disabled={isLoading(selectedVoice)}
            className="w-full sm:w-auto min-h-[36px] px-4 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] text-xs font-semibold text-white flex items-center justify-center gap-2 whitespace-nowrap transition-colors"
          >
            {isLoading(selectedVoice) ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Generating Preview...</span>
              </>
            ) : isPlaying(selectedVoice) ? (
              <>
                <Square className="w-3 h-3 fill-current" />
                <span>Stop Preview</span>
              </>
            ) : (
              <>
                <Volume2 className="w-3.5 h-3.5" />
                <span>Audition {activeMeta.name}</span>
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
};
