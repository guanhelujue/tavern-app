import { requestCompletionWithUsage } from '@/services/llm';
import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import { NOVEL_LORE_TYPE_LABELS } from '@/constants/novel-lore';
import { extractAiJsonObject } from '@/utils/ai-json';
import { getLoreTriggerKeys } from '@/utils/novel-lore';
import { LORE_DOSSIER_INSTRUCTIONS, isLoreDossierPayload, parseLoreDossier, usageOf, type LoreGenerationUsage } from './lore-generation';

export type DeepeningSeed = Pick<NovelLoreEntry, 'type' | 'name' | 'aliases'> & { brief: string };

export type DeepenLoreSeedsArgs<TSeed extends DeepeningSeed = DeepeningSeed> = {
  seeds: TSeed[];
  existing: NovelLoreEntry[];
  apiSettings: ApiSettings;
  maxTokens: number;
  signal?: AbortSignal;
  purpose: string;
  request: string;
  systemPrompt?: string;
  userContext: Record<string, unknown>;
  onProgress?: (message: string) => void;
};

const MAX_BATCH = 3;

type NamedLore = Pick<NovelLoreEntry, 'name' | 'aliases'>;
export function assertNoNameCollisions(entries: NamedLore[], existing: NamedLore[] = []) {
  const seen = new Map<string, string>();
  for (const entry of existing) {
    for (const name of getLoreTriggerKeys(entry)) seen.set(name.toLowerCase(), entry.name);
  }
  for (const entry of entries) {
    for (const name of getLoreTriggerKeys(entry)) {
      const key = name.toLowerCase();
      const previous = seen.get(key);
      if (previous !== undefined) throw new Error(`设定名称或别名与已有条目冲突：「${entry.name}」与「${previous}」重复。`);
      seen.set(key, entry.name);
    }
  }
}

function usageAdd(total: LoreGenerationUsage, next: LoreGenerationUsage): LoreGenerationUsage {
  return {
    promptTokens: total.promptTokens + (next.promptTokens ?? 0),
    completionTokens: total.completionTokens + (next.completionTokens ?? 0),
    modelId: next.modelId ?? total.modelId,
  };
}

function key(seed: Pick<DeepeningSeed, 'type' | 'name'>) {
  return `${seed.type}\u0000${seed.name.trim()}`;
}

export class LoreDeepeningPartialError extends Error {
  constructor(cause: unknown, readonly completedEntries: NovelLoreEntry[], readonly completedUsage: LoreGenerationUsage) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
  }
}

/** Shared strict dossier deepening engine used by whole-world and collection expansion flows. */
export async function deepenLoreSeeds<TSeed extends DeepeningSeed = DeepeningSeed>({
  seeds, existing, apiSettings, maxTokens, signal, purpose, request, systemPrompt = '', userContext, onProgress,
}: DeepenLoreSeedsArgs<TSeed>): Promise<{ entries: NovelLoreEntry[]; usage: LoreGenerationUsage }> {
  const generated: NovelLoreEntry[] = [];
  let usage: LoreGenerationUsage = { promptTokens: 0, completionTokens: 0 };
  const seedGroups = new Map<DeepeningSeed['type'], TSeed[]>();
  for (const seed of seeds) seedGroups.set(seed.type, [...(seedGroups.get(seed.type) ?? []), seed]);
  for (const [, group] of seedGroups) {
    for (let index = 0; index < group.length; index += MAX_BATCH) {
      const batch = group.slice(index, index + MAX_BATCH);
      onProgress?.(`正在深化${NOVEL_LORE_TYPE_LABELS[batch[0].type]}设定（${generated.length + 1}-${generated.length + batch.length}/${seeds.length}）…`);
      try {
        const result = await requestCompletionWithUsage({
          apiSettings: { ...apiSettings, streamingEnabled: false, continuationOnTruncation: false },
          purpose, maxTokens, signal, responseFormat: 'json', allowPartialJson: false,
          validateJson: (value) => {
            const rows = (value as { entries?: unknown } | null)?.entries;
            if (!Array.isArray(rows) || rows.length !== batch.length || !rows.every(isLoreDossierPayload)) return false;
            const expected = new Set(batch.map(key));
            const actual = rows.map((item) => {
              const row = item as { type: NovelLoreEntry['type']; name: string };
              return key(row);
            });
            return new Set(actual).size === actual.length && actual.every((item) => expected.has(item));
          },
          messages: [
            { role: 'system', content: `${LORE_DOSSIER_INSTRUCTIONS}\n${systemPrompt}\n只输出 JSON：{"entries":[{"type":"类型","name":"名称","aliases":["别名"],"content":"完整档案","aiSummary":"从档案提炼的摘要"}]}。必须逐一返回本批全部种子，不能改动 type/name。` },
            { role: 'user', content: JSON.stringify({ ...userContext, request, seeds, batch,
              previousDossierHeadings: generated.map(({ type, content }) => ({ type, headings: content.split('\n').filter(line => /^###\s/.test(line)) })),
              previousGeneratedSummaries: generated.map(({ type, name, aliases, aiSummary }) => ({ type, name, aliases, aiSummary: aiSummary?.text ?? '' })) }) },
          ],
        });
        const parsed = extractAiJsonObject(result.content) as { entries?: unknown };
        if (!Array.isArray(parsed.entries) || parsed.entries.length !== batch.length) throw new Error('模型返回的设定档案数量与种子不一致，请重试。');
        const dossiers = parsed.entries.map((item) => parseLoreDossier(item));
        const expected = new Set(batch.map(key));
        if (dossiers.some((entry) => !expected.has(key(entry)))) throw new Error('模型返回的设定档案未逐一对应种子，请重试。');
        assertNoNameCollisions(dossiers, [...existing, ...generated]);
        generated.push(...dossiers);
        usage = usageAdd(usage, usageOf(result));
      } catch (cause) {
        if (generated.length) throw new LoreDeepeningPartialError(cause, generated, usage);
        throw cause;
      }
    }
  }
  return { entries: generated, usage };
}
