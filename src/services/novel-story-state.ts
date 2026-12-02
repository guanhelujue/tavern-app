import { computeStoryFingerprint } from '@/constants/novel-story-state';
import type { NovelStoryAnalysis } from '@/types/tavern';

export type LlmMessage = {
  role: 'system' | 'user' | 'assistant';
  content: string;
};

/** LLM 调用抽象（store action 注入真实实现，测试注入 fake）。 */
export type LlmCompletion = (
  messages: LlmMessage[],
  purpose: string,
  signal?: AbortSignal,
) => Promise<{
  content: string;
  modelId?: string;
  promptTokens?: number;
  completionTokens?: number;
  /** 提供方返回的结束原因（如 'length' 表示被长度上限截断）。 */
  finishReason?: string;
}>;

// ─────────────────────────────────────────────────────────────────────────────
// 严格校验器 —— 所有 LLM 结构化输出必须通过，解析失败不得写入正式状态
// ─────────────────────────────────────────────────────────────────────────────

export {
  dedupeCharactersInAnalysis,
  mapModelChapter,
  mergeStoryAnalysisDelta,
  normalizeAnalysisEntityIds,
  normalizeUniqueEntityIds,
  parseStoryAnalysisDelta,
  remapBatchDelta,
} from './novel-story-state-delta';
export type { StoryAnalysisDelta } from './novel-story-state-delta';

/** 章节变化后失效分析：从指定章节开始重分析。 */
export function invalidateStoryAnalysis(
  analysis: NovelStoryAnalysis | null,
  fromChapterIndex: number,
): NovelStoryAnalysis | null {
  if (!analysis) {
    return null;
  }
  const startFrom = Math.max(0, fromChapterIndex - 1);
  return {
    ...analysis,
    lastAnalyzedChapter: Math.min(analysis.lastAnalyzedChapter, startFrom),
    manifest: {
      ...analysis.manifest,
      status: 'paused',
      progress: analysis.lastAnalyzedChapter > 0 ? startFrom / analysis.lastAnalyzedChapter : 0,
      updatedAt: new Date().toISOString(),
    },
    checkpoint:
      startFrom > 0 && analysis.checkpoint
        ? {
            chapter: startFrom,
            fingerprint: analysis.checkpoint.fingerprint,
            createdAt: analysis.checkpoint.createdAt,
          }
        : undefined,
  };
}

/** 正史是否已完整分析且指纹未变（可复用缓存）。 */
export function isStoryAnalysisFresh(
  analysis: NovelStoryAnalysis | null,
  finalChapters: readonly { title: string; content: string }[],
): boolean {
  if (!analysis) {
    return false;
  }
  if (analysis.manifest.status !== 'complete') {
    return false;
  }
  if (analysis.lastAnalyzedChapter !== finalChapters.length) {
    return false;
  }
  if (analysis.checkpoint) {
    return analysis.checkpoint.fingerprint === computeStoryFingerprint(finalChapters);
  }
  return false;
}
