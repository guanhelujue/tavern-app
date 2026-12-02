import { Stack, useLocalSearchParams } from 'expo-router';
import { Image } from 'expo-image';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';
import {
  Animated,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  GestureHandlerRootView,
  RectButton,
  ScrollView,
  Swipeable,
} from 'react-native-gesture-handler';
import { SafeAreaView } from 'react-native-safe-area-context';

import { isActiveFilingCandidate, NewCharacterFilingModal } from '@/features/character-dossier-v2/NewCharacterFilingModal';
import { createCharacterFilingState, type CharacterFilingCandidate } from '@/features/character-dossier-v2/character-filing';
import { saveCharacterRuntime } from '@/features/character-dossier-v2/character-runtime';
import { createCharacterPlotState } from '@/features/character-dossier-v2/plot-state-preview';
import { NovelCastCharacterModal } from './NovelCastCharacterModal';
import { ThemedText } from '@/components/themed-text';
import { ThemedView } from '@/components/themed-view';
import { DEFAULT_CHARACTER_CARD_APPEARANCE_ID } from '@/constants/character-card-appearances';
import { Fonts, MaxContentWidth, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { useAppLayout } from '@/hooks/use-app-layout';
import { useNovelFields } from '@/hooks/use-novel-render-slice';
import { createEmptyCastCharacter } from '@/services/novel-create/core';
import { useTavernStore } from '@/store/tavern-store';
import { mergeIntroForDisplay } from '@/utils/novel-intro';
import type { NovelCastCharacter, NovelCharacterDossier, NovelCharacterRuntimeInput, NovelStoryAnalysis } from '@/types/tavern';
import { confirmAppAction, showAppAlert } from '@/utils/app-alert';
import { resolveCharacterCardUiTheme } from '@/utils/character-card-ui-theme';
import { castFromDossier, ensureNovelDossiers } from '@/utils/novel-dossiers';
import { normalizePlayerProfileFields } from '@/utils/novel-player';
import { readNovelBlueprint } from '@/features/novel-creation/legacy-novel-adapter';
import { resolvePortraitDisplayUri } from '@/utils/character-card-portraits';
import { NovelAvailabilityState } from '@/components/novel-continue/NovelAvailabilityState';
import { NovelMobileNavigation } from '@/components/novel-continue/NovelMobileNavigation';
import { MobileAction, MobileIcon, MobilePageIntro } from '@/components/mobile/MobileUI';
import { resolveCharacterContextMode } from '@/features/character-dossier-v2/character-usage';
import {
  detectPortraitFocus,
  getPortraitContentPosition,
  type PortraitFocus,
} from '@/utils/portrait-focus';

const DELETE_ACTION_BG = '#b54a3c';
const DELETE_ACTION_WIDTH = 88;

type PortraitRenderMetrics = {
  sourceWidth: number;
  sourceHeight: number;
  containerWidth: number;
  containerHeight: number;
};

function formatCharacterMeta(parts: (string | undefined)[]) {
  const cleaned = parts.map((part) => part?.trim() ?? '').filter(Boolean);
  return cleaned.join(' · ');
}

function excerptCharacter(dossier: NovelCharacterDossier, cast: NovelCastCharacter, analysis?: NovelStoryAnalysis) {
  const plot = createCharacterPlotState(cast, analysis);
  const text = [plot.situation, plot.goal, plot.personality, cast.personality, cast.motive, cast.background, dossier.experience]
    .find((item) => item?.trim())?.trim() ?? '';
  const sentence = text.split(/[。！？!?；;\r\n]/, 1)[0].trim();
  const brief = sentence.split('，').slice(0, 2).join('，');
  const characters = Array.from(brief);
  return characters.length > 24 ? `${characters.slice(0, 23).join('')}…` : brief;
}

export default function NovelCharacterKnowledgeScreen() {
  const theme = useTheme();
  const { desktop, width, height, mobile } = useAppLayout({ mobileBreakpoint: 900 });
  const params = useLocalSearchParams();
  const novelId = Array.isArray(params.novelId) ? params.novelId[0] : params.novelId;
  const {
    motionEnabled,
    updateNovelCastCharacters,
    initializeFiling,
    updateRuntime,
    dismissCandidate,
    acceptCandidate,
    refreshFiling,
    updateNovelCharacterDossiers,
    deleteNovelKnowledgeCharacter,
  } = useTavernStore(useShallow((state) => ({
    motionEnabled: state.appearanceSettings.motionEnabled,
    updateNovelCastCharacters: state.updateNovelCastCharacters,
    initializeFiling: state.initializeNovelCharacterFiling,
    updateRuntime: state.updateNovelCharacterRuntime,
    dismissCandidate: state.dismissNovelCharacterCandidate,
    acceptCandidate: state.acceptNovelCharacterCandidate,
    refreshFiling: state.refreshNovelCharacterFiling,
    updateNovelCharacterDossiers: state.updateNovelCharacterDossiers,
    deleteNovelKnowledgeCharacter: state.deleteNovelKnowledgeCharacter,
  })));
  const novel = useNovelFields(novelId, [
    'id', 'name', 'shortIntro', 'detailedIntro', 'cast', 'characterDossiers', 'characterFiling',
    'characterCardAppearanceId', 'novelStoryAnalysis', 'outline', 'loreEntries', 'worldName', 'worldEra',
    'gameRules', 'creationBlueprint', 'projectBrief', 'foundationPrompt', 'writingStyle', 'coverImageUri',
    'playerName', 'playerPersona', 'playerMotive', 'playerProfession', 'playerAge', 'playerGender',
    'playerHeight', 'playerWeight', 'playerAppearance', 'playerPersonality', 'playerSpeechStyle',
    'playerBackground', 'playerHabits', 'playerStrengths', 'playerWeaknesses', 'playerSecrets', 'playerPrivacy',
  ]);
  const swipeableRefs = useRef<Record<string, Swipeable | null>>({});

  const dossiers = useMemo(
    () => (novel ? ensureNovelDossiers(novel) : []),
    [novel],
  );
  const cast = useMemo(
    () => novel?.cast ?? [],
    [novel?.cast],
  );
  const filing = novel?.characterFiling ?? createCharacterFilingState();
  const legacyProtagonistIdea = useMemo(() => {
    if (!novel || cast.some((item) => item.isProtagonist === true)) {
      return null;
    }
    const protagonist = readNovelBlueprint(novel).protagonist;
    const identity = protagonist.identity.trim();
    const desire = protagonist.desire.trim();
    return identity || desire ? { identity, desire } : null;
  }, [cast, novel]);
  const appearanceId = DEFAULT_CHARACTER_CARD_APPEARANCE_ID;
  const chrome = useMemo(
    () => { const palette = resolveCharacterCardUiTheme(appearanceId); return !mobile ? palette : { ...palette, background: theme.background, inputBackground: theme.surface, text: theme.text, textMuted: theme.textSecondary, accent: theme.primary, accentContrast: theme.onPrimary, border: theme.outlineVariant, headerBorder: theme.outlineVariant }; },
    [appearanceId, mobile, theme],
  );

  const [isModalOpen, setIsModalOpen] = useState(false);
  const [isFilingOpen, setIsFilingOpen] = useState(false);
  const [filingRetrying, setFilingRetrying] = useState(false);
  const [editingCandidateId, setEditingCandidateId] = useState<string | null>(null);
  const [visibleCharacterCount, setVisibleCharacterCount] = useState(30);
  const [usageTab, setUsageTab] = useState<'resident' | 'onDemand' | null>(null);
  const [characterQuery, setCharacterQuery] = useState('');
  const [volumeFilter, setVolumeFilter] = useState('all');
  const [isVolumeFilterOpen, setIsVolumeFilterOpen] = useState(false);
  const [cardMenu, setCardMenu] = useState<{ dossierId: string; x: number; y: number } | null>(null);
  const [listWidth, setListWidth] = useState(0);
  const scopeKey = `${novelId}`;
  const [viewScope, setViewScope] = useState(scopeKey);
  const [editingDossier, setEditingDossier] = useState<NovelCharacterDossier | null>(null);
  const [editingCast, setEditingCast] = useState<NovelCastCharacter | null>(null);
  const [portraitRenderMetrics, setPortraitRenderMetrics] = useState<
    Record<string, PortraitRenderMetrics>
  >({});
  // Portraits selected before automatic focus detection was added do not have
  // metadata yet. Keep a screen-local result immediately, then persist it for
  // regular novels so reopening the knowledge base does not run detection again.
  const [autoPortraitFocus, setAutoPortraitFocus] = useState<Record<string, PortraitFocus>>({});
  const [archiveReveal] = useState(() => new Animated.Value(motionEnabled ? 0 : 1));
  const attemptedPortraitDetection = useRef(new Set<string>());

  useEffect(() => {
    if (novelId) initializeFiling(novelId);
  }, [novelId, initializeFiling]);

  const archiveCharacters = useMemo(() => dossiers.map((dossier) => {
    const linked = (dossier.castId ? cast.find((item) => item.id === dossier.castId) : undefined)
      ?? cast.find((item) => item.name.trim().toLowerCase() === dossier.name.trim().toLowerCase());
    return { dossier, character: linked ?? castFromDossier(dossier) };
  }), [cast, dossiers]);
  const residentCount = archiveCharacters.filter(({ character }) => resolveCharacterContextMode(character) === 'resident').length;
  const onDemandCount = dossiers.length - residentCount;
  const activeTab = usageTab ?? (residentCount > 0 || onDemandCount === 0 ? 'resident' : 'onDemand');
  const effectiveVolumeFilter = activeTab === 'onDemand' ? volumeFilter : 'all';
  const volumeOptions = useMemo(() => {
    const outline = novel?.outline;
    const volumes = (outline?.volumes ?? []).map((volume, index) => ({
      id: volume.id, title: volume.title.trim() || `第 ${index + 1} 卷`, removed: false,
    }));
    const knownIds = new Set(volumes.map((volume) => volume.id));
    const missingIds = new Set(cast.flatMap((character) => character.relatedVolumeIds ?? []).filter((id) => !knownIds.has(id)));
    return [...volumes, ...Array.from(missingIds, (id, index) => ({ id, title: `已移除卷 ${index + 1}`, removed: true }))];
  }, [cast, novel?.outline]);
  const visibleDossiers = useMemo(() => {
    const query = characterQuery.trim().toLowerCase();
    return archiveCharacters.filter(({ dossier, character }) => {
      if (resolveCharacterContextMode(character) !== activeTab) return false;
      if (query && ![dossier.name, ...(character.aliases ?? []), ...(dossier.aliases ?? [])]
        .some((value) => value.toLowerCase().includes(query))) return false;
      const related = character.relatedVolumeIds ?? [];
      return effectiveVolumeFilter === 'all' || (effectiveVolumeFilter === 'unlinked' ? related.length === 0 : related.includes(effectiveVolumeFilter));
    }).map(({ dossier }) => dossier);
  }, [archiveCharacters, characterQuery, activeTab, effectiveVolumeFilter]);
  const twoColumns = listWidth >= 860;
  const selectedVolumeTitle = volumeFilter === 'all' ? '全部卷'
    : volumeFilter === 'unlinked' ? '未关联卷'
      : volumeOptions.find((volume) => volume.id === volumeFilter)?.title ?? '已移除卷';

  if (viewScope !== scopeKey) {
    setViewScope(scopeKey);
    setVisibleCharacterCount(30);
    setUsageTab(null);
    setCharacterQuery('');
    setVolumeFilter('all');
    setIsVolumeFilterOpen(false);
    setIsFilingOpen(false);
    setEditingCandidateId(null);
  }

  useEffect(() => {
    archiveReveal.stopAnimation();
    if (!motionEnabled) {
      archiveReveal.setValue(1);
      return;
    }
    archiveReveal.setValue(0);
    Animated.spring(archiveReveal, {
      toValue: 1,
      damping: 19,
      stiffness: 190,
      mass: 0.72,
      useNativeDriver: true,
    }).start();
  }, [archiveReveal, motionEnabled]);

  useEffect(() => {
    if (!novelId) {
      return;
    }

    let cancelled = false;

    for (const character of cast) {
      const storedUri = character.portraitUri?.trim();
      // A focus saved by Android's ML Kit is valid, but let the browser run
      // its own OpenCV/YuNet pass once so web-created and migrated cards do
      // not keep an old native/fallback anchor forever.
      const needsDetection =
        !character.portraitFocus ||
        (Platform.OS === 'web' && character.portraitFocus.detector !== 'opencv');
      if (!storedUri || !needsDetection) {
        continue;
      }

      const displayUri = resolvePortraitDisplayUri(storedUri, character.gender);
      if (!displayUri) {
        continue;
      }

      const detectionKey = `${novelId}:${character.id}:${storedUri}`;
      if (attemptedPortraitDetection.current.has(detectionKey)) {
        continue;
      }
      attemptedPortraitDetection.current.add(detectionKey);

      void detectPortraitFocus(displayUri, character.gender).then((focus) => {
        if (cancelled || !focus) {
          return;
        }

        setAutoPortraitFocus((current) => ({ ...current, [detectionKey]: focus }));

        const latestNovel = useTavernStore.getState().novels.find((item) => item.id === novelId);
        if (!latestNovel) {
          return;
        }

        const latestCharacter = latestNovel.cast.find(
          (item) => item.id === character.id && item.portraitUri?.trim() === storedUri,
        );
        const alreadySavedByCurrentDetector =
          Platform.OS === 'web'
            ? latestCharacter?.portraitFocus?.detector === 'opencv'
            : Boolean(latestCharacter?.portraitFocus);
        if (!latestCharacter || alreadySavedByCurrentDetector) {
          return;
        }

        updateNovelCastCharacters(
          novelId,
          latestNovel.cast.map((item) =>
            item.id === character.id ? { ...item, portraitFocus: focus } : item,
          ),
        );
      });
    }

    return () => {
      cancelled = true;
    };
  }, [cast, novelId, updateNovelCastCharacters]);

  const framework = useMemo(
    () => ({
      playerName: novel?.playerName ?? '',
      playerPersona: novel?.playerPersona ?? '',
      playerMotive: novel?.playerMotive ?? '',
      ...normalizePlayerProfileFields(novel),
      worldName: novel?.worldName ?? '',
      worldEra: novel?.worldEra ?? '',
      worldConflict: '',
      worldTone: '',
      mainPlot: '',
      initialStoryState: '',
      gameRules: novel?.gameRules ?? '',
    }),
    [novel],
  );

  function closeSwipeable(dossierId: string) {
    swipeableRefs.current[dossierId]?.close();
  }

  function clearSwipeableRef(dossierId: string) {
    closeSwipeable(dossierId);
    delete swipeableRefs.current[dossierId];
  }

  function closeOtherSwipeables(exceptId: string) {
    for (const [id, ref] of Object.entries(swipeableRefs.current)) {
      if (id !== exceptId) {
        ref?.close();
      }
    }
  }

  function openCreate() {
    if (!novel) {
      return;
    }

    setEditingDossier(null);
    setEditingCandidateId(null);
    setEditingCast({ ...createEmptyCastCharacter(), contextMode: 'onDemand' });
    setIsModalOpen(true);
  }

  function openLegacyProtagonistIdea() {
    if (!legacyProtagonistIdea) {
      return;
    }
    setEditingDossier(null);
    setEditingCast({
      ...createEmptyCastCharacter(),
      profession: legacyProtagonistIdea.identity,
      motive: legacyProtagonistIdea.desire,
      isProtagonist: true,
    });
    setIsModalOpen(true);
  }

  function openCandidate(candidate: CharacterFilingCandidate, contextMode: 'resident' | 'onDemand') {
    setIsFilingOpen(false);
    setEditingDossier(null);
    setEditingCandidateId(candidate.id);
    setEditingCast({
      ...createEmptyCastCharacter(),
      name: candidate.name,
      aliases: candidate.aliases,
      contextMode,
      background: candidate.evidence.map((item) => item.text).filter(Boolean).join('\n'),
    });
    setIsModalOpen(true);
  }

  function openEdit(dossier: NovelCharacterDossier) {
    if (!novel) {
      return;
    }

    closeSwipeable(dossier.id);

    const linked =
      (dossier.castId
        ? cast.find((item) => item.id === dossier.castId)
        : undefined) ??
      cast.find((item) => item.name.trim().toLowerCase() === dossier.name.trim().toLowerCase());

    setEditingDossier(dossier);
    setEditingCandidateId(null);
    setEditingCast(castFromDossier(dossier, undefined, linked));
    setIsModalOpen(true);
  }

  function handleSaveCharacter(character: NovelCastCharacter, experience: string, runtime?: NovelCharacterRuntimeInput) {
    if (!novelId || !novel) {
      return;
    }

    const latestNovel = useTavernStore.getState().novels.find((item) => item.id === novelId);
    if (!latestNovel) return;
    const latestCast = latestNovel.cast;
    const exists = latestCast.some((item) => item.id === character.id);
    const nextCast = exists
      ? latestCast.map((item) => (item.id === character.id ? character : item))
      : [...latestCast, character];

    if (runtime) {
      try {
        saveCharacterRuntime({ ...latestNovel, cast: nextCast }, character.id, runtime);
      } catch (error) {
        showAppAlert('剧情态无法保存', error instanceof Error ? error.message : '请检查人物关系。');
        return;
      }
    }

    updateNovelCastCharacters(novelId, nextCast, { pivotId: character.id });

    // Preserve aliases / experienceDraft; only update experience + enabled from this modal.
    const latest = useTavernStore.getState().novels.find((item) => item.id === novelId);
    if (latest) {
      const nextDossiers = ensureNovelDossiers(latest).map((item) => {
        const matched =
          item.castId === character.id ||
          item.name.trim().toLowerCase() === character.name.trim().toLowerCase();

        if (!matched) {
          return item;
        }

        return {
          ...item,
          experience,
          enabled: editingDossier?.enabled !== false,
          updatedAt: new Date().toISOString(),
        };
      });
      updateNovelCharacterDossiers(novelId, nextDossiers);
    }

    if (runtime) updateRuntime(novelId, character.id, runtime);
    if (editingCandidateId) acceptCandidate(novelId, editingCandidateId);

    setUsageTab(resolveCharacterContextMode(character));
    if (!exists) setVolumeFilter('all');
    setIsModalOpen(false);
    setEditingDossier(null);
    setEditingCast(null);
    setEditingCandidateId(null);
  }

  function handleInlineCreateCharacter(name: string) {
    if (!novelId || !name.trim()) return;
    const current = useTavernStore.getState().novels.find(item => item.id === novelId);
    if (!current || current.cast.some(item => item.name.trim().toLocaleLowerCase() === name.trim().toLocaleLowerCase())) return;
    updateNovelCastCharacters(novelId, [...current.cast, { ...createEmptyCastCharacter(), name: name.trim(), contextMode: 'onDemand' }]);
    showAppAlert('已建立人物', `已为“${name.trim()}”建立按需档案，可继续补充公开与私密信息。`);
  }

  function performDelete(dossier: NovelCharacterDossier) {
    if (!novelId) {
      return;
    }

    clearSwipeableRef(dossier.id);
    const ok = deleteNovelKnowledgeCharacter(novelId, dossier.id);
    if (!ok) {
      showAppAlert('删除失败', '未找到该角色，可能已被删除。');
    }
  }

  async function confirmDelete(dossier: NovelCharacterDossier) {
    if (!novelId || !novel) {
      return;
    }

    const label = dossier.name || '未命名';
    const confirmed = await confirmAppAction(
      '删除角色',
      `确定删除「${label}」吗？设定，以及其他角色中指向该人的关系会一并清除。`,
      { confirmLabel: '删除' },
    );

    if (!confirmed) {
      closeSwipeable(dossier.id);
      return;
    }

    performDelete(dossier);
  }

  function renderDeleteAction(dossier: NovelCharacterDossier, displayName: string) {
    return (
      <RectButton
        onPress={() => {
          void confirmDelete(dossier);
        }}
        style={styles.deleteAction}
        accessibilityRole="button"
        accessibilityLabel={`删除 ${displayName}`}>
        <ThemedText type="smallBold" style={styles.deleteActionText}>
          删除
        </ThemedText>
      </RectButton>
    );
  }

  if (!novelId || !novel) {
    return (
      <>
        <Stack.Screen options={{ title: '角色知识库', headerShown: false }} />
        <NovelAvailabilityState />
      </>
    );
  }

  return (
    <GestureHandlerRootView style={styles.container}>
      <ThemedView decorated={!mobile} style={styles.container}>
        <Stack.Screen options={{ title: '角色知识库', headerShown: false }} />

        <SafeAreaView style={[styles.safeArea, desktop && styles.safeAreaDesktop]} edges={mobile ? ['top', 'left', 'right', 'bottom'] : ['left', 'right', 'bottom']}>
          {!desktop ? <NovelMobileNavigation novelId={novel.id} title="人物" /> : null}
          <ScrollView contentContainerStyle={[styles.content, desktop && styles.contentDesktop, mobile && styles.mobileContent]} showsVerticalScrollIndicator={false} keyboardShouldPersistTaps="handled">
            {mobile ? (
              <MobilePageIntro
                title="人物档案"
                subtitle={`《${novel.name}》· ${dossiers.length} 位角色`}
                action={<MobileAction label="新建人物" icon={{ ios: 'plus', android: 'add', web: 'add' }} onPress={openCreate} />}
              />
            ) : null}
            {mobile ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}><MobileAction label="建档立卡" variant="secondary" onPress={() => setIsFilingOpen(true)} /></View> : null}
            <Animated.View
              style={[
                mobile && styles.mobileHeroHidden,
                styles.archiveHeroShell,
                { backgroundColor: chrome.inputBackground, borderColor: chrome.border },
                {
                  opacity: archiveReveal,
                  transform: [
                    { translateX: archiveReveal.interpolate({ inputRange: [0, 1], outputRange: [-30, 0] }) },
                    { rotate: archiveReveal.interpolate({ inputRange: [0, 1], outputRange: ['-0.8deg', '0deg'] }) },
                  ],
                },
              ]}>
              <View
                style={[
                  styles.archiveHero,
                  { backgroundColor: chrome.background, borderColor: chrome.headerBorder },
                ]}>
                <Text
                  pointerEvents="none"
                  style={[styles.archiveHeroNumber, { color: chrome.accent }]}>
                  {String(dossiers.length).padStart(2, '0')}
                </Text>
                <View
                  pointerEvents="none"
                  style={[styles.archiveHeroOrbit, { borderColor: chrome.accent }]}
                />
                <View style={styles.archiveHeroHeading}>
                  <View style={[styles.archiveHeroSignal, { backgroundColor: chrome.accent }]} />
                  <Text style={[styles.archiveHeroEyebrow, { color: chrome.accent }]}> 
                    人物档案
                  </Text>
                </View>
                <Text style={[styles.archiveHeroTitle, { color: chrome.text }]}>人物档案室</Text>
                <Text style={[styles.archiveHeroCopy, { color: chrome.textMuted }]}> 
                  《{novel.name}》
                </Text>
                <View style={styles.archiveHeroStats}>
                  <View>
                    <Text style={[styles.archiveHeroStatValue, { color: chrome.text }]}>{dossiers.length}</Text>
                    <Text style={[styles.archiveHeroStatLabel, { color: chrome.textMuted }]}>已建档</Text>
                  </View>
                  <View style={[styles.archiveHeroStatRule, { backgroundColor: chrome.headerBorder }]} />
                  <View>
                    <Text style={[styles.archiveHeroStatValue, { color: chrome.text }]}>
                      {residentCount}
                    </Text>
                    <Text style={[styles.archiveHeroStatLabel, { color: chrome.textMuted }]}>常驻</Text>
                  </View>
                  <View style={[styles.archiveHeroStatRule, { backgroundColor: chrome.headerBorder }]} />
                  <View>
                    <Text style={[styles.archiveHeroStatValue, { color: chrome.text }]}>{onDemandCount}</Text>
                    <Text style={[styles.archiveHeroStatLabel, { color: chrome.textMuted }]}>按需</Text>
                  </View>
                </View>

              <View style={styles.actionRow}>
              <Pressable
                onPress={openCreate}
                style={({ pressed }) => [
                  styles.actionButton,
                  styles.actionButtonPrimary,
                  { backgroundColor: theme.accent },
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="添加角色">
                <View style={styles.primaryActionContent}>
                  <ThemedText type="smallBold" style={styles.addButtonText}>
                    新建角色
                  </ThemedText>
                  <View style={styles.primaryActionArrow}>
                    <Text style={styles.primaryActionArrowText}>↗</Text>
                  </View>
                </View>
              </Pressable>
              <Pressable
                onPress={() => setIsFilingOpen(true)}
                style={({ pressed }) => [
                  styles.actionButton,
                  styles.actionButtonWorkspace,
                  { borderColor: chrome.accent, backgroundColor: chrome.background },
                  pressed && styles.pressed,
                ]}
                accessibilityRole="button"
                accessibilityLabel="打开建档立卡">
                <View style={styles.workspaceActionCopy}>
                  <ThemedText type="smallBold" style={{ color: chrome.accent }}>建档立卡</ThemedText>
                  {(() => {
                    const activeFilingCount = filing.candidates.filter((item) => isActiveFilingCandidate(item, filing.round)).length;
                    return activeFilingCount ? <Text style={[styles.filingCount, { color: chrome.accent, backgroundColor: chrome.stampBackground }]}>{activeFilingCount}</Text> : null;
                  })()}
                </View>
                <Text style={[styles.workspaceActionArrow, { color: chrome.accent }]}>→</Text>
              </Pressable>
              </View>
            </View>
          </Animated.View>

            {legacyProtagonistIdea ? (
              <View
                style={[
                  styles.legacyIdeaCard,
                  { backgroundColor: chrome.inputBackground, borderColor: chrome.border },
                ]}>
                <View style={styles.legacyIdeaCopy}>
                  <Text style={[styles.legacyIdeaEyebrow, { color: chrome.accent }]}>已有主角构思</Text>
                  <Text style={[styles.legacyIdeaTitle, { color: chrome.text }]}>主线大纲中保留了一份主角设定</Text>
                  <Text style={[styles.legacyIdeaText, { color: chrome.textMuted }]}>
                    {[legacyProtagonistIdea.identity, legacyProtagonistIdea.desire]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
                <Pressable
                  onPress={openLegacyProtagonistIdea}
                  style={({ pressed }) => [
                    styles.legacyIdeaButton,
                    { borderColor: chrome.accent, backgroundColor: chrome.background },
                    pressed && styles.pressed,
                  ]}
                  accessibilityRole="button"
                  accessibilityLabel="用这份构思创建主角">
                  <Text style={[styles.legacyIdeaButtonText, { color: chrome.accent }]}>用这份构思创建主角</Text>
                </Pressable>
              </View>
            ) : null}

            <View style={styles.archiveList} onLayout={({ nativeEvent }) => setListWidth(nativeEvent.layout.width)}>
              <View style={[styles.archiveToolbar, !twoColumns && styles.archiveToolbarNarrow]}>
              <View style={[styles.usageTabs, !twoColumns && styles.usageTabsNarrow]} accessibilityRole="tablist">
                {(['resident', 'onDemand'] as const).map((mode) => (
                  <Pressable
                    key={mode}
                    accessibilityRole="tab"
                    accessibilityState={{ selected: activeTab === mode }}
                    onPress={() => { setUsageTab(mode); setIsVolumeFilterOpen(false); setVisibleCharacterCount(30); }}
                    style={({ pressed }) => [
                      styles.usageTab,
                      !twoColumns && styles.usageTabNarrow,
                      { borderColor: activeTab === mode ? chrome.accent : chrome.headerBorder, backgroundColor: activeTab === mode ? chrome.accent : chrome.background },
                      pressed && styles.pressed,
                    ]}>
                    <Text style={[styles.usageTabLabel, { color: activeTab === mode ? chrome.accentContrast : chrome.accent }]}>
                      {mode === 'resident' ? '常驻角色' : '按需角色'} {mode === 'resident' ? residentCount : onDemandCount}
                    </Text>
                  </Pressable>
                ))}
              </View>
              {twoColumns ? <View style={[styles.toolbarRule, { backgroundColor: chrome.headerBorder }]} /> : null}
              <View style={[styles.archiveFilters, twoColumns && { width: activeTab === 'onDemand' ? 456 : 300 }, listWidth < 360 && styles.archiveFiltersNarrow]}>
                <View style={[styles.characterSearchShell, listWidth < 360 && styles.characterSearchStacked, { borderColor: chrome.headerBorder, backgroundColor: chrome.background }]}>
                  <MobileIcon name={{ ios: 'magnifyingglass', android: 'search', web: 'search' }} size={18} color={chrome.accent} />
                <TextInput
                  value={characterQuery}
                  onChangeText={(value) => { setCharacterQuery(value); setVisibleCharacterCount(30); }}
                  accessibilityLabel="搜索人物姓名或别名"
                  placeholder="搜索姓名、别名"
                  placeholderTextColor={chrome.textMuted}
                  style={[styles.characterSearch, { color: chrome.text }]}
                />
                </View>
                {activeTab === 'onDemand' ? (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={`按关联卷筛选，当前${selectedVolumeTitle}`}
                  onPress={() => setIsVolumeFilterOpen(true)}
                  style={({ pressed }) => [styles.volumeFilterButton, listWidth < 360 && styles.volumeFilterStacked, { borderColor: chrome.headerBorder, backgroundColor: chrome.background }, pressed && styles.pressed]}>
                  <Text style={[styles.volumeFilterText, { color: chrome.text }]} numberOfLines={1}>{selectedVolumeTitle}</Text>
                  <MobileIcon name={{ ios: 'chevron.down', android: 'expand_more', web: 'expand_more' }} size={16} color={chrome.accent} />
                </Pressable>
                ) : null}
              </View>
              </View>
            {visibleDossiers.length === 0 ? (
              <View style={styles.archiveEmpty}>
                <Text style={{ color: theme.textSecondary }}>
                  {characterQuery.trim() || effectiveVolumeFilter !== 'all' ? '没有匹配的角色' : activeTab === 'resident' ? '还没有常驻角色' : '还没有按需角色'}
                </Text>
                {characterQuery.trim() || effectiveVolumeFilter !== 'all' ? (
                  <Pressable accessibilityRole="button" onPress={() => { setCharacterQuery(''); setVolumeFilter('all'); setVisibleCharacterCount(30); }} style={styles.emptyAction}>
                    <Text style={{ color: theme.primary }}>清除筛选</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : (
              <View style={styles.cardGrid}>
              {visibleDossiers.slice(0, visibleCharacterCount).map((dossier, dossierIndex) => {
                const linkedCast =
                  (dossier.castId
                    ? cast.find((item) => item.id === dossier.castId)
                    : undefined) ??
                  cast.find(
                    (item) =>
                      item.name.trim().toLowerCase() === dossier.name.trim().toLowerCase(),
                  );
                const dossierCast = castFromDossier(dossier);
                const summaryCast = linkedCast ?? dossierCast;
                const displayName = summaryCast.name || dossier.name || '未命名';
                const metaLine = formatCharacterMeta([
                  summaryCast.profession,
                  summaryCast.gender,
                  summaryCast.age,
                ]);
                const affiliation = summaryCast.affiliation?.trim();
                const summary = excerptCharacter(dossier, summaryCast, novel.novelStoryAnalysis);
                const portraitUri = linkedCast?.portraitUri?.trim()
                  ? resolvePortraitDisplayUri(linkedCast.portraitUri, linkedCast.gender || summaryCast.gender)
                  : '';
                const portraitKey = linkedCast?.id ?? dossier.id;
                const portraitDetectionKey = linkedCast?.portraitUri?.trim()
                  ? `${novelId}:${portraitKey}:${linkedCast.portraitUri.trim()}`
                  : '';
                const detectedPortraitFocus = autoPortraitFocus[portraitDetectionKey];
                const portraitMetrics = portraitRenderMetrics[portraitKey];
                const portraitContentPosition = getPortraitContentPosition(
                  // In a browser, prefer the fresh OpenCV result over an old
                  // native/fallback anchor.
                  Platform.OS === 'web'
                    ? detectedPortraitFocus ?? linkedCast?.portraitFocus
                    : linkedCast?.portraitFocus ?? detectedPortraitFocus,
                  portraitMetrics
                    ? {
                        width: portraitMetrics.sourceWidth,
                        height: portraitMetrics.sourceHeight,
                      }
                    : undefined,
                  portraitMetrics
                    ? {
                        width: portraitMetrics.containerWidth,
                        height: portraitMetrics.containerHeight,
                      }
                    : undefined,
                );

                return (
                  <Swipeable
                    key={dossier.id}
                    containerStyle={[styles.cardGridItem, { width: twoColumns ? (listWidth - Spacing.three) / 2 : '100%' }]}
                    ref={(ref) => {
                      swipeableRefs.current[dossier.id] = ref;
                    }}
                    friction={2}
                    leftThreshold={40}
                    rightThreshold={40}
                    overshootLeft={false}
                    overshootRight={false}
                    overshootFriction={8}
                    dragOffsetFromLeftEdge={16}
                    dragOffsetFromRightEdge={16}
                    failOffsetY={[-12, 12]}
                    enableTrackpadTwoFingerGesture
                    onSwipeableOpenStartDrag={() => {
                      closeOtherSwipeables(dossier.id);
                    }}
                    renderLeftActions={() => renderDeleteAction(dossier, displayName)}
                    renderRightActions={() => renderDeleteAction(dossier, displayName)}>
                    <View
                      style={[
                        styles.card,
                        mobile && styles.mobileCard,
                        {
                          backgroundColor: chrome.background,
                          borderColor: chrome.border,
                          borderRadius: 2,
                        },
                      ]}>
                      <View
                        pointerEvents="none"
                        style={[styles.cardInnerBezel, { borderColor: chrome.headerBorder }]}
                      />
                      <View pointerEvents="none" style={styles.cardTelemetry}>
                        <Text style={[styles.cardTelemetryText, { color: chrome.accent }]}>
                          {String(dossierIndex + 1).padStart(2, '0')} · PERSONA
                        </Text>
                      </View>
                      {portraitUri ? (
                        <View
                          pointerEvents="none"
                          style={[styles.cardPortraitGhost, mobile && styles.cardPortraitGhostMobile]}
                          onLayout={({ nativeEvent: { layout } }) => {
                            if (layout.width <= 0 || layout.height <= 0) return;
                            setPortraitRenderMetrics((current) => {
                              const previous = current[portraitKey];
                              if (
                                previous?.containerWidth === layout.width &&
                                previous?.containerHeight === layout.height
                              ) {
                                return current;
                              }
                              return {
                                ...current,
                                [portraitKey]: {
                                  sourceWidth: previous?.sourceWidth ?? 0,
                                  sourceHeight: previous?.sourceHeight ?? 0,
                                  containerWidth: layout.width,
                                  containerHeight: layout.height,
                                },
                              };
                            });
                          }}>
                          <Image
                            source={portraitUri}
                            style={styles.cardPortraitGhostImage}
                            contentFit="cover"
                            contentPosition={portraitContentPosition}
                            onLoad={({ source }) => {
                              if (source.width <= 0 || source.height <= 0) return;
                              setPortraitRenderMetrics((current) => {
                                const previous = current[portraitKey];
                                if (
                                  previous?.sourceWidth === source.width &&
                                  previous?.sourceHeight === source.height
                                ) {
                                  return current;
                                }
                                return {
                                  ...current,
                                  [portraitKey]: {
                                    sourceWidth: source.width,
                                    sourceHeight: source.height,
                                    containerWidth: previous?.containerWidth ?? 0,
                                    containerHeight: previous?.containerHeight ?? 0,
                                  },
                                };
                              });
                            }}
                            cachePolicy="memory-disk"
                            accessibilityLabel=""
                          />
                        </View>
                      ) : null}

                      <View style={[styles.cardRow, mobile && styles.mobileCardRow]}>
                        <Pressable
                          onPress={() => openEdit(dossier)}
                          onLongPress={() => {
                            void confirmDelete(dossier);
                          }}
                          delayLongPress={450}
                          style={({ pressed }) => [
                            styles.cardHit,
                            pressed && styles.pressed,
                          ]}
                          accessibilityRole="button"
                          accessibilityLabel={`编辑角色 ${displayName}`}>
                          <View style={styles.cardCopy}>
                            <View style={[styles.cardNameRow, { borderLeftColor: chrome.accent }]}>
                              <Text
                                style={[styles.cardName, mobile && styles.cardNameMobile, { color: chrome.text }]}
                                numberOfLines={1}>
                                {displayName}
                              </Text>
                              {affiliation ? (
                                <View
                                  style={[
                                    styles.affiliationChip,
                                    {
                                      borderColor: chrome.accent,
                                      backgroundColor: chrome.stampBackground,
                                    },
                                  ]}>
                                  <Text
                                    numberOfLines={1}
                                    style={[styles.affiliationChipText, { color: chrome.accent }]}>
                                    {affiliation}
                                  </Text>
                                </View>
                              ) : null}
                            </View>
                            <Text
                              style={[styles.cardMeta, { color: chrome.textMuted }]}
                              numberOfLines={mobile ? 2 : 1}>
                              {metaLine}
                            </Text>
                            {summary ? <Text style={[styles.cardSummary, { color: chrome.text }]} numberOfLines={2}>{summary}</Text> : null}
                            <Text style={[styles.cardOpen, { color: chrome.accent }]}>查看档案 ↗</Text>
                          </View>
                        </Pressable>

                        <View style={styles.cardActions}>
                          <Pressable
                            accessibilityRole="button"
                            accessibilityLabel={`${displayName}的更多操作`}
                            accessibilityState={{ expanded: cardMenu?.dossierId === dossier.id }}
                            onPress={(event) => setCardMenu({ dossierId: dossier.id, x: event.nativeEvent.pageX, y: event.nativeEvent.pageY })}
                            style={({ pressed }) => [styles.characterSettingsButton, pressed && styles.pressed]}>
                            <Text style={[styles.cardMore, { color: chrome.text }]}>···</Text>
                          </Pressable>
                        </View>
                      </View>
                    </View>
                  </Swipeable>
                );
              })}
              {visibleDossiers.length > visibleCharacterCount ? (
                <Pressable
                  onPress={() => setVisibleCharacterCount((current) => current + 30)}
                  style={({ pressed }) => [
                    styles.loadMoreCharacters,
                    { borderColor: chrome.border, backgroundColor: chrome.inputBackground },
                    pressed && styles.pressed,
                  ]}>
                  <Text style={{ color: chrome.accent, fontWeight: '700' }}>继续展开 {Math.min(30, visibleDossiers.length - visibleCharacterCount)} 人</Text>
                </Pressable>
              ) : null}
              </View>
            )}
            </View>
          </ScrollView>
        </SafeAreaView>

        <Modal visible={Boolean(cardMenu)} transparent animationType="fade" onRequestClose={() => setCardMenu(null)}>
          <Pressable style={styles.cardMenuBackdrop} onPress={() => setCardMenu(null)} accessibilityLabel="关闭人物菜单">
            <View style={[styles.cardMenu, { backgroundColor: chrome.background, borderColor: chrome.border,
              top: Math.min(cardMenu?.y ?? 0, height - 132), left: Math.max(12, Math.min((cardMenu?.x ?? 0) - 176, width - 208)),
            }]}>
              <Pressable accessibilityRole="button" style={[styles.cardMenuItem, { borderTopWidth: StyleSheet.hairlineWidth, borderColor: chrome.border }]} onPress={() => {
                const target = dossiers.find((item) => item.id === cardMenu?.dossierId);
                setCardMenu(null);
                if (target) void confirmDelete(target);
              }}><Text style={{ color: chrome.accent }}>删除角色</Text></Pressable>
            </View>
          </Pressable>
        </Modal>

        <Modal visible={activeTab === 'onDemand' && isVolumeFilterOpen} transparent animationType="fade" onRequestClose={() => setIsVolumeFilterOpen(false)}>
          <Pressable style={styles.volumeFilterBackdrop} onPress={() => setIsVolumeFilterOpen(false)}>
            <Pressable style={[styles.volumeFilterSheet, { backgroundColor: chrome.background, borderColor: chrome.border }]} onPress={(event) => event.stopPropagation()}>
              <View style={styles.volumeFilterHeader}>
                <Text style={[styles.usageTabLabel, { color: chrome.text }]}>按关联卷筛选</Text>
                <Pressable accessibilityRole="button" accessibilityLabel="关闭卷筛选" onPress={() => setIsVolumeFilterOpen(false)} style={styles.emptyAction}>
                  <Text style={{ color: chrome.accent }}>关闭</Text>
                </Pressable>
              </View>
              <ScrollView keyboardShouldPersistTaps="handled">
                {[{ id: 'all', title: '全部卷' }, { id: 'unlinked', title: '未关联卷' }, ...volumeOptions].map((volume) => (
                  <Pressable
                    key={volume.id}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: volumeFilter === volume.id }}
                    onPress={() => { setVolumeFilter(volume.id); setVisibleCharacterCount(30); setIsVolumeFilterOpen(false); }}
                    style={({ pressed }) => [styles.volumeFilterOption, { backgroundColor: volumeFilter === volume.id ? chrome.stampBackground : 'transparent' }, pressed && styles.pressed]}>
                    <Text style={[styles.volumeFilterText, { color: volumeFilter === volume.id ? chrome.accent : chrome.text }]}>{volume.title}</Text>
                    <Text style={{ color: chrome.accent }}>{volumeFilter === volume.id ? '✓' : ''}</Text>
                  </Pressable>
                ))}
              </ScrollView>
            </Pressable>
          </Pressable>
        </Modal>

        <NovelCastCharacterModal
          key={`modal-${editingCast?.id ?? 'new'}`}
          visible={isModalOpen}
          initial={editingCast}
          initialExperience={editingDossier?.experience ?? ''}
          novelName={novel.name}
          intro={mergeIntroForDisplay(novel.shortIntro, novel.detailedIntro)}
          framework={framework}
          existingCast={cast}
          usageVolumes={volumeOptions}
          loreEntries={novel.loreEntries}
          novelId={novelId}
          appearanceId={appearanceId}
          requireName
          onClose={() => {
            setIsModalOpen(false);
            setEditingDossier(null);
            setEditingCast(null);
            setEditingCandidateId(null);
          }}
          onSave={handleSaveCharacter}
          onCreateCharacter={handleInlineCreateCharacter}
        />

        {isFilingOpen ? <NewCharacterFilingModal
          visible
          candidates={filing.candidates}
          round={filing.round}
          chrome={chrome}
          refreshError={filing.refreshError}
          refreshing={filingRetrying}
          onClose={() => setIsFilingOpen(false)}
          onReview={openCandidate}
          onExile={(id) => dismissCandidate(novelId, id)}
          onRetry={() => {
            setFilingRetrying(true);
            void refreshFiling(novelId).catch((error) => showAppAlert('刷新失败', error instanceof Error ? error.message : '请稍后重试。')).finally(() => setFilingRetrying(false));
          }}
        /> : null}

      </ThemedView>
    </GestureHandlerRootView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  mobileContent: { paddingHorizontal: 20, paddingTop: 20, gap: 16 },
  mobileHeroHidden: { display: 'none' },
  mobileCard: { minHeight: 192 },
  mobileCardRow: { paddingLeft: 18, paddingRight: '42%' },
  safeArea: { flex: 1, width: '100%', maxWidth: MaxContentWidth, alignSelf: 'center' },
  safeAreaDesktop: { maxWidth: 1600 },
  content: { padding: Spacing.four, gap: Spacing.three, paddingBottom: Spacing.six },
  contentDesktop: { paddingHorizontal: Spacing.five, paddingTop: Spacing.five, gap: Spacing.four },
  archiveList: { gap: 16 },
  archiveToolbar: { flexDirection: 'row', alignItems: 'center', gap: 14 },
  archiveToolbarNarrow: { flexDirection: 'column', alignItems: 'stretch', gap: 12 },
  toolbarRule: { flex: 1, height: StyleSheet.hairlineWidth, alignSelf: 'flex-end' },
  usageTabs: { flexDirection: 'row', gap: 10, flexShrink: 0 },
  usageTabsNarrow: { width: '100%' },
  usageTab: { minHeight: 44, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderRadius: 5, paddingHorizontal: 22 },
  usageTabNarrow: { flex: 1, paddingHorizontal: 10 },
  usageTabLabel: { fontSize: 14, fontWeight: '700' },
  archiveFilters: { flexDirection: 'row', alignItems: 'stretch', gap: 12, minWidth: 0, flexShrink: 1 },
  archiveFiltersNarrow: { flexDirection: 'column' },
  characterSearchShell: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8, borderWidth: 1, borderRadius: 6, paddingHorizontal: 12 },
  characterSearchStacked: { flexGrow: 0, flexBasis: 'auto' },
  characterSearch: { flex: 1, minWidth: 0, minHeight: 42, paddingVertical: 10, fontSize: 14 },
  volumeFilterButton: { minHeight: 44, width: 144, maxWidth: '100%', flexDirection: 'row', alignItems: 'center', gap: 12, borderWidth: 1, borderRadius: 6, paddingHorizontal: 14 },
  volumeFilterStacked: { width: '100%' },
  volumeFilterText: { flex: 1, flexShrink: 1, fontSize: 14 },
  archiveEmpty: { minHeight: 150, justifyContent: 'center', alignItems: 'center', gap: 8 },
  emptyAction: { minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: 8 },
  characterSettingsButton: { minHeight: 44, minWidth: 44, alignItems: 'center', justifyContent: 'center' },
  volumeFilterBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.45)', justifyContent: 'center', alignItems: 'center', padding: 20 },
  volumeFilterSheet: { width: '100%', maxWidth: 420, maxHeight: '75%', borderWidth: 1, borderRadius: 12, padding: 16 },
  volumeFilterHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, marginBottom: 8 },
  volumeFilterOption: { minHeight: 48, paddingHorizontal: 12, paddingVertical: 12, borderRadius: 4, flexDirection: 'row', alignItems: 'center', gap: 12 },
  cardGrid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: Spacing.three },
  cardGridItem: { minWidth: 0 },
  centered: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: Spacing.three,
    padding: Spacing.four,
  },
  addButton: {
    borderRadius: 16,
    minHeight: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  archiveHeroShell: {
    borderWidth: StyleSheet.hairlineWidth,
    padding: 6,
    overflow: 'hidden',
  },
  archiveHero: {
    position: 'relative',
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    padding: Spacing.four,
    gap: Spacing.three,
  },
  archiveHeroNumber: {
    position: 'absolute',
    right: -8,
    top: -28,
    fontFamily: Fonts.serif,
    fontSize: 154,
    lineHeight: 166,
    fontWeight: '400',
    opacity: 0.075,
  },
  archiveHeroOrbit: {
    position: 'absolute',
    right: -76,
    top: -90,
    width: 218,
    height: 218,
    borderRadius: 109,
    borderWidth: StyleSheet.hairlineWidth,
    opacity: 0.42,
  },
  archiveHeroHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 9,
  },
  archiveHeroSignal: {
    width: 22,
    height: 3,
  },
  archiveHeroEyebrow: {
    fontSize: 9,
    lineHeight: 13,
    fontWeight: '800',
    letterSpacing: 1.7,
    textTransform: 'uppercase',
  },
  archiveHeroTitle: {
    maxWidth: 620,
    fontFamily: Fonts.serif,
    fontSize: 40,
    lineHeight: 47,
    fontWeight: '600',
    letterSpacing: 1.2,
  },
  archiveHeroCopy: {
    maxWidth: 720,
    fontSize: 13,
    lineHeight: 21,
  },
  archiveHeroStats: {
    flexDirection: 'row',
    alignItems: 'stretch',
    flexWrap: 'wrap',
    gap: Spacing.three,
    paddingVertical: Spacing.two,
  },
  archiveHeroStatValue: {
    fontFamily: Fonts.serif,
    fontSize: 22,
    lineHeight: 27,
    fontWeight: '600',
  },
  archiveHeroStatLabel: {
    marginTop: 2,
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 0.9,
  },
  archiveHeroStatRule: {
    width: StyleSheet.hairlineWidth,
    minHeight: 38,
  },
  appearanceQuickAction: {
    minWidth: 136,
    minHeight: 42,
    marginLeft: 'auto',
    borderLeftWidth: 1,
    paddingLeft: Spacing.three,
    justifyContent: 'center',
    gap: 2,
  },
  appearanceQuickLabel: {
    fontSize: 8,
    lineHeight: 11,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  appearanceQuickValue: {
    fontSize: 11,
    lineHeight: 16,
    fontWeight: '700',
  },
  actionRow: {
    flexDirection: 'row',
    gap: Spacing.two,
    flexWrap: 'wrap',
  },
  actionButton: {
    flex: 1,
    minWidth: 96,
    minHeight: 48,
    borderRadius: 4,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: Spacing.two,
    gap: 2,
  },
  actionButtonPrimary: {},
  actionButtonWorkspace: {
    flex: 2.2,
    minWidth: 220,
    borderWidth: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
  },
  legacyIdeaCard: {
    borderWidth: 1,
    borderRadius: 14,
    padding: Spacing.three,
    gap: Spacing.two,
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
  },
  legacyIdeaCopy: {
    flex: 1,
    minWidth: 220,
    gap: 4,
  },
  legacyIdeaEyebrow: {
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.8,
  },
  legacyIdeaTitle: {
    fontSize: 14,
    fontWeight: '700',
  },
  legacyIdeaText: {
    fontSize: 12,
    lineHeight: 18,
  },
  legacyIdeaButton: {
    minHeight: 40,
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: Spacing.three,
    alignItems: 'center',
    justifyContent: 'center',
  },
  legacyIdeaButtonText: {
    fontSize: 12,
    fontWeight: '800',
  },
  addButtonText: { color: '#120c09' },
  primaryActionContent: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.two,
    paddingLeft: Spacing.one,
  },
  primaryActionArrow: {
    width: 30,
    height: 30,
    borderRadius: 15,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(18,12,9,0.1)',
  },
  primaryActionArrowText: {
    color: '#120c09',
    fontSize: 15,
    fontWeight: '800',
  },
  workspaceActionCopy: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  workspaceActionArrow: {
    fontFamily: Fonts.serif,
    fontSize: 22,
    lineHeight: 26,
  },
  card: {
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    position: 'relative',
    minHeight: 196,
  },
  cardInnerBezel: {
    position: 'absolute',
    top: 5,
    right: 5,
    bottom: 5,
    left: 5,
    borderWidth: StyleSheet.hairlineWidth,
    opacity: 0.62,
  },
  cardTelemetry: {
    position: 'absolute',
    left: Spacing.four,
    top: 16,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    opacity: 0.76,
  },
  cardTelemetryText: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 1.1,
  },
  cardRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingLeft: Spacing.four,
    paddingRight: '46%',
    paddingTop: 46,
    paddingBottom: 18,
    gap: Spacing.three,
  },
  cardHit: {
    flex: 1,
    minWidth: 0,
  },
  cardPortraitGhost: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    width: '44%',
    overflow: 'hidden',
    opacity: 0.48,
  },
  cardPortraitGhostImage: {
    width: '100%',
    height: '100%',
  },
  cardPortraitGhostMobile: { width: '40%' },
  cardCopy: {
    gap: 5,
    minWidth: 0,
    flex: 1,
  },
  cardNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    flexWrap: 'wrap',
    borderLeftWidth: 4,
    paddingLeft: 10,
    marginBottom: 2,
  },
  cardName: {
    fontFamily: Fonts.serif,
    fontSize: 30,
    fontWeight: '700',
    letterSpacing: 0.2,
    maxWidth: '100%',
  },
  affiliationChip: {
    maxWidth: '100%',
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: 4,
    paddingHorizontal: 8,
    paddingVertical: 2,
  },
  affiliationChipText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.4,
  },
  cardMeta: {
    fontSize: 14,
    lineHeight: 22,
    paddingLeft: 14,
  },
  cardActions: { position: 'absolute', top: 4, right: 8, flexDirection: 'row', alignItems: 'center', gap: 8 },
  cardMore: { fontSize: 22, fontWeight: '700', lineHeight: 24 },
  cardNameMobile: { fontSize: 25 },
  cardSummary: { fontSize: 14, lineHeight: 22, paddingLeft: 14, marginTop: 2 },
  cardOpen: { fontSize: 12, fontWeight: '700', paddingLeft: 14, marginTop: 6 },
  cardMenuBackdrop: { flex: 1 },
  cardMenu: { position: 'absolute', width: 196, borderWidth: 1, borderRadius: 4, overflow: 'hidden' },
  cardMenuItem: { minHeight: 48, justifyContent: 'center', paddingHorizontal: 18 },
  filingCount: { minWidth: 24, paddingHorizontal: 6, paddingVertical: 2, textAlign: 'center', borderRadius: 12, fontSize: 12, fontWeight: '700' },
  deleteAction: {
    width: DELETE_ACTION_WIDTH,
    alignSelf: 'stretch',
    backgroundColor: DELETE_ACTION_BG,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  deleteActionText: { color: '#fff7f5' },
  pressed: { opacity: 0.75 },
  loadMoreCharacters: { width: '100%', minHeight: 48, borderWidth: 1, borderStyle: 'dashed', alignItems: 'center', justifyContent: 'center', padding: Spacing.three },
});
