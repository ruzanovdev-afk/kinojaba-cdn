import { customAlphabet } from 'nanoid';

// Без похожих символов (0/O, 1/l/I), чтобы ID было удобно диктовать и копировать.
const alphabet = '23456789abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ';

export const newVideoId = customAlphabet(alphabet, 12);

export const VIDEO_ID_RE = /^[2-9a-km-zA-HJ-NP-Z]{12}$/;
