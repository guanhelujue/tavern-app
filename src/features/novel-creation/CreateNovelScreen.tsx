import { router, useFocusEffect, type Href } from 'expo-router';
import { useCallback, useMemo, useRef, useState } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, StyleSheet, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { KeyboardAwareScrollView as ScrollView } from '@/components/ui/KeyboardAwareScrollView';

import { NovelFormField } from '@/components/ui/NovelFormField';
import { MobilePageHeader, mobileStyles } from '@/components/mobile/MobileUI';
import { TaskModelSelector } from '@/components/TaskModelSelector';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import { showAppAlert } from '@/utils/app-alert';

import { generateBlueprintProposals } from './blueprint-generator';
import { applyCreationEdit, createNovelCreation } from './creation';
import { asyncStorageCreationDrafts } from './draft-repository';
import type { CreationEvent, CreationSession, StoryBlueprint } from './domain';
import { buildLegacyNovelInput } from './legacy-novel-adapter';

function BlueprintField({
  blueprint,
  onEdit,
  editable,
}: {
  blueprint: StoryBlueprint;
  onEdit: (event: CreationEvent) => void;
  editable: boolean;
}) {
  const edit = (patch: Extract<CreationEvent, { type: 'edit-blueprint' }>['patch']) => {
    onEdit({ type: 'edit-blueprint', patch });
  };

  return (
    <ThemedView type="surface" style={[styles.sectionCard, Platform.OS !== 'web' && { backgroundColor: 'transparent', padding: 0, gap: 24 }]}>
      <NovelFormField label="作品名称" required editable={editable} value={blueprint.title} placeholder="可以先用暂定名" onChangeText={(title) => edit({ title })} />
      <NovelFormField label="主线大纲" required={!blueprint.setting.trim()} editable={editable} multiline minHeight={240} value={blueprint.premise} placeholder="故事如何开始、逐步推进，最终走向哪里？" onChangeText={(premise) => edit({ premise, unparsed: false })} />
      <NovelFormField label="世界内容（选填）" editable={editable} multiline minHeight={100} value={blueprint.setting} placeholder="已有的背景或规则" onChangeText={(setting) => edit({ setting })} />
    </ThemedView>
  );
}

export default function NewNovelCreationScreen() {
  const theme = useTheme();
  const providers = useTavernStore((state) => state.providers);
  const generationSettings = useTavernStore((state) => state.generationSettings);
  const promptDefaults = useTavernStore((state) => state.novelPromptDefaults);
  const createNovel = useTavernStore((state) => state.createNovel);
  const [session, setSession] = useState<CreationSession | null>(null);
  const sessionRef = useRef<CreationSession | null>(null);
  const transitionQueueRef = useRef<Promise<void>>(Promise.resolve());
  const editVersionRef = useRef(0);
  const ideasAbortRef = useRef<AbortController | null>(null);
  const [busyAction, setBusyAction] = useState<'ideas' | 'commit' | null>(null);

  const creation = useMemo(() => createNovelCreation({
    drafts: asyncStorageCreationDrafts,
    generateBlueprints: async (seed, signal) => {
      const apiSettings = resolveApiSettings(providers, generationSettings, { task: 'creation', purpose: 'utility' });
      if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) throw new Error('请为“作品创建”选择已配置 API Key 的模型。');
      return generateBlueprintProposals({
        apiSettings,
        seed,
        contentBans: useTavernStore.getState().contentStyleSettings.bans,
        maxTokens: generationSettings.novelCreateMaxTokens,
        signal,
      });
    },
    commitNovel: (blueprint) => createNovel(buildLegacyNovelInput({
      blueprint,
      promptDefaults,
    })),
  }), [createNovel, generationSettings, promptDefaults, providers]);

  useFocusEffect(useCallback(() => {
    let active = true;
    void creation.open().then(async (opened) => {
      const next = opened.step === 'seed'
        ? await creation.transition(opened, { type: 'resume-blueprint' })
        : opened;
      if (!active) return;
      sessionRef.current = next;
      setSession(next);
    });
    return () => { active = false; ideasAbortRef.current?.abort(); };
  }, [creation]));

  function send(event: CreationEvent): Promise<void> {
    if (event.type === 'edit-seed' || event.type === 'edit-blueprint') {
      const current = sessionRef.current;
      if (!current) return Promise.resolve();
      const next = applyCreationEdit(current, event);
      sessionRef.current = next;
      setSession(next);
      const editVersion = ++editVersionRef.current;

      transitionQueueRef.current = transitionQueueRef.current.then(async () => {
        const saved = await creation.saveDraft(next);
        if (saved.error && editVersion === editVersionRef.current) {
          const latest = sessionRef.current;
          if (latest?.id === next.id) {
            const failed = { ...latest, error: saved.error };
            sessionRef.current = failed;
            setSession(failed);
          }
        }
      });
      return transitionQueueRef.current;
    }

    transitionQueueRef.current = transitionQueueRef.current.then(async () => {
      const current = sessionRef.current;
      if (!current) return;
      const next = await creation.transition(current, event);
      sessionRef.current = next;
      setSession(next);
    });
    return transitionQueueRef.current;
  }

  async function generateIdeas() {
    const controller = new AbortController();
    ideasAbortRef.current = controller;
    setBusyAction('ideas');
    try {
      await send({ type: 'generate-ideas', signal: controller.signal });
    } finally {
      if (ideasAbortRef.current === controller) ideasAbortRef.current = null;
      setBusyAction(null);
    }
  }

  async function commit() {
    const current = sessionRef.current;
    if (!current) return;
    setBusyAction('commit');
    try {
      await transitionQueueRef.current;
      const latest = sessionRef.current;
      if (!latest) return;
      const novelId = await creation.commit(latest);
      router.replace(`/novel/chapters/${novelId}` as Href);
    } catch (error) {
      showAppAlert('还不能创建', error instanceof Error ? error.message : '创建小说失败。');
    } finally {
      setBusyAction(null);
    }
  }

  if (!session) {
    return (
      <ThemedView decorated style={styles.container}>
        <SafeAreaView style={styles.loading}><ThemedText themeColor="textMuted">正在恢复创作草稿…</ThemedText></SafeAreaView>
      </ThemedView>
    );
  }

  const isSeed = session.step === 'seed';
  const isIdeas = session.step === 'ideas';
  const isRawResponse = session.proposals.length > 0 && session.proposals.every((idea) => idea.unparsed);
  const activeBlueprint = session.step === 'blueprint' ? session.blueprint : undefined;

  return (
    <ThemedView decorated={Platform.OS === 'web'} style={styles.container}>
      <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right', 'bottom']}>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.flex}>
          {Platform.OS !== 'web' ? <MobilePageHeader title={activeBlueprint ? '创建作品' : '主线大纲'} onBack={() => { if (router.canGoBack()) router.back(); else router.replace('/(tabs)/novels'); }} action={<ThemedText type="small" themeColor="textMuted">自动保存</ThemedText>} /> : null}
          <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={[styles.content, Platform.OS !== 'web' && mobileStyles.content]}>
            {Platform.OS === 'web' ? <View style={styles.topBar}>
              <Pressable accessibilityRole="button" onPress={() => {
                if (router.canGoBack()) router.back();
                else router.replace('/(tabs)/novels' as Href);
              }} hitSlop={12}>
                <ThemedText type="smallBold" themeColor="accent">返回</ThemedText>
              </Pressable>
              <ThemedText type="code" themeColor="textMuted">自动保存</ThemedText>
            </View> : null}

            {Platform.OS === 'web' && <View style={styles.hero}>
              <ThemedText type="code" themeColor="accent">NEW STORY</ThemedText>
              <ThemedText style={styles.title}>
                {activeBlueprint ? '创建作品' : '主线大纲'}
              </ThemedText>
            </View>}

            {session.error ? (
              <ThemedView type="surface" style={[styles.errorCard, { borderColor: theme.error }]}> 
                <ThemedText type="small" style={{ color: theme.error }}>{session.error}</ThemedText>
              </ThemedView>
            ) : null}

            {isSeed ? (
              <ThemedView type="surface" style={[styles.seedCard, { borderColor: theme.border }]}> 
                <NovelFormField
                  label="你的想法"
                  multiline
                  minHeight={180}
                  value={session.seed}
                  placeholder="写下已有的故事方向、人物或阶段安排；留空也可以。"
                  onChangeText={(seed) => { void send({ type: 'edit-seed', seed }); }}
                />
                <Pressable
                  accessibilityRole="button"
                  disabled={busyAction !== null}
                  onPress={() => { void generateIdeas(); }}
                  style={({ pressed }) => [styles.primaryButton, { backgroundColor: theme.accent }, (pressed || busyAction) && styles.dimmed]}>
                  <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>
                    {busyAction === 'ideas' ? '正在整理大纲…' : '生成主线大纲'}
                  </ThemedText>
                </Pressable>
                {busyAction === 'ideas' ? (
                  <Pressable accessibilityRole="button" onPress={() => ideasAbortRef.current?.abort()} style={styles.textButton}>
                    <ThemedText type="smallBold" themeColor="error">停止生成</ThemedText>
                  </Pressable>
                ) : null}
                <TaskModelSelector task="creation" disabled={busyAction !== null} />
                <Pressable accessibilityRole="button" disabled={busyAction !== null} onPress={() => { void send({ type: 'resume-blueprint' }); }} style={styles.textButton}>
                  <ThemedText type="smallBold" themeColor="textMuted">返回创建</ThemedText>
                </Pressable>
              </ThemedView>
            ) : null}

            {isIdeas ? (
              <View style={styles.ideaList}>
                {isRawResponse ? <ThemedText type="small" themeColor="textSecondary">格式未识别，以下分段保留原文；继续后可完整编辑。</ThemedText> : null}
                {session.proposals.map((idea, index) => (
                  <ThemedView key={idea.id} type="surface" style={[styles.ideaCard, { borderColor: theme.border }]}> 
                    <View style={styles.ideaHeading}>
                      <ThemedText type="code" themeColor="accent">{isRawResponse ? `原文片段 0${index + 1}` : session.proposals.length === 1 ? '主线大纲' : `大纲 0${index + 1}`}</ThemedText>
                    </View>
                    <ThemedText selectable>{idea.premise}</ThemedText>
                    {!isRawResponse ? <Pressable accessibilityRole="button" onPress={() => { void send({ type: 'choose-idea', id: idea.id }); }} style={[styles.chooseButton, { borderColor: theme.accent }]}>
                      <ThemedText type="smallBold" themeColor="accent">使用这份大纲 →</ThemedText>
                    </Pressable> : null}
                  </ThemedView>
                ))}
                {isRawResponse ? <Pressable accessibilityRole="button" onPress={() => { void send({ type: 'choose-idea', id: session.proposals[0].id }); }} style={[styles.chooseButton, { borderColor: theme.accent }]}>
                  <ThemedText type="smallBold" themeColor="accent">使用原文并编辑 →</ThemedText>
                </Pressable> : null}
                <View style={styles.rowActions}>
                  <Pressable accessibilityRole="button" disabled={busyAction !== null} onPress={() => { void send({ type: 'back-to-seed' }); }} style={styles.textButton}>
                    <ThemedText type="smallBold" themeColor="textMuted">修改想法</ThemedText>
                  </Pressable>
                  <Pressable accessibilityRole="button" disabled={busyAction !== null} onPress={() => { void generateIdeas(); }} style={styles.textButton}>
                    <ThemedText type="smallBold" themeColor="accent">{busyAction === 'ideas' ? '正在重新生成…' : '重新生成'}</ThemedText>
                  </Pressable>
                </View>
                {busyAction === 'ideas' ? (
                  <Pressable accessibilityRole="button" onPress={() => ideasAbortRef.current?.abort()} style={styles.textButton}>
                    <ThemedText type="smallBold" themeColor="error">停止生成</ThemedText>
                  </Pressable>
                ) : null}
                <Pressable accessibilityRole="button" disabled={busyAction !== null} onPress={() => { void send({ type: 'resume-blueprint' }); }} style={styles.textButton}>
                  <ThemedText type="smallBold" themeColor="textMuted">返回创建</ThemedText>
                </Pressable>
              </View>
            ) : null}

            {activeBlueprint ? (
              <>
                <TaskModelSelector task="creation" disabled={busyAction !== null} />
                <BlueprintField blueprint={activeBlueprint} editable={busyAction === null} onEdit={(event) => { void send(event); }} />
                <View style={[styles.finalActions, Platform.OS !== 'web' && { flexDirection: 'column', flexWrap: 'nowrap', alignItems: 'stretch', width: '100%' }]}>
                  <Pressable accessibilityRole="button" disabled={busyAction !== null} onPress={() => { void send({ type: 'back-to-seed' }); }} style={styles.textButton}>
                    <ThemedText type="smallBold" themeColor="textMuted">让 AI 帮我整理大纲</ThemedText>
                  </Pressable>
                  <Pressable
                    accessibilityRole="button"
                    disabled={busyAction !== null}
                    onPress={() => { void commit(); }}
                    style={({ pressed }) => [styles.primaryButton, { flex: Platform.OS === 'web' ? 1 : undefined, backgroundColor: theme.accent }, (pressed || busyAction) && styles.dimmed]}>
                    <ThemedText type="smallBold" style={{ color: theme.onPrimary }}>
                      {busyAction === 'commit' ? '正在创建…' : '创建并开始写作'}
                    </ThemedText>
                  </Pressable>
                </View>
              </>
            ) : null}
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, alignItems: 'center' },
  safeArea: { flex: 1, width: '100%', maxWidth: Math.min(MaxContentWidth, 880) },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
  flex: { flex: 1 },
  content: { paddingHorizontal: Spacing.four, paddingTop: Spacing.three, paddingBottom: 72, gap: Spacing.three },
  topBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  hero: { gap: Spacing.two },
  title: { fontSize: 28, lineHeight: 36, fontWeight: '700', letterSpacing: -0.5 },
  errorCard: { borderWidth: 1, borderRadius: 14, padding: Spacing.three },
  seedCard: { borderWidth: 1, borderRadius: 12, padding: Spacing.three, gap: Spacing.three },
  primaryButton: { minHeight: 48, borderRadius: 12, paddingHorizontal: Spacing.four, alignItems: 'center', justifyContent: 'center' },
  textButton: { minHeight: 48, paddingHorizontal: Spacing.two, alignItems: 'center', justifyContent: 'center' },
  dimmed: { opacity: 0.58 },
  ideaList: { gap: Spacing.three },
  ideaCard: { borderWidth: 1, borderRadius: 12, padding: Spacing.three, gap: Spacing.three },
  ideaHeading: { flexDirection: 'row', alignItems: 'baseline', gap: Spacing.two },
  chooseButton: { minHeight: 48, borderWidth: 1, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  rowActions: { flexDirection: 'row', justifyContent: 'space-between' },
  sectionCard: { borderRadius: 12, padding: Spacing.three, gap: Spacing.three },
  finalActions: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: Spacing.two },
});
