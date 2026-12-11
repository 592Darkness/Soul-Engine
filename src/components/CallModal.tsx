import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  Globe,
  Loader2,
  Mic,
  MicOff,
  MonitorOff,
  MonitorUp,
  PhoneOff,
  RefreshCw,
  VideoOff,
  X,
} from 'lucide-react';
import type { Soul, SoulActionEvent } from '../types/soul';
import {
  SpeechCadenceAnalyzer,
  base64Pcm16ToFloat32,
  computeTimeDomainRms,
  createLiveMicWorkletUrl,
  float32ToPcm16Base64,
} from '../utils/liveAudio';
import {
  LiveCallTranscriptAccumulator,
  type LiveCallSessionSummary,
} from '../utils/liveCallTranscript';
import { formatMindMapPromptBlock } from '../utils/mindMapEngine';
import { describeCadenceRules } from '../utils/cadenceRules';
import { classifyGeminiError, computeRetryDelayMs } from '../utils/retryEngine';
import { voiceNoteAudio } from '../utils/voiceNoteAudio';
import { resolveSoulPortraitStage } from '../data/starterPortraits';
import { LivingPortraitStage } from './LivingPortraitStage';
import { getSupabaseClient } from '../services/supabaseClient';

interface CallModalProps {
  open: boolean;
  soul: Soul;
  userName: string;
  model?: string;
  timeZone?: string;
  onClose: () => void;
  onCallComplete?: (summary: LiveCallSessionSummary) => void;
  onActionEventsApplied?: (events: SoulActionEvent[]) => void;
}

function getLiveToolStatusLabel(name: string): string {
  switch (name) {
    case 'web_search':
      return 'Checking web…';
    case 'read_url':
      return 'Reading link…';
    case 'pin_memory':
      return 'Pinning memory…';
    case 'create_soul_schedule':
      return 'Scheduling wake-up…';
    case 'list_unread_emails':
    case 'gmail_search_threads':
    case 'gmail_get_thread':
      return 'Checking Gmail…';
    case 'list_upcoming_events':
    case 'calendar_list_events':
    case 'calendar_list_calendars':
      return 'Checking Calendar…';
    case 'tasks_list_tasks':
      return 'Checking Tasks…';
    default:
      return 'Running tool…';
  }
}

const LANGUAGES = [
  { code: 'en-US', label: 'English' },
  { code: 'es-ES', label: 'Spanish' },
  { code: 'fr-FR', label: 'French' },
  { code: 'ja-JP', label: 'Japanese' },
  { code: 'ko-KR', label: 'Korean' },
  { code: 'de-DE', label: 'German' },
];

const LIVE_CONNECT_TIMEOUT_MS = 12000;

export function CallModal({
  open,
  soul,
  userName,
  model,
  timeZone,
  onClose,
  onCallComplete,
  onActionEventsApplied,
}: CallModalProps) {
  const [status, setStatus] = useState<'connecting' | 'live' | 'reconnecting' | 'error'>('connecting');
  const [reconnectAttempt, setReconnectAttempt] = useState(0);
  const [reconnectReason, setReconnectReason] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [retryToken, setRetryToken] = useState(0);
  const [muted, setMuted] = useState(false);
  const [language, setLanguage] = useState(soul.voiceLanguage || 'en-US');
  const [userCaption, setUserCaption] = useState('');
  const [soulCaption, setSoulCaption] = useState('');
  const [activeToolStatus, setActiveToolStatus] = useState<string | null>(null);
  const [videoMode, setVideoMode] = useState<'off' | 'camera' | 'screen'>('off');
  const [videoError, setVideoError] = useState<string | null>(null);

  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const languageRef = useRef(language);
  languageRef.current = language;
  const onCallCompleteRef = useRef(onCallComplete);
  onCallCompleteRef.current = onCallComplete;
  const onActionEventsAppliedRef = useRef(onActionEventsApplied);
  onActionEventsAppliedRef.current = onActionEventsApplied;

  const speakingLevelRef = useRef(0);

  const wsRef = useRef<WebSocket | null>(null);
  const queuedSourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const nextStartTimeRef = useRef(0);
  const accumulatorRef = useRef<LiveCallTranscriptAccumulator | null>(null);
  const finalizedRef = useRef(false);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const videoElRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameTimerRef = useRef<number | null>(null);

  const stopVideoCapture = useCallback(() => {
    if (frameTimerRef.current !== null) {
      window.clearInterval(frameTimerRef.current);
      frameTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      for (const track of mediaStreamRef.current.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {
          // ignore
        }
      }
      mediaStreamRef.current = null;
    }
    if (videoElRef.current) {
      videoElRef.current.srcObject = null;
    }
    setVideoMode('off');
  }, []);

  const sendScaledVideoFrame = useCallback(() => {
    const ws = wsRef.current;
    const videoEl = videoElRef.current;
    if (!ws || ws.readyState !== WebSocket.OPEN || !videoEl) return;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return;

    const maxSide = 1024;
    const scale = Math.min(1, maxSide / Math.max(vw, vh));
    const targetW = Math.max(1, Math.round(vw * scale));
    const targetH = Math.max(1, Math.round(vh * scale));

    if (!canvasRef.current) {
      canvasRef.current = document.createElement('canvas');
    }
    const canvas = canvasRef.current;
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoEl, 0, 0, targetW, targetH);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.7);
    const b64 = dataUrl.split(',')[1];
    if (b64) {
      ws.send(JSON.stringify({ video: b64 }));
    }
  }, []);

  const startVideoCapture = useCallback(
    async (mode: 'camera' | 'screen') => {
      setVideoError(null);
      if (videoMode === mode) {
        stopVideoCapture();
        return;
      }
      stopVideoCapture();

      try {
        if (!navigator.mediaDevices) {
          throw new Error('Video capture is unavailable in this browser.');
        }
        const stream =
          mode === 'camera'
            ? await navigator.mediaDevices.getUserMedia({
                video: {
                  width: { ideal: 1024 },
                  height: { ideal: 768 },
                  facingMode: 'user',
                },
                audio: false,
              })
            : await navigator.mediaDevices.getDisplayMedia({
                video: { frameRate: 2 },
                audio: false,
              });

        const [track] = stream.getVideoTracks();
        if (track) {
          track.onended = () => {
            stopVideoCapture();
          };
        }
        mediaStreamRef.current = stream;
        setVideoMode(mode);

        frameTimerRef.current = window.setInterval(() => {
          sendScaledVideoFrame();
        }, 1000);
      } catch (err) {
        stopVideoCapture();
        const domErr = err as DOMException;
        if (domErr?.name === 'NotAllowedError' || domErr?.name === 'AbortError') {
          setVideoError(
            mode === 'camera'
              ? 'Camera sharing was cancelled or denied.'
              : 'Screen sharing was cancelled or denied.'
          );
        } else {
          setVideoError(
            err instanceof Error
              ? err.message
              : `Could not start ${mode === 'camera' ? 'camera' : 'screen'} sharing.`
          );
        }
      }
    },
    [sendScaledVideoFrame, stopVideoCapture, videoMode]
  );

  useEffect(() => {
    if (videoMode === 'off') return;
    const videoEl = videoElRef.current;
    const stream = mediaStreamRef.current;
    if (!videoEl || !stream) return;
    if (videoEl.srcObject !== stream) {
      videoEl.srcObject = stream;
    }
    void videoEl.play().catch(() => {});
  }, [videoMode]);

  useEffect(() => {
    setLanguage(soul.voiceLanguage || 'en-US');
  }, [soul.id, soul.voiceLanguage]);

  // Preserve transcript turns across transient reconnects within the same open call session
  useEffect(() => {
    if (!open) {
      stopVideoCapture();
      setVideoError(null);
      setActiveToolStatus(null);
      accumulatorRef.current = null;
      finalizedRef.current = false;
      return;
    }
    finalizedRef.current = false;
    accumulatorRef.current = new LiveCallTranscriptAccumulator({
      soulId: soul.id,
      soulName: soul.name,
      userName,
      timeZone,
    });
    return () => {
      stopVideoCapture();
      if (!finalizedRef.current && accumulatorRef.current?.hasSpokenTurns()) {
        finalizedRef.current = true;
        const summary = accumulatorRef.current.finalize(Date.now());
        if (summary.turns.length > 0) {
          onCallCompleteRef.current?.(summary);
        }
      }
      accumulatorRef.current = null;
    };
  }, [open, soul.id, stopVideoCapture]);

  const handleHangUp = () => {
    stopVideoCapture();
    if (!finalizedRef.current && accumulatorRef.current) {
      finalizedRef.current = true;
      const summary = accumulatorRef.current.finalize(Date.now());
      if (summary.turns.length > 0) {
        onCallCompleteRef.current?.(summary);
      }
    }
    onClose();
  };

  useEffect(() => {
    if (!open) return;

    // Immediately pause any active chat voice note before opening live voice call audio
    voiceNoteAudio.stop();

    let cancelled = false;
    let micStream: MediaStream | null = null;
    let inputCtx: AudioContext | null = null;
    let outputCtx: AudioContext | null = null;
    let analyser: AnalyserNode | null = null;
    let workletNode: AudioWorkletNode | null = null;
    let scriptNode: ScriptProcessorNode | null = null;
    let workletBlobUrl: string | null = null;
    let levelRaf = 0;
    let connectTimer = 0;
    let reconnectTimer = 0;
    let reconnectAttemptCount = 0;
    let terminalFatal = false;

    const speechAnalyzer = new SpeechCadenceAnalyzer();

    setStatus('connecting');
    setReconnectAttempt(0);
    setReconnectReason(null);
    setErrorMsg(null);
    setUserCaption('');
    setSoulCaption('');
    speakingLevelRef.current = 0;

    const stopQueuedPlayback = () => {
      for (const src of queuedSourcesRef.current) {
        try {
          src.stop();
        } catch {
          // ignore already stopped
        }
      }
      queuedSourcesRef.current = [];
      if (outputCtx) {
        nextStartTimeRef.current = outputCtx.currentTime;
      }
      speechAnalyzer.reset();
      speakingLevelRef.current = 0;
    };

    const failCall = (msg: string) => {
      if (cancelled) return;
      terminalFatal = true;
      window.clearTimeout(connectTimer);
      window.clearTimeout(reconnectTimer);
      setStatus('error');
      setErrorMsg(msg);
    };

    const lockedTraits = soul.traits.filter((t) => t.locked).map((t) => t.label);
    const mindMapBlock = formatMindMapPromptBlock(soul.mindMap);
    const vocalStyle = (soul.vocalDelivery || soul.voiceStyle || '').trim();
    const cadenceNotes = describeCadenceRules(soul.cadence);
    const selectedVoiceName = (soul.voiceName || '').trim() || 'Aoede';
    const systemInstruction = [
      `You are ${soul.name} (${soul.pronouns || 'they/them'}), ${soul.tagline || 'a close companion'}.`,
      `Speaking live with ${userName || 'You'} (${soul.relationship || 'Close friend'}).`,
      soul.backstory ? `Backstory: ${soul.backstory.slice(0, 600)}` : '',
      lockedTraits.length ? `Immutable Traits: ${lockedTraits.join(', ')}` : '',
      soul.keyMemories ? `Key Memories: ${soul.keyMemories.slice(0, 400)}` : '',
      vocalStyle ? `Vocal Delivery & Pacing Direction: ${vocalStyle}` : '',
      soul.clonedVoiceProfile ? `Vocal timbre guide: ${soul.clonedVoiceProfile}` : '',
      mindMapBlock,
    ]
      .filter(Boolean)
      .join('\n');

    const connectLiveSocket = () => {
      if (cancelled || terminalFatal) return;
      window.clearTimeout(connectTimer);
      window.clearTimeout(reconnectTimer);

      let socketReady = false;
      let reconnectScheduled = false;

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({
        soulId: soul.id,
        soulName: soul.name,
        voiceName: selectedVoiceName,
        language: languageRef.current,
        userName,
        model: model || 'gemini-4-live',
        ...(vocalStyle ? { vocalStyle } : {}),
      });
      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/live-call?${params.toString()}`);
      wsRef.current = ws;

      const scheduleReconnect = (rawReason: string) => {
        if (cancelled || terminalFatal || reconnectScheduled) return;
        reconnectScheduled = true;
        window.clearTimeout(connectTimer);

        if (wsRef.current === ws) {
          wsRef.current = null;
        }
        try {
          ws.onopen = null;
          ws.onmessage = null;
          ws.onerror = null;
          ws.onclose = null;
          if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
            ws.close();
          }
        } catch {
          // ignore close errors
        }

        reconnectAttemptCount += 1;
        const delayMs = computeRetryDelayMs(reconnectAttemptCount);
        const classified = classifyGeminiError(rawReason);
        setStatus('reconnecting');
        setReconnectAttempt(reconnectAttemptCount);
        setReconnectReason(classified.reason || rawReason);

        reconnectTimer = window.setTimeout(() => {
          if (!cancelled && !terminalFatal) {
            connectLiveSocket();
          }
        }, delayMs);
      };

      connectTimer = window.setTimeout(() => {
        if (!socketReady && !cancelled && !terminalFatal) {
          scheduleReconnect('Live connection timed out');
        }
      }, LIVE_CONNECT_TIMEOUT_MS);

      ws.onopen = async () => {
        if (cancelled || terminalFatal) return;
        const supabase = getSupabaseClient();
        const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
        const authToken = data?.session?.access_token;
        if (cancelled || terminalFatal || ws.readyState !== WebSocket.OPEN) return;
        ws.send(
          JSON.stringify({
            type: 'init',
            ...(authToken ? { authToken } : {}),
            soulId: soul.id,
            soulName: soul.name,
            userName,
            voiceName: selectedVoiceName,
            language: languageRef.current,
            vocalStyle,
            vocalDelivery: vocalStyle,
            ...(soul.cadence ? { cadence: soul.cadence } : {}),
            ...(cadenceNotes ? { cadenceNotes } : {}),
            systemInstruction,
          })
        );
      };

      ws.onmessage = (ev) => {
        if (cancelled || terminalFatal) return;
        const msg = JSON.parse(ev.data) as {
          ready?: boolean;
          error?: string;
          fatal?: boolean;
          audio?: string;
          interrupted?: boolean;
          turnComplete?: boolean;
          inputTranscript?: string;
          outputTranscript?: string;
          toolCall?: {
            functionCalls?: Array<{
              id?: string;
              name?: string;
              args?: Record<string, unknown>;
            }>;
          };
        };
        if (msg.error) {
          const isFatal = msg.fatal === true || !classifyGeminiError(msg.error).retryable;
          if (isFatal) {
            failCall(msg.error);
            try {
              ws.close();
            } catch {
              // ignore
            }
          } else {
            scheduleReconnect(msg.error);
          }
          return;
        }
        if (msg.ready) {
          socketReady = true;
          reconnectAttemptCount = 0;
          window.clearTimeout(connectTimer);
          setReconnectAttempt(0);
          setReconnectReason(null);
          setStatus('live');
        }
        // Process 24kHz PCM playback first without waiting on caption/transcript state
        if (msg.audio && outputCtx && analyser) {
          const float32 = base64Pcm16ToFloat32(msg.audio);
          if (float32.length > 0) {
            const buffer = outputCtx.createBuffer(1, float32.length, 24000);
            buffer.getChannelData(0).set(float32);
            const srcNode = outputCtx.createBufferSource();
            srcNode.buffer = buffer;
            srcNode.connect(analyser);

            const nowTime = outputCtx.currentTime;
            if (nextStartTimeRef.current < nowTime) {
              nextStartTimeRef.current = nowTime + 0.02;
            }
            srcNode.start(nextStartTimeRef.current);
            nextStartTimeRef.current += buffer.duration;
            queuedSourcesRef.current.push(srcNode);
            srcNode.onended = () => {
              queuedSourcesRef.current = queuedSourcesRef.current.filter((n) => n !== srcNode);
            };
          }
        }
        if (msg.toolCall?.functionCalls && msg.toolCall.functionCalls.length > 0) {
          const calls = msg.toolCall.functionCalls;
          void (async () => {
            try {
              const supabase = getSupabaseClient();
              const { data } = (await supabase?.auth.getSession()) || { data: { session: null } };
              const authToken = data?.session?.access_token;
              const functionResponses: Array<{
                id?: string;
                name: string;
                response: Record<string, unknown>;
              }> = [];
              const collectedEvents: SoulActionEvent[] = [];

              for (const fc of calls) {
                if (cancelled || terminalFatal) return;
                const toolName = String(fc.name || '').trim();
                if (!toolName) continue;
                setActiveToolStatus(getLiveToolStatusLabel(toolName));

                try {
                  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
                  if (authToken) headers.Authorization = `Bearer ${authToken}`;
                  const resp = await fetch('/api/live/tool-execute', {
                    method: 'POST',
                    headers,
                    body: JSON.stringify({
                      soulId: soul.id,
                      toolName,
                      args: fc.args || {},
                      timeZone,
                    }),
                  });
                  const payload = await resp.json().catch(() => ({}));
                  if (!resp.ok) {
                    functionResponses.push({
                      id: fc.id,
                      name: toolName,
                      response: {
                        error:
                          typeof payload?.error === 'string'
                            ? payload.error
                            : `Tool execution failed (${resp.status})`,
                      },
                    });
                  } else {
                    if (payload?.actionEvent) {
                      collectedEvents.push(payload.actionEvent as SoulActionEvent);
                    }
                    const rawResult = payload?.result;
                    functionResponses.push({
                      id: fc.id,
                      name: toolName,
                      response:
                        rawResult && typeof rawResult === 'object' && !Array.isArray(rawResult)
                          ? (rawResult as Record<string, unknown>)
                          : { output: rawResult ?? { ok: true } },
                    });
                  }
                } catch (toolErr) {
                  functionResponses.push({
                    id: fc.id,
                    name: toolName,
                    response: {
                      error: toolErr instanceof Error ? toolErr.message : 'Tool execution error',
                    },
                  });
                }
              }

              if (collectedEvents.length > 0 && !cancelled) {
                onActionEventsAppliedRef.current?.(collectedEvents);
              }

              if (
                !cancelled &&
                !terminalFatal &&
                ws.readyState === WebSocket.OPEN &&
                functionResponses.length > 0
              ) {
                ws.send(
                  JSON.stringify({
                    type: 'toolResponse',
                    functionResponses,
                  })
                );
              }
            } finally {
              if (!cancelled) {
                setActiveToolStatus(null);
              }
            }
          })();
        }
        if (msg.interrupted) {
          stopQueuedPlayback();
          accumulatorRef.current?.handleInterrupted(Date.now());
        }
        if (msg.inputTranscript) {
          const draft = accumulatorRef.current?.addInputTranscript(msg.inputTranscript, Date.now());
          setUserCaption(draft || msg.inputTranscript);
        }
        if (msg.outputTranscript) {
          const draft = accumulatorRef.current?.addOutputTranscript(msg.outputTranscript, Date.now());
          setSoulCaption(draft || msg.outputTranscript);
        }
        if (msg.turnComplete) {
          accumulatorRef.current?.handleTurnComplete(Date.now());
        }
      };

      ws.onerror = () => {
        if (!cancelled && !terminalFatal) {
          scheduleReconnect('Live WebSocket connection interrupted');
        }
      };

      ws.onclose = (ev) => {
        if (cancelled || terminalFatal) return;
        scheduleReconnect(ev.reason || 'Live session interrupted');
      };
    };

    async function bootCall() {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('Microphone capture is not supported in this browser.');
        }

        try {
          micStream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
        } catch (micErr) {
          const domErr = micErr as DOMException;
          if (domErr?.name === 'NotAllowedError' || domErr?.name === 'PermissionDeniedError') {
            throw new Error('Microphone permission denied. Please allow microphone access and tap Retry.');
          }
          throw new Error('Microphone unavailable. Connect a microphone and tap Retry.');
        }

        if (cancelled) return;

        inputCtx = new AudioContext({ sampleRate: 16000 });
        outputCtx = new AudioContext({ sampleRate: 24000 });
        await inputCtx.resume().catch(() => {});
        await outputCtx.resume().catch(() => {});

        analyser = outputCtx.createAnalyser();
        analyser.fftSize = 256;
        analyser.connect(outputCtx.destination);
        const timeDomainBuf = new Float32Array(analyser.fftSize);
        let lastRafMs = performance.now();

        const updateSpeakLevel = (nowMs: number) => {
          if (cancelled || !analyser) return;
          const dt = Math.max(0.001, Math.min(0.1, (nowMs - lastRafMs) / 1000));
          lastRafMs = nowMs;

          analyser.getFloatTimeDomainData(timeDomainBuf);
          const rawRms = computeTimeDomainRms(timeDomainBuf);
          const cadence = speechAnalyzer.update(rawRms, dt);
          speakingLevelRef.current = cadence.rms;

          levelRaf = requestAnimationFrame(updateSpeakLevel);
        };
        levelRaf = requestAnimationFrame(updateSpeakLevel);

        const sendAudioChunk = (samples: Float32Array) => {
          if (mutedRef.current) {
            return;
          }

          const activeWs = wsRef.current;
          if (!activeWs || activeWs.readyState !== WebSocket.OPEN || !inputCtx) return;
          const base64 = float32ToPcm16Base64(samples, inputCtx.sampleRate, 16000);
          if (base64) {
            activeWs.send(JSON.stringify({ audio: base64 }));
          }
        };

        const source = inputCtx.createMediaStreamSource(micStream);
        let wiredWorklet = false;
        if (inputCtx.audioWorklet) {
          try {
            workletBlobUrl = createLiveMicWorkletUrl();
            await inputCtx.audioWorklet.addModule(workletBlobUrl);
            if (!cancelled) {
              workletNode = new AudioWorkletNode(inputCtx, 'live-mic-pcm-processor');
              workletNode.port.onmessage = (event) => {
                if (event.data instanceof Float32Array) {
                  sendAudioChunk(event.data);
                }
              };
              source.connect(workletNode);
              wiredWorklet = true;
            }
          } catch {
            // Fallback cleanly to ScriptProcessorNode below
          }
        }

        if (!wiredWorklet && !cancelled) {
          scriptNode = inputCtx.createScriptProcessor(4096, 1, 1);
          source.connect(scriptNode);
          scriptNode.connect(inputCtx.destination);
          scriptNode.onaudioprocess = (e) => {
            sendAudioChunk(e.inputBuffer.getChannelData(0));
          };
        }

        connectLiveSocket();
      } catch (err) {
        failCall(
          err instanceof Error
            ? err.message
            : 'Microphone permission or Live API connection failed.'
        );
      }
    }

    void bootCall();

    return () => {
      cancelled = true;
      window.clearTimeout(connectTimer);
      window.clearTimeout(reconnectTimer);
      cancelAnimationFrame(levelRaf);
      stopQueuedPlayback();
      micStream?.getTracks().forEach((t) => t.stop());
      workletNode?.disconnect();
      scriptNode?.disconnect();
      if (workletBlobUrl) URL.revokeObjectURL(workletBlobUrl);
      if (wsRef.current) {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        wsRef.current.close(1000, 'User ended');
        wsRef.current = null;
      }
      inputCtx?.close().catch(() => {});
      outputCtx?.close().catch(() => {});
    };
  }, [open, soul.id, retryToken]);

  const handleLanguageChange = (nextLang: string) => {
    setLanguage(nextLang);
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({ language: nextLang }));
    }
  };

  if (!open) return null;

  const stageInfo = resolveSoulPortraitStage(soul);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Voice Call with ${soul.name}`}
      className="fixed inset-0 z-50 pt-safe pb-safe flex items-center justify-center bg-slate-900/55 dark:bg-black/85 backdrop-blur-sm p-3 sm:p-6"
    >
      <div className="relative flex h-[90dvh] max-h-full w-full max-w-3xl flex-col overflow-hidden rounded-3xl border border-[#E1E6F0] bg-white text-[#111318] dark:border-stone-800 dark:bg-[#141211] dark:text-stone-100 shadow-2xl">
        {/* Call Header */}
        <div className="flex items-center justify-between border-b border-[#E1E6F0] bg-[#F4F7FC] dark:border-stone-800/90 dark:bg-[#141211] px-4 py-3 sm:px-6">
          <div>
            <h2 className="font-serif text-lg font-medium text-[#111318] dark:text-stone-100">
              Voice Call · {soul.name}
            </h2>
            <p className="text-xs text-[#5F677A] dark:text-stone-400">
              {status === 'connecting'
                ? 'Connecting Gemini Live session…'
                : status === 'reconnecting'
                  ? `Reconnecting live session (attempt ${reconnectAttempt})…`
                  : status === 'live'
                    ? 'Live · Speak freely or interrupt anytime'
                    : 'Connection failed'}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5 rounded-xl border border-[#D9E0EC] bg-white dark:border-stone-800 dark:bg-stone-900 px-2.5 py-1.5">
              <Globe className="h-3.5 w-3.5 text-[#5F677A] dark:text-stone-400" />
              <select
                value={language}
                onChange={(e) => handleLanguageChange(e.target.value)}
                aria-label="Call spoken language"
                className="bg-transparent text-xs text-[#111318] dark:text-stone-200 outline-none"
              >
                {LANGUAGES.map((l) => (
                  <option key={l.code} value={l.code} className="bg-white text-[#111318] dark:bg-stone-900 dark:text-stone-200">
                    {l.label}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={handleHangUp}
              aria-label="Close call window"
              className="flex h-10 w-10 items-center justify-center rounded-xl border border-[#E1E6F0] bg-white text-[#5F677A] hover:bg-slate-900/5 hover:text-[#111318] dark:border-stone-800 dark:bg-transparent dark:text-stone-300 dark:hover:bg-stone-800"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* Living Portrait Stage */}
        <div className="relative flex-1 bg-[#0B0B0F] dark:bg-[#1A1614]">
          <LivingPortraitStage
            name={soul.name}
            portraitSrc={stageInfo.portraitSrc}
            fallbackSrc={stageInfo.starterPreset.imageSrc}
            accentColor={stageInfo.accentColor}
            eyeY={stageInfo.eyeY}
            mouthY={stageInfo.mouthY}
            interactive
            speakingLevelRef={speakingLevelRef}
            className="h-full w-full"
          />

          {/* Connecting / Reconnecting / Tool Status / Error Overlays */}
          {(status === 'connecting' || status === 'reconnecting') && (
            <div className="pointer-events-none absolute top-4 left-4 z-20 rounded-xl border border-white/15 bg-black/75 backdrop-blur-sm px-3 py-1.5 text-xs text-stone-100 flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-amber-400 animate-pulse" />
              <span>
                {status === 'reconnecting'
                  ? `${reconnectReason || 'Connection interrupted'} — reconnecting (attempt ${reconnectAttempt})…`
                  : 'Handshaking with Gemini Live…'}
              </span>
            </div>
          )}

          {activeToolStatus && (
            <div className="pointer-events-none absolute top-4 left-1/2 -translate-x-1/2 z-20 rounded-full border border-[#D94A56]/40 bg-[#121216]/90 backdrop-blur-md px-3.5 py-1.5 text-xs font-medium text-stone-100 shadow-lg flex items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-[#D94A56]" />
              <span>{activeToolStatus}</span>
            </div>
          )}

          {videoMode !== 'off' && (
            <div className="absolute top-4 right-4 z-20 w-32 sm:w-40 overflow-hidden rounded-2xl border border-white/15 bg-[#09090B] shadow-2xl">
              <video
                ref={videoElRef}
                muted
                playsInline
                autoPlay
                className="h-24 sm:h-28 w-full object-cover"
              />
              <div className="flex items-center justify-between bg-black/80 px-2 py-1 text-[10px] font-medium text-stone-200">
                <span className="flex items-center gap-1">
                  <span className="h-1.5 w-1.5 rounded-full bg-[#D94A56] animate-pulse" />
                  {videoMode === 'camera' ? 'Camera · 1 FPS' : 'Screen · 1 FPS'}
                </span>
                <button
                  type="button"
                  onClick={stopVideoCapture}
                  aria-label="Stop video sharing"
                  className="rounded p-0.5 text-stone-300 hover:bg-white/10 hover:text-white"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            </div>
          )}

          {videoError && (
            <div className="absolute inset-x-4 top-16 z-20 rounded-xl border border-amber-500/40 bg-amber-950/90 px-3 py-2 text-xs text-amber-100 flex items-center justify-between gap-2">
              <span>{videoError}</span>
              <button
                type="button"
                onClick={() => setVideoError(null)}
                aria-label="Dismiss video notice"
                className="text-amber-200 hover:text-white"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          )}

          {status === 'error' && errorMsg && (
            <div className="absolute inset-x-4 top-4 z-30 rounded-2xl border border-red-800/80 bg-red-950/95 px-4 py-3 text-xs text-red-100 shadow-xl flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-red-400 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setRetryToken((t) => t + 1)}
                className="px-3.5 py-2 rounded-xl bg-[#D94A56] text-white font-semibold flex items-center justify-center gap-1.5 shrink-0 hover:bg-[#C33B47]"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Retry
              </button>
            </div>
          )}

          {/* Live Transcripts */}
          <div className="pointer-events-none absolute inset-x-4 bottom-4 z-20 flex flex-col gap-1.5">
            {userCaption && (
              <div className="self-end rounded-2xl bg-white/95 text-[#111318] dark:bg-[#272320] dark:text-stone-200 px-3.5 py-2 text-xs shadow">
                You: {userCaption}
              </div>
            )}
            {soulCaption && (
              <div className="self-start rounded-2xl bg-[#D94A56] px-3.5 py-2 text-xs text-white shadow">
                {soul.name}: {soulCaption}
              </div>
            )}
          </div>
        </div>

        {/* Live Call Controls */}
        <div className="flex flex-wrap items-center justify-center gap-2.5 border-t border-[#E1E6F0] bg-[#F4F7FC] dark:border-stone-800/90 dark:bg-[#141211] px-4 py-3.5">
          <button
            type="button"
            onClick={() => setMuted((m) => !m)}
            className={`flex min-h-[44px] items-center gap-2 rounded-2xl px-4 text-xs font-medium transition ${
              muted
                ? 'bg-amber-50 text-amber-800 border border-amber-300 dark:bg-amber-600/20 dark:text-amber-300 dark:border-amber-500/40'
                : 'border border-[#E1E6F0] bg-white text-[#111318] hover:bg-[#F1F4FA] dark:border-transparent dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700'
            }`}
          >
            {muted ? <MicOff className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
            <span>{muted ? 'Unmute' : 'Mute'}</span>
          </button>

          <button
            type="button"
            onClick={() => void startVideoCapture('camera')}
            disabled={status !== 'live'}
            className={`flex min-h-[44px] items-center gap-2 rounded-2xl px-4 text-xs font-medium transition disabled:opacity-50 ${
              videoMode === 'camera'
                ? 'bg-[#D94A56]/15 text-[#D94A56] border border-[#D94A56]/40 dark:bg-[#D94A56]/20 dark:text-rose-200'
                : 'border border-[#E1E6F0] bg-white text-[#111318] hover:bg-[#F1F4FA] dark:border-transparent dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700'
            }`}
          >
            {videoMode === 'camera' ? (
              <VideoOff className="h-4 w-4" />
            ) : (
              <Camera className="h-4 w-4" />
            )}
            <span>{videoMode === 'camera' ? 'Stop Camera' : 'Share Camera'}</span>
          </button>

          <button
            type="button"
            onClick={() => void startVideoCapture('screen')}
            disabled={status !== 'live'}
            className={`flex min-h-[44px] items-center gap-2 rounded-2xl px-4 text-xs font-medium transition disabled:opacity-50 ${
              videoMode === 'screen'
                ? 'bg-[#D94A56]/15 text-[#D94A56] border border-[#D94A56]/40 dark:bg-[#D94A56]/20 dark:text-rose-200'
                : 'border border-[#E1E6F0] bg-white text-[#111318] hover:bg-[#F1F4FA] dark:border-transparent dark:bg-stone-800 dark:text-stone-200 dark:hover:bg-stone-700'
            }`}
          >
            {videoMode === 'screen' ? (
              <MonitorOff className="h-4 w-4" />
            ) : (
              <MonitorUp className="h-4 w-4" />
            )}
            <span>{videoMode === 'screen' ? 'Stop Screen' : 'Share Screen'}</span>
          </button>

          <button
            type="button"
            onClick={handleHangUp}
            className="flex min-h-[44px] items-center gap-2 rounded-2xl bg-red-600 px-5 text-xs font-semibold text-white hover:bg-red-700"
          >
            <PhoneOff className="h-4 w-4" />
            <span>End Call</span>
          </button>
        </div>
      </div>
    </div>
  );
}
