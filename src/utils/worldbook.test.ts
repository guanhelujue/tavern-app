import { describe, expect, it } from 'vitest';

import { scanWorldbookEntriesDetailed, scanWorldbookEntriesRecursively } from './worldbook';
import { estimateWritingTextTokens, truncateWritingTextToTokens } from '@/services/novel-writing-budget';
import type { WorldbookEntry } from '@/types/tavern';

const entry = (patch: Partial<WorldbookEntry>): WorldbookEntry => ({
  id: 'entry',
  keys: '雾港',
  content: '港口设定',
  enabled: true,
  createdAt: '2026-01-01',
  updatedAt: '2026-01-01',
  ...patch,
});

describe('worldbook scanning', () => {
  it('estimates mixed text and truncates without splitting a code point', () => {
    const text = '汉字abc😀汉字';
    const clipped = truncateWritingTextToTokens(text, 4);

    expect(estimateWritingTextTokens(clipped)).toBeLessThanOrEqual(4);
    expect(clipped.endsWith('…')).toBe(true);
    expect(truncateWritingTextToTokens('abc😀' + '港'.repeat(10), 1)).toBe('abc…');
  });

  it('matches array-form keys and orders matches by priority', () => {
    const matches = scanWorldbookEntriesDetailed({
      entries: [
        entry({ id: 'low', keys: ['雾港', '北汊'], priority: 1 }),
        entry({ id: 'high', keys: ['老港'], priority: 5 }),
      ],
      recentTexts: ['船抵老港，随后驶向北汊。'],
      scanMessageCount: 1,
    });

    expect(matches.map((match) => match.id)).toEqual(['high', 'low']);
    expect(matches[0]?.reason).toContain('老港');
  });

  it('requires both a primary name or alias and a combination key', () => {
    const scan = (text: string) => scanWorldbookEntriesDetailed({
      entries: [entry({ aliases: ['老港'], combinationKey: '落潮，封锁' })], recentTexts: [text],
    });
    expect(scan('落潮')).toEqual([]);
    expect(scan('老港')).toEqual([]);
    expect(scan('老港封锁')[0]?.reason).toContain('老港 + 封锁');
  });

  it('applies a per-entry token cap while preserving a match', () => {
    const matches = scanWorldbookEntriesDetailed({
      entries: [entry({ content: '一'.repeat(80), maxInjectionTokens: 4 })],
      recentTexts: ['雾港'],
      scanMessageCount: 1,
    });

    expect(matches).toHaveLength(1);
    expect(matches[0]!.content).toBe('一'.repeat(3) + '…');
    expect(matches[0]!.estimatedTokens).toBe(4);
    expect(matches[0]!.estimatedTokens).toBeLessThanOrEqual(4);
  });

  it('follows recursive references within the available budget', () => {
    const matches = scanWorldbookEntriesRecursively([
      entry({ id: 'root', keys: '雾港', content: '这里有一座名为北汊的渡口。' }),
      entry({ id: 'child', keys: '北汊', content: '渡口靠近白苇洲。' }),
      entry({ id: 'unrelated', keys: '白苇洲', content: '不应因预算耗尽而加入。' }),
    ], '雾港', 21);

    expect(matches.map((match) => match.id)).toEqual(['root', 'child']);
  });
});
