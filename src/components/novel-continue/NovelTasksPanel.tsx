import { useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';
import { exportAssistantTranscript, exportChatSessionBundle } from '@/utils/chat-session-io';
import { useTavernStore } from '@/store/tavern-store';
import { useTheme } from '@/hooks/use-theme';
import { ThemedText } from '@/components/themed-text';
import { showAppAlert } from '@/utils/app-alert';
import type { NovelGenerationJob } from '@/types/continuation';

const JOB_KIND_LABELS: Record<NovelGenerationJob['kind'], string> = {
  write: '章节写作', analyze: '历史正文分析', forecast: '历史规划任务', outline: '大纲生成',
  extract: '知识提取', 'extract-style': '文风提取', enrich: '资料完善', batch: '批量任务',
};
const JOB_STATUS_LABELS: Record<NovelGenerationJob['status'], string> = {
  queued: '等待中', running: '进行中', paused: '已暂停', completed: '已完成', failed: '失败', cancelled: '已取消',
};

export function NovelTasksPanel({ novelId }: { novelId: string }) {
  const theme = useTheme();
  const [busy, setBusy] = useState<'export' | 'backup' | null>(null);
  const [pendingJob, setPendingJob] = useState<string>();
  const novel = useTavernStore((state) => state.novels.find((item) => item.id === novelId));
  const hydrateChapter = useTavernStore((state) => state.hydrateNovelChapterContent);
  const resumeJob = useTavernStore((state) => state.resumeNovelGenerationJob);
  const retryJob = useTavernStore((state) => state.retryNovelGenerationJob);
  const abandonJob = useTavernStore((state) => state.abandonNovelGenerationJob);
  const jobs = novel?.novelGenerationJobs ?? [];
  const stats = novel?.continuationStats ?? {};
  const totalTokens = Object.values(stats).reduce((sum, usage) => sum + usage.tokens, 0);
  async function exportBook() {
    if (!novel || busy) return;
    setBusy('export');
    try {
      const finalChapterIds = (novel.chapters ?? []).filter((chapter) => chapter.status === 'final').map((chapter) => chapter.id);
      await Promise.all(finalChapterIds.map((chapterId) => hydrateChapter(chapterId)));
      const hydratedNovel = useTavernStore.getState().novels.find((item) => item.id === novelId);
      const chapters = (hydratedNovel?.chapters ?? []).filter((chapter) => chapter.status === 'final').sort((a, b) => a.index - b.index);
      if (chapters.length !== finalChapterIds.length || chapters.some(chapter => !finalChapterIds.includes(chapter.id) || (chapter.contentStatus && chapter.contentStatus !== 'loaded'))) throw new Error('章节在导出期间发生变化或尚未加载，请重试。');
      const messages = chapters.map((chapter, index) => ({ id: `export-${novelId}-${index}`, characterId: novelId, role: 'assistant' as const, content: `第${chapter.index}章 ${chapter.title}\n\n${chapter.content}`, status: 'complete' as const, createdAt: chapter.createdAt, updatedAt: chapter.updatedAt }));
      if (!messages.length) throw new Error('请先定稿至少一章，再导出全书正文。');
      const exportSettings = useTavernStore.getState().exportSettings;
      const result = await exportAssistantTranscript({ title: novel.name, messages, directoryUri: exportSettings.directoryUri, format: exportSettings.format, includeTimestamp: exportSettings.includeTimestamp ?? true });
      showAppAlert('导出成功', `已导出 ${messages.length} 章为 ${result.fileName}。`);
    } catch (error) { showAppAlert('导出失败', error instanceof Error ? error.message : '导出失败。'); }
    finally { setBusy(null); }
  }
  async function backup() {
    if (busy) return;
    setBusy('backup');
    try { const state = useTavernStore.getState(); const result = await exportChatSessionBundle(await state.buildNovelBackup(novelId), state.exportSettings.directoryUri); showAppAlert('备份已导出', `已保存为 ${result.fileName}。`); }
    catch (error) { showAppAlert('备份失败', error instanceof Error ? error.message : '备份失败。'); }
    finally { setBusy(null); }
  }
  async function runJob(jobId: string, retry: boolean) {
    if (pendingJob) return;
    setPendingJob(jobId);
    try { await (retry ? retryJob : resumeJob)(novelId, jobId); }
    catch (cause) { showAppAlert('任务未完成', cause instanceof Error ? cause.message : '请重试。'); }
    finally { setPendingJob(undefined); }
  }
  return <View style={styles.panel}>
    <ThemedText type="smallBold">后台任务</ThemedText>
    <ThemedText type="small" themeColor="textSecondary">累计模型用量：{totalTokens.toLocaleString()} tokens</ThemedText>
    {jobs.length ? jobs.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 12).map((job) => <View key={job.jobId} style={styles.job}><View style={styles.row}><ThemedText type="small">{JOB_KIND_LABELS[job.kind]}{job.chapterIndex ? ` · 第 ${job.chapterIndex} 章` : ''}</ThemedText><ThemedText type="small" themeColor={job.status === 'failed' ? 'error' : 'textMuted'}>{JOB_STATUS_LABELS[job.status]}</ThemedText></View>{job.lastError ? <ThemedText type="small" themeColor="error">{job.lastError}</ThemedText> : null}{job.kind === 'write' && (job.status === 'paused' || job.status === 'failed') ? <View style={styles.actions}><Pressable disabled={Boolean(pendingJob)} accessibilityRole="button" onPress={() => void runJob(job.jobId, job.status === 'failed')} style={[styles.button, { borderColor: theme.border }]}><ThemedText type="smallBold">{job.status === 'paused' ? '继续任务' : '重试任务'}</ThemedText></Pressable><Pressable onPress={() => abandonJob(novelId, job.jobId)} style={[styles.button, { borderColor: theme.border }]}><ThemedText type="smallBold">放弃任务</ThemedText></Pressable></View> : null}</View>) : <ThemedText type="small" themeColor="textMuted">暂无后台任务</ThemedText>}
    <View style={styles.actions}><Pressable disabled={!!busy} onPress={() => void exportBook()} style={[styles.button, { borderColor: theme.border }]}><ThemedText type="smallBold">{busy === 'export' ? '导出中…' : '导出全书正文'}</ThemedText></Pressable><Pressable disabled={!!busy} onPress={() => void backup()} style={[styles.button, { backgroundColor: theme.accent }]}><ThemedText type="smallBold" style={{ color: theme.onPrimary }}>{busy === 'backup' ? '备份中…' : '备份作品档案'}</ThemedText></Pressable></View>
  </View>;
}

const styles = StyleSheet.create({ panel: { gap: 12 }, job: { gap: 6, paddingVertical: 4 }, row: { minHeight: 36, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 }, actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 }, button: { minHeight: 44, borderWidth: 1, borderRadius: 10, paddingHorizontal: 14, justifyContent: 'center' } });
