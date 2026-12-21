import { useEffect, useRef } from 'react';

interface WaveformVisualizerProps {
  analyser: AnalyserNode | null;
  isAudioActive: boolean;
  isAmbientActive?: boolean;
  mode?: 'playback' | 'recording';
  barCount?: number;
  height?: number;
  ariaLabel?: string;
}

/**
 * Renders Festus's 27-bar gold-to-pink radio waveform (#ffd9a3 -> #f377b0).
 * - When `isAudioActive` is true and `analyser` is provided, bars are driven
 *   strictly by real Web Audio API frequency & time-domain amplitude data.
 * - When `isAudioActive` is false, animation stops and bars settle smoothly to standby.
 * - `isAmbientActive` is used ONLY for cross-origin YouTube/TTS where Web Audio
 *   API cannot read audio samples.
 */
export function WaveformVisualizer({
  analyser,
  isAudioActive,
  isAmbientActive = false,
  mode = 'playback',
  barCount = 27,
  height = 76,
  ariaLabel = 'Radio waveform visualizer',
}: WaveformVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedRef = useRef<number[]>(Array.from({ length: barCount }, () => 0));
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (smoothedRef.current.length !== barCount) {
      smoothedRef.current = Array.from({ length: barCount }, () => 0);
    }
  }, [barCount]);

  useEffect(() => {
    if (isAmbientActive && !isAudioActive) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let freqData: Uint8Array<ArrayBuffer> | null = null;
    let timeData: Uint8Array<ArrayBuffer> | null = null;

    if (analyser) {
      freqData = new Uint8Array(new ArrayBuffer(analyser.frequencyBinCount));
      timeData = new Uint8Array(new ArrayBuffer(analyser.fftSize));
    }

    const syncSize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const nextWidth = Math.max(120, Math.round(rect.width));
      const nextHeight = Math.max(48, Math.round(rect.height));
      if (canvas.width !== nextWidth * dpr || canvas.height !== nextHeight * dpr) {
        canvas.width = nextWidth * dpr;
        canvas.height = nextHeight * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      return { width: nextWidth, height: nextHeight };
    };

    const drawFrame = () => {
      const { width, height: h } = syncSize();
      ctx.clearRect(0, 0, width, h);

      const gap = width < 340 ? 3 : 4;
      const barWidth = Math.min(6, Math.max(3, (width - gap * (barCount - 1)) / barCount));
      const totalWidth = barCount * barWidth + (barCount - 1) * gap;
      const startX = (width - totalWidth) / 2;
      const centerY = h / 2;
      const maxBarHeight = h - 10;

      let hasResidual = false;

      if (isAudioActive && analyser && freqData && timeData) {
        analyser.getByteFrequencyData(freqData);
        analyser.getByteTimeDomainData(timeData);

        let sumSq = 0;
        for (let i = 0; i < timeData.length; i++) {
          const centered = (timeData[i] - 128) / 128;
          sumSq += centered * centered;
        }
        const rms = Math.min(1, Math.sqrt(sumSq / timeData.length) * 2.4);
        const usableBins = Math.max(barCount, Math.floor(freqData.length * 0.72));

        for (let i = 0; i < barCount; i++) {
          const distFromCenter = Math.abs(i - (barCount - 1) / 2) / ((barCount - 1) / 2);
          const binIndex = Math.min(
            freqData.length - 1,
            Math.max(1, Math.floor(Math.pow(distFromCenter, 1.25) * (usableBins - 2)) + 1),
          );
          const nextBin = Math.min(freqData.length - 1, binIndex + 1);
          const freqVal = (freqData[binIndex] * 0.65 + freqData[nextBin] * 0.35) / 255;

          const combined = Math.min(1, freqVal * 0.75 + rms * 0.45);
          const envelope = 1 - Math.pow(distFromCenter, 2.1) * 0.32;
          const target = Math.max(0, combined * envelope);

          const prev = smoothedRef.current[i] ?? 0;
          const rate = target > prev ? 0.55 : 0.24;
          const next = prefersReducedMotion ? target * 0.7 : prev + (target - prev) * rate;
          smoothedRef.current[i] = next;
          if (next > 0.008) hasResidual = true;
        }
      } else {
        for (let i = 0; i < barCount; i++) {
          const prev = smoothedRef.current[i] ?? 0;
          const next = prefersReducedMotion ? 0 : prev * 0.76;
          smoothedRef.current[i] = next < 0.008 ? 0 : next;
          if (smoothedRef.current[i] > 0) hasResidual = true;
        }
      }

      const barGradient = ctx.createLinearGradient(0, centerY - maxBarHeight / 2, 0, centerY + maxBarHeight / 2);
      if (mode === 'recording') {
        barGradient.addColorStop(0, '#ffe5ad');
        barGradient.addColorStop(0.55, '#ff7db4');
        barGradient.addColorStop(1, '#f95292');
      } else {
        barGradient.addColorStop(0, '#ffd9a3');
        barGradient.addColorStop(1, '#f377b0');
      }

      for (let i = 0; i < barCount; i++) {
        const amp = smoothedRef.current[i] ?? 0;
        const standbyBase = 12 + (1 + Math.sin(i * 0.9)) * 9; // calm standby silhouette
        const barH = amp > 0.01 ? Math.max(standbyBase * 0.65, standbyBase * 0.5 + amp * (maxBarHeight - standbyBase * 0.5)) : standbyBase * 0.45;
        const x = startX + i * (barWidth + gap);
        const y = centerY - barH / 2;
        const radius = Math.min(barWidth / 2, barH / 2);

        ctx.globalAlpha = amp > 0.015 ? 1 : 0.58;
        ctx.fillStyle = barGradient;
        ctx.beginPath();
        if (typeof ctx.roundRect === 'function') {
          ctx.roundRect(x, y, barWidth, barH, radius);
        } else {
          ctx.rect(x, y, barWidth, barH);
        }
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      if (isAudioActive || hasResidual) {
        rafRef.current = window.requestAnimationFrame(drawFrame);
      } else {
        rafRef.current = null;
      }
    };

    const observer = new ResizeObserver(() => {
      if (rafRef.current === null) drawFrame();
    });
    observer.observe(canvas);
    drawFrame();

    return () => {
      observer.disconnect();
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [analyser, isAudioActive, isAmbientActive, mode, barCount]);

  // Ambient CSS bars only for cross-origin YouTube or browser TTS fallback
  if (isAmbientActive && !isAudioActive) {
    return (
      <div
        className="flex w-full items-center justify-center gap-1"
        style={{ height }}
        role="img"
        aria-label={ariaLabel}
      >
        {Array.from({ length: barCount }, (_, i) => {
          const barH = 12 + (1 + Math.sin(i * 0.9)) * 27;
          const delay = `${(i % 7) * -0.13}s`;
          return (
            <i
              key={i}
              className="ambient-bar-active block rounded-[8px]"
              style={{
                width: 5,
                height: barH,
                background: 'linear-gradient(#ffd9a3, #f377b0)',
                animationDelay: delay,
              }}
            />
          );
        })}
      </div>
    );
  }

  return (
    <canvas
      ref={canvasRef}
      style={{ height }}
      className="block w-full"
      role="img"
      aria-label={ariaLabel}
    />
  );
}
