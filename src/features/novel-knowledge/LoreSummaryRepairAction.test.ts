import { describe, expect, it, vi } from 'vitest';
import type { NovelLoreEntry } from '@/types/tavern';
import { canRepairLoreSummary, isPendingSummaryUnchanged } from './lore-summary-repair';
import { buildLoreSummarySourceHash } from '@/utils/novel-lore';

vi.mock('./lore-generation', () => ({
  generateLoreSummary: vi.fn(async ({ entry }: { entry: NovelLoreEntry }) => ({
    aiSummary: { text: `${entry.name}摘要`, sourceHash: buildLoreSummarySourceHash(entry) },
    usage: { completionTokens: 1 },
  })),
}));

function entry(patch: Partial<NovelLoreEntry> = {}): NovelLoreEntry {
  return { id: 'lore', type: 'lore', name: '规则', aliases: [], content: '完整档案'.repeat(80), enabled: true, updatedAt: '2026-01-01', ...patch };
}

describe('canRepairLoreSummary', () => {
  it('discards a pending result after an author edits the alias, replaces the summary, locks or deletes the record', () => {
    const original = entry({ aiSummary: { text: '草稿', sourceHash: 'old' } });
    expect(isPendingSummaryUnchanged({ ...original }, original)).toBe(true);
    expect(isPendingSummaryUnchanged({ ...original, aliases: ['别名'] }, original)).toBe(false);
    expect(isPendingSummaryUnchanged({ ...original, aiSummary: { text: '作者改写', sourceHash: 'old' } }, original)).toBe(false);
    expect(isPendingSummaryUnchanged({ ...original, locked: true }, original)).toBe(false);
    expect(isPendingSummaryUnchanged(undefined, original)).toBe(false);
  });
  it('repairs a missing summary while preserving valid entry boundaries', () => {
    expect(canRepairLoreSummary(entry())).toBe(true);
    expect(canRepairLoreSummary(entry({ type: 'item', activationMode: 'keyword' }))).toBe(true);
    expect(canRepairLoreSummary(entry({ enabled: false }))).toBe(false);
    expect(canRepairLoreSummary(entry({ stale: true }))).toBe(false);
    expect(canRepairLoreSummary(entry({ locked: true }))).toBe(false);
  });
});

it('preserves progress and continues after a single summary request fails', async () => {
  const { runLoreSummaryRepairs } = await import('./lore-summary-repair');
  const { normalizeLoreEntry } = await import('@/utils/novel-lore');
  const targets = ['甲', '乙', '丙'].map(name => normalizeLoreEntry({ name }));
  const seen: string[] = [];
  const progress: number[] = [];
  const result = await runLoreSummaryRepairs(targets, new AbortController().signal, async entry => {
    seen.push(entry.name);
    if (entry.name === '乙') throw new Error('服务暂不可用');
  }, n => progress.push(n));
  expect(seen).toEqual(['甲', '乙', '丙']);
  expect(progress).toEqual([1, 2, 3]);
  expect(result).toEqual({ succeeded: 2, failures: ['「乙」服务暂不可用'] });
});

it('claims the same entry and source hash only once while a repair is in flight', async () => {
  const { claimLoreSummaryRepairs } = await import('./lore-summary-repair');
  const target = entry({ id: 'same' });
  const first = claimLoreSummaryRepairs('novel', [target]);
  const second = claimLoreSummaryRepairs('novel', [target]);
  expect(first.claimed).toHaveLength(1);
  expect(second.claimed).toHaveLength(0);
  first.release();
  const third = claimLoreSummaryRepairs('novel', [target]);
  expect(third.claimed).toHaveLength(1);
  third.release();
});

it('does not request a summary when a keyed provider has no API key and records a diagnostic', async () => {
  const { queueLoreSummaryRepair } = await import('./lore-summary-repair');
  const { generateLoreSummary } = await import('./lore-generation');
  vi.mocked(generateLoreSummary).mockClear();
  const target = entry({ id: 'missing-key' });
  const saved: NovelLoreEntry[] = [];
  queueLoreSummaryRepair({ novelId: 'novel', entries: [target], apiSettings: { auth: 'api-key', apiKey: '', model: 'test' } as never,
    getLatest: id => id === target.id ? target : undefined, save: item => saved.push(item) });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(saved[0]?.summaryError).toContain('未配置');
  expect(generateLoreSummary).not.toHaveBeenCalled();
});
