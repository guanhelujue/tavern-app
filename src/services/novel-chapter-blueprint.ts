import { formatApprovedCharacterCardForPrompt } from '@/domain/character/prompt-context';
import { isTruncationFinishReason, requestCompletionWithUsage, type ChatCompletionResult } from '@/services/llm';
import type { ChapterSchemeChapter } from '@/services/novel-chapter-schemes';
import type { ApiSettings, ContentStyleSettings, Novel, NovelOutline, NovelVolumePlan, OpenAIChatMessage } from '@/types/tavern';
import { tryParseAiJson } from '@/utils/ai-json';
import { buildNovelCharacterContext } from '@/utils/novel-narrative-context';
import { getChapterPlans, getVolumeSynopsis } from '@/utils/novel-outline-structure';
import { normalizeWritingPromptExtensions } from '@/utils/writing-prompt-extensions';

export type BlueprintAnchor = {
  id: string;
  label: string;
  chapter: ChapterSchemeChapter;
};

export type BlueprintModuleBeat = {
  title: string;
  beat: string;
};

export type BlueprintModuleCandidate = {
  id: string;
  title: string;
  summary: string;
  flavor: string;
  beats: BlueprintModuleBeat[];
};

export type BlueprintModuleCard = {
  id: string;
  title: string;
  summary: string;
  flavor: string;
  chapters: ChapterSchemeChapter[];
};

export type BlueprintSlot = {
  id: string;
  /** `null` means before the first anchor; otherwise placed immediately after the anchor with this id. */
  afterAnchorId: string | null;
  title: string;
  hint: string;
  insertedModules: BlueprintModuleCard[];
  drawnCandidates?: BlueprintModuleCandidate[];
  /** Candidate ids locked by the user so re-rolling keeps them and only replaces unlocked slots. */
  pinnedCandidateIds?: string[];
  /** Compact history of previously seen candidate titles/summaries in this slot to prevent repeats on re-roll. */
  seenCandidateSummaries?: string[];
};

export type VolumeBlueprint = {
  title: string;
  summary: string;
  anchors: BlueprintAnchor[];
  slots: BlueprintSlot[];
};

export type FlattenedBlueprintItem = {
  kind: 'anchor' | 'module';
  sourceId: string;
  slotId?: string;
  moduleTitle?: string;
  anchorLabel?: string;
  chapterOffsetInSource: number;
  computedIndex: number;
  chapter: ChapterSchemeChapter;
};

type Completion = (input: Parameters<typeof requestCompletionWithUsage>[0]) => Promise<ChatCompletionResult>;

function stringValue(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function objectValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function stripChapterPrefix(title: string): string {
  return title.trim().replace(/^第\s*[\d一二三四五六七八九十百零〇]+\s*章\s*[:：.、\-—]?\s*/u, '').trim();
}

function parseChapterItem(value: unknown): ChapterSchemeChapter {
  const chapter = objectValue(value);
  if (!chapter) throw new Error('模型返回的章节条目结构不完整。');
  const title = stripChapterPrefix(stringValue(chapter.title));
  const goal = stringValue(chapter.goal);
  if (!title || !goal) throw new Error('模型返回的章节标题或情节目标为空。');
  const parsed: ChapterSchemeChapter = { title, goal };
  for (const key of ['endingHook', 'characterChange', 'foreshadowing'] as const) {
    const field = stringValue(chapter[key]);
    if (field) parsed[key] = field;
  }
  if (chapter.sceneEnd !== undefined && typeof chapter.sceneEnd !== 'boolean') {
    throw new Error('模型返回的场景收束标记无效。');
  }
  if (typeof chapter.sceneEnd === 'boolean') parsed.sceneEnd = chapter.sceneEnd;
  return parsed;
}

function parsePayload(content: string): Record<string, unknown> {
  const parsed = tryParseAiJson(content);
  const record = objectValue(parsed);
  if (!record) throw new Error('模型返回的内容不是有效 JSON。');
  return record;
}

function currentChapterContext(chapters: NovelVolumePlan['chapters'], targetChapterIndexes?: number[]) {
  const selected = targetChapterIndexes?.length ? new Set(targetChapterIndexes) : undefined;
  return chapters.map((chapter) => {
    const scope = selected ? (selected.has(chapter.index) ? '【可重拟】' : '【只读】') : '【已知章纲】';
    return `${scope} 第${chapter.index}章《${chapter.title}》：${chapter.goal}${chapter.characterChange ? `；人物变化：${chapter.characterChange}` : ''}${chapter.endingHook ? `；章末衔接：${chapter.endingHook}` : ''}`;
  }).join('\n') || '（尚无既有章纲）';
}

function proseContext(novel: Novel, targetChapterIndexes?: number[], insertAfterIndex?: number) {
  const finals = (novel.chapters ?? []).filter((chapter) => chapter.status === 'final').sort((a, b) => a.index - b.index);
  const anchors = targetChapterIndexes?.length ? targetChapterIndexes : insertAfterIndex === undefined ? [] : [insertAfterIndex];
  const selected = targetChapterIndexes?.length ? new Set(targetChapterIndexes) : undefined;
  const first = Math.min(...anchors) - 2;
  const last = Math.max(...anchors) + 2;
  const relevant = anchors.length
    ? finals.filter((chapter) => chapter.index >= first && chapter.index <= last)
    : finals.slice(-5);
  return relevant
    .map((chapter) => {
      const body = !chapter.contentStatus || chapter.contentStatus === 'loaded'
        ? chapter.content.slice(0, 700)
        : '（正文尚未加载）';
      return `${selected?.has(chapter.index) ? '【目标范围】' : '【连续性参考】'} 第${chapter.index}章《${chapter.title}》：${chapter.summary || body}`;
    }).join('\n') || '（尚无可用的已定稿正文摘要）';
}

function previousVolumesContext(outline: NovelOutline, volume?: NovelVolumePlan) {
  if (!volume) return { text: '', previousVolumeId: undefined as string | undefined, summarySeed: '' };
  const position = outline.volumes.indexOf(volume);
  if (position <= 0) return { text: '', previousVolumeId: undefined as string | undefined, summarySeed: '' };
  const priors = outline.volumes.slice(0, position);
  const lastPrior = priors.at(-1);
  const lines = priors.map((item, idx) => {
    const synopsis = getVolumeSynopsis(item) || '（未填写卷纲）';
    const tailChapters = idx === priors.length - 1 && item.chapters.length
      ? `\n  收束章纲：${item.chapters.slice(-3).map((ch) => `第${ch.index}章《${ch.title}》：${ch.goal}`).join('；')}`
      : '';
    return `- 第${idx + 1}卷《${item.title || '未命名'}》：${synopsis}${tailChapters}`;
  });
  return {
    text: lines.join('\n'),
    previousVolumeId: lastPrior?.id,
    summarySeed: lastPrior ? getVolumeSynopsis(lastPrior) : '',
  };
}

function volumeCastRoster(novel: Novel, volumeId?: string, previousVolumeId?: string) {
  const targetVolumeIds = new Set([volumeId, previousVolumeId].filter((id): id is string => Boolean(id)));
  const relevant = (novel.cast ?? []).filter((character) =>
    character.isProtagonist
    || character.contextMode === 'resident'
    || (character.relatedVolumeIds ?? []).some((id) => targetVolumeIds.has(id)),
  );
  return {
    characters: relevant,
    names: relevant.map((character) => character.name.trim()).filter(Boolean),
  };
}

/** Return only character cards that were NOT already rendered inside `context` to prevent duplicate payloads. */
function missingCastRosterText(characters: Novel['cast'], context: string): string {
  const missing = characters.filter((character) => {
    const name = character.name.trim();
    return Boolean(name) && !context.includes(`【${name}`);
  });
  return missing.map((character) => formatApprovedCharacterCardForPrompt(character)).filter(Boolean).join('\n');
}

/** Include active MOD style extensions so genre tone is respected. */
function buildBlueprintStyleBlocks(writingExtensions?: Partial<ContentStyleSettings> | null): string[] {
  if (!writingExtensions) return [];
  const extensions = normalizeWritingPromptExtensions(writingExtensions);
  return extensions.modEnabled && extensions.modPrompt.trim()
    ? [`【MOD】\n${extensions.modPrompt.trim()}`]
    : [];
}

function validateScope(outline: NovelOutline, volumeId?: string, targetChapterIndexes?: number[], insertAfterIndex?: number) {
  const volume = volumeId ? outline.volumes.find((item) => item.id === volumeId) : undefined;
  if (volumeId && !volume) throw new Error('当前卷已不在这份大纲中，请刷新后重试。');
  const scopedChapters = getChapterPlans(outline, volumeId);
  if (targetChapterIndexes?.length) {
    const available = new Set(scopedChapters.map((chapter) => chapter.index));
    const unique = new Set(targetChapterIndexes);
    if (unique.size !== targetChapterIndexes.length || targetChapterIndexes.some((index) => !Number.isInteger(index) || !available.has(index))) {
      throw new Error('局部重拟范围包含不存在或重复的章节，原章纲已保留。');
    }
    const sorted = [...scopedChapters].sort((a, b) => a.index - b.index);
    const positions = targetChapterIndexes.map((index) => sorted.findIndex((chapter) => chapter.index === index)).sort((a, b) => a - b);
    if (positions.some((position, order) => order > 0 && position !== positions[order - 1] + 1)) {
      throw new Error('局部重拟只能选择连续章节。');
    }
  }
  if (insertAfterIndex !== undefined) {
    if (!Number.isInteger(insertAfterIndex) || !scopedChapters.some((chapter) => chapter.index === insertAfterIndex)) {
      throw new Error('插入位置不存在，原章纲已保留。');
    }
    if (targetChapterIndexes?.length) throw new Error('局部重拟与新增插入不能同时使用。');
  }
  return { volume, scopedChapters };
}

/**
 * Flatten anchor chapters and inserted slot modules into a single ordered chapter sequence
 * with automatically recalculated chapter numbers starting at `startIndex`.
 */
export function flattenBlueprintToChapters(blueprint: VolumeBlueprint, startIndex = 1): FlattenedBlueprintItem[] {
  const items: FlattenedBlueprintItem[] = [];
  let cursor = startIndex;
  const slotsByAnchor = new Map<string | null, BlueprintSlot[]>();
  for (const slot of blueprint.slots) {
    const bucket = slotsByAnchor.get(slot.afterAnchorId) ?? [];
    bucket.push(slot);
    slotsByAnchor.set(slot.afterAnchorId, bucket);
  }

  const pushSlots = (afterAnchorId: string | null) => {
    for (const slot of slotsByAnchor.get(afterAnchorId) ?? []) {
      for (const mod of slot.insertedModules) {
        mod.chapters.forEach((chapter, offset) => {
          items.push({
            kind: 'module',
            sourceId: mod.id,
            slotId: slot.id,
            moduleTitle: mod.title,
            chapterOffsetInSource: offset,
            computedIndex: cursor,
            chapter,
          });
          cursor += 1;
        });
      }
    }
  };

  pushSlots(null);
  for (const anchor of blueprint.anchors) {
    items.push({
      kind: 'anchor',
      sourceId: anchor.id,
      anchorLabel: anchor.label,
      chapterOffsetInSource: 0,
      computedIndex: cursor,
      chapter: anchor.chapter,
    });
    cursor += 1;
    pushSlots(anchor.id);
  }
  return items;
}

/** Insert a drawn module card into a slot and clear its pending candidate cards. */
export function insertModuleIntoSlot(blueprint: VolumeBlueprint, slotId: string, card: BlueprintModuleCard, instanceId: string): VolumeBlueprint {
  const clonedCard: BlueprintModuleCard = {
    ...card,
    id: instanceId,
    chapters: card.chapters.map((chapter) => ({ ...chapter })),
  };
  return {
    ...blueprint,
    slots: blueprint.slots.map((slot) => slot.id === slotId
      ? { ...slot, insertedModules: [...slot.insertedModules, clonedCard], drawnCandidates: undefined, pinnedCandidateIds: undefined }
      : slot),
  };
}

/** Toggle pin/lock state for a candidate card inside a slot so re-rolls preserve pinned cards. */
export function toggleSlotCandidatePin(blueprint: VolumeBlueprint, slotId: string, candidateId: string): VolumeBlueprint {
  return {
    ...blueprint,
    slots: blueprint.slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      if (!(slot.drawnCandidates ?? []).some((card) => card.id === candidateId)) return slot;
      const current = new Set(slot.pinnedCandidateIds ?? []);
      if (current.has(candidateId)) current.delete(candidateId);
      else current.add(candidateId);
      return { ...slot, pinnedCandidateIds: [...current] };
    }),
  };
}

/** Merge newly drawn replacement cards with pinned cards in their original order and record seen history. */
export function applySlotCandidateDraw(
  blueprint: VolumeBlueprint,
  slotId: string,
  newCards: BlueprintModuleCandidate[],
): VolumeBlueprint {
  return {
    ...blueprint,
    slots: blueprint.slots.map((slot) => {
      if (slot.id !== slotId) return slot;
      const pinnedSet = new Set(slot.pinnedCandidateIds ?? []);
      const existing = slot.drawnCandidates ?? [];
      const nextCards: BlueprintModuleCandidate[] = [];
      let replacementCursor = 0;
      if (existing.length > 0 && pinnedSet.size > 0) {
        for (const card of existing) {
          if (pinnedSet.has(card.id)) {
            nextCards.push(card);
          } else if (replacementCursor < newCards.length) {
            nextCards.push(newCards[replacementCursor]);
            replacementCursor += 1;
          }
        }
        while (replacementCursor < newCards.length) {
          nextCards.push(newCards[replacementCursor]);
          replacementCursor += 1;
        }
      } else {
        nextCards.push(...newCards);
      }
      const nextSeen = [...(slot.seenCandidateSummaries ?? [])];
      for (const card of newCards) {
        const entry = `《${card.title}》（${card.flavor}）：${card.summary}`;
        if (!nextSeen.includes(entry)) nextSeen.push(entry);
      }
      return {
        ...slot,
        drawnCandidates: nextCards,
        pinnedCandidateIds: nextCards.filter((card) => pinnedSet.has(card.id)).map((card) => card.id),
        seenCandidateSummaries: nextSeen.slice(-12),
      };
    }),
  };
}

/** Remove an inserted module from a slot; later chapter numbers reflow automatically via flatten. */
export function removeModuleFromSlot(blueprint: VolumeBlueprint, slotId: string, moduleId: string): VolumeBlueprint {
  return {
    ...blueprint,
    slots: blueprint.slots.map((slot) => slot.id === slotId
      ? { ...slot, insertedModules: slot.insertedModules.filter((mod) => mod.id !== moduleId) }
      : slot),
  };
}

/** Remove a single chapter from an inserted module (or drop the module if it becomes empty). */
export function removeChapterFromModule(blueprint: VolumeBlueprint, slotId: string, moduleId: string, chapterOffset: number): VolumeBlueprint {
  return {
    ...blueprint,
    slots: blueprint.slots.map((slot) => slot.id === slotId
      ? {
          ...slot,
          insertedModules: slot.insertedModules
            .map((mod) => mod.id === moduleId ? { ...mod, chapters: mod.chapters.filter((_, index) => index !== chapterOffset) } : mod)
            .filter((mod) => mod.chapters.length > 0),
        }
      : slot),
  };
}

/** Ensure a slot exists right after `afterAnchorId` so authors can expand at any gap. */
export function ensureSlotAfterAnchor(blueprint: VolumeBlueprint, afterAnchorId: string | null, slotId: string, title: string, hint: string): { blueprint: VolumeBlueprint; slotId: string } {
  const existing = blueprint.slots.find((slot) => slot.afterAnchorId === afterAnchorId);
  if (existing) return { blueprint, slotId: existing.id };
  const nextSlot: BlueprintSlot = { id: slotId, afterAnchorId, title, hint, insertedModules: [] };
  return {
    blueprint: { ...blueprint, slots: [...blueprint.slots, nextSlot] },
    slotId,
  };
}

/** Always append a fresh independent slot after `afterAnchorId`, supporting arbitrary multiple slots per gap. */
export function addSlotAfterAnchor(
  blueprint: VolumeBlueprint,
  afterAnchorId: string | null,
  slotId: string,
  title: string,
  hint: string,
): VolumeBlueprint {
  const nextSlot: BlueprintSlot = { id: slotId, afterAnchorId, title, hint, insertedModules: [] };
  return {
    ...blueprint,
    slots: [...blueprint.slots, nextSlot],
  };
}

/** Remove an entire slot (and any modules inside it) from the blueprint. */
export function removeSlotFromBlueprint(blueprint: VolumeBlueprint, slotId: string): VolumeBlueprint {
  return {
    ...blueprint,
    slots: blueprint.slots.filter((slot) => slot.id !== slotId),
  };
}

function parseBlueprintPayload(raw: Record<string, unknown>): VolumeBlueprint {
  const source = objectValue(raw.blueprint) ?? raw;
  const title = stringValue(source.title) || '卷纲锚点骨架';
  const summary = stringValue(source.summary);
  if (!summary || !Array.isArray(source.anchors) || !source.anchors.length) {
    throw new Error('模型返回的卷纲骨架缺少概要或必触发锚点章节。');
  }
  const seenAnchorIds = new Set<string>();
  const anchors: BlueprintAnchor[] = source.anchors.map((item, position) => {
    const record = objectValue(item);
    if (!record) throw new Error('模型返回的锚点结构不完整。');
    let id = stringValue(record.id) || `anchor-${position + 1}`;
    while (seenAnchorIds.has(id)) id = `${id}-${position + 1}`;
    seenAnchorIds.add(id);
    const chapter = parseChapterItem(record.chapter ?? record);
    const label = stringValue(record.label) || chapter.title;
    return { id, label, chapter };
  });

  const rawSlots = Array.isArray(source.slots) ? source.slots : [];
  const slots: BlueprintSlot[] = [];
  const seenSlotIds = new Set<string>();
  const seenPositions = new Set<string | null>();
  for (let index = 0; index < rawSlots.length; index += 1) {
    const record = objectValue(rawSlots[index]);
    if (!record) continue;
    const rawAfter = record.afterAnchorId;
    const afterAnchorId = rawAfter === null || rawAfter === '' || rawAfter === 'start'
      ? null
      : typeof rawAfter === 'string' && seenAnchorIds.has(rawAfter.trim())
        ? rawAfter.trim()
        : undefined;
    if (afterAnchorId === undefined) continue;
    const slotTitle = stringValue(record.title);
    const slotHint = stringValue(record.hint);
    if (!slotTitle || !slotHint) continue;
    // Keep at most one default slot per gap during initial extraction.
    if (seenPositions.has(afterAnchorId)) continue;
    seenPositions.add(afterAnchorId);
    let id = stringValue(record.id) || `slot-${index + 1}`;
    while (seenSlotIds.has(id)) id = `${id}-${index + 1}`;
    seenSlotIds.add(id);
    slots.push({ id, afterAnchorId, title: slotTitle, hint: slotHint, insertedModules: [] });
  }

  return { title, summary, anchors, slots };
}

function parseBeatItem(value: unknown): BlueprintModuleBeat {
  const item = objectValue(value);
  if (!item) throw new Error('模型返回的章节预览条目结构不完整。');
  const title = stripChapterPrefix(stringValue(item.title));
  const beat = stringValue(item.beat) || stringValue(item.goal) || stringValue(item.summary);
  if (!title || !beat) throw new Error('模型返回的章节预览缺少标题或一句话剧情。');
  return { title, beat };
}

function candidateSignature(beats: BlueprintModuleBeat[]): string {
  return beats.map((entry) => `${entry.title}\u0000${entry.beat.replace(/\s+/gu, '')}`).join('\u0001');
}

function parseDrawnCardsPayload(
  raw: Record<string, unknown>,
  slotId: string,
  expectedCount: number,
  pinnedCards: BlueprintModuleCandidate[] = [],
  batchNonce = '',
): BlueprintModuleCandidate[] {
  const list = raw.cards ?? raw.modules ?? raw.options;
  if (!Array.isArray(list) || list.length < expectedCount) {
    throw new Error(`模型未返回完整的 ${expectedCount} 张候选剧情模组卡，请重试。`);
  }
  const seenSignatures = new Set<string>(pinnedCards.map((card) => candidateSignature(card.beats)));
  const cards: BlueprintModuleCandidate[] = list.slice(0, expectedCount).map((item, index) => {
    const record = objectValue(item);
    if (!record) throw new Error('模型返回的模组卡片结构不完整。');
    const title = stringValue(record.title);
    const summary = stringValue(record.summary);
    const flavor = stringValue(record.flavor) || `路线${index + 1}`;
    const rawBeats = record.beats ?? record.chapters;
    if (!title || !summary || !Array.isArray(rawBeats) || !rawBeats.length) {
      throw new Error('模型返回的模组卡片缺少标题、简介或章节列表。');
    }
    const beats = rawBeats.map(parseBeatItem);
    const signature = candidateSignature(beats);
    if (seenSignatures.has(signature)) {
      throw new Error('模型返回了重复的候选剧情模组，请重新抽卡。');
    }
    seenSignatures.add(signature);
    return {
      id: `${slotId}-card-${batchNonce ? `${batchNonce}-` : ''}${index + 1}`,
      title,
      summary,
      flavor,
      beats,
    };
  });
  return cards;
}

function parseExpandedModulePayload(raw: Record<string, unknown>, candidate: BlueprintModuleCandidate, instanceId: string): BlueprintModuleCard {
  const source = objectValue(raw.module) ?? objectValue(raw.card) ?? raw;
  const rawChapters = source.chapters;
  if (!Array.isArray(rawChapters) || !rawChapters.length) {
    throw new Error('模型未返回展开后的章节细纲，请重试。');
  }
  const chapters = rawChapters.map(parseChapterItem);
  return {
    id: instanceId,
    title: stringValue(source.title) || candidate.title,
    summary: stringValue(source.summary) || candidate.summary,
    flavor: stringValue(source.flavor) || candidate.flavor,
    chapters,
  };
}

/**
 * Step 1 of modular planning: extract must-happen anchor chapters and expandable slots
 * from the volume synopsis without forcing a fixed total chapter count.
 */
export async function generateVolumeBlueprint({
  novel,
  outline,
  volumeId,
  apiSettings,
  writingExtensions,
  wordsPerChapter,
  instruction,
  targetChapterIndexes,
  insertAfterIndex,
  signal,
  requestCompletion = requestCompletionWithUsage,
}: {
  novel: Novel;
  outline: NovelOutline;
  volumeId?: string;
  apiSettings: ApiSettings;
  writingExtensions?: Partial<ContentStyleSettings>;
  wordsPerChapter?: number;
  instruction?: string;
  targetChapterIndexes?: number[];
  insertAfterIndex?: number;
  signal?: AbortSignal;
  requestCompletion?: Completion;
}): Promise<{ blueprint: VolumeBlueprint; tokens: number }> {
  const { volume, scopedChapters } = validateScope(outline, volumeId, targetChapterIndexes, insertAfterIndex);
  if (wordsPerChapter !== undefined && (!Number.isInteger(wordsPerChapter) || wordsPerChapter < 1)) {
    throw new Error('每章字数必须是大于 0 的整数。');
  }
  const authorInstruction = stringValue(instruction);
  const scope = volume ? `第${outline.volumes.indexOf(volume) + 1}卷《${volume.title || '未命名'}》` : '未分卷章节';
  const anchors = targetChapterIndexes?.length ? targetChapterIndexes : insertAfterIndex === undefined ? [] : [insertAfterIndex];
  const firstAnchor = Math.min(...anchors);
  const lastAnchor = Math.max(...anchors);
  const boundaries = anchors.length
    ? scopedChapters.slice(
      Math.max(0, scopedChapters.findIndex((chapter) => chapter.index === firstAnchor) - 2),
      scopedChapters.findIndex((chapter) => chapter.index === lastAnchor) + 3,
    )
    : scopedChapters;
  const chapterContext = currentChapterContext(boundaries, targetChapterIndexes);
  const volumeSynopsis = volume ? getVolumeSynopsis(volume) : '';
  const priorVolumes = previousVolumesContext(outline, volume);
  const castRoster = volumeCastRoster(novel, volumeId, priorVolumes.previousVolumeId);
  const retrievalQuery = [
    `为${scope}拆解必触发锚点章与可发散插槽`,
    volumeSynopsis,
    priorVolumes.summarySeed,
    castRoster.names.length ? `核心人物：${castRoster.names.join('、')}` : '',
    anchors.length ? chapterContext : '',
    authorInstruction ? `作者要求：${authorInstruction}` : '',
  ].filter(Boolean).join('\n');
  const context = buildNovelCharacterContext(
    novel,
    retrievalQuery,
    '',
    undefined,
    anchors.length ? { chapterIndex: firstAnchor } : undefined,
  ).slice(0, 12000);

  const groupEnd = scopedChapters.at(-1)?.index;
  const scopeRule = targetChapterIndexes?.length
    ? `本次只重拟连续章节 ${targetChapterIndexes.join('、')} 对应的必定触发锚点；其他只读章节不得改写或提前完成。`
    : insertAfterIndex !== undefined
      ? `本次只在第${insertAfterIndex}章之后插入新锚点；前后既有章节均只读，不得改写或提前完成。`
      : groupEnd !== undefined
        ? `本次是在第${groupEnd}章之后继续规划新锚点；现有章节均只读，不得重复或改写。`
        : '本次为整卷提取骨架：只把卷纲中明确必定发生的事件落成独立锚点章（anchors），中间不预先生成插槽。';

  const extraCastText = missingCastRosterText(castRoster.characters, context);
  const styleBlocks = buildBlueprintStyleBlocks(writingExtensions);
  const messages: OpenAIChatMessage[] = [
    {
      role: 'system',
      content: [
        '你是中文长篇小说的结构编辑，只输出 JSON。',
        '你的任务是从作者的卷纲中**只提取「必定触发的硬锚点章（anchors）」**——即卷纲里明确交代、一定会发生的硬节点，每个节点落为 1 个独立章节。锚点之间需要插几个插槽、写什么分支剧情，全部留给作者随后手动添加决定，你不需要生成插槽（slots 固定输出空数组 []）。',
        '关键原则：',
        '1. 不要为了凑章数在 anchors 里硬编额外副本或过渡章；只放必定触发的硬锚点。但若卷纲中某个大事件跨度很大（例如“仙道大会”“宗门大战”），请将其自然拆成“启幕/进入”与“收束/结果”等起止锚点，把中间留白交给作者后续自由加槽，避免把整场大事件硬挤进 1 章。',
        '2. 章节标题只写章名本身，不要加“第1章”等序号前缀（最终章号会在作者完成抽卡后统一自动顺延计算）。',
        wordsPerChapter ? `3. 每章容量参考：约 ${wordsPerChapter} 字/章，请据此判断每个锚点单章能承载的事件量。` : '',
        '返回格式：{"title":"骨架标题","summary":"一句话概括全卷锚点走向","anchors":[{"id":"a1","label":"硬锚点简名","chapter":{"title":"章名","goal":"本章必发生的具体事件与人物状态变化","endingHook":"可选章末衔接","sceneEnd":false,"characterChange":"可选人物变化","foreshadowing":"可选伏笔"}}],"slots":[]}',
        scopeRule,
        authorInstruction ? `【作者明确要求·最高优先级】\n${authorInstruction}` : '',
        ...styleBlocks,
        `【作品上下文】\n${context}`,
        extraCastText ? `【补充关联人物】\n${extraCastText}` : '',
        `【全书主线】\n${outline.summary || '（未填写）'}`,
        priorVolumes.text ? `【前卷脉络与收束衔接】\n${priorVolumes.text}` : '',
        `【${scope}卷纲】\n${volume ? volumeSynopsis || '（未填写）' : '（无分卷卷纲）'}`,
        `【现有章节与边界】\n${chapterContext}`,
        `【已定稿正文摘要】\n${proseContext(novel, targetChapterIndexes, insertAfterIndex)}`,
      ].filter(Boolean).join('\n\n'),
    },
    {
      role: 'user',
      content: '请仅提取本范围必定触发的硬锚点章（anchors），slots 留空数组 []，输出完整 JSON。',
    },
  ];

  if (signal?.aborted) throw new Error('卷纲骨架生成已取消。');
  const result = await requestCompletion({
    responseFormat: 'json',
    validateJson: (value) => Boolean(objectValue(value)),
    apiSettings: { ...apiSettings, streamingEnabled: false, thinkingDisabled: true },
    messages,
    purpose: 'novel-chapter-blueprint',
    signal,
    maxTokens: Math.min(Math.max(apiSettings.maxTokens || 6000, 5000), 16000),
    temperature: 0.55,
  });
  if (signal?.aborted) throw new Error('卷纲骨架生成已取消。');
  if (isTruncationFinishReason(result.finishReason)) {
    throw new Error('卷纲骨架生成被截断，请适当精简输入后重试。');
  }
  if (!result.content.trim()) throw new Error('模型返回的卷纲骨架为空，请重试。');

  const blueprint = { ...parseBlueprintPayload(parsePayload(result.content)), slots: [] };
  return {
    blueprint,
    tokens: (result.promptTokens ?? 0) + (result.completionTokens ?? 0),
  };
}

function buildSlotPromptContext({
  novel,
  outline,
  volumeId,
  blueprint,
  slotId,
  slotInstruction,
  baseIndex,
}: {
  novel: Novel;
  outline: NovelOutline;
  volumeId?: string;
  blueprint: VolumeBlueprint;
  slotId: string;
  slotInstruction?: string;
  baseIndex: number;
}) {
  const slot = blueprint.slots.find((item) => item.id === slotId);
  if (!slot) throw new Error('该发散插槽已不存在。');
  const volume = volumeId ? outline.volumes.find((item) => item.id === volumeId) : undefined;
  const scope = volume ? `第${outline.volumes.indexOf(volume) + 1}卷《${volume.title || '未命名'}》` : '未分卷章节';

  const flattened = flattenBlueprintToChapters(blueprint, baseIndex);
  const splitPosition = (() => {
    if (slot.afterAnchorId === null) {
      let index = 0;
      while (index < flattened.length && flattened[index].slotId === slot.id) index += 1;
      return index;
    }
    const anchorPos = flattened.findIndex((item) => item.kind === 'anchor' && item.sourceId === slot.afterAnchorId);
    if (anchorPos < 0) return flattened.length;
    let cursor = anchorPos + 1;
    while (cursor < flattened.length && flattened[cursor].slotId === slot.id) cursor += 1;
    return cursor;
  })();

  const beforeItems = flattened.slice(0, splitPosition);
  const afterItems = flattened.slice(splitPosition);
  const formatTimeline = (items: FlattenedBlueprintItem[]) =>
    items.map((item) =>
      `- [暂定第${item.computedIndex}章 · ${item.kind === 'anchor' ? `必触发锚点:${item.anchorLabel}` : `已插模组:${item.moduleTitle}`}]《${item.chapter.title}》：${item.chapter.goal}${item.chapter.endingHook ? `（衔接：${item.chapter.endingHook}）` : ''}`,
    ).join('\n') || '（无）';

  const userHint = stringValue(slotInstruction);
  const volumeSynopsis = volume ? getVolumeSynopsis(volume) : '';
  const priorVolumes = previousVolumesContext(outline, volume);
  const castRoster = volumeCastRoster(novel, volumeId, priorVolumes.previousVolumeId);
  const retrievalQuery = [
    `为${scope}的插槽「${slot.title}」构思可插入的剧情模组`,
    volumeSynopsis,
    castRoster.names.length ? `核心人物：${castRoster.names.join('、')}` : '',
    slot.hint,
    userHint,
  ].filter(Boolean).join('\n');
  const context = buildNovelCharacterContext(novel, retrievalQuery, '').slice(0, 10000);
  const extraCastText = missingCastRosterText(castRoster.characters, context);

  return {
    slot,
    volume,
    scope,
    userHint,
    volumeSynopsis,
    priorVolumes,
    castCharacters: castRoster.characters,
    extraCastText,
    retrievalQuery,
    context,
    beforeText: formatTimeline(beforeItems),
    afterText: formatTimeline(afterItems),
  };
}

/**
 * Step 2a of modular planning: draw lightweight pitch cards (title + arc summary + chapter beats)
 * for a single slot in one direct call. Supports pinning good cards and partial re-roll (`count < 3`)
 * with seen-history deduplication and adaptive prompt routing (plot arcs vs. intimate/adult arcs).
 */
export async function drawSlotModuleCandidates({
  novel,
  outline,
  volumeId,
  blueprint,
  slotId,
  apiSettings,
  writingExtensions,
  wordsPerChapter,
  slotInstruction,
  baseIndex = 1,
  count = 3,
  pinnedCards = [],
  avoidSummaries = [],
  signal,
  requestCompletion = requestCompletionWithUsage,
}: {
  novel: Novel;
  outline: NovelOutline;
  volumeId?: string;
  blueprint: VolumeBlueprint;
  slotId: string;
  apiSettings: ApiSettings;
  writingExtensions?: Partial<ContentStyleSettings>;
  wordsPerChapter?: number;
  slotInstruction?: string;
  baseIndex?: number;
  count?: number;
  pinnedCards?: BlueprintModuleCandidate[];
  avoidSummaries?: string[];
  signal?: AbortSignal;
  requestCompletion?: Completion;
}): Promise<{ cards: BlueprintModuleCandidate[]; tokens: number }> {
  const expectedCount = Math.max(1, Math.min(3, Math.trunc(count)));
  const ctx = buildSlotPromptContext({ novel, outline, volumeId, blueprint, slotId, slotInstruction, baseIndex });
  const styleBlocks = buildBlueprintStyleBlocks(writingExtensions);
  const pinnedBlock = pinnedCards.length
    ? pinnedCards
        .map((card, idx) => `${idx + 1}. 《${card.title}》（${card.flavor} · ${card.beats.length}章）：${card.summary}`)
        .join('\n')
    : '';
  const mergedAvoid = [...new Set([...(ctx.slot.seenCandidateSummaries ?? []), ...avoidSummaries])].slice(-12);
  const avoidBlock = mergedAvoid.length ? mergedAvoid.map((line, idx) => `${idx + 1}. ${line}`).join('\n') : '';

  const messages: OpenAIChatMessage[] = [
    {
      role: 'system',
      content: [
        '你是中文长篇小说的创意剧情与高潮桥段设计师，只输出 JSON。',
        `作者正在卷纲的两个既定事件之间“抽卡”获取可直接用于正文写作的桥段灵感。请你为这个指定空档设计 **${expectedCount} 套** 截然不同、高度具象的轻量模组提案；作者选中后系统再对选中的那一套展开完整细纲。`,
        '规则：',
        '1. **按本插槽的真实戏路自适应展开，写实体过程，严禁抽象空话与复读设定**：',
        '   - 写出具体的地点或事件起因、多方斗法/破局计策、人物互动交锋、具体反转与收获，不要只写“遭遇危机、增进默契”之类的空话；',
        '2. **按真实剧情跨度自主决定每张卡的章数**：完全根据该段具体事件/副本/角色线推进的实际篇幅与单章字数容量自然决定章数（小事件可 2–5 章，大副本或多阶段推进可自然展开到 5–12 章）。**严禁为了省事把候选卡机械排成“1章、2章、3章”的敷衍短梯队**。',
        expectedCount > 1
          ? `3. 这 ${expectedCount} 张卡之间必须靠**截然不同的具体事件/剧情分支、场景反差与节奏风味**拉开实质差异，避免同质化，章数随各自故事体量自然变化。`
          : '3. 本次只补抽 1 张全新替代卡，必须与作者已固定的候选卡在具体事件、场景反差与风味上形成鲜明反差，帮作者看看有没有更好的选择。',
        '4. 模组只写插入该空档的新增章节，**严禁重复或覆盖前文/后文已定锚点章的事件**；首章自然接住前文末尾，末章顺滑引出后文第一个锚点。',
        '5. 必须尊重并联动其他插槽已选中的模组设定，保持整卷因果连贯。',
        '6. 章节标题只写章名本身，不加“第X章”前缀；抽卡阶段每章提供「章名（title）」和「50–100 字的具体过程节拍（beat）」，把具体做了什么、用了什么手段/计策、发生什么具体反差写明白，方便作者一眼判断好不好看。',
        wordsPerChapter ? `7. 单章字数标尺：每章约 ${wordsPerChapter} 字，请据此合理评估该过程需要的真实章数。` : '',
        '返回格式：{"cards":[{"title":"模组卡名","flavor":"简短风味标签","summary":"3-4句话写清本模组的具体核心看点、推进步骤、场景反差与高潮落点","beats":[{"title":"章名","beat":"本章具体做了什么、用了什么手段/计策、发生什么具体过程与外部反差（50-100字）"}]}]}',
        ctx.userHint ? `【作者对本插槽的明确要求·最高优先级】\n${ctx.userHint}` : '',
        ...styleBlocks,
        pinnedBlock ? `【作者已固定保留的候选卡（请勿重复其思路，本次补抽需提供截然不同的新方向）】\n${pinnedBlock}` : '',
        avoidBlock ? `【本插槽此前已抽过的思路（严禁重复或换汤不换药，必须开拓全新方向）】\n${avoidBlock}` : '',
        `【作品上下文】\n${ctx.context}`,
        ctx.extraCastText ? `【补充关联人物】\n${ctx.extraCastText}` : '',
        `【全书主线】\n${outline.summary || '（未填写）'}`,
        ctx.priorVolumes.text ? `【前卷脉络与收束衔接】\n${ctx.priorVolumes.text}` : '',
        `【${ctx.scope}卷纲】\n${ctx.volume ? ctx.volumeSynopsis || '（未填写）' : '（无分卷卷纲）'}`,
        `【前文已定时间线】\n${ctx.beforeText}`,
        `【本次抽卡插槽】\n主题：${ctx.slot.title}\n发散方向：${ctx.slot.hint}${ctx.slot.insertedModules.length ? `\n（本插槽已插入 ${ctx.slot.insertedModules.length} 个模组，本次为在其后继续追加的新模组，不得重复已有内容）` : ''}`,
        `【后文已定时间线】\n${ctx.afterText}`,
      ].filter(Boolean).join('\n\n'),
    },
    {
      role: 'user',
      content: `请为插槽「${ctx.slot.title}」生成 ${expectedCount} 张具象扎实、不讲空话、彼此差异鲜明的候选剧情模组提案（cards 数组必须包含 ${expectedCount} 项），输出完整 JSON。`,
    },
  ];

  if (signal?.aborted) throw new Error('插槽抽卡已取消。');
  const result = await requestCompletion({
    responseFormat: 'json',
    validateJson: (value) => Boolean(objectValue(value)),
    apiSettings: { ...apiSettings, streamingEnabled: false, thinkingDisabled: true },
    messages,
    purpose: 'novel-chapter-slot-draw',
    signal,
    maxTokens: Math.min(Math.max(apiSettings.maxTokens || 8000, 8000), 16000),
    temperature: 0.9,
  });
  if (signal?.aborted) throw new Error('插槽抽卡已取消。');
  if (isTruncationFinishReason(result.finishReason)) {
    throw new Error('本轮抽卡结果被截断，请适当缩小补充要求或重新抽卡。');
  }
  if (!result.content.trim()) throw new Error('模型未返回候选模组，请重试。');

  const nonce = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const cards = parseDrawnCardsPayload(parsePayload(result.content), slotId, expectedCount, pinnedCards, nonce);
  return {
    cards,
    tokens: (result.promptTokens ?? 0) + (result.completionTokens ?? 0),
  };
}

/**
 * Step 2b of modular planning: expand the single user-selected module pitch card into full
 * 6-field chapter outlines with dedicated output budget.
 */
export async function expandSlotModuleCard({
  novel,
  outline,
  volumeId,
  blueprint,
  slotId,
  candidate,
  instanceId,
  apiSettings,
  writingExtensions,
  wordsPerChapter,
  slotInstruction,
  baseIndex = 1,
  signal,
  requestCompletion = requestCompletionWithUsage,
}: {
  novel: Novel;
  outline: NovelOutline;
  volumeId?: string;
  blueprint: VolumeBlueprint;
  slotId: string;
  candidate: BlueprintModuleCandidate;
  instanceId: string;
  apiSettings: ApiSettings;
  writingExtensions?: Partial<ContentStyleSettings>;
  wordsPerChapter?: number;
  slotInstruction?: string;
  baseIndex?: number;
  signal?: AbortSignal;
  requestCompletion?: Completion;
}): Promise<{ module: BlueprintModuleCard; tokens: number }> {
  const ctx = buildSlotPromptContext({ novel, outline, volumeId, blueprint, slotId, slotInstruction, baseIndex });
  const styleBlocks = buildBlueprintStyleBlocks(writingExtensions);
  const beatList = candidate.beats
    .map((item, idx) => `${idx + 1}. 《${item.title}》：${item.beat}`)
    .join('\n');

  const messages: OpenAIChatMessage[] = [
    {
      role: 'system',
      content: [
        '你是中文长篇小说的章纲细化编辑，只输出 JSON。',
        '作者已经选中了下面这张剧情模组提案，请你把它的每一章逐一展开成饱满、可直接用于正文写作的完整章纲。',
        '规则：',
        `1. 严格按提案的 ${candidate.beats.length} 章结构逐章展开（chapters 数组长度应为 ${candidate.beats.length}，不要擅自合并缩水），每章都要把**具体过程、具体手段/计策、具体场景细节与人物反差互动**写实写透，严禁写成空泛的“心理试探、增进感情、遭遇危机”式抽象概括，也不要反复复读主角已有的核心设定。`,
        '2. 严禁重复或覆盖前文/后文已定锚点章的事件；第 1 章须顺滑接住前文末尾，最后一章须自然引出后文第一个锚点。',
        '3. 章节标题只写章名本身，不要加“第X章”前缀。',
        wordsPerChapter ? `4. 单章字数标尺：每章约 ${wordsPerChapter} 字，请让每章细纲的具体事件密度与该字数体量相匹配。` : '',
        '返回格式：{"title":"模组名","summary":"模组梗概","flavor":"风味标签","chapters":[{"title":"章名","goal":"本章具体发生的过程步骤、手段/互动细节、关键反转与结果（建议150-260字，拒绝空话）","endingHook":"可选章末衔接","sceneEnd":false,"characterChange":"可选人物变化","foreshadowing":"可选伏笔与线索"}]}',
        ctx.userHint ? `【作者对本插槽的明确要求·最高优先级】\n${ctx.userHint}` : '',
        ...styleBlocks,
        `【作品上下文】\n${ctx.context}`,
        ctx.extraCastText ? `【补充关联人物】\n${ctx.extraCastText}` : '',
        `【全书主线】\n${outline.summary || '（未填写）'}`,
        ctx.priorVolumes.text ? `【前卷脉络与收束衔接】\n${ctx.priorVolumes.text}` : '',
        `【${ctx.scope}卷纲】\n${ctx.volume ? ctx.volumeSynopsis || '（未填写）' : '（无分卷卷纲）'}`,
        `【前文已定时间线】\n${ctx.beforeText}`,
        `【作者选中的模组提案】\n名称：${candidate.title}\n风味：${candidate.flavor}\n梗概：${candidate.summary}\n规划章目（共 ${candidate.beats.length} 章）：\n${beatList}`,
        `【后文已定时间线】\n${ctx.afterText}`,
      ].filter(Boolean).join('\n\n'),
    },
    {
      role: 'user',
      content: `请将模组「${candidate.title}」的全部 ${candidate.beats.length} 章逐一展开为饱满的完整章纲，输出完整 JSON。`,
    },
  ];

  if (signal?.aborted) throw new Error('模组细纲展开已取消。');
  const result = await requestCompletion({
    responseFormat: 'json',
    validateJson: (value) => Boolean(objectValue(value)),
    apiSettings: { ...apiSettings, streamingEnabled: false, thinkingDisabled: true },
    messages,
    purpose: 'novel-chapter-slot-expand',
    signal,
    maxTokens: Math.min(Math.max(apiSettings.maxTokens || 8000, candidate.beats.length * 600, 6000), 32000),
    temperature: 0.65,
  });
  if (signal?.aborted) throw new Error('模组细纲展开已取消。');
  if (isTruncationFinishReason(result.finishReason)) {
    throw new Error('模组细纲展开被截断，请重试或适当精简该插槽要求。');
  }
  if (!result.content.trim()) throw new Error('模型未返回展开后的模组细纲，请重试。');

  const expanded = parseExpandedModulePayload(parsePayload(result.content), candidate, instanceId);
  return {
    module: expanded,
    tokens: (result.promptTokens ?? 0) + (result.completionTokens ?? 0),
  };
}
