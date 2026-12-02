import { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, View } from 'react-native';

import { useTheme } from '@/hooks/use-theme';
import { useImageTaskSummaries } from '@/hooks/use-image-tasks';
import { confirmAppAction } from '@/utils/app-alert';
import { ThemedText } from './themed-text';

export function ImageTasksHost() {
  const tasks = useImageTaskSummaries();
  const theme = useTheme();
  const [expanded, setExpanded] = useState(false);
  const [hidden, setHidden] = useState(false);
  if (!tasks.length) return null;
  const ready = tasks.filter((task) => task.status === 'ready').length;
  const label = ready ? `待选图片 ${ready} / ${tasks.length}` : `生图任务 ${tasks.length}`;
  const surface = { backgroundColor: theme.surfaceElevated, borderColor: theme.outlineVariant };
  if (hidden) return <Pressable accessibilityRole="button" accessibilityLabel="显示生图任务" onPress={() => setHidden(false)} style={[styles.restore, surface]}><ThemedText type="smallBold">显示生图任务</ThemedText></Pressable>;
  return <View pointerEvents="box-none" style={styles.host}>
    {expanded && <ScrollView style={[styles.panel, surface]} contentContainerStyle={styles.rows} keyboardShouldPersistTaps="handled">
      {tasks.map((task) => <View key={task.key} style={styles.row}>
        <ThemedText type="smallBold">{task.label}</ThemedText>
        <ThemedText type="small" themeColor={task.status === 'failed' ? 'error' : 'textSecondary'}>
          {task.status === 'ready' ? '已完成，回到生成处预览并保存。' : task.status === 'failed' ? task.error : task.progress}
        </ThemedText>
        <Pressable accessibilityRole="button" style={styles.action} onPress={async () => {
          const action = task.status === 'running' ? '取消任务' : '移除候选';
          if (await confirmAppAction(action, task.label, { confirmLabel: action })) task.discard();
        }}><ThemedText type="small" themeColor="primary">{task.status === 'running' ? '取消任务' : '移除候选'}</ThemedText></Pressable>
      </View>)}
    </ScrollView>}
    <View style={styles.tabRow}>
      <Pressable accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ expanded }} onPress={() => setExpanded((value) => !value)} style={[styles.tab, surface]}>
        <ThemedText type="smallBold">{label}</ThemedText>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel="收起生图任务" onPress={() => { setExpanded(false); setHidden(true); }} style={[styles.hide, surface]}><ThemedText type="smallBold">×</ThemedText></Pressable>
    </View>
  </View>;
}

const styles = StyleSheet.create({
  host: { maxWidth: '72%', alignItems: 'flex-end', gap: 6 },
  tabRow: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  panel: { maxHeight: 260, maxWidth: 320, borderRadius: 12, borderWidth: 1 },
  rows: { padding: 14, gap: 14 },
  row: { gap: 3 },
  action: { alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center' },
  tab: { minHeight: 44, borderWidth: 1, paddingHorizontal: 14, borderRadius: 22, justifyContent: 'center' },
  hide: { width: 44, height: 44, borderWidth: 1, borderRadius: 22, alignItems: 'center', justifyContent: 'center' },
  restore: { minHeight: 44, borderWidth: 1, borderRadius: 22, paddingHorizontal: 12, justifyContent: 'center' },
});
