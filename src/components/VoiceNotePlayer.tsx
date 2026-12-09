import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  Loader2,
  Pause,
  Play,
  RotateCcw,
} from 'lucide-react';
import { voiceNoteAudio, type VoiceNotePlaybackSnapshot } from '../utils/voiceNoteAudio';
import { stripVoiceNoteTags } from '../utils/voiceNoteTriggers';

interface VoiceNotePlayerProps {
  id: string;
  src: string;
  durationSec?: number;
  transcript?: string;
  voiceName?: string;
  title?: string;
  isUserBubble?: boolean;
  className?: string;
  onPlayStart?: () => void;
}

const WAVE_BAR_COUNT = 28;
const BASE_BAR_HEIGHTS = [
  32, 62, 44, 88, 72, 38, 84, 54, 96, 60, 34, 70, 82, 48, 92, 42, 64, 86, 38, 76, 52, 90, 66,
  36, 74, 50, 80, 42,
];

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSec = Math.round(seconds);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export const VoiceNotePlayer: React.FC<VoiceNotePlayerProps> = ({
  id,
  src,
  durationSec = 0,
  transcript,
  voiceName,
  title = 'Voice Note',
  isUserBubble = false,
  className = '',
  onPlayStart,
}) => {
  const [snap, setSnap] = useState<VoiceNotePlaybackSnapshot>(() => voiceNoteAudio.getSnapshot());
  const [showTranscript, setShowTranscript] = useState(false);

  useEffect(() => {
    return voiceNoteAudio.subscribe(setSnap);
  }, []);

  const isThisActive = snap.activeId === id;
  const status = isThisActive ? snap.status : 'idle';
  const currentTime = isThisActive ? snap.currentTime : 0;
  const resolvedDuration =
    (isThisActive && snap.duration > 0 ? snap.duration : 0) ||
    voiceNoteAudio.getCachedDuration(src) ||
    durationSec ||
    0;

  const progressRatio =
    resolvedDuration > 0 ? Math.min(1, Math.max(0, currentTime / resolvedDuration)) : 0;

  // Deterministic subtle variation per message ID so each voice note has its own organic waveform shape
  const barHeights = useMemo(() => {
    let seed = 0;
    for (let i = 0; i < id.length; i += 1) {
      seed = (seed * 31 + id.charCodeAt(i)) % 997;
    }
    return Array.from({ length: WAVE_BAR_COUNT }, (_, idx) => {
      const base = BASE_BAR_HEIGHTS[(idx + (seed % 7)) % BASE_BAR_HEIGHTS.length];
      return Math.max(24, Math.min(100, base));
    });
  }, [id]);

  const handleTogglePlay = async () => {
    if (!src) return;
    if (status !== 'playing' && onPlayStart) {
      onPlayStart();
    }
    await voiceNoteAudio.toggle(id, src, durationSec);
  };

  const handleWaveformClick = async (e: React.MouseEvent<HTMLDivElement>) => {
    if (!src || resolvedDuration <= 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    const targetTime = pct * resolvedDuration;
    if (status === 'playing') {
      await voiceNoteAudio.play(id, src, resolvedDuration, targetTime);
    } else {
      await voiceNoteAudio.seek(id, src, targetTime, resolvedDuration);
    }
  };

  const handleRetry = async (e: React.MouseEvent) => {
    e.stopPropagation();
    await voiceNoteAudio.play(id, src, durationSec, 0);
  };

  if (status === 'error' && isThisActive) {
    return (
      <div
        className={`flex items-center justify-between gap-2.5 p-2.5 rounded-xl border border-red-200 dark:border-red-500/35 bg-red-50 dark:bg-red-950/20 text-red-700 dark:text-red-200 text-xs ${className}`}
        role="alert"
        aria-live="polite"
      >
        <div className="flex items-center gap-2 min-w-0">
          <AlertCircle className="w-4 h-4 text-red-500 dark:text-red-400 shrink-0" />
          <div className="min-w-0">
            <span className="font-semibold block truncate">{title} unavailable</span>
            <span className="text-[11px] opacity-80 block truncate">
              {snap.errorMessage || 'Audio could not be decoded.'}
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={handleRetry}
          className="px-2.5 py-1 rounded-lg bg-red-500/20 hover:bg-red-500/30 font-medium text-xs flex items-center gap-1 whitespace-nowrap shrink-0"
        >
          <RotateCcw className="w-3.5 h-3.5" />
          <span>Retry</span>
        </button>
      </div>
    );
  }

  const timeDisplay =
    status === 'playing' || status === 'paused' || currentTime > 0
      ? `${formatDuration(currentTime)} / ${formatDuration(resolvedDuration)}`
      : formatDuration(resolvedDuration);

  const cleanTranscript = stripVoiceNoteTags(transcript || '');

  return (
    <div
      className={`min-w-[240px] max-w-[330px] flex flex-col gap-1.5 ${className}`}
      role="region"
      aria-label={title}
    >
      <div className="flex items-center gap-2.5">
        <button
          type="button"
          onClick={() => void handleTogglePlay()}
          disabled={status === 'loading' || !src}
          aria-label={status === 'playing' ? `Pause ${title}` : `Play ${title}`}
          className={`h-9 w-9 rounded-full flex items-center justify-center transition-transform active:scale-95 whitespace-nowrap shrink-0 shadow-sm ${
            isUserBubble
              ? 'bg-white/20 hover:bg-white/30 text-white'
              : 'bg-[#D94A56] hover:bg-[#c43e49] text-white'
          } disabled:opacity-50`}
        >
          {status === 'loading' ? (
            <Loader2 className="w-4 h-4 animate-spin" />
          ) : status === 'playing' ? (
            <Pause className="w-4 h-4 fill-current" />
          ) : (
            <Play className="w-4 h-4 fill-current ml-0.5" />
          )}
        </button>

        <div className="flex-1 min-w-0 flex flex-col gap-1">
          {/* Interactive animated waveform scrubber */}
          <div
            role="slider"
            tabIndex={0}
            aria-label="Voice note playback progress"
            aria-valuemin={0}
            aria-valuemax={Math.round(resolvedDuration)}
            aria-valuenow={Math.round(currentTime)}
            onClick={(e) => void handleWaveformClick(e)}
            onKeyDown={(e) => {
              if (!resolvedDuration) return;
              if (e.key === 'ArrowRight') {
                e.preventDefault();
                void voiceNoteAudio.seek(
                  id,
                  src,
                  Math.min(resolvedDuration, currentTime + 2),
                  resolvedDuration
                );
              } else if (e.key === 'ArrowLeft') {
                e.preventDefault();
                void voiceNoteAudio.seek(id, src, Math.max(0, currentTime - 2), resolvedDuration);
              }
            }}
            className="flex items-center gap-[2.5px] h-7 cursor-pointer select-none"
          >
            {barHeights.map((baseHeight, idx) => {
              const barRatio = (idx + 1) / barHeights.length;
              const isPlayed = barRatio <= progressRatio;
              const isPlayingNow = status === 'playing';
              const liveScale = isPlayingNow
                ? 0.72 + Math.abs(Math.sin(currentTime * 6.5 + idx * 0.75)) * 0.36
                : 1;

              return (
                <span
                  key={idx}
                  className={`flex-1 rounded-full transition-colors duration-100 min-h-[4px] ${
                    isPlayed
                      ? isUserBubble
                        ? 'bg-white'
                        : 'bg-[#D94A56]'
                      : isUserBubble
                        ? 'bg-white/35'
                        : 'bg-[#D6DFEC] dark:bg-[#343440]'
                  }`}
                  style={{
                    height: `${Math.round(baseHeight * liveScale)}%`,
                  }}
                />
              );
            })}
          </div>

          <div
            className={`flex items-center justify-between gap-2 text-[11px] ${
              isUserBubble ? 'text-white/80' : 'text-[#5F677A] dark:text-[#9898A6]'
            }`}
          >
            <span className="font-mono tabular-nums tracking-tight">
              {status === 'loading' ? 'Decoding…' : timeDisplay}
              {voiceName ? ` · ${voiceName}` : ''}
            </span>

            {cleanTranscript && (
              <button
                type="button"
                onClick={() => setShowTranscript((v) => !v)}
                aria-expanded={showTranscript}
                className={`inline-flex items-center gap-0.5 text-[11px] font-medium whitespace-nowrap shrink-0 transition-colors ${
                  isUserBubble
                    ? 'text-white/90 hover:text-white'
                    : 'text-[#5F677A] dark:text-[#9898A6] hover:text-[#D94A56]'
                }`}
              >
                <span>Transcript</span>
                {showTranscript ? (
                  <ChevronUp className="w-3 h-3 shrink-0" />
                ) : (
                  <ChevronDown className="w-3 h-3 shrink-0" />
                )}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Collapsible Transcript (hidden by default so user listens first) */}
      {showTranscript && cleanTranscript && (
        <div
          className={`mt-1 pt-1.5 border-t text-[13px] leading-relaxed whitespace-pre-wrap ${
            isUserBubble
              ? 'border-white/20 text-white/95'
              : 'border-[#E1E6F0] dark:border-[#272730] text-[#111318] dark:text-[#EAEAEF]'
          }`}
        >
          {cleanTranscript}
        </div>
      )}
    </div>
  );
};
