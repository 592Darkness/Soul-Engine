import React, { Suspense, lazy, useRef, useState } from 'react';
import {
  AudioLines,
  Camera,
  Check,
  ChevronDown,
  ChevronRight,
  ImagePlus,
  Loader2,
  Mic,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Upload,
  Volume2,
  Wand2,
} from 'lucide-react';
import type { JournalEntry, MemoryItem, Soul, UserPersona, VoiceName } from '../types/soul';
import { uploadOrCompressPortrait } from '../utils/assetUpload';
import {
  createEmptySoulDraft,
  normalizeSoulDraft,
  type SoulDraft,
} from '../utils/soulCreationEngine';
import { analyzeVoiceCloneSample, synthesizeSoulVoice } from '../services/geminiClient';
import { DarkSuspenseFallback } from './DarkSuspenseFallback';
import { HelpTip } from './HelpTip';
import { VoiceAuditionSelector } from './soulStudio/VoiceAuditionSelector';
import { VoiceNotePlayer } from './VoiceNotePlayer';

const ManualSoulEditor = lazy(() =>
  import('./soulStudio/ManualSoulEditor').then((m) => ({ default: m.ManualSoulEditor }))
);

export type SoulStudioSubTab = 'editor' | 'portrait' | 'voice';

export interface SoulStudioViewProps {
  souls: Soul[];
  activeSoul: Soul | null;
  journals: JournalEntry[];
  memories: MemoryItem[];
  personas?: UserPersona[];
  activePersona?: UserPersona;
  initialSubTab?: SoulStudioSubTab;
  onSelectSoul: (soulId: string) => void;
  onSaveSoul: (soul: Omit<Soul, 'id' | 'createdAt' | 'updatedAt'> & { id?: string }) => void;
  onDeleteSoul?: (soulId: string) => void;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onInspectRawContext?: (draftSoul: Soul) => void;
  onOpenVoiceCall?: () => void;
  onSwitchToChat: () => void;
}

export const SoulStudioView: React.FC<SoulStudioViewProps> = ({
  souls,
  activeSoul,
  journals,
  memories,
  personas,
  activePersona,
  initialSubTab = 'editor',
  onSelectSoul,
  onSaveSoul,
  onDeleteSoul,
  onUpdateSoulPatch,
  onInspectRawContext,
  onOpenVoiceCall,
  onSwitchToChat,
}) => {
  const [subTab, setSubTab] = useState<SoulStudioSubTab>(initialSubTab);
  const [isCreatingNew, setIsCreatingNew] = useState(false);

  // Selected Soul for tuning
  const selectedSoul = isCreatingNew ? null : activeSoul || souls[0] || null;

  // Portrait upload state
  const portraitFileRef = useRef<HTMLInputElement | null>(null);
  const [uploadingPortrait, setUploadingPortrait] = useState(false);
  const [portraitError, setPortraitError] = useState<string | null>(null);

  // Voice Lab state
  const [sampleSentence, setSampleSentence] = useState(
    `Hey, just leaving you a quick voice note—how is your day holding up so far?`
  );
  const [sampleNotes, setSampleNotes] = useState('');
  const [isAnalyzingVoice, setIsAnalyzingVoice] = useState(false);
  const [isSynthesizingVoice, setIsSynthesizingVoice] = useState(false);
  const [previewAudioUrl, setPreviewAudioUrl] = useState<string | null>(null);
  const [voiceStatusMsg, setVoiceStatusMsg] = useState<string | null>(null);
  const voiceFileRef = useRef<HTMLInputElement | null>(null);

  const handleStartNewSoul = () => {
    setIsCreatingNew(true);
    setSubTab('editor');
  };

  const handleSelectExisting = (soulId: string) => {
    setIsCreatingNew(false);
    onSelectSoul(soulId);
  };

  const handleUploadPortrait = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedSoul) return;
    e.target.value = '';
    setPortraitError(null);
    setUploadingPortrait(true);
    try {
      const result = await uploadOrCompressPortrait(file, { soulId: selectedSoul.id });
      onUpdateSoulPatch(selectedSoul.id, {
        avatarUrl: result.url,
        avatarConfig: {
          ...selectedSoul.avatarConfig,
          portraitUrl: result.url,
        },
      });
    } catch (err) {
      setPortraitError(err instanceof Error ? err.message : 'Could not upload portrait picture.');
    } finally {
      setUploadingPortrait(false);
    }
  };

  const handleRemovePortrait = () => {
    if (!selectedSoul) return;
    onUpdateSoulPatch(selectedSoul.id, {
      avatarUrl: '',
      avatarConfig: {
        ...selectedSoul.avatarConfig,
        portraitUrl: undefined,
      },
    });
  };

  const handleVoiceSampleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !selectedSoul) return;
    e.target.value = '';
    setIsAnalyzingVoice(true);
    setVoiceStatusMsg(null);
    try {
      const arrayBuf = await file.arrayBuffer();
      const base64 = btoa(
        new Uint8Array(arrayBuf).reduce((acc, byte) => acc + String.fromCharCode(byte), '')
      );
      const mimeType = file.type || 'audio/mp3';
      const analyzed = await analyzeVoiceCloneSample({
        audioBase64: base64,
        mimeType,
      });

      onUpdateSoulPatch(selectedSoul.id, {
        voiceName: analyzed.voiceName,
        voiceStyle: analyzed.voiceStyle,
        clonedVoiceProfile: analyzed.clonedVoiceProfile,
      });

      setVoiceStatusMsg(
        `Matched to ${analyzed.voiceName}. Style: ${analyzed.voiceStyle}.`
      );
    } catch (err) {
      setVoiceStatusMsg(
        `Audio sample analysis failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsAnalyzingVoice(false);
    }
  };

  const handleAuditionVoice = async () => {
    if (!selectedSoul || !sampleSentence.trim() || isSynthesizingVoice) return;
    setIsSynthesizingVoice(true);
    setVoiceStatusMsg(null);
    try {
      const audioUrl = await synthesizeSoulVoice({
        text: sampleSentence.trim(),
        voiceName: selectedSoul.voiceName,
        voiceStyle: selectedSoul.voiceStyle,
        vocalDelivery: selectedSoul.vocalDelivery || selectedSoul.voiceStyle,
        emotive: true,
        clonedVoiceProfile: selectedSoul.clonedVoiceProfile,
        voiceLanguage: selectedSoul.voiceLanguage,
      });
      setPreviewAudioUrl(audioUrl);
      setVoiceStatusMsg(`Audition voice synthesized successfully.`);
    } catch (err) {
      setVoiceStatusMsg(
        `Voice audition failed: ${err instanceof Error ? err.message : String(err)}`
      );
    } finally {
      setIsSynthesizingVoice(false);
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full overflow-hidden bg-[#F7F9FC] dark:bg-[#0E0E11] text-[#111318] dark:text-[#F2F2F5]">
      {/* Studio Header & Sub-Tab Bar */}
      <div className="shrink-0 border-b border-[#E1E6F0] dark:border-[#272730] bg-white/90 dark:bg-[#16161B]/95 backdrop-blur px-4 sm:px-6 py-3.5 space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-2xl bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center shrink-0">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h1 className="font-display text-lg font-bold tracking-tight text-[#111318] dark:text-[#F2F2F5] flex items-center gap-2">
                Soul Studio
                <span className="text-xs font-normal text-[#5F677A] dark:text-[#9898A6]">
                  Unified Creation &amp; Visuals
                </span>
              </h1>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Soul Editor, 2.5D Living Portraits, and Global Voice Lab in one place
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {souls.length > 0 && (
              <div className="flex items-center gap-1.5 text-xs">
                <span className="text-[#5F677A] dark:text-[#9898A6] font-medium hidden sm:inline">
                  Tuning Soul:
                </span>
                <select
                  value={isCreatingNew ? '__new__' : selectedSoul?.id || ''}
                  onChange={(e) => {
                    if (e.target.value === '__new__') {
                      handleStartNewSoul();
                    } else {
                      handleSelectExisting(e.target.value);
                    }
                  }}
                  aria-label="Select Soul to customize"
                  className="min-h-[36px] rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] px-3 text-xs font-semibold"
                >
                  {souls.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} {s.tagline ? `— ${s.tagline.slice(0, 24)}` : ''}
                    </option>
                  ))}
                  <option value="__new__">+ Create New Soul…</option>
                </select>
              </div>
            )}

            <button
              type="button"
              onClick={handleStartNewSoul}
              className="min-h-[36px] px-3 rounded-xl border border-dashed border-[#D94A56]/60 bg-[#D94A56]/10 text-[#D94A56] hover:bg-[#D94A56]/20 text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>New Soul</span>
            </button>

            <button
              type="button"
              onClick={onSwitchToChat}
              className="min-h-[36px] px-3.5 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-1.5 transition-colors"
            >
              <span>Back to Chat</span>
            </button>
          </div>
        </div>

        {/* Focused Sub-Tabs */}
        <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 text-xs font-semibold">
          <button
            type="button"
            onClick={() => setSubTab('editor')}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all ${
              subTab === 'editor'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <Wand2 className="w-4 h-4 shrink-0" />
            <span>Soul Editor / Creator</span>
            {isCreatingNew && (
              <span className="text-[10px] px-1.5 py-0.5 rounded-full bg-white/20 text-white font-mono">
                Draft
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => {
              setIsCreatingNew(false);
              setSubTab('portrait');
            }}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all ${
              subTab === 'portrait'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <ImagePlus className="w-4 h-4 shrink-0" />
            <span>Portrait Studio</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setIsCreatingNew(false);
              setSubTab('voice');
            }}
            className={`min-h-[38px] px-4 rounded-xl flex items-center gap-2 transition-all ${
              subTab === 'voice'
                ? 'bg-[#D94A56] text-white shadow-sm'
                : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#111318] dark:hover:text-[#F2F2F5] hover:bg-slate-900/5 dark:hover:bg-white/5'
            }`}
          >
            <AudioLines className="w-4 h-4 shrink-0" />
            <span>Voice Lab</span>
          </button>
        </div>
      </div>

      {/* Sub-Tab Stage Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        {/* 1. Soul Editor / Creator Sub-Tab */}
        {subTab === 'editor' && (
          <div className="h-full flex flex-col p-3 sm:p-5">
            <Suspense fallback={<DarkSuspenseFallback variant="panel" label="Loading Soul Editor…" />}>
              <ManualSoulEditor
                key={isCreatingNew ? 'new-soul-draft' : selectedSoul?.id || 'none'}
                draft={
                  isCreatingNew
                    ? createEmptySoulDraft()
                    : selectedSoul
                      ? normalizeSoulDraft({ ...selectedSoul })
                      : createEmptySoulDraft()
                }
                isEditingExisting={!isCreatingNew && Boolean(selectedSoul)}
                existingSoul={isCreatingNew ? null : selectedSoul}
                journals={journals}
                memories={memories}
                onSave={(draft) => {
                  onSaveSoul(draft);
                  setIsCreatingNew(false);
                }}
                onDelete={onDeleteSoul}
                onInspectRawContext={onInspectRawContext}
                onCancel={() => {
                  if (isCreatingNew) {
                    setIsCreatingNew(false);
                  } else {
                    onSwitchToChat();
                  }
                }}
              />
            </Suspense>
          </div>
        )}

        {/* 2. Portrait Studio Sub-Tab */}
        {subTab === 'portrait' && (
          <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
            {!selectedSoul ? (
              <div className="p-8 text-center space-y-3">
                <ImagePlus className="w-8 h-8 text-[#D94A56] mx-auto opacity-70" />
                <h3 className="font-semibold text-sm">No Soul Selected</h3>
                <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                  Select an existing Soul above or create one in the Soul Editor.
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl font-bold tracking-tight">
                      Portrait Studio · {selectedSoul.name}
                    </h2>
                    <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                      Customize profile portraits, visual aesthetics, and 2.5D living appearances
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
                  {/* Portrait Card */}
                  <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] p-5 space-y-4">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
                        Profile Picture
                      </span>
                      <span className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                        Lightweight WebP (&lt;180 KB)
                      </span>
                    </div>

                    <div className="flex items-center gap-4">
                      <div className="h-28 w-28 rounded-2xl overflow-hidden border border-[#E1E6F0] bg-slate-100 dark:border-[#272730] dark:bg-[#1C1C22] shrink-0 shadow-sm">
                        {selectedSoul.avatarUrl ? (
                          <img
                            src={selectedSoul.avatarUrl}
                            alt={selectedSoul.name}
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="h-full w-full flex items-center justify-center text-2xl font-bold text-[#D94A56]">
                            {selectedSoul.name.slice(0, 2).toUpperCase()}
                          </div>
                        )}
                      </div>

                      <div className="space-y-2.5 flex-1">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => portraitFileRef.current?.click()}
                            disabled={uploadingPortrait}
                            className="px-3.5 py-2 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center gap-2 transition-colors disabled:opacity-50"
                          >
                            {uploadingPortrait ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <ImagePlus className="w-3.5 h-3.5" />
                            )}
                            <span>{uploadingPortrait ? 'Processing…' : 'Upload Portrait'}</span>
                          </button>
                          <input
                            ref={portraitFileRef}
                            type="file"
                            accept=".png,.jpg,.jpeg,.webp,image/png,image/jpeg,image/webp"
                            onChange={handleUploadPortrait}
                            className="hidden"
                          />

                          {selectedSoul.avatarUrl && (
                            <button
                              type="button"
                              onClick={handleRemovePortrait}
                              className="px-3 py-2 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] text-xs font-semibold text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/20 flex items-center gap-1.5 transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                              <span>Remove</span>
                            </button>
                          )}
                        </div>

                        <p className="text-[11px] text-[#5F677A] dark:text-[#9898A6]">
                          Upload a portrait or character image to represent {selectedSoul.name} in 1-on-1 chats and group rooms.
                        </p>

                        {portraitError && (
                          <p className="text-xs text-rose-600 dark:text-rose-400 font-medium">
                            {portraitError}
                          </p>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Physical Appearance Card */}
                  <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] p-5 space-y-3 flex flex-col justify-between">
                    <div>
                      <div className="flex items-center justify-between mb-2">
                        <label
                          htmlFor="studio-appearance"
                          className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]"
                        >
                          Physical Appearance &amp; Aesthetic
                        </label>
                        <HelpTip
                          title="Aesthetic Description"
                          body="Shapes how this Soul describes themselves, their clothing, hair, style, and physical mannerisms in chats."
                        />
                      </div>
                      <textarea
                        id="studio-appearance"
                        rows={4}
                        value={selectedSoul.appearance || ''}
                        onChange={(e) =>
                          onUpdateSoulPatch(selectedSoul.id, { appearance: e.target.value })
                        }
                        placeholder="e.g. Dark wavy hair, amber eyes, charcoal ribbed knit sweater, silver ring, relaxed posture..."
                        className="w-full rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-3 text-xs leading-relaxed focus:outline-none focus:border-[#D94A56]"
                      />
                    </div>

                    <div className="text-[11px] text-[#5F677A] dark:text-[#9898A6] pt-1">
                      Updates are automatically saved to {selectedSoul.name}&apos;s profile.
                    </div>
                  </div>
                </div>
              </>
            )}
          </div>
        )}

        {/* 3. Voice Lab Sub-Tab */}
        {subTab === 'voice' && (
          <div className="max-w-4xl mx-auto p-4 sm:p-6 space-y-6">
            {!selectedSoul ? (
              <div className="p-8 text-center space-y-3">
                <AudioLines className="w-8 h-8 text-[#D94A56] mx-auto opacity-70" />
                <h3 className="font-semibold text-sm">No Soul Selected</h3>
                <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                  Select an existing Soul above or create one in the Soul Editor.
                </p>
              </div>
            ) : (
              <>
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <h2 className="font-display text-xl font-bold tracking-tight">
                      Voice Lab · {selectedSoul.name}
                    </h2>
                    <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                      Gemini TTS voice auditioning, pitch calibration, and audio cloning
                    </p>
                  </div>
                  {onOpenVoiceCall && (
                    <button
                      type="button"
                      onClick={onOpenVoiceCall}
                      className="min-h-[38px] px-3.5 rounded-xl bg-[#D94A56] text-white text-xs font-semibold flex items-center gap-1.5 hover:bg-[#C33B47]"
                    >
                      <Mic className="w-3.5 h-3.5" />
                      <span>Start Voice Call</span>
                    </button>
                  )}
                </div>

                {/* Voice Auditions Grid */}
                <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
                      Active Voice Print
                    </span>
                    <span className="text-[11px] font-mono font-semibold text-[#D94A56]">
                      {selectedSoul.voiceName || 'Puck'}
                    </span>
                  </div>

                  <VoiceAuditionSelector
                    selectedVoice={selectedSoul.voiceName || 'Puck'}
                    onSelectVoice={(v) => onUpdateSoulPatch(selectedSoul.id, { voiceName: v })}
                    vocalDelivery={selectedSoul.vocalDelivery || selectedSoul.voiceStyle}
                    onChangeVocalDelivery={(d) => onUpdateSoulPatch(selectedSoul.id, { vocalDelivery: d })}
                  />
                </div>

                {/* Live Test Synthesis Card */}
                <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] p-5 space-y-4">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Volume2 className="w-4 h-4 text-[#D94A56]" />
                      <span className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
                        Test Speech Synthesis
                      </span>
                    </div>
                  </div>

                  <div className="flex flex-col sm:flex-row gap-2.5">
                    <input
                      type="text"
                      value={sampleSentence}
                      onChange={(e) => setSampleSentence(e.target.value)}
                      placeholder="Type a sample sentence to test..."
                      className="flex-1 min-h-[40px] rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] px-3 text-xs"
                    />
                    <button
                      type="button"
                      onClick={handleAuditionVoice}
                      disabled={isSynthesizingVoice || !sampleSentence.trim()}
                      className="min-h-[40px] px-4 rounded-xl bg-[#D94A56] hover:bg-[#C33B47] text-white text-xs font-semibold flex items-center justify-center gap-2 disabled:opacity-50 whitespace-nowrap"
                    >
                      {isSynthesizingVoice ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      <span>{isSynthesizingVoice ? 'Synthesizing…' : 'Hear Sample'}</span>
                    </button>
                  </div>

                  {previewAudioUrl && (
                    <div className="pt-2">
                      <VoiceNotePlayer id="preview" src={previewAudioUrl} />
                    </div>
                  )}

                  {voiceStatusMsg && (
                    <p className="text-xs text-[#D94A56] font-medium pt-1">{voiceStatusMsg}</p>
                  )}
                </div>

                {/* Audio Sample Cloning Card */}
                <div className="rounded-2xl border border-[#E1E6F0] dark:border-[#272730] bg-white dark:bg-[#16161B] p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <Upload className="w-4 h-4 text-[#D94A56]" />
                      <span className="text-xs font-semibold uppercase tracking-wider text-[#5F677A] dark:text-[#9898A6]">
                        Voice Sample Reference &amp; Calibration
                      </span>
                    </div>
                    <HelpTip
                      title="Audio Sample Match"
                      body="Upload a clean 5-30s audio recording (.mp3, .wav, .m4a) of speech. Gemini analyzes the pitch, resonance, and pacing to match the closest voice archetype."
                    />
                  </div>

                  <p className="text-xs text-[#5F677A] dark:text-[#9898A6] leading-relaxed">
                    Upload an audio sample of a voice you like. Soul Engine will calibrate {selectedSoul.name}&apos;s vocal timbre, pitch, and cadence.
                  </p>

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => voiceFileRef.current?.click()}
                      disabled={isAnalyzingVoice}
                      className="min-h-[38px] px-4 rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#121217] text-xs font-semibold flex items-center gap-2 hover:border-[#D94A56] disabled:opacity-50"
                    >
                      {isAnalyzingVoice ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Upload className="w-3.5 h-3.5 text-[#D94A56]" />
                      )}
                      <span>{isAnalyzingVoice ? 'Analyzing Audio…' : 'Upload Audio Reference (.mp3, .wav, .m4a)'}</span>
                    </button>
                    <input
                      ref={voiceFileRef}
                      type="file"
                      accept="audio/*,.mp3,.wav,.m4a"
                      onChange={handleVoiceSampleUpload}
                      className="hidden"
                    />
                  </div>

                  {selectedSoul.clonedVoiceProfile && (
                    <div className="rounded-xl border border-[#E1E6F0] dark:border-[#272730] bg-[#F4F6FB] dark:bg-[#0E0E11] p-3 text-xs space-y-1 mt-2">
                      <div className="font-semibold text-[11px] text-[#D94A56]">Cloned Vocal Profile</div>
                      <p className="text-[#5F677A] dark:text-[#9898A6]">
                        {selectedSoul.clonedVoiceProfile}
                      </p>
                    </div>
                  )}
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  );
};

export default SoulStudioView;
