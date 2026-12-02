import { expect, it } from 'vitest';
import { buildNovelContextPack } from './novel-context-pack';
import { estimateWritingTextTokens } from './novel-writing-budget';

it('accounts for Chinese facts and reports every omitted or clipped record', () => {
  const pack = buildNovelContextPack({ contextWindowTokens: 4096, maxTokens: 1024 }, {
    lockedWorldFacts: [
      { id: 'current', subject: '潮汐', content: '港'.repeat(2000), locked: true },
      { id: 'extra', subject: '渡口', content: '停航' },
      { id: 'old', subject: '旧规', content: '退役', stale: true },
    ],
  });
  const [fact] = pack.lockedWorldFacts;
  expect(pack.contextManifest.selected).toEqual(['world:current']);
  expect(pack.contextManifest.clipped).toEqual(['world:current', 'world:extra']);
  expect(pack.contextManifest.staleExcluded).toEqual(['world:old']);
  expect(fact.text.endsWith('…')).toBe(true);
  expect(pack.contextManifest.estimatedTokens).toBe(estimateWritingTextTokens(fact.text));
  expect(pack.contextManifest.estimatedTokens).toBeLessThanOrEqual(Math.floor(pack.contextManifest.budgetTokens * 0.14));
});
