import { KeyboardAvoidingView, Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { useState } from 'react';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import type { NovelCastCharacter } from '@/types/tavern';
import type { CharacterCardUiTheme } from '@/utils/character-card-ui-theme';
import { resolveCharacterContextMode, type CharacterUsageSettings } from './character-usage';

export type CharacterUsageVolume = { id: string; title: string; removed?: boolean };

type Props = {
  visible: boolean;
  character: NovelCastCharacter;
  volumes: CharacterUsageVolume[];
  chrome: CharacterCardUiTheme;
  onClose: () => void;
  onSave: (settings: CharacterUsageSettings) => void;
};

export function CharacterUsageSettingsModal({ visible, character, volumes, chrome, onClose, onSave }: Props) {
  const { width } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const compact = width < 900;
  const [mode, setMode] = useState(resolveCharacterContextMode(character));
  const [relatedVolumeIds, setRelatedVolumeIds] = useState(character.relatedVolumeIds ?? []);

  function toggleVolume(id: string) {
    setRelatedVolumeIds((items) => items.includes(id) ? items.filter((item) => item !== id) : [...items, id]);
  }

  return (
    <Modal visible={visible} transparent animationType={compact ? 'slide' : 'fade'} onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.keyboardLayer} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={[styles.backdrop, compact && styles.backdropCompact, { backgroundColor: 'rgba(0,0,0,0.48)' }]}>
          <View style={[styles.sheet, compact && styles.sheetCompact, { backgroundColor: chrome.background, borderColor: chrome.border, paddingBottom: compact ? insets.bottom : 0 }]}>
          <View style={styles.header}>
            <View style={styles.headerCopy}><Text style={[styles.title, { color: chrome.text }]}>{character.name || '未命名角色'} · 角色设置</Text></View>
            <Pressable accessibilityRole="button" accessibilityLabel="关闭角色设置，不保存" onPress={onClose} style={styles.close}><Text style={[styles.closeText, { color: chrome.accent }]}>×</Text></Pressable>
          </View>
          <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
            <Text style={[styles.sectionTitle, { color: chrome.text }]}>角色分组</Text>
            <View style={styles.modeRow}>
              {(['resident', 'onDemand'] as const).map((value) => {
                const active = mode === value;
                return <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: active }} onPress={() => setMode(value)} style={[styles.modeButton, { borderColor: active ? chrome.accent : chrome.border, backgroundColor: active ? chrome.accent : chrome.inputBackground }]}><Text style={[styles.modeTitle, { color: active ? chrome.accentContrast : chrome.text }]}>{value === 'resident' ? '常驻角色' : '按需角色'}</Text></Pressable>;
              })}
            </View>
            {mode === 'onDemand' ? <>
              <Text style={[styles.sectionTitle, { color: chrome.text }]}>卷归类</Text>
              <View style={styles.chips}>
                {volumes.length ? volumes.map((volume) => {
                  const active = relatedVolumeIds.includes(volume.id);
                  return <Pressable key={volume.id} accessibilityRole="checkbox" accessibilityState={{ checked: active }} onPress={() => toggleVolume(volume.id)} style={[styles.chip, { borderColor: active ? chrome.accent : chrome.border, backgroundColor: active ? chrome.accent : chrome.inputBackground }]}><Text style={[styles.chipText, { color: active ? chrome.accentContrast : chrome.text }]}>{active ? '✓ ' : ''}{volume.title}</Text></Pressable>;
                }) : <Text style={{ color: chrome.textMuted }}>当前没有可关联的卷。</Text>}
              </View>
            </> : null}
          </ScrollView>
          <View style={[styles.footer, { borderTopColor: chrome.border }]}>
            <Pressable accessibilityRole="button" onPress={onClose} style={[styles.footerButton, { borderColor: chrome.border }]}><Text style={{ color: chrome.text }}>取消</Text></Pressable>
            <Pressable accessibilityRole="button" onPress={() => onSave({ contextMode: mode, relatedVolumeIds })} style={[styles.footerButton, styles.primary, { backgroundColor: chrome.accent, borderColor: chrome.accent }]}><Text style={{ color: chrome.accentContrast, fontWeight: '800' }}>保存</Text></Pressable>
          </View>
        </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, justifyContent: 'center', alignItems: 'center', padding: 20 },
  backdropCompact: { padding: 0 },
  keyboardLayer: { flex: 1 },
  sheet: { width: '100%', maxWidth: 620, maxHeight: '88%', borderWidth: 1, borderRadius: 18, overflow: 'hidden' },
  sheetCompact: { width: '100%', maxHeight: '92%', borderBottomLeftRadius: 0, borderBottomRightRadius: 0, marginTop: 'auto' },
  header: { flexDirection: 'row', alignItems: 'center', padding: 18, gap: 12 },
  headerCopy: { flex: 1, gap: 3 },
  title: { fontSize: 20, lineHeight: 26, fontWeight: '800', flexShrink: 1 },
  close: { minHeight: 48, minWidth: 48, justifyContent: 'center', alignItems: 'flex-end' },
  closeText: { fontSize: 26 },
  content: { paddingHorizontal: 18, paddingBottom: 24, gap: 12 },
  sectionTitle: { fontSize: 15, fontWeight: '800', marginTop: 8 },
  modeRow: { flexDirection: 'row', gap: 10 },
  modeButton: { flex: 1, minHeight: 48, borderWidth: 1, borderRadius: 10, padding: 12, justifyContent: 'center' },
  modeTitle: { fontSize: 15, fontWeight: '800' },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { minHeight: 44, maxWidth: '100%', borderWidth: 1, borderRadius: 12, paddingHorizontal: 13, paddingVertical: 10, justifyContent: 'center' },
  chipText: { fontSize: 13, fontWeight: '700' },
  footer: { flexDirection: 'row', justifyContent: 'flex-end', gap: 10, padding: 16, borderTopWidth: StyleSheet.hairlineWidth },
  footerButton: { minHeight: 48, minWidth: 88, borderWidth: 1, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 18 },
  primary: { borderWidth: 1 },
});

