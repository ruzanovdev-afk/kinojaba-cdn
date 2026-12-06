import Hls from 'hls.js';
import { useEffect, useRef, useState } from 'react';

/** Предпросмотр: нативный HLS (Safari/iOS) или hls.js (MSE) в остальных браузерах. */
export function Player({ src, poster }: { src: string; poster?: string | null }) {
  const video = useRef<HTMLVideoElement>(null);
  const [level, setLevel] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    setError(null);

    if (Hls.isSupported()) {
      const hls = new Hls({ capLevelToPlayerSize: true });
      hls.on(Hls.Events.LEVEL_SWITCHED, (_e, data) => {
        const l = hls.levels[data.level];
        if (l) setLevel(`${l.height}p · ${Math.round(l.bitrate / 1000)} кбит/с`);
      });
      hls.on(Hls.Events.ERROR, (_e, data) => {
        if (data.fatal) setError(`hls.js: ${data.type} / ${data.details}`);
      });
      hls.loadSource(src);
      hls.attachMedia(el);
      return () => hls.destroy();
    }
    if (el.canPlayType('application/vnd.apple.mpegurl')) {
      el.src = src;
      return () => el.removeAttribute('src');
    }
    setError('Браузер не умеет HLS');
  }, [src]);

  return (
    <div className="player">
      <video ref={video} controls playsInline poster={poster ?? undefined} />
      <div className="muted small">
        {level ? `Сейчас: ${level}` : 'Качество выбирается автоматически'}
        {error && <span className="error"> · {error}</span>}
      </div>
    </div>
  );
}
