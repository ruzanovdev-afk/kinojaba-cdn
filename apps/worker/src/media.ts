import { AUDIO_BITRATE, type Rung } from '@kcdn/core';

export const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
export const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';

/** Длина HLS-сегмента, секунды. Ключевые кадры ставятся ровно по этой сетке. */
export const SEGMENT_SECONDS = 4;

export interface ProbeResult {
  durationSec: number;
  /** Размер кадра с учётом поворота (как его увидит зритель). */
  width: number;
  height: number;
  fps: number;
  hasAudio: boolean;
  sizeBytes?: number;
}

interface FfprobeStream {
  codec_type?: string;
  width?: number;
  height?: number;
  avg_frame_rate?: string;
  r_frame_rate?: string;
  duration?: string;
  tags?: Record<string, string>;
  side_data_list?: { rotation?: number }[];
}
interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string; size?: string };
}

function parseRate(rate: string | undefined): number {
  if (!rate) return 0;
  const [n, d] = rate.split('/').map(Number);
  if (!n || !d) return Number(rate) || 0;
  return n / d;
}

export function parseProbe(json: string): ProbeResult {
  const data = JSON.parse(json) as FfprobeOutput;
  const video = data.streams?.find((s) => s.codec_type === 'video' && (s.width ?? 0) > 0);
  if (!video || !video.width || !video.height) throw new Error('В файле нет видеодорожки');

  const rotation = Math.abs(
    Number(video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0),
  );
  const rotated = rotation % 180 === 90;

  const durationSec = Number(data.format?.duration ?? video.duration ?? 0);
  if (!(durationSec > 0)) throw new Error('Не удалось определить длительность видео');

  const fps = parseRate(video.avg_frame_rate) || parseRate(video.r_frame_rate) || 30;

  return {
    durationSec,
    width: rotated ? video.height : video.width,
    height: rotated ? video.width : video.height,
    fps: Math.round(fps * 1000) / 1000,
    hasAudio: Boolean(data.streams?.some((s) => s.codec_type === 'audio')),
    sizeBytes: data.format?.size ? Number(data.format.size) : undefined,
  };
}

/**
 * Один проход ffmpeg: split на все ступени → H.264/AAC → HLS VOD (fMP4).
 * Выход: outDir/master.m3u8 и outDir/<ступень>/{init.mp4, index.m3u8, seg_*.m4s}.
 */
export function buildHlsArgs(input: string, outDir: string, rungs: Rung[], probe: ProbeResult): string[] {
  if (rungs.length === 0) throw new Error('Пустая лесенка качеств');
  const n = rungs.length;
  // Частоту кадров выше 60 режем до 60: для веба это потолок.
  const fpsFilter = probe.fps > 60 ? 'fps=60,' : '';
  const filter = [
    `[0:v]${fpsFilter}split=${n}${rungs.map((_, i) => `[s${i}]`).join('')}`,
    ...rungs.map((r, i) => `[s${i}]scale=${r.width}:${r.height}:flags=lanczos,setsar=1,format=yuv420p[v${i}]`),
  ].join(';');

  const args = ['-hide_banner', '-nostdin', '-y', '-i', input, '-filter_complex', filter];

  rungs.forEach((r, i) => {
    const br = r.videoBitrate;
    args.push(
      '-map', `[v${i}]`,
      `-c:v:${i}`, 'libx264',
      `-b:v:${i}`, String(br),
      `-maxrate:v:${i}`, String(Math.round(br * 1.07)),
      `-bufsize:v:${i}`, String(Math.round(br * 1.5)),
    );
  });
  if (probe.hasAudio) {
    for (let i = 0; i < n; i++) args.push('-map', '0:a:0');
    args.push('-c:a', 'aac', '-b:a', String(AUDIO_BITRATE), '-ac', '2', '-ar', '48000');
  }

  args.push(
    '-preset', process.env.X264_PRESET || 'veryfast',
    '-profile:v', 'high',
    '-force_key_frames', `expr:gte(t,n_forced*${SEGMENT_SECONDS})`,
    '-sc_threshold', '0',
    '-f', 'hls',
    '-hls_time', String(SEGMENT_SECONDS),
    '-hls_playlist_type', 'vod',
    '-hls_segment_type', 'fmp4',
    '-hls_flags', 'independent_segments',
    '-hls_fmp4_init_filename', 'init.mp4',
    '-hls_segment_filename', `${outDir}/%v/seg_%05d.m4s`,
    '-master_pl_name', 'master.m3u8',
    '-var_stream_map', rungs.map((r, i) => `v:${i}${probe.hasAudio ? `,a:${i}` : ''},name:${r.name}`).join(' '),
    '-progress', 'pipe:1',
    '-nostats',
    `${outDir}/%v/index.m3u8`,
  );
  return args;
}

export function buildPosterArgs(input: string, output: string, durationSec: number): string[] {
  const at = Math.max(0, Math.min(durationSec * 0.1, durationSec - 0.5));
  return [
    '-hide_banner', '-nostdin', '-y',
    '-ss', at.toFixed(2),
    '-i', input,
    '-frames:v', '1',
    '-vf', "scale='min(1280,iw)':-2",
    '-q:v', '3',
    output,
  ];
}

/** Прогресс из `-progress pipe:1`: строки вида out_time_us=12345678. */
export function parseProgressLine(line: string, durationSec: number): number | undefined {
  const m = /^out_time_(?:us|ms)=(\d+)$/.exec(line.trim());
  if (!m || !(durationSec > 0)) return undefined;
  const seconds = Number(m[1]) / 1_000_000; // ffmpeg пишет out_time_ms тоже в микросекундах
  return Math.max(0, Math.min(100, Math.floor((seconds / durationSec) * 100)));
}
