import { useEffect, useRef, useState } from 'react';
import { Pause, Play } from 'lucide-react';

interface YTPlayerInstance {
  playVideo: () => void;
  pauseVideo: () => void;
  getPlayerState?: () => number;
  destroy?: () => void;
}

interface YTGlobal {
  Player: new (
    element: HTMLElement | string,
    options: {
      videoId: string;
      playerVars?: Record<string, string | number>;
      events?: {
        onReady?: () => void;
        onStateChange?: (event: { data: number }) => void;
        onError?: () => void;
      };
    },
  ) => YTPlayerInstance;
  PlayerState: {
    ENDED: number;
    PLAYING: number;
    PAUSED: number;
    BUFFERING: number;
    CUED: number;
  };
}

declare global {
  interface Window {
    YT?: YTGlobal;
    onYouTubeIframeAPIReady?: () => void;
  }
}

interface CarteRosePlayerProps {
  onPlaybackChange: (playing: boolean, caption?: string) => void;
  pauseSignal: number;
}

export function CarteRosePlayer({ onPlaybackChange, pauseSignal }: CarteRosePlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const playerRef = useRef<YTPlayerInstance | null>(null);
  const onPlaybackChangeRef = useRef(onPlaybackChange);
  const [ytReady, setYtReady] = useState(false);
  const [statusText, setStatusText] = useState('Ready to play Carte Rose.');

  useEffect(() => {
    onPlaybackChangeRef.current = onPlaybackChange;
  }, [onPlaybackChange]);

  // Pause YouTube whenever parent signals (e.g. voice note starts playing)
  useEffect(() => {
    if (pauseSignal > 0 && ytReady && playerRef.current) {
      try {
        playerRef.current.pauseVideo();
      } catch {
        // Ignore if player not yet initialized
      }
    }
  }, [pauseSignal, ytReady]);

  useEffect(() => {
    let mounted = true;

    const initPlayer = () => {
      if (!mounted || !containerRef.current || !window.YT?.Player || playerRef.current) return;
      try {
        playerRef.current = new window.YT.Player(containerRef.current, {
          videoId: 'wFhl5hi_-Ow',
          playerVars: { playsinline: 1, rel: 0, controls: 1 },
          events: {
            onReady: () => {
              if (!mounted) return;
              setYtReady(true);
              setStatusText('Ready — press Play Carte Rose to start the official video.');
            },
            onStateChange: (event) => {
              if (!mounted || !window.YT?.PlayerState) return;
              const S = window.YT.PlayerState;
              if (event.data === S.PLAYING) {
                onPlaybackChangeRef.current(true, 'Carte Rose is transmitting…');
                setStatusText('Carte Rose is playing.');
              } else if (event.data === S.PAUSED) {
                onPlaybackChangeRef.current(false, 'Carte Rose paused');
                setStatusText('Music paused.');
              } else if (event.data === S.ENDED) {
                onPlaybackChangeRef.current(false, 'Transmission complete');
                setStatusText('Carte Rose finished. Press Play to listen again.');
              } else if (event.data === S.BUFFERING) {
                setStatusText('Loading music…');
              } else if (event.data === S.CUED) {
                onPlaybackChangeRef.current(false, 'Ready to transmit Carte Rose');
              }
            },
            onError: () => {
              if (!mounted) return;
              onPlaybackChangeRef.current(false, 'Music could not be loaded');
              setStatusText(
                'YouTube could not load the song. Check your internet connection or use the player directly.',
              );
            },
          },
        });
      } catch {
        if (mounted) {
          setStatusText('Could not initialize the YouTube player. Check your connection.');
        }
      }
    };

    if (window.YT?.Player) {
      initPlayer();
    } else {
      const prevCallback = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        prevCallback?.();
        initPlayer();
      };
      if (!document.querySelector('script[src="https://www.youtube.com/iframe_api"]')) {
        const script = document.createElement('script');
        script.src = 'https://www.youtube.com/iframe_api';
        script.async = true;
        document.head.appendChild(script);
      }
    }

    return () => {
      mounted = false;
      try {
        playerRef.current?.destroy?.();
      } catch {
        // Ignore teardown issues
      }
      playerRef.current = null;
    };
  }, []);

  const handlePlay = () => {
    if (ytReady && playerRef.current) {
      try {
        playerRef.current.playVideo();
        setStatusText('Starting Carte Rose…');
      } catch {
        setStatusText('Unable to start playback. Use the video player controls.');
      }
    } else {
      setStatusText('The music player is loading. Please try Play again in a moment.');
    }
  };

  const handlePause = () => {
    if (ytReady && playerRef.current) {
      try {
        playerRef.current.pauseVideo();
      } catch {
        // Ignore
      }
    }
  };

  return (
    <div className="mt-3.5 rounded-2xl border border-[#ffbad150] bg-[#100d1c] p-3.5 text-left">
      <h3 className="m-0 text-[17px] font-semibold text-[#ffcee0]">🎶 Carte Rose — Ferre Gola</h3>
      <p className="mt-1 text-xs text-[#dbc5d8]">
        Play the official music video. The radio-wave animation runs while the track is playing.
      </p>

      <div className="my-2.5 flex flex-wrap gap-2">
        <button type="button" onClick={handlePlay} className="love-btn inline-flex items-center gap-1.5 text-sm">
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
          Play Carte Rose
        </button>
        <button
          type="button"
          onClick={handlePause}
          className="love-btn secondary inline-flex items-center gap-1.5 text-sm"
        >
          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
          Pause
        </button>
      </div>

      <div className="mt-2 overflow-hidden rounded-xl bg-[#080711]">
        <div ref={containerRef} className="aspect-video w-full" title="Official Carte Rose music video" />
      </div>

      <p className="mt-2 min-h-[20px] text-xs text-[#dbc5d8]" aria-live="polite">
        {statusText}
      </p>
    </div>
  );
}
