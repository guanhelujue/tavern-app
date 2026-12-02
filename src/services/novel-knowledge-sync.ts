import type {
  Novel,
  NovelCastCharacter,
  NovelCharacterDossier,
  NovelLoreEntry,
} from '@/types/tavern';
import { LEGACY_NOVEL_LORE_SUMMARY_LENGTH } from '@/constants/novel-lore';
import { syncDossiersWithCast } from '@/utils/novel-dossiers';
import { buildLoreSummarySourceHash, createEmptyLoreEntry, getStoryLoreSource, getLoreSummaryStatus } from '@/utils/novel-lore';
import {
  advanceCharacterFiling,
  createCharacterFilingState,
  refreshCharacterFiling,
  type CharacterFilingState,
} from '@/domain/character/filing';

/** 同步报告：用于 UI 提示与测试断言。 */
export type KnowledgeSyncReport = {
  addedCast: number;
  skippedCast: number;
  addedLore: number;
  refreshedLore: number;
  pendingLoreSummaries: number;
  skippedLore: number;
  addedNodes: number;
  addedEdges: number;
  skippedEdges: number;
  hasMainGraph: boolean;
};

export const EMPTY_SYNC_REPORT: KnowledgeSyncReport = {
  addedCast: 0,
  skippedCast: 0,
  addedLore: 0,
  refreshedLore: 0,
  pendingLoreSummaries: 0,
  skippedLore: 0,
  addedNodes: 0,
  addedEdges: 0,
  skippedEdges: 0,
  hasMainGraph: false,
};

function nameKey(value: string): string {
  return value.trim().toLowerCase();
}


/** 分析发现进入待建档；保留基础档案，仅补齐档案关联与缺失的世界知识。 */
export function syncStoryAnalysisToKnowledgeBase(
  novel: Novel,
  options?: {
    nsfwEnabled?: boolean;
    refreshGenerated?: boolean;
    characterFiling?: CharacterFilingState;
    filingRound?: number;
    sourceCharacterNames?: readonly string[];
  },
): {
  cast: NovelCastCharacter[];
  characterDossiers: NovelCharacterDossier[];
  loreEntries: NovelLoreEntry[];
  relationGraphs: Novel['relationGraphs'];
  characterFiling: CharacterFilingState;
  report: KnowledgeSyncReport;
} {
  const analysis = novel.novelStoryAnalysis ?? null;
  const filingRound = options?.filingRound ?? options?.characterFiling?.round ?? 0;
  const filingState = options?.characterFiling ?? createCharacterFilingState();
  const report: KnowledgeSyncReport = { ...EMPTY_SYNC_REPORT };

  if (!analysis) {
    return {
      cast: novel.cast ?? [],
      characterDossiers: novel.characterDossiers ?? [],
      loreEntries: novel.loreEntries ?? [],
      relationGraphs: [],
      characterFiling: advanceCharacterFiling(filingState, filingRound, novel.cast),
      report,
    };
  }

  const timestamp = new Date().toISOString();
  const existingCast = Array.isArray(novel.cast) ? novel.cast : [];
  const castByName = new Map(
    existingCast
      .filter((item) => item.name.trim())
      .map((item) => [nameKey(item.name), item]),
  );

  // ── 1. 角色卡 ────────────────────────────────────────────────────────────
  for (const character of analysis.characters) {
    if (!character.name.trim()) {
      continue;
    }
    if (castByName.has(nameKey(character.name))) {
      report.skippedCast += 1;
      continue;
    }
  }

  const refreshedFiling = refreshCharacterFiling(filingState, {
    round: filingRound,
    analysis,
    cast: existingCast,
    sourceCharacterNames: options?.sourceCharacterNames,
  });
  const characterFiling = advanceCharacterFiling(refreshedFiling, filingRound, existingCast);

  const nextCast = existingCast;
  const existingDossiers = Array.isArray(novel.characterDossiers)
    ? novel.characterDossiers
    : [];
  const dossiersById = new Map(existingDossiers.map((dossier) => [dossier.id, dossier]));
  const nextDossiers = syncDossiersWithCast(nextCast, existingDossiers).map((dossier) => {
    const existing = dossiersById.get(dossier.id);
    if (!existing) return dossier;
    return {
      ...existing,
      castId: dossier.castId,
    };
  });

  // ── 2. 正史 → lore ───────────────────────────────────────────────────────
  const existingLore = Array.isArray(novel.loreEntries) ? novel.loreEntries : [];
  const loreByName = new Map(
    existingLore
      .filter((item) => item.name.trim())
      .map((item) => [nameKey(item.name), item]),
  );
  const loreBySourceFact = new Map(
    existingLore.flatMap(item => {
      const source = getStoryLoreSource(item);
      return source ? [[source.factId, item] as const] : [];
    }),
  );
  const newLore: NovelLoreEntry[] = [];
  const refreshedLore = new Map<string, NovelLoreEntry>();
  for (const fact of analysis.worldFacts) {
    if (fact.stale || !fact.subject.trim() || !fact.content.trim()) {
      continue;
    }
    const existing = loreBySourceFact.get(fact.id);
    const sameName = loreByName.get(nameKey(fact.subject));
    if ((sameName && sameName !== existing) || (existing && (!existing.stale || existing.locked
      || getStoryLoreSource(existing)?.chapter !== fact.sourceChapter))) {
      report.skippedLore += 1;
      continue;
    }
    const entry: NovelLoreEntry = {
      ...(existing ?? createEmptyLoreEntry('lore')),
      name: fact.subject.trim(),
      content: fact.content.trim(),
      provenance: { kind: 'story-analysis', sourceFactId: fact.id, sourceChapter: fact.sourceChapter },
      sourceEventIds: fact.sourceEventIds?.slice(),
      confidence: fact.confidence,
      ...(fact.locked ? { locked: true } : {}),
      ...(existing ? { stale: false } : {}),
      updatedAt: timestamp,
    };
    if (entry.content.length <= LEGACY_NOVEL_LORE_SUMMARY_LENGTH) {
      entry.aiSummary = { text: entry.content, sourceHash: buildLoreSummarySourceHash(entry) };
    }
    if (existing) {
      refreshedLore.set(entry.id, entry);
      loreByName.delete(nameKey(existing.name));
      report.refreshedLore += 1;
    } else newLore.push(entry);
    loreByName.set(nameKey(entry.name), entry);
    loreBySourceFact.set(fact.id, entry);
  }
  report.addedLore = newLore.length;
  report.pendingLoreSummaries = [...newLore, ...refreshedLore.values()].filter(entry => getLoreSummaryStatus(entry) !== 'ready').length;
  const nextLore = existingLore.map((item) => refreshedLore.get(item.id) ?? item).concat(newLore);

  return {
    cast: nextCast,
    characterDossiers: nextDossiers,
    loreEntries: nextLore,
    relationGraphs: [],
    characterFiling,
    report,
  };
}

/** 供 UI 文案使用的报告摘要。 */
export function formatKnowledgeSyncReport(report: KnowledgeSyncReport): string {
  const parts = [
    report.pendingLoreSummaries ? `${report.pendingLoreSummaries} 条设定待补齐摘要，补齐后可用于正文匹配` : '',
    report.addedCast > 0 ? `新增角色 ${report.addedCast} 张` : '',
    report.addedLore > 0 ? `新增设定 ${report.addedLore} 条` : '',
    report.refreshedLore > 0 ? `恢复设定 ${report.refreshedLore} 条` : '',
  ].filter(Boolean);
  const skipped =
    report.skippedCast + report.skippedLore + report.skippedEdges;
  return parts.length === 0
    ? skipped > 0
      ? `没有新内容（已有 ${skipped} 项跳过）`
      : '没有可同步的内容'
    : skipped > 0
      ? `${parts.join('，')}；已有条目保持不变`
      : parts.join('，');
}
