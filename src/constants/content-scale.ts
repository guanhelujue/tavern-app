export type ContentScalePreset = 'clean' | 'suggestive' | 'adult' | 'explicit';

export const DEFAULT_CONTENT_SCALE_PRESET: ContentScalePreset = 'adult';

export function normalizeContentScalePreset(value: unknown): ContentScalePreset {
  if (
    value === 'clean' ||
    value === 'suggestive' ||
    value === 'adult' ||
    value === 'explicit'
  ) {
    return value;
  }
  return DEFAULT_CONTENT_SCALE_PRESET;
}

/** Field-specific authoring rules for the current dossier schema. */
export const DEFAULT_NSFW_CHARACTER_CREATE_PROMPT = `【角色私密档案 · V2 专用规则】
本段只用于 dossierV2.private 的结构化补全，与写作 MOD 无关。采用下方对应性别的档案结构，保留已有非空字段。

字段分工：
- male：penis、testiclesAndPubicHair、anus、intimateBody 分别记录对应部位的稳定生理特征与日常护理信息，避免同一事实反复写入多个字段。
- female：breastsAndBody、vulva、vagina、anus 分别记录对应部位的稳定生理特征与日常护理信息，避免混入公开外貌或衣着描述。
- sexualResponse：仅整理已有设定中的稳定身体反应与敏感特征。
- intimacyProfile：整理已有设定中的关系经验、个人偏好、习惯和亲密倾向，须与性格、背景及关系设定一致。

一致性要求：
1. 用户明确设定与当前草稿优先；描述和数值不得与人物身体数据、生活经历或世界规则冲突，不套用统一人物模板。
2. 只填写下方结构定义的字段，不再生成旧版 privacy / playerPrivacy 或已经移除的字段。
3. 记录稳定档案信息，不生成正在发生的场景、临时情绪、图片地址或无依据的精确数据。
4. aiSummary.privateFacts 仅从最终私密档案提取简短事实；不得创造档案中不存在的信息。
5. 输出前逐项核对字段名称、性别分支与已有值；图片任务仍须遵守 observed / inferred 证据规则。`;

/** Create-AI only: privacy-slot guidance, never chat writing norms. */
export function buildNsfwCharacterCreatePrompt(nsfwEnabled: boolean): string {
  if (!nsfwEnabled) {
    return '';
  }
  return DEFAULT_NSFW_CHARACTER_CREATE_PROMPT;
}
