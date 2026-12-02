import fs from 'node:fs';
import path from 'node:path';

const downloads = path.join(process.env.USERPROFILE ?? process.cwd(), 'Downloads');
const outlinePath = path.join(downloads, '东川失序_弹性五卷完整大纲_v2.md');
const cardsPath = path.join(downloads, '东川失序_酒馆角色卡_v3_扩充版.md');
const outputPath = path.join(downloads, '东川失序_完整小说备份_v3.json');

const outlineSource = fs.readFileSync(outlinePath, 'utf8');
const cardsSource = fs.readFileSync(cardsPath, 'utf8');
const now = new Date().toISOString();
const sessionId = 'novel-dongchuan-shixu';

function sectionList(text) {
  const sections = [];
  let current = null;

  for (const line of text.split(/\r?\n/)) {
    const heading = line.match(/^###\s+(.+?)\s*$/);
    if (heading) {
      current = { heading: heading[1].trim(), lines: [] };
      sections.push(current);
      continue;
    }
    if (current) current.lines.push(line);
  }

  return sections;
}

function fieldsFor(section) {
  const fields = {};
  let active = '';

  for (const line of section.lines) {
    if (active === '重要关系' && !line.startsWith('-')) {
      if (line.trim()) fields[active] = `${fields[active] ?? ''}\n${line.trim()}`.trim();
      continue;
    }
    const match = line.match(/^[-]?\s*([^：:]+)[：:](.*)$/);
    if (match && (line.startsWith('-') || active === '重要关系')) {
      active = match[1].trim();
      fields[active] = match[2].trim();
      continue;
    }
    if (active && line.trim()) {
      fields[active] = `${fields[active] ?? ''}\n${line.trim()}`.trim();
    }
  }

  return fields;
}

function bodyBetween(text, startHeading, endHeading) {
  const start = text.indexOf(startHeading);
  if (start < 0) return '';
  const fromStart = text.slice(start + startHeading.length);
  const end = endHeading ? fromStart.indexOf(endHeading) : -1;
  return (end >= 0 ? fromStart.slice(0, end) : fromStart).trim();
}

function sectionText(text, heading) {
  return bodyBetween(text, `## ${heading}`, '\n## ')
    .split(/\r?\n/)
    .map((line) => line.replace(/^>\s?/, '').trim())
    .filter(Boolean)
    .join('\n');
}

function slug(value, index) {
  const ascii = value
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase();
  return `cast-${ascii || index}`;
}

function parseRelations(value, index) {
  return value
    .split(/\r?\n/)
    .map((line, relationIndex) => {
      const match = line.trim().match(/^(.+?)(?:（([^）]+)）)?[：:]\s*(.+)$/);
      if (!match) return null;
      return {
        id: `relation-${index}-${relationIndex}`,
        targetName: match[1].trim(),
        label: match[2]?.trim() || '关系',
        note: match[3].trim(),
        source: 'manual',
        updatedAt: Date.now(),
      };
    })
    .filter(Boolean);
}

function parseCharacter(section, index, isProtagonist = false) {
  const fields = fieldsFor(section);
  const name = section.heading.replace(/（[^）]+）$/, '').trim();
  return {
    id: slug(name, index),
    name,
    profession: fields['职业'] ?? '',
    age: fields['年龄'] ?? '',
    gender: fields['性别'] ?? '男',
    height: fields['身高'] ?? '',
    weight: fields['体重'] ?? '',
    birthplace: fields['故乡'] ?? '',
    affiliation: '',
    appearance: fields['外貌印象'] ?? '',
    personality: fields['性格脾气'] ?? '',
    speechStyle: fields['说话语气'] ?? '',
    background: fields['背景故事'] ?? '',
    isProtagonist,
    motive: fields['内心动机'] ?? '',
    strengths: fields['擅长事物'] ?? '',
    weaknesses: fields['笨拙软肋'] ?? '',
    relations: parseRelations(fields['重要关系'] ?? '', index),
  };
}

const protagonistBody = bodyBetween(cardsSource, '## 主角人格模板', '\n## NPC角色卡');
const protagonistSections = sectionList(protagonistBody);
const protagonist = parseCharacter(protagonistSections[0], 0, true);
const protagonistVariants = protagonistSections
  .slice(1)
  .map((section) => `${section.heading}：${fieldsFor(section)['外貌印象'] ?? ''}`)
  .join('\n');

const npcBody = bodyBetween(cardsSource, '## NPC角色卡', '');
const cast = [
  protagonist,
  ...sectionList(npcBody).map((section, index) => parseCharacter(section, index + 1)),
];
const castIds = new Map(cast.map((character) => [character.name, character.id]));
for (const character of cast) {
  character.relations = (character.relations ?? []).map((relation) => ({
    ...relation,
    ...(castIds.has(relation.targetName) ? { targetCastId: castIds.get(relation.targetName) } : {}),
  }));
}

const loreBody = bodyBetween(cardsSource, '## 非角色注入设定', '\n## 主角人格模板');
const loreType = { 世界: 'world', 地点: 'location', 势力: 'faction', 设定: 'lore', 物品: 'item' };
const loreEntries = sectionList(loreBody).map((section, index) => {
  const fields = fieldsFor(section);
  const type = loreType[fields['分类']] ?? 'custom';
  const aliases = (fields['别名'] ?? '').split(/[、，,；;]/).map((item) => item.trim()).filter(Boolean);
  return {
    id: `lore-dongchuan-${index + 1}`,
    type,
    name: section.heading,
    aliases,
    content: (fields['正文'] ?? '').slice(0, 200),
    enabled: true,
    updatedAt: now,
  };
});

function parseOutline(text) {
  const lines = text.split(/\r?\n/);
  const volumeStarts = [];
  lines.forEach((line, index) => {
    if (/^##\s+第[一二三四五]卷/.test(line)) volumeStarts.push(index);
  });

  const volumes = volumeStarts.map((start, volumeIndex) => {
    const end = volumeStarts[volumeIndex + 1] ?? lines.length;
    const chunk = lines.slice(start, end);
    const title = chunk[0].replace(/^##\s+/, '').trim();
    const tone = chunk.find((line) => line.startsWith('基调：'))?.replace(/^基调：/, '').trim() ?? '';
    const chapterStarts = [];
    chunk.forEach((line, index) => {
      const match = line.match(/^###\s+第(\d+)章/);
      if (match) chapterStarts.push({ index, number: Number(match[1]) });
    });
    const chapters = chapterStarts.map((chapter, chapterIndex) => {
      const chapterEnd = chapterStarts[chapterIndex + 1]?.index ?? chunk.length;
      const body = chunk.slice(chapter.index + 1, chapterEnd).map((line) => line.trim()).filter(Boolean);
      const chapterTitle = body.shift() ?? `第${chapter.number}章`;
      return {
        index: chapter.number,
        title: chapterTitle,
        goal: body.join('\n'),
        sceneEnd: true,
      };
    });
    return {
      id: `volume-${volumeIndex + 1}`,
      title,
      summary: tone,
      chapters,
      plannedChapterCount: chapters.length,
      wordsPerChapter: 1800,
      status: 'ready',
    };
  });

  const intro = lines.slice(1, volumeStarts[0] ?? lines.length).map((line) => line.replace(/^>\s?/, '').trim()).filter(Boolean);
  return {
    summary: intro.join('\n'),
    volumes,
    baseChapterIndex: 1,
    updatedAt: now,
  };
}

const outline = parseOutline(outlineSource);
const workIntroduction = sectionText(cardsSource, '作品介绍');
const worldSetting = sectionText(cardsSource, '世界设定');
const gameRules = bodyBetween(cardsSource, '## 游玩规则', '\n## 非角色注入设定')
  .split(/\r?\n/)
  .map((line) => line.trim())
  .filter(Boolean)
  .join('\n');
const firstChapter = outline.volumes[0]?.chapters[0];
const mainPlot = [
  '沈砚舟在东川大学的日常中觉醒意识偏转能力，从室友、家教和校园熟人开始测试常识修改，逐步把东大、东体、警务、医院、消防、职业体育与北麓训练圈连成一张持续变化的关系网。',
  '五卷分别推进：生活被撬开、单元关系扩张、关系网成圈、强势职业与卫戍线登场、城市级关系碰撞后开放收束。',
].join('\n');
const memory = `《东川失序》已建立创作底稿：主角沈砚舟，东川大学计算机学院大二学生，默认采用肥胖弱攻版形象；世界为近现代架空都市东川，核心机制是意识偏转/常识修改。完整角色卡与五卷154章卷纲已写入小说元数据。`;
const assistantContent = [
  '# 《东川失序》创作底稿已导入',
  '',
  '默认主角：沈砚舟（肥胖弱攻版）。另外两种主角外形作为可切换 Persona 备注保留。',
  `主要角色：${cast.map((character) => character.name).join('、')}`,
  '',
  '五卷结构：',
  ...outline.volumes.map((volume) => `- ${volume.title}（${volume.chapters.length}章）：${volume.summary}`),
  '',
  `第一章目标：${firstChapter?.title ?? ''}。${firstChapter?.goal ?? ''}`,
  '',
  '结构化资料位置：角色卡在“角色/知识库”，卷纲在小说工作台；本条消息只作为导入确认和创作索引。',
].join('\n');

const protagonistFields = {
  playerProfession: protagonist.profession,
  playerAge: protagonist.age,
  playerGender: protagonist.gender,
  playerHeight: protagonist.height,
  playerWeight: protagonist.weight,
  playerAppearance: protagonist.appearance,
  playerPersonality: protagonist.personality,
  playerSpeechStyle: protagonist.speechStyle,
  playerBackground: protagonist.background,
  playerHabits: '',
  playerStrengths: protagonist.strengths,
  playerWeaknesses: protagonist.weaknesses,
  playerSecrets: '',
};

const novel = {
  id: sessionId,
  name: '东川失序',
  shortIntro: workIntroduction || '成人向架空都市关系网故事：弱攻主角以意识偏转能力撬动东川的人际秩序。',
  detailedIntro: [workIntroduction, `主角 Persona 备选：${protagonistVariants}`, mainPlot].filter(Boolean).join('\n\n'),
  systemPrompt: '你是《东川失序》的第三人称都市小说叙事引擎。玩家只控制沈砚舟；AI负责NPC、环境和事件。保持角色卡、职业逻辑、关系连续性与玩家可回应空间。意识偏转只能作为本世界的幻想规则，不能抹除人格或替代明确自愿。',
  writingStyle: '近现代都市日常与关系推进并重；用具体场景、对话和行动呈现体型/身份反差，避免把NPC写成同一模板。成人向关系必须建立在成年、清醒、明确自愿的前提上。',
  shortTermMemoryPrompt: '把本轮剧情压缩成一条可回收的事件记忆，保留人物、地点、关系变化与未完成行动。',
  midTermMemoryPrompt: '合并近期事件，保留稳定关系、持续冲突、已确认规则和下一步钩子。',
  longTermMemoryPrompt: '把阶段剧情整理成长期正史摘要，避免重复细节，保留关系网、能力规则和卷纲进度。',
  playerName: protagonist.name,
  playerPersona: protagonist.appearance,
  playerMotive: protagonist.motive,
  ...protagonistFields,
  worldName: '东川世界',
  worldEra: worldSetting || '近现代架空都市世界，核心城市为江东省东川市；大学、职业体育和公共服务接近现实，但国家、军队与政治实体均为虚构。',
  worldConflict: '',
  worldTone: '',
  mainPlot: '',
  initialStoryState: '故事从第一卷开始：沈砚舟已经给贺骁做了一个多月家教，尚未公开使用意识偏转能力。',
  gameRules,
  statusBar: '',
  autoSuggestRoutes: false,
  relationGraphEnabled: false,
  snapshotEnabled: true,
  characterCardSkinId: '',
  cast,
  characterDossiers: [],
  loreEntries,
  relationGraphs: [],
  openingMessage: '',
  defaultModelId: '',
  chatBackgroundOpacity: 1,
  chapters: [],
  foreshadowings: [],
  audits: [],
  outline,
  foundationPrompt: `${mainPlot}\n\n游玩规则：\n${gameRules}`,
  projectBrief: {
    premise: mainPlot,
    theme: '外在弱势与关系控制之间的错位；能力改变常识，但不抹除人格。',
    protagonistArc: protagonist.motive,
    ending: '第五卷以城市关系网成形后开放收束，保留下一张新面孔的入口。',
    plannedChapters: 154,
    firstChapterGoal: firstChapter?.goal ?? '建立贺家家教现场、双胞胎差异与主角的原始生活。',
    storyKind: 'serialized',
  },
  dialogueSamples: [],
  styleFeatures: [],
  isDraft: false,
  createStep: 3,
  isContinuationProject: false,
  createdAt: now,
  updatedAt: now,
};

function message(role, content, index) {
  const timestamp = new Date(Date.parse(now) + index).toISOString();
  return {
    id: `${sessionId}-message-${index}`,
    characterId: sessionId,
    role,
    content,
    status: 'complete',
    createdAt: timestamp,
    updatedAt: timestamp,
  };
}

const bundle = {
  version: 3,
  kind: 'novel',
  sessionId,
  exportedAt: now,
  title: '东川失序',
  config: {
    contextLength: 20,
    mainPrompt: '',
    prefix: '',
    suffix: '',
    worldbookEntries: [],
    backgroundEnabled: true,
    bubbleOpacity: 1,
    memory,
    longTermMemory: memory,
    midTermMemories: [],
    shortTermMemories: [],
  },
  messages: [
    message('user', '请载入《东川失序》的世界、角色关系和五卷剧情底稿。后续从第一章开始创作。', 0),
    message('assistant', assistantContent, 1),
  ],
  novel,
};

fs.writeFileSync(outputPath, `${JSON.stringify(bundle, null, 2)}\n`, 'utf8');
console.log(JSON.stringify({ outputPath, cast: cast.length, loreEntries: loreEntries.length, chapters: outline.volumes.reduce((sum, volume) => sum + volume.chapters.length, 0), bytes: fs.statSync(outputPath).size }, null, 2));
