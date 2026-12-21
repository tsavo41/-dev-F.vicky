import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Download,
  Mic,
  Pause,
  Play,
  RotateCcw,
  Square,
  Trash2,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { AudioPlaybackState, VoiceNoteMetadata } from '../types/proposal';
import {
  describeMicError,
  formatBytes,
  formatDuration,
  getFileExtensionForMime,
  isAcceptedAudioFile,
  isSecureContextForMic,
  pickSupportedRecorderMimeType,
  probeAudioDuration,
  supportsMediaRecording,
} from '../utils/audioSupport';

interface LoveVoicePanelProps {
  voiceNote: VoiceNoteMetadata | null;
  activeBlob: Blob | null;
  audioUrl: string | null;
  onSaveVoiceBlob: (
    blob: Blob,
    name: string,
    sourceKind: 'recorded' | 'uploaded',
    durationSec: number,
  ) => Promise<void>;
  onRemoveVoiceNote: () => Promise<void>;
  onAnalyserChange: (analyser: AnalyserNode | null) => void;
  onVoiceActivityChange: (active: boolean, mode: 'playback' | 'recording', caption: string) => void;
  onBeforeVoicePlay: () => void;
  pauseSignal?: number;
}

type VoiceTab = 'player' | 'record' | 'upload' | 'publish';

export function LoveVoicePanel({
  voiceNote,
  activeBlob,
  audioUrl,
  onSaveVoiceBlob,
  onRemoveVoiceNote,
  onAnalyserChange,
  onVoiceActivityChange,
  onBeforeVoicePlay,
  pauseSignal = 0,
}: LoveVoicePanelProps) {
  const [tab, setTab] = useState<VoiceTab>('player');
  const [notice, setNotice] = useState<{ kind: 'info' | 'error' | 'success'; text: string } | null>(null);

  // Playback state & Web Audio API refs (single graph per <audio> element)
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const silentPauseRef = useRef(false);
  const playCtxRef = useRef<AudioContext | null>(null);
  const sourceNodeRef = useRef<MediaElementAudioSourceNode | null>(null);
  const gainNodeRef = useRef<GainNode | null>(null);
  const playAnalyserRef = useRef<AnalyserNode | null>(null);

  const [playbackState, setPlaybackState] = useState<AudioPlaybackState>('empty');
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(0.92);
  const [isMuted, setIsMuted] = useState(false);

  // Recording state & MediaRecorder refs (separate AnalyserNode, zero speaker feedback)
  const [recState, setRecState] = useState<'idle' | 'recording' | 'paused' | 'saving'>('idle');
  const [recSeconds, setRecSeconds] = useState(0);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const micCtxRef = useRef<AudioContext | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const timerRef = useRef<number | null>(null);
  const startedAtRef = useRef(0);
  const accumulatedMsRef = useRef(0);
  const discardRef = useRef(false);

  // Upload state
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isSavingFile, setIsSavingFile] = useState(false);

  // Sync volume/mute safely across Android & iOS
  useEffect(() => {
    const effective = isMuted ? 0 : volume;
    if (gainNodeRef.current && playCtxRef.current) {
      gainNodeRef.current.gain.setTargetAtTime(effective, playCtxRef.current.currentTime, 0.02);
    }
    if (audioRef.current) {
      audioRef.current.volume = gainNodeRef.current ? 1 : effective;
      audioRef.current.muted = isMuted;
    }
  }, [volume, isMuted]);

  // Load audio source when voice note changes
  useEffect(() => {
    const el = audioRef.current;
    setCurrentTime(0);
    if (!audioUrl || !voiceNote) {
      if (el) {
        el.pause();
        el.removeAttribute('src');
        el.load();
      }
      setDuration(0);
      setPlaybackState('empty');
      return;
    }

    setDuration(voiceNote.durationSec > 0 ? voiceNote.durationSec : 0);
    setPlaybackState('standby');
    if (el) {
      el.pause();
      el.src = audioUrl;
      el.load();
    }
  }, [audioUrl, voiceNote]);

  // Pause voice note automatically whenever Carte Rose starts playing
  useEffect(() => {
    if (pauseSignal > 0 && audioRef.current && !audioRef.current.paused) {
      silentPauseRef.current = true;
      audioRef.current.pause();
      setPlaybackState('paused');
    }
  }, [pauseSignal]);

  const stopMicResources = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => t.stop());
      micStreamRef.current = null;
    }
    if (micCtxRef.current) {
      micCtxRef.current.close().catch(() => undefined);
      micCtxRef.current = null;
    }
    if (playAnalyserRef.current) {
      onAnalyserChange(playAnalyserRef.current);
    } else {
      onAnalyserChange(null);
    }
  }, [onAnalyserChange]);

  useEffect(() => {
    return () => {
      discardRef.current = true;
      if (mediaRecorderRef.current && mediaRecorderRef.current.state !== 'inactive') {
        try {
          mediaRecorderRef.current.stop();
        } catch {
          // Ignore teardown error
        }
      }
      stopMicResources();
      if (playCtxRef.current) {
        playCtxRef.current.close().catch(() => undefined);
        playCtxRef.current = null;
      }
    };
  }, [stopMicResources]);

  const ensurePlaybackGraph = useCallback(async () => {
    const el = audioRef.current;
    if (!el) return;
    try {
      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AC) return;

      if (!playCtxRef.current) {
        const ctx = new AC();
        const analyserNode = ctx.createAnalyser();
        analyserNode.fftSize = 128;
        analyserNode.smoothingTimeConstant = 0.78;
        analyserNode.minDecibels = -85;
        analyserNode.maxDecibels = -18;

        const gainNode = ctx.createGain();
        gainNode.gain.value = isMuted ? 0 : volume;

        const source = ctx.createMediaElementSource(el);
        source.connect(gainNode);
        gainNode.connect(analyserNode);
        analyserNode.connect(ctx.destination);

        playCtxRef.current = ctx;
        sourceNodeRef.current = source;
        gainNodeRef.current = gainNode;
        playAnalyserRef.current = analyserNode;
      }
      onAnalyserChange(playAnalyserRef.current);
      if (playCtxRef.current.state === 'suspended') {
        await playCtxRef.current.resume();
      }
    } catch {
      // Allow native <audio> playback even if Web Audio routing fails
    }
  }, [isMuted, onAnalyserChange, volume]);

  const handlePlay = useCallback(async () => {
    const el = audioRef.current;
    if (!el || !audioUrl) {
      setNotice({
        kind: 'info',
        text: 'Record your voice or upload an MP3, WAV, or WebM file first.',
      });
      setTab('record');
      return;
    }

    setNotice(null);
    onBeforeVoicePlay();

    try {
      await ensurePlaybackGraph();
      if (el.ended) {
        el.currentTime = 0;
        setCurrentTime(0);
      }
      await el.play();
      setPlaybackState('playing');
      onVoiceActivityChange(true, 'playback', 'Festus’s recorded voice is transmitting…');
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'NotAllowedError'
          ? 'Playback was blocked by your browser. Tap Play again to listen.'
          : 'Could not play this audio file. Try uploading an MP3, WAV, or WebM recording.';
      setNotice({ kind: 'error', text: msg });
      setPlaybackState('error');
      onVoiceActivityChange(false, 'playback', 'Voice note could not play');
    }
  }, [audioUrl, ensurePlaybackGraph, onBeforeVoicePlay, onVoiceActivityChange]);

  const handlePause = useCallback(() => {
    audioRef.current?.pause();
    setPlaybackState('paused');
    onVoiceActivityChange(false, 'playback', 'Voice note paused');
  }, [onVoiceActivityChange]);

  const handleReplay = useCallback(async () => {
    const el = audioRef.current;
    if (!el || !audioUrl) return;
    el.currentTime = 0;
    setCurrentTime(0);
    await handlePlay();
  }, [audioUrl, handlePlay]);

  const handleSeek = (nextVal: number) => {
    const el = audioRef.current;
    if (!el || !Number.isFinite(nextVal)) return;
    el.currentTime = nextVal;
    setCurrentTime(nextVal);
  };

  // Recorder timers
  const startTimer = () => {
    if (timerRef.current !== null) window.clearInterval(timerRef.current);
    startedAtRef.current = Date.now();
    timerRef.current = window.setInterval(() => {
      setRecSeconds((accumulatedMsRef.current + (Date.now() - startedAtRef.current)) / 1000);
    }, 150);
  };

  const pauseTimer = () => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    accumulatedMsRef.current += Date.now() - startedAtRef.current;
    setRecSeconds(accumulatedMsRef.current / 1000);
  };

  const handleStartRecording = async () => {
    setNotice(null);
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
    }
    onBeforeVoicePlay();

    if (!isSecureContextForMic()) {
      setNotice({
        kind: 'error',
        text: 'Microphone recording requires HTTPS or localhost. Open this site over HTTPS or upload an audio file instead.',
      });
      return;
    }
    if (!supportsMediaRecording()) {
      setNotice({
        kind: 'error',
        text: 'Audio recording is not supported in this browser. Upload an MP3, WAV, or WebM file instead.',
      });
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      micStreamRef.current = stream;

      const AC =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (AC) {
        const ctx = new AC();
        const source = ctx.createMediaStreamSource(stream);
        const analyserNode = ctx.createAnalyser();
        analyserNode.fftSize = 128;
        analyserNode.smoothingTimeConstant = 0.72;
        source.connect(analyserNode); // NOT connected to destination -> zero feedback
        micCtxRef.current = ctx;
        onAnalyserChange(analyserNode);
      }

      const preferredMime = pickSupportedRecorderMimeType();
      const recorder = preferredMime
        ? new MediaRecorder(stream, { mimeType: preferredMime })
        : new MediaRecorder(stream);

      chunksRef.current = [];
      discardRef.current = false;
      accumulatedMsRef.current = 0;
      setRecSeconds(0);

      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunksRef.current.push(ev.data);
      };

      recorder.onstop = async () => {
        const finalSec =
          accumulatedMsRef.current / 1000 > 0 ? accumulatedMsRef.current / 1000 : recSeconds;
        stopMicResources();
        onVoiceActivityChange(false, 'playback', 'Voice note ready to play');

        if (discardRef.current) {
          chunksRef.current = [];
          setRecSeconds(0);
          setRecState('idle');
          return;
        }

        const mime = recorder.mimeType || preferredMime || chunksRef.current[0]?.type || 'audio/webm';
        const blob = new Blob(chunksRef.current, { type: mime });
        chunksRef.current = [];

        if (blob.size < 400) {
          setRecState('idle');
          setNotice({
            kind: 'error',
            text: 'That recording was too short or empty. Please record for at least a couple of seconds.',
          });
          return;
        }

        const fileName = `proposal.${getFileExtensionForMime(mime)}`;
        setRecState('saving');
        try {
          await onSaveVoiceBlob(blob, fileName, 'recorded', finalSec);
          setTab('player');
          setNotice({
            kind: 'success',
            text: `Saved your recording (${formatDuration(finalSec)}). Press Play to hear it with live waveform sync.`,
          });
        } catch {
          setNotice({
            kind: 'error',
            text: 'Recording captured, but saving locally failed. Try downloading a copy from Save & Publish.',
          });
        } finally {
          setRecState('idle');
        }
      };

      recorder.onerror = () => {
        stopMicResources();
        setRecState('idle');
        onVoiceActivityChange(false, 'playback', 'Recording stopped');
        setNotice({
          kind: 'error',
          text: 'Recording stopped unexpectedly. Please try again or upload a prerecorded audio file.',
        });
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
      startTimer();
      setRecState('recording');
      onVoiceActivityChange(true, 'recording', 'Recording Festus’s microphone…');
    } catch (err) {
      stopMicResources();
      setRecState('idle');
      setNotice({ kind: 'error', text: describeMicError(err) });
    }
  };

  const handlePauseResumeRec = () => {
    const rec = mediaRecorderRef.current;
    if (!rec) return;
    if (rec.state === 'recording') {
      rec.pause();
      pauseTimer();
      setRecState('paused');
      onVoiceActivityChange(false, 'recording', 'Recording paused');
    } else if (rec.state === 'paused') {
      rec.resume();
      startTimer();
      setRecState('recording');
      onVoiceActivityChange(true, 'recording', 'Recording Festus’s microphone…');
    }
  };

  const handleStopAndSaveRec = () => {
    const rec = mediaRecorderRef.current;
    if (!rec || rec.state === 'inactive') return;
    if (rec.state === 'recording') pauseTimer();
    discardRef.current = false;
    rec.stop();
  };

  const handleDiscardRec = () => {
    discardRef.current = true;
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state !== 'inactive') {
      rec.stop();
    } else {
      stopMicResources();
      setRecSeconds(0);
      setRecState('idle');
      onVoiceActivityChange(false, 'playback', 'Recording discarded');
    }
    setNotice({ kind: 'info', text: 'Recording discarded.' });
  };

  const handleFile = async (file: File) => {
    setNotice(null);
    if (!isAcceptedAudioFile(file)) {
      setNotice({
        kind: 'error',
        text: 'Unsupported audio file. Please pick an MP3, WAV, WebM, M4A, or OGG file.',
      });
      return;
    }
    if (file.size > 50 * 1024 * 1024) {
      setNotice({
        kind: 'error',
        text: 'File is over 50 MB. Please choose a smaller audio recording.',
      });
      return;
    }
    setIsSavingFile(true);
    try {
      const tempUrl = URL.createObjectURL(file);
      const measured = await probeAudioDuration(tempUrl);
      URL.revokeObjectURL(tempUrl);
      await onSaveVoiceBlob(file, file.name, 'uploaded', measured);
      setTab('player');
      setNotice({
        kind: 'success',
        text: `Loaded "${file.name}". Press Play to listen with live waveform sync.`,
      });
    } catch {
      setNotice({
        kind: 'error',
        text: 'Could not save this audio file locally. Please try again.',
      });
    } finally {
      setIsSavingFile(false);
    }
  };

  const handleDownload = () => {
    if (!voiceNote) return;
    const ext = getFileExtensionForMime(voiceNote.mimeType);
    if (activeBlob) {
      const url = URL.createObjectURL(activeBlob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `Festus_Voice_Note_For_Vicky.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } else if (voiceNote.url) {
      const a = document.createElement('a');
      a.href = voiceNote.url;
      a.download = voiceNote.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
    }
  };

  const handleCopyBase64 = () => {
    if (!activeBlob) {
      setNotice({
        kind: 'info',
        text: 'Record or upload an audio file first so its Base64 code can be generated.',
      });
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const dataUrl = typeof reader.result === 'string' ? reader.result : '';
      if (!dataUrl) {
        setNotice({ kind: 'error', text: 'Could not encode this audio file to Base64.' });
        return;
      }
      const snippet = `export const EMBEDDED_VOICE = ${JSON.stringify(dataUrl)};`;
      try {
        await navigator.clipboard.writeText(snippet);
        const kb = Math.round(dataUrl.length / 1024);
        setNotice({
          kind: 'success',
          text: `Copied (~${kb} KB)! Paste it into src/data/embeddedMedia.ts (or over EMBEDDED_VOICE in HTML) to permanently embed your voice.`,
        });
      } catch {
        setNotice({
          kind: 'info',
          text: 'Clipboard access was blocked. Use Download Audio instead and place it inside public/audio/.',
        });
      }
    };
    reader.onerror = () => {
      setNotice({ kind: 'error', text: 'Failed to read audio file for Base64 encoding.' });
    };
    reader.readAsDataURL(activeBlob);
  };

  const effectiveDuration =
    duration > 0 && Number.isFinite(duration)
      ? duration
      : voiceNote?.durationSec && voiceNote.durationSec > 0
        ? voiceNote.durationSec
        : 0;
  const maxSeek = Math.max(effectiveDuration, currentTime, 1);

  return (
    <div className="mt-3.5 rounded-2xl border border-dashed border-[#ffbad180] bg-[#100d1c]/90 p-3.5 text-left">
      <audio
        ref={audioRef}
        preload="metadata"
        playsInline
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
        }}
        onDurationChange={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration) && el.duration > 0) setDuration(el.duration);
        }}
        onTimeUpdate={(e) => setCurrentTime(e.currentTarget.currentTime)}
        onPlay={() => {
          setPlaybackState('playing');
          onVoiceActivityChange(true, 'playback', 'Festus’s recorded voice is transmitting…');
        }}
        onPause={(e) => {
          if (silentPauseRef.current) {
            silentPauseRef.current = false;
            setPlaybackState('paused');
            return;
          }
          if (!e.currentTarget.ended && playbackState !== 'error') {
            setPlaybackState('paused');
            onVoiceActivityChange(false, 'playback', 'Voice note paused');
          }
        }}
        onEnded={() => {
          setPlaybackState('ended');
          onVoiceActivityChange(false, 'playback', 'Voice note finished. Replay anytime.');
        }}
        onError={() => {
          if (audioUrl) {
            setPlaybackState('error');
            onVoiceActivityChange(false, 'playback', 'Voice note could not play');
            setNotice({
              kind: 'error',
              text: 'Unable to decode this audio file. Try MP3, WAV, or WebM.',
            });
          }
        }}
      />

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <strong className="block text-[15px] text-[#ffe9ef]">
            💌 Festus&apos;s real voice note
          </strong>
          <p className="text-xs text-[#dbc5d8]">
            The radio waveform reacts to the actual amplitude of this recording.
          </p>
        </div>

        <div className="flex flex-wrap gap-1 rounded-full border border-[#ffbad140] bg-[#1b1228] p-1">
          {(
            [
              { id: 'player', label: 'Player' },
              { id: 'record', label: 'Record' },
              { id: 'upload', label: 'Upload' },
              { id: 'publish', label: 'Save & Share' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => {
                setNotice(null);
                setTab(t.id);
              }}
              className={`min-h-[34px] whitespace-nowrap rounded-full px-3 text-xs font-semibold transition-colors ${
                tab === t.id
                  ? 'bg-[#f95292] text-white'
                  : 'text-[#dbc5d8] hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {notice && (
        <div
          role={notice.kind === 'error' ? 'alert' : 'status'}
          className={`mt-3 flex items-start gap-2 rounded-xl border px-3 py-2 text-xs ${
            notice.kind === 'error'
              ? 'border-[#ff7db480] bg-[#ff7db4]/15 text-[#fff2f7]'
              : 'border-[#ffe5ad60] bg-[#ffe5ad]/10 text-[#fff2f7]'
          }`}
        >
          {notice.kind === 'error' ? (
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#ff7db4]" aria-hidden="true" />
          ) : (
            <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#ffe5ad]" aria-hidden="true" />
          )}
          <span>{notice.text}</span>
        </div>
      )}

      {/* PLAYER TAB */}
      {tab === 'player' && (
        <div className="mt-3 space-y-3">
          {!voiceNote || !audioUrl ? (
            <div className="space-y-2.5 rounded-xl bg-[#191227] p-3">
              <p className="text-xs text-[#dbc5d8]">
                No voice recording loaded yet. Record your voice with the microphone or upload an
                MP3, WAV, or WebM file.
              </p>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setTab('record')}
                  className="love-btn inline-flex items-center gap-1.5 text-xs"
                >
                  <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                  Record Voice
                </button>
                <button
                  type="button"
                  onClick={() => setTab('upload')}
                  className="love-btn secondary inline-flex items-center gap-1.5 text-xs"
                >
                  <Upload className="h-3.5 w-3.5" aria-hidden="true" />
                  Upload Audio
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-3 rounded-xl bg-[#191227] p-3">
              <div className="flex items-center justify-between gap-2 text-xs text-[#dbc5d8]">
                <span className="truncate font-medium text-[#fff2f7]">{voiceNote.name}</span>
                <span className="shrink-0 font-mono tabular-nums text-[#ffe5ad]">
                  {formatDuration(currentTime)} /{' '}
                  {effectiveDuration > 0 ? formatDuration(effectiveDuration) : '--:--'}
                </span>
              </div>

              <input
                type="range"
                aria-label="Seek voice note"
                min={0}
                max={maxSeek}
                step={0.1}
                value={Math.min(currentTime, maxSeek)}
                onChange={(e) => handleSeek(Number(e.target.value))}
                disabled={effectiveDuration <= 0}
                className="love-slider w-full"
              />

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  {playbackState === 'playing' ? (
                    <button
                      type="button"
                      onClick={handlePause}
                      className="love-btn inline-flex items-center gap-1.5 text-xs"
                    >
                      <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      Pause
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={handlePlay}
                      className="love-btn inline-flex items-center gap-1.5 text-xs"
                    >
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      {playbackState === 'paused' ? 'Resume' : 'Play my voice note'}
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleReplay}
                    aria-label="Replay voice note from start"
                    className="love-btn secondary inline-flex items-center gap-1.5 text-xs"
                  >
                    <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" />
                    Replay
                  </button>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setIsMuted((m) => !m)}
                    aria-label={isMuted ? 'Unmute voice note' : 'Mute voice note'}
                    className="inline-flex h-10 w-10 items-center justify-center rounded-full border border-[#ffd1e060] bg-[#ffffff10] text-[#fff2f7]"
                  >
                    {isMuted || volume === 0 ? (
                      <VolumeX className="h-4 w-4" aria-hidden="true" />
                    ) : (
                      <Volume2 className="h-4 w-4" aria-hidden="true" />
                    )}
                  </button>
                  <input
                    type="range"
                    aria-label="Voice note volume"
                    min={0}
                    max={1}
                    step={0.02}
                    value={isMuted ? 0 : volume}
                    onChange={(e) => {
                      const next = Number(e.target.value);
                      setVolume(next);
                      if (next > 0 && isMuted) setIsMuted(false);
                    }}
                    className="love-slider w-20"
                  />
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* RECORD TAB */}
      {tab === 'record' && (
        <div className="mt-3 space-y-3 rounded-xl bg-[#191227] p-3.5">
          {!isSecureContextForMic() && (
            <p className="text-xs text-[#ff9ec4]">
              Microphone recording requires HTTPS or localhost. Use the Upload tab if you are on an
              insecure link.
            </p>
          )}
          <div className="flex items-center justify-between text-xs text-[#dbc5d8]">
            <span>
              {recState === 'recording'
                ? 'Recording live microphone audio (check waveform above)'
                : recState === 'paused'
                  ? 'Recording paused'
                  : recState === 'saving'
                    ? 'Saving recording…'
                    : 'Records actual audio of your voice (separate from Vicky’s speech-to-text).'}
            </span>
            <span className="ml-2 shrink-0 font-mono tabular-nums text-[#ffe5ad]">
              {formatDuration(recSeconds)}
            </span>
          </div>

          <div className="flex flex-wrap gap-2">
            {recState === 'idle' || recState === 'saving' ? (
              <button
                type="button"
                onClick={handleStartRecording}
                disabled={recState === 'saving'}
                className="love-btn inline-flex items-center gap-1.5 text-xs"
              >
                <Mic className="h-3.5 w-3.5" aria-hidden="true" />
                {recState === 'saving' ? 'Saving…' : 'Start Recording'}
              </button>
            ) : (
              <>
                <button
                  type="button"
                  onClick={handleStopAndSaveRec}
                  className="love-btn recording inline-flex items-center gap-1.5 text-xs"
                >
                  <Square className="h-3.5 w-3.5" aria-hidden="true" />
                  Stop &amp; Save ({formatDuration(recSeconds)})
                </button>
                <button
                  type="button"
                  onClick={handlePauseResumeRec}
                  className="love-btn secondary inline-flex items-center gap-1.5 text-xs"
                >
                  {recState === 'recording' ? (
                    <>
                      <Pause className="h-3.5 w-3.5" aria-hidden="true" />
                      Pause
                    </>
                  ) : (
                    <>
                      <Play className="h-3.5 w-3.5" aria-hidden="true" />
                      Resume
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleDiscardRec}
                  className="love-btn secondary text-xs"
                >
                  Discard
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {/* UPLOAD TAB */}
      {tab === 'upload' && (
        <div
          className={`mt-3 rounded-xl border border-dashed p-4 text-center transition-colors ${
            isDragging
              ? 'border-[#ffe5ad] bg-[#ffe5ad]/10'
              : 'border-[#ffbad170] bg-[#191227]'
          }`}
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) void handleFile(f);
          }}
        >
          <p className="text-xs text-[#dbc5d8]">
            Drop your voice recording here, or choose an MP3, WAV, WebM, M4A, or OGG file (max 50 MB).
          </p>
          <input
            ref={fileInputRef}
            type="file"
            accept="audio/*,.mp3,.wav,.webm,.m4a,.ogg"
            className="sr-only"
            aria-label="Choose your recorded voice note"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void handleFile(f);
              e.currentTarget.value = '';
            }}
          />
          <button
            type="button"
            disabled={isSavingFile}
            onClick={() => fileInputRef.current?.click()}
            className="love-btn mt-3 inline-flex items-center gap-1.5 text-xs"
          >
            <Upload className="h-3.5 w-3.5" aria-hidden="true" />
            {isSavingFile ? 'Loading audio…' : 'Choose Audio File'}
          </button>
        </div>
      )}

      {/* SAVE & PUBLISH TAB */}
      {tab === 'publish' && (
        <div className="mt-3 space-y-3 rounded-xl bg-[#191227] p-3.5 text-xs text-[#dbc5d8]">
          {voiceNote ? (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-semibold text-[#fff2f7]">{voiceNote.name}</p>
                <p className="font-mono tabular-nums">
                  {voiceNote.sourceKind === 'recorded'
                    ? 'Recorded'
                    : voiceNote.sourceKind === 'bundled'
                      ? 'Bundled file'
                      : 'Uploaded'}{' '}
                  · {formatBytes(voiceNote.sizeBytes)}
                  {voiceNote.durationSec > 0 ? ` · ${formatDuration(voiceNote.durationSec)}` : ''}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={handleDownload}
                  className="love-btn inline-flex items-center gap-1.5 text-xs"
                >
                  <Download className="h-3.5 w-3.5" aria-hidden="true" />
                  Download Audio
                </button>
                {activeBlob && (
                  <button
                    type="button"
                    onClick={handleCopyBase64}
                    className="love-btn secondary inline-flex items-center gap-1.5 text-xs"
                  >
                    <Copy className="h-3.5 w-3.5" aria-hidden="true" />
                    Copy Base64 Code
                  </button>
                )}
                {voiceNote.sourceKind !== 'bundled' && (
                  <button
                    type="button"
                    onClick={async () => {
                      await onRemoveVoiceNote();
                      setNotice({ kind: 'info', text: 'Local recording removed.' });
                    }}
                    className="love-btn secondary inline-flex items-center gap-1.5 text-xs"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
                    Remove
                  </button>
                )}
              </div>
            </div>
          ) : (
            <p>Record or upload your voice note first so you can download it for publishing.</p>
          )}
          <p className="leading-relaxed">
            Recordings stay saved privately in this browser. To make Vicky hear your voice on her
            phone after publishing, download the file as{' '}
            <code className="font-mono text-[#ffe5ad]">proposal.webm</code> (or{' '}
            <code className="font-mono text-[#ffe5ad]">.mp3</code> /{' '}
            <code className="font-mono text-[#ffe5ad]">.wav</code>) and place it in{' '}
            <code className="font-mono text-[#ffe5ad]">public/audio/</code>—the player will load it
            automatically for every visitor.
          </p>
        </div>
      )}
    </div>
  );
}
