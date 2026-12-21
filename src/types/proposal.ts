export type VoiceSourceKind = 'recorded' | 'uploaded' | 'bundled';

export interface VoiceNoteMetadata {
  id: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  durationSec: number;
  sourceKind: VoiceSourceKind;
  savedAt: string;
  url?: string;
}

export interface StoredVoiceNote {
  metadata: VoiceNoteMetadata;
  blob: Blob;
}

export type AudioPlaybackState = 'empty' | 'standby' | 'loading' | 'playing' | 'paused' | 'ended' | 'error';

export type BroadcastMode = 'voice' | 'tts';

export interface StoryStage {
  id: string;
  chapter: string;
  title: string;
  subtitle: string;
  timeLabel: string;
  message: string;
  questionPrompt: string;
}

export interface MemorySlide {
  id: string;
  imageSrc: string;
  alt: string;
  title: string;
  dateLabel: string;
  location: string;
  caption: string;
}

export type ProposalChoice = 'yes' | 'more-time' | 'no' | null;

export interface SavedProposalState {
  choice: ProposalChoice;
  note: string;
  updatedAt: string | null;
}

export interface SpeechRecognitionEventLike {
  results: ArrayLike<{
    isFinal: boolean;
    0: { transcript: string };
  }>;
  resultIndex: number;
}

export interface SpeechRecognitionErrorEventLike {
  error: string;
  message?: string;
}

export interface SpeechRecognitionLike {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  start: () => void;
  stop: () => void;
  abort: () => void;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
}
