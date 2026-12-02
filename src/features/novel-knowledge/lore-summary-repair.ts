import type { ApiSettings, NovelLoreEntry } from '@/types/tavern';
import { buildLoreSummarySourceHash, getLoreActivationMode, getLoreSummaryStatus } from '@/utils/novel-lore';
import { generateLoreSummary } from './lore-generation';
import { registerNovelRequest } from '@/services/novel-coordinator';

const pendingQueues = new Map<string, Set<string>>();

export function loreSummaryRepairKey(entry: NovelLoreEntry) {
  return `${entry.id}:${buildLoreSummarySourceHash(entry)}`;
}

export function claimLoreSummaryRepairs(novelId: string, entries: readonly NovelLoreEntry[]) {
  const queued = pendingQueues.get(novelId) ?? new Set<string>();
  pendingQueues.set(novelId, queued);
  const claimed = entries.filter(entry => {
    const key = loreSummaryRepairKey(entry);
    if (queued.has(key)) return false;
    queued.add(key); return true;
  });
  return { claimed, release: () => {
    for (const entry of claimed) queued.delete(loreSummaryRepairKey(entry));
    if (!queued.size) pendingQueues.delete(novelId);
  } };
}

export function isLoreSummaryRepairPending(novelId: string, entry: NovelLoreEntry) {
  return pendingQueues.get(novelId)?.has(loreSummaryRepairKey(entry)) === true;
}

export function canRepairLoreSummary(entry: NovelLoreEntry): boolean {
  return getLoreActivationMode(entry) !== 'reference' && entry.enabled !== false && entry.stale !== true && entry.locked !== true
    && getLoreSummaryStatus(entry) !== 'ready' && Boolean(entry.name.trim()) && Boolean(entry.content.trim());
}

/** Only replace the summary the author saw when starting this batch. */
export function isPendingSummaryUnchanged(latest: NovelLoreEntry | undefined, original: NovelLoreEntry) {
  return !!latest && canRepairLoreSummary(latest)
    && buildLoreSummarySourceHash(latest) === buildLoreSummarySourceHash(original)
    && latest.aiSummary?.sourceHash === original.aiSummary?.sourceHash
    && latest.aiSummary?.text === original.aiSummary?.text;
}

export async function runLoreSummaryRepairs(entries: readonly NovelLoreEntry[], signal: AbortSignal,
  repair: (entry: NovelLoreEntry) => Promise<void>, progress: (done: number) => void) {
  const failures: string[] = [];
  let succeeded = 0;
  for (const entry of entries) {
    if (signal.aborted) break;
    try {
      await repair(entry);
      if (!signal.aborted) succeeded++;
    } catch (cause) {
      if (!signal.aborted) failures.push('「' + entry.name + '」' + (cause instanceof Error ? cause.message : String(cause)));
    }
    if (!signal.aborted) progress(succeeded + failures.length);
  }
  return { succeeded, failures };
}

/** Schedule summary generation after a lore write without blocking that write. */
export function queueLoreSummaryRepair({ novelId, entries, apiSettings, getLatest, save, onUsage }: {
  novelId: string; entries: readonly NovelLoreEntry[]; apiSettings: ApiSettings;
  getLatest: (entryId: string) => NovelLoreEntry | undefined;
  save: (entry: NovelLoreEntry) => void; onUsage?: (tokens: number) => void;
}) {
  const targets = entries.filter(canRepairLoreSummary);
  if (!targets.length) return;
  const claim = claimLoreSummaryRepairs(novelId, targets);
  const fresh = claim.claimed;
  if (!fresh.length) return;
  if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) {
    for (const entry of fresh) save({ ...entry, summaryError: '未配置可用模型 API Key，摘要未请求。', updatedAt: new Date().toISOString() });
    claim.release();
    return;
  }
  const request = registerNovelRequest(novelId, 'lore-summary');
  void runLoreSummaryRepairs(fresh, request.signal, async target => {
    const current = getLatest(target.id);
    if (!current || !isPendingSummaryUnchanged(current, target)) throw new Error('档案已被修改');
    try {
      const result = await generateLoreSummary({ entry: current, apiSettings, signal: request.signal });
      if (request.signal.aborted) return;
      const latest = getLatest(target.id);
      if (!latest || !isPendingSummaryUnchanged(latest, target)) throw new Error('生成期间档案发生变化');
      if (result.usage.completionTokens > 0) onUsage?.(result.usage.completionTokens);
      save({ ...latest, aiSummary: result.aiSummary, summaryError: undefined, updatedAt: new Date().toISOString() });
    } catch (cause) {
      if (!request.signal.aborted) {
        const latest = getLatest(target.id);
        if (latest && buildLoreSummarySourceHash(latest) === buildLoreSummarySourceHash(target)) {
          save({ ...latest, summaryError: cause instanceof Error ? cause.message : String(cause), updatedAt: new Date().toISOString() });
        }
      }
      throw cause;
    }
  }, () => undefined).finally(() => {
    request.release();
    claim.release();
  });
}
