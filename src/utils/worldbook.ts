import type { WorldbookEntry } from '@/types/tavern';
import { estimateWritingTextTokens, truncateWritingTextToTokens } from '@/domain/novel-writing-budget';

const DEFAULT_SCAN_MESSAGE_COUNT = 3;

export function normalizeWorldbookKeys(keys: string[] | string) {
  const rawKeys = Array.isArray(keys) ? keys : keys.split(/[,，]/);
  return rawKeys.map((key) => key.trim()).filter(Boolean);
}

function buildScanText(recentTexts: string[], scanMessageCount: number) {
  return recentTexts.slice(-Math.max(1, scanMessageCount)).join('\n');
}

export type WorldbookMatch = {
  id: string;
  content: string;
  priority: number;
  estimatedTokens: number;
  reason: string;
};

/** Follow references in selected entries until no new entry fits the injection budget. */
export function scanWorldbookEntriesRecursively(
  entries: WorldbookEntry[],
  seed: string,
  maxTokens: number,
): WorldbookMatch[] {
  const selected: WorldbookMatch[] = [];
  const visited = new Set<string>();
  let remaining = maxTokens;
  let query = seed;
  while (query && remaining > 0) {
    const matches = scanWorldbookEntriesDetailed({
      entries: entries.filter((entry) => !visited.has(entry.id)),
      recentTexts: [query],
      scanMessageCount: 1,
    });
    const next: string[] = [];
    for (const match of matches) {
      visited.add(match.id);
      const tokens = match.estimatedTokens;
      if (tokens > remaining) continue;
      selected.push(match);
      remaining -= tokens;
      next.push(match.content);
    }
    query = next.join('\n');
  }
  return selected;
}

export function scanWorldbookEntriesDetailed({
  entries,
  recentTexts,
  scanMessageCount = DEFAULT_SCAN_MESSAGE_COUNT,
}: {
  entries: WorldbookEntry[];
  recentTexts: string[];
  scanMessageCount?: number;
}): WorldbookMatch[] {
  const scanText = buildScanText(recentTexts, scanMessageCount);
  const scanTextLower = scanText.toLowerCase();

  return entries
    .filter(entry => entry.enabled && !entry.stale)
    .flatMap(entry => {
      const keys = [...normalizeWorldbookKeys(entry.keys), ...(entry.aliases ?? [])];
      const matched = keys.find(key => key.trim() && scanTextLower.includes(key.trim().toLowerCase()));
      const secondary = normalizeWorldbookKeys(entry.combinationKey ?? '');
      const combination = secondary.find(key => scanTextLower.includes(key.toLowerCase()));
      if (!entry.constant && (!matched || (secondary.length && !combination))) return [];
      const rawContent = entry.content.trim();
      const maxTokens =
        typeof entry.maxInjectionTokens === 'number' && entry.maxInjectionTokens > 0
          ? Math.round(entry.maxInjectionTokens)
          : undefined;
      const content = maxTokens ? truncateWritingTextToTokens(rawContent, maxTokens) : rawContent;
      return {
        id: entry.id,
        content,
        priority:
          typeof entry.priority === 'number' && Number.isFinite(entry.priority)
            ? entry.priority
            : 0,
        estimatedTokens: estimateWritingTextTokens(content),
        reason: entry.constant ? '常驻设定' : '关键词或别名命中：' + [matched?.trim(), combination].filter(Boolean).join(' + '),
      };
    })
    .filter((entry) => entry.content)
    .sort((left, right) => right.priority - left.priority);
}
