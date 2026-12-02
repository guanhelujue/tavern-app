import { useEffect, useMemo, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import type { NovelLoreEntry } from '@/types/tavern';
import { generateLoreSummary } from './lore-generation';
import { canRepairLoreSummary, claimLoreSummaryRepairs, isPendingSummaryUnchanged, runLoreSummaryRepairs } from './lore-summary-repair';
import { useTheme } from '@/hooks/use-theme';

/**
 * Repairs missing or stale summaries one entry at a time. The caller owns the
 * list and can place this action beside the collection toolbar.
 */
export function LoreSummaryRepairAction({ novelId, entries }: {
  novelId: string;
  entries: readonly NovelLoreEntry[];
}) {
  const theme = useTheme();
  const updateNovelLoreEntries = useTavernStore((state) => state.updateNovelLoreEntries);
  const [running, setRunning] = useState(false);
  const [progress, setProgress] = useState<{ done: number; total: number }>();
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  const repairable = useMemo(() => entries.filter(canRepairLoreSummary), [entries]);
  useEffect(() => () => { request.current?.abort(); request.current = null; }, []);

  async function repair() {
    if (request.current || !repairable.length) return;
    const claim = claimLoreSummaryRepairs(novelId, repairable);
    if (!claim.claimed.length) return;
    const controller = new AbortController();
    request.current = controller;
    setRunning(true); setMessage(''); setProgress({ done: 0, total: repairable.length });
    try {
      const state = useTavernStore.getState();
      const apiSettings = resolveApiSettings(state.providers, state.generationSettings, { task: 'world', purpose: 'utility' });
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) throw new Error('请先为世界观模型配置 API Key。');
      const { succeeded, failures } = await runLoreSummaryRepairs(claim.claimed, controller.signal, async target => {
        const current = useTavernStore.getState().novels.find(item => item.id === novelId)?.loreEntries.find(entry => entry.id === target.id);
        if (!current || !isPendingSummaryUnchanged(current, target)) throw new Error('档案已被修改');
        const result = await generateLoreSummary({ entry: current, apiSettings, signal: controller.signal });
        if (controller.signal.aborted) return;
        if (result.usage.completionTokens > 0) state.recordNovelContinuationUsage(novelId, 'repair-lore-summary', result.usage.completionTokens);
        const after = useTavernStore.getState().novels.find((item) => item.id === novelId);
        const currentAfter = after?.loreEntries?.find((entry) => entry.id === target.id);
        if (!after || !isPendingSummaryUnchanged(currentAfter, target)) {
          throw new Error('生成期间档案发生变化');
        }
        updateNovelLoreEntries(novelId, (after.loreEntries ?? []).map((entry) => entry.id === target.id ? { ...entry, aiSummary: result.aiSummary, updatedAt: new Date().toISOString() } : entry));
      }, done => setProgress({ done, total: repairable.length }));
      if (!controller.signal.aborted) setMessage('成功 ' + succeeded + ' 条 / 失败 ' + failures.length + ' 条' + (failures.length ? ' · ' + failures.join('；') : ''));
    } catch (cause) {
      if (!controller.signal.aborted) setMessage(cause instanceof Error ? cause.message : '摘要补齐失败。');
    } finally {
      claim.release();
      if (request.current === controller) { request.current = null; setRunning(false); }
    }
  }

  function stop() {
    request.current?.abort();
    request.current = null;
    setRunning(false);
    setMessage('已停止，已完成的摘要已保存。');
  }
  if (!repairable.length && !running && !message) return null;
  return <View>
    {(running || repairable.length > 0) && <Pressable accessibilityRole="button" accessibilityLabel={running ? '停止补齐摘要' : '补齐待更新摘要'}
      onPress={() => running ? stop() : void repair()} style={({ pressed }) => [styles.action, { borderColor: running ? theme.accent : theme.border }, pressed && styles.pressed]}>
      <Text style={{ color: theme.accent }}>{running ? '停止（' + progress?.done + '/' + progress?.total + '）' : '补齐待更新摘要（' + repairable.length + '）'}</Text>
    </Pressable>}
    {!!message && <Text accessibilityLiveRegion="polite" selectable style={{ color: theme.textSecondary }}>{message}</Text>}
  </View>;
}

const styles = StyleSheet.create({ action: { minHeight: 44, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12, justifyContent: 'center', gap: 2 }, pressed: { opacity: 0.7 } });
