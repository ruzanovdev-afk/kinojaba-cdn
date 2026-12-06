import { describe, expect, it } from 'vitest';
import { hashPassword, safeEqual, verifyPassword } from './password.ts';

describe('пароли', () => {
  it('проверяет свой хеш и отвергает чужой пароль', async () => {
    const hash = await hashPassword('секрет-123');
    expect(hash.startsWith('scrypt:')).toBe(true);
    expect(await verifyPassword('секрет-123', hash)).toBe(true);
    expect(await verifyPassword('секрет-124', hash)).toBe(false);
    expect(await verifyPassword('x', 'мусор')).toBe(false);
  });

  it('safeEqual', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
  });
});
