/**
 * Локальная проверка транскодинга без S3/БД:
 *   npm run transcode-file -w @kcdn/worker -- input.mp4 out-dir
 */
import { resolve } from 'node:path';
import { transcodeLocal } from './transcode.ts';

const [input, out = 'hls-out'] = process.argv.slice(2);
if (!input) {
  console.error('Использование: transcode-file <input> [out-dir]');
  process.exit(1);
}

const started = Date.now();
let last = -1;
const { probe, renditions } = await transcodeLocal(resolve(input), resolve(out), {
  log: console.log,
  onProgress: (p) => {
    if (p !== last && p % 5 === 0) console.log(`${p}%`);
    last = p;
  },
});
console.log(JSON.stringify({ probe, renditions }, null, 2));
console.log(`готово за ${((Date.now() - started) / 1000).toFixed(1)} с → ${resolve(out)}/master.m3u8`);
