import type { LoreSelectionRecord, Novel } from '@/types/tavern';
import { formatApprovedCharacterCardForPrompt, formatStoryCharacterStateForPrompt, selectCurrentStoryCharacterEntries, selectCurrentStoryParticipantEntries } from '@/domain/character/prompt-context';
import { resolveEffectiveCharacterRelationships } from '@/domain/character/relationships';
import { buildNovelOutlineChapterGuidance, parseExplicitChapterIndex, resolveNovelOutlineTurnRuntime } from '@/domain/novel/outline-runtime';
import { ensureNovelLoreEntries, getStoryLoreSource, getWorldOverviewSegments, selectNovelLore, shouldSuppressWorldLoreEntry } from '@/utils/novel-lore';
import { formatNovelForeshadowingContext } from '@/utils/novel-foreshadowing-workspace';

export const NOVEL_CAST_IDENTITY_RULE = '【出场人物与身份】角色库是已建档人物索引，不是全部出场名单。姓名、别名或明确身份匹配才能把场景人物对应到已有角色；不得因为名单中只有一位配角，就让其顶替场景中的其他人。角色卡未命中时，保留原文中的姓名或身份称呼，允许未建卡人物出场，不得擅改已有角色的职业、年龄或关系。';

type FoundationOptions = { includeBackground?: boolean; query?: string; names?: string[] };

function writingFoundation(novel: Novel, options: FoundationOptions) {
  const query = options.query?.toLocaleLowerCase() ?? '';
  const background = (value: string) => {
    if (options.includeBackground !== false) return value;
    return (value?.match(/[^。！？；\n]+[。！？；]?/gu) ?? []).filter((line) => {
      const sentence = line.trim().toLocaleLowerCase();
      const label = sentence.match(/^([^：:]{2,16})[：:]/u)?.[1].trim();
      return (label && query.includes(label)) || options.names?.some((name) => name.length >= 2 && sentence.includes(name) && query.includes(name));
    }).join('\n');
  };
  const era = background(novel.worldEra);
  const conflict = background(novel.worldConflict);
  const text = [
    novel.worldName ? `世界名称：${novel.worldName}` : '',
    era ? `时代背景：${era}` : '',
    conflict ? `核心冲突：${conflict}` : '',
    options.includeBackground !== false && novel.worldTone ? `整体基调：${novel.worldTone}` : '',
    novel.gameRules ? `作者约束：${novel.gameRules}` : '',
  ].filter(Boolean).join('\n');
  return { era, text };
}

/** Writing-only foundation: story constraints, never cast-derived identity fields. */
export function buildWritingSafeNovelFoundation(novel: Novel, options: FoundationOptions = {}): string {
  return writingFoundation(novel, options).text;
}

export function buildNovelRetrievalSeed(novel: Novel, instruction: string, recentText = '', persistedChapterMarker?: string): string {
  const chapter = parseExplicitChapterIndex(instruction);
  const opening = chapter === 1 || (chapter === undefined && !recentText.trim());
  return [
    instruction,
    recentText,
    buildNovelOutlineChapterGuidance(resolveNovelOutlineTurnRuntime(novel, instruction, persistedChapterMarker)),
    opening ? novel.initialStoryState : '',
    opening ? novel.projectBrief?.firstChapterGoal : '',
  ].filter((value, index, values) => Boolean(value) && values.indexOf(value) === index).join('\n');
}

/** Author-written outline constraints that must reach the normal chapter writer. */
export function buildNovelOutlineWritingConstraints(novel: Novel, instruction: string): string {
  const runtime = resolveNovelOutlineTurnRuntime(novel, instruction);
  const chapter = runtime?.current;
  if (!chapter) return '';

  const chapterLines = [
    chapter.characterChange?.trim() ? `人物变化：${chapter.characterChange.trim()}` : '',
    chapter.foreshadowing?.trim() ? `本章伏笔：${chapter.foreshadowing.trim()}` : '',
    chapter.endingHook?.trim() ? `章末钩子：${chapter.endingHook.trim()}` : '',
  ].filter(Boolean);
  if (!chapterLines.length) return '';
  return [
    chapterLines.length ? `【当前章纲约束·写作时落实】\n${chapterLines.join('\n')}` : '',
  ].filter(Boolean).join('\n\n');
}

/** Shared scene-aware context for the chapter writer and planning agents. */
export function buildNovelCharacterContext(novel: Novel, instruction: string, recentText = '', persistedChapterMarker?: string, options?: { continuation?: boolean; continuationQuery?: string; chapterIndex?: number; onLoreSelection?: (records: LoreSelectionRecord[]) => void }): string {
  const chapter = parseExplicitChapterIndex(instruction) ?? parseExplicitChapterIndex(persistedChapterMarker);
  const targetChapter = options?.chapterIndex ?? chapter;
  const runtime = targetChapter === undefined ? null : resolveNovelOutlineTurnRuntime(novel, `第${targetChapter}章`);
  const guidance = buildNovelOutlineChapterGuidance(runtime, { includeVolume: !options });
  const continuing = options?.continuation;
  const hardRules = novel.gameRules?.trim() ? `【作者硬规则】\n${novel.gameRules.trim()}` : '';
  const texts = continuing ? [options.continuationQuery?.trim() ?? ''] : [instruction, recentText];
  const query = texts.join('\n');

  const sceneChapter = novel.sceneState?.sourceTurnId?.match(/^analysis:(\d+)$/)?.[1];
  const scene = continuing || (options && sceneChapter && targetChapter !== undefined && Number(sceneChapter) >= targetChapter)
    ? undefined : novel.sceneState;
  const sceneParticipantIds = scene?.participantIds;
  const archives = ensureNovelLoreEntries(novel);
  const available = options && targetChapter !== undefined
    ? archives.filter(entry => (getStoryLoreSource(entry)?.chapter ?? 0) < targetChapter)
    : archives;
  const { selected, records } = selectNovelLore(available, continuing && !query ? recentText : query);
  if (continuing) options?.onLoreSelection?.(records);
  // A blank continuation follows the prose itself. Adding inferred character states here
  // can pull an off-stage character back into the scene without an author instruction.
  if (continuing && !query) return [hardRules, guidance, ...selected.map(entry => entry.content)].filter(Boolean).join('\n\n');
  const analysis = novel.novelStoryAnalysis;
  const maxChapter = options && targetChapter !== undefined ? targetChapter - 1 : targetChapter;
  const currentEntries = selectCurrentStoryCharacterEntries(novel, analysis, query, { sceneParticipantIds, chapterIndex: maxChapter });
  const sceneParticipants = selectCurrentStoryParticipantEntries(novel, currentEntries, query, { sceneParticipantIds });
  const currentCharacters = (continuing ? sceneParticipants : currentEntries)
    .map((entry) => {
      const cast = novel.cast.find((item) => item.id === entry.character.id || item.name === entry.character.name || item.aliases?.includes(entry.character.name));
      const card = cast ? formatApprovedCharacterCardForPrompt(cast) : '';
      const runtime = formatStoryCharacterStateForPrompt(entry.character, entry.state);
      return [card, runtime].filter(Boolean).join('；');
    })
    .filter(Boolean).join('\n');
  const relations = resolveEffectiveCharacterRelationships(novel.cast, analysis?.relationships ?? [], {
    includeStaticFallback: true,
    relevantNames: sceneParticipants.map((entry) => entry.character.name),
    storyCharacters: analysis?.characters,
    maxChapter,
  }).map((item) => `${item.fromCharacter}→${item.toCharacter}：${item.relation}${item.description ? `（${item.description}）` : ''}`).join('\n');
  if (continuing) {
    return [hardRules, guidance,
      currentCharacters ? `【本轮点名角色状态】\n${currentCharacters}` : '',
      relations ? `【本轮点名角色关系】\n${relations}` : '',
      ...selected.map((entry) => entry.content),
    ].filter(Boolean).join('\n\n');
  }
  const opening = targetChapter === 1 && !recentText.trim();
  const openingText = opening ? novel.projectBrief?.firstChapterGoal || novel.initialStoryState : '';
  const sceneSummary = options && sceneChapter && recentText.trim() ? '' : scene?.summary?.trim();
  const names = selected.flatMap(({ entry }) => [entry.name, ...entry.aliases]).map(name => name.trim().toLowerCase());
  const foundation = writingFoundation(novel, { includeBackground: opening || (!options && targetChapter === undefined), query, names });
  const overviewSegments = getWorldOverviewSegments(foundation.era, novel.gameRules);
  const selectedForOutput = selected.filter(({ entry }) => !shouldSuppressWorldLoreEntry(entry, overviewSegments));
  if (options?.onLoreSelection) {
    const includedIds = new Set(selectedForOutput.map(({ entry }) => entry.id));
    options.onLoreSelection(records.map(row => row.included && !includedIds.has(row.id)
      ? { ...row, included: false, reason: '已包含在世界背景或作者规则中' } : row));
  }
  return [
    NOVEL_CAST_IDENTITY_RULE,
    foundation.text ? `【当前创作设定】\n${foundation.text}` : '',
    novel.writingStyle?.trim() ? `【作者指定写作风格】\n${novel.writingStyle.trim()}` : '',
    formatNovelForeshadowingContext(novel, targetChapter, options ? query : undefined),
    openingText ? `【初始故事状态·开篇依据，后续沿用已发生剧情】\n${openingText}` : '',
    guidance,
    currentCharacters ? `【当前剧情人物状态】\n${currentCharacters}` : '',
    sceneSummary ? `【当前场景摘要】\n${sceneSummary}` : '',
    relations ? `【当前场景关系】\n${relations}` : '',
    ...selectedForOutput.map((entry) => entry.content),
  ].filter(Boolean).join('\n\n');
}
