import { describe, expect, it } from 'vitest';
import { partPlan } from './admin.ts';

const MB = 1024 * 1024;

describe('partPlan', () => {
  it('маленький файл — одна часть', () => {
    expect(partPlan(10 * MB)).toEqual({ partSize: 64 * MB, partCount: 1 });
  });

  it('обычный файл режется по 64 МБ', () => {
    expect(partPlan(1000 * MB)).toEqual({ partSize: 64 * MB, partCount: 16 });
  });

  it('огромный файл укладывается в 10 000 частей', () => {
    const size = 1024 * 1024 * MB; // 1 ТБ
    const plan = partPlan(size);
    expect(plan.partCount).toBeLessThanOrEqual(10_000);
    expect(plan.partSize * plan.partCount).toBeGreaterThanOrEqual(size);
  });
});
