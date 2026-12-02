/** Character portrait display, face-crop, and generation prompt helpers. */

import type { PortraitFocus } from './portrait-focus.shared';
import { resolveNovelImageUri } from './novel-images';

/** Resolve a character-owned file/data image for display. Empty means no portrait. */
export function resolvePortraitDisplayUri(
  portraitUri?: string | null,
  _gender?: string | null,
): string {
  return resolveNovelImageUri(portraitUri)?.trim() || '';
}

export type CharacterPortraitAspect = 'portrait' | 'square' | 'landscape';
export type CharacterPrivateShotStyle = 'front-nude' | 'back-nude' | 'intimate-wear';

export type CharacterPortraitPromptInput = {
  name?: string | null;
  gender?: string | null;
  age?: string | null;
  height?: string | null;
  weight?: string | null;
  bodyFat?: string | null;
  measurements?: string | null;
  bodyStats?: string | null;
  clothingStyle?: string | null;
  appearance?: string | null;
  /** Optional personality / temperament summary used by AI prompt polishing for gaze & mood. */
  personality?: string | null;
  /** Optional world era/setting hint used only by AI prompt polishing. */
  worldEra?: string | null;
};

export type CharacterPortraitShootInput = {
  outfit?: string | null;
  action?: string | null;
  /** Optional free-form mood/scene direction for AI prompt polishing (never blindly concatenated). */
  brief?: string | null;
  /** Currently selected target image model id (e.g. qwen-image-2.1, moss-image) for lighting/style tuning. */
  targetImageModel?: string | null;
  aspect?: CharacterPortraitAspect;
  /** True when any reference image is attached to this generation. */
  hasReference?: boolean;
  /** True when generating a public portrait using a private (possibly nude) reference. */
  referenceIsPrivate?: boolean;
  /** True when generating a private photo using a public (clothed) reference. */
  referenceIsPublic?: boolean;
  /** Optional legacy framing & clothing state for private photo generation. */
  privateShotStyle?: CharacterPrivateShotStyle;
};

/** Stable private-body facts from dossierV2.private, used only by private photos. */
export type CharacterPrivatePortraitBody = {
  variant?: 'male' | 'female';
  penis?: string | null;
  testiclesAndPubicHair?: string | null;
  breastsAndBody?: string | null;
  vulva?: string | null;
  vagina?: string | null;
  anus?: string | null;
  intimateBody?: string | null;
};

export type CharacterPrivatePortraitPromptInput = CharacterPortraitPromptInput & {
  privateBody?: CharacterPrivatePortraitBody | null;
};

export type FaceCropBox = {
  x: number;
  y: number;
  width: number;
  height: number;
};

const DEFAULT_PUBLIC_OUTFIT = '简洁得体的日常外出服装（完整穿着上衣、长裤与日常鞋履）';
const DEFAULT_INTIMATE_OUTFIT = '贴身私密居家衣物（简洁内衣或微敞的居家睡衣）';

function stableHash(value: string) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function visualAt(values: string[], hash: number, offset: number) {
  return values[(hash + offset) % values.length];
}

function clamp(value: number, min: number, max: number) {
  return Math.min(max, Math.max(min, value));
}

function compactText(value?: string | null, maxLength = 140) {
  const cleaned = (value ?? '').replace(/\s+/g, ' ').trim().replace(/[。；;，,]+$/, '');
  if (!cleaned) return '';
  if (cleaned.length <= maxLength) return cleaned;
  return cleaned.slice(0, maxLength).replace(/[，,、；;：:\s]+$/, '');
}

/**
 * Extract a camera-visible age description and drop backstory/lore commentary
 * such as "存世三百余年" when a concrete appearance age is present.
 */
export function cleanVisualAge(age?: string | null): string {
  const raw = (age ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';

  // Prefer explicit parenthesized/visual age cues when lore age is supernatural or verbose.
  const parenVisual = raw.match(/[（(]([^）)]*(?:\d+\s*岁|青年|少年|中年|老年|出头|左右|上下)[^）)]*)[）)]/);
  if (parenVisual?.[1]) {
    return parenVisual[1].trim();
  }
  const appearanceCue = raw.match(/(?:外观|外表|看起来|显得|显形约?|形象(?:为|约)?)[：:约为\s]*([^，,；;。]+)/);
  if (appearanceCue?.[1]) {
    return appearanceCue[1].trim();
  }

  const segments = raw
    .split(/[，,；;。]/)
    .map((segment) => segment.trim())
    .filter(Boolean);

  const visualSegment = segments.find(
    (segment) =>
      /(?:\d+\s*岁|^\d+$|出头|左右|青年|成年|中年|少女|少年|熟女|大叔)/.test(segment) &&
      !/(?:存世|实际|故事|死亡|去世|同龄|年前|百年|千年)/.test(segment),
  );
  const chosen = visualSegment ?? segments[0] ?? raw;
  if (/^\d{1,3}$/.test(chosen)) {
    return `${chosen}岁`;
  }
  return compactText(chosen, 24);
}

function normalizeGenderLabel(gender?: string | null, variant?: 'male' | 'female'): string {
  const raw = (gender ?? '').trim();
  if (!raw) {
    if (variant === 'male') return '成年男性';
    if (variant === 'female') return '成年女性';
    return '人物';
  }
  if (/^(?:男|男性|男子|male|man)$/i.test(raw)) return '男性';
  if (/^(?:女|女性|女子|female|woman)$/i.test(raw)) return '女性';
  return raw;
}

function buildSubjectSummary(character: CharacterPortraitPromptInput, variant?: 'male' | 'female') {
  const visualAge = cleanVisualAge(character.age);
  const genderLabel = normalizeGenderLabel(character.gender, variant);
  const base = visualAge ? `一名${visualAge}${genderLabel}` : `一名${genderLabel}`;
  const appearance = compactText(character.appearance, 180);
  return appearance ? `${base}，${appearance}` : base;
}

function buildPhysiqueSummary(character: CharacterPortraitPromptInput) {
  const metrics = [
    character.height?.trim() ? `身高${character.height.trim()}` : '',
    character.weight?.trim() ? `体重${character.weight.trim()}` : '',
    character.bodyFat?.trim() ? `体脂${character.bodyFat.trim()}` : '',
    character.measurements?.trim() ? `三围${character.measurements.trim()}` : '',
  ].filter(Boolean);
  const stats = compactText(character.bodyStats, 110);
  if (!metrics.length && !stats) return '';
  if (metrics.length && stats) return `${metrics.join('、')}，${stats}`;
  return stats || metrics.join('、');
}

function splitClauses(text?: string | null) {
  return (text ?? '')
    .split(/[。；;！!？?\n]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Pick everyday outerwear from clothingStyle and filter out underwear/sleepwear details. */
function extractPublicEverydayOutfit(clothingStyle?: string | null): string {
  const clauses = splitClauses(clothingStyle);
  if (!clauses.length) return '';
  const publicClauses = clauses
    .flatMap((clause) => clause.split(/[，,]/).map((item) => item.trim()).filter(Boolean))
    .filter((item) => !/(?:内裤|内衣|文胸|胸罩|底裤|贴身衣物|睡衣|睡眠|裸睡|情趣|丝袜|袜子偏好)/.test(item));
  return compactText(publicClauses.join('，'), 95);
}

/** Pick intimate/home wear clues from clothingStyle when user leaves shoot.outfit blank. */
function extractIntimateWearOutfit(clothingStyle?: string | null): string {
  const clauses = splitClauses(clothingStyle)
    .flatMap((clause) => clause.split(/[，,]/).map((item) => item.trim()).filter(Boolean))
    .filter((item) => /(?:内裤|内衣|文胸|胸罩|底裤|贴身|睡衣|居家|浴袍|背心|短裤|丝袜|袜)/.test(item));
  return compactText(clauses.join('，'), 80);
}

/** Remove non-visual attributes (scent, internal-only health/sensitivity notes) from private fields. */
function sanitizeVisualPrivateText(value?: string | null): string {
  const raw = (value ?? '').trim();
  if (!raw) return '';
  const parts = raw
    .split(/[，,；;。]/)
    .map((part) => part.trim())
    .filter(Boolean)
    .filter(
      (part) =>
        !/(?:体味|气味|香味|味道|敏感度|敏感区域|健康状况|健康良好|^健康$|无异常|无疾病|紧致度|分泌物)/.test(part),
    );
  return compactText(parts.join('，'), 95);
}

export function privateVisibleBodySummary(
  body: CharacterPrivatePortraitBody | null | undefined,
  shotStyle: CharacterPrivateShotStyle = 'front-nude',
): string {
  if (!body) return '';
  const isFemale = body.variant === 'female';
  let candidates: [string, string | null | undefined][];

  if (shotStyle === 'back-nude') {
    candidates = [['臀部与会阴背面外观', body.anus]];
  } else if (shotStyle === 'intimate-wear') {
    candidates = isFemale
      ? [['上半身与身形', body.breastsAndBody]]
      : [['胸腹与体毛', body.intimateBody]];
  } else {
    // front-nude: include only front-visible anatomical traits; exclude anus & internal vagina.
    candidates = isFemale
      ? [
          ['胸部与身体', body.breastsAndBody],
          ['外阴与阴毛', body.vulva],
        ]
      : [
          ['胸腹与体毛', body.intimateBody],
          ['阴茎', body.penis],
          ['阴囊与阴毛', body.testiclesAndPubicHair],
        ];
  }

  return candidates
    .map(([label, value]) => [label, sanitizeVisualPrivateText(value)] as const)
    .filter(([, value]) => Boolean(value))
    .map(([label, value]) => `${label}：${value}`)
    .join('；');
}

function aspectLabel(aspect: CharacterPortraitAspect, fullBody: boolean) {
  if (aspect === 'square') return fullBody ? '方形构图全身' : '方形构图单人';
  if (aspect === 'landscape') return fullBody ? '横幅环境全身' : '横幅单人';
  return fullBody ? '竖幅全身' : '竖幅单人';
}

/**
 * Compute a head-and-neck pixel crop box from an identity reference image.
 * Cuts off the torso below the neck so neither everyday clothing (public -> private)
 * nor nudity (private -> public) leaks from the reference pixels.
 */
export function computeFaceCropBox(
  sourceWidth: number,
  sourceHeight: number,
  focus?: PortraitFocus | { eyeX: number; eyeY: number } | null,
): FaceCropBox {
  const safeW = Math.max(1, Math.round(sourceWidth));
  const safeH = Math.max(1, Math.round(sourceHeight));
  const eyeX = clamp(focus?.eyeX ?? 0.5, 0.15, 0.85);
  const eyeY = clamp(focus?.eyeY ?? 0.2, 0.08, 0.65);

  // Apparent head size naturally scales with how far down the eyes sit in the frame.
  const headScale = clamp(eyeY, 0.12, 0.36);
  const minHeight = Math.min(safeH, Math.max(64, Math.round(safeH * 0.2)));
  const maxHeight = Math.min(safeH, Math.max(minHeight, Math.round(safeH * 0.52)));

  let top = Math.max(0, Math.round((eyeY - headScale * 0.72) * safeH));
  let bottom = Math.min(safeH, Math.round((eyeY + headScale * 0.66) * safeH));
  let cropH = bottom - top;

  if (cropH < minHeight) {
    const deficit = minHeight - cropH;
    top = Math.max(0, top - Math.round(deficit * 0.55));
    bottom = Math.min(safeH, top + minHeight);
    top = Math.max(0, bottom - minHeight);
    cropH = bottom - top;
  } else if (cropH > maxHeight) {
    cropH = maxHeight;
    bottom = Math.min(safeH, top + cropH);
    top = Math.max(0, bottom - cropH);
  }

  const cropW = clamp(Math.round(cropH * 0.92), Math.min(safeW, 64), safeW);
  const x = clamp(Math.round(eyeX * safeW - cropW / 2), 0, Math.max(0, safeW - cropW));
  const y = clamp(top, 0, Math.max(0, safeH - cropH));

  return { x, y, width: cropW, height: cropH };
}

/** Build a concise, photography-first public portrait prompt from the character draft. */
export function buildCharacterPortraitPrompt(
  character: CharacterPortraitPromptInput,
  shoot?: CharacterPortraitShootInput,
  variation = 0,
) {
  const aspect = shoot?.aspect ?? 'portrait';
  const explicitOutfit = shoot?.outfit?.trim();
  const everydayOutfit = explicitOutfit || extractPublicEverydayOutfit(character.clothingStyle) || DEFAULT_PUBLIC_OUTFIT;
  const action = shoot?.action?.trim() || '自然站立面对镜头，双臂自然垂放，神情平和自然';
  const subject = buildSubjectSummary(character);
  const physique = buildPhysiqueSummary(character);

  const hash = stableHash([
    character.name,
    character.gender,
    character.age,
    character.height,
    character.weight,
    character.bodyFat,
    character.appearance,
    variation,
  ].join('|'));

  const composition = aspect === 'landscape'
    ? visualAt([
        '平视环境全身构图，人物略偏画面一侧，从头顶到鞋尖完整入画，留出真实生活街景或室内空间',
        '正常焦段横幅全身构图，人物比例自然，头顶与脚下保留恰当留白，背景简洁真实',
      ], hash, variation * 7)
    : visualAt([
        '平视全身构图，人物从头顶到鞋尖完整入画，头顶与脚下留有自然余量，正常焦段与可信透视',
        '略微偏离画面中心的自然全身构图，头、手、腿和鞋完整可见，背景为安静普通的真实日常环境',
        '稍宽的环境全身构图，身体比例准确，周围保留少量克制的真实生活细节',
      ], hash, variation * 7);

  const lighting = visualAt([
    '柔和阴天自然光，曝光克制，暗部保留真实纹理与轻微胶片颗粒',
    '傍晚自然环境光，真实白平衡与现场色温，不做夸张电影调色',
    '室内自然窗光与普通顶灯混合照明，面部光线清晰自然、不过度均匀',
  ], hash, variation * 11 + 3);

  const referenceOverride = shoot?.referenceIsPrivate
    ? '重要覆盖：仅沿用参考图人物的同一张脸与五官特征，彻底忽略参考图的无衣着状态、身体姿态与室内背景；本图必须全身完整穿好上述日常外出服装，着装严实得体，严禁任何裸露或未穿衣状态。'
    : '';

  return [
    `一张未经精修的${aspectLabel(aspect, true)}真人摄影照片。`,
    `画面主体：${subject}${physique ? `；体格为${physique}` : ''}。`,
    `穿着与姿态：全身完整穿着${everydayOutfit}；${action}。`,
    referenceOverride,
    `构图与光线：${composition}；${lighting}。`,
    '摄影质感：普通相机真实拍摄，自然肤质、真实发丝与衣料褶皱，避免过度磨皮、网红妆造和刻意摆拍；仅单人入画，无文字、无水印、无 logo、无边框。',
  ]
    .filter(Boolean)
    .join('\n');
}

/**
 * Build a concise, perspective-aware private-photo prompt from authored private body fields.
 * Never embeds duplicate reference-image rules (appended once by image-generation.ts when attached).
 */
export function buildCharacterPrivatePortraitPrompt(
  character: CharacterPrivatePortraitPromptInput,
  shoot?: CharacterPortraitShootInput,
  variation = 0,
) {
  const aspect = shoot?.aspect ?? 'portrait';
  const shotStyle = shoot?.privateShotStyle ?? 'front-nude';
  const subject = buildSubjectSummary(character, character.privateBody?.variant);
  const physique = buildPhysiqueSummary(character);
  const visiblePrivateBody = privateVisibleBodySummary(character.privateBody, shotStyle);

  const hash = stableHash([
    'private-photo',
    shotStyle,
    character.name,
    character.gender,
    character.age,
    character.height,
    character.weight,
    character.bodyFat,
    character.appearance,
    variation,
  ].join('|'));

  const explicitOutfit = shoot?.outfit?.trim();
  const explicitAction = shoot?.action?.trim();

  let stateAndPose: string;
  let framing: string;
  if (shotStyle === 'back-nude') {
    stateAndPose = [
      explicitOutfit ? `着装状态：${explicitOutfit}` : '完全赤身裸体，不穿任何衣物与鞋袜（完全移除参考图中的原有服装与配饰）',
      explicitAction || '背对或侧后方微回眸自然站立，展示肩背、腰臀与双腿线条，面部侧影清晰可辨',
    ].join('；');
    framing = '单人背面或侧后全身私密纪实构图，头顶至小腿或双脚自然入画，背景为真实的私密卧室或浴室空间';
  } else if (shotStyle === 'intimate-wear') {
    const wear = explicitOutfit || extractIntimateWearOutfit(character.clothingStyle) || DEFAULT_INTIMATE_OUTFIT;
    stateAndPose = [
      `仅穿着${wear}（完全移除参考图中的外出服装与旧背景）`,
      explicitAction || '在私人卧室或窗边自然站立或倚靠，神情松弛私密，姿态自然不做作',
    ].join('；');
    framing = '单人中全身私密生活摄影构图，重点展现人物神态、体态线条与贴身衣物层次，背景为真实私密居家空间';
  } else {
    const sensualPoses = [
      '半倚在微乱的深色亚麻床沿，肩颈微倾、腰背自然舒展，一只手轻撑床单、另一手虚搭锁骨或腰侧，微抬下颌直视镜头，眼神慵懒而带有克制的侵略感与暧昧张力',
      '斜靠在夜色落地窗旁的阴影里，身体微侧扭转展现肩背、腰线与腿部起伏，指尖轻撩半干发丝，唇线微启，回眸看向镜头，呼吸感与情绪拉扯强烈',
      '浴后坐在柔软床榻边缘，微湿发梢贴在颈侧，肩胛与锁骨泛着温润微光，身体微向前倾拉近镜头距离，神情松弛而危险，充满私密亲近感',
      '慵懒半卧在暖光洒落的床褥间，松散滑落的薄毯或睡袍一角只虚掩腿侧，肌肤与织物形成细腻反差，视线穿过肩头定格镜头，张力十足',
    ];
    const sensualFramings = [
      '电影感近距离紧构图全身人像，35mm 贴身机位，人物从头顶至双脚/脚踝撑满画面约 85%–90% 高度，略带俯仰视角打破呆板平视，浅景深虚化杂乱背景',
      '斜角三分法近距离紧构图全身私密画面，镜头贴近人物营造呼吸感与亲密张力，全身线条完整入画且几乎不留多余远景空白',
      '非对称电影感竖幅近距离全身构图，人物撑满竖幅主视野，强调用光与肢体线条引导视线流经眉眼、锁骨、腰腹与双腿轮廓',
    ];
    stateAndPose = [
      explicitOutfit ? `着装状态：${explicitOutfit}` : '赤身裸体（或仅搭一角半滑落的松散薄布/睡袍作质感衬托），彻底摆脱日常外出服装与拘谨感',
      explicitAction || visualAt(sensualPoses, hash, variation * 5 + 1),
    ].join('；');
    framing = visualAt(sensualFramings, hash, variation * 7 + 2);
  }

  const lighting = visualAt([
    '昏暗卧室里一盏暖黄床头灯的侧逆光，勾勒肩颈、锁骨与腰臀边缘高光，暗部深邃柔和，肌肤微光与毛孔清晰真实',
    '黄昏或午后透过百叶窗斜切进室内的暖金光影，光斑落在皮肤起伏与凌乱床单上，明暗反差充满暧昧张力',
    '深夜微冷月光与室内暖色暗灯交织的电影感双色光，冷暖过渡勾勒身体立体曲线，轻微 35mm 胶片颗粒',
    '浴后蒸汽微散的柔和顶侧暖光，发梢与肩背带淡淡水汽光泽，浅景深营造极具亲密感的私人空间氛围',
  ], hash, variation * 11 + 3);

  const referenceOverride = shoot?.referenceIsPublic
    ? '重要覆盖：仅沿用参考图人物的同一张脸、骨相与五官特征，彻底打破并丢弃参考图中的站姿、平视构图、外出服装与原背景，完全按本提示词重新设计极具性张力的私密姿态、机位角度与暗调氛围光影。'
    : '';

  return [
    `一张未经精修的${aspectLabel(aspect, shotStyle !== 'intimate-wear')}真人私密生活摄影照片。`,
    `画面主体：${subject}${physique ? `；体格为${physique}` : ''}。`,
    `状态与姿态：${stateAndPose}。`,
    visiblePrivateBody ? `当前视角可见身体细节：${visiblePrivateBody}（按上述描述如实自然呈现，不回避也不额外夸大）。` : '',
    referenceOverride,
    `构图与光线：${framing}；${lighting}。`,
    '摄影质感：普通相机真实拍摄，自然皮肤纹理与真实解剖比例，避免塑料皮肤、过度磨皮、畸形肢体和刻意摆拍；仅单人入画，无文字、无水印、无 logo、无边框。',
  ]
    .filter(Boolean)
    .join('\n');
}
