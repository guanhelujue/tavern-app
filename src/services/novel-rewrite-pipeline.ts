import { inspectAiJson, parseAiJson } from '@/utils/ai-json';
import { recoverStructuredResponse } from '@/services/structured-response';
import { resolveNovelSystemPrompt } from '@/constants/novel-memory';
import { REWRITE_NET_IMPROVEMENT_EPSILON, REWRITE_PASS_SCORE } from '@/constants/novel-story-state';
import type {
  ApiSettings,
  ISODateString,
  NovelChapter,
  NovelContinuationPlan,
  NovelForecast,
  NovelRewriteAudit,
  NovelRewriteAuditIssue,
  NovelStoryAnalysis,
  NovelStoryFactProjection,
  NovelChapterMission,
  NovelCharacterRedLine,
  NovelHookTask,
} from '@/types/tavern';
import {
  mergeStoryAnalysisDelta,
  parseStoryAnalysisDelta,
  remapBatchDelta,
  type LlmCompletion,
  type LlmMessage,
  type StoryAnalysisDelta,
} from '@/services/novel-story-state';
import { buildNovelContextPack, type NovelContextPack } from '@/services/novel-context-pack';
import { buildChapterInstruction } from '@/utils/novel-chapter-planning';
import { assertChapterLength } from '@/utils/novel-chapter-length';

// ─────────────────────────────────────────────────────────────────────────────
// 上下文组装 —— 不可压缩层 + 可压缩层（带字符预算）
// ─────────────────────────────────────────────────────────────────────────────

export type RewriteContextInput = {
  novelName: string;
  novelSystemPrompt?: string;
  writingDirectives?: string;
  chapterIndex?: number;
  characterContext?: string;
  retrievalQuery?: string;
  analysis: NovelStoryAnalysis | null;
  /** Active SQLite projection generation; preferred over stale analysis rows. */
  storyFacts?: NovelStoryFactProjection[];
  mission?: NovelChapterMission;
  characterRedLines?: NovelCharacterRedLine[];
  hookTasks?: NovelHookTask[];
  /** 选中路线计划 + 推演（非空则注入路线约束）。 */
  plan: NovelContinuationPlan | null;
  forecast: NovelForecast | null;
  /** 上一章（章末状态）。 */
  lastChapter: NovelChapter | null;
  /** 已选定的场景原文，按章节顺序排列。 */
  recentChapters: NovelChapter[];
  /** 当前未定稿章节的正文。存在时优先以它作为章内连续性来源。 */
  currentDraftContent?: string;
  /** 用户指导输入。 */
  userGuide: {
    endingPreference: string;
    targetLength: string;
    mustKeep: string;
    mustAvoid: string;
  };
  /** 目标字数。 */
  targetWords: number;
  /** 作者是否要求本轮向章末收束。通用规划调用可省略。 */
  finishChapter?: boolean;
  /** 已由作者维护的伏笔关键词，分析层不再重复注入同名条目。 */
  authoredHookKeywords?: string[];
  /** 已由上层按本轮要求选出的跨章事件原文证据。当前仅负责注入，不负责检索或生成。 */
  eventEvidence?: readonly NovelEventEvidence[];
  /** Character budget for supplemental context; never truncates the novel's main prompt. */
  maxContextChars?: number;
  apiSettings?: Pick<ApiSettings, 'contextWindowTokens' | 'maxTokens'>;
};

/** The caller resolves this passage against the active canon before sending it. */
export type NovelEventEvidence = {
  eventId: string;
  label?: string;
  sourceChapterIndex: number;
  sourceChapterId: string;
  sourceRevisionId?: string;
  excerpt: string;
};

/** 组装章节写作上下文：小说主提示词 + 连贯性参考资料。 */
export function buildRewriteContext(input: RewriteContextInput): {
  systemPrompt: string;
  userPrompt: string;
  contextPack: NovelContextPack;
} {
  const continuingDraft = Boolean(input.currentDraftContent?.trim());
  const analysis = continuingDraft ? null : input.analysis;
  const targetChapter = input.chapterIndex;
  const retrievalQuery = [
    input.retrievalQuery,
    input.mission?.goal,
    input.lastChapter?.content.slice(-4000),
    input.userGuide.mustKeep,
    input.userGuide.mustAvoid,
  ].filter(Boolean).join('\n').toLocaleLowerCase();
  const requestedTerms = (input.retrievalQuery ?? '').toLocaleLowerCase().split(/[^\p{L}\p{N}]+/u).filter((term) => term.length >= 2);
  const relevant = (parts: string[]) =>
    parts.some((part) => {
      const value = part.trim().toLocaleLowerCase();
      if (!value) return false;
      if (retrievalQuery.includes(value) || requestedTerms.some((term) => value.includes(term))) return true;
      return (value.match(/[\u3400-\u9fff]+|[\p{L}\p{N}_-]{2,}/gu) ?? []).some((fragment) => {
        if (fragment.length >= 2 && retrievalQuery.includes(fragment)) return true;
        for (let i = 0; i + 3 <= fragment.length && /[\u3400-\u9fff]/u.test(fragment[i]); i++) {
          if (retrievalQuery.includes(fragment.slice(i, i + 3))) return true;
        }
        return false;
      });
    });
  const beforeTarget = (chapter: number | undefined | null) =>
    targetChapter === undefined || (typeof chapter === 'number' && chapter < targetChapter);
  const authoredHooks = new Set((input.authoredHookKeywords ?? []).map((item) => item.trim().toLocaleLowerCase()).filter(Boolean));
  const isAuthoredHook = (keyword: string) => authoredHooks.has(keyword.trim().toLocaleLowerCase());
  const activeFacts = (continuingDraft ? [] : input.storyFacts ?? []).filter((fact) => !fact.stale);
  const decode = (fact: NovelStoryFactProjection) => {
    try {
      const value: unknown = JSON.parse(fact.contentJson);
      return value && typeof value === 'object' ? value as Record<string, unknown> : {};
    } catch {
      return {};
    }
  };
  const projected = (pattern: RegExp) => activeFacts.filter((fact) => pattern.test(fact.factType));
  const projectedCharacters = projected(/^character(?:-state)?$/).map((fact) => {
    const value = decode(fact);
    const atChapter = typeof value.atChapter === 'number' ? value.atChapter : undefined;
    if (!beforeTarget(atChapter)) return null;
    return {
      id: String(value.characterId ?? value.id ?? fact.subjectId ?? fact.id),
      name: String(value.name ?? value.characterId ?? fact.subjectId ?? fact.id),
      profile: String(value.currentState ?? value.profile ?? ''),
      currentState: String(value.currentState ?? value.profile ?? ''),
      stateVersion: fact.stateVersion,
      locked: fact.locked,
      stale: fact.stale,
      sourceEventIds: [fact.sourceEventId],
    };
  }).filter((item): item is NonNullable<typeof item> => item !== null && relevant([item.id, item.name, item.profile]));
  const projectedWorldFacts = projected(/^world-fact$/).map((fact) => {
    const value = decode(fact);
    const sourceChapter = typeof value.sourceChapter === 'number'
      ? value.sourceChapter
      : typeof value.validFromChapter === 'number' ? value.validFromChapter : undefined;
    const validUntilChapter = typeof value.validUntilChapter === 'number' ? value.validUntilChapter : undefined;
    if (!beforeTarget(sourceChapter)) return null;
    if (targetChapter !== undefined && typeof value.validFromChapter === 'number' && targetChapter < value.validFromChapter) return null;
    if (targetChapter !== undefined && validUntilChapter !== undefined && targetChapter > validUntilChapter) return null;
    return {
      id: fact.id,
      subject: String(value.subject ?? fact.subjectId ?? fact.id),
      content: String(value.content ?? ''),
      stateVersion: fact.stateVersion,
      locked: fact.locked || value.canon === true,
      stale: fact.stale,
      sourceEventIds: [fact.sourceEventId],
    };
  }).filter((item): item is NonNullable<typeof item> => item !== null && relevant([item.id, item.subject, item.content]));
  const projectedHooks = projected(/^hook$/).map((fact) => {
    const value = decode(fact);
    const startChapter = typeof value.startChapter === 'number' ? value.startChapter : undefined;
    if (!beforeTarget(startChapter) || (typeof value.lastAdvancedChapter === 'number' && !beforeTarget(value.lastAdvancedChapter))) return null;
    return {
      id: String(value.id ?? fact.subjectId ?? fact.id),
      keyword: String(value.keyword ?? fact.subjectId ?? ''),
      description: String(value.description ?? ''),
      status: String(value.status ?? 'open'),
      stateVersion: fact.stateVersion,
      stale: fact.stale,
      sourceEventIds: [fact.sourceEventId],
    };
  }).filter((item): item is NonNullable<typeof item> => item !== null && !isAuthoredHook(item.keyword) && relevant([item.id, item.keyword, item.description]));
  const usableAnalysis = analysis
    ? {
        characters: analysis.characterStates.filter((item) => !item.stale && beforeTarget(item.atChapter) && relevant([item.characterId, item.currentState, item.goal, item.motive])),
        worldFacts: analysis.worldFacts.filter((item) => !item.stale && beforeTarget(item.sourceChapter) && (targetChapter === undefined || ((item.validFromChapter ?? 0) <= targetChapter && targetChapter <= (item.validUntilChapter ?? Infinity))) && relevant([item.subject, item.content])),
        hooks: analysis.hooks.filter((item) => !item.stale && beforeTarget(item.startChapter) && beforeTarget(item.lastAdvancedChapter ?? item.startChapter) && !isAuthoredHook(item.keyword) && relevant([item.keyword, item.description])),
      }
    : null;
  const contextPack = buildNovelContextPack(
    input.apiSettings ?? { contextWindowTokens: Math.max(4096, Math.ceil((input.maxContextChars ?? 6000) / 2) + 2048), maxTokens: 2048 },
    {
      currentChapterGoal: continuingDraft ? '' : input.mission?.goal || '',
      currentScene: continuingDraft ? '' : (input.currentDraftContent || input.lastChapter?.content || '').slice(-1200),
      recentChapterSummaries: continuingDraft ? [] : analysis?.chapterSummaries.filter((row) => !row.stale && row.chapter < (input.chapterIndex ?? ((input.lastChapter?.index ?? 0) + 1)) && !input.recentChapters.some((chapter) => chapter.index === row.chapter) && relevant([row.title, row.events, row.stateChanges])).slice(-4).map((row) => ({
        chapter: row.chapter, title: row.title, summary: `${row.events}；${row.stateChanges}`,
        stateVersion: analysis.stateVersion,
      })),
      activeCharacters: continuingDraft ? [] : projectedCharacters.length ? projectedCharacters : usableAnalysis?.characters.map((state) => ({
        id: state.characterId,
        name: analysis?.characters?.find((item) => item.id === state.characterId)?.name ?? state.characterId,
        currentState: `${state.currentState}；目标：${state.goal}；动机：${state.motive}`,
        stateVersion: analysis?.stateVersion,
      })),
      lockedWorldFacts: continuingDraft ? [] : projectedWorldFacts.length ? projectedWorldFacts : usableAnalysis?.worldFacts.map((fact) => ({
        id: fact.id, subject: fact.subject, content: fact.content,
        locked: fact.canon, stale: fact.stale, stateVersion: analysis?.stateVersion,
      })),
      relevantRelations: continuingDraft ? [] : analysis?.relationships.filter((relation) => !relation.stale && beforeTarget(relation.atChapter) && relevant([relation.fromCharacter, relation.toCharacter, relation.relation, relation.description])).map((relation) => ({
        id: relation.id, fromCharacter: relation.fromCharacter, toCharacter: relation.toCharacter,
        relation: relation.relation, description: relation.description, stateVersion: analysis.stateVersion,
      })),
      unresolvedHooks: continuingDraft ? [] : projectedHooks.length ? projectedHooks : usableAnalysis?.hooks.map((hook) => ({
        id: hook.id, keyword: hook.keyword, description: hook.description,
        status: hook.status, stateVersion: analysis?.stateVersion,
      })),
      styleConstraints: analysis ? [
        `视角：${analysis.styleProfile.pointOfView}；节奏：${analysis.styleProfile.pacing}；语言：${analysis.styleProfile.languageFeatures}`,
      ] : [],
      retrievalQuery: [
        input.retrievalQuery,
        input.mission?.goal,
        (input.currentDraftContent || input.lastChapter?.content)?.slice(-1200),
        continuingDraft ? '' : input.plan?.routeId,
        continuingDraft ? '' : input.userGuide.mustKeep,
        continuingDraft ? '' : input.userGuide.mustAvoid,
      ].filter(Boolean).join('\n'),
    },
  );

  // ── 不可压缩层：正史与世界规则 ──────────────────────────────────────────
  const protectedParts: string[] = [];
  if (!continuingDraft && input.mission) {
    protectedParts.push(
      `【本章任务卡】\n目标：${input.mission.goal}\n必须出场：${input.mission.mustAppearCharacterIds.join('、') || '无'}\n` +
      `必须推进剧情线：${input.mission.mustAdvanceThreadIds.join('、') || '无'}\n必须推进伏笔：${input.mission.mustAdvanceHookIds.join('、') || '无'}`,
    );
  }
  if (!continuingDraft && input.characterRedLines?.length) {
    protectedParts.push(`【人物红线卡】\n${input.characterRedLines.map((card) =>
      `- ${card.name}(${card.characterId})：不可变[${card.immutable.join('；') || '无'}]；当前[${card.currentState || '未知'}]；知道[${card.knows.join('、')}]；不知道[${card.unknown.join('、')}]`,
    ).join('\n')}`);
  }
  if (!continuingDraft && input.hookTasks?.length) {
    protectedParts.push(`【伏笔任务卡】\n${input.hookTasks.map((task) =>
      `- ${task.keyword}(${task.hookId})：${task.instruction}；逾期 ${task.overdueBy} 章；依赖[${task.dependsOn.join('、') || '无'}]；预期[${task.expectedPayoff || '未指定'}]`,
    ).join('\n')}`);
  }
  const chapterIndex = targetChapter ?? ((input.lastChapter?.index ?? 0) + 1);
  const eventEvidence = (input.eventEvidence ?? [])
    .filter((item) => item.excerpt.trim() && Number.isInteger(item.sourceChapterIndex)
      && item.sourceChapterIndex > 0 && item.sourceChapterIndex < chapterIndex)
    .map((item) => `第${item.sourceChapterIndex}章${item.label ? ` · ${item.label}` : ''}\n${item.excerpt.trim()}`);
  if (eventEvidence.length) {
    protectedParts.push(`【已选事件原文证据】\n以下片段只用于核对已经发生的往事，不代表本轮必须回忆；不得把片段外的细节补写成事实。\n${eventEvidence.join('\n\n')}`);
  }
  // ── 不可压缩层：用户要求 + 选中路线 ─────────────────────────────────────
  const guideLines = continuingDraft ? [] : [
    input.userGuide.endingPreference ? `结局倾向：${input.userGuide.endingPreference}` : '',
    input.userGuide.targetLength ? `篇幅参考：${input.userGuide.targetLength}` : '',
    input.userGuide.mustKeep ? `必须保留：${input.userGuide.mustKeep}` : '',
    input.userGuide.mustAvoid ? `禁止发生：${input.userGuide.mustAvoid}` : '',
  ].filter(Boolean);
  if (guideLines.length) protectedParts.push(`【用户要求】\n${guideLines.join('\n')}`);

  // Forecast routes are planning aids. They are intentionally omitted from a
  // normal writing turn unless the caller has already converted them into a
  // concrete chapter instruction.

  // ── 不可压缩层：上一章结尾 ──────────────────────────────────────────────
  if (!continuingDraft && input.lastChapter && input.recentChapters.every((chapter) => chapter.id !== input.lastChapter?.id)) {
    protectedParts.push(
      `【上一章结尾】第${input.lastChapter.index}章 ${input.lastChapter.title}\n${input.lastChapter.content.slice(-1200)}`,
    );
  }

  // ── 可压缩层：历史摘要 + 剧情线 + 相关事件 ──────────────────────────────
  const compressibleParts: string[] = [];
  if (analysis) {
    if (contextPack.recentChapterSummaries.length) {
      compressibleParts.push(`【较早剧情摘要】\n${contextPack.recentChapterSummaries.map((item) => `- ${item.text}`).join('\n')}`);
    }
    const style = analysis.styleProfile;
    if (style.pointOfView || style.sentenceLength) {
      compressibleParts.push(
        `【前文文风参考（服从小说主提示词）】视角：${style.pointOfView}；句长：${style.sentenceLength}；对话比例：${style.dialogueRatio}；节奏：${style.pacing}；语言：${style.languageFeatures}`,
      );
    }
  }

  // 上层已按场景和可用输入预算选好原文，保持原有顺序。
  const window = continuingDraft ? [] : input.recentChapters;
  if (window.length > 0) {
    compressibleParts.push(
        `【近期正文】\n${window
        .map((chapter) => `第${chapter.index}章 ${chapter.title}\n${chapter.content}`)
        .join('\n\n')}`,
    );
  }

  // ── 系统提示组装 ─────────────────────────────────────────────────────────
  const systemParts = [
    ...protectedParts,
    ...compressibleParts,
  ];

  const currentPackSections = continuingDraft ? [] : [
    ...contextPack.currentChapterGoal,
    ...(input.characterContext ? [] : contextPack.currentScene),
    ...(input.characterContext ? [] : contextPack.activeCharacters),
    ...contextPack.lockedWorldFacts,
    ...(input.characterContext ? [] : contextPack.relevantRelations),
    ...contextPack.unresolvedHooks,
  ];
  if (currentPackSections.length) {
    systemParts.unshift(`【当前剧情 Context Pack】\n${currentPackSections.map((item) => `- ${item.text}`).join('\n')}`);
  }

  const userPrompt = [
    `写《${input.novelName}》第${chapterIndex}章正文。`,
    chapterIndex === 1 && !continuingDraft
      ? '从开篇场景写起。'
      : '',
    input.targetWords > 0 ? `本轮新增正文约 ${input.targetWords} 字。` : '',
    input.finishChapter
      ? '本轮写到章末。按正文进展落实章纲的收束条件，保留必要的场景过程。'
      : '本轮只展开眼下的场景，在自然交接处停笔，把尚未发生的章纲内容留给后续轮次。',
  ].filter(Boolean).join('\n');

  const systemPrompt = systemParts.join('\n\n');
  return {
    systemPrompt: [
      `【小说主提示词】\n${resolveNovelSystemPrompt(input.novelSystemPrompt)}`,
      input.writingDirectives,
      '以实际正文判断已经发生的事，章纲仅提供本章方向。视角、文风和格式遵循作者的写作设定。',
      input.characterContext,
      systemPrompt,
    ].filter(Boolean).join('\n\n'),
    userPrompt,
    contextPack,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 8 维审查 —— 严格校验审计输出
// ─────────────────────────────────────────────────────────────────────────────

const AUDIT_CATEGORIES = new Set(['ooc', 'timeline', 'world', 'info', 'hook', 'plot', 'pacing', 'drift']);
const AUDIT_SEVERITIES = new Set(['critical', 'warning', 'info']);
const AUDIT_SCOPES = new Set(['local', 'structural']);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseAuditIssue(value: unknown, index: number): NovelRewriteAuditIssue {
  if (!isPlainObject(value)) {
    throw new Error(`审查输出非法：第 ${index} 个问题不是对象`);
  }
  const severity = value.severity;
  const category = value.category;
  const repairScope = value.repairScope ?? 'local';
  if (typeof severity !== 'string' || !AUDIT_SEVERITIES.has(severity)) {
    throw new Error(`审查输出非法：问题 ${index} 的 severity 非法`);
  }
  if (typeof category !== 'string' || !AUDIT_CATEGORIES.has(category)) {
    throw new Error(`审查输出非法：问题 ${index} 的 category 非法`);
  }
  if (typeof repairScope !== 'string' || !AUDIT_SCOPES.has(repairScope)) {
    throw new Error(`审查输出非法：问题 ${index} 的 repairScope 非法`);
  }
  return {
    id: `audit-issue-${Date.now()}-${index}`,
    severity: severity as NovelRewriteAuditIssue['severity'],
    category: category as string,
    description: typeof value.description === 'string' ? value.description : '',
    evidence: typeof value.evidence === 'string' ? value.evidence : '',
    suggestion: typeof value.suggestion === 'string' ? value.suggestion : '',
    repairScope: repairScope as NovelRewriteAuditIssue['repairScope'],
  };
}

export type RewriteAuditOutput = {
  issues: NovelRewriteAuditIssue[];
  score: number;
};

export function parseRewriteAudit(raw: string): RewriteAuditOutput {
  if (inspectAiJson(raw).status === 'partial') throw new Error('审查内容被截断，需要补全后才能判断通过。');
  const jsonSlice = raw;
  let parsed: unknown;
  try {
    parsed = parseAiJson(jsonSlice);
  } catch (error) {
    throw new Error(`审查输出不是合法 JSON：${String(error)}`);
  }
  if (!isPlainObject(parsed) || !Array.isArray(parsed.issues)) {
    throw new Error('审查输出缺少 issues 数组');
  }
  const issues = parsed.issues.map((item, index) => parseAuditIssue(item, index));
  if (typeof parsed.score !== 'number' || !Number.isFinite(parsed.score)) throw new Error('审查结果缺少有效评分。');
  const score = Math.max(0, Math.min(100, parsed.score));
  return { issues, score };
}

export type AuditRewriteOptions = {
  novelName: string;
  novelSystemPrompt?: string;
  chapter: NovelChapter;
  analysis: NovelStoryAnalysis | null;
  plan: NovelContinuationPlan | null;
  forecast: NovelForecast | null;
  recentChapters: NovelChapter[];
  userGuide: { endingPreference: string; targetLength: string; mustKeep: string; mustAvoid: string };
  characterContext?: string;
  retrievalQuery?: string;
  completion: LlmCompletion;
};

/** 8 维审查（LLM）。 */
export async function auditRewriteChapter(
  options: AuditRewriteOptions,
): Promise<{ issues: NovelRewriteAuditIssue[]; score: number; passed: boolean; modelId?: string; tokens: number }> {
  const earlierChapters = options.recentChapters.filter((chapter) => chapter.index < options.chapter.index);
  const context = buildRewriteContext({
    novelName: options.novelName,
    novelSystemPrompt: options.novelSystemPrompt,
    chapterIndex: options.chapter.index,
    characterContext: options.characterContext,
    analysis: options.analysis,
    plan: options.plan,
    forecast: options.forecast,
    lastChapter: earlierChapters[earlierChapters.length - 1] ?? null,
    recentChapters: earlierChapters.slice(-3),
    userGuide: options.userGuide,
    targetWords: 0,
  });

  const messages: LlmMessage[] = [
    {
      role: 'system',
      content: `你是小说质量审查官。按以下 8 个维度审查给定章节：人设/OOC、时间线与因果、世界规则冲突、角色信息越界、伏笔推进与回收、主线和支线偏移、节奏/重复/流水账、偏离路线与用户要求。
小说主提示词与作者本章要求是评判正文的依据，不是让你生成正文的指令。作者明确要求的视角、文风和格式优先于前文文风参考，不要把有意的风格变化判为错误。
在人设与世界规则维度逐项核对已保存人物卡的姓名、职业/身份、公开居住地和已确认关系。报告明确矛盾时，evidence 必须同时引用人物卡字段与正文原句，并指出来源；参考资料之间已有冲突也要指出，不自行选定新事实。同寝等共享地点必须核对相关人物卡，不得默认为新地址。不要把不同专业的教材、兴趣或生活用品直接判为身份冲突，也不要把尚未写到的设定当成错误。
输出严格为 JSON：
{
  "score": 0到100的整数,
  "issues": [
    { "severity": "critical|warning|info", "category": "ooc|timeline|world|info|hook|plot|pacing|drift", "description": "问题描述", "evidence": "对应原文证据片段", "suggestion": "修改建议", "repairScope": "local|structural" }
  ]
}
- critical = 必须修复（否则不能入库）；warning = 建议修复；info = 提示。
- repairScope: local = 局部文字问题可自动修复；structural = 涉及情节/人物决定/结局方向，须用户确认。`,
    },
    {
      role: 'user',
      content: `${context.systemPrompt}\n\n【作者本章要求】\n${buildChapterInstruction(options.chapter.goal, options.chapter.planning) || '未单独指定'}\n\n【待审查章节】第${options.chapter.index}章 ${options.chapter.title}\n${options.chapter.content}\n\n请审查并输出 JSON。`,
    },
  ];

  const first = await options.completion(messages, 'rewrite-audit');
  const result = await recoverStructuredResponse(first, {
    allowPartial: false,
    validate: (value) => { parseRewriteAudit(JSON.stringify(value)); return true; },
    repair: (prompt) => options.completion([...messages, { role: 'assistant', content: first.content }, { role: 'user', content: prompt }], 'rewrite-audit-repair'),
  });
  const parsed = parseRewriteAudit(result.content);

  return {
    ...parsed,
    passed: parsed.score >= REWRITE_PASS_SCORE && !parsed.issues.some((issue) => issue.severity === 'critical'),
    modelId: result.modelId,
    tokens: (result.promptTokens ?? 0) + (result.completionTokens ?? 0),
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 修订 —— 局部问题自动修复；结构性修改提示用户
// ─────────────────────────────────────────────────────────────────────────────

export type ReviseRewriteOptions = {
  novelName: string;
  novelSystemPrompt?: string;
  chapter: NovelChapter;
  audit: NovelRewriteAudit;
  completion: LlmCompletion;
  /** 用户确认后允许修订的结构性问题（默认仅 local）。 */
  allowStructural?: boolean;
};

export async function reviseRewriteChapter(
  options: ReviseRewriteOptions,
): Promise<{ content: string; modelId?: string; tokens: number }> {
  const repairIssues = options.audit.issues.filter((issue) => {
    if (issue.severity === 'info') {
      return false;
    }
    return issue.repairScope === 'local' || options.allowStructural;
  });

  if (repairIssues.length === 0) {
    return { content: options.chapter.content, tokens: 0 };
  }

  const issueBlock = repairIssues
    .map(
      (issue, index) =>
        `${index + 1}. [${issue.severity}/${issue.category}] ${issue.description}\n   证据：${issue.evidence}\n   建议：${issue.suggestion}`,
    )
    .join('\n');

  const messages: LlmMessage[] = [
    {
      role: 'system',
      content: `【小说主提示词】\n${resolveNovelSystemPrompt(options.novelSystemPrompt)}\n\n【本次任务：修订当前章节】\n根据审查问题修改给定章节，遵循小说主提示词和作者本章要求的视角、文风与输出格式。返回修订后的完整正文，保留整体结构，只修有问题的地方，不要重写无关段落或接写下一章。`,
    },
    {
      role: 'user',
      content: `【作者本章要求】\n${buildChapterInstruction(options.chapter.goal, options.chapter.planning) || '未单独指定'}\n\n【审查问题】\n${issueBlock}\n\n【原章节】\n${options.chapter.content}\n\n请输出修订后的完整正文。`,
    },
  ];

  const result = await options.completion(messages, 'rewrite-revise');
  assertChapterLength(result.content, options.chapter.targetWords);
  return {
    content: result.content,
    modelId: result.modelId,
    tokens: (result.promptTokens ?? 0) + (result.completionTokens ?? 0),
  };
}

/**
 * 决定是否采用修订版本：只有修订版明确更好时才替换，避免修复一个问题又变差。
 * 纯函数，供 store 与测试共用。
 */
export function shouldAdoptRevision(params: {
  originalScore: number;
  revisedScore: number;
  originalPassed: boolean;
  revisedPassed: boolean;
}): boolean {
  const { originalScore, revisedScore, originalPassed, revisedPassed } = params;
  // 明确更优：分数净提升超过容差，或从“未通过”升为“通过”。
  return revisedScore > originalScore + REWRITE_NET_IMPROVEMENT_EPSILON || (!originalPassed && revisedPassed);
}

// ─────────────────────────────────────────────────────────────────────────────
// 确认后状态增量提取 —— 从最终正文提取人物/伏笔/时间线/摘要增量
// ─────────────────────────────────────────────────────────────────────────────

export async function extractChapterStateDelta(options: {
  novelName: string;
  chapter: NovelChapter;
  analysis: NovelStoryAnalysis | null;
  completion: LlmCompletion;
}): Promise<StoryAnalysisDelta> {
  const systemPrompt = `你是小说状态抽取器。阅读给定章节正文，抽取本轮状态增量，供记忆库更新。
输出严格为 JSON（字段与分析引擎一致，只输出本章新出现或变化的内容）：
{
  "summaries": [{ "chapter": 1, "title": "章名", "events": "", "stateChanges": "", "hookActivity": "", "mood": "" }],
  "worldFacts": [{ "id": "", "subject": "", "content": "", "canon": true, "sourceChapter": 1, "validFromChapter": 1 }],
  "characters": [{ "id": "", "name": "", "role": "", "profile": "" }],
  "characterStates": [{ "characterId": "", "currentState": "", "goal": "", "motive": "", "speakingStyle": "", "knows": [], "unknown": [], "atChapter": 1 }],
  "relationships": [{ "id": "", "fromCharacter": "", "toCharacter": "", "relation": "", "description": "", "atChapter": 1 }],
  "timeline": [{ "id": "", "type": "timeline|location|faction|item|resource", "chapter": 1, "subject": "", "event": "" }],
  "plotThreads": [{ "id": "", "title": "", "kind": "main|sub|arc", "description": "", "progress": "", "startChapter": 1 }],
  "hooks": [{ "id": "", "keyword": "", "description": "", "type": "", "status": "open|progressing|deferred|resolved", "startChapter": 1, "lastAdvancedChapter": 1, "expectedPayoff": "", "importance": "minor|major|core", "dependsOn": [], "supportingEvidence": [], "note": "" }],
  "styleProfile": { "pointOfView": "", "sentenceLength": "", "dialogueRatio": "", "pacing": "", "languageFeatures": "" }
}`;

  const userPrompt = `《${options.novelName}》第${options.chapter.index}章 ${options.chapter.title}\n${options.chapter.content}\n\n请抽取本章状态增量，输出 JSON（chapter 从 1 开始即可，系统会换算绝对章节）。`;

  const messages: LlmMessage[] = [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
  ];
  const first = await options.completion(messages, 'story-state-delta');
  const result = await recoverStructuredResponse(first, {
    validate: (value) => { parseStoryAnalysisDelta(JSON.stringify(value)); return true; },
    repair: (prompt) => options.completion([...messages, { role: 'assistant', content: first.content }, { role: 'user', content: prompt }], 'story-state-delta-repair'),
  });

  // 严格校验；解析失败不写入状态。每次定稿必须留下当前章节的摘要
  // 作为后续正文检索的锚点，不能只返回人物或世界条目而跳过章节位置。
  const delta = shiftDeltaChapters(parseStoryAnalysisDelta(result.content), options.chapter.index - 1);
  const summary = delta.summaries.find((item) => item.chapter === options.chapter.index);
  if (!summary || ![summary.events, summary.stateChanges]
    .some((value) => value.trim())) {
    throw new Error(`第${options.chapter.index}章状态摘要不完整，无法定稿；请重试状态提取。`);
  }
  return delta;
}

/**
 * 将 delta 中的章节号换算为绝对章节号（offset = 绝对起点 - 1）。
 * 与状态分析一致，兼容模型输出「相对编号」与「绝对编号」两种习惯，
 * 避免模型按绝对章号输出时被无条件 +offset 推高。
 */
export function shiftDeltaChapters(delta: StoryAnalysisDelta, offset: number): StoryAnalysisDelta {
  return remapBatchDelta(delta, offset + 1, 1);
}

/** 确认章节后更新 StoryState：合并状态增量、stateVersion+1、推进 checkpoint。 */
export function applyChapterToStoryState(params: {
  analysis: NovelStoryAnalysis;
  chapter: NovelChapter;
  delta: StoryAnalysisDelta;
  now?: ISODateString;
}): NovelStoryAnalysis {
  const now = params.now ?? new Date().toISOString();
  const merged = mergeStoryAnalysisDelta(
    params.analysis,
    params.delta,
    params.chapter.index,
    now,
  );
  const nextStateVersion = merged.stateVersion + 1;
  return {
    ...merged,
    stateVersion: nextStateVersion,
    lastAnalyzedChapter: Math.max(merged.lastAnalyzedChapter, params.chapter.index),
    manifest: {
      ...merged.manifest,
      status: 'complete',
      progress: 1,
      updatedAt: now,
    },
    checkpoint: merged.checkpoint
      ? {
          ...merged.checkpoint,
          chapter: params.chapter.index,
          fingerprint: merged.checkpoint.fingerprint,
        }
      : merged.checkpoint,
  };
}
