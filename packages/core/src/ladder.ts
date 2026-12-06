export interface Rung {
  /** Имя варианта и папки в S3: «720p». */
  name: string;
  width: number;
  height: number;
  /** Видеобитрейт, бит/с. */
  videoBitrate: number;
}

/** Ступени по короткой стороне кадра (так «1080p» верно и для вертикальных видео). */
export const LADDER = [
  { p: 240, bitrate: 400_000 },
  { p: 360, bitrate: 800_000 },
  { p: 480, bitrate: 1_400_000 },
  { p: 720, bitrate: 2_800_000 },
  { p: 1080, bitrate: 5_000_000 },
  { p: 1440, bitrate: 9_000_000 },
  { p: 2160, bitrate: 16_000_000 },
] as const;

export const AUDIO_BITRATE = 128_000;

const even = (n: number) => Math.max(2, Math.round(n / 2) * 2);

/**
 * Лесенка качеств без апскейла: берутся ступени не выше исходника.
 * Если исходник меньше 240p — один вариант в родном размере.
 * Для высокого fps (>40) битрейт поднимается в 1.5 раза.
 */
export function computeLadder(srcWidth: number, srcHeight: number, fps = 30): Rung[] {
  if (!(srcWidth > 0 && srcHeight > 0)) throw new Error(`Некорректный размер кадра: ${srcWidth}x${srcHeight}`);

  const short = Math.min(srcWidth, srcHeight);
  const landscape = srcWidth >= srcHeight;
  const aspect = Math.max(srcWidth, srcHeight) / short;
  const fpsFactor = fps > 40 ? 1.5 : 1;

  // Небольшой допуск: 1072p или 718p — это всё ещё «1080p»/«720p» по смыслу,
  // но растягивать их не нужно, поэтому берём размер исходника.
  const tolerance = 0.97;
  const picked = LADDER.filter((r) => r.p * tolerance <= short);

  const rungs = picked.length > 0 ? picked : [{ p: short, bitrate: LADDER[0].bitrate }];

  return rungs.map((r) => {
    const s = even(Math.min(r.p, short));
    const l = even(s * aspect);
    return {
      name: `${r.p}p`,
      width: landscape ? l : s,
      height: landscape ? s : l,
      videoBitrate: Math.round(r.bitrate * fpsFactor),
    };
  });
}
