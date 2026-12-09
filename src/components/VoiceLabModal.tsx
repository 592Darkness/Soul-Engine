import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AudioLines,
  Loader2,
  Mic,
  Play,
  RotateCcw,
  Sparkles,
  Square,
  Upload,
  Volume2,
  X,
} from 'lucide-react';
import type { Soul, VoiceName } from '../types/soul';
import { analyzeVoiceCloneSample, synthesizeSoulVoice } from '../services/geminiClient';
import { HelpTip } from './HelpTip';
import { VoiceAuditionSelector } from './soulStudio/VoiceAuditionSelector';
import { VoiceNotePlayer } from './VoiceNotePlayer';

interface VoiceLabModalProps {
  open: boolean;
  souls: Soul[];
  activeSoul: Soul | null;
  onUpdateSoulPatch: (soulId: string, patch: Partial<Soul>) => void;
  onClose: () => void;
}

export const VoiceLabModal: React.FC<VoiceLabModalProps> = ({
  open,
  souls,
  activeSoul,
  onUpdateSoulPatch,
  onClose,
}) => {
  const [selectedSoulId, setSelectedSoulId] = useState(activeSoul?.id || '');
  const targetSoul = souls.find((s) => s.id === selectedSoulId) || activeSoul || souls[0] || null;

  const [sampleText, setSampleText] = useState(
    `Hey, just leaving you a quick voice note—how's your day holding up so far?`
  );
  const [sampleNotes, setSampleNotes] = useState('');
  const [isAnalyzing, setIsAnalyzing] = useState(false);
  const [isSynthesizing, setIsSynthesizing] = useState(false);
  const [previewAudioUrl, setPreviewAudioUrl] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [audioStage, setAudioStage] = useState<'idle' | 'synthesizing' | 'buffering' | 'playing' | 'error'>('idle');
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    return () => {
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (activeSoul && !selectedSoulId) {
      setSelectedSoulId(activeSoul.id);
    }
  }, [activeSoul, selectedSoulId]);

  if (!open) return null;

  const handleSampleUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file || !targetSoul) return;
    setIsAnalyzing(true);
    setStatusMsg(null);
    try {
      const buffer = await file.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      let bin = '';
      for (let i = 0; i < bytes.byteLength; i++) bin += String.fromCharCode(bytes[i]);
      const analyzed = await analyzeVoiceCloneSample({
        audioBase64: btoa(bin),
        mimeType: file.type || 'audio/webm',
        sampleNotes,
      });
      onUpdateSoulPatch(targetSoul.id, {
        voiceName: analyzed.voiceName,
        voiceStyle: analyzed.voiceStyle,
        clonedVoiceProfile: analyzed.clonedVoiceProfile,
      });
      setStatusMsg(`Cloned vocal profile applied from "${file.name}".`);
    } catch (err) {
      setStatusMsg((err as Error).message);
    } finally {
      setIsAnalyzing(false);
      e.target.value = '';
    }
  };

  const handlePreviewVoice = async () => {
    if (!sampleText.trim() || !targetSoul) return;
    if (audioStage === 'playing') {
      audioRef.current?.pause();
      audioRef.current = null;
      setAudioStage('idle');
      return;
    }
    setAudioStage('synthesizing');
    setIsSynthesizing(true);
    setStatusMsg(null);
    try {
      const url = await synthesizeSoulVoice({
        text: sampleText,
        voiceName: targetSoul.voiceName,
        voiceStyle: targetSoul.voiceStyle,
        vocalDelivery: targetSoul.vocalDelivery || targetSoul.voiceStyle,
        emotive: true,
        clonedVoiceProfile: targetSoul.clonedVoiceProfile,
        voiceLanguage: targetSoul.voiceLanguage,
      });
      setPreviewAudioUrl(url);
      setAudioStage('buffering');

      const audio = new Audio(url);
      audioRef.current = audio;

      audio.onplaying = () => {
        setAudioStage('playing');
      };
      audio.onended = () => {
        audioRef.current = null;
        setAudioStage('idle');
      };
      audio.onerror = () => {
        audioRef.current = null;
        setAudioStage('error');
        setStatusMsg('Audio failed to decode or playback error occurred.');
      };

      await audio.play();
      setAudioStage('playing');
    } catch (err) {
      setAudioStage('error');
      setStatusMsg((err as Error).message || 'Voice synthesis failed.');
    } finally {
      setIsSynthesizing(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Global Voice Lab"
      className="fixed inset-0 z-50 bg-slate-900/45 dark:bg-black/75 backdrop-blur-sm flex items-end sm:items-center justify-center p-0 sm:p-4"
    >
      <div className="w-full sm:max-w-xl max-h-[90dvh] rounded-t-3xl sm:rounded-2xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] flex flex-col overflow-hidden shadow-2xl">
        <div className="px-5 py-4 border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-[#272730] dark:bg-[#121217] flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="h-9 w-9 rounded-xl bg-[#D94A56]/12 dark:bg-[#D94A56]/15 text-[#D94A56] flex items-center justify-center">
              <AudioLines className="w-4 h-4" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold flex items-center gap-1.5">
                <span>Voice Lab & Cloning</span>
                <HelpTip
                  title="Voice Design & Cloning"
                  body="Pair a Gemini base voice with custom pacing notes or an uploaded voice sample. Used for emotive voice notes and Live calls."
                />
              </h2>
              <p className="text-xs text-[#5F677A] dark:text-[#9898A6]">
                Design voices from text descriptions or clone from reference audio
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close Voice Lab"
            className="p-2 rounded-xl text-[#5F677A] hover:text-[#111318] hover:bg-slate-900/5 dark:text-[#9898A6] dark:hover:text-[#F2F2F5] dark:hover:bg-[#18181B]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs">
          {!targetSoul ? (
            <div className="rounded-xl border border-dashed border-[#E1E6F0] dark:border-[#272730] p-6 text-center text-[#5F677A] dark:text-[#9898A6]">
              Create a Soul first to customize its voice design and cloning profile.
            </div>
          ) : (
            <>
              <div>
                <label htmlFor="voicelab-soul" className="block font-medium text-[#5F677A] dark:text-[#9898A6] mb-1">
                  Target Soul
                </label>
                <select
                  id="voicelab-soul"
                  value={targetSoul.id}
                  onChange={(e) => setSelectedSoulId(e.target.value)}
                  className="w-full min-h-[40px] rounded-xl border border-[#D9E0EC] bg-[#F4F6FB] text-[#111318] dark:border-[#272730] dark:bg-[#0E0E11] px-3 text-xs dark:text-[#F2F2F5]"
                >
                  {souls.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name} ({s.voiceName})
                    </option>
                  ))}
                </select>
              </div>

              <VoiceAuditionSelector
                selectedVoice={targetSoul.voiceName}
                onSelectVoice={(v) => onUpdateSoulPatch(targetSoul.id, { voiceName: v })}
                vocalDelivery={targetSoul.vocalDelivery || targetSoul.voiceStyle}
                onChangeVocalDelivery={(delivery) =>
                  onUpdateSoulPatch(targetSoul.id, { vocalDelivery: delivery, voiceStyle: delivery })
                }
                spokenLanguage={targetSoul.voiceLanguage}
                onChangeSpokenLanguage={(lang) => onUpdateSoulPatch(targetSoul.id, { voiceLanguage: lang })}
              />

              <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#0E0E11] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold flex items-center gap-1.5">
                    <Mic className="w-3.5 h-3.5 text-[#D94A56]" />
                    Voice Cloning Reference
                  </span>
                  {targetSoul.clonedVoiceProfile && (
                    <button
                      type="button"
                      onClick={() => onUpdateSoulPatch(targetSoul.id, { clonedVoiceProfile: '' })}
                      className="text-[11px] text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]"
                    >
                      Clear Clone
                    </button>
                  )}
                </div>
                <input
                  type="text"
                  value={sampleNotes}
                  onChange={(e) => setSampleNotes(e.target.value)}
                  placeholder="Optional notes on cadence or accent..."
                  className="w-full min-h-[36px] rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] px-2.5 text-xs"
                />
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => fileRef.current?.click()}
                    disabled={isAnalyzing}
                    className="min-h-[38px] px-3 rounded-xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#1C1C22] dark:text-[#F2F2F5] hover:border-[#D94A56] font-semibold flex items-center gap-1.5"
                  >
                    {isAnalyzing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                    {isAnalyzing ? 'Analyzing Sample...' : 'Upload Audio Sample'}
                  </button>
                  <input
                    ref={fileRef}
                    type="file"
                    accept="audio/*"
                    onChange={handleSampleUpload}
                    className="hidden"
                  />
                </div>
                {targetSoul.clonedVoiceProfile && (
                  <p className="text-[11px] text-[#3B4252] bg-white border-[#E1E6F0] dark:text-[#C8C8D4] dark:bg-[#16161B] rounded-lg p-2 border dark:border-[#272730]">
                    {targetSoul.clonedVoiceProfile}
                  </p>
                )}
              </div>

              <div className="rounded-xl border border-[#E1E6F0] bg-[#F4F6FB] dark:border-[#272730] dark:bg-[#0E0E11] p-3.5 space-y-2.5">
                <div className="font-semibold flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5 text-[#D94A56]" />
                  Emotive Voice Preview
                </div>
                <textarea
                  rows={2}
                  value={sampleText}
                  onChange={(e) => setSampleText(e.target.value)}
                  className="w-full rounded-lg border border-[#D9E0EC] bg-white text-[#111318] dark:border-[#272730] dark:bg-[#16161B] dark:text-[#F2F2F5] p-2.5 text-xs"
                />
                <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={handlePreviewVoice}
                    disabled={audioStage === 'synthesizing'}
                    className={`min-h-[38px] px-4 rounded-xl font-semibold flex items-center justify-center gap-2 transition-all ${
                      audioStage === 'error'
                        ? 'bg-amber-600 hover:bg-amber-500 text-white'
                        : audioStage === 'playing'
                        ? 'bg-[#c43e49] hover:bg-[#b0343e] text-white animate-pulse'
                        : 'bg-[#D94A56] hover:bg-[#c43e49] text-white'
                    } disabled:opacity-50`}
                  >
                    {audioStage === 'synthesizing' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-amber-200" />
                        <span>Synthesizing voice...</span>
                      </>
                    ) : audioStage === 'buffering' ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-cyan-200" />
                        <span>Buffering audio...</span>
                      </>
                    ) : audioStage === 'playing' ? (
                      <>
                        <Square className="w-3 h-3 fill-current" />
                        <span>Stop Preview</span>
                      </>
                    ) : audioStage === 'error' ? (
                      <>
                        <RotateCcw className="w-3.5 h-3.5" />
                        <span>Retry Preview</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3.5 h-3.5" />
                        <span>Generate &amp; Play</span>
                      </>
                    )}
                  </button>

                  {previewAudioUrl && (
                    <div className="flex-1 max-w-sm">
                      <VoiceNotePlayer
                        id={`voice-lab-${targetSoul?.id || 'preview'}`}
                        src={previewAudioUrl}
                        voiceName={targetSoul?.voiceName}
                        title={`${targetSoul?.name || 'Soul'} Preview`}
                        onPlayStart={() => {
                          if (audioRef.current) {
                            audioRef.current.pause();
                            audioRef.current = null;
                            setAudioStage('idle');
                          }
                        }}
                      />
                    </div>
                  )}
                </div>
              </div>
            </>
          )}

          {statusMsg && (
            <div
              role="alert"
              className={`rounded-xl border px-3 py-2 flex items-center justify-between gap-2 ${
                audioStage === 'error'
                  ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-red-500/40 dark:bg-red-950/35 dark:text-red-200'
                  : 'border-[#D94A56]/35 bg-[#D94A56]/10 text-[#111318] dark:text-[#F2F2F5]'
              }`}
            >
              <div className="flex items-center gap-2 min-w-0">
                {audioStage === 'error' ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-600 dark:text-red-400 shrink-0" />
                ) : (
                  <Volume2 className="w-3.5 h-3.5 text-[#D94A56] shrink-0" />
                )}
                <span className="truncate">{statusMsg}</span>
              </div>
              {audioStage === 'error' && (
                <button
                  type="button"
                  onClick={handlePreviewVoice}
                  className="px-2.5 py-1 rounded-lg bg-rose-100 hover:bg-rose-200 text-rose-800 dark:bg-red-500/20 dark:hover:bg-red-500/35 dark:text-red-100 text-[11px] font-semibold flex items-center gap-1 shrink-0 transition-colors"
                >
                  <RotateCcw className="w-3 h-3" />
                  Retry
                </button>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
