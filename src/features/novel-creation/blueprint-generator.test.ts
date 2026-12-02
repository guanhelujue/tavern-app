import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestCompletionWithUsage } from '../../services/llm';
import type { ApiSettings } from '../../types/tavern';
import { buildBlueprintSystemPrompt, generateBlueprintProposals, normalizeBlueprintProposals, splitRawMainlines } from './blueprint-generator';

vi.mock('../../services/llm', () => ({ requestCompletionWithUsage: vi.fn() }));
const apiSettings: ApiSettings = {
  baseUrl: 'https://example.invalid', apiKey: 'test-key', model: 'selected-creation-model',
  temperature: 0.2, maxTokens: 4000, contextWindowMessages: 20,
  streamingEnabled: true, thinkingDisabled: false, requestTimeoutMs: 30000, requestRetryCount: 0,
  debugPromptInspectorEnabled: false, replyLengthPreset: 'normal', continuationOnTruncation: false,
};
const request = vi.mocked(requestCompletionWithUsage);
const generate = () => generateBlueprintProposals({ apiSettings, seed: '主角寻找失散的亲人', maxTokens: 4000 });
beforeEach(() => { request.mockReset(); });

describe('mainline proposals', () => {
  it('accepts a short mainline without inventing other planning fields', () => {
    const [proposal] = normalizeBlueprintProposals({ mainlines: [' 主角寻找失散的亲人。 '] });
    expect(proposal.premise).toBe('主角寻找失散的亲人。');
    expect(proposal).toMatchObject({ title: '', setting: '', protagonist: { identity: '', desire: '', obstacle: '' }, longForm: { engine: '', arcs: [], openThreads: [] } });
  });

  it('organizes an existing outline without forcing new plot or expansion', () => {
    const prompt = buildBlueprintSystemPrompt();
    expect(prompt).toContain('主线就是全书的主体大纲');
    expect(prompt).toContain('只返回 1 份');
    expect(prompt).toContain('信息已经足够时允许保持简短');
    expect(prompt).toContain('不强制新增贯穿目标');
    expect(prompt).toContain('不规定扩写字数');
    expect(prompt).toContain('不按卷逐段扩写');
    expect(prompt).toContain('原有卷数与事件顺序');
    expect(prompt).toContain('严格围绕作者');
    expect(prompt).toContain('"mainlines"');
    expect(prompt).not.toContain('longForm');
    expect(prompt).not.toContain('80–200');
    expect(prompt).not.toContain('20 万字');
  });

  it('passes the complete author input and preserves a single outline with paragraph breaks', async () => {
    const seed = '背景:这是一个修仙世界，由数百个大大小小的宗门共同构成，世界灵气充足。故事是五位天之骄子为主要群像文。故事的反派为千年前被封印在魔渊之下的魔君仇千刃。故事分为三卷，第一卷写少年们的初识与相交。第二卷写魔渊裂隙被邪修打开，少年们通过一系列的事件逐渐揭开千年前的爱恨。第三卷写大决战的悲凉。\n规则:这是修仙的鼎盛时期，修仙等级为练气——筑基——金丹——元婴——化神——合体——渡劫——小乘——大乘';
    const outline = '在宗门林立、灵气充足的修仙鼎盛时期，故事围绕五位天之骄子展开，他们在第一卷相识相交。\n\n第二卷中，邪修打开魔渊裂隙，少年们在一系列事件中逐渐揭开千年前的爱恨，以及被封印的魔君仇千刃的往事。第三卷走向与魔君的决战，以悲凉的基调呈现。';
    request.mockResolvedValue({ content: JSON.stringify({ mainlines: [outline] }) });
    const proposals = await generateBlueprintProposals({ apiSettings, seed, maxTokens: 4000 });
    expect(proposals).toHaveLength(1);
    expect(proposals[0].premise).toBe(outline);
    expect(proposals[0].unparsed).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0].messages).toContainEqual({ role: 'user', content: `作者的想法：${seed}` });
  });

  it('uses the selected model and its settings in one generation request', async () => {
    request.mockResolvedValue({ content: JSON.stringify({ mainlines: ['寻找亲人', '追索亲人留下的线索', '完成与亲人的约定'] }) });
    const proposals = await generate();
    expect(proposals).toHaveLength(3);
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toMatchObject({ apiSettings: { model: 'selected-creation-model', temperature: 0.2, thinkingDisabled: false, streamingEnabled: false }, maxTokens: 4000 });
    expect(request.mock.calls[0][0].responseFormat).toBeUndefined();
  });

  it('continues with fewer valid mainlines without asking the model to fill a quota', async () => {
    request.mockResolvedValue({ content: '{"mainlines":["寻找亲人","找到回家的路"]}' });
    expect(await generate()).toHaveLength(2);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps malformed JSON in three visible raw blocks without a repair request', async () => {
    const content = '{"mainlines":["寻找亲人", "追寻踪迹", "未完成的第三条';
    request.mockResolvedValue({ content });
    const proposals = await generate();
    expect(proposals).toHaveLength(3);
    expect(proposals.every(item => item.unparsed)).toBe(true);
    expect(proposals.map(item => item.premise).join('')).toBe(content);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps all text when JSON is valid but its schema is unexpected', async () => {
    const content = JSON.stringify({ ideas: ['寻找亲人', '寻回故乡', '解开旧案'] });
    request.mockResolvedValue({ content });
    const proposals = await generate();
    expect(proposals.map(item => item.premise).join('')).toBe(content);
    expect(proposals.every(item => item.unparsed)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('does not discard extra or invalid entries in a parsed response', async () => {
    const content = JSON.stringify({ mainlines: ['第一条', null, '第三条', '第四条'] });
    request.mockResolvedValue({ content });
    expect((await generate()).map(item => item.premise).join('')).toBe(content);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('splits plain text at visible option headings', () => {
    const text = '方案一：寻找亲人。\n方案二：追寻线索。\n方案三：履行约定。';
    const blocks = splitRawMainlines(text);
    expect(blocks).toHaveLength(3);
    expect(blocks[1]).toContain('方案二');
    expect(blocks[2]).toContain('方案三');
    expect(blocks.join('')).toBe(text);
  });

  it('preserves unicode and the complete reply when boundaries cannot be recognized', () => {
    const text = '寻找亲人🌊穿越海港🌙回到故乡';
    const blocks = splitRawMainlines(text);
    expect(blocks).toHaveLength(3);
    expect(blocks.join('')).toBe(text);
  });

  it('keeps an introductory sentence with the first option rather than making it an option', () => {
    const text = '三个方向如下：\n方案一：寻找亲人。\n方案二：追寻线索。\n方案三：履行约定。';
    const blocks = splitRawMainlines(text);
    expect(blocks).toHaveLength(3);
    expect(blocks[0]).toContain('方案一');
    expect(blocks[1]).toContain('方案二');
    expect(blocks[2]).toContain('方案三');
    expect(blocks.join('')).toBe(text);
  });

  it('reports an empty response instead of showing empty successful options', async () => {
    request.mockResolvedValue({ content: '  ' });
    await expect(generate()).rejects.toThrow('没有返回主线内容');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('keeps transport errors explicit', async () => {
    request.mockRejectedValue(new Error('unauthorized'));
    await expect(generate()).rejects.toThrow('unauthorized');
    expect(request).toHaveBeenCalledTimes(1);
  });
});
