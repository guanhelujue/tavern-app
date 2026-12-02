import { describe, expect, it, vi } from 'vitest';

import { requestCompletionWithUsage } from './llm';
import {
  polishCharacterPortraitPrompt,
  selectPortraitPolishDeepSeekRoute,
} from './portrait-prompt-polish';
import { DEFAULT_PROVIDERS } from '../constants/providers';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64' },
  documentDirectory: null,
}));
vi.mock('expo-image-picker', () => ({}));

vi.mock('./llm', () => ({
  requestCompletionWithUsage: vi.fn(),
}));

const apiSettings = {
  providerId: 'test',
  baseUrl: 'https://example.test/v1',
  apiKey: 'secret',
  model: 'test-model',
  temperature: 0.7,
  maxTokens: 2000,
  requestTimeoutMs: 30_000,
  streamingEnabled: false,
} as never;

describe('polishCharacterPortraitPrompt', () => {
  it('polishes a public portrait prompt and instructs strict everyday clothing when referencing a private photo', async () => {
    vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce({
      content: '```text\n提示词：一张未经精修的竖幅全身日常真人摄影照片，身穿浅灰卫衣与黑色长裤。\n```',
      promptTokens: 120,
      completionTokens: 45,
    });

    const result = await polishCharacterPortraitPrompt({
      apiSettings,
      mode: 'public',
      character: {
        name: '周见潮',
        gender: '女',
        age: '32岁',
        appearance: '短黑发，左眉浅疤',
        bodyStats: '身形结实偏瘦',
        clothingStyle: '浅灰卫衣与黑色长裤',
      },
      shoot: {
        hasReference: true,
        referenceIsPrivate: true,
        aspect: 'portrait',
      },
    });

    expect(result.prompt).toBe('一张未经精修的竖幅全身日常真人摄影照片，身穿浅灰卫衣与黑色长裤。');
    const call = vi.mocked(requestCompletionWithUsage).mock.calls[0]?.[0];
    expect(call?.messages[0]?.content).toContain('严禁任何裸露');
    expect(call?.messages[1]?.content).toContain('性别：女');
    expect(call?.messages[1]?.content).toContain('日常穿衣风格：浅灰卫衣与黑色长裤');
  });

  it('guides DeepSeek with tight full-body framing, objective anatomy facts, no conflicting draft when brief is set, and Moss lighting tuning', async () => {
    vi.mocked(requestCompletionWithUsage).mockResolvedValueOnce({
      content: '一张极具电影感与性张力的竖幅近距离紧构图全身私密人像照片。',
      promptTokens: 110,
      completionTokens: 30,
    });

    const result = await polishCharacterPortraitPrompt({
      apiSettings,
      mode: 'private',
      character: {
        name: '沈砚舟',
        gender: '男',
        age: '28岁',
        appearance: '窄眼短黑发',
        personality: '表面克制禁欲，私下极具占有欲',
        clothingStyle: '深灰色夹克与黑色工装裤',
        privateBody: {
          variant: 'male',
          penis: '包皮环切，肤色偏深',
          intimateBody: '胸口有浅色痣',
        },
      },
      shoot: {
        hasReference: true,
        referenceIsPublic: true,
        targetImageModel: 'moss-image',
        brief: '湿透白衬衫贴在身上，衣服外面精准夹着银色金属配件',
      },
    });

    expect(result.prompt).toContain('性张力');
    const call = vi.mocked(requestCompletionWithUsage).mock.calls.at(-1)?.[0];
    expect(call?.messages[0]?.content).toContain('近距离紧构图全身照');
    expect(call?.messages[0]?.content).toContain('严禁使用“私密部位”“敏感处”“那处”等模糊代称');
    expect(call?.messages[0]?.content).toContain('目标模型光影校准（Moss）');
    expect(call?.messages[0]?.content).toContain('彻底打破参考图的原站姿');
    expect(call?.messages[1]?.content).toContain('本次画面想法');
    expect(call?.messages[1]?.content).toContain('湿透白衬衫贴在身上');
    expect(call?.messages[1]?.content).toContain('性格与神态气质参考');
    expect(call?.messages[1]?.content).toContain('私密身体客观特征');
    expect(call?.messages[1]?.content).toContain('胸口有浅色痣');
    expect(call?.messages[1]?.content).not.toContain('日常穿衣风格');
    expect(call?.messages[1]?.content).not.toContain('参考草稿');
  });

  it('always routes portrait prompt polishing to DeepSeek when DeepSeek is configured', () => {
    const providers = {
      ...DEFAULT_PROVIDERS,
      openai: {
        ...DEFAULT_PROVIDERS.openai,
        apiKey: 'sk-openai',
        isActive: true,
      },
      deepseek: {
        ...DEFAULT_PROVIDERS.deepseek,
        apiKey: 'sk-deepseek',
        selectedModel: 'deepseek-chat',
        isActive: false,
      },
    };

    const resolvedPrivate = selectPortraitPolishDeepSeekRoute(providers, 'private');
    expect(resolvedPrivate).toEqual({
      preferredProviderId: 'deepseek',
      preferredModelId: 'deepseek-chat',
      usingDeepSeek: true,
    });

    const resolvedPublic = selectPortraitPolishDeepSeekRoute(providers, 'public');
    expect(resolvedPublic?.preferredProviderId).toBe('deepseek');
    expect(resolvedPublic?.usingDeepSeek).toBe(true);
  });
});
