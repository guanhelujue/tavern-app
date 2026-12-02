import { describe, expect, it } from 'vitest';
import { applyChapterScheme } from '@/features/outline-workspace/chapter-scheme';
import {
  addSlotAfterAnchor,
  applySlotCandidateDraw,
  drawSlotModuleCandidates,
  ensureSlotAfterAnchor,
  expandSlotModuleCard,
  flattenBlueprintToChapters,
  generateVolumeBlueprint,
  insertModuleIntoSlot,
  removeChapterFromModule,
  removeModuleFromSlot,
  removeSlotFromBlueprint,
  toggleSlotCandidatePin,
  type BlueprintModuleCard,
  type VolumeBlueprint,
} from '@/services/novel-chapter-blueprint';
import type { ApiSettings, Novel } from '@/types/tavern';

const settings: ApiSettings = {
  baseUrl: 'https://example.test',
  apiKey: 'test',
  model: 'test-model',
  temperature: 0.4,
  maxTokens: 6000,
  contextWindowMessages: 20,
  streamingEnabled: false,
  requestTimeoutMs: 1000,
  requestRetryCount: 0,
  debugPromptInspectorEnabled: false,
  replyLengthPreset: 'long',
  continuationOnTruncation: false,
};

const novel = {
  id: 'n1',
  name: '群像问道',
  playerName: '',
  playerPersona: '',
  playerMotive: '',
  cast: [],
  outline: {
    summary: '落魄宗门弟子闯荡仙道，结交天下天骄。',
    updatedAt: '2026-01-01T00:00:00.000Z',
    volumes: [
      {
        id: 'v1',
        title: '山门初启',
        summary: '落魄宗门只有闭关师傅与师兄弟二人，主角溜下山讨酒遇天骄，回山被拎去修炼，五年后参加仙道大会与前五把酒言欢。',
        chapters: [],
      },
    ],
  },
} as unknown as Novel;

function sampleBlueprint(): VolumeBlueprint {
  return {
    title: '第一卷锚点骨架',
    summary: '以讨酒初遇、回山修炼与五年后仙道大会为硬锚点。',
    anchors: [
      { id: 'a1', label: '下山讨酒遇天骄', chapter: { title: '破山门与一坛浊酒', goal: '主角溜下山讨酒偶遇大宗天骄。' } },
      { id: 'a2', label: '回山被拎去修炼', chapter: { title: '师傅出关捉现行', goal: '主角回山被师傅发现并拎去修炼。' } },
      { id: 'a3', label: '仙道大会把酒言欢', chapter: { title: '前五共饮', goal: '仙道大会尘埃落定，前五把酒言欢。', sceneEnd: true } },
    ],
    slots: [
      { id: 's1', afterAnchorId: 'a2', title: '五年修炼与历练留白', hint: '可补充宗门绝学、师弟成长或提前结识其他天骄。', insertedModules: [] },
    ],
  };
}

describe('novel-chapter-blueprint', () => {
  it('extracts must-happen anchors only (empty slots) and allows adding multiple manual slots per gap', async () => {
    let sentPrompt = '';
    const result = await generateVolumeBlueprint({
      novel,
      outline: novel.outline!,
      volumeId: 'v1',
      wordsPerChapter: 5000,
      instruction: '保留群像氛围，大事件拆成起止锚点',
      apiSettings: settings,
      requestCompletion: async ({ messages }) => {
        sentPrompt = messages[0].content;
        return {
          content: JSON.stringify({
            title: '第一卷核心锚点',
            summary: '从破山门讨酒到五年后仙道大会结交前五天骄。',
            anchors: [
              { id: 'a1', label: '讨酒遇天骄', chapter: { title: '第1章 破山门与浊酒', goal: '溜下山讨酒偶遇他宗天骄。' } },
              { id: 'a2', label: '回山受训', chapter: { title: '第2章 师傅拎回修炼', goal: '回山被师傅发现，正式开始修炼。' } },
              { id: 'a3', label: '前五把酒言欢', chapter: { title: '仙道大会终局共饮', goal: '前五天骄把酒言欢成为至交。', sceneEnd: true } },
            ],
            slots: [
              { id: 'ignored-auto-slot', afterAnchorId: 'a2', title: '模型自作主张加的槽', hint: '应忽略，完全由作者手加' },
            ],
          }),
          promptTokens: 20,
          completionTokens: 40,
        };
      },
    });

    expect(sentPrompt).toContain('约 5000 字/章');
    expect(sentPrompt).toContain('保留群像氛围');
    expect(sentPrompt).toContain('只提取「必定触发的硬锚点章（anchors）」');
    expect(result.tokens).toBe(60);
    expect(result.blueprint.anchors.map((a) => a.chapter.title)).toEqual(['破山门与浊酒', '师傅拎回修炼', '仙道大会终局共饮']);
    expect(result.blueprint.slots).toEqual([]);

    // Authors can add multiple independent slots in the same gap and remove any slot cleanly.
    let manualBp = addSlotAfterAnchor(result.blueprint, 'a2', 's-1', '插槽 1', '提示 1');
    manualBp = addSlotAfterAnchor(manualBp, 'a2', 's-2', '插槽 2', '提示 2');
    manualBp = addSlotAfterAnchor(manualBp, 'a2', 's-3', '插槽 3', '提示 3');
    expect(manualBp.slots.filter((s) => s.afterAnchorId === 'a2').map((s) => s.id)).toEqual(['s-1', 's-2', 's-3']);
    manualBp = removeSlotFromBlueprint(manualBp, 's-2');
    expect(manualBp.slots.map((s) => s.id)).toEqual(['s-1', 's-3']);
  });

  it('draws 3 lightweight variable-length pitch cards and expands only the chosen card with dedicated budget', async () => {
    const bp = sampleBlueprint();
    const withEarlierGap = ensureSlotAfterAnchor(bp, 'a1', 's0', '山脚偶遇余波', '补充与第一位天骄对饮');
    const preMod: BlueprintModuleCard = {
      id: 'm0',
      title: '酒肆赌约',
      summary: '主角与第一位天骄立下五年之约。',
      flavor: '轻日常',
      chapters: [{ title: '一碗赊酒定五年', goal: '两人不报真名小酌并留下玉佩信物。' }],
    };
    const updatedBp = insertModuleIntoSlot(withEarlierGap.blueprint, 's0', preMod, 'm0-inst');

    let drawSystemPrompt = '';
    let drawCalls = 0;
    const drawn = await drawSlotModuleCandidates({
      novel,
      outline: novel.outline!,
      volumeId: 'v1',
      blueprint: updatedBp,
      slotId: 's1',
      wordsPerChapter: 5000,
      slotInstruction: '多写一点师弟的精明算账和提前遇见剑痴天骄',
      baseIndex: 1,
      apiSettings: settings,
      requestCompletion: async ({ messages, purpose }) => {
        drawCalls += 1;
        expect(purpose).toBe('novel-chapter-slot-draw');
        drawSystemPrompt = messages[0].content;
        return {
          content: JSON.stringify({
            cards: [
              {
                title: '寒山苦修与山门经营',
                flavor: '宗门日常',
                summary: '围绕破宗门五年修炼与师弟开源节流，写出师徒三人深厚羁绊。',
                beats: [
                  { title: '怪法筑基', beat: '师傅传下古怪心法，主角初次吃苦。' },
                  { title: '山门账本', beat: '师弟靠画符炼丹撑起山门开支。' },
                  { title: '寒潭破境', beat: '主角突破瓶颈，初现惊人战力。' },
                  { title: '临行授器', beat: '师傅拿出压箱底法宝送二人下山。' },
                ],
              },
              {
                title: '下山悬赏遇剑痴',
                flavor: '群像伏笔',
                summary: '师兄弟为筹灵石下山接悬赏，在古镇提前结识未来前五之一的冷面剑痴。',
                beats: [
                  { title: '揭不开锅的宗门', beat: '师弟拉着主角下山接高额悬赏。' },
                  { title: '古镇夜雾', beat: '抵达事发古镇，察觉背后另有隐情。' },
                  { title: '斩妖遇剑痴', beat: '与冷面剑痴并肩退敌，不打不相识。' },
                  { title: '酒馆论剑', beat: '三人夜饮畅谈，剑痴显露反差一面。' },
                  { title: '大会之约', beat: '悬赏告结，剑痴留下五年后仙道大会之约。' },
                ],
              },
              {
                title: '外海秘境试炼',
                flavor: '深度历练',
                summary: '借外海潮汐遗府副本提前引出多位大宗天骄并埋下暗线。',
                beats: [
                  { title: '东海渡口', beat: '搭商船出发外海。' },
                  { title: '潮汐遗府', beat: '遗府开启，各路散修与天骄汇聚。' },
                  { title: '暗礁伏击', beat: '师兄弟遇险，靠默契反杀突围。' },
                  { title: '群英初撞', beat: '与两位未来前五短暂交手试探。' },
                  { title: '秘宝归属', beat: '各取所需，建立初步敬意。' },
                  { title: '满载而归', beat: '带回灵石回山闭关冲刺，准备赴会。' },
                ],
              },
            ],
          }),
          promptTokens: 30,
          completionTokens: 90,
        };
      },
    });

    expect(drawCalls).toBe(1);
    expect(drawSystemPrompt).toContain('一碗赊酒定五年');
    expect(drawSystemPrompt).toContain('前五共饮');
    expect(drawSystemPrompt).toContain('按本插槽的真实戏路自适应展开');
    expect(drawSystemPrompt).toContain('严禁为了省事把候选卡机械排成“1章、2章、3章”');
    expect(drawn.cards).toHaveLength(3);
    expect(drawn.cards.map((card) => card.beats.length)).toEqual([4, 5, 6]);
    expect(drawn.tokens).toBe(120);

    // Pin card #2, then re-roll only the 2 unpinned cards in one direct call.
    let bpWithDraw = applySlotCandidateDraw(updatedBp, 's1', drawn.cards);
    const pinnedCard = drawn.cards[1];
    bpWithDraw = toggleSlotCandidatePin(bpWithDraw, 's1', pinnedCard.id);
    let rerollPrompt = '';
    const rerolled = await drawSlotModuleCandidates({
      novel,
      outline: novel.outline!,
      volumeId: 'v1',
      blueprint: bpWithDraw,
      slotId: 's1',
      slotInstruction: '多写一点师弟的精明算账和提前遇见剑痴天骄',
      count: 2,
      pinnedCards: [pinnedCard],
      apiSettings: settings,
      requestCompletion: async ({ messages, purpose }) => {
        expect(purpose).toBe('novel-chapter-slot-draw');
        rerollPrompt = messages[0].content;
        return {
          content: JSON.stringify({
            cards: [
              {
                title: '黑市换宝奇遇',
                flavor: '暗线博弈',
                summary: '师兄弟误入修仙黑市换取古籍却卷入拍卖风波。',
                beats: [
                  { title: '鬼市夜灯', beat: '师弟带主角潜入黑市淘换廉价丹材。' },
                  { title: '残卷竞价', beat: '意外拍下与宗门旧史有关的残卷。' },
                  { title: '暗巷脱身', beat: '借地形与默契甩开追踪者。' },
                ],
              },
              {
                title: '宗门旧敌登门',
                flavor: '师徒护短',
                summary: '昔日瓜分破宗门资源的旧敌找上门，师傅暗中立威。',
                beats: [
                  { title: '不速之客', beat: '大宗执事上门催债兼试探底细。' },
                  { title: '师徒唱双簧', beat: '主角与师弟装怂反套出对方把柄。' },
                  { title: '老酒鬼一剑', beat: '闭关师傅随手一招震慑来敌。' },
                  { title: '五年立誓', beat: '师兄弟发誓在仙道大会扬名雪耻。' },
                ],
              },
            ],
          }),
          promptTokens: 25,
          completionTokens: 70,
        };
      },
    });
    expect(rerollPrompt).toContain('作者已固定保留的候选卡');
    expect(rerollPrompt).toContain('下山悬赏遇剑痴');
    expect(rerollPrompt).toContain('本插槽此前已抽过的思路');
    expect(rerollPrompt).toContain('寒山苦修与山门经营');
    expect(rerolled.cards).toHaveLength(2);
    const mergedBp = applySlotCandidateDraw(bpWithDraw, 's1', rerolled.cards);
    const mergedSlot = mergedBp.slots.find((s) => s.id === 's1')!;
    expect(mergedSlot.drawnCandidates?.map((c) => c.title)).toEqual([
      '黑市换宝奇遇',
      '下山悬赏遇剑痴',
      '宗门旧敌登门',
    ]);
    expect(mergedSlot.pinnedCandidateIds).toEqual([pinnedCard.id]);

    let expandPrompt = '';
    let expandMaxTokens = 0;
    const expanded = await expandSlotModuleCard({
      novel,
      outline: novel.outline!,
      volumeId: 'v1',
      blueprint: updatedBp,
      slotId: 's1',
      candidate: drawn.cards[1],
      instanceId: 'mod-expanded-1',
      wordsPerChapter: 5000,
      slotInstruction: '多写一点师弟的精明算账和提前遇见剑痴天骄',
      baseIndex: 1,
      apiSettings: settings,
      requestCompletion: async ({ messages, maxTokens }) => {
        expandPrompt = messages[0].content;
        expandMaxTokens = maxTokens ?? 0;
        return {
          content: JSON.stringify({
            title: '下山悬赏遇剑痴',
            flavor: '群像伏笔',
            summary: drawn.cards[1].summary,
            chapters: drawn.cards[1].beats.map((b, i) => ({
              title: b.title,
              goal: `${b.beat}（展开第${i + 1}章的完整场景博弈与人物互动细节）`,
              characterChange: `第${i + 1}章人物成长`,
              endingHook: `衔接到下一步`,
            })),
          }),
          promptTokens: 40,
          completionTokens: 160,
        };
      },
    });

    expect(expandPrompt).toContain('严格按提案的 5 章结构逐章展开');
    expect(expandPrompt).toContain('一碗赊酒定五年');
    expect(expandMaxTokens).toBeGreaterThanOrEqual(6000);
    expect(expanded.module.id).toBe('mod-expanded-1');
    expect(expanded.module.chapters).toHaveLength(5);
    expect(expanded.tokens).toBe(200);
  });

  it('auto-recalculates chapter numbers when inserting/removing variable-length modules and integrates with applyChapterScheme', () => {
    const bp = sampleBlueprint();
    expect(flattenBlueprintToChapters(bp, 1).map((item) => [item.computedIndex, item.chapter.title])).toEqual([
      [1, '破山门与一坛浊酒'],
      [2, '师傅出关捉现行'],
      [3, '前五共饮'],
    ]);

    const card3: BlueprintModuleCard = {
      id: 'c3',
      title: '下山悬赏遇剑痴',
      summary: '3章历练',
      flavor: '群像',
      chapters: [
        { title: '揭不开锅', goal: '下山接悬赏' },
        { title: '古镇遇剑痴', goal: '提前结识剑痴' },
        { title: '临行前夜', goal: '整装出发' },
      ],
    };
    const afterInsert = insertModuleIntoSlot(bp, 's1', card3, 'inst-1');
    const flattened = flattenBlueprintToChapters(afterInsert, 1);
    expect(flattened.map((item) => [item.computedIndex, item.chapter.title])).toEqual([
      [1, '破山门与一坛浊酒'],
      [2, '师傅出关捉现行'],
      [3, '揭不开锅'],
      [4, '古镇遇剑痴'],
      [5, '临行前夜'],
      [6, '前五共饮'],
    ]);

    // Removing one chapter inside the inserted module reflows anchor 3 from 6 -> 5.
    const afterTrim = removeChapterFromModule(afterInsert, 's1', 'inst-1', 1);
    expect(flattenBlueprintToChapters(afterTrim, 1).map((item) => item.computedIndex)).toEqual([1, 2, 3, 4, 5]);
    expect(flattenBlueprintToChapters(afterTrim, 1).at(-1)?.chapter.title).toBe('前五共饮');

    // Removing the entire module restores 1..3 cleanly.
    const afterRemove = removeModuleFromSlot(afterInsert, 's1', 'inst-1');
    expect(flattenBlueprintToChapters(afterRemove, 1).map((item) => item.computedIndex)).toEqual([1, 2, 3]);

    // Applying the flattened chapters into an outline with existing written prose chapter 1 preserves chapter 1 and numbers new chapters from 2..7.
    const outlineWithProse = {
      ...novel.outline!,
      volumes: [
        {
          ...novel.outline!.volumes[0],
          chapters: [{ index: 1, title: '已写序章', goal: '已有正文不可改动' }],
        },
      ],
    };
    const applied = applyChapterScheme({
      outline: outlineWithProse,
      volumeId: 'v1',
      chapters: flattened.map((item) => item.chapter),
      proseIndexes: [1],
      insertAfterIndex: 1,
    });
    expect(applied.volumes[0].chapters.map((ch) => [ch.index, ch.title])).toEqual([
      [1, '已写序章'],
      [2, '破山门与一坛浊酒'],
      [3, '师傅出关捉现行'],
      [4, '揭不开锅'],
      [5, '古镇遇剑痴'],
      [6, '临行前夜'],
      [7, '前五共饮'],
    ]);
  });

  it('rejects malformed, truncated, or duplicate slot draws explicitly', async () => {
    const bp = sampleBlueprint();
    await expect(
      drawSlotModuleCandidates({
        novel,
        outline: novel.outline!,
        volumeId: 'v1',
        blueprint: bp,
        slotId: 's1',
        apiSettings: settings,
        requestCompletion: async () => ({ content: '{"cards":[]}' }),
      }),
    ).rejects.toThrow('3 张');

    await expect(
      drawSlotModuleCandidates({
        novel,
        outline: novel.outline!,
        volumeId: 'v1',
        blueprint: bp,
        slotId: 's1',
        apiSettings: settings,
        requestCompletion: async () => ({ content: '{"cards":[]}', finishReason: 'length' }),
      }),
    ).rejects.toThrow('截断');
  });

  it('injects previous volume summary/tail chapters and volume-bound cast into Volume 2 planning', async () => {
    const vol2Novel = {
      ...novel,
      cast: [
        { id: 'c1', name: '沈青辞', isProtagonist: true, gender: '男', age: '20', profession: '落魄宗门弟子', background: '好酒散漫', relatedVolumeIds: ['v1', 'v2'] },
        { id: 'c2', name: '顾长风', isProtagonist: false, gender: '男', age: '21', profession: '剑宗天骄', background: '仙道大会前五', relatedVolumeIds: ['v1'] },
        { id: 'c3', name: '萧明渊', isProtagonist: false, gender: '男', age: '22', profession: '当朝皇子', background: '落行书院求学', relatedVolumeIds: ['v2'] },
      ],
      loreEntries: [
        { id: 'l1', name: '落行书院', aliases: ['皇都书院'], category: 'location', content: '位于皇都的顶尖修仙书院。', enabled: true, createdAt: '', updatedAt: '' },
      ],
      outline: {
        summary: '落魄宗门弟子与前五天骄闯荡仙道。',
        updatedAt: '2026-01-01T00:00:00.000Z',
        volumes: [
          {
            id: 'v1',
            title: '山门初启',
            summary: '第一卷仙道大会，沈青辞与顾长风等前五名把酒言欢成为至交。',
            chapters: [
              { index: 10, title: '前五共饮', goal: '沈青辞、顾长风等五人把酒言欢，约定共赴皇都。' },
            ],
          },
          {
            id: 'v2',
            title: '落行书院',
            summary: '主角团五人前往位于皇都的落行书院学习，结识当朝皇子，外出任务发现修仙丧尸病毒。',
            chapters: [],
          },
        ],
      },
    } as unknown as Novel;

    let prompt = '';
    await generateVolumeBlueprint({
      novel: vol2Novel,
      outline: vol2Novel.outline!,
      volumeId: 'v2',
      apiSettings: settings,
      requestCompletion: async ({ messages }) => {
        prompt = messages[0].content;
        return {
          content: JSON.stringify({
            title: '第二卷锚点骨架',
            summary: '入书院、结皇子、出任务查丧尸病毒。',
            anchors: [
              { id: 'a1', label: '入落行书院', chapter: { title: '初入皇都落行书院', goal: '主角团五人进入落行书院。' } },
              { id: 'a2', label: '发现丧尸病毒', chapter: { title: '异变与瘫痪之症', goal: '外派任务揭晓修仙丧尸病毒。' } },
            ],
            slots: [
              { id: 's1', afterAnchorId: 'a1', title: '书院求学与结识皇子', hint: '可补充课堂风波与皇子交集。' },
            ],
          }),
        };
      },
    });

    expect(prompt).toContain('【前卷脉络与收束衔接】');
    expect(prompt).toContain('第10章《前五共饮》');
    expect(prompt).toContain('沈青辞');
    expect(prompt).toContain('顾长风');
    expect(prompt).toContain('萧明渊');
    expect(prompt).toContain('位于皇都的顶尖修仙书院');
    // Character cards already present in 【当前剧情人物状态】 must NOT be duplicated.
    expect(prompt.match(/【沈青辞·主角】/g)?.length).toBe(1);
    expect(prompt.match(/【顾长风】/g)?.length).toBe(1);
    expect(prompt).not.toContain('【本卷与前卷核心人物名单】');
  });

  it('injects enabled MOD style extensions and excludes disabled MODs and content bans', async () => {
    const bp = sampleBlueprint();
    let promptWithMod = '';
    await drawSlotModuleCandidates({
      novel,
      outline: novel.outline!,
      volumeId: 'v1',
      blueprint: bp,
      slotId: 's1',
      slotInstruction: '安排一次秘境交锋',
      writingExtensions: {
        modEnabled: true,
        modPrompt: '强调反差与具体细节步骤',
        bans: { gore: true, ntr: false, noncon: false },
      },
      apiSettings: settings,
      requestCompletion: async ({ messages }) => {
        promptWithMod = messages[0].content;
        return {
          content: JSON.stringify({
            cards: [
              { title: '卡A', flavor: '风味A', summary: '简介A', beats: [{ title: '章A', beat: '节拍A' }] },
              { title: '卡B', flavor: '风味B', summary: '简介B', beats: [{ title: '章B', beat: '节拍B' }] },
              { title: '卡C', flavor: '风味C', summary: '简介C', beats: [{ title: '章C', beat: '节拍C' }] },
            ],
          }),
        };
      },
    });
    expect(promptWithMod).toContain('【MOD】');
    expect(promptWithMod).toContain('强调反差与具体细节步骤');
    expect(promptWithMod).not.toContain('禁止详细血腥');
  });
});
