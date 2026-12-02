import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CharacterCardUiTheme } from '@/utils/character-card-ui-theme';
import type { CharacterFilingCandidate } from './character-filing';

type Props = {
  visible: boolean;
  candidates: CharacterFilingCandidate[];
  round: number;
  onClose: () => void;
  onReview: (candidate: CharacterFilingCandidate, contextMode: 'resident' | 'onDemand') => void;
  onExile: (candidateId: string) => void;
  chrome: CharacterCardUiTheme;
  refreshError?: string;
  refreshing?: boolean;
  onRetry?: () => void;
};

export function isActiveFilingCandidate(candidate: CharacterFilingCandidate, round: number): boolean {
  return candidate.evidence.some(row => row.kind === 'analysis-character') && round - candidate.lastSeenRound < 10;
}

export function NewCharacterFilingModal({ visible, candidates, round, onClose, onReview, onExile, chrome, refreshError, refreshing = false, onRetry }: Props) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const compact = width < 900;
  const [historyOpen, setHistoryOpen] = useState(false);
  const active = candidates.filter(item => isActiveFilingCandidate(item, round));
  const history = candidates.filter(item => item.evidence.some(row => row.kind === 'analysis-character') && round - item.lastSeenRound >= 10);
  const visibleCandidates = historyOpen ? [...active, ...history] : active;
  const [modes, setModes] = useState<Record<string, 'resident' | 'onDemand'>>({});
  return (
    <Modal visible={visible} transparent animationType={compact ? 'slide' : 'fade'} onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.keyboardLayer} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
      <View style={[styles.backdrop, compact && styles.backdropCompact]}>
        <View style={[styles.sheet, compact && styles.sheetCompact, { backgroundColor: chrome.background, borderColor: chrome.border, paddingBottom: compact ? insets.bottom : 0 }]}>
          <View style={[styles.header, { borderBottomColor: chrome.border }]}>
            <View style={styles.headerCopy}>
              <Text style={[styles.title, { color: chrome.text }]}>建档立卡</Text>
              <Text style={[styles.caption, { color: chrome.textMuted }]}>{active.length} 位活跃候选</Text>
            </View>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭候选建档" onPress={onClose} style={styles.close}>
              <Text style={{ color: chrome.accent }}>关闭</Text>
            </Pressable>
          </View>
          {refreshError ? <View style={[styles.error, { borderColor: chrome.border }]}><Text style={{ color: chrome.text }}>{refreshError}</Text>{onRetry ? <Pressable accessibilityRole="button" onPress={onRetry} disabled={refreshing}><Text style={{ color: chrome.accent }}>{refreshing ? '重试中…' : '重试'}</Text></Pressable> : null}</View> : null}
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            {!visibleCandidates.length ? <Text style={[styles.empty, { color: chrome.textMuted }]}>暂无待建档人物。</Text> : visibleCandidates.map((candidate) => {
              const evidence = candidate.evidence[0];
              const mode = modes[candidate.id] ?? 'onDemand';
              return (
                <View key={candidate.id} style={[styles.row, compact && styles.rowCompact, { borderColor: chrome.border, backgroundColor: chrome.inputBackground }]}>
                  <View style={styles.rowCopy}>
                    <View style={styles.nameRow}>
                      <Text style={[styles.name, { color: chrome.text }]}>{candidate.name}</Text>
                    </View>
                    {candidate.aliases.length ? <Text style={[styles.meta, { color: chrome.textMuted }]}>别名：{candidate.aliases.join('、')}</Text> : null}
                    <Text style={[styles.meta, { color: chrome.textMuted }]}>正文</Text>
                    {evidence?.text ? <Text style={[styles.evidence, { color: chrome.textMuted }]} numberOfLines={3}>{evidence.text}</Text> : null}
                  </View>
                  <View style={[styles.actions, compact && styles.actionsCompact]}>
                    <View style={styles.modeRow}>
                      {(['onDemand', 'resident'] as const).map((value) => <Pressable key={value} accessibilityRole="radio" accessibilityState={{ selected: mode === value }} onPress={() => setModes((current) => ({ ...current, [candidate.id]: value }))} style={[styles.mode, { borderColor: mode === value ? chrome.accent : chrome.border, backgroundColor: mode === value ? chrome.stampBackground : 'transparent' }]}><Text style={{ color: mode === value ? chrome.accent : chrome.textMuted }}>{value === 'onDemand' ? '按需' : '常驻'}</Text></Pressable>)}
                    </View>
                    <View style={styles.actionRow}>
                      <Pressable accessibilityRole="button" onPress={() => onReview(candidate, mode)} style={[styles.action, { borderColor: chrome.accent }]}><Text style={{ color: chrome.accent }}>审阅建档</Text></Pressable>
                      <Pressable accessibilityRole="button" onPress={() => onExile(candidate.id)} style={styles.exile}><Text style={{ color: chrome.textMuted }}>忽略</Text></Pressable>
                    </View>
                  </View>
                </View>
              );
            })}
            {history.length > 0 && <Pressable accessibilityRole="button" accessibilityState={{ expanded: historyOpen }} onPress={() => setHistoryOpen(!historyOpen)} style={styles.close}><Text style={{ color: chrome.accent }}>{historyOpen ? '收起' : '展开'}历史路人 · {history.length}</Text></Pressable>}
          </ScrollView>
        </View>
      </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  keyboardLayer: { flex: 1 },
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20, backgroundColor: 'rgba(18,12,9,0.52)' },
  backdropCompact: { padding: 0, justifyContent: 'flex-end' },
  sheet: { width: '100%', maxWidth: 760, maxHeight: '88%', alignSelf: 'center', borderWidth: 1, borderRadius: 12, overflow: 'hidden' },
  sheetCompact: { maxHeight: '92%', borderBottomLeftRadius: 0, borderBottomRightRadius: 0 },
  header: { flexDirection: 'row', alignItems: 'center', padding: 18, gap: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  headerCopy: { flex: 1, gap: 4 },
  title: { fontFamily: 'serif', fontSize: 24, fontWeight: '700' },
  caption: { fontSize: 12, lineHeight: 18 },
  close: { minHeight: 48, minWidth: 48, alignItems: 'flex-end', justifyContent: 'center' },
  content: { padding: 18, gap: 10 },
  error: { margin: 18, marginBottom: 0, padding: 12, borderWidth: 1, gap: 8 },
  row: { borderWidth: 1, padding: 14, gap: 12, flexDirection: 'row', alignItems: 'center' },
  rowCompact: { flexDirection: 'column', alignItems: 'stretch' },
  rowCopy: { flex: 1, minWidth: 0, gap: 4 },
  name: { fontSize: 17, fontWeight: '800' },
  nameRow: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  lifespanBadge: { fontSize: 11, lineHeight: 18, borderWidth: 1, paddingHorizontal: 7, borderRadius: 9 },
  meta: { fontSize: 12, lineHeight: 18 },
  evidence: { fontSize: 12, lineHeight: 18 },
  actions: { minWidth: 180, gap: 7 },
  actionsCompact: { width: '100%' },
  actionRow: { flexDirection: 'row', gap: 7 },
  action: { minHeight: 48, flex: 1, paddingHorizontal: 10, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  modeRow: { flexDirection: 'row', gap: 4 },
  mode: { minHeight: 48, flex: 1, borderWidth: 1, alignItems: 'center', justifyContent: 'center' },
  exile: { minHeight: 48, flex: 1, alignItems: 'center', justifyContent: 'center' },
  empty: { paddingVertical: 48, textAlign: 'center' },
});
