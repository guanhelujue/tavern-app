import { KeyboardAwareScrollView as ScrollView, KeyboardAwareTextInput as TextInput } from '@/components/ui/KeyboardAwareScrollView';
import { Image } from 'expo-image';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Spacing, type ThemePalette } from '@/constants/theme';
import { preferredImageProvider, resolveImageModelProtocol } from '@/constants/image-models';
import { useTheme } from '@/hooks/use-theme';
import { useImageTask } from '@/hooks/use-image-tasks';
import { KeyboardSafeModal } from '@/components/ui/KeyboardSafeModal';
import { ModelRoutePicker } from '@/components/ModelRoutePicker';
import { buildImageModelRouteCatalog, imageModelDisplayName, resolveImageModelRoute } from '@/utils/image-model-route-catalog';
import { resolveApiSettings, useTavernStore } from '@/store/tavern-store';
import {
  generateImage,
  imageProtocolSupportsReferenceImage,
} from '@/services/image-generation';
import { createImageTaskQueue } from '@/services/image-task-queue';
import {
  polishCharacterPortraitPrompt,
  selectPortraitPolishDeepSeekRoute,
} from '@/services/portrait-prompt-polish';
import { showAppAlert } from '@/utils/app-alert';
import {
  buildCharacterPrivatePortraitPrompt,
  buildCharacterPortraitPrompt,
  resolvePortraitDisplayUri,
  type CharacterPortraitAspect,
  type CharacterPortraitShootInput,
  type CharacterPrivatePortraitPromptInput,
} from '@/utils/character-card-portraits';
import { pickNovelImage } from '@/utils/novel-images';
import { detectPortraitFocus, type PortraitFocus } from '@/utils/portrait-focus';

type CharacterPortraitPickerModalProps = {
  visible: boolean;
  gender?: string | null;
  currentUri?: string | null;
  currentFocus?: PortraitFocus;
  /** Public portrait available as a face reference for private generations. */
  identityReferenceUri?: string | null;
  identityReferenceFocus?: PortraitFocus;
  /** Private portrait available as a face reference for public generations. */
  privateReferenceUri?: string | null;
  privateReferenceFocus?: PortraitFocus;
  portraitPrompt?: string;
  portraitPromptInput?: CharacterPrivatePortraitPromptInput;
  imageTaskKey: string;
  mode?: 'public' | 'private';
  onClose: () => void;
  onSelect: (uri: string | undefined, portraitFocus?: PortraitFocus) => void;
};

type PortraitReferenceSource = 'none' | 'current' | 'alternate';
type PortraitTaskResult = { uri: string; portraitFocus?: PortraitFocus };
const portraitTaskQueue = createImageTaskQueue<PortraitTaskResult>();

function isAbortError(error: unknown) {
  return error instanceof Error && error.name === 'AbortError';
}

export function CharacterPortraitPickerModal(props: CharacterPortraitPickerModalProps) {
  if (!props.visible) return null;
  return <CharacterPortraitPickerModalForm key={props.imageTaskKey} {...props} />;
}

function CharacterPortraitPickerModalForm({
  visible,
  gender,
  currentUri,
  currentFocus,
  identityReferenceUri,
  identityReferenceFocus,
  privateReferenceUri,
  privateReferenceFocus,
  portraitPrompt,
  portraitPromptInput,
  imageTaskKey,
  mode = 'public',
  onClose: onCloseProp,
  onSelect,
}: CharacterPortraitPickerModalProps) {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const insets = useSafeAreaInsets();
  const { height } = useWindowDimensions();
  const imageGenerationSettings = useTavernStore((state) => state.imageGenerationSettings);
  const updateImageGenerationSettings = useTavernStore((state) => state.updateImageGenerationSettings);
  const providers = useTavernStore((state) => state.providers);
  const generationSettings = useTavernStore((state) => state.generationSettings);
  const debugPromptInspectorEnabled = generationSettings.debugPromptInspectorEnabled;
  const initialReferenceUri = (mode === 'private' ? identityReferenceUri : privateReferenceUri)?.trim() || '';
  const initialCurrentUri = currentUri?.trim() || '';
  const initialRefSource: PortraitReferenceSource = mode === 'private'
    ? initialReferenceUri ? 'alternate' : initialCurrentUri ? 'current' : 'none'
    : privateReferenceUri?.trim() ? 'alternate' : initialCurrentUri ? 'current' : 'none';
  const initialShoot: CharacterPortraitShootInput = {
    brief: '',
    aspect: 'portrait',
    hasReference: initialRefSource !== 'none',
    referenceIsPrivate: mode === 'public' && initialRefSource === 'alternate',
    referenceIsPublic: mode === 'private' && initialRefSource === 'alternate',
  };
  const sceneProviderId = mode === 'private'
    ? imageGenerationSettings.privateProviderId
    : imageGenerationSettings.publicProviderId;
  const sceneModelId = mode === 'private'
    ? imageGenerationSettings.privateModelId
    : imageGenerationSettings.publicModelId;
  const initialProvider = (sceneProviderId && imageGenerationSettings.providers[sceneProviderId])
    || preferredImageProvider(imageGenerationSettings);
  const [view, setView] = useState<'album' | 'generate'>(() => (mode === 'private' && initialProvider) || portraitTaskQueue.getTask(imageTaskKey) ? 'generate' : 'album');
  const [picking, setPicking] = useState(false);
  const [generationPrompt, setGenerationPrompt] = useState(() => portraitPromptInput ? (mode === 'private' ? buildCharacterPrivatePortraitPrompt(portraitPromptInput, initialShoot, 0) : buildCharacterPortraitPrompt(portraitPromptInput, initialShoot, 0)) : portraitPrompt?.trim() ?? '');
  const [promptManuallyEdited, setPromptManuallyEdited] = useState(false);
  const [shootBrief, setShootBrief] = useState('');
  const [referenceSource, setReferenceSource] = useState<PortraitReferenceSource>(initialRefSource);
  const [faceCropOnly, setFaceCropOnly] = useState(true);
  const [variation, setVariation] = useState(0);
  const [imageSize, setImageSize] = useState<CharacterPortraitAspect>('portrait');
  const [polishing, setPolishing] = useState(false);
  const [previewExpanded, setPreviewExpanded] = useState(false);
  const portraitTask = useImageTask(portraitTaskQueue, imageTaskKey);
  const generating = portraitTask?.status === 'running';
  const [generationError, setGenerationError] = useState('');
  const [generationProviderId, setGenerationProviderId] = useState(initialProvider?.id ?? '');
  const [generationModelId, setGenerationModelId] = useState(sceneModelId || initialProvider?.modelId || '');
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const sessionControllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    sessionControllerRef.current = controller;
    return () => {
      controller.abort();
      if (sessionControllerRef.current === controller) sessionControllerRef.current = null;
    };
  }, []);

  function discardPortraitTask() {
    portraitTaskQueue.discard(imageTaskKey);
    setPreviewExpanded(false);
    setGenerationError('');
  }

  function handleClose() {
    setModelPickerOpen(false);
    setPreviewExpanded(false);
    onCloseProp();
  }

  const alternateReferenceUri = useMemo(
    () => (mode === 'private' ? identityReferenceUri : privateReferenceUri)?.trim() || '',
    [identityReferenceUri, mode, privateReferenceUri],
  );
  const alternateReferenceFocus = mode === 'private' ? identityReferenceFocus : privateReferenceFocus;

  const referenceOptions = useMemo(() => {
    const currentReference = currentUri?.trim() || '';
    return [
      {
        id: 'current' as const,
        label: mode === 'private' ? '当前私密照片' : '当前公开立绘',
        uri: currentReference,
        focus: currentFocus,
      },
      {
        id: 'alternate' as const,
        label: mode === 'private' ? '公开立绘' : '私密照片',
        uri: alternateReferenceUri,
        focus: alternateReferenceFocus,
      },
    ].filter((option) => Boolean(option.uri));
  }, [alternateReferenceFocus, alternateReferenceUri, currentFocus, currentUri, mode]);

  const activeReferenceOption = useMemo(
    () => referenceOptions.find((item) => item.id === referenceSource),
    [referenceOptions, referenceSource],
  );
  const referenceUri = activeReferenceOption?.uri || '';
  const referenceDisplayUri = useMemo(
    () => (referenceUri ? resolvePortraitDisplayUri(referenceUri, gender) : ''),
    [gender, referenceUri],
  );
  const activeReferenceFocus = activeReferenceOption?.focus;
  const generatedPreviewUri = useMemo(
    () =>
      portraitTask?.status === 'ready' && portraitTask.result?.uri
        ? resolvePortraitDisplayUri(portraitTask.result.uri, gender)
        : '',
    [gender, portraitTask],
  );
  const resolvePolishSettings = useCallback(() => {
    const deepSeekRoute = selectPortraitPolishDeepSeekRoute(providers, mode);
    if (deepSeekRoute) {
      return {
        apiSettings: resolveApiSettings(
          providers,
          {
            ...generationSettings,
            utilityProviderId: '',
            utilityModelId: '',
            taskModelBindings: {},
          },
          {
            preferredProviderId: deepSeekRoute.preferredProviderId,
            preferredModelId: deepSeekRoute.preferredModelId,
            purpose: 'utility',
          },
        ),
        usingDeepSeek: true,
      };
    }
    return {
      apiSettings: resolveApiSettings(providers, generationSettings, {
        task: 'prompt',
        purpose: 'utility',
      }),
      usingDeepSeek: false,
    };
  }, [generationSettings, mode, providers]);

  const polishRoutePreview = useMemo(() => {
    try {
      return resolvePolishSettings();
    } catch {
      return null;
    }
  }, [resolvePolishSettings]);

  const buildShootInput = useCallback(
    (overrides?: Partial<{
      brief: string;
      aspect: CharacterPortraitAspect;
      refSource: PortraitReferenceSource;
    }>): CharacterPortraitShootInput => {
      const nextRef = overrides?.refSource ?? referenceSource;
      const hasRef = nextRef !== 'none' && referenceOptions.some((item) => item.id === nextRef);
      return {
        brief: overrides?.brief ?? shootBrief,
        targetImageModel: generationModelId,
        aspect: overrides?.aspect ?? imageSize,
        hasReference: hasRef,
        referenceIsPrivate: mode === 'public' && hasRef && nextRef === 'alternate',
        referenceIsPublic: mode === 'private' && hasRef && nextRef === 'alternate',
      };
    },
    [generationModelId, imageSize, mode, referenceOptions, referenceSource, shootBrief],
  );

  const composeDefaultPrompt = useCallback(
    (shoot: CharacterPortraitShootInput, nextVariation: number) => {
      if (!portraitPromptInput) return portraitPrompt?.trim() ?? '';
      return mode === 'private'
        ? buildCharacterPrivatePortraitPrompt(portraitPromptInput, shoot, nextVariation)
        : buildCharacterPortraitPrompt(portraitPromptInput, shoot, nextVariation);
    },
    [mode, portraitPrompt, portraitPromptInput],
  );

  function syncPromptIfAuto(overrides?: Partial<{
    brief: string;
    aspect: CharacterPortraitAspect;
    refSource: PortraitReferenceSource;
    nextVariation: number;
    force?: boolean;
  }>) {
    if (promptManuallyEdited && !overrides?.force) return;
    const shoot = buildShootInput(overrides);
    const nextVar = overrides?.nextVariation ?? variation;
    setGenerationPrompt(composeDefaultPrompt(shoot, nextVar));
    if (overrides?.force) setPromptManuallyEdited(false);
  }

  function handleReferenceToggle(target: 'current' | 'alternate') {
    const next: PortraitReferenceSource = referenceSource === target ? 'none' : target;
    setReferenceSource(next);
    // Always default to face-only crop when referencing across public <-> private modes.
    if (next === 'alternate') {
      setFaceCropOnly(true);
    }
    syncPromptIfAuto({ refSource: next });
  }

  function handleImageSizeSelect(nextAspect: CharacterPortraitAspect) {
    setImageSize(nextAspect);
    syncPromptIfAuto({ aspect: nextAspect });
  }

  function handleReshufflePrompt() {
    const nextVariation = variation + 1;
    setVariation(nextVariation);
    syncPromptIfAuto({ nextVariation, force: true });
    setGenerationError('');
  }

  function handleResetPrompt() {
    syncPromptIfAuto({ force: true });
    setGenerationError('');
  }

  async function handlePolishPrompt() {
    if (polishing || generating || !portraitPromptInput) return;
    let resolved: ReturnType<typeof resolvePolishSettings>;
    try {
      resolved = resolvePolishSettings();
    } catch (error) {
      setGenerationError(error instanceof Error ? error.message : '请先在设置中配置可用的文本模型。');
      return;
    }
    const { apiSettings, usingDeepSeek } = resolved;
    if (apiSettings.auth !== 'none' && !apiSettings.apiKey.trim()) {
      setGenerationError(
          usingDeepSeek
            ? '请先在设置中填写画面词整理模型的 API Key，再使用 AI 整理画面词。'
          : '请先在设置中填写文本模型 API Key，再使用 AI 整理画面词。',
      );
      return;
    }
    setPolishing(true);
    setGenerationError('');
    const sessionSignal = sessionControllerRef.current?.signal;
    if (!sessionSignal || sessionSignal.aborted) {
      setPolishing(false);
      return;
    }
    try {
      const shoot = buildShootInput();
      const result = await polishCharacterPortraitPrompt({
        apiSettings,
        mode,
        character: portraitPromptInput,
        shoot,
        currentPrompt: promptManuallyEdited ? generationPrompt : '',
        signal: sessionSignal,
      });
      if (sessionSignal.aborted) return;
      setGenerationPrompt(result.prompt);
      setPromptManuallyEdited(true);
    } catch (error) {
      if (sessionSignal.aborted || isAbortError(error)) return;
      setGenerationError(error instanceof Error ? error.message : 'AI 整理画面词失败，请稍后重试。');
    } finally {
      setPolishing(false);
    }
  }

  async function handlePickAlbum() {
    if (picking) {
      return;
    }
    setPicking(true);
    try {
      const uri = await pickNovelImage('portrait');
      if (uri) {
        const portraitFocus = await detectPortraitFocus(uri, gender);
        onSelect(uri, portraitFocus);
        handleClose();
      }
    } catch (error) {
      showAppAlert(
        '选择失败',
        error instanceof Error ? error.message : '无法选择图片。',
      );
    } finally {
      setPicking(false);
    }
  }

  async function handleGeneratePortrait() {
    if (!generationProviderId) {
      setGenerationError('请先在「设置 → 图像引擎」添加图像连接。');
      return;
    }
    if (generating || portraitTask?.status === 'ready') {
      return;
    }
    if (portraitTask?.status === 'failed') portraitTaskQueue.discard(imageTaskKey);
    let route: ReturnType<typeof resolveImageModelRoute>;
    try {
      route = resolveImageModelRoute(imageGenerationSettings.providers, generationModelId, generationProviderId);
    } catch (error) {
      setGenerationError(error instanceof Error ? error.message : '请先选择可用的图像模型。');
      return;
    }
    const { provider, modelId: model } = route;
    const baseUrl = provider.baseUrl.trim();
    const cleanPrompt = generationPrompt.trim();

    if (provider.auth !== 'none' && !provider.apiKey.trim()) {
      setGenerationError(`请先在「模型连接 → 图像引擎」填写「${provider.name}」的 API Key。`);
      return;
    }
    if (!cleanPrompt) {
      setGenerationError('请先填写人像提示词。');
      return;
    }
    if (referenceUri && !supportsIdentityReference) {
      setGenerationError('当前图像模型不支持通过此接口使用参考图，请切换模型或取消参考图。');
      return;
    }

    const dimensions = imageSize === 'square'
      ? { width: 1024, height: 1024 }
      : imageSize === 'landscape'
        ? { width: 1024, height: 768 }
        : { width: 768, height: 1024 };

    const referenceDirection = !referenceUri
      ? 'default'
      : mode === 'public' && referenceSource === 'alternate'
        ? 'private-to-public'
        : mode === 'private' && referenceSource === 'alternate'
          ? 'public-to-private'
          : 'default';

    const shouldFaceCrop = Boolean(referenceUri && faceCropOnly);

    setGenerationError('');
    try {
      const taskLabel = `${portraitPromptInput?.name?.trim() || '未命名角色'} · ${mode === 'private' ? '私密照片' : '公开立绘'}`;
      portraitTaskQueue.start(imageTaskKey, taskLabel, async (signal, progress) => {
        const result = await generateImage({
          apiSettings: {
            baseUrl,
            apiKey: provider.apiKey,
            protocol: provider.protocol,
            auth: provider.auth,
            providerId: provider.id,
            providerName: provider.name,
            debugPromptInspectorEnabled,
          },
          purpose: 'portrait',
          prompt: cleanPrompt,
          model,
          referenceImageUri: referenceUri || undefined,
          referenceFaceCrop: shouldFaceCrop ? (activeReferenceFocus ?? true) : false,
          referenceDirection,
          ...dimensions,
          signal,
          onProgress: (next) => progress(next.message ?? next.phase),
        });
        const portraitFocus = await detectPortraitFocus(result.uri, gender);
        return { uri: result.uri, portraitFocus };
      });
    } catch (error) {
      setGenerationError(error instanceof Error ? error.message : '图像生成失败，请稍后重试。');
    }
  }

  function useGeneratedPortrait() {
    const result = portraitTask?.status === 'ready' ? portraitTask.result : undefined;
    if (!result) return;
    onSelect(result.uri, result.portraitFocus);
    portraitTaskQueue.discard(imageTaskKey);
    handleClose();
  }

  const selectedImageProvider = generationProviderId
    ? imageGenerationSettings.providers[generationProviderId]
    : undefined;
  const selectedImageProtocol = selectedImageProvider && resolveImageModelProtocol(
    selectedImageProvider.protocol, generationModelId, selectedImageProvider.baseUrl,
  );
  const supportsIdentityReference = imageProtocolSupportsReferenceImage(selectedImageProtocol);
  const isVaeImg2ImgLocalModel =
    selectedImageProtocol === 'comfyui' &&
    (generationModelId === 'z-image' || generationModelId === 'moss-image');
  const supportsFaceCrop = supportsIdentityReference && !isVaeImg2ImgLocalModel && (Platform.OS === 'web' || selectedImageProtocol === 'comfyui');
  const imageModelCatalog = useMemo(() => buildImageModelRouteCatalog(
    imageGenerationSettings.providers, generationProviderId,
  ), [imageGenerationSettings.providers, generationProviderId]);

  return (
    <KeyboardSafeModal visible={visible} onRequestClose={handleClose} scrollable>
      <View style={styles.backdrop}>
        <Pressable style={styles.dismiss} onPress={handleClose} />
        <View
          style={[
            styles.sheet,
            {
              maxHeight: Platform.OS === 'web' ? height * 0.88 : undefined,
              paddingTop: Math.max(insets.top + Spacing.three, Spacing.three),
              paddingBottom: Math.max(insets.bottom, Spacing.three),
            },
          ]}>
          <View style={styles.header}>
            <View style={styles.headerCopy}>
              <Text style={styles.title}>{mode === 'private' ? '私密影像' : '选择立绘'}</Text>
            </View>
            <Pressable onPress={handleClose} hitSlop={8}>
              <Text style={styles.link}>{generating ? '后台运行' : '关闭'}</Text>
            </Pressable>
          </View>

          <View style={styles.viewTabs}>
            <Pressable
              onPress={() => setView('album')}
              style={[styles.viewTab, view === 'album' && styles.viewTabActive]}>
              <Text style={[styles.viewTabText, view === 'album' && styles.viewTabTextActive]}>
                本地图片
              </Text>
            </Pressable>
            <Pressable
              onPress={() => setView('generate')}
              style={[styles.viewTab, view === 'generate' && styles.viewTabActive]}>
              <Text style={[styles.viewTabText, view === 'generate' && styles.viewTabTextActive]}>
                AI 生成
              </Text>
            </Pressable>
          </View>

          {view === 'album' ? (
            <View style={styles.albumPanel}>
              <Pressable
                onPress={() => void handlePickAlbum()}
                disabled={picking}
                style={({ pressed }) => [
                  styles.albumDropzone,
                  (pressed || picking) && { opacity: 0.7 },
                ]}>
                {picking ? (
                  <ActivityIndicator color={theme.primary} />
                ) : (
                  <>
                    <Text style={styles.albumMark}>＋</Text>
                    <Text style={styles.albumTitle}>从设备选择角色图片</Text>
                  </>
                )}
              </Pressable>
            </View>
          ) : (
            <View style={styles.generatePanel}>
              <View style={styles.referenceSection}>
                <View style={styles.shootDirectionHeader}>
                  <Text style={styles.shootDirectionTitle}>脸部参考</Text>
                </View>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.styleChips}>
                  {referenceOptions.map((item) => {
                    const active = referenceSource === item.id;
                    return (
                      <Pressable
                        key={item.id}
                        onPress={() => handleReferenceToggle(item.id)}
                        style={[styles.styleChip, active && styles.styleChipActive]}>
                        <Text style={[styles.styleChipText, active && styles.styleChipTextActive]}>
                          {item.label}
                        </Text>
                      </Pressable>
                    );
                  })}
                  {referenceUri && supportsFaceCrop ? (
                    <Pressable
                      accessibilityRole="checkbox"
                      accessibilityState={{ checked: faceCropOnly }}
                      onPress={() => setFaceCropOnly((current) => !current)}
                      style={[styles.styleChip, faceCropOnly && styles.styleChipActive]}>
                      <Text style={[styles.styleChipText, faceCropOnly && styles.styleChipTextActive]}>
                        {faceCropOnly ? '✓ 仅裁切人脸' : '仅裁切人脸'}
                      </Text>
                    </Pressable>
                  ) : null}
                </ScrollView>
                {referenceUri ? (
                  <View style={styles.identityLockRow}>
                    <Image
                      source={{ uri: referenceDisplayUri || referenceUri }}
                      style={styles.identityThumb}
                      contentFit="cover"
                    />
                    <View style={styles.identityLockCopy}>
                      <Text style={styles.identityLockTitle}>
                        {!supportsIdentityReference
                          ? '当前协议不支持参考图'
                          : supportsFaceCrop && faceCropOnly
                            ? '仅传人脸裁切参考（自动隔绝旧服装/裸露与旧背景）'
                            : '已选择整图参考'}
                      </Text>
                      {isVaeImg2ImgLocalModel ? (
                        <Text style={styles.referenceWarning}>
                          {imageModelDisplayName(generationModelId)} 为全图重绘，跨服装/跨场景保脸请改用 Qwen Image 2.1。
                        </Text>
                      ) : null}
                    </View>
                  </View>
                ) : (
                  <Text style={styles.referenceHint}>无参考图（将直接按下方提示词全新生成）</Text>
                )}
              </View>

              <View style={styles.shootDirection}>
                <View style={styles.shootDirectionHeader}>
                  <Text style={styles.shootDirectionTitle}>画面想法 / 氛围意图（选填）</Text>
                  {polishRoutePreview ? (
                    <Text style={styles.polishModelBadge}>
                      整理引擎：{polishRoutePreview.apiSettings.providerName || '当前模型'} · {polishRoutePreview.apiSettings.model}
                    </Text>
                  ) : null}
                </View>
                <TextInput
                  value={shootBrief}
                  onChangeText={setShootBrief}
                  placeholder={
                    mode === 'private'
                      ? '例如：浴后半倚床沿，眼神慵懒微抬下颌，暖黄床头灯侧逆光（仅作画面词整理参考，不会硬拼进下方提示词）'
                      : '例如：灰色连帽衫站在雨后街角回眸（仅给 AI 整理参考，不会硬拼进下方提示词）'
                  }
                  placeholderTextColor={theme.textMuted}
                  style={[
                    styles.shootInput,
                    {
                      color: theme.text,
                      borderColor: theme.outlineVariant,
                      backgroundColor: theme.surface,
                    },
                  ]}
                />
              </View>

              <View style={styles.promptSection}>
                <View style={styles.promptToolbar}>
                  <Text style={styles.shootDirectionTitle}>画面提示词（最终直出）</Text>
                  <View style={styles.promptToolbarActions}>
                    <Pressable
                      disabled={generating || polishing}
                      onPress={handleReshufflePrompt}
                      style={[styles.miniActionChip, (generating || polishing) && { opacity: 0.5 }]}>
                      <Text style={styles.miniActionText}>换构图光线</Text>
                    </Pressable>
                    {portraitPromptInput ? (
                      <Pressable
                        disabled={generating || polishing}
                        onPress={() => void handlePolishPrompt()}
                        style={[styles.miniActionChip, styles.miniActionChipPrimary, (generating || polishing) && { opacity: 0.5 }]}>
                        <Text style={[styles.miniActionText, styles.miniActionTextPrimary]}>
                          {polishing ? 'AI 整理中…' : 'AI 整理画面词'}
                        </Text>
                      </Pressable>
                    ) : null}
                    {promptManuallyEdited ? (
                      <Pressable
                        disabled={generating || polishing}
                        onPress={handleResetPrompt}
                        style={[styles.miniActionChip, (generating || polishing) && { opacity: 0.5 }]}>
                        <Text style={styles.miniActionText}>重置</Text>
                      </Pressable>
                    ) : null}
                  </View>
                </View>
                <TextInput
                  value={generationPrompt}
                  onChangeText={(text) => {
                    setGenerationPrompt(text);
                    setPromptManuallyEdited(true);
                  }}
                  multiline
                  numberOfLines={8}
                  textAlignVertical="top"
                  placeholder="可编辑生成提示词"
                  placeholderTextColor={theme.textMuted}
                  style={[
                    styles.promptInput,
                    {
                      color: theme.text,
                      borderColor: theme.outlineVariant,
                      backgroundColor: theme.surface,
                    },
                  ]}
                />
              </View>

              <View style={styles.imageSizeSection}>
                <Text style={styles.shootDirectionTitle}>图像模型</Text>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="选择本次图像模型"
                  accessibilityState={{ disabled: generating }}
                  disabled={generating}
                  onPress={() => setModelPickerOpen(true)}
                  style={[styles.providerSelect, { borderColor: theme.outlineVariant, backgroundColor: theme.surface }, generating && { opacity: 0.55 }]}>
                  <View style={styles.providerSelectCopy}>
                    <Text style={styles.providerSelectTitle}>{imageModelDisplayName(generationModelId)}</Text>
                    <Text style={styles.providerSelectHint}>
                      {selectedImageProvider ? `使用接口：${selectedImageProvider.name}` : '在“模型连接 → 图像引擎”中配置接口'}
                    </Text>
                  </View>
                  <Text style={styles.providerSelectArrow}>选择 ›</Text>
                </Pressable>
                <Text style={styles.shootDirectionTitle}>图片尺寸</Text>
                <View style={styles.imageSizeRow}>
                  {[
                    { id: 'portrait' as const, label: '竖图 768×1024' },
                    { id: 'square' as const, label: '方图 1024×1024' },
                    { id: 'landscape' as const, label: '横图 1024×768' },
                  ].map((item) => (
                    <Pressable
                      key={item.id}
                      onPress={() => handleImageSizeSelect(item.id)}
                      style={[styles.imageSizeChip, imageSize === item.id && styles.imageSizeChipActive]}>
                      <Text style={[styles.imageSizeChipText, imageSize === item.id && styles.imageSizeChipTextActive]}>
                        {item.label}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              </View>
              {portraitTask?.progress ? <Text accessibilityLiveRegion="polite" style={styles.generateProgress}>{portraitTask.progress}</Text> : null}
              {portraitTask?.status === 'failed' ? <Text style={styles.generateError}>{portraitTask.error || '图像生成失败，请稍后重试。'}</Text> : null}
              {generationError ? <Text style={styles.generateError}>{generationError}</Text> : null}
              {portraitTask?.status === 'ready' && generatedPreviewUri ? (
                <View style={styles.generatedPreview}>
                  <Pressable onPress={() => setPreviewExpanded(true)}>
                    <Image source={{ uri: generatedPreviewUri }} contentFit="contain" style={styles.generatedPreviewImage} />
                    <Text style={styles.previewTapHint}>点击查看大图</Text>
                  </Pressable>
                  <View style={styles.generatedPreviewActions}>
                    <Pressable onPress={useGeneratedPortrait} style={styles.generatedUseButton}><Text style={styles.generatedUseText}>使用这张图片</Text></Pressable>
                    <Pressable onPress={discardPortraitTask} style={styles.generatedDiscardButton}><Text style={styles.generatedDiscardText}>丢弃</Text></Pressable>
                  </View>
                </View>
              ) : null}
            </View>
          )}

          {view === 'generate' ? (
            <View style={styles.actions}>
              {generating ? (
                <>
                  <View style={styles.backgroundActionRow}>
                    <Pressable
                      onPress={handleClose}
                      style={({ pressed }) => [styles.primaryBtn, styles.backgroundRunBtn, pressed && { opacity: 0.8 }]}>
                      <ActivityIndicator size="small" color={theme.onPrimary} />
                      <Text style={styles.primaryBtnText}>后台生成（先退出）</Text>
                    </Pressable>
                    <Pressable
                      onPress={discardPortraitTask}
                      style={({ pressed }) => [styles.secondaryActionBtn, pressed && { opacity: 0.7 }]}>
                      <Text style={styles.secondaryActionBtnText}>取消</Text>
                    </Pressable>
                  </View>
                  <Text style={styles.backgroundHint}>无需等待看完，退出后任务会继续在后台生成，完成后浮窗提醒</Text>
                </>
              ) : (
                <Pressable
                  onPress={() => void handleGeneratePortrait()}
                  disabled={polishing || portraitTask?.status === 'ready'}
                  style={({ pressed }) => [styles.primaryBtn, (pressed || polishing || portraitTask?.status === 'ready') && { opacity: 0.75 }]}>
                  <Text style={styles.primaryBtnText}>{portraitTask?.status === 'failed' ? '重新生成' : '生成图片'}</Text>
                </Pressable>
              )}
            </View>
          ) : null}
        </View>
      </View>
      <ModelRoutePicker
        visible={modelPickerOpen}
        inline
        title="选择图像模型"
        catalog={imageModelCatalog}
        selectedModelId={generationModelId}
        selectedProviderId={generationProviderId}
        onClose={() => setModelPickerOpen(false)}
        onSelect={(modelId, providerId) => {
          setGenerationModelId(modelId);
          setGenerationProviderId(providerId);
          updateImageGenerationSettings(mode === 'private'
            ? { privateProviderId: providerId, privateModelId: modelId }
            : { publicProviderId: providerId, publicModelId: modelId });
          setGenerationError('');
          setModelPickerOpen(false);
        }}
      />
      {previewExpanded && Boolean(generatedPreviewUri) ? <View style={styles.inlineLightbox}>
        <Pressable style={styles.lightboxBackdrop} onPress={() => setPreviewExpanded(false)}>
          {generatedPreviewUri ? (
            <Image
              source={{ uri: generatedPreviewUri }}
              contentFit="contain"
              style={styles.lightboxImage}
            />
          ) : null}
          <Text style={styles.lightboxHint}>轻触任意处关闭</Text>
        </Pressable>
      </View> : null}
    </KeyboardSafeModal>
  );
}

function createStyles(theme: ThemePalette) {
  return StyleSheet.create({
  backdrop: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: theme.scrim,
  },
  dismiss: {
    flex: 1,
  },
  sheet: {
    backgroundColor: theme.surfaceElevated,
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    paddingTop: Spacing.three,
    gap: Spacing.two,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    paddingHorizontal: Spacing.three,
    gap: Spacing.two,
  },
  headerCopy: {
    flex: 1,
    gap: 4,
  },
  title: {
    fontSize: 17,
    fontWeight: '700',
    color: theme.text,
    letterSpacing: 0.5,
  },
  link: {
    fontSize: 14,
    fontWeight: '600',
    color: theme.primary,
  },
  viewTabs: {
    flexDirection: 'row',
    marginHorizontal: Spacing.three,
    borderBottomWidth: 1,
    borderBottomColor: theme.outlineVariant,
  },
  viewTab: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: 9,
    borderBottomWidth: 2,
    borderBottomColor: 'transparent',
  },
  viewTabActive: {
    borderBottomColor: theme.primary,
  },
  viewTabText: {
    fontSize: 13,
    fontWeight: '700',
    color: theme.textMuted,
  },
  viewTabTextActive: {
    color: theme.primary,
  },
  albumPanel: {
    paddingHorizontal: Spacing.three,
  },
  albumDropzone: {
    minHeight: 220,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    padding: Spacing.four,
    borderWidth: 1,
    borderStyle: 'dashed',
    borderColor: theme.primary,
    borderRadius: 16,
    backgroundColor: theme.surface,
  },
  albumMark: {
    color: theme.primary,
    fontSize: 36,
    fontWeight: '300',
    lineHeight: 40,
  },
  albumTitle: {
    color: theme.text,
    fontSize: 15,
    fontWeight: '800',
  },
  generatePanel: {
    paddingHorizontal: Spacing.three,
    gap: Spacing.two,
  },
  styleChips: {
    gap: 7,
    paddingRight: Spacing.three,
  },
  shootDirection: {
    gap: 7,
  },
  shootDirectionHeader: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    gap: 8,
  },
  shootDirectionTitle: {
    color: theme.text,
    fontSize: 12,
    fontWeight: '800',
  },
  polishModelBadge: {
    color: theme.primary,
    fontSize: 11,
    fontWeight: '700',
  },
  shootInput: {
    minHeight: 42,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 12,
  },
  referenceSection: {
    gap: 9,
  },
  referenceHint: {
    color: theme.textMuted,
    fontSize: 11,
    lineHeight: 16,
  },
  referenceWarning: {
    color: theme.error,
    fontSize: 11,
    lineHeight: 15,
  },
  identityLockRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 10,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    borderRadius: 12,
    backgroundColor: theme.surface,
  },
  identityThumb: {
    width: 42,
    height: 52,
    borderRadius: 8,
    backgroundColor: theme.outlineVariant,
  },
  identityLockCopy: {
    flex: 1,
    gap: 3,
  },
  identityLockTitle: {
    color: theme.text,
    fontSize: 12,
    fontWeight: '800',
  },
  promptSection: {
    gap: 7,
  },
  promptToolbar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: 6,
  },
  promptToolbarActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  miniActionChip: {
    paddingHorizontal: 9,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    backgroundColor: theme.surface,
  },
  miniActionChipPrimary: {
    borderColor: theme.primary,
    backgroundColor: theme.primaryContainer,
  },
  miniActionText: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.textSecondary,
  },
  miniActionTextPrimary: {
    color: theme.primary,
  },
  imageSizeSection: {
    gap: 7,
  },
  providerSelect: {
    minHeight: 54,
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  providerSelectCopy: {
    flex: 1,
    gap: 3,
  },
  providerSelectTitle: {
    color: theme.text,
    fontSize: 13,
    fontWeight: '700',
  },
  providerSelectHint: {
    color: theme.textMuted,
    fontSize: 11,
  },
  providerSelectArrow: {
    color: theme.primary,
    fontSize: 12,
    fontWeight: '700',
  },
  imageSizeRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 7,
  },
  imageSizeChip: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    borderRadius: 999,
    backgroundColor: theme.surface,
  },
  imageSizeChipActive: {
    borderColor: theme.primary,
    backgroundColor: theme.primaryContainer,
  },
  imageSizeChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.textSecondary,
  },
  imageSizeChipTextActive: {
    color: theme.primary,
  },
  styleChip: {
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    borderRadius: 999,
    backgroundColor: theme.surface,
  },
  styleChipActive: {
    borderColor: theme.primary,
    backgroundColor: theme.primaryContainer,
  },
  styleChipText: {
    fontSize: 11,
    fontWeight: '700',
    color: theme.textSecondary,
  },
  styleChipTextActive: {
    color: theme.primary,
  },
  promptInput: {
    minHeight: 190,
    borderWidth: 1,
    borderRadius: 14,
    paddingHorizontal: Spacing.three,
    paddingVertical: Spacing.two,
    fontSize: 13,
    lineHeight: 19,
  },
  generateProgress: {
    fontSize: 12,
    color: theme.primary,
    lineHeight: 17,
  },
  generateError: {
    fontSize: 12,
    color: theme.error,
    lineHeight: 17,
  },
  generatedPreview: {
    gap: Spacing.two,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    borderRadius: 14,
    padding: Spacing.two,
  },
  generatedPreviewImage: {
    width: '100%',
    height: 240,
    borderRadius: 10,
    backgroundColor: theme.surface,
  },
  previewTapHint: {
    marginTop: 4,
    textAlign: 'center',
    fontSize: 11,
    color: theme.textMuted,
  },
  generatedPreviewActions: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  generatedUseButton: {
    flex: 1,
    height: 44,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.primary,
  },
  generatedUseText: {
    color: theme.onPrimary,
    fontSize: 13,
    fontWeight: '700',
  },
  generatedDiscardButton: {
    height: 44,
    minWidth: 80,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: theme.outlineVariant,
  },
  generatedDiscardText: {
    color: theme.textSecondary,
    fontSize: 13,
    fontWeight: '700',
  },
  actions: {
    paddingHorizontal: Spacing.three,
    gap: 6,
  },
  backgroundActionRow: {
    flexDirection: 'row',
    gap: Spacing.two,
  },
  backgroundRunBtn: {
    flex: 1,
    flexDirection: 'row',
    gap: 8,
  },
  secondaryActionBtn: {
    height: 46,
    minWidth: 74,
    paddingHorizontal: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.outlineVariant,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  secondaryActionBtnText: {
    color: theme.textSecondary,
    fontSize: 14,
    fontWeight: '700',
  },
  backgroundHint: {
    color: theme.textMuted,
    fontSize: 11,
    lineHeight: 15,
    textAlign: 'center',
  },
  primaryBtn: {
    height: 46,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: theme.primary,
  },
  primaryBtnText: {
    color: theme.onPrimary,
    fontSize: 15,
    fontWeight: '700',
  },
  lightboxBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0, 0, 0, 0.92)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: Spacing.four,
    gap: Spacing.two,
  },
  inlineLightbox: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    zIndex: 40,
  },
  lightboxImage: {
    width: '100%',
    height: '82%',
  },
  lightboxHint: {
    color: '#D4D4D8',
    fontSize: 12,
  },
  });
}
