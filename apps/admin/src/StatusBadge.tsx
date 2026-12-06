import type { Video } from './api.ts';
import { STATUS_LABEL } from './format.ts';

const WITH_PROGRESS = new Set(['downloading', 'transcoding']);

export function StatusBadge({ video }: { video: Pick<Video, 'status' | 'progress'> }) {
  const showProgress = WITH_PROGRESS.has(video.status);
  return (
    <span className={`badge badge-${video.status}`}>
      {STATUS_LABEL[video.status]}
      {showProgress && ` ${video.progress}%`}
    </span>
  );
}

export function TrailerTag({ language }: { language: string | null }) {
  return <span className="badge badge-trailer">трейлер{language ? ` · ${language.toUpperCase()}` : ''}</span>;
}
