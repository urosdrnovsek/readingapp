import type { Language } from './content';

import languageRegistry from './languages.json';

export const speechRates = [0.65, 0.8, 1] as const;
export type SpeechRate = typeof speechRates[number];
export type SpeechStatus = 'idle' | 'playing' | 'paused' | 'error';

export function createSpeech(onChange: (status: SpeechStatus) => void) {
  const engine = window.speechSynthesis;
  let active: SpeechSynthesisUtterance | undefined;

  function voiceFor(language: Language) {
    const matching = engine?.getVoices().filter(voice =>
      voice.localService && voice.lang.toLowerCase().split(/[-_]/)[0] === language,
    );
    return matching?.find(voice => voice.lang.replaceAll('_', '-').toLowerCase() === languageRegistry[language].voiceLocale.toLowerCase())
      ?? matching?.find(voice => voice.default) ?? matching?.[0];
  }

  function stop() {
    if (!active) return;
    active = undefined;
    engine.cancel();
    if (engine.paused) engine.resume();
    onChange('idle');
  }

  function pause() {
    if (!active) return;
    engine.pause();
    onChange('paused');
  }

  function resume() {
    if (!active) return;
    engine.resume();
    onChange('playing');
  }

  function play(text: string, language: Language, rate: SpeechRate, onEnd?: () => void) {
    stop();
    const voice = voiceFor(language);
    if (!voice || !text.trim()) return false;

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.voice = voice;
    utterance.lang = voice.lang;
    utterance.rate = rate;
    active = utterance;
    const settle = (status: 'idle' | 'error') => {
      if (active !== utterance) return;
      active = undefined;
      if (engine.paused) engine.resume();
      onChange(status);
      if (status === 'idle') onEnd?.();
    };
    utterance.onend = () => settle('idle');
    utterance.onerror = () => settle('error');
    onChange('playing');
    try {
      engine.speak(utterance);
    } catch {
      settle('error');
    }
    return true;
  }

  engine?.addEventListener('voiceschanged', () => {
    if (!active) onChange('idle');
  });
  return { voiceFor, play, pause, resume, stop };
}
