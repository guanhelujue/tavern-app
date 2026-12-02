import { useEffect, useRef, useState } from 'react';
import { Image } from 'expo-image';
import { ActivityIndicator, Platform, Pressable, StyleSheet, View } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { Radius, Spacing } from '@/constants/theme';
import { useTheme } from '@/hooks/use-theme';
import { comfyRoot, comfyRequestHeaders } from '@/services/comfyui-image-generation';
import { generateImagePreview } from '@/services/image-generation';
import { canAutoStartLocalComfy, ensureLocalComfyReady, isComfyReady } from '@/services/local-comfy-launcher';
import type { ImageProviderConfig } from '@/types/tavern';
import { resolveImageModelProtocol } from '@/utils/image-model-route-catalog';

type Action = 'connect' | 'generate';

export function ImageServiceControl({ provider, debugPromptInspectorEnabled }: {
  provider: ImageProviderConfig;
  debugPromptInspectorEnabled: boolean;
}) {
  const theme = useTheme();
  const pending = useRef<AbortController | null>(null);
  const [testedProvider, setTestedProvider] = useState<ImageProviderConfig>();
  const [lastAction, setAction] = useState<Action | null>(null);
  const [lastPreview, setPreview] = useState<{ uri: string; promptId?: string } | null>(null);
  const [lastMessage, setMessage] = useState('');
  const action = testedProvider === provider ? lastAction : null;
  const preview = testedProvider === provider ? lastPreview : null;
  const message = testedProvider === provider ? lastMessage : '';
  useEffect(() => () => { pending.current?.abort(); pending.current = null; }, [provider]);
  const isComfy = resolveImageModelProtocol(provider.protocol, provider.modelId, provider.baseUrl) === 'comfyui';
  const autoStart = isComfy && Platform.OS === 'web' && canAutoStartLocalComfy(provider.baseUrl);
  const buttonLabel = autoStart ? '检查并启动 ComfyUI' : '测试连接';

  async function run(nextAction: Action) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setTestedProvider(provider);
    setAction(nextAction);
    setPreview(null);
    setMessage('');
    try {
      if (nextAction === 'generate') {
        if (!provider.baseUrl.trim()) throw new Error('请先填写连接地址。');
        if (!provider.modelId.trim()) throw new Error('请先填写模型 ID。');
        if (provider.auth !== 'none' && !provider.apiKey.trim()) throw new Error('请填写此连接的 API Key，或将鉴权方式设为「无需鉴权」。');
        const size = isComfy ? 512 : 1024;
        const result = await generateImagePreview({
          apiSettings: { ...provider, providerId: provider.id, providerName: provider.name, debugPromptInspectorEnabled },
          model: provider.modelId, purpose: 'portrait', width: size, height: size, signal: controller.signal,
          prompt: 'A small red teapot on a wooden table in soft window light, product photograph, no text.',
          onProgress: (progress) => {
            if (pending.current === controller && progress.message) setMessage(progress.message);
          },
        });
        if (pending.current !== controller || controller.signal.aborted) return;
        setPreview({ uri: result.uri, promptId: result.promptId });
        setMessage('');
        return;
      }
      const headers = comfyRequestHeaders(provider);
      if (autoStart) {
        await ensureLocalComfyReady({
          baseUrl: provider.baseUrl, headers, signal: controller.signal,
          onProgress: (progress) => { if (pending.current === controller) setMessage(progress.message ?? '正在启动…'); },
        });
      } else if (!await isComfyReady(comfyRoot(provider.baseUrl), headers, controller.signal)) {
        throw new Error('无法连接 ComfyUI。请检查电脑上的监听地址、端口和防火墙。');
      }
      if (pending.current === controller) setMessage('已连接 ComfyUI。');
    } catch (error) {
      if (pending.current === controller) setMessage(controller.signal.aborted ? '已停止等待。' :
        error instanceof Error ? error.message : '请求失败，请重试。');
    } finally {
      if (pending.current === controller) { pending.current = null; setAction(null); }
    }
  }

  return (
    <View style={styles.container}>
      <View style={styles.actions}>
        {(isComfy ? ['connect', 'generate'] as const : ['generate'] as const).map((item) => {
          const label = item === 'connect' ? buttonLabel : '生成测试图';
          return <Pressable key={item} accessibilityRole="button" accessibilityLabel={label}
            accessibilityState={{ disabled: action !== null, busy: action === item }} disabled={action !== null}
            onPress={() => void run(item)}
            style={({ pressed }) => [styles.button, { backgroundColor: item === 'generate' ? theme.primaryContainer : theme.surface, borderColor: item === 'generate' ? theme.primaryContainer : theme.border }, (pressed || action !== null) && { opacity: 0.65 }]}>
            {action === item && <ActivityIndicator size="small" color={theme.primary} />}
            <ThemedText type="smallBold" themeColor={item === 'generate' ? 'onPrimaryContainer' : 'text'}>{label}</ThemedText>
          </Pressable>;
        })}
        {action ? <Pressable accessibilityRole="button" onPress={() => pending.current?.abort()} style={[styles.button, { borderColor: 'transparent' }]}>
          <ThemedText type="smallBold" themeColor="textMuted">停止等待</ThemedText>
        </Pressable> : null}
      </View>
      {message ? <ThemedText type="small" accessibilityLiveRegion="polite">{message}</ThemedText> : null}
      {preview && <View style={styles.container}>
        <Image source={{ uri: preview.uri }} accessibilityLabel="生成的测试图" accessible
          contentFit="contain" cachePolicy="none" style={styles.preview}
          onError={() => { setPreview(null); setMessage('已收到图像响应，但无法显示。请检查返回的图片数据或下载地址。'); }} />
        {preview.promptId && <ThemedText type="small" selectable themeColor="textMuted">任务编号 {preview.promptId}</ThemedText>}
      </View>}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: Spacing.two },
  actions: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.two },
  preview: { width: '100%', maxWidth: 280, aspectRatio: 1, borderRadius: Radius.medium },
  button: { minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: Radius.medium, paddingHorizontal: Spacing.three, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.two },
});
