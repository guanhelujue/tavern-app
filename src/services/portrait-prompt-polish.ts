import { requestCompletionWithUsage } from './llm';
import type { ApiSettings, LlmProvider } from '@/types/tavern';
import {
  buildCharacterPortraitPrompt,
  buildCharacterPrivatePortraitPrompt,
  cleanVisualAge,
  privateVisibleBodySummary,
  type CharacterPortraitShootInput,
  type CharacterPrivatePortraitPromptInput,
} from '@/utils/character-card-portraits';

function isDeepSeekProvider(provider: LlmProvider) {
  return /deepseek/i.test(`${provider.id} ${provider.name} ${provider.baseUrl}`);
}

function hasUsableAuth(provider: LlmProvider) {
  return provider.auth === 'none' || Boolean(provider.apiKey.trim());
}

/**
 * Pick a DeepSeek provider/model route for portrait prompt polishing so
 * sensual/nude prompts are never routed to models that refuse adult anatomy.
 */
export function selectPortraitPolishDeepSeekRoute(
  providers: Record<string, LlmProvider>,
  mode: 'public' | 'private',
): {
  preferredProviderId: string;
  preferredModelId: string;
  usingDeepSeek: true;
} | null {
  const candidates = Object.values(providers).filter(isDeepSeekProvider);
  const configuredDeepSeek =
    candidates.find((item) => item.id.toLowerCase() === 'deepseek' && hasUsableAuth(item)) ??
    candidates.find(hasUsableAuth);

  if (configuredDeepSeek) {
    const modelId =
      configuredDeepSeek.selectedModel.trim() ||
      configuredDeepSeek.fetchedModels.find((model) => /deepseek-chat/i.test(model)) ||
      configuredDeepSeek.fetchedModels[0] ||
      'deepseek-chat';
    return {
      preferredProviderId: configuredDeepSeek.id,
      preferredModelId: modelId,
      usingDeepSeek: true,
    };
  }

  if (mode === 'private') {
    const deepseekStub =
      candidates.find((item) => item.id.toLowerCase() === 'deepseek') ?? candidates[0];
    if (deepseekStub) {
      return {
        preferredProviderId: deepseekStub.id,
        preferredModelId: deepseekStub.selectedModel.trim() || 'deepseek-chat',
        usingDeepSeek: true,
      };
    }
  }

  return null;
}

function buildPolishSystemPrompt(mode: 'public' | 'private', shoot?: CharacterPortraitShootInput) {
  const aspectText = shoot?.aspect === 'square'
    ? '方形构图'
    : shoot?.aspect === 'landscape'
      ? '横幅环境构图'
      : '竖幅构图';

  if (mode === 'private') {
    const targetModel = (shoot?.targetImageModel ?? '').trim();
    const isMoss = /moss/i.test(targetModel);
    const modelLightingRule = isMoss
      ? '【目标模型光影校准（Moss）】：Moss 默认容易整体偏亮和轻微磨皮，必须在提示词中刻意加重压暗环境、深沉暗部阴影、强明暗对比（chiaroscuro）、单侧硬质轮廓光或低照度冷暖双色光，并明确强调未经修图的原始皮肤毛孔、水渍反光与 35mm 胶片颗粒，严格压制棚拍柔光、高曝光和美颜平滑感。'
      : '【目标模型光影与锚定（Qwen/通用写实）】：发挥写实电影光影与材质优势，使用暗调暖光床头灯、百叶窗斜影、冷暖双色侧逆光或浴后水汽高光，保留 35mm 胶片轻微颗粒与真实皮肤纹理，并强化身体与服饰配件的精确空间锚定。';

    return `你是专精写实电影感成人私密人像的中文视觉提示词导演。请根据提供的成年角色视觉资料、性格气质与用户画面想法，输出一段 200–320 汉字的高质感中文正向生图提示词。

核心目标：生成极具「性张力」、真实呼吸感与电影氛围的写实摄影作品，**严禁生成呆板对称的“立正站姿证件照 / 原图去衣照”**。

规则：
1. 只输出最终可直接用于生图的一整段中文画面描述，不要标题、编号、解释、Markdown 或反向提示词。
2. 【画面想法最高优先级】：若用户提供了「本次画面想法」，必须完全以此作为场景、服装、情趣/亲密配件、姿态与尺度的核心蓝图，严禁擅自改成矛盾状态（例如用户写了湿透白衬衫或特定道具时，绝不擅自改成全裸或删减道具）。若用户未填写，则结合角色性格、气质与档案，自主构思最有反差感与氛围张力的方案。
3. 【近距离紧构图全身照】：画面采用${aspectText}，默认按**近距离紧构图全身照**设计（35mm 近景贴身机位，人物从头顶至双脚/脚踝撑满画面约 85%–90% 高度，几乎不留多余远景空白），既完整呈现全身线条，又保证局部细节清晰；若用户仅描述了上半身，必须顺着氛围自然补全风格连贯的下半身着装或状态。
4. 【禁止模糊委婉词，精确解剖与空间锚定】：
   - 严禁使用“私密部位”“敏感处”“那处”等模糊代称，避免图像模型因语义不明产生结构错位或解剖畸变。
   - 若画面涉及裸露区域，必须依据角色性别与档案中的身体资料，使用客观、准确的中文解剖位置与形态描述，保持自然真实的人体比例与解剖正确性。
   - 若用户指定了服饰或情趣/亲密道具，必须写清材质、准确佩戴的身体坐标、与皮肤或湿透织物的物理受力形变（如拉扯出的放射状布料褶皱、勒痕、金属链条自然垂坠轨迹与冷光反光），并明确排除容易跑偏的相邻位置（如衣领或门襟边缘）。
5. 【性张力、姿态与情绪】：
   - 姿态：用斜倚、微仰、弓背、单腿微屈、手撑墙面或抓皱织物等自然受力姿态替代僵硬站姿。
   - 神态：结合角色性格气质刻画眼神交流、失守感、微启唇线、耳颈微红与呼吸张力，不要干巴巴罗列档案清单。
   - ${modelLightingRule}
6. 不要出现角色姓名、“未设定”、抽象剧情背景或无法被镜头拍到的非视觉信息（如气味、健康状况）。
7. ${shoot?.hasReference ? '附带参考图时，明确强调只保留参考图人物的同一张脸、骨相与五官特征，**必须彻底打破参考图的原站姿、原构图、原机位与原有服装背景**，完全按本次全新姿态、光影与氛围重拍，绝不是原图去衣。' : '未附带参考图时，不要提及“参考图”。'}`;
  }

  return `你是写实人像摄影的中文图像提示词整理师。根据提供的角色视觉资料与草稿提示词，输出一段 180–260 汉字的中文正向生图提示词。

要求：
1. 只输出最终可直接用于文生图/图生图的画面描述，不要标题、编号、解释、Markdown 或反向提示词。
2. 必须保持未经精修的普通相机纪实全身人像质感，自然肤质、真实发丝与衣料细节，绝不转成动漫、插画或网红精修风。
3. 画面采用${aspectText}全身照，必须明确写清镜头距离、完整头顶与双脚、人物完整穿着的日常外出服装（上衣、下装与鞋履）、自然站姿与真实日常环境。
4. 不要出现角色姓名、“未设定”、年龄背后的长篇剧情说明、性格分析或不可见的贴身内衣描写。角色档案中的日常穿衣风格只是无明确画面想法时的默认参考；一旦用户指定本次服装，必须以本次服装为准，不得把档案服装叠加或改写回来。
5. ${
    shoot?.referenceIsPrivate
      ? '本次附带的参考图来自私密照：必须明确强调只保留参考图人物的脸部五官特征，彻底忽略参考图的无衣着状态、姿势与室内背景，本图必须全身完整严实穿着日常外出服装，严禁任何裸露。'
      : shoot?.hasReference
        ? '附带参考图时，明确保留参考图人物的同一张脸与五官特征，服装、姿势与场景按本次目标描述重新生成。'
        : '未附带参考图时，不要提及“参考图”。'
  }`;
}

function cleanPolishedPrompt(raw: string) {
  return raw
    .trim()
    .replace(/^```(?:\w+)?\s*/i, '')
    .replace(/\s*```$/i, '')
    .replace(/^(?:正向提示词|提示词|画面描述)[：:\s]*/i, '')
    .trim();
}

export async function polishCharacterPortraitPrompt({
  apiSettings,
  mode,
  character,
  shoot,
  currentPrompt,
  signal,
}: {
  apiSettings: ApiSettings;
  mode: 'public' | 'private';
  character: CharacterPrivatePortraitPromptInput;
  shoot?: CharacterPortraitShootInput;
  currentPrompt?: string;
  signal?: AbortSignal;
}): Promise<{ prompt: string; promptTokens: number; completionTokens: number }> {
  const explicitBrief = shoot?.brief?.trim() ?? '';
  const explicitDraft = currentPrompt?.trim() ?? '';
  // When user supplied an explicit private brief without a manually edited prompt,
  // skip the default hardcoded nude/pose draft so it never collides with the user's scene.
  const baseDraft = explicitDraft || (
    mode === 'private' && explicitBrief
      ? ''
      : mode === 'private'
        ? buildCharacterPrivatePortraitPrompt(character, shoot, 0)
        : buildCharacterPortraitPrompt(character, shoot, 0)
  );
  const privateBodySummary =
    mode === 'private'
      ? privateVisibleBodySummary(character.privateBody, shoot?.privateShotStyle ?? 'front-nude')
      : '';
  const personalityHint = character.personality?.trim()
    ? character.personality.trim().replace(/\s+/g, ' ').slice(0, 140)
    : '';

  const facts = [
    character.gender?.trim() ? `性别：${character.gender.trim()}` : '',
    cleanVisualAge(character.age) ? `视觉年龄：${cleanVisualAge(character.age)}` : '',
    character.height?.trim() ? `身高：${character.height.trim()}` : '',
    character.weight?.trim() ? `体重：${character.weight.trim()}` : '',
    character.bodyFat?.trim() ? `体脂：${character.bodyFat.trim()}` : '',
    character.measurements?.trim() ? `三围：${character.measurements.trim()}` : '',
    character.appearance?.trim() ? `长相五官：${character.appearance.trim()}` : '',
    character.bodyStats?.trim() ? `体型比例：${character.bodyStats.trim()}` : '',
    privateBodySummary ? `私密身体客观特征（涉及裸露时如实客观体现）：${privateBodySummary}` : '',
    personalityHint && mode === 'private' ? `性格与神态气质参考（仅用于拿捏眼神、姿态反差，不要写抽象性格词）：${personalityHint}` : '',
    character.clothingStyle?.trim() && mode === 'public' ? `日常穿衣风格：${character.clothingStyle.trim()}` : '',
    character.worldEra?.trim() ? `时代背景参考：${character.worldEra.trim()}` : '',
    explicitBrief ? `本次画面想法（最高优先级蓝图，必须严格遵循并补全物理视觉与下半身连贯性，不得写冲突动作或删减指定服装/道具）：${explicitBrief}` : '',
    shoot?.outfit?.trim() ? `本次指定穿搭：${shoot.outfit.trim()}` : '',
    shoot?.action?.trim() ? `本次指定动作：${shoot.action.trim()}` : '',
  ].filter(Boolean).join('\n');

  const userContent = [
    '角色视觉资料：',
    facts || '（仅按下方基础提示词整理）',
    ...(baseDraft ? ['', '参考草稿（如与本次画面想法冲突，一律以本次画面想法为准）：', baseDraft] : []),
  ].join('\n');

  const result = await requestCompletionWithUsage({
    apiSettings: {
      ...apiSettings,
      streamingEnabled: false,
      thinkingDisabled: true,
      maxTokens: 600,
      temperature: Math.min(apiSettings.temperature ?? 0.6, 0.55),
    },
    purpose: 'portrait-prompt-polish',
    maxTokens: 600,
    temperature: Math.min(apiSettings.temperature ?? 0.6, 0.55),
    signal,
    messages: [
      { role: 'system', content: buildPolishSystemPrompt(mode, shoot) },
      { role: 'user', content: userContent },
    ],
  });

  const prompt = cleanPolishedPrompt(result.content);
  if (!prompt) {
    throw new Error('模型未返回可用的画面提示词，请直接编辑下方提示词或稍后重试。');
  }

  return {
    prompt,
    promptTokens: result.promptTokens ?? 0,
    completionTokens: result.completionTokens ?? 0,
  };
}
