import { useEffect, useState } from 'react';
import {
  voiceAuditionPlayer,
  type VoiceAuditionState,
} from '../utils/voiceAuditionPlayer';

export function useVoiceAudition() {
  const [state, setState] = useState<VoiceAuditionState>(() =>
    voiceAuditionPlayer.getState()
  );

  useEffect(() => {
    const unsubscribe = voiceAuditionPlayer.subscribe((next) => {
      setState(next);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  return {
    playingVoiceId: state.playingVoiceId,
    loadingVoiceId: state.loadingVoiceId,
    auditionError: state.error,
    playVoice: (
      voiceId: string,
      options?: { text?: string; vocalDelivery?: string; voiceStyle?: string }
    ) => voiceAuditionPlayer.play(voiceId, options),
    stop: () => voiceAuditionPlayer.stop(),
    clearError: () => voiceAuditionPlayer.clearError(),
    toggleVoice: (
      voiceId: string,
      options?: { text?: string; vocalDelivery?: string; voiceStyle?: string }
    ) => {
      if (state.playingVoiceId === voiceId || state.loadingVoiceId === voiceId) {
        voiceAuditionPlayer.stop();
      } else {
        voiceAuditionPlayer.play(voiceId, options);
      }
    },
    isPlaying: (voiceId: string) => state.playingVoiceId === voiceId,
    isLoading: (voiceId: string) => state.loadingVoiceId === voiceId,
  };
}
