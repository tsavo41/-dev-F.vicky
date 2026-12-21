import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { CarteRosePlayer } from './components/CarteRosePlayer';
import { LoveVoicePanel } from './components/LoveVoicePanel';
import { PhotoSlideshowCard } from './components/PhotoSlideshowCard';
import { WaveformVisualizer } from './components/WaveformVisualizer';
import { EMBEDDED_VOICE } from './data/embeddedMedia';
import type { SpeechRecognitionLike, VoiceNoteMetadata } from './types/proposal';
import {
  getSpeechRecognitionConstructor,
  isSecureContextForMic,
  pickSupportedRecorderMimeType,
  supportsMediaRecording,
} from './utils/audioSupport';
import {
  clearVoiceNoteFromDb,
  detectBundledVoiceNote,
  loadVoiceNoteFromDb,
  saveVoiceNoteToDb,
} from './utils/voiceStorage';

interface ChatMessage {
  id: string;
  person: 'festus' | 'vicky';
  text?: string;
  audioUrl?: string;
}

interface SparkItem {
  id: number;
  emoji: string;
  left: string;
  duration: string;
  dx: string;
  delay: string;
}

const MELODY_NOTES = [
  392, 440, 523.25, 659.25, 523.25, 440, 392, 329.63, 349.23, 392, 440, 523.25, 440, 392, 349.23,
  329.63,
];

function classifyReply(text: string): 'yes' | 'no' | 'unsure' | 'other' {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .replace(/\s+/g, ' ');
  if (/\b(no|nope|nah|not now|i don t|i do not|never|can t|cannot|not ready)\b/.test(t)) {
    return 'no';
  }
  if (/\b(maybe|unsure|not sure|need time|think about|later|wait|too soon|not yet)\b/.test(t)) {
    return 'unsure';
  }
  if (/^(yes|yeah|yep|yup|absolutely|of course|i do|definitely|sure|i will|yes please)(\b|$)/.test(t)) {
    return 'yes';
  }
  return 'other';
}

function cleanForSpeech(text: string): string {
  return text
    .replace(/[\p{Emoji_Presentation}\p{Extended_Pictographic}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function pickPreferredVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices.length) return null;
  const malePattern =
    /\b(male|man|daniel|arthur|ryan|guy|david|george|oliver|aaron|alex|fred|james|liam|mark|paul|peter|thomas|william|rishi|lee|gordon|malcolm)\b/i;
  const femalePattern =
    /\b(female|woman|zira|samantha|victoria|karen|moira|tessa|fiona|veena|susan|hazel|linda|catherine|serena|amelie|alice|emma|amy|joanna|salli|kimberly|kendra|ivy|nicole|russel)\b/i;
  return (
    // 1. Best match: English voice explicitly labeled Male or a known male voice name
    voices.find(
      (v) => /^en/i.test(v.lang) && malePattern.test(v.name) && !femalePattern.test(v.name),
    ) ||
    // 2. Any English voice that isn't a known female voice
    voices.find((v) => /^en/i.test(v.lang) && !femalePattern.test(v.name)) ||
    // 3. Fallback to first English voice
    voices.find((v) => /^en/i.test(v.lang)) ||
    voices[0]
  );
}

const sleep = (ms: number) => new Promise((resolve) => window.setTimeout(resolve, ms));

export default function App() {
  // Voice note state (persisted in IndexedDB + auto-detects /audio/proposal.*)
  const [voiceNote, setVoiceNote] = useState<VoiceNoteMetadata | null>(null);
  const [activeBlob, setActiveBlob] = useState<Blob | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const objectUrlRef = useRef<string | null>(null);

  // Waveform & radio state
  const [analyser, setAnalyser] = useState<AnalyserNode | null>(null);
  const [voiceWaveActive, setVoiceWaveActive] = useState(false);
  const [voiceWaveMode, setVoiceWaveMode] = useState<'playback' | 'recording'>('playback');
  const [ytPlaying, setYtPlaying] = useState(false);
  const [ytPauseSignal, setYtPauseSignal] = useState(0);
  const [voicePauseSignal, setVoicePauseSignal] = useState(0);
  const [festusSpeaking, setFestusSpeaking] = useState(false);
  const [radioBadge, setRadioBadge] = useState<'STANDBY' | 'ON AIR' | 'LISTENING'>('STANDBY');
  const [radioCaption, setRadioCaption] = useState('Press Connect to start broadcasting');

  // Header toggles: background synthesized chime & AI voice reader (ON by default)
  const [musicOn, setMusicOn] = useState(false);
  const [musicLabel, setMusicLabel] = useState('♫ Chime off');
  const musicCtxRef = useRef<AudioContext | null>(null);
  const musicTimerRef = useRef<number | null>(null);
  const tuneIdxRef = useRef(0);

  const [voiceOn, setVoiceOn] = useState(true);
  const [voiceSupported, setVoiceSupported] = useState(true);
  const voiceOnRef = useRef(true);
  const preferredVoiceRef = useRef<SpeechSynthesisVoice | null>(null);

  // Conversation stages state
  const [stage, setStage] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [replyText, setReplyText] = useState('');
  const [choices, setChoices] = useState<string[]>([]);
  const [statusText, setStatusText] = useState("Start the conversation when you're ready.");
  const [startDisabled, setStartDisabled] = useState(false);
  const generationRef = useRef(0);
  const chatScrollRef = useRef<HTMLDivElement | null>(null);
  const replyInputRef = useRef<HTMLInputElement | null>(null);
  const chatAudioUrlsRef = useRef<string[]>([]);

  // Speech Recognition (en-KE) + MediaRecorder audio reply fallback
  const [micAvailable, setMicAvailable] = useState(true);
  const [recognizing, setRecognizing] = useState(false);
  const [isRecordingAudioReply, setIsRecordingAudioReply] = useState(false);
  const [micStatus, setMicStatus] = useState('Or type your answer above.');
  const recognizerRef = useRef<SpeechRecognitionLike | null>(null);
  const replyRecorderRef = useRef<MediaRecorder | null>(null);
  const replyStreamRef = useRef<MediaStream | null>(null);
  const replyChunksRef = useRef<Blob[]>([]);

  // Celebration sparks
  const [sparks, setSparks] = useState<SparkItem[]>([]);

  useEffect(() => {
    voiceOnRef.current = voiceOn;
  }, [voiceOn]);

  useEffect(() => {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
      setVoiceSupported(false);
    } else {
      preferredVoiceRef.current = pickPreferredVoice();
      window.speechSynthesis.onvoiceschanged = () => {
        preferredVoiceRef.current = pickPreferredVoice();
      };
    }
    const SR = getSpeechRecognitionConstructor();
    const canRec = supportsMediaRecording();
    setMicAvailable(Boolean(SR || canRec));
    if (!SR && !canRec) {
      setMicStatus('Speech recognition and audio recording are unavailable here. Please type instead.');
    }
    return () => {
      if (musicTimerRef.current !== null) window.clearInterval(musicTimerRef.current);
      if (musicCtxRef.current) musicCtxRef.current.close().catch(() => undefined);
      if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      if (recognizerRef.current) {
        try {
          recognizerRef.current.abort();
        } catch {
          // Ignore
        }
      }
      if (replyRecorderRef.current && replyRecorderRef.current.state !== 'inactive') {
        try {
          replyRecorderRef.current.stop();
        } catch {
          // Ignore
        }
      }
      if (replyStreamRef.current) {
        replyStreamRef.current.getTracks().forEach((t) => t.stop());
      }
      chatAudioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
      chatAudioUrlsRef.current = [];
    };
  }, []);

  useEffect(() => {
    if (chatScrollRef.current) {
      chatScrollRef.current.scrollTop = chatScrollRef.current.scrollHeight;
    }
  }, [messages]);

  // Hydrate voice note from IndexedDB or /audio/proposal.*
  const replaceObjectUrl = useCallback((nextBlob: Blob | null, staticUrl?: string) => {
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    if (nextBlob) {
      const url = URL.createObjectURL(nextBlob);
      objectUrlRef.current = url;
      setAudioUrl(url);
    } else if (staticUrl) {
      setAudioUrl(staticUrl);
    } else {
      setAudioUrl(null);
    }
  }, []);

  useEffect(() => {
    let active = true;
    async function hydrate() {
      const stored = await loadVoiceNoteFromDb();
      if (!active) return;
      if (stored) {
        setVoiceNote(stored.metadata);
        setActiveBlob(stored.blob);
        replaceObjectUrl(stored.blob);
        return;
      }
      const trimmedEmbedded = EMBEDDED_VOICE.trim();
      if (trimmedEmbedded) {
        setVoiceNote({
          id: 'embedded-voice-note',
          name: 'Festus Voice Note (embedded)',
          mimeType: trimmedEmbedded.startsWith('data:audio/mp3') ? 'audio/mpeg' : 'audio/webm',
          sizeBytes: 0,
          durationSec: 0,
          sourceKind: 'bundled',
          savedAt: new Date().toISOString(),
          url: trimmedEmbedded,
        });
        setActiveBlob(null);
        replaceObjectUrl(null, trimmedEmbedded);
        return;
      }
      const bundled = await detectBundledVoiceNote();
      if (!active) return;
      if (bundled?.url) {
        setVoiceNote(bundled);
        setActiveBlob(null);
        replaceObjectUrl(null, bundled.url);
      }
    }
    void hydrate();
    return () => {
      active = false;
      if (objectUrlRef.current) {
        URL.revokeObjectURL(objectUrlRef.current);
        objectUrlRef.current = null;
      }
    };
  }, [replaceObjectUrl]);

  const handleSaveVoiceBlob = useCallback(
    async (
      blob: Blob,
      name: string,
      sourceKind: 'recorded' | 'uploaded',
      durationSec: number,
    ) => {
      const metadata: VoiceNoteMetadata = {
        id: `${sourceKind}-${Date.now()}`,
        name,
        mimeType: blob.type || 'audio/webm',
        sizeBytes: blob.size,
        durationSec,
        sourceKind,
        savedAt: new Date().toISOString(),
      };
      setVoiceNote(metadata);
      setActiveBlob(blob);
      replaceObjectUrl(blob);
      await saveVoiceNoteToDb({ metadata, blob });
    },
    [replaceObjectUrl],
  );

  const handleRemoveVoiceNote = useCallback(async () => {
    await clearVoiceNoteFromDb();
    const bundled = await detectBundledVoiceNote();
    if (bundled?.url) {
      setVoiceNote(bundled);
      setActiveBlob(null);
      replaceObjectUrl(null, bundled.url);
    } else {
      setVoiceNote(null);
      setActiveBlob(null);
      replaceObjectUrl(null);
    }
  }, [replaceObjectUrl]);

  // Background soft sine chime toggle (exact original notes!)
  const toggleMelody = async () => {
    if (musicTimerRef.current !== null) {
      window.clearInterval(musicTimerRef.current);
      musicTimerRef.current = null;
      setMusicOn(false);
      setMusicLabel('♫ Chime off');
      return;
    }
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) throw new Error('No audio');
      if (!musicCtxRef.current) musicCtxRef.current = new AC();
      await musicCtxRef.current.resume();

      const playNote = () => {
        const ctx = musicCtxRef.current;
        if (!ctx) return;
        const t = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = MELODY_NOTES[tuneIdxRef.current++ % MELODY_NOTES.length];
        gain.gain.setValueAtTime(0.0001, t);
        gain.gain.exponentialRampToValueAtTime(0.02, t + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.35);
        osc.connect(gain).connect(ctx.destination);
        osc.start(t);
        osc.stop(t + 0.37);
      };

      playNote();
      musicTimerRef.current = window.setInterval(playNote, 420);
      setMusicOn(true);
      setMusicLabel('♫ Chime on');
    } catch {
      setMusicLabel('Chime unavailable');
    }
  };

  const toggleVoice = () => {
    if (!voiceSupported) return;
    setVoiceOn((prev) => {
      const next = !prev;
      if (!next && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
      }
      return next;
    });
  };

  const speakAndWait = (text: string): Promise<void> => {
    return new Promise((resolve) => {
      const reduced =
        typeof window !== 'undefined' &&
        window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (
        !voiceOnRef.current ||
        typeof window === 'undefined' ||
        !('speechSynthesis' in window)
      ) {
        window.setTimeout(resolve, reduced ? 10 : 650);
        return;
      }
      window.speechSynthesis.cancel();
      if (!preferredVoiceRef.current) {
        preferredVoiceRef.current = pickPreferredVoice();
      }
      const spoken = cleanForSpeech(text);
      if (!spoken) {
        resolve();
        return;
      }
      const u = new SpeechSynthesisUtterance(spoken);
      if (preferredVoiceRef.current) u.voice = preferredVoiceRef.current;
      u.rate = 0.90;
      u.pitch = 0.88; // Deeper, warmer male vocal register

      let finished = false;
      const done = () => {
        if (!finished) {
          finished = true;
          resolve();
        }
      };
      u.onend = done;
      u.onerror = done;
      window.setTimeout(done, Math.max(2500, spoken.length * 85));
      try {
        window.speechSynthesis.speak(u);
      } catch {
        done();
      }
    });
  };

  const stopListening = useCallback(() => {
    if (recognizerRef.current) {
      try {
        recognizerRef.current.abort();
      } catch {
        // Ignore
      }
      recognizerRef.current = null;
    }
    if (replyRecorderRef.current && replyRecorderRef.current.state !== 'inactive') {
      try {
        replyRecorderRef.current.stop();
      } catch {
        // Ignore
      }
    }
    setRecognizing(false);
    setIsRecordingAudioReply(false);
  }, []);

  const triggerSparkle = () => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) return;

    const emojis = ['💖', '✨', '🌹', '💍', '🎉'];
    const batch: SparkItem[] = Array.from({ length: 65 }, (_, i) => ({
      id: Date.now() + i,
      emoji: emojis[Math.floor(Math.random() * emojis.length)],
      left: `${Math.random() * 100}%`,
      duration: `${3 + Math.random() * 3}s`,
      dx: `${Math.round(Math.random() * 250 - 125)}px`,
      delay: `${i * 0.03}s`,
    }));
    setSparks(batch);
    window.setTimeout(() => setSparks([]), 7500);
  };

  const appendChat = (person: 'festus' | 'vicky', text: string) => {
    setMessages((prev) => [...prev, { id: `${person}-${Date.now()}-${Math.random()}`, person, text }]);
  };

  const appendAudioReplyBubble = (blobUrl: string) => {
    chatAudioUrlsRef.current.push(blobUrl);
    setMessages((prev) => [
      ...prev,
      { id: `vicky-audio-${Date.now()}-${Math.random()}`, person: 'vicky', audioUrl: blobUrl },
    ]);
  };

  const festusSay = async (text: string, gen: number) => {
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    setBusy(true);
    setFestusSpeaking(true);
    setRadioBadge('ON AIR');
    setRadioCaption('Festus is speaking…');
    await sleep(reduced ? 10 : 350);
    if (gen !== generationRef.current) return;
    appendChat('festus', text);
    // Keep radio wave active for the full spoken sentence
    await speakAndWait(text);
    if (gen !== generationRef.current) return;
    setFestusSpeaking(false);
    setRadioBadge('LISTENING');
    setRadioCaption('Vicky, your turn to reply by voice or text');
    setBusy(false);
    window.requestAnimationFrame(() => replyInputRef.current?.focus());
  };

  const beginConversation = async () => {
    const gen = ++generationRef.current;
    stopListening();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      preferredVoiceRef.current = pickPreferredVoice();
    }
    setStage(0);
    setBusy(true);
    chatAudioUrlsRef.current.forEach((url) => URL.revokeObjectURL(url));
    chatAudioUrlsRef.current = [];
    setMessages([]);
    setReplyText('');
    setChoices([]);
    setStatusText('Connecting the love frequency...');
    setStartDisabled(true);

    document.getElementById('conversation')?.scrollIntoView({ behavior: 'smooth', block: 'start' });

    await festusSay('Hello Vicky ❤️ Can you hear me on our special love frequency?', gen);
    if (gen !== generationRef.current) return;
    setChoices(['Hello Festus! ❤️', 'Yes, I can hear you', 'Hi 😊']);
    setStatusText('Vicky: reply in your own words or tap a suggestion.');
  };

  const handleReplySubmit = async (rawText: string) => {
    const text = rawText.trim();
    if (!text || text.length > 400 || busy || stage < 0 || stage === 4) return;
    const gen = generationRef.current;

    stopListening();
    setBusy(true);
    appendChat('vicky', text);
    setReplyText('');
    setChoices([]);

    if (stage === 0) {
      setStage(1);
      await festusSay(
        'Your voice makes my day brighter, Vicky. Can I tell you something from my heart?',
        gen,
      );
      if (gen !== generationRef.current) return;
      setChoices(['Of course ❤️', 'Tell me', 'I’m listening']);
      setStatusText('Vicky: reply to Festus.');
    } else if (stage === 1) {
      setStage(2);
      await festusSay(
        'These past two months have been so special to me. I love how we’re getting to know each other, one moment at a time.',
        gen,
      );
      if (gen !== generationRef.current) return;
      await festusSay(
        'I’ve been dreaming about our future. Would you like to hear my biggest question?',
        gen,
      );
      if (gen !== generationRef.current) return;
      setChoices(['Yes, tell me 💕', 'I’m curious', 'Go ahead']);
      setStatusText('Vicky: reply to continue.');
    } else if (stage === 2) {
      setStage(3);
      await festusSay(
        'Vicky Karimi, I know forever is built day by day. I promise to keep listening, learning and choosing you. Will you marry me? 💍❤️',
        gen,
      );
      if (gen !== generationRef.current) return;
      setChoices(['Yes! 💍', 'Maybe, I need time', 'No, I’m not ready']);
      setStatusText('Vicky: there is no wrong answer. Reply honestly.');
    } else if (stage === 3) {
      const result = classifyReply(text);
      if (result === 'yes') {
        setStage(4);
        await festusSay(
          'Vicky! ❤️ You just made me so happy. Let’s build our future together, one beautiful day at a time. Love, Festus. 💍',
          gen,
        );
        if (gen !== generationRef.current) return;
        triggerSparkle();
        setStatusText('A beautiful yes! Conversation complete.');
        setRadioCaption('Transmission complete. You can restart anytime.');
        setRadioBadge('STANDBY');
        setBusy(true); // Lock reply input like original
      } else if (result === 'no') {
        setStage(4);
        await festusSay(
          'Thank you for being honest with me, Vicky. ❤️ I respect your answer, and I don’t want you to feel pressured. You deserve to choose what feels right for you.',
          gen,
        );
        if (gen !== generationRef.current) return;
        setStatusText('Her answer is respected. Conversation complete.');
        setRadioCaption('Transmission complete. You can restart anytime.');
        setRadioBadge('STANDBY');
        setBusy(true);
      } else if (result === 'unsure') {
        setStage(4);
        await festusSay(
          'Take all the time you need, Vicky. ❤️ There is no rush and no pressure. We can talk about how we both feel when you’re ready.',
          gen,
        );
        if (gen !== generationRef.current) return;
        setStatusText('Space to think. Conversation complete.');
        setRadioCaption('Transmission complete. You can restart anytime.');
        setRadioBadge('STANDBY');
        setBusy(true);
      } else {
        setStage(3);
        await festusSay(
          'I hear you, Vicky. ❤️ I don’t want to assume what you mean. Would you like to say yes, no, or that you need more time?',
          gen,
        );
        if (gen !== generationRef.current) return;
        setChoices(['Yes! 💍', 'No', 'I need more time']);
        setStatusText('Festus is asking for clarification, not assuming a yes.');
      }
    }
  };

  const handleFormSubmit = (e: FormEvent) => {
    e.preventDefault();
    void handleReplySubmit(replyText);
  };

  const handleMicClick = async () => {
    if (busy || stage < 0 || stage === 4) return;
    if (recognizing || isRecordingAudioReply) {
      stopListening();
      setMicStatus('Stopped listening. You can type or press Send.');
      return;
    }

    if (!isSecureContextForMic()) {
      setMicStatus('Microphone requires HTTPS or localhost. Please type your reply instead.');
      return;
    }

    // 1. Trigger native browser mic permission dialog first
    let micStream: MediaStream;
    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error('Browser does not support microphone access.');
      }
      setMicStatus('Requesting microphone permission...');
      micStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const inIframe = typeof window !== 'undefined' && window.self !== window.top;
      const errName = err && typeof err === 'object' && 'name' in err ? String((err as { name: string }).name) : 'Error';
      setMicStatus(
        inIframe
          ? 'Mic blocked inside the preview sandbox. Open the published HTTPS link in a full browser tab to use the mic!'
          : `Microphone permission denied (${errName}). Please allow mic access in your browser bar.`,
      );
      return;
    }

    // 2. If SpeechRecognition (Speech-to-Text) is supported, release raw stream and auto-send on end
    const SR = getSpeechRecognitionConstructor();
    if (SR) {
      micStream.getTracks().forEach((track) => track.stop());
      const gen = generationRef.current;
      let latestTranscript = '';
      let finalTranscript = '';
      try {
        const rec = new SR();
        rec.lang = 'en-KE';
        rec.interimResults = true;
        rec.continuous = false;

        rec.onresult = (event) => {
          if (gen !== generationRef.current) return;
          let interim = '';
          for (let i = event.resultIndex; i < event.results.length; i++) {
            const piece = event.results[i]?.[0]?.transcript ?? '';
            if (event.results[i]?.isFinal) finalTranscript += piece;
            else interim += piece;
          }
          const combined = (finalTranscript || interim).trim();
          latestTranscript = combined;
          if (combined) {
            setReplyText(combined);
            setMicStatus(`Hearing: "${combined}"...`);
          }
        };
        rec.onerror = (event) => {
          if (gen !== generationRef.current) return;
          setMicStatus(
            event.error === 'not-allowed'
              ? 'Mic blocked inside iframe preview — works once deployed to HTTPS!'
              : `Mic issue (${event.error}). You can type your reply above.`,
          );
        };
        rec.onend = () => {
          if (gen !== generationRef.current) return;
          setRecognizing(false);
          recognizerRef.current = null;
          if (latestTranscript && stage >= 0 && stage !== 4) {
            setMicStatus('Sent your voice reply! Listening to Festus...');
            void handleReplySubmit(latestTranscript);
          }
        };

        recognizerRef.current = rec;
        setRecognizing(true);
        setMicStatus('Listening... speak your reply now!');
        rec.start();
      } catch {
        setRecognizing(false);
        setMicStatus('Could not start speech recognition. Type your reply above.');
      }
      return;
    }

    // 3. Fallback: record an actual audio voice reply bubble with MediaRecorder (e.g., Firefox)
    try {
      replyStreamRef.current = micStream;
      replyChunksRef.current = [];
      const currentStage = stage;
      const mime = pickSupportedRecorderMimeType();
      const recorder = mime
        ? new MediaRecorder(micStream, { mimeType: mime })
        : new MediaRecorder(micStream);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) replyChunksRef.current.push(ev.data);
      };

      recorder.onstop = () => {
        micStream.getTracks().forEach((t) => t.stop());
        replyStreamRef.current = null;
        replyRecorderRef.current = null;
        setIsRecordingAudioReply(false);

        const resolvedMime = recorder.mimeType || mime || 'audio/webm';
        const blob = new Blob(replyChunksRef.current, { type: resolvedMime });
        replyChunksRef.current = [];
        if (blob.size > 200) {
          const url = URL.createObjectURL(blob);
          appendAudioReplyBubble(url);
          if (currentStage === 3) {
            setMicStatus('Voice recorded! Tap Yes, Maybe, or No below so Festus hears your answer.');
          } else {
            setMicStatus('Voice sent! Festus is responding...');
            void handleReplySubmit('(Sent a voice message ❤️)');
          }
        } else {
          setMicStatus('Recording was too short. Try again or type your reply above.');
        }
      };

      replyRecorderRef.current = recorder;
      setIsRecordingAudioReply(true);
      setMicStatus('Recording your voice... tap Stop & Send when done.');
      recorder.start();
    } catch {
      micStream.getTracks().forEach((t) => t.stop());
      setIsRecordingAudioReply(false);
      setMicStatus('Voice recording unavailable in this browser. Please type above.');
    }
  };

  const handleVoiceActivityChange = useCallback(
    (active: boolean, mode: 'playback' | 'recording', caption: string) => {
      setVoiceWaveActive(active);
      setVoiceWaveMode(mode);
      setRadioBadge(active ? 'ON AIR' : 'STANDBY');
      setRadioCaption(caption);
    },
    [],
  );

  const handleCarteRoseChange = useCallback((playing: boolean, caption?: string) => {
    setYtPlaying(playing);
    if (playing) {
      setVoiceWaveActive(false);
      setVoicePauseSignal((n) => n + 1);
    }
    setRadioBadge(playing ? 'ON AIR' : 'STANDBY');
    if (caption) setRadioCaption(caption);
  }, []);

  const inputDisabled = busy || stage < 0 || stage === 4;
  const ambientActive = !voiceWaveActive && (ytPlaying || festusSpeaking);

  return (
    <>
      {/* Gentle confetti/heart sparkle overlay on Yes */}
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 z-10 overflow-hidden"
      >
        {sparks.map((s) => (
          <span
            key={s.id}
            className="love-spark"
            style={
              {
                left: s.left,
                animationDuration: s.duration,
                animationDelay: s.delay,
                '--dx': s.dx,
              } as React.CSSProperties
            }
          >
            {s.emoji}
          </span>
        ))}
      </div>

      <main className="mx-auto max-w-[1080px] px-4 pt-[22px] pb-[70px]">
        {/* Original Header */}
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="love-overline">&lt;LOVE /&gt; Built by Festus</div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={toggleMelody}
              aria-pressed={musicOn}
              className="love-btn secondary text-sm"
            >
              {musicLabel}
            </button>
            <button
              type="button"
              onClick={toggleVoice}
              aria-pressed={voiceOn}
              disabled={!voiceSupported}
              className="love-btn secondary text-sm"
            >
              {!voiceSupported
                ? 'AI Voice unavailable'
                : voiceOn
                  ? '🔊 AI Voice on'
                  : '🔇 AI Voice off'}
            </button>
          </div>
        </header>

        {/* Original Hero */}
        <section className="pt-9 pb-10 text-center sm:pt-[55px]">
          <div className="love-overline">Two months of us · One special frequency</div>
          <h1 className="love-heading my-3.5 text-[clamp(40px,8vw,82px)] text-[#ffd2e4]">
            For Vicky Karimi ❤️
          </h1>
          <p className="mx-auto mb-6 max-w-[640px] text-lg text-[#dbc5d8]">
            A little romantic radio conversation, coded by Festus, with one very big question at the
            end.
          </p>
          <button
            type="button"
            onClick={beginConversation}
            disabled={startDisabled}
            className="love-btn text-base"
          >
            📡 Connect to our love frequency
          </button>
        </section>

        {/* Original Two-Column Layout */}
        <div
          id="conversation"
          className="grid grid-cols-1 gap-5 md:grid-cols-[minmax(0,1.3fr)_minmax(270px,0.7fr)]"
        >
          {/* Left: Love Radio + Real Voice Note + Carte Rose + Chat */}
          <section className="love-card">
            <div className="love-overline">01 / Love radio</div>
            <h2 className="love-heading mt-2.5 mb-4 text-[28px] text-[#ffcee0]">Festus ⇄ Vicky</h2>

            <div className="love-radio">
              <div className="flex items-center justify-between gap-2.5">
                <span className="font-mono text-[13px] font-bold text-[#ffe5ad]">FM LOVE.∞</span>
                <span className="text-xs text-[#a9f2d0]">● {radioBadge}</span>
              </div>

              <div className="my-2">
                <WaveformVisualizer
                  analyser={analyser}
                  isAudioActive={voiceWaveActive}
                  isAmbientActive={ambientActive}
                  mode={voiceWaveMode}
                  barCount={27}
                  height={76}
                  ariaLabel={
                    voiceWaveActive
                      ? 'Live Web Audio API waveform synced to Festus voice note'
                      : 'Love radio waveform on standby'
                  }
                />
              </div>

              <p className="mt-1.5 text-xs text-[#dbc5d8]" aria-live="polite">
                {radioCaption}
              </p>

              {/* Upgraded Real Voice-Note Recorder / Uploader / Player */}
              <LoveVoicePanel
                voiceNote={voiceNote}
                activeBlob={activeBlob}
                audioUrl={audioUrl}
                onSaveVoiceBlob={handleSaveVoiceBlob}
                onRemoveVoiceNote={handleRemoveVoiceNote}
                onAnalyserChange={setAnalyser}
                onVoiceActivityChange={handleVoiceActivityChange}
                onBeforeVoicePlay={() => setYtPauseSignal((n) => n + 1)}
                pauseSignal={voicePauseSignal}
              />

              {/* Preserved Official Carte Rose — Ferre Gola YouTube Player */}
              <CarteRosePlayer
                onPlaybackChange={handleCarteRoseChange}
                pauseSignal={ytPauseSignal}
              />
            </div>

            {/* Chat Log */}
            <div
              ref={chatScrollRef}
              role="log"
              aria-label="Love conversation"
              aria-live="polite"
              className="mt-[18px] flex min-h-[240px] max-h-[390px] flex-col gap-2.5 overflow-y-auto rounded-[15px] bg-[#0d0d1b] p-3.5"
            >
              {messages.length === 0 ? (
                <div className="text-xs text-[#dbc5d8]">Your conversation will appear here.</div>
              ) : (
                messages.map((m) => (
                  <div key={m.id} className={`love-bubble ${m.person}`}>
                    <span className="mb-0.5 block text-[11px] font-bold text-[#ffdfb8]">
                      {m.audioUrl
                        ? '📻 Vicky (Voice Reply)'
                        : m.person === 'festus'
                          ? '🎙️ Festus'
                          : '📻 Vicky'}
                    </span>
                    {m.audioUrl ? (
                      <audio controls src={m.audioUrl} className="mt-1 max-w-full" />
                    ) : (
                      m.text
                    )}
                  </div>
                ))
              )}
            </div>

            {/* Reply Form */}
            <form onSubmit={handleFormSubmit} className="mt-3.5 flex gap-2">
              <input
                ref={replyInputRef}
                type="text"
                maxLength={400}
                autoComplete="off"
                value={replyText}
                onChange={(e) => setReplyText(e.target.value)}
                placeholder="Vicky, type your reply here..."
                aria-label="Vicky's reply"
                disabled={inputDisabled}
                required
                className="min-w-0 flex-1 rounded-xl border border-[#ffc2da78] bg-[#130f22] px-3.5 py-3 text-white placeholder:text-[#dbc5d880]"
              />
              <button type="submit" disabled={inputDisabled} className="love-btn shrink-0 text-sm">
                Send ➤
              </button>
            </form>

            {/* Speech Recognition (en-KE) for Vicky's replies */}
            <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={handleMicClick}
                disabled={inputDisabled || !micAvailable}
                className={`love-btn secondary text-sm ${recognizing || isRecordingAudioReply ? 'recording' : ''}`}
              >
                {!micAvailable
                  ? '🎤 Voice input unavailable'
                  : isRecordingAudioReply
                    ? '⏹ Stop & Send Voice'
                    : recognizing
                      ? '⏹ Stop speaking'
                      : '🎤 Speak / Record reply'}
              </button>
              <span className="min-w-[150px] flex-1 text-xs text-[#dbc5d8]" aria-live="polite">
                {micStatus}
              </span>
            </div>

            <div className="mx-0.5 my-2.5 min-h-[21px] text-[13px] text-[#dbc5d8]" aria-live="polite">
              {statusText}
            </div>

            {/* Suggested Reply Buttons */}
            {choices.length > 0 && (
              <div className="mt-2.5 flex flex-wrap gap-2" aria-label="Suggested replies">
                {choices.map((label) => (
                  <button
                    key={label}
                    type="button"
                    onClick={() => void handleReplySubmit(label)}
                    className="min-h-[40px] rounded-[20px] border border-[#ffc7db70] bg-[#ffffff13] px-3.5 py-1.5 text-sm text-[#ffe4ef] transition-colors hover:bg-[#ffffff2c]"
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}

            <div className="mt-3.5">
              <button
                type="button"
                onClick={beginConversation}
                className="love-btn secondary text-sm"
              >
                ↻ Restart conversation
              </button>
            </div>
          </section>

          {/* Right: Exact Original Sidebar Story & Photo Slideshow */}
          <PhotoSlideshowCard />
        </div>

        <footer className="py-7 text-center text-[13px] text-[#dbc5d8]">
          git commit -m &quot;Festus chooses Vicky, every day&quot; ❤️
        </footer>
      </main>
    </>
  );
}
