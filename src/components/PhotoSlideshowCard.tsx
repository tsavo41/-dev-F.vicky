import { useEffect, useRef, useState } from 'react';
import { EMBEDDED_PHOTOS } from '../data/embeddedMedia';

export function PhotoSlideshowCard() {
  const embedded = EMBEDDED_PHOTOS.filter((item) => typeof item === 'string' && item.trim().length > 0);
  const [localUrls, setLocalUrls] = useState<string[]>([]);
  const [photoIndex, setPhotoIndex] = useState(0);
  const localUrlsRef = useRef<string[]>([]);

  const urls = embedded.length > 0 ? embedded : localUrls;

  useEffect(() => {
    localUrlsRef.current = localUrls;
  }, [localUrls]);

  useEffect(() => {
    return () => {
      localUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    };
  }, []);

  useEffect(() => {
    if (urls.length <= 1) return;
    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (prefersReduced) return;

    const timer = window.setInterval(() => {
      setPhotoIndex((prev) => (prev + 1) % urls.length);
    }, 3500);
    return () => window.clearInterval(timer);
  }, [urls.length]);

  const handleSelectPhotos = (files: FileList | null) => {
    if (!files) return;
    localUrlsRef.current.forEach((u) => URL.revokeObjectURL(u));
    const nextUrls = Array.from(files)
      .filter((f) => f.type.startsWith('image/'))
      .slice(0, 30)
      .map((f) => URL.createObjectURL(f));
    setLocalUrls(nextUrls);
    setPhotoIndex(0);
  };

  const advance = (step: number) => {
    if (!urls.length) return;
    setPhotoIndex((prev) => (prev + step + urls.length) % urls.length);
  };

  return (
    <aside className="love-card h-fit">
      <div className="love-overline">02 / Our short, beautiful story</div>
      <h2 className="love-heading mt-2.5 mb-4 text-[28px] text-[#ffcee0]">
        Two months, many smiles
      </h2>

      <div className="my-4 grid gap-3">
        <div>
          <strong className="text-[#ffe9ef]">✨ Hello, Vicky</strong>
          <p className="m-0 text-sm text-[#dbc5d8]">Every meaningful story begins somewhere.</p>
        </div>
        <div>
          <strong className="text-[#ffe9ef]">🌹 Little moments</strong>
          <p className="m-0 text-sm text-[#dbc5d8]">
            Two months of getting to know and appreciate each other.
          </p>
        </div>
        <div>
          <strong className="text-[#ffe9ef]">💍 Looking ahead</strong>
          <p className="m-0 text-sm text-[#dbc5d8]">
            One question about a future we could choose together.
          </p>
        </div>
      </div>

      <div className="rounded-[15px] border border-[#ffbad135] bg-[#130f20] p-3.5 text-center">
        <strong className="text-sm text-[#fff2f7]">📸 Our memories</strong>

        {embedded.length === 0 && (
          <div className="mt-1">
            <label htmlFor="photos" className="block text-xs text-[#dbc5d8]">
              Select pictures together (or paste base64 into <code className="font-mono text-[#ffe5ad]">embeddedMedia.ts</code>)
            </label>
            <input
              id="photos"
              type="file"
              accept="image/*"
              multiple
              onChange={(e) => handleSelectPhotos(e.target.files)}
              className="mt-2 w-full text-xs text-[#dbc5d8] file:mr-2 file:rounded-full file:border file:border-[#ffd1e060] file:bg-[#ffffff18] file:px-3 file:py-1 file:text-xs file:font-semibold file:text-white"
            />
          </div>
        )}

        {urls.length === 0 ? (
          <div className="my-2.5 grid h-[280px] place-content-center text-[35px] text-[#ff7db4]">
            <span>♡</span>
            <span className="mt-1 text-xs text-[#dbc5d8]">Festus &amp; Vicky</span>
          </div>
        ) : (
          <img
            src={urls[photoIndex]}
            alt={`Festus and Vicky memory ${photoIndex + 1} of ${urls.length}`}
            className="my-2.5 h-[280px] w-full rounded-[10px] bg-[#0b0814] object-contain"
          />
        )}

        <div className="mt-2 flex items-center justify-between gap-2 text-xs text-[#dbc5d8]">
          <button
            type="button"
            onClick={() => advance(-1)}
            aria-label="Previous photo"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[#ffbad1] bg-[#ffffff18] text-base text-white hover:bg-[#ffffff30]"
          >
            ‹
          </button>
          <span className="font-mono tabular-nums">
            {urls.length ? `${photoIndex + 1} / ${urls.length}` : 'Festus ❤️ Vicky'}
          </span>
          <button
            type="button"
            onClick={() => advance(1)}
            aria-label="Next photo"
            className="flex h-8 w-8 items-center justify-center rounded-full border border-[#ffbad1] bg-[#ffffff18] text-base text-white hover:bg-[#ffffff30]"
          >
            ›
          </button>
        </div>
      </div>
    </aside>
  );
}
