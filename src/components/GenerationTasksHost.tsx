import { memo, useCallback, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { ThemedText } from './themed-text';
import { useTheme } from '@/hooks/use-theme';
import { CollectionExpansionModal } from '@/features/novel-knowledge/CollectionExpansionModal';
import { WorldGeneratorModal } from '@/features/novel-knowledge/WorldGeneratorModal';
import {
  backgroundGenerationTask, closeGenerationTask, showGenerationTask, updateGenerationTask, useGenerationTasks,
  type GenerationTask, type GenerationTaskStatus,
} from '@/features/novel-knowledge/generation-task-registry';

const TaskEditor = memo(function TaskEditor({ task, visible }: { task: GenerationTask; visible: boolean }) {
  const { id } = task;
  const onClose = useCallback(() => closeGenerationTask(id), [id]);
  const onBackground = useCallback(() => backgroundGenerationTask(id), [id]);
  const onTaskStatus = useCallback((status: GenerationTaskStatus, detail: string) => updateGenerationTask(id, status, detail), [id]);
  const shared = { visible, novelId: task.novelId, onClose, onBackground, onTaskStatus };
  if (task.kind === 'world') {
    return <WorldGeneratorModal {...shared} mode={task.mode} onApplied={() => { onClose(); task.onApplied(); }} />;
  }
  return <CollectionExpansionModal {...shared} collectionId={task.collectionId} existingTargets={task.existingTargets}
    onApplied={entries => { onClose(); task.onApplied(entries); }} />;
});

export function GenerationTasksHost() {
  const { tasks, visibleId } = useGenerationTasks();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(false);
  if (!tasks.length) return null;
  const surface = { backgroundColor: theme.surfaceElevated, borderColor: theme.outlineVariant };
  const ready = tasks.filter(task => task.status === 'ready').length;
  return <>
    {tasks.map(task => <TaskEditor key={task.id} task={task} visible={task.id === visibleId} />)}
    {!visibleId && hidden ? <Pressable accessibilityRole="button" accessibilityLabel="显示生成任务" onPress={() => setHidden(false)} style={[styles.restore, surface]}><ThemedText type="smallBold">显示生成任务</ThemedText></Pressable> : !visibleId && <View pointerEvents="box-none" style={styles.host}>
      {expanded && <ScrollView style={[styles.panel, surface]} keyboardShouldPersistTaps="handled">
        {tasks.map(task => <Pressable key={task.id} accessibilityRole="button"
          onPress={() => { setExpanded(false); showGenerationTask(task.id); }} style={styles.task}>
          <ThemedText type="smallBold">{task.label}</ThemedText>
          <ThemedText type="small" themeColor={task.status === 'failed' ? 'error' : 'textSecondary'}>{task.progress}</ThemedText>
        </Pressable>)}
      </ScrollView>}
      <View style={styles.tabRow}>
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} onPress={() => setExpanded(value => !value)} style={[styles.toggle, surface]}>
          <ThemedText type="smallBold">生成任务 {tasks.length}{ready ? ' · 待处理 ' + ready : ''}</ThemedText>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel="收起生成任务" onPress={() => { setExpanded(false); setHidden(true); }} style={[styles.hide, surface]}><ThemedText type="smallBold">×</ThemedText></Pressable>
      </View>
    </View>}
  </>;
}
const styles = StyleSheet.create({
  host: { maxWidth: '72%', alignItems: 'flex-end', gap: 6 },
  tabRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  panel: { maxWidth: 340, maxHeight: 250, borderRadius: 12, borderWidth: 1 },
  task: { minHeight: 52, paddingHorizontal: 14, paddingVertical: 9, gap: 2 },
  toggle: { minHeight: 44, borderRadius: 22, borderWidth: 1, paddingHorizontal: 14, justifyContent: 'center' },
  hide: { width: 44, height: 44, borderRadius: 22, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  restore: { minHeight: 44, borderRadius: 22, borderWidth: 1, paddingHorizontal: 12, justifyContent: 'center' },
});
