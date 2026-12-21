import type { SpeechRecognitionLike } from '../types/proposal';

export function isSecureContextForMic(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.isSecureContext) return true;
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
}

export function supportsMediaRecording(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean(
    navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function' &&
      typeof window.MediaRecorder !== 'undefined',
  );
}

export function pickSupportedRecorderMimeType(): string {
  if (typeof window === 'undefined' || typeof window.MediaRecorder === 'undefined') {
    return '';
  }
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4;codecs=mp4a.40.2',
    'audio/mp4',
    'audio/ogg;codecs=opus',
    'audio/ogg',
  ];
  for (const mime of candidates) {
    if (typeof window.MediaRecorder.isTypeSupported === 'function' && window.MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export function getFileExtensionForMime(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes('mpeg') || lower.includes('mp3')) return 'mp3';
  if (lower.includes('wav')) return 'wav';
  if (lower.includes('mp4') || lower.includes('m4a') || lower.includes('aac')) return 'm4a';
  if (lower.includes('ogg')) return 'ogg';
  return 'webm';
}

export function describeMicError(err: unknown): string {
  if (!isSecureContextForMic()) {
    return 'Microphone access requires HTTPS or localhost. Open this site on a secure address to record your voice.';
  }
  if (err && typeof err === 'object' && 'name' in err) {
    const name = String((err as { name: string }).name);
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
      return 'Microphone permission was denied. Allow microphone access in your browser settings and try again, or upload an audio file instead.';
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      return 'No microphone was detected on this device. You can upload a prerecorded MP3, WAV, or WebM file instead.';
    }
    if (name === 'NotReadableError' || name === 'TrackStartError') {
      return 'Your microphone is currently busy in another app. Close other recording apps and try again.';
    }
    if (name === 'SecurityError') {
      return 'Your browser blocked microphone access for security reasons. Make sure the page is served over HTTPS or localhost.';
    }
  }
  return 'Unable to access the microphone right now. You can still upload a prerecorded MP3, WAV, or WebM audio file.';
}

export function getSpeechRecognitionConstructor(): (new () => SpeechRecognitionLike) | null {
  if (typeof window === 'undefined') return null;
  const win = window as unknown as {
    SpeechRecognition?: new () => SpeechRecognitionLike;
    webkitSpeechRecognition?: new () => SpeechRecognitionLike;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 KB';
  if (bytes < 1024 * 1024) {
    return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isAcceptedAudioFile(file: File): boolean {
  if (file.type && file.type.startsWith('audio/')) return true;
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return ['mp3', 'wav', 'webm', 'm4a', 'ogg', 'aac', 'flac'].includes(ext);
}

export function probeAudioDuration(url: string): Promise<number> {
  return new Promise((resolve) => {
    const temp = document.createElement('audio');
    temp.preload = 'metadata';
    const done = (val: number) => {
      temp.onloadedmetadata = null;
      temp.ondurationchange = null;
      temp.onerror = null;
      temp.removeAttribute('src');
      temp.load();
      resolve(Number.isFinite(val) && val > 0 ? val : 0);
    };
    const timeout = window.setTimeout(() => done(0), 2500);
    temp.onloadedmetadata = () => {
      if (Number.isFinite(temp.duration) && temp.duration > 0) {
        window.clearTimeout(timeout);
        done(temp.duration);
      } else {
        // Common Chromium quirk for recorded WebM streams where duration starts as Infinity
        temp.ondurationchange = () => {
          if (Number.isFinite(temp.duration) && temp.duration > 0) {
            window.clearTimeout(timeout);
            done(temp.duration);
          }
        };
        try {
          temp.currentTime = 1e10;
        } catch {
          window.clearTimeout(timeout);
          done(0);
        }
      }
    };
    temp.onerror = () => {
      window.clearTimeout(timeout);
      done(0);
    };
    temp.src = url;
  });
}
