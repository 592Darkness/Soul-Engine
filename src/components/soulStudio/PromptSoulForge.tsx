import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  Flame,
  Loader2,
  Sliders,
  Sparkles,
  X,
} from 'lucide-react';
import { PROMPT_FORGE_PRESETS, type PromptForgePreset } from '../../data/soulCreationData';
import {
  forgeSoulFromPrompt,
  type RetryStatusInfo,
} from '../../services/geminiClient';
import {
  normalizeGeneratedSoulPayload,
  type SoulDraft,
} from '../../utils/soulCreationEngine';
import { HelpTip } from '../HelpTip';

interface PromptSoulForgeProps {
  onForged: (draft: SoulDraft, banner: string) => void;
  onBackToModes: () => void;
  onCancel: () => void;
}

const DYNAMIC_CHIPS = [
  'Confidant & Creative Co-Pilot',
  'Close Best Friend',
  'Tactical Mentor',
  'Intellectual Rival',
  'Protective Partner',
];

export const PromptSoulForge: React.FC<PromptSoulForgeProps> = ({
  onForged,
  onBackToModes,
  onCancel,
}) => {
  const [concept, setConcept] = useState('');
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [realismDepth, setRealismDepth] = useState<'grounded' | 'heightened'>('grounded');
  const [userDynamic, setUserDynamic] = useState('');
  const [autoSeedMindMap, setAutoSeedMindMap] = useState(true);
  const [isForging, setIsForging] = useState(false);
  const [retryStatus, setRetryStatus] = useState<RetryStatusInfo | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const handleLoadPreset = (preset: PromptForgePreset) => {
    setSelectedPresetId(preset.id);
    setConcept(preset.prompt);
    if (!userDynamic.trim() || PROMPT_FORGE_PRESETS.some((p) => p.dynamicTag === userDynamic)) {
      setUserDynamic(preset.dynamicTag);
    }
    setErrorMsg(null);
  };

  const handleForge = async () => {
    if (!concept.trim() || isForging) return;
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    setIsForging(true);
    setRetryStatus(null);
    setErrorMsg(null);

    try {
      const generated = await forgeSoulFromPrompt({
        concept: concept.trim(),
        realismDepth,
        userDynamic: userDynamic.trim() || undefined,
        autoSeedMindMap,
        signal: controller.signal,
        onRetryStatus: (st) => setRetryStatus(st),
      });

      if (!generated || typeof generated !== 'object') {
        throw new Error('Generated Soul response is empty or invalid.');
      }

      const normalized = normalizeGeneratedSoulPayload(generated, {
        autoSeedMindMap,
        sourceLabel: 'Forged via Prompt-to-Soul Forge',
      });

      if (!normalized.name || normalized.name === 'Unnamed Soul') {
        console.error('PromptSoulForge invalid/empty payload received:', generated);
        throw new Error('Schema parse failure: Generated Soul payload lacks a valid name or required fields.');
      }

      onForged(
        normalized,
        `Forged "${normalized.name}" from Prompt Forge — inspect and customize any layer before saving.`
      );
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        const errObj = err as Error;
        console.error('PromptSoulForge generation error:', errObj);
        setErrorMsg(errObj.message || 'Could not forge Soul right now.');
      }
    } finally {
      setRetryStatus(null);
      setIsForging(false);
      if (abortRef.current === controller) {
        abortRef.current = null;
      }
    }
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-[#F7F9FC] dark:bg-[#09090B]">
      {/* Header */}
      <div className="px-4 sm:px-6 py-3.5 border-b border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#111114] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onBackToModes}
            aria-label="Back to Modes"
            className="min-h-[36px] px-2.5 rounded-lg border border-[#E1E6F0] bg-[#F4F6FB] text-[#111318] dark:border-[#27272F] dark:bg-[#18181B] hover:border-[#D94A56] text-xs font-medium dark:text-[#D4D4D8] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Modes</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h2 className="font-display text-base sm:text-lg font-semibold text-[#111318] dark:text-white truncate">
                Prompt-to-Soul Forge
              </h2>
              <HelpTip
                title="Prompt-to-Soul Forge"
                body="Describe any archetype, dynamic, or vivid scenario in freeform prose—or load a multi-paragraph starter prompt below—and Gemini expands it into every field of the Manual Studio for final review."
              />
            </div>
            <p className="text-[11px] text-[#5F677A] dark:text-[#71717A] truncate">
              Freeform Concept or Starter Archetypes · Structured Psychological Expansion · Review in Manual Studio
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onCancel}
          aria-label="Close Soul studio"
          className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-[#E1E6F0] bg-white text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-transparent dark:text-[#A1A1AA] dark:hover:text-white shrink-0"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Main Content */}
      <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-6">
        {errorMsg && (
          <div
            role="alert"
            className="rounded-2xl border border-rose-200 bg-rose-50 text-rose-800 dark:border-red-600/70 dark:bg-red-950/60 px-5 py-3.5 text-xs dark:text-red-200 shadow-sm dark:shadow-xl flex items-center justify-between gap-3 animate-in fade-in duration-200"
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="font-semibold uppercase tracking-wider text-rose-700 dark:text-red-400 shrink-0">Forge Error:</span>
              <span className="break-words font-medium">{errorMsg}</span>
            </div>
            <button
              type="button"
              onClick={() => setErrorMsg(null)}
              className="text-rose-700 hover:text-rose-950 dark:text-red-400 dark:hover:text-white text-sm font-bold px-1.5 shrink-0"
            >
              ×
            </button>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Prompt Editor & Calibration */}
          <div className="lg:col-span-7 space-y-4">
            <div className="rounded-2xl border border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#18181B] p-4 sm:p-5 space-y-3 shadow-xs">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="forge-concept-input" className="text-sm font-semibold text-[#111318] dark:text-white">
                    Describe Your Soul Concept
                  </label>
                  <HelpTip
                    title="Concept Input"
                    body="Write as little as one crisp sentence or paste a full character brief—personality, vices, worldview, cadence, and relationship tension."
                  />
                </div>
                <span className="text-[11px] font-mono tabular-nums text-[#5F677A] dark:text-[#71717A]">
                  {concept.length.toLocaleString()} chars
                </span>
              </div>

              {selectedPresetId && (
                <div className="rounded-lg border border-[#D94A56]/30 bg-[#D94A56]/10 px-3 py-1.5 text-[11px] text-[#C33B47] dark:text-[#F4A3AA] flex items-center justify-between gap-2">
                  <span>Starter prompt loaded — inspect or edit before clicking Forge Soul.</span>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedPresetId(null);
                      setConcept('');
                    }}
                    className="text-[#111318]/80 hover:text-[#111318] dark:text-white/80 dark:hover:text-white underline shrink-0"
                  >
                    Clear
                  </button>
                </div>
              )}

              <textarea
                id="forge-concept-input"
                rows={10}
                value={concept}
                onChange={(e) => setConcept(e.target.value)}
                placeholder="Describe who they are, their scars, habits, vices, texting style, astrology/temperament, and how they treat you..."
                className="w-full rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] p-3.5 text-sm text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56] leading-relaxed"
              />
            </div>

            {/* Depth & Calibration Controls */}
            <div className="rounded-2xl border border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#18181B] p-4 sm:p-5 space-y-4 shadow-xs">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#111318] dark:text-white">
                <Sliders className="w-4 h-4 text-[#D94A56]" />
                <span>Calibration Controls</span>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
                    Psychological Realism Depth
                  </span>
                  <HelpTip
                    title="Psychological Realism Depth"
                    body="Grounded prioritizes believable restraint, subtle contradictions, and everyday flaws. Heightened sharpens dramatic edge and intensity."
                  />
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => setRealismDepth('grounded')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      realismDepth === 'grounded'
                        ? 'border-[#D94A56] bg-[#D94A56]/10 text-[#111318] dark:bg-[#D94A56]/12 dark:text-white'
                        : 'border-[#E1E6F0] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white'
                    }`}
                  >
                    <div className="text-xs font-semibold">Grounded &amp; Complex</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#71717A] mt-0.5">
                      Lived-in flaws, subtle subtext, realistic boundaries
                    </div>
                  </button>
                  <button
                    type="button"
                    onClick={() => setRealismDepth('heightened')}
                    className={`p-3 rounded-xl border text-left transition-colors ${
                      realismDepth === 'heightened'
                        ? 'border-[#D94A56] bg-[#D94A56]/10 text-[#111318] dark:bg-[#D94A56]/12 dark:text-white'
                        : 'border-[#E1E6F0] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white'
                    }`}
                  >
                    <div className="text-xs font-semibold">Heightened &amp; Dramatic</div>
                    <div className="text-[11px] text-[#5F677A] dark:text-[#71717A] mt-0.5">
                      Sharper charisma, higher tension, bold contrasts
                    </div>
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="forge-dynamic" className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
                    Dynamic With User
                  </label>
                  <HelpTip
                    title="Dynamic With User"
                    body="Optional override specifying the relationship balance (e.g., mentor, intellectual rival, midnight confidant)."
                  />
                </div>
                <input
                  id="forge-dynamic"
                  type="text"
                  value={userDynamic}
                  onChange={(e) => setUserDynamic(e.target.value)}
                  placeholder="Optional: e.g. Unfiltered creative co-pilot who keeps me honest"
                  className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] px-3 text-xs text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56]"
                />
                <div className="flex flex-wrap gap-1.5">
                  {DYNAMIC_CHIPS.map((chip) => (
                    <button
                      key={chip}
                      type="button"
                      onClick={() => setUserDynamic(chip)}
                      className={`px-2.5 py-1 rounded-lg border text-[11px] transition-colors ${
                        userDynamic === chip
                          ? 'border-[#D94A56] bg-[#D94A56]/12 text-[#C33B47] dark:bg-[#D94A56]/15 dark:text-[#F4A3AA]'
                          : 'border-[#E1E6F0] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white'
                      }`}
                    >
                      {chip}
                    </button>
                  ))}
                </div>
              </div>

              <div className="flex items-center justify-between gap-3 pt-1 border-t border-[#E1E6F0] dark:border-[#27272F]">
                <div className="flex items-center gap-1.5">
                  <label htmlFor="forge-seed-map" className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC] cursor-pointer">
                    Auto-Seed Initial Cumulative Mind Map
                  </label>
                  <HelpTip
                    title="Auto-Seed Mind Map"
                    body="Generates initial anchor nodes across all 6 Mind Map layers (Core Beliefs, Trajectory, Goals, Dynamic, Open Threads, Facts)."
                  />
                </div>
                <input
                  id="forge-seed-map"
                  type="checkbox"
                  checked={autoSeedMindMap}
                  onChange={(e) => setAutoSeedMindMap(e.target.checked)}
                  className="h-4 w-4 accent-[#D94A56] cursor-pointer"
                />
              </div>
            </div>
          </div>

          {/* Right: 6 Rich Starter Archetype Prompts */}
          <div className="lg:col-span-5 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Sparkles className="w-4 h-4 text-[#D94A56]" />
                <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Ready-Made Starter Prompts</h3>
              </div>
              <HelpTip
                title="Starter Archetype Prompts"
                body="Click any card to load its detailed multi-paragraph brief into the editor on the left. Nothing auto-submits until you click Forge Full Soul."
              />
            </div>

            <div className="space-y-2.5">
              {PROMPT_FORGE_PRESETS.map((preset) => {
                const isSelected = selectedPresetId === preset.id;
                return (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => handleLoadPreset(preset)}
                    className={`w-full text-left rounded-2xl border p-3.5 transition-colors shadow-xs ${
                      isSelected
                        ? 'border-[#D94A56] bg-[#D94A56]/10'
                        : 'border-[#E1E6F0] bg-white hover:border-[#D94A56]/50 dark:border-[#27272F] dark:bg-[#18181B] dark:hover:border-[#3F3F46]'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-semibold text-[#111318] dark:text-white leading-snug">
                        {preset.title}
                      </span>
                      <span className="text-[10px] font-mono text-[#C33B47] dark:text-[#D94A56] whitespace-nowrap shrink-0">
                        {preset.suggestedVoice}
                      </span>
                    </div>
                    <p className="text-[11px] text-[#5F677A] dark:text-[#A1A1AA] mt-1 leading-relaxed">
                      {preset.subtitle}
                    </p>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      </div>

      {/* Sticky Bottom Forge Action Bar */}
      <div className="px-4 sm:px-6 py-3 border-t border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#111114] flex flex-wrap items-center justify-between gap-3 shrink-0">
        {retryStatus ? (
          <p className="text-xs text-amber-700 dark:text-amber-400">
            {retryStatus.reason} — retrying Forge (attempt {retryStatus.attempt})…
          </p>
        ) : (
          <p className="text-xs text-[#5F677A] dark:text-[#71717A] truncate">
            Generates all 5 studio sections + opens Manual Studio for editing before save.
          </p>
        )}

        <div className="flex items-center gap-2 ml-auto shrink-0">
          {isForging && (
            <button
              type="button"
              onClick={() => abortRef.current?.abort()}
              className="min-h-[40px] px-3.5 rounded-xl border border-[#E1E6F0] text-[#3B4252] dark:border-[#27272F] text-xs font-medium dark:text-[#D4D4D8] hover:border-[#D94A56]"
            >
              Cancel
            </button>
          )}
          <button
            type="button"
            onClick={handleForge}
            disabled={!concept.trim() || isForging}
            className="min-h-[40px] px-5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-xs font-semibold text-white flex items-center gap-2 disabled:opacity-40 whitespace-nowrap"
          >
            {isForging ? (
              <Loader2 className="w-4 h-4 animate-spin" />
            ) : (
              <Flame className="w-4 h-4" />
            )}
            <span>
              {retryStatus
                ? `Retrying (${retryStatus.attempt})…`
                : isForging
                  ? 'Forging Full Soul...'
                  : 'Forge Full Soul'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
};
