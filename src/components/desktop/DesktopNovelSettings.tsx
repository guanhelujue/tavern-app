import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import { NovelAvailabilityState } from '@/components/novel-continue/NovelAvailabilityState';
import { NovelMobileNavigation } from '@/components/novel-continue/NovelMobileNavigation';
import { NovelImagePickerField } from '@/components/NovelImagePickerField';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing, type ThemePalette } from '@/constants/theme';
import { readNovelBlueprint, buildNovelBlueprintUpdate } from '@/features/novel-creation/legacy-novel-adapter';
import { useTheme } from '@/hooks/use-theme';
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard';
import { useNovelFields } from '@/hooks/use-novel-render-slice';
import { useTavernStore } from '@/store/tavern-store';
import { NovelTasksPanel } from '@/components/novel-continue/NovelTasksPanel';
import type { NovelBlueprintSource } from '@/domain/novel-creation/legacy-adapter';

type Props = { novelId?: string };

export function DesktopNovelSettings({ novelId }: Props) {
  const novel = useNovelFields(novelId, ['id', 'name', 'shortIntro', 'detailedIntro', 'worldName', 'projectBrief', 'creationBlueprint', 'foundationPrompt', 'cast', 'playerPersona', 'playerMotive', 'worldEra', 'gameRules', 'writingStyle', 'coverImageUri', 'continuationSettings'] as const);
  if (!novel) return <NovelAvailabilityState />;
  return <DesktopNovelSettingsForm key={novel.id} novelId={novelId} novel={novel} />;
}

function DesktopNovelSettingsForm({ novelId, novel }: Props & { novel: NovelBlueprintSource }) {
  const theme = useTheme();
  const updateNovel = useTavernStore((state) => state.updateNovel);
  const updateNovelContinuationSettings = useTavernStore((state) => state.updateNovelContinuationSettings);
  const initial = useMemo(() => { const source = novel as typeof novel & { continuationSettings?: { recentProseChars?: number; targetWords?: number } }; return { name: novel.name, shortIntro: novel.shortIntro ?? '', detailedIntro: novel.detailedIntro ?? '', premise: readNovelBlueprint(novel).premise, firstChapterGoal: readNovelBlueprint(novel).opening, endingDirection: readNovelBlueprint(novel).direction, tone: readNovelBlueprint(novel).tone, writingStyle: novel.writingStyle ?? '', coverImageUri: novel.coverImageUri, recentProseChars: String(source.continuationSettings?.recentProseChars ?? 15000), targetWords: String(source.continuationSettings?.targetWords ?? 1800) }; }, [novel]);
  const [name, setName] = useState(initial.name);
  const [shortIntro, setShortIntro] = useState(initial.shortIntro);
  const [detailedIntro, setDetailedIntro] = useState(initial.detailedIntro);
  const [premise, setPremise] = useState(initial.premise);
  const [firstChapterGoal, setFirstChapterGoal] = useState(initial.firstChapterGoal);
  const [endingDirection, setEndingDirection] = useState(initial.endingDirection);
  const [tone, setTone] = useState(initial.tone);
  const [writingStyle, setWritingStyle] = useState(initial.writingStyle);
  const [coverImageUri, setCoverImageUri] = useState<string | undefined>(initial.coverImageUri);
  const [recentProseChars, setRecentProseChars] = useState(initial.recentProseChars);
  const [targetWords, setTargetWords] = useState(initial.targetWords);
  const [savedSnapshot, setSavedSnapshot] = useState(() => JSON.stringify(initial));
  const [feedback, setFeedback] = useState('');
  const currentSnapshot = JSON.stringify({ name, shortIntro, detailedIntro, premise, firstChapterGoal, endingDirection, tone, writingStyle, coverImageUri, recentProseChars, targetWords });
  const isDirty = savedSnapshot !== currentSnapshot;
  useUnsavedChangesGuard(isDirty, { confirmLabel: '放弃修改', cancelLabel: '继续编辑', message: '离开后当前设置将丢失。' });

  function handleSave() {
    const latest = useTavernStore.getState().novels.find((item) => item.id === novelId);
    if (!latest || !name.trim()) {
      setFeedback('请填写作品名称。');
      return;
    }
    if (!recentProseChars.trim() || !Number.isSafeInteger(Number(recentProseChars)) || Number(recentProseChars) < 1 || Number(recentProseChars) > 100000) { setFeedback('前文回看上限须为 1 至 100000 的整数。'); return; }
    if (!targetWords.trim() || !Number.isSafeInteger(Number(targetWords)) || Number(targetWords) < 400 || Number(targetWords) > 20000) { setFeedback('默认目标字数须为 400 至 20000 的整数。'); return; }
    const nextBlueprint = { ...readNovelBlueprint(latest), premise: premise.trim(), opening: firstChapterGoal.trim(), direction: endingDirection.trim(), tone: tone.trim() };
    updateNovel(latest.id, {
      ...buildNovelBlueprintUpdate(latest, nextBlueprint),
      name: name.trim(),
      shortIntro: shortIntro.trim(),
      detailedIntro: detailedIntro.trim(),
      writingStyle: writingStyle.trim(),
      coverImageUri,
    });
    updateNovelContinuationSettings(latest.id, { recentProseChars: Number(recentProseChars), targetWords: Number(targetWords) });
    setSavedSnapshot(currentSnapshot);
    setFeedback('已保存');
  }

  return (
    <ThemedView decorated style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
        {Platform.OS !== 'web' && <NovelMobileNavigation novelId={novel.id} title="作品设定" backToChapters />}
        <ScrollView contentContainerStyle={[styles.content, Platform.OS !== 'web' && { padding: 16 }]} showsVerticalScrollIndicator={false}>
          {Platform.OS === 'web' && <ThemedText type="title">作品设定</ThemedText>}
          <View style={[styles.panel, { backgroundColor: theme.backgroundElement, borderColor: theme.border }]}>
            <ThemedText type="subtitle" themeColor="accent">基本信息</ThemedText>
            <Field label="作品名称" value={name} onChangeText={setName} placeholder="例如：雨夜旧城区" theme={theme} />
            <NovelImagePickerField label="封面图" hint="可选，作为书架封面。" kind="cover" uri={coverImageUri} onChangeUri={setCoverImageUri} />
            <Field label="一句话简介" value={shortIntro} onChangeText={setShortIntro} placeholder="用一句话说清故事吸引力。" theme={theme} />
            <Field label="详细简介" value={detailedIntro} onChangeText={setDetailedIntro} placeholder="题材、背景、主线方向等。" multiline theme={theme} />
            <ThemedText type="subtitle" themeColor="accent">主线大纲与文风</ThemedText>
            <Field label="主线大纲" value={premise} onChangeText={setPremise} placeholder="故事如何开始、逐步推进，最终走向哪里？" multiline theme={theme} />
            <Field label="第一章目标" value={firstChapterGoal} onChangeText={setFirstChapterGoal} placeholder="开篇冲突、人物选择与章末钩子。" multiline theme={theme} />
            <Field label="结局方向" value={endingDirection} onChangeText={setEndingDirection} placeholder="希望故事最终走向哪里？" multiline theme={theme} />
            <Field label="叙事气质" value={tone} onChangeText={setTone} placeholder="例如：克制、悬疑、慢热、黑色幽默。" multiline theme={theme} />
            <Field label="写作要求" value={writingStyle} onChangeText={setWritingStyle} placeholder="叙事视角、语言风格、对话节奏、章节输出要求；导入资料中识别的写作要求也在这里维护。" multiline theme={theme} />
            <ThemedText type="subtitle" themeColor="accent">写作参数</ThemedText>
            <Field label="前文回看上限（字符）" value={recentProseChars} onChangeText={(value) => setRecentProseChars(value.replace(/\D/g, ''))} keyboardType="number-pad" placeholder="15000" theme={theme} />
            <Field label="每次生成默认目标字数" value={targetWords} onChangeText={(value) => setTargetWords(value.replace(/\D/g, ''))} keyboardType="number-pad" placeholder="1800" theme={theme} />
            <ThemedText type="subtitle" themeColor="accent">任务、导出与用量</ThemedText>
            <NovelTasksPanel novelId={novel.id} />
          </View>
          <View style={styles.footer}>
            <ThemedText type="small" themeColor="textMuted">{feedback || (isDirty ? '有未保存修改' : '已同步')}</ThemedText>
            <Pressable onPress={handleSave} style={({ pressed }) => [styles.save, { backgroundColor: theme.accent }, pressed && { opacity: 0.75 }]} accessibilityRole="button">
              <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>保存设置</ThemedText>
            </Pressable>
          </View>
        </ScrollView>
      </SafeAreaView>
    </ThemedView>
  );
}

type FieldProps = { keyboardType?: 'number-pad'; label: string; value: string; onChangeText: (value: string) => void; placeholder: string; multiline?: boolean; theme: ThemePalette };

function Field({ label, value, onChangeText, placeholder, multiline, theme, keyboardType }: FieldProps) {
  return <View style={styles.field}><ThemedText type="smallBold">{label}</ThemedText><TextInput keyboardType={keyboardType} value={value} onChangeText={onChangeText} placeholder={placeholder} accessibilityLabel={label} placeholderTextColor={theme.textMuted} multiline={multiline} textAlignVertical={multiline ? 'top' : 'center'} style={[styles.input, { color: theme.text, backgroundColor: theme.surface, borderColor: theme.border }, multiline && styles.multiline]} /></View>;
}

const styles = StyleSheet.create({
  container: { flex: 1 }, safeArea: { flex: 1, maxWidth: MaxContentWidth, width: '100%', alignSelf: 'center' }, content: { padding: Spacing.five, gap: Spacing.four, paddingBottom: Spacing.six },
  header: { gap: Spacing.one, maxWidth: 840 }, panel: { maxWidth: 980, borderWidth: 1, borderRadius: 18, padding: Spacing.four, gap: Spacing.three }, field: { gap: Spacing.one }, input: { minHeight: 46, borderWidth: 1, borderRadius: 10, paddingHorizontal: Spacing.two, fontSize: 15 }, multiline: { minHeight: 112, paddingTop: Spacing.two }, scopeNotice: { maxWidth: 980, borderWidth: 1, borderRadius: 12, padding: Spacing.three, gap: Spacing.one }, links: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two, maxWidth: 980 }, link: { flex: 1, minWidth: 260, minHeight: 74, borderWidth: 1, borderRadius: 12, padding: Spacing.three, gap: 4 }, footer: { maxWidth: 980, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.two }, save: { minHeight: 48, minWidth: 140, borderRadius: 10, alignItems: 'center', justifyContent: 'center', paddingHorizontal: Spacing.four }, centered: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
