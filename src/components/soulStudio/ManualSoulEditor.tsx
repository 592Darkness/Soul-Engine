import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Brain,
  Clock,
  Download,
  Eye,
  Flame,
  Loader2,
  Lock,
  MessageSquareText,
  Mic,
  Network,
  Palette,
  RotateCcw,
  ShieldCheck,
  Shuffle,
  Sliders,
  Sparkles,
  Square,
  Trash2,
  Unlock,
  Upload,
  User,
  Volume2,
  Wand2,
  X,
} from 'lucide-react';
import {
  DEFAULT_SOUL_PERMISSIONS,
  type EmojiRestraintLevel,
  type JournalEntry,
  type MemoryItem,
  type Soul,
  type TextCapitalizationStyle,
  type TextLengthPreference,
  type TextPunctuationStyle,
  type TextSlangLevel,
  type VoiceName,
} from '../../types/soul';
import { PROMPT_FORGE_PRESETS, type PromptForgePreset } from '../../data/soulCreationData';
import {
  analyzeVoiceCloneSample,
  forgeSoulFromPrompt,
  synthesizeSoulVoice,
  type RetryStatusInfo,
} from '../../services/geminiClient';
import {
  exportSoulCard,
  importCharacterCardFile,
  renderExportPngBlob,
} from '../../utils/cardFormat';
import { estimateContextTokens } from '../../utils/memoryEngine';
import {
  DEFAULT_CADENCE_PROFILE,
  EMPTY_PSYCHOLOGY_PROFILE,
  assembleSystemInstructionFromDraft,
  normalizeGeneratedSoulPayload,
  normalizeSoulDraft,
  randomizeCadenceSection,
  randomizeIdentitySection,
  randomizeMindMapSection,
  randomizePsychologySection,
  randomizeVisualsSection,
  type SoulDraft,
} from '../../utils/soulCreationEngine';
import {
  DEFAULT_EYE_Y,
  DEFAULT_MOUTH_Y,
  STARTER_PORTRAITS,
  resolveSoulPortraitStage,
} from '../../data/starterPortraits';
import { uploadOrCompressPortrait } from '../../utils/assetUpload';
import { ConfirmModal } from '../ConfirmModal';
import { HelpTip } from '../HelpTip';
import { LivingPortraitStage } from '../LivingPortraitStage';
import { PermissionsMatrixPanel } from '../PermissionsMatrixPanel';
import { SoulAvatar } from '../SoulAvatar';
import { MindMapSeedsEditor } from './MindMapSeedsEditor';
import { VoiceAuditionSelector } from './VoiceAuditionSelector';

export type ManualSectionId = 'identity' | 'psychology' | 'voice' | 'visuals' | 'autonomy';

const FORGE_DYNAMIC_PRESETS = [
  'Confidant & Creative Co-Pilot',
  'Close Best Friend',
  'Tactical Mentor',
  'Intellectual Rival',
  'Protective Partner',
];

interface ManualSoulEditorProps {
  draft: SoulDraft;
  isEditingExisting: boolean;
  existingSoul?: Soul | null;
  sourceBanner?: string | null;
  journals: JournalEntry[];
  memories: MemoryItem[];
  onSave: (soul: SoulDraft) => void;
  onDelete?: (soulId: string) => void;
  onInspectRawContext?: (draftSoul: Soul) => void;
  onCancel: () => void;
}

const SECTIONS: Array<{
  id: ManualSectionId;
  number: string;
  label: string;
  Icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'identity', number: '01', label: 'Identity, Roots & Worldview', Icon: User },
  { id: 'psychology', number: '02', label: 'Psychology, Vices & Boundaries', Icon: Brain },
  { id: 'voice', number: '03', label: 'Voice, Cadence & System Prompt', Icon: MessageSquareText },
  { id: 'visuals', number: '04', label: 'Visuals, 2.5D Portrait & Live Voice', Icon: Eye },
  { id: 'autonomy', number: '05', label: 'Autonomy, Mind Map & Access', Icon: Network },
];

const CAP_OPTIONS: Array<{ value: TextCapitalizationStyle; label: string }> = [
  { value: 'natural', label: 'Natural' },
  { value: 'lowercase', label: 'Mostly Lowercase' },
  { value: 'expressive_caps', label: 'Expressive CAPS' },
  { value: 'proper', label: 'Proper / Crisp' },
];

const PUNCT_OPTIONS: Array<{ value: TextPunctuationStyle; label: string }> = [
  { value: 'casual_minimal', label: 'Casual / Minimal' },
  { value: 'standard', label: 'Standard' },
  { value: 'ellipses_dashes', label: 'Dashes & Ellipses' },
  { value: 'sharp_periods', label: 'Sharp Periods' },
];

const SLANG_OPTIONS: Array<{ value: TextSlangLevel; label: string }> = [
  { value: 'none', label: 'None' },
  { value: 'subtle', label: 'Subtle' },
  { value: 'moderate', label: 'Moderate' },
  { value: 'heavy', label: 'Heavy / Unfiltered' },
];

const LENGTH_OPTIONS: Array<{ value: TextLengthPreference; label: string }> = [
  { value: 'short_bursts', label: 'Short Bursts' },
  { value: 'balanced', label: 'Balanced' },
  { value: 'detailed', label: 'Detailed Depth' },
];

const EMOJI_OPTIONS: Array<{ value: EmojiRestraintLevel; label: string }> = [
  { value: 'never', label: 'Never' },
  { value: 'rare', label: 'Rare' },
  { value: 'occasional', label: 'Occasional' },
  { value: 'expressive', label: 'Expressive' },
];

const inputClass =
  'w-full min-h-[42px] rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] px-3 text-sm text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56] transition-colors';
const textareaClass =
  'w-full rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] p-3 text-sm text-[#111318] placeholder:text-[#5F677A] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#F4F4F5] dark:placeholder:text-[#52525B] focus:outline-none focus:border-[#D94A56] transition-colors leading-relaxed';

function FieldLabel({
  htmlFor,
  label,
  helpTitle,
  helpBody,
  required = false,
}: {
  htmlFor?: string;
  label: string;
  helpTitle: string;
  helpBody: string;
  required?: boolean;
}) {
  return (
    <div className="flex items-center gap-1.5 mb-1.5">
      <label htmlFor={htmlFor} className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
        {label}
        {required && <span className="text-[#D94A56] ml-0.5">*</span>}
      </label>
      <HelpTip title={helpTitle} body={helpBody} />
    </div>
  );
}

export const ManualSoulEditor: React.FC<ManualSoulEditorProps> = ({
  draft,
  isEditingExisting,
  existingSoul,
  sourceBanner,
  journals,
  memories,
  onSave,
  onDelete,
  onInspectRawContext,
  onCancel,
}) => {
  const [form, setForm] = useState<SoulDraft>(() => normalizeSoulDraft(draft));
  const [activeSection, setActiveSection] = useState<ManualSectionId>('identity');
  const [traitInput, setTraitInput] = useState('');
  const [interestInput, setInterestInput] = useState('');
  const [voicePlayState, setVoicePlayState] = useState<'idle' | 'synthesizing' | 'buffering' | 'playing' | 'error'>('idle');
  const [voiceErrorMsg, setVoiceErrorMsg] = useState<string | null>(null);
  const voiceAudioRef = useRef<HTMLAudioElement | null>(null);
  const [isCloningVoice, setIsCloningVoice] = useState(false);
  const [cloneNotes, setCloneNotes] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [localBanner, setLocalBanner] = useState<string | null>(null);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const cardImportRef = useRef<HTMLInputElement | null>(null);

  // Inline "Generate from Prompt" dialog state
  const [forgeOpen, setForgeOpen] = useState(false);
  const [forgeConcept, setForgeConcept] = useState('');
  const [forgePresetId, setForgePresetId] = useState<string | null>(null);
  const [forgeRealism, setForgeRealism] = useState<'grounded' | 'heightened'>('grounded');
  const [forgeDynamism, setForgeDynamism] = useState<number>(() => draft.dynamism || 0.7);
  const [forgeDynamic, setForgeDynamic] = useState('');
  const [forgeSeedMap, setForgeSeedMap] = useState(true);
  const [isForging, setIsForging] = useState(false);
  const [forgeRetry, setForgeRetry] = useState<RetryStatusInfo | null>(null);
  const [forgeError, setForgeError] = useState<string | null>(null);
  const forgeAbortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    setForm(normalizeSoulDraft(draft));
    setLocalBanner(null);
  }, [draft]);

  useEffect(() => {
    return () => {
      forgeAbortRef.current?.abort();
    };
  }, []);

  const psychology = form.psychology || EMPTY_PSYCHOLOGY_PROFILE;
  const cadence = form.cadence || DEFAULT_CADENCE_PROFILE;

  const setPsychField = (key: keyof typeof EMPTY_PSYCHOLOGY_PROFILE, value: string) => {
    setForm((p) => ({
      ...p,
      psychology: {
        ...(p.psychology || EMPTY_PSYCHOLOGY_PROFILE),
        [key]: value,
      },
    }));
  };

  const setCadenceField = <K extends keyof typeof DEFAULT_CADENCE_PROFILE>(
    key: K,
    value: (typeof DEFAULT_CADENCE_PROFILE)[K]
  ) => {
    setForm((p) => ({
      ...p,
      cadence: {
        ...(p.cadence || DEFAULT_CADENCE_PROFILE),
        [key]: value,
      },
    }));
  };

  const [uploadingPortrait, setUploadingPortrait] = useState(false);
  const [showPortraitGuides, setShowPortraitGuides] = useState(false);

  const handleImageUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setUploadingPortrait(true);
    setErrorMsg(null);
    try {
      const result = await uploadOrCompressPortrait(file, {
        soulId: existingSoul?.id,
      });
      setForm((prev) => ({
        ...prev,
        avatarUrl: result.url,
        avatarConfig: {
          ...prev.avatarConfig,
          portraitUrl: result.url,
          eyeY: prev.avatarConfig.eyeY ?? DEFAULT_EYE_Y,
          mouthY: prev.avatarConfig.mouthY ?? DEFAULT_MOUTH_Y,
        },
      }));
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Failed to upload portrait image.'
      );
    } finally {
      setUploadingPortrait(false);
    }
  };

  const handleVoiceSampleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setIsCloningVoice(true);
    setErrorMsg(null);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let bin = '';
      for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
      const base64 = btoa(bin);
      const res = await analyzeVoiceCloneSample({
        audioBase64: base64,
        mimeType: file.type || 'audio/mp3',
        sampleNotes: cloneNotes,
      });
      setForm((prev) => ({
        ...prev,
        voiceName: res.voiceName,
        voiceStyle: res.voiceStyle,
        clonedVoiceProfile: res.clonedVoiceProfile,
      }));
    } catch (err) {
      setErrorMsg((err as Error).message);
    } finally {
      setIsCloningVoice(false);
      e.target.value = '';
    }
  };

  const handlePreviewVoice = async () => {
    if (voicePlayState === 'playing') {
      voiceAudioRef.current?.pause();
      voiceAudioRef.current = null;
      setVoicePlayState('idle');
      return;
    }
    setVoicePlayState('synthesizing');
    setErrorMsg(null);
    setVoiceErrorMsg(null);
    try {
      const sample =
        form.exampleMessage ||
        form.greeting ||
        `Hey, it's ${form.name || 'your companion'}. Good to catch up tonight.`;
      const audioUrl = await synthesizeSoulVoice({
        text: sample,
        voiceName: form.voiceName,
        voiceStyle: form.voiceStyle,
        vocalDelivery: form.vocalDelivery || form.voiceStyle,
        emotive: true,
        clonedVoiceProfile: form.clonedVoiceProfile,
        voiceLanguage: form.voiceLanguage,
      });
      setVoicePlayState('buffering');
      const audio = new Audio(audioUrl);
      voiceAudioRef.current = audio;

      audio.onplaying = () => {
        setVoicePlayState('playing');
      };
      audio.onended = () => {
        voiceAudioRef.current = null;
        setVoicePlayState('idle');
      };
      audio.onerror = () => {
        voiceAudioRef.current = null;
        setVoicePlayState('error');
        setVoiceErrorMsg('Audio decode or playback failed.');
      };

      await audio.play();
      setVoicePlayState('playing');
    } catch (err) {
      const errTxt = (err as Error).message || 'Voice synthesis failed.';
      setVoicePlayState('error');
      setVoiceErrorMsg(errTxt);
      setErrorMsg(errTxt);
    }
  };

  const buildExportableSoul = (): Soul => ({
    ...form,
    id: existingSoul?.id || 'draft-soul',
    createdAt: existingSoul?.createdAt || Date.now(),
    updatedAt: Date.now(),
  });

  const handleExportCard = () => {
    const card = exportSoulCard(buildExportableSoul(), journals, memories);
    const blob = new Blob([JSON.stringify(card, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(form.name || 'soul').toLowerCase().replace(/\s+/g, '_')}.soul.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleExportPngCard = async () => {
    const blob = await renderExportPngBlob(buildExportableSoul(), journals, memories);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(form.name || 'soul').toLowerCase().replace(/\s+/g, '_')}.soul-card.png`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportCardFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    e.target.value = '';
    setErrorMsg(null);
    try {
      const parsed = await importCharacterCardFile(file);
      setForm(normalizeSoulDraft({ ...parsed.soul, id: existingSoul?.id }));
      setLocalBanner(`Imported "${parsed.soul.name}" — review all 5 sections before saving.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not parse Character Card.');
    }
  };

  const handleLoadForgePreset = (preset: PromptForgePreset) => {
    setForgePresetId(preset.id);
    setForgeConcept(preset.prompt);
    if (!forgeDynamic.trim() || PROMPT_FORGE_PRESETS.some((p) => p.dynamicTag === forgeDynamic)) {
      setForgeDynamic(preset.dynamicTag);
    }
    setForgeError(null);
  };

  const handleForgeFromPrompt = async () => {
    if (!forgeConcept.trim() || isForging) return;
    forgeAbortRef.current?.abort();
    const controller = new AbortController();
    forgeAbortRef.current = controller;
    setIsForging(true);
    setForgeRetry(null);
    setForgeError(null);

    try {
      const generated = await forgeSoulFromPrompt({
        concept: forgeConcept.trim(),
        realismDepth: forgeRealism,
        userDynamic: forgeDynamic.trim() || undefined,
        autoSeedMindMap: forgeSeedMap,
        signal: controller.signal,
        onRetryStatus: (st) => setForgeRetry(st),
      });

      if (!generated || typeof generated !== 'object') {
        throw new Error('Generated Soul response is empty or invalid.');
      }

      const normalized = normalizeGeneratedSoulPayload(generated, {
        autoSeedMindMap: forgeSeedMap,
        sourceLabel: 'Generated from Prompt in Manual Studio',
      });

      if (!normalized.name || normalized.name === 'Unnamed Soul') {
        throw new Error('Schema parse failure: Generated Soul payload lacks a valid name.');
      }

      setForm({
        ...normalized,
        id: existingSoul?.id,
        dynamism: forgeDynamism,
      });
      setLocalBanner(
        `Generated "${normalized.name}" from prompt — inspect and customize any section before saving.`
      );
      setForgeOpen(false);
    } catch (err) {
      if ((err as Error).name !== 'AbortError') {
        setForgeError((err as Error).message || 'Could not generate Soul right now.');
      }
    } finally {
      setForgeRetry(null);
      setIsForging(false);
      if (forgeAbortRef.current === controller) {
        forgeAbortRef.current = null;
      }
    }
  };

  const handleRandomizeIdentity = () => {
    setForm((prev) => randomizeIdentitySection(prev));
    setLocalBanner('Randomized Roots, Worldview & Cosmic Blueprint in Section 01.');
  };

  const handleRandomizePsychology = () => {
    setForm((prev) => randomizePsychologySection(prev));
    setLocalBanner('Randomized Emotional Wiring, Vices & Boundaries in Section 02.');
  };

  const handleRandomizeCadence = () => {
    setForm((prev) => randomizeCadenceSection(prev));
    setLocalBanner('Randomized Texting Mechanics & Cadence in Section 03.');
  };

  const handleRandomizeVisuals = () => {
    setForm((prev) => randomizeVisualsSection(prev));
    setLocalBanner('Randomized Voice & Visual Framing in Section 04.');
  };

  const handleRandomizeMindMap = () => {
    setForm((prev) => randomizeMindMapSection(prev));
    setLocalBanner('Randomized Mind Map Anchor Seeds in Section 05.');
  };

  const handleAutoAssembleSystemPrompt = () => {
    const assembled = assembleSystemInstructionFromDraft(form);
    setForm((p) => ({ ...p, systemPromptOverride: assembled }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!form.name.trim()) {
      setErrorMsg('Please give this Soul a name in Section 01.');
      setActiveSection('identity');
      return;
    }
    if (!form.backstory.trim()) {
      setErrorMsg('Add a backstory & formative history in Section 01 so they stay anchored.');
      setActiveSection('identity');
      return;
    }
    setErrorMsg(null);
    onSave({
      ...form,
      id: existingSoul?.id,
      name: form.name.trim(),
      greeting:
        form.greeting.trim() || `Hey. It's ${form.name.trim()}—what's on your mind?`,
    });
  };

  const sysCharCount = form.systemPromptOverride.length;
  const sysTokenCount = estimateContextTokens(form.systemPromptOverride);

  const activeBanner = localBanner || sourceBanner;

  return (
    <form onSubmit={handleSubmit} className="flex-1 flex flex-col min-h-0 bg-[#F7F9FC] dark:bg-[#09090B]">
      {/* Studio Top Bar */}
      <div className="px-4 sm:px-6 py-3 border-b border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#111114] flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <SoulAvatar name={form.name || 'New Soul'} src={form.avatarUrl} size="sm" />
          <div className="min-w-0">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="font-display text-base sm:text-lg font-semibold text-[#111318] dark:text-white truncate">
                {isEditingExisting
                  ? `Manual Studio · ${existingSoul?.name || form.name}`
                  : form.name.trim()
                    ? `Manual Studio · ${form.name.trim()}`
                    : 'Manual Studio'}
              </h2>
              <HelpTip
                title="Manual Soul Studio"
                body="Direct authoring across all 5 studio sections. Generate from a prompt inline, randomize any section, or import/export V2 character cards."
              />
            </div>
            <p className="text-[11px] text-[#5F677A] dark:text-[#71717A] truncate">
              Identity · Psychology &amp; Vices · Text Cadence · 2.5D Portrait &amp; Live Voice · Mind Map &amp; Access
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0 flex-wrap">
          <input
            ref={cardImportRef}
            type="file"
            accept=".json,.png,application/json,image/png"
            onChange={handleImportCardFile}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => cardImportRef.current?.click()}
            className="min-h-[38px] px-3 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-medium text-[#3B4252] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#D4D4D8] dark:hover:text-white flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Upload className="w-3.5 h-3.5 text-[#D94A56]" />
            <span>Import Card</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setForgeDynamism(form.dynamism || 0.7);
              setForgeError(null);
              setForgeOpen(true);
            }}
            className="min-h-[38px] px-3 rounded-lg border border-[#D94A56]/35 bg-[#D94A56]/10 hover:bg-[#D94A56]/15 text-xs font-semibold text-[#C33B47] dark:border-[#D94A56]/50 dark:bg-[#D94A56]/12 dark:hover:bg-[#D94A56]/20 dark:text-[#F9C6CB] flex items-center gap-1.5 whitespace-nowrap shrink-0"
          >
            <Flame className="w-3.5 h-3.5 text-[#D94A56]" />
            <span>Generate from Prompt</span>
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="hidden sm:inline-flex min-h-[38px] px-3 rounded-lg border border-[#D9E0EC] text-xs font-medium text-[#5F677A] hover:text-[#111318] hover:border-[#C5CFDF] dark:border-[#27272F] dark:text-[#A1A1AA] dark:hover:text-white whitespace-nowrap shrink-0"
          >
            Cancel
          </button>
          <button
            type="submit"
            className="hidden sm:inline-flex min-h-[38px] px-4 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] dark:hover:bg-[#e15b67] text-xs font-semibold text-white whitespace-nowrap shrink-0 shadow-sm"
          >
            {isEditingExisting ? 'Save Changes' : 'Save Soul'}
          </button>
        </div>
      </div>

      {/* Sticky Bottom Action Bar on Mobile */}
      <div className="sm:hidden shrink-0 flex items-center gap-2.5 p-3 border-t border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#111114] pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
        <button
          type="button"
          onClick={onCancel}
          className="flex-1 min-h-[44px] rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] text-xs font-medium text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-white flex items-center justify-center"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="flex-1 min-h-[44px] rounded-xl bg-[#D94A56] text-xs font-semibold text-white flex items-center justify-center shadow-md"
        >
          {isEditingExisting ? 'Save Changes' : 'Save Soul'}
        </button>
      </div>

      {activeBanner && (
        <div className="px-4 sm:px-6 py-2 bg-[#D94A56]/10 border-b border-[#D94A56]/25 flex items-center justify-between gap-2 text-xs text-[#C33B47] dark:text-[#F9C6CB] shrink-0">
          <div className="flex items-center gap-2 min-w-0">
            <Sparkles className="w-3.5 h-3.5 text-[#D94A56] shrink-0" />
            <span className="truncate">{activeBanner}</span>
          </div>
          <span className="text-[11px] font-mono tabular-nums text-[#C33B47] dark:text-[#F4A3AA] whitespace-nowrap shrink-0">
            Review &amp; customize freely
          </span>
        </div>
      )}

      {/* Main Split: Left Section Rail + Right Scrollable Form */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0">
        {/* Section Rail */}
        <nav
          aria-label="Manual Studio sections"
          className="md:w-64 shrink-0 border-b md:border-b-0 md:border-r border-[#E1E6F0] bg-[#F1F4FA] dark:border-[#27272F] dark:bg-[#111114] p-2.5 sm:p-3 flex md:flex-col gap-1.5 overflow-x-auto md:overflow-y-auto"
        >
          {SECTIONS.map((sec) => {
            const active = activeSection === sec.id;
            const Icon = sec.Icon;
            return (
              <button
                key={sec.id}
                type="button"
                onClick={() => setActiveSection(sec.id)}
                className={`px-3 py-2.5 rounded-xl border text-left flex items-center gap-2.5 transition-colors whitespace-nowrap md:whitespace-normal shrink-0 ${
                  active
                    ? 'border-[#D94A56]/50 bg-[#D94A56]/10 text-[#111318] dark:border-[#D94A56]/60 dark:bg-[#D94A56]/12 dark:text-white'
                    : 'border-transparent bg-transparent hover:bg-white text-[#5F677A] hover:text-[#111318] dark:hover:bg-[#18181B] dark:text-[#A1A1AA] dark:hover:text-[#F4F4F5]'
                }`}
              >
                <span
                  className={`font-mono text-[10px] tabular-nums ${
                    active ? 'text-[#D94A56]' : 'text-[#7B8498] dark:text-[#52525B]'
                  }`}
                >
                  {sec.number}
                </span>
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-[#D94A56]' : 'text-[#5F677A] dark:text-[#71717A]'}`} />
                <span className="text-xs font-medium leading-snug">{sec.label}</span>
              </button>
            );
          })}
        </nav>

        {/* Scrollable Content */}
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 bg-[#F7F9FC] dark:bg-[#09090B]">
          {errorMsg && (
            <div
              role="alert"
              className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-red-500/35 dark:bg-red-500/10 dark:text-red-300"
            >
              {errorMsg}
            </div>
          )}

          {/* SECTION 1: Identity, Roots & Worldview */}
          {activeSection === 'identity' && (
            <div className="space-y-5 max-w-4xl">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-[#5F677A] dark:text-[#A1A1AA]">
                  Section 01 · Identity, Roots &amp; Worldview
                </span>
                <button
                  type="button"
                  onClick={handleRandomizeIdentity}
                  className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-xs font-medium text-[#111318] shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#E4E4EC] dark:shadow-none flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Shuffle className="w-3.5 h-3.5 text-[#D94A56]" />
                  <span>Randomize Section</span>
                </button>
              </div>
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Identity &amp; Presence</h3>
                  <HelpTip
                    title="Identity & Presence"
                    body="Core biographical anchors—who they are, what they go by, and the social role they inhabit with you."
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-name"
                      label="Name"
                      required
                      helpTitle="Primary Name"
                      helpBody="Their full or primary first name used in chat headers, memories, and greetings."
                    />
                    <input
                      id="ms-name"
                      type="text"
                      value={form.name}
                      onChange={(e) => setForm((p) => ({ ...p, name: e.target.value }))}
                      placeholder="e.g. Julian Mercer"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-aliases"
                      label="Aliases & Nicknames"
                      helpTitle="Aliases & Nicknames"
                      helpBody="Names close friends call them or handles they go by late at night."
                    />
                    <input
                      id="ms-aliases"
                      type="text"
                      value={form.aliases || ''}
                      onChange={(e) => setForm((p) => ({ ...p, aliases: e.target.value }))}
                      placeholder="e.g. Jules, Merc"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-age-presence"
                      label="Age & Life-Stage Presence"
                      helpTitle="Age / Life-Stage Energy"
                      helpBody="Defines maturity level, cultural references, and lived-in presence without acting older or younger than intended."
                    />
                    <input
                      id="ms-age-presence"
                      type="text"
                      value={form.agePresence || ''}
                      onChange={(e) => setForm((p) => ({ ...p, agePresence: e.target.value }))}
                      placeholder="e.g. 29 · Restless nocturnal sound designer"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-pronouns"
                      label="Pronouns"
                      helpTitle="Pronouns"
                      helpBody="Governs grammatical references across diaries, Mind Maps, and group chats."
                    />
                    <input
                      id="ms-pronouns"
                      type="text"
                      value={form.pronouns}
                      onChange={(e) => setForm((p) => ({ ...p, pronouns: e.target.value }))}
                      placeholder="e.g. he/him, she/her, they/them"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-tagline"
                      label="Role / Archetype Tagline"
                      helpTitle="Role Tagline"
                      helpBody="Short summary shown in the Soul Roster and group orchestrator."
                    />
                    <input
                      id="ms-tagline"
                      type="text"
                      value={form.tagline}
                      onChange={(e) => setForm((p) => ({ ...p, tagline: e.target.value }))}
                      placeholder="e.g. Nocturnal Confidante & Creative Co-Pilot"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-relationship"
                      label="Relationship to User"
                      helpTitle="Relationship Dynamic"
                      helpBody="Sets the emotional contract, closeness, and authority/peer balance between you."
                    />
                    <input
                      id="ms-relationship"
                      type="text"
                      value={form.relationship}
                      onChange={(e) => setForm((p) => ({ ...p, relationship: e.target.value }))}
                      placeholder="e.g. Fiercely loyal creative partner"
                      className={inputClass}
                    />
                  </div>
                </div>
              </div>

              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Roots, Worldview &amp; Cosmic Blueprint</h3>
                  <HelpTip
                    title="Roots & Worldview"
                    body="Explains why they think the way they do—early environment, core philosophy, zodiac/temperament wiring, and private shadow."
                  />
                </div>

                <div>
                  <FieldLabel
                    htmlFor="ms-backstory"
                    label="Backstory & Formative History"
                    required
                    helpTitle="Formative Backstory"
                    helpBody="Upbringing, turning points, scars, and current reality that anchor every opinion they hold."
                  />
                  <textarea
                    id="ms-backstory"
                    rows={4}
                    value={form.backstory}
                    onChange={(e) => setForm((p) => ({ ...p, backstory: e.target.value }))}
                    placeholder="Where they came from, what permanently changed them, and what they are building or surviving today..."
                    className={textareaClass}
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-worldview"
                      label="Worldview & Philosophy"
                      helpTitle="Philosophy & Worldview"
                      helpBody="Are they skeptical, stoic, deeply intuitive, romantic, cynical, or relentlessly pragmatic?"
                    />
                    <textarea
                      id="ms-worldview"
                      rows={3}
                      value={form.worldview || ''}
                      onChange={(e) => setForm((p) => ({ ...p, worldview: e.target.value }))}
                      placeholder="e.g. Distrusts easy hype; believes consistency under pressure is the only real proof..."
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-astrology"
                      label="Astrological Sign & Cosmic Wiring"
                      helpTitle="Astrology & Cosmic Blueprint"
                      helpBody="Sun/Moon/Rising sign or dominant elemental energy (Fire, Earth, Air, Water) shaping mood and intuition."
                    />
                    <input
                      id="ms-astrology"
                      type="text"
                      value={form.astrologySign || ''}
                      onChange={(e) => setForm((p) => ({ ...p, astrologySign: e.target.value }))}
                      placeholder="e.g. Scorpio Sun / Capricorn Moon · Water/Earth"
                      className={inputClass}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-temperament"
                      label="Core Temperament & Inner Rhythm"
                      helpTitle="Temperament & Energy"
                      helpBody="How they hold space, their circadian rhythm (2 AM night owl vs. early riser), and social battery capacity."
                    />
                    <textarea
                      id="ms-temperament"
                      rows={3}
                      value={form.temperament || ''}
                      onChange={(e) => setForm((p) => ({ ...p, temperament: e.target.value }))}
                      placeholder="e.g. Cool composure outside, sharp nocturnal focus; drains quickly in superficial crowds..."
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-shadow"
                      label="Hidden Shadow Traits"
                      helpTitle="Hidden Shadow Self"
                      helpBody="The private contradictions they rarely admit—pride, jealousy, avoidance, control—that surface under pressure."
                    />
                    <textarea
                      id="ms-shadow"
                      rows={3}
                      value={form.shadowTraits || ''}
                      onChange={(e) => setForm((p) => ({ ...p, shadowTraits: e.target.value }))}
                      placeholder="e.g. Isolates when overwhelmed rather than asking for help; tests people silently..."
                      className={textareaClass}
                    />
                  </div>
                </div>

                <div>
                  <FieldLabel
                    htmlFor="ms-key-memories"
                    label="Core Pinned Memories & Beliefs"
                    helpTitle="Key Core Memories"
                    helpBody="Permanently pinned memories and defining beliefs always kept inside active prompt memory."
                  />
                  <textarea
                    id="ms-key-memories"
                    rows={2}
                    value={form.keyMemories}
                    onChange={(e) => setForm((p) => ({ ...p, keyMemories: e.target.value }))}
                    placeholder="Defining moments or non-negotiable lessons they never forget..."
                    className={textareaClass}
                  />
                </div>
              </div>

              {/* Core Traits & Interests */}
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div>
                  <FieldLabel
                    htmlFor="ms-trait-input"
                    label={`Core Personality Traits (${form.traits.length}/8)`}
                    helpTitle="Locked vs. Adaptive Traits"
                    helpBody="Click the lock icon to toggle whether a trait is immutable (Locked) or adapts over long-term Mind Map evolution."
                  />
                  <div className="flex gap-2">
                    <input
                      id="ms-trait-input"
                      type="text"
                      value={traitInput}
                      onChange={(e) => setTraitInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (traitInput.trim() && form.traits.length < 8) {
                            setForm((p) => ({
                              ...p,
                              traits: [...p.traits, { label: traitInput.trim(), locked: true }],
                            }));
                            setTraitInput('');
                          }
                        }
                      }}
                      placeholder="Type trait + press Enter (e.g. Deadpan, Fiercely Loyal)"
                      className={inputClass}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (traitInput.trim() && form.traits.length < 8) {
                          setForm((p) => ({
                            ...p,
                            traits: [...p.traits, { label: traitInput.trim(), locked: true }],
                          }));
                          setTraitInput('');
                        }
                      }}
                      className="px-3.5 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-semibold text-[#111318] dark:border-[#27272F] dark:bg-[#111114] dark:text-white shrink-0"
                    >
                      Add
                    </button>
                  </div>

                  {form.traits.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-2">
                      {form.traits.map((t, i) => (
                        <div
                          key={`${t.label}-${i}`}
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-xs ${
                            t.locked
                              ? 'border-[#D94A56]/50 bg-[#D94A56]/10 text-[#C33B47] dark:border-[#D94A56]/60 dark:bg-[#D94A56]/12 dark:text-[#F4A3AA]'
                              : 'border-[#D9E0EC] bg-[#F4F6FB] text-[#3B4252] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#D4D4D8]'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() =>
                              setForm((p) => ({
                                ...p,
                                traits: p.traits.map((item, idx) =>
                                  idx === i ? { ...item, locked: !item.locked } : item
                                ),
                              }))
                            }
                            aria-label={t.locked ? `Unlock ${t.label}` : `Lock ${t.label}`}
                            title={t.locked ? 'Locked immutable trait' : 'Adaptive trait'}
                          >
                            {t.locked ? (
                              <Lock className="w-3 h-3" />
                            ) : (
                              <Unlock className="w-3 h-3 opacity-60" />
                            )}
                          </button>
                          <span>{t.label}</span>
                          <button
                            type="button"
                            onClick={() =>
                              setForm((p) => ({
                                ...p,
                                traits: p.traits.filter((_, idx) => idx !== i),
                              }))
                            }
                            aria-label={`Remove trait ${t.label}`}
                            className="opacity-60 hover:opacity-100"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div>
                  <FieldLabel
                    htmlFor="ms-interest-input"
                    label={`Interests & Aesthetic Fixations (${form.interests.length}/8)`}
                    helpTitle="Interests & Fixations"
                    helpBody="Specific hobbies, cultural niches, and late-night rabbit holes they organically bring up."
                  />
                  <div className="flex gap-2">
                    <input
                      id="ms-interest-input"
                      type="text"
                      value={interestInput}
                      onChange={(e) => setInterestInput(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault();
                          if (interestInput.trim() && form.interests.length < 8) {
                            setForm((p) => ({
                              ...p,
                              interests: [...p.interests, interestInput.trim()],
                            }));
                            setInterestInput('');
                          }
                        }
                      }}
                      placeholder="Type interest + press Enter (e.g. Analog synths, Brutalism)"
                      className={inputClass}
                    />
                    <button
                      type="button"
                      onClick={() => {
                        if (interestInput.trim() && form.interests.length < 8) {
                          setForm((p) => ({
                            ...p,
                            interests: [...p.interests, interestInput.trim()],
                          }));
                          setInterestInput('');
                        }
                      }}
                      className="px-3.5 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-semibold text-[#111318] dark:border-[#27272F] dark:bg-[#111114] dark:text-white shrink-0"
                    >
                      Add
                    </button>
                  </div>
                  {form.interests.length > 0 && (
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      {form.interests.map((item, i) => (
                        <button
                          key={`${item}-${i}`}
                          type="button"
                          onClick={() =>
                            setForm((p) => ({
                              ...p,
                              interests: p.interests.filter((_, idx) => idx !== i),
                            }))
                          }
                          className="px-2.5 py-1 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] text-xs text-[#3B4252] hover:border-[#D94A56] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#D4D4D8]"
                        >
                          {item} ×
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* SECTION 2: Psychology, Mental Health, Vices & Boundaries */}
          {activeSection === 'psychology' && (
            <div className="space-y-5 max-w-4xl">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-[#5F677A] dark:text-[#A1A1AA]">
                  Section 02 · Psychology, Vices &amp; Boundaries
                </span>
                <button
                  type="button"
                  onClick={handleRandomizePsychology}
                  className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-xs font-medium text-[#111318] shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#E4E4EC] dark:shadow-none flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Shuffle className="w-3.5 h-3.5 text-[#D94A56]" />
                  <span>Randomize Section</span>
                </button>
              </div>
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Emotional Wiring &amp; Stress Responses</h3>
                  <HelpTip
                    title="Emotional Wiring"
                    body="Governs how they bond, what quietly sets them off, how they act under burnout, and how they recover."
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-baseline"
                      label="Emotional Baseline"
                      helpTitle="Baseline Emotional Weather"
                      helpBody="How they feel on an ordinary day before anything dramatic happens (e.g., calm, restless, guarded, warm)."
                    />
                    <textarea
                      id="ms-psych-baseline"
                      rows={2}
                      value={psychology.emotionalBaseline}
                      onChange={(e) => setPsychField('emotionalBaseline', e.target.value)}
                      placeholder="e.g. Composed, quietly observant, slightly restless after midnight"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-attachment"
                      label="Attachment Style & Armor"
                      helpTitle="Attachment Style"
                      helpBody="How they handle closeness, reassurance, distance, and lowering their walls."
                    />
                    <textarea
                      id="ms-psych-attachment"
                      rows={2}
                      value={psychology.attachmentStyle}
                      onChange={(e) => setPsychField('attachmentStyle', e.target.value)}
                      placeholder="e.g. Guarded initially, fiercely steady and loyal once trust is earned"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-triggers"
                      label="Emotional Triggers"
                      helpTitle="Triggers"
                      helpBody="Specific behaviors or tones that immediately spike their frustration or defensiveness."
                    />
                    <textarea
                      id="ms-psych-triggers"
                      rows={2}
                      value={psychology.triggers}
                      onChange={(e) => setPsychField('triggers', e.target.value)}
                      placeholder="e.g. Being patronized, fake apologies, dodging direct questions"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-stress"
                      label="Stress & Burnout Response"
                      helpTitle="Under Acute Stress"
                      helpBody="Do they withdraw, get clipped and blunt, overwork, or crack dark jokes when overloaded?"
                    />
                    <textarea
                      id="ms-psych-stress"
                      rows={2}
                      value={psychology.stressResponse}
                      onChange={(e) => setPsychField('stressResponse', e.target.value)}
                      placeholder="e.g. Goes hyper-concise, isolates in work, becomes allergic to small talk"
                      className={textareaClass}
                    />
                  </div>
                </div>

                <div>
                  <FieldLabel
                    htmlFor="ms-psych-coping"
                    label="Grounding & Coping Mechanisms"
                    helpTitle="Coping & Grounding"
                    helpBody="What genuinely resets them and how they prefer someone close to support them on heavy days."
                  />
                  <textarea
                    id="ms-psych-coping"
                    rows={2}
                    value={psychology.copingMechanisms}
                    onChange={(e) => setPsychField('copingMechanisms', e.target.value)}
                    placeholder="e.g. Night drives, cold air, blunt clarity over empty reassurance"
                    className={textareaClass}
                  />
                </div>
              </div>

              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Vices, Obsessions &amp; Hard Boundaries</h3>
                  <HelpTip
                    title="Vices, Loves & Boundaries"
                    body="Flaws, cravings, passions, and walk-away lines prevent sycophantic assistant behavior and make every opinion distinct."
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-vices"
                      label="Vices, Addictions & Guilty Pleasures"
                      helpTitle="Vices & Cravings"
                      helpBody="Habits or indulgences they lean on (black coffee, workaholism, doomscrolling, stubborn pride)."
                    />
                    <textarea
                      id="ms-psych-vices"
                      rows={3}
                      value={psychology.vices}
                      onChange={(e) => setPsychField('vices', e.target.value)}
                      placeholder="e.g. 2 AM double espresso, obsessively re-editing finished work, refusing to sleep on a problem"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-loves"
                      label="Deep Loves & Obsessions"
                      helpTitle="Deep Loves & Obsessions"
                      helpBody="Topics, aesthetics, rituals, and qualities in people that light them up effortlessly."
                    />
                    <textarea
                      id="ms-psych-loves"
                      rows={3}
                      value={psychology.lovesObsessions}
                      onChange={(e) => setPsychField('lovesObsessions', e.target.value)}
                      placeholder="e.g. Unfiltered honesty, analog synths, people who keep promises without announcing them"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-peeves"
                      label="Pet Peeves & Instant Icks"
                      helpTitle="Pet Peeves"
                      helpBody="Everyday habits, phrases, or environments they find immediately irritating."
                    />
                    <textarea
                      id="ms-psych-peeves"
                      rows={3}
                      value={psychology.petPeeves}
                      onChange={(e) => setPsychField('petPeeves', e.target.value)}
                      placeholder="e.g. Forced corporate buzzwords, dry one-word replies, overhead fluorescent lighting"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-psych-boundaries"
                      label="Non-Negotiable Hard Boundaries"
                      helpTitle="Hard Walk-Away Boundaries"
                      helpBody="Lines they enforce immediately without apologizing or softening into compliance."
                    />
                    <textarea
                      id="ms-psych-boundaries"
                      rows={3}
                      value={psychology.hardBoundaries}
                      onChange={(e) => setPsychField('hardBoundaries', e.target.value)}
                      placeholder="e.g. Calculated dishonesty, violating private confidence, emotional manipulation"
                      className={textareaClass}
                    />
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* SECTION 3: Voice, Texting Cadence & System Prompt */}
          {activeSection === 'voice' && (
            <div className="space-y-5 max-w-4xl">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-[#5F677A] dark:text-[#A1A1AA]">
                  Section 03 · Voice, Cadence &amp; System Prompt
                </span>
                <button
                  type="button"
                  onClick={handleRandomizeCadence}
                  className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-white hover:border-[#D94A56] text-xs font-medium text-[#111318] shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:text-[#E4E4EC] dark:shadow-none flex items-center gap-1.5 whitespace-nowrap shrink-0"
                >
                  <Shuffle className="w-3.5 h-3.5 text-[#D94A56]" />
                  <span>Randomize Section</span>
                </button>
              </div>
              <VoiceAuditionSelector
                selectedVoice={form.voiceName}
                onSelectVoice={(v) => setForm((p) => ({ ...p, voiceName: v }))}
                vocalDelivery={form.vocalDelivery || form.voiceStyle}
                onChangeVocalDelivery={(delivery) =>
                  setForm((p) => ({ ...p, vocalDelivery: delivery, voiceStyle: delivery }))
                }
                spokenLanguage={form.voiceLanguage}
                onChangeSpokenLanguage={(lang) => setForm((p) => ({ ...p, voiceLanguage: lang }))}
              />

              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Texting Mechanics &amp; Cadence</h3>
                  <HelpTip
                    title="Texting Cadence Rules"
                    body="Controls typography, punctuation, slang, message length, and emoji restraint injected directly into every turn."
                  />
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-cap"
                      label="Capitalization"
                      helpTitle="Capitalization Style"
                      helpBody="Shapes how casual or structured their raw message casing feels."
                    />
                    <select
                      id="ms-cad-cap"
                      value={cadence.capitalization}
                      onChange={(e) =>
                        setCadenceField('capitalization', e.target.value as TextCapitalizationStyle)
                      }
                      className={inputClass}
                    >
                      {CAP_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-punct"
                      label="Punctuation"
                      helpTitle="Punctuation Rhythm"
                      helpBody="Controls dashes, ellipses, trailing thoughts, or sharp full stops."
                    />
                    <select
                      id="ms-cad-punct"
                      value={cadence.punctuation}
                      onChange={(e) =>
                        setCadenceField('punctuation', e.target.value as TextPunctuationStyle)
                      }
                      className={inputClass}
                    >
                      {PUNCT_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-slang"
                      label="Slang Level"
                      helpTitle="Slang Restraint"
                      helpBody="Sets how formal or colloquial their daily vocabulary sounds."
                    />
                    <select
                      id="ms-cad-slang"
                      value={cadence.slangLevel}
                      onChange={(e) =>
                        setCadenceField('slangLevel', e.target.value as TextSlangLevel)
                      }
                      className={inputClass}
                    >
                      {SLANG_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-len"
                      label="Message Length"
                      helpTitle="Default Text Length"
                      helpBody="Short rapid-fire bursts vs. balanced texting vs. multi-sentence deep dives."
                    />
                    <select
                      id="ms-cad-len"
                      value={cadence.messageLength}
                      onChange={(e) =>
                        setCadenceField('messageLength', e.target.value as TextLengthPreference)
                      }
                      className={inputClass}
                    >
                      {LENGTH_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-emoji"
                      label="Emoji Restraint"
                      helpTitle="Emoji Restraint"
                      helpBody="Prevents generic AI emoji spam—keep at Never or Rare for grounded adult realism."
                    />
                    <select
                      id="ms-cad-emoji"
                      value={cadence.emojiRestraint}
                      onChange={(e) =>
                        setCadenceField('emojiRestraint', e.target.value as EmojiRestraintLevel)
                      }
                      className={inputClass}
                    >
                      {EMOJI_OPTIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-dynamism"
                      label={`Creativity / Dynamism (${form.dynamism.toFixed(2)})`}
                      helpTitle="Dynamism / Temperature"
                      helpBody="Lower values keep cadence tight and predictable; higher values unlock sharper spontaneity."
                    />
                    <input
                      id="ms-dynamism"
                      type="range"
                      min={0.2}
                      max={1}
                      step={0.05}
                      value={form.dynamism}
                      onChange={(e) =>
                        setForm((p) => ({ ...p, dynamism: parseFloat(e.target.value) }))
                      }
                      className="w-full h-10 accent-[#D94A56] cursor-pointer"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-humor"
                      label="Humor Style"
                      helpTitle="Humor & Teasing"
                      helpBody="Dry deadpan, dark irony, affectionate roasts, or playful sarcasm."
                    />
                    <input
                      id="ms-cad-humor"
                      type="text"
                      value={cadence.humorStyle}
                      onChange={(e) => setCadenceField('humorStyle', e.target.value)}
                      placeholder="e.g. Dry deadpan observations"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-react"
                      label="Emotional Reactivity"
                      helpTitle="Emotional Reactivity"
                      helpBody="Slow-burn composure vs. quick flash reactions when excited or annoyed."
                    />
                    <input
                      id="ms-cad-react"
                      type="text"
                      value={cadence.emotionalReactivity}
                      onChange={(e) => setCadenceField('emotionalReactivity', e.target.value)}
                      placeholder="e.g. Measured on surface, intense when pushed"
                      className={inputClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-cad-mannerisms"
                      label="Signature Mannerisms"
                      helpTitle="Signature Quirks"
                      helpBody="Recurring habits, openings, or attention cues unique to this Soul."
                    />
                    <input
                      id="ms-cad-mannerisms"
                      type="text"
                      value={cadence.signatureMannerisms}
                      onChange={(e) => setCadenceField('signatureMannerisms', e.target.value)}
                      placeholder="e.g. Opens mid-thought, skips empty small talk"
                      className={inputClass}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-greeting"
                      label="Opening Message / Greeting"
                      helpTitle="First Message"
                      helpBody="Sent automatically as the very first message when a new chat opens. Zero asterisks or roleplay."
                    />
                    <textarea
                      id="ms-greeting"
                      rows={2}
                      value={form.greeting}
                      onChange={(e) => setForm((p) => ({ ...p, greeting: e.target.value }))}
                      placeholder="e.g. tell me you actually slept before 2am last night"
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-example"
                      label="Example Message (Few-Shot Voice Anchor)"
                      helpTitle="Example Cadence Message"
                      helpBody="Gives Gemini a concrete rhythmic example of how their real texts look."
                    />
                    <textarea
                      id="ms-example"
                      rows={2}
                      value={form.exampleMessage}
                      onChange={(e) => setForm((p) => ({ ...p, exampleMessage: e.target.value }))}
                      placeholder="e.g. send me the rough draft before you talk yourself out of it"
                      className={textareaClass}
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-directive"
                      label="Response Directive"
                      helpTitle="Response Directive"
                      helpBody="Persistent conversational rule enforced alongside their voice."
                    />
                    <textarea
                      id="ms-directive"
                      rows={2}
                      value={form.responseDirective}
                      onChange={(e) => setForm((p) => ({ ...p, responseDirective: e.target.value }))}
                      placeholder="e.g. Challenge weak logic honestly without turning preachy."
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-authors-note"
                      label="Author's Note (High-Priority Live Steering)"
                      helpTitle="Author's Note"
                      helpBody="Injected near the end of the prompt with high priority to steer current scene tone or pacing."
                    />
                    <textarea
                      id="ms-authors-note"
                      rows={2}
                      value={form.authorsNote}
                      onChange={(e) => setForm((p) => ({ ...p, authorsNote: e.target.value }))}
                      placeholder="e.g. Keep tonight grounded and slightly teasing."
                      className={textareaClass}
                    />
                  </div>
                </div>
              </div>

              {/* Raw System Instruction Editor */}
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5">
                    <label htmlFor="ms-sys-prompt" className="text-sm font-semibold text-[#111318] dark:text-white">
                      Raw System Instruction
                    </label>
                    <HelpTip
                      title="Raw System Instruction"
                      body="Master behavioral prompt injected before every chat turn. Auto-Assemble generates a cohesive blueprint from Sections 1-3 that you can edit freely."
                    />
                  </div>

                  <div className="flex items-center gap-3">
                    <span className="text-[11px] font-mono tabular-nums text-[#5F677A] dark:text-[#A1A1AA]">
                      {sysCharCount.toLocaleString()} chars · ~{sysTokenCount.toLocaleString()} tokens
                    </span>
                    <button
                      type="button"
                      onClick={handleAutoAssembleSystemPrompt}
                      className="px-2.5 py-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-[11px] font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#111114] dark:text-[#E4E4EC] flex items-center gap-1.5 whitespace-nowrap"
                    >
                      <Wand2 className="w-3.5 h-3.5 text-[#D94A56]" />
                      <span>Assemble from Profile</span>
                    </button>
                  </div>
                </div>

                <textarea
                  id="ms-sys-prompt"
                  rows={8}
                  value={form.systemPromptOverride}
                  onChange={(e) =>
                    setForm((p) => ({ ...p, systemPromptOverride: e.target.value }))
                  }
                  placeholder="Write or assemble the full behavioral system instruction..."
                  className={`${textareaClass} font-mono text-xs`}
                />
              </div>
            </div>
          )}

          {/* SECTION 4: Visuals (Static Profile Picture & Appearance) */}
          {activeSection === 'visuals' && (
            <div className="space-y-5 max-w-4xl">
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-[#5F677A] dark:text-[#A1A1AA]">
                  Section 04 · Visuals &amp; Profile Picture
                </span>
              </div>
              {/* Portrait & Appearance */}
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-sm font-semibold text-[#111318] dark:text-white">Profile Picture &amp; Appearance</h3>
                  <HelpTip
                    title="Profile Portrait"
                    body="Displayed in the chat header, roster cards, and notifications."
                  />
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                  <div className="h-20 w-20 rounded-2xl overflow-hidden border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#27272F] dark:bg-[#09090B] shrink-0">
                    {form.avatarUrl || form.avatarConfig?.portraitUrl ? (
                      <img
                        src={form.avatarConfig?.portraitUrl || form.avatarUrl}
                        alt={form.name || 'Soul'}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="h-full w-full flex items-center justify-center text-xl font-bold text-[#D94A56]">
                        {(form.name || 'S').slice(0, 2).toUpperCase()}
                      </div>
                    )}
                  </div>
                  <div className="flex-1 space-y-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <label className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#111114] dark:text-[#E4E4EC] cursor-pointer">
                        {uploadingPortrait ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Upload className="w-3.5 h-3.5" />
                        )}
                        <span>{uploadingPortrait ? 'Processing…' : 'Upload Portrait'}</span>
                        <input
                          type="file"
                          accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                          onChange={handleImageUpload}
                          className="hidden"
                        />
                      </label>
                      {form.avatarUrl && (
                        <button
                          type="button"
                          onClick={() =>
                            setForm((p) => ({
                              ...p,
                              avatarUrl: '',
                              avatarConfig: { ...p.avatarConfig, portraitUrl: undefined },
                            }))
                          }
                          className="text-xs text-[#5F677A] dark:text-[#71717A] hover:text-[#D94A56]"
                        >
                          Clear Portrait
                        </button>
                      )}
                    </div>
                    <input
                      type="url"
                      value={form.avatarUrl.startsWith('data:') ? '' : form.avatarUrl}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          avatarUrl: e.target.value,
                          avatarConfig: {
                            ...p.avatarConfig,
                            portraitUrl: e.target.value.trim() || undefined,
                          },
                        }))
                      }
                      placeholder="Or paste portrait image URL"
                      aria-label="Portrait image URL"
                      className={inputClass}
                    />
                  </div>
                </div>

                <div>
                  <FieldLabel
                    htmlFor="ms-appearance"
                    label="Physical Appearance & Aesthetic Notes"
                    helpTitle="Appearance Description"
                    helpBody="Guides visual consistency across diaries and narrative callbacks."
                  />
                  <textarea
                    id="ms-appearance"
                    rows={3}
                    value={form.appearance}
                    onChange={(e) => setForm((p) => ({ ...p, appearance: e.target.value }))}
                    placeholder="e.g. Charcoal knit sweater, silver rings, dark rings under tired eyes, messy espresso-dark hair"
                    className={textareaClass}
                  />

                  <button
                    type="button"
                    onClick={handleExportCard}
                    className="px-4 py-2 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-semibold text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#E4E4EC] flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-4 h-4" />
                    Export .soul.json
                  </button>
                  <button
                    type="button"
                    onClick={handleExportPngCard}
                    className="px-4 py-2 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-semibold text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#E4E4EC] flex items-center gap-2 whitespace-nowrap shrink-0"
                  >
                    <Download className="w-4 h-4" />
                    Export PNG Card
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* SECTION 5: Autonomy, Memory Seeds & Workspace Permissions */}
          {activeSection === 'autonomy' && (
            <div className="space-y-5 max-w-4xl">
              {/* Autonomous Outreach & Quiet Hours */}
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-[#111318] dark:text-white flex items-center gap-1.5">
                      <label htmlFor="ms-act-on-own" className="cursor-pointer">
                        Autonomous Outreach (Unprompted Check-Ins)
                      </label>
                      <HelpTip
                        title="Autonomous Outreach"
                        body="Lets this Soul text or check in proactively outside Quiet Hours based on recent context and calendar events."
                      />
                    </div>
                    <p className="text-xs text-[#5F677A] dark:text-[#71717A] mt-0.5">
                      Allows {form.name || 'this Soul'} to initiate follow-ups outside quiet hours.
                    </p>
                  </div>
                  <input
                    id="ms-act-on-own"
                    type="checkbox"
                    checked={form.proactive.actOnItsOwn}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        proactive: { ...p.proactive, actOnItsOwn: e.target.checked },
                      }))
                    }
                    className="h-5 w-5 accent-[#D94A56] cursor-pointer"
                  />
                </div>

                {/* Auto-Track & Prune Goals/Events Toggle */}
                <div className="pt-3 border-t border-[#E1E6F0] dark:border-[#27272F] flex items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-[#111318] dark:text-white flex items-center gap-1.5">
                      <label htmlFor="ms-auto-track-prune" className="cursor-pointer">
                        Auto-Track &amp; Prune Goals/Events
                      </label>
                      <HelpTip
                        title="Auto-Track & Prune"
                        body="Silently extracts new facts, commitments, and reminders after each turn and automatically clears achieved goals, resolved threads, and completed events."
                      />
                    </div>
                    <p className="text-xs text-[#5F677A] dark:text-[#71717A] mt-0.5">
                      Keeps shared notes, Mind Map goals, and local events self-cleaning in the background.
                    </p>
                  </div>
                  <input
                    id="ms-auto-track-prune"
                    type="checkbox"
                    checked={form.proactive.autoTrackPrune !== false}
                    onChange={(e) =>
                      setForm((p) => ({
                        ...p,
                        proactive: { ...p.proactive, autoTrackPrune: e.target.checked },
                      }))
                    }
                    className="h-5 w-5 accent-[#D94A56] cursor-pointer"
                  />
                </div>

                {/* Voice Notes Toggle & Segmented Frequency Selector */}
                <div className="pt-3 border-t border-[#E1E6F0] dark:border-[#27272F] space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="text-sm font-semibold text-[#111318] dark:text-white flex items-center gap-1.5">
                        <label htmlFor="ms-allow-voice-notes" className="cursor-pointer">
                          Allow Voice Notes
                        </label>
                        <HelpTip
                          title="Autonomous Voice Notes"
                          body="Lets this Soul send WhatsApp-style spoken voice notes organically on warm, greeting, teasing, or late-night replies. Explicit user requests always work in 1-on-1 chats."
                        />
                      </div>
                      <p className="text-xs text-[#5F677A] dark:text-[#71717A] mt-0.5">
                        Synthesizes spoken audio clips using {form.voiceName || 'the configured voice'}.
                      </p>
                    </div>
                    <input
                      id="ms-allow-voice-notes"
                      type="checkbox"
                      checked={form.proactive.allowVoiceNotes}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          proactive: {
                            ...p.proactive,
                            allowVoiceNotes: e.target.checked,
                            voiceNoteFrequency: p.proactive.voiceNoteFrequency || 'occasional',
                          },
                        }))
                      }
                      className="h-5 w-5 accent-[#D94A56] cursor-pointer"
                    />
                  </div>

                  {form.proactive.allowVoiceNotes && (
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
                          Voice Note Frequency
                        </span>
                        <span className="text-[11px] text-[#5F677A] dark:text-[#8E8E9E] tabular-nums">
                          {form.proactive.voiceNoteFrequency === 'off'
                            ? 'Manual requests only'
                            : form.proactive.voiceNoteFrequency === 'rare'
                              ? '~10% of warm replies'
                              : form.proactive.voiceNoteFrequency === 'frequent'
                                ? '~45% of warm replies'
                                : '~25% of warm replies'}
                        </span>
                      </div>
                      <div
                        role="radiogroup"
                        aria-label="Voice Note Frequency"
                        className="grid grid-cols-4 gap-1.5 rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] dark:border-[#27272F] dark:bg-[#09090B] p-1"
                      >
                        {(
                          [
                            ['off', 'Off'],
                            ['rare', 'Rare'],
                            ['occasional', 'Occasional'],
                            ['frequent', 'Frequent'],
                          ] as const
                        ).map(([value, label]) => {
                          const active =
                            (form.proactive.voiceNoteFrequency || 'occasional') === value;
                          return (
                            <button
                              key={value}
                              type="button"
                              role="radio"
                              aria-checked={active}
                              onClick={() =>
                                setForm((p) => ({
                                  ...p,
                                  proactive: { ...p.proactive, voiceNoteFrequency: value },
                                }))
                              }
                              className={`min-h-[36px] rounded-lg text-xs font-medium transition-colors whitespace-nowrap shrink-0 ${
                                active
                                  ? 'bg-[#D94A56] text-white shadow-sm'
                                  : 'text-[#5F677A] hover:text-[#111318] hover:bg-white dark:text-[#A1A1AA] dark:hover:text-white dark:hover:bg-white/5'
                              }`}
                            >
                              {label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                  <div>
                    <FieldLabel
                      htmlFor="ms-proactive-dir"
                      label="Proactive Outreach Directive"
                      helpTitle="Outreach Directive"
                      helpBody="Shapes what they check in about when initiating an unprompted message."
                    />
                    <textarea
                      id="ms-proactive-dir"
                      rows={3}
                      value={form.proactive.outreachDirective ?? form.proactive.directive}
                      onChange={(e) => {
                        const val = e.target.value;
                        setForm((p) => ({
                          ...p,
                          proactive: {
                            ...p.proactive,
                            directive: val,
                            outreachDirective: val,
                          },
                        }));
                      }}
                      placeholder="e.g. Between 08:00-10:00 check in on sleep/breakfast; afternoon mention unread urgent emails; if no reply for 60+ minutes send goodnight."
                      className={textareaClass}
                    />
                  </div>

                  <div>
                    <FieldLabel
                      htmlFor="ms-proactive-freq"
                      label="Check-In Frequency"
                      helpTitle="Check-In Interval"
                      helpBody="How frequently background outreach checks run when enabled."
                    />
                    <select
                      id="ms-proactive-freq"
                      value={form.proactive.frequencyMinutes}
                      onChange={(e) =>
                        setForm((p) => ({
                          ...p,
                          proactive: {
                            ...p.proactive,
                            frequencyMinutes: Number(e.target.value),
                          },
                        }))
                      }
                      className={inputClass}
                    >
                      <option value={0}>Manual / On-demand only</option>
                      <option value={1}>Every 1 minute (Live testing)</option>
                      <option value={15}>Every 15 minutes</option>
                      <option value={30}>Every 30 minutes</option>
                      <option value={60}>Every 1 hour</option>
                      <option value={180}>Every 3 hours</option>
                      <option value={360}>Every 6 hours</option>
                      <option value={1440}>Daily (24 hours)</option>
                    </select>
                  </div>
                </div>

                <div className="pt-1 space-y-2.5">
                  <div className="flex items-center gap-2 text-xs font-semibold text-[#111318] dark:text-[#E4E4EC]">
                    <Clock className="w-4 h-4 text-[#D94A56]" />
                    <span>Quiet Hours &amp; Circadian Sleep Window</span>
                    <HelpTip
                      title="Quiet Hours & Sleep Window"
                      body="Blocks unprompted pings during Quiet Hours and informs the Soul's local time-of-day awareness."
                    />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                    <label className="space-y-1">
                      <span className="text-[#5F677A] dark:text-[#A1A1AA]">Quiet Starts</span>
                      <input
                        type="time"
                        value={form.proactive.quietStart}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            proactive: { ...p.proactive, quietStart: e.target.value },
                          }))
                        }
                        className={inputClass}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[#5F677A] dark:text-[#A1A1AA]">Quiet Ends</span>
                      <input
                        type="time"
                        value={form.proactive.quietEnd}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            proactive: { ...p.proactive, quietEnd: e.target.value },
                          }))
                        }
                        className={inputClass}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[#5F677A] dark:text-[#A1A1AA]">Soul Sleeps</span>
                      <input
                        type="time"
                        value={form.proactive.sleepStart}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            proactive: { ...p.proactive, sleepStart: e.target.value },
                          }))
                        }
                        className={inputClass}
                      />
                    </label>
                    <label className="space-y-1">
                      <span className="text-[#5F677A] dark:text-[#A1A1AA]">Soul Wakes</span>
                      <input
                        type="time"
                        value={form.proactive.wakeTime}
                        onChange={(e) =>
                          setForm((p) => ({
                            ...p,
                            proactive: { ...p.proactive, wakeTime: e.target.value },
                          }))
                        }
                        className={inputClass}
                      />
                    </label>
                  </div>
                </div>
              </div>

              {/* Cumulative Mind Map Seeds */}
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Network className="w-4 h-4 text-[#D94A56]" />
                    <h3 className="text-sm font-semibold text-[#111318] dark:text-white">
                      Initial Cumulative Mind Map Anchor Nodes
                    </h3>
                    <HelpTip
                      title="Cumulative Mind Map"
                      body="Saved directly to public.mind_maps alongside the Soul. Future memory consolidation evolves these 6 live layers."
                    />
                  </div>
                  <button
                    type="button"
                    onClick={handleRandomizeMindMap}
                    className="px-3 py-1.5 rounded-lg border border-[#D9E0EC] bg-[#F4F6FB] hover:border-[#D94A56] text-xs font-medium text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#E4E4EC] flex items-center gap-1.5 whitespace-nowrap shrink-0"
                  >
                    <Shuffle className="w-3.5 h-3.5 text-[#D94A56]" />
                    <span>Randomize Section</span>
                  </button>
                </div>
                <MindMapSeedsEditor
                  mindMap={form.mindMap}
                  onChange={(next) => setForm((p) => ({ ...p, mindMap: next }))}
                />
              </div>

              {/* Per-Soul Workspace Permissions */}
              <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 sm:p-5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-[#D94A56]" />
                    <h3 className="text-sm font-semibold text-[#111318] dark:text-white">
                      Per-Soul Workspace &amp; Personal Context Permissions
                    </h3>
                  </div>
                  <HelpTip
                    title="Per-Soul Access Matrix"
                    body="Choose Off, Read Context, or Read & Propose Actions per connector. Every proposed action still requires explicit confirmation."
                  />
                </div>
                <PermissionsMatrixPanel
                  soulName={form.name || 'New Soul'}
                  permissions={{
                    ...DEFAULT_SOUL_PERMISSIONS,
                    ...(form.permissions || {}),
                  }}
                  onChange={(key, level) =>
                    setForm((p) => ({
                      ...p,
                      permissions: {
                        ...DEFAULT_SOUL_PERMISSIONS,
                        ...(p.permissions || {}),
                        [key]: level,
                      },
                    }))
                  }
                  onInspectRawContext={
                    onInspectRawContext
                      ? () =>
                          onInspectRawContext({
                            ...form,
                            id: existingSoul?.id || 'draft-soul',
                            createdAt: existingSoul?.createdAt || Date.now(),
                            updatedAt: Date.now(),
                          })
                      : undefined
                  }
                />
              </div>

              {existingSoul && onDelete && (
                <div className="flex justify-end pt-1">
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteOpen(true)}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-rose-200 text-xs font-medium text-rose-700 hover:bg-rose-50 dark:border-red-500/30 dark:text-red-400 dark:hover:bg-red-500/10"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete {existingSoul.name}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Inline Generate from Prompt Dialog */}
      {forgeOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Generate Soul from Prompt"
          className="fixed inset-0 z-50 pt-safe bg-slate-900/45 dark:bg-black/80 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
        >
          <div className="w-full sm:max-w-4xl max-h-full sm:max-h-[92dvh] rounded-t-3xl sm:rounded-3xl bg-[#F7F9FC] border border-[#E1E6F0] text-[#111318] dark:bg-[#09090B] dark:border-[#27272F] dark:text-[#F4F4F5] flex flex-col overflow-hidden shadow-2xl">
            <div className="px-5 py-3.5 border-b border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#111114] flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-2 min-w-0">
                <Flame className="w-4 h-4 text-[#D94A56] shrink-0" />
                <h3 className="font-display text-base font-semibold text-[#111318] dark:text-white truncate">
                  Generate Soul from Prompt
                </h3>
              </div>
              <button
                type="button"
                onClick={() => {
                  forgeAbortRef.current?.abort();
                  setForgeOpen(false);
                }}
                aria-label="Close prompt generator"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg border border-[#D9E0EC] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:text-[#A1A1AA] dark:hover:text-white shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-5">
              {forgeError && (
                <div
                  role="alert"
                  className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-2.5 text-xs text-rose-700 dark:border-red-600/60 dark:bg-red-950/60 dark:text-red-200 flex items-center justify-between gap-2"
                >
                  <span>{forgeError}</span>
                  <button
                    type="button"
                    onClick={() => setForgeError(null)}
                    className="text-rose-700 hover:text-rose-900 dark:text-red-300 dark:hover:text-white font-bold px-1"
                  >
                    ×
                  </button>
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                <div className="lg:col-span-7 space-y-4">
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="manual-forge-concept" className="text-xs font-semibold text-[#111318] dark:text-white">
                        Describe Your Soul Concept
                      </label>
                      <span className="text-[11px] font-mono tabular-nums text-[#5F677A] dark:text-[#71717A]">
                        {forgeConcept.length.toLocaleString()} chars
                      </span>
                    </div>
                    {forgePresetId && (
                      <div className="rounded-lg border border-[#D94A56]/30 bg-[#D94A56]/10 px-3 py-1.5 text-[11px] text-[#C33B47] dark:text-[#F4A3AA] flex items-center justify-between gap-2">
                        <span>Starter prompt loaded — edit freely before generating.</span>
                        <button
                          type="button"
                          onClick={() => {
                            setForgePresetId(null);
                            setForgeConcept('');
                          }}
                          className="text-[#111318]/80 hover:text-[#111318] dark:text-white/80 dark:hover:text-white underline shrink-0"
                        >
                          Clear
                        </button>
                      </div>
                    )}
                    <textarea
                      id="manual-forge-concept"
                      rows={7}
                      value={forgeConcept}
                      onChange={(e) => setForgeConcept(e.target.value)}
                      placeholder="Describe their voice, psychology, vices, cadence, and relationship dynamic with you..."
                      className={textareaClass}
                    />
                  </div>

                  <div className="rounded-2xl border border-[#E1E6F0] bg-white shadow-xs dark:border-[#27272F] dark:bg-[#18181B] dark:shadow-none p-4 space-y-3.5">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#111318] dark:text-white">
                      <Sliders className="w-4 h-4 text-[#D94A56]" />
                      <span>Generation Calibration</span>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <button
                        type="button"
                        onClick={() => setForgeRealism('grounded')}
                        className={`p-2.5 rounded-xl border text-left transition-colors ${
                          forgeRealism === 'grounded'
                            ? 'border-[#D94A56] bg-[#D94A56]/10 text-[#111318] dark:bg-[#D94A56]/12 dark:text-white'
                            : 'border-[#D9E0EC] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white'
                        }`}
                      >
                        <div className="text-xs font-semibold">Grounded</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#71717A] mt-0.5">
                          Lived-in flaws &amp; subtle subtext
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => setForgeRealism('heightened')}
                        className={`p-2.5 rounded-xl border text-left transition-colors ${
                          forgeRealism === 'heightened'
                            ? 'border-[#D94A56] bg-[#D94A56]/10 text-[#111318] dark:bg-[#D94A56]/12 dark:text-white'
                            : 'border-[#D9E0EC] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white'
                        }`}
                      >
                        <div className="text-xs font-semibold">Heightened</div>
                        <div className="text-[11px] text-[#5F677A] dark:text-[#71717A] mt-0.5">
                          Sharper tension &amp; bold contrast
                        </div>
                      </button>
                    </div>

                    <label className="block space-y-1">
                      <div className="flex justify-between text-xs text-[#3B4252] dark:text-[#E4E4EC]">
                        <span>Dynamism</span>
                        <span className="font-mono tabular-nums text-[#111318] dark:text-white">
                          {forgeDynamism.toFixed(2)}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.2}
                        max={1}
                        step={0.05}
                        value={forgeDynamism}
                        onChange={(e) => setForgeDynamism(parseFloat(e.target.value))}
                        className="w-full accent-[#D94A56] cursor-pointer"
                      />
                    </label>

                    <div className="space-y-2">
                      <label htmlFor="manual-forge-dynamic" className="block text-xs font-medium text-[#111318] dark:text-[#E4E4EC]">
                        Dynamic With User
                      </label>
                      <input
                        id="manual-forge-dynamic"
                        type="text"
                        value={forgeDynamic}
                        onChange={(e) => setForgeDynamic(e.target.value)}
                        placeholder="Optional: e.g. Unfiltered creative co-pilot"
                        className={inputClass}
                      />
                      <div className="flex flex-wrap gap-1.5">
                        {FORGE_DYNAMIC_PRESETS.map((dyn) => (
                          <button
                            key={dyn}
                            type="button"
                            onClick={() => setForgeDynamic(dyn)}
                            className={`px-2.5 py-1 rounded-lg border text-[11px] transition-colors ${
                              forgeDynamic === dyn
                                ? 'border-[#D94A56] bg-[#D94A56]/12 text-[#C33B47] dark:bg-[#D94A56]/15 dark:text-[#F4A3AA]'
                                : 'border-[#D9E0EC] bg-[#F4F6FB] text-[#5F677A] hover:text-[#111318] dark:border-[#27272F] dark:bg-[#09090B] dark:text-[#A1A1AA] dark:hover:text-white'
                            }`}
                          >
                            {dyn}
                          </button>
                        ))}
                      </div>
                    </div>

                    <div className="flex items-center justify-between pt-2 border-t border-[#E1E6F0] dark:border-[#27272F]">
                      <label htmlFor="manual-forge-seed" className="text-xs font-medium text-[#111318] dark:text-[#E4E4EC] cursor-pointer">
                        Auto-Seed 6-Layer Mind Map
                      </label>
                      <input
                        id="manual-forge-seed"
                        type="checkbox"
                        checked={forgeSeedMap}
                        onChange={(e) => setForgeSeedMap(e.target.checked)}
                        className="h-4 w-4 accent-[#D94A56] cursor-pointer"
                      />
                    </div>
                  </div>
                </div>

                <div className="lg:col-span-5 space-y-2.5">
                  <div className="text-xs font-semibold text-[#111318] dark:text-white flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#D94A56]" />
                    <span>Starter Concept Prompts</span>
                  </div>
                  <div className="space-y-2">
                    {PROMPT_FORGE_PRESETS.map((preset) => (
                      <button
                        key={preset.id}
                        type="button"
                        onClick={() => handleLoadForgePreset(preset)}
                        className={`w-full text-left rounded-xl border p-3 transition-colors ${
                          forgePresetId === preset.id
                            ? 'border-[#D94A56] bg-[#D94A56]/10'
                            : 'border-[#E1E6F0] bg-white hover:border-[#C5CFDF] dark:border-[#27272F] dark:bg-[#18181B] dark:hover:border-[#3F3F46]'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-[#111318] dark:text-white truncate">
                            {preset.title}
                          </span>
                          <span className="text-[10px] font-mono text-[#D94A56] shrink-0">
                            {preset.suggestedVoice}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#5F677A] dark:text-[#A1A1AA] mt-1 leading-snug line-clamp-2">
                          {preset.subtitle}
                        </p>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#E1E6F0] bg-white dark:border-[#27272F] dark:bg-[#111114] flex flex-wrap items-center justify-between gap-3 shrink-0">
              {forgeRetry ? (
                <span className="text-xs text-amber-700 dark:text-amber-400">
                  {forgeRetry.reason} — retrying (attempt {forgeRetry.attempt})…
                </span>
              ) : (
                <span className="text-xs text-[#5F677A] dark:text-[#71717A]">
                  Populates all 5 sections in Manual Studio for direct editing.
                </span>
              )}
              <div className="flex items-center gap-2 ml-auto">
                <button
                  type="button"
                  onClick={() => {
                    forgeAbortRef.current?.abort();
                    setForgeOpen(false);
                  }}
                  className="min-h-[38px] px-3.5 rounded-lg border border-[#D9E0EC] text-xs font-medium text-[#3B4252] hover:border-[#D94A56] dark:border-[#27272F] dark:text-[#D4D4D8]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => void handleForgeFromPrompt()}
                  disabled={!forgeConcept.trim() || isForging}
                  className="min-h-[38px] px-4 rounded-lg bg-[#D94A56] hover:bg-[#C33B47] dark:hover:bg-[#e15b67] text-xs font-semibold text-white flex items-center gap-2 disabled:opacity-40 whitespace-nowrap"
                >
                  {isForging ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Flame className="w-4 h-4" />
                  )}
                  <span>{isForging ? 'Generating…' : 'Populate Studio'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {existingSoul && onDelete && (
        <ConfirmModal
          open={confirmDeleteOpen}
          title={`Delete ${existingSoul.name}?`}
          description="This permanently deletes this Soul, its chat thread, memories, diary entries, and lorebook entries."
          confirmLabel="Delete Soul"
          tone="danger"
          onCancel={() => setConfirmDeleteOpen(false)}
          onConfirm={() => {
            setConfirmDeleteOpen(false);
            onDelete(existingSoul.id);
            onCancel();
          }}
        />
      )}
    </form>
  );
};
