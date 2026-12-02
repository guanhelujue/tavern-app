import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { TaskModelSelector } from '@/components/TaskModelSelector';
import { ThemedText } from '@/components/themed-text';
import { NovelFormField } from '@/components/ui/NovelFormField';
import { KeyboardAwareScrollView as ScrollView } from '@/components/ui/KeyboardAwareScrollView';
import { useTheme } from '@/hooks/use-theme';
import { requestCompletionWithUsage } from '@/services/llm';
import { getNovelAuditSourceFingerprint, isNovelRewriteAuditCurrent } from '@/services/novel-audit-freshness';
import { requestChapterRewrite, type ChapterRewriteMode } from '@/services/novel-chapter-rewrite';
import { auditChapterWithRules } from '@/services/novel-continuation-pipeline';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import { confirmAppAction } from '@/utils/app-alert';

export type ChapterTool = 'revise' | 'review' | 'history' | 'finalize';
const labels: Record<ChapterTool, string> = { revise: 'AI 改稿', review: '统一审查报告', history: '历史版本', finalize: '定稿确认' };
const auditCategoryLabels: Readonly<Partial<Record<string, string>>> = { ooc: '人物', timeline: '时间线', world: '设定', info: '信息边界', hook: '伏笔', plot: '情节', pacing: '节奏', drift: '方向' };

export function ChapterToolsPanel({ novelId, chapterId, tool, onClose, onContinue, onBusyChange }: {
  novelId: string; chapterId: string; tool: ChapterTool; onClose: () => void;
  onContinue: (index: number) => void; onBusyChange: (busy: boolean) => void;
}) {
  const theme = useTheme();
  const novel = useTavernStore(state => state.novels.find(item => item.id === novelId));
  const chapter = novel?.chapters?.find(item => item.id === chapterId);
  const [summary, setSummary] = useState(chapter?.summary ?? '');
  const [instruction, setInstruction] = useState('');
  const [mode, setMode] = useState<ChapterRewriteMode>('polish');
  const [candidate, setCandidate] = useState<{ content: string; source: string }>();
  const [operation, setOperation] = useState('');
  const [error, setError] = useState('');
  const controller = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const busy = Boolean(operation);
  const source = novel && chapter ? getNovelAuditSourceFingerprint(novel, chapter) : '';
  const audit = novel?.novelRewriteAudits?.find(item => isNovelRewriteAuditCurrent(item, chapterId, source));
  const rules = chapter ? auditChapterWithRules(chapter) : [];

  function current() {
    const state = useTavernStore.getState();
    const book = state.novels.find(item => item.id === novelId);
    const saved = book?.chapters?.find(item => item.id === chapterId);
    if (!book || !saved) throw new Error('章节已不存在。');
    return { state, book, saved };
  }

  function requireModel(task: 'writing' | 'analysis' | 'review') {
    const { state } = current();
    const api = resolveApiSettings(state.providers, state.generationSettings, { task, purpose: task === 'writing' ? 'chat' : 'utility' });
    if (api.auth !== 'none' && !api.apiKey.trim()) throw new Error('当前模型尚未配置 API Key，请前往设置完成模型连接。');
    return api;
  }

  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (controller.current) return;
    const request = new AbortController();
    controller.current = request;
    setOperation(label); setError(''); onBusyChange(true);
    try { await action(request.signal); }
    catch (cause) { if (mounted.current && !request.signal.aborted) setError(cause instanceof Error ? cause.message : '操作失败，请重试。'); }
    finally {
      if (controller.current === request) controller.current = null;
      if (mounted.current) { setOperation(''); onBusyChange(false); }
    }
  }

  function cancelActive() {
    controller.current?.abort();
  }

  async function review() {
    const { state, book, saved } = current();
    const fingerprint = getNovelAuditSourceFingerprint(book, saved);
    if (!book.novelRewriteAudits?.some(item => isNovelRewriteAuditCurrent(item, chapterId, fingerprint))) {
      requireModel('review');
      await state.auditRewriteChapter(novelId, chapterId);
    }
  }

  async function prepare(signal: AbortSignal, forceSummary = false) {
    let { state, book, saved } = current();
    if (forceSummary || !saved.summary.trim()) {
      const fingerprint = getNovelAuditSourceFingerprint(book, saved);
      const result = await requestCompletionWithUsage({
        apiSettings: requireModel('analysis'),
        purpose: 'chapter-summary', signal,
        messages: [
          { role: 'system', content: '根据作者提供的小说正文，概括实际发生的事件、人物变化与章末悬念。仅输出一段200至400字中文摘要，不编造正文未发生的事，不输出说明。' },
          { role: 'user', content: `第${saved.index}章 ${saved.title}\n${saved.content}` },
        ],
      });
      if (signal.aborted) return;
      const text = result.content.trim();
      if (!text) throw new Error('模型未返回章节摘要，请重试或填写摘要。');
      ({ state, book, saved } = current());
      if (fingerprint !== getNovelAuditSourceFingerprint(book, saved)) throw new Error('正文或设定已变化，请重新打开定稿确认。');
      if (result.completionTokens) state.recordNovelContinuationUsage(novelId, 'chapter-summary', result.completionTokens);
      await state.saveNovelChapter(novelId, { ...saved, summary: text });
      setSummary(text);
    }
    if (!signal.aborted) await review();
  }

  useEffect(() => {
    mounted.current = true;
    // Schedule a panel's initial request after commit; cleanup cancels StrictMode's discarded mount.
    const timer = setTimeout(() => {
      if (tool === 'finalize') void run('正在生成摘要并审查…', prepare);
      else if (tool === 'review') void run('正在审查…', async () => review());
    }, 0);
    return () => { mounted.current = false; clearTimeout(timer); controller.current?.abort(); controller.current = null; onBusyChange(false); };
    // One preparation per panel session, not on every report/store update.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function finalize(continueWriting: boolean, skipAudit = false) {
    if (skipAudit && !await confirmAppAction('跳过审查定稿', '将跳过 AI 审校与规则拦截至直接定稿本章，确定继续吗？', { confirmLabel: '确定定稿' })) {
      return;
    }
    await run('正在定稿…', async signal => {
      let { state, saved } = current();
      if (!summary.trim()) throw new Error('请填写本章摘要。');
      if (summary !== saved.summary) await state.saveNovelChapter(novelId, { ...saved, summary: summary.trim() });
      if (!skipAudit) {
        await review();
        if (signal.aborted) return;
        const latest = current();
        const checked = latest.book.novelRewriteAudits?.find(item => isNovelRewriteAuditCurrent(item, chapterId, getNovelAuditSourceFingerprint(latest.book, latest.saved)));
        if (!checked || !checked.passed || checked.issues.some(item => item.severity === 'critical')) throw new Error('审查仍有高风险问题，请先修复后重新审查。');
        if (auditChapterWithRules(latest.saved).some(item => item.severity === 'high')) throw new Error('规则校验仍有高风险问题，请先处理。');
        ({ state, saved } = latest);
      } else {
        ({ state, saved } = current());
      }
      state.backupNovelChapter(novelId, chapterId);
      await state.finalizeNovelChapter(novelId, chapterId);
      if (signal.aborted) return;
      if (continueWriting) onContinue(saved.index + 1);
      else onClose();
    });
  }

  async function rewrite(signal: AbortSignal) {
    const { state, book } = current();
    await Promise.all((book.chapters ?? []).filter(item => item.index <= (chapter?.index ?? 0) && item.contentStatus && item.contentStatus !== 'loaded').map(item => state.hydrateNovelChapterContent(item.id)));
    const { book: latest, saved } = current();
    const fingerprint = getNovelAuditSourceFingerprint(latest, saved);
    const content = await requestChapterRewrite({ novel: latest, chapter: saved,
      apiSettings: requireModel('writing'),
      instruction, mode, writingExtensions: state.contentStyleSettings, signal });
    if (!signal.aborted) setCandidate({ content, source: fingerprint });
  }

  async function adopt() {
    if (!candidate) return;
    await run('正在采纳…', async () => {
      const { state, book, saved } = current();
      if (candidate.source !== getNovelAuditSourceFingerprint(book, saved)) throw new Error('候选已过期，请重新生成。');
      state.backupNovelChapter(novelId, chapterId);
      await state.saveNovelChapter(novelId, { ...saved, content: candidate.content, summary: '' });
      setCandidate(undefined);
    });
  }

  if (!chapter) return null;
  const report = <View style={styles.section}>
    <ThemedText type="smallBold">规则校验</ThemedText>
    {rules.length ? rules.map(issue => <ThemedText key={issue.id} type="small">· {issue.message}</ThemedText>) : <ThemedText type="small" themeColor="textSecondary">未发现规则问题</ThemedText>}
    <ThemedText type="smallBold">AI 8 维审校{audit ? ` · ${audit.score} 分` : ''}</ThemedText>
    {audit ? <><ThemedText type="small">{audit.passed
      ? (rules.length ? `AI 审查通过，规则校验有 ${rules.length} 项提醒` : '审查通过')
      : `${audit.issues.length} 项提醒`}</ThemedText>{audit.issues.map(issue => <ThemedText key={issue.id} type="small">· [{auditCategoryLabels[issue.category] ?? issue.category}] {issue.description}</ThemedText>)}</> : <ThemedText type="small" themeColor="textSecondary">当前版本尚未完成审查</ThemedText>}
    <TaskModelSelector task="review" disabled={busy} />
    <ToolAction label="重新审查" disabled={busy} onPress={() => void run('正在审查…', async () => { requireModel('review'); await current().state.auditRewriteChapter(novelId, chapterId); })} />
    <ToolAction label="一键修复" disabled={busy} onPress={() => void run('正在修复…', async () => { await review(); await current().state.reviseNovelChapter(novelId, chapterId); setSummary(current().saved.summary); })} />
  </View>;
  return <View style={[styles.root, { backgroundColor: theme.surface, borderColor: theme.outlineVariant }]}>
    <View style={styles.header}><ThemedText type="smallBold" style={{ flex: 1 }}>{labels[tool]}</ThemedText>{busy ? <ToolAction label="取消" onPress={cancelActive} /> : null}<ToolAction label="关闭" disabled={busy} onPress={onClose} /></View>
    <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.body} keyboardShouldPersistTaps="handled">
      {operation ? <ThemedText accessibilityLiveRegion="polite" type="small">{operation}</ThemedText> : null}
      {error ? <ThemedText accessibilityRole="alert" style={{ color: theme.error }}>{error}</ThemedText> : null}
      {tool === 'review' || tool === 'finalize' ? report : null}
      {tool === 'finalize' && <View style={styles.section}>
        <NovelFormField label="本章摘要" value={summary} onChangeText={setSummary} multiline minHeight={160} editable={!busy} placeholder="自动生成，可微调" />
        <ToolAction label="重新生成摘要" disabled={busy} onPress={() => void run('正在生成摘要…', signal => prepare(signal, true))} />
        <ToolAction label="确认定稿" disabled={busy || !summary.trim()} primary onPress={() => void finalize(false)} />
        <ToolAction label={`确认定稿，并开始写第 ${chapter.index + 1} 章 →`} disabled={busy || !summary.trim()} onPress={() => void finalize(true)} />
        {(Boolean(error) || (audit && (!audit.passed || audit.issues.some(item => item.severity === 'critical'))) || rules.some(item => item.severity === 'high')) && (
          <ToolAction label="跳过审查并定稿" disabled={busy || !summary.trim()} onPress={() => void finalize(false, true)} />
        )}
      </View>}
      {tool === 'revise' && <View style={styles.section}>
        <TaskModelSelector task="writing" disabled={busy} />
        <View style={styles.choices}>{([['polish', '润色'], ['edit', '按意见改'], ['rewrite', '重写']] as const).map(([value, label]) => <ToolAction key={value} label={label} disabled={busy} primary={value === mode} onPress={() => setMode(value)} />)}</View>
        <NovelFormField label="修改要求" value={instruction} onChangeText={setInstruction} editable={!busy} multiline minHeight={100} />
        <ToolAction label="生成修改候选" disabled={busy || (mode !== 'polish' && !instruction.trim())} primary onPress={() => void run('正在生成修改候选…', rewrite)} />
        {candidate && <><ThemedText selectable>{candidate.content}</ThemedText><ToolAction label="采纳为草稿" primary disabled={busy} onPress={() => void adopt()} /><ToolAction label="舍弃候选" disabled={busy} onPress={() => setCandidate(undefined)} /></>}
      </View>}
      {tool === 'history' && <View style={styles.section}>
        <ToolAction label="备份当前版本" disabled={busy} onPress={() => current().state.backupNovelChapter(novelId, chapterId)} />
        {(novel?.chapterBackups ?? []).filter(item => item.chapterId === chapterId).slice().reverse().map(backup => <View key={backup.id} style={styles.section}>
          <ThemedText type="smallBold">{backup.title}</ThemedText><ThemedText type="small">{new Date(backup.createdAt).toLocaleString()}</ThemedText>
          <ToolAction label="回退此版本" disabled={busy} onPress={() => void run('正在回退…', async () => {
            if (!await confirmAppAction('回退版本', '恢复该版本为草稿；当前版本会先备份。')) return;
            const { state } = current(); state.backupNovelChapter(novelId, chapterId);
            await state.rollbackNovelChapter(novelId, chapterId, backup.id);
          })} />
        </View>)}
      </View>}
    </ScrollView>
  </View>;
}

function ToolAction({ label, onPress, primary = false, disabled = false }: { label: string; onPress: () => void; primary?: boolean; disabled?: boolean }) {
  const theme = useTheme();
  return <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
    style={({ pressed }) => [styles.button, { backgroundColor: primary ? theme.primary : theme.surface, borderColor: theme.outlineVariant }, (pressed || disabled) && { opacity: 0.5 }]}>
    <ThemedText type="smallBold" style={{ color: primary ? theme.onPrimary : theme.text }}>{label}</ThemedText>
  </Pressable>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, borderLeftWidth: StyleSheet.hairlineWidth },
  header: { flexDirection: 'row', alignItems: 'center', padding: 12, gap: 8 },
  body: { padding: 16, paddingBottom: 32, gap: 20 }, section: { gap: 12 }, choices: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  button: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderRadius: 8, justifyContent: 'center', alignItems: 'center' },
});
