import { describe, expect, it, vi } from 'vitest';

import {
  buildCharacterPortraitPrompt,
  buildCharacterPrivatePortraitPrompt,
  cleanVisualAge,
  computeFaceCropBox,
} from './character-card-portraits';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64' },
  documentDirectory: null,
}));
vi.mock('expo-image-picker', () => ({}));

const character = {
  name: '沈砚舟',
  gender: '男',
  age: '28',
  height: '184cm',
  weight: '78kg',
  bodyFat: '13%',
  measurements: '98 / 76 / 96 cm',
  bodyStats: '肩宽腿长，肌肉紧实，右锁骨有旧疤',
  clothingStyle: '日常偏爱深灰色夹克与黑色工装裤，平角纯棉内裤，深色棉袜',
  appearance: '窄眼，短黑发，左眉有一道浅疤',
};

const malePrivateCharacter = {
  ...character,
  privateBody: {
    variant: 'male' as const,
    penis: '包皮环切，肤色偏深，左侧有一处浅色小痣',
    testiclesAndPubicHair: '左右略不对称，阴毛修剪短而整齐',
    anus: '色泽偏浅，健康，无明显疤痕',
    intimateBody: '胸口有浅色痣，体味清淡',
  },
};

describe('character portrait visual direction', () => {
  it('writes natural photography prompts with gender, build, everyday clothing, and no metadata noise', () => {
    const prompt = buildCharacterPortraitPrompt(character);

    expect(prompt).toContain('一名28岁男性');
    expect(prompt).toContain(character.appearance);
    expect(prompt).toContain('肩宽腿长');
    expect(prompt).toContain('深灰色夹克与黑色工装裤');
    expect(prompt).not.toContain('平角纯棉内裤');
    expect(prompt).not.toContain('姓名：');
    expect(prompt).not.toContain('未设定');
  });

  it('cleans lore-heavy ages into camera-visible age phrases', () => {
    expect(cleanVisualAge('存世三百余年，青年男性形象（20岁出头）')).toBe('20岁出头');
    expect(cleanVisualAge('17岁，故事从发小死亡三天后开始')).toBe('17岁');
    expect(cleanVisualAge('28')).toBe('28岁');
  });

  it('uses explicit everyday clothing and anti-nudity override when referencing a private photo', () => {
    const prompt = buildCharacterPortraitPrompt(
      { ...character, clothingStyle: '' },
      { hasReference: true, referenceIsPrivate: true },
    );

    expect(prompt).toContain('完整穿着简洁得体的日常外出服装');
    expect(prompt).toContain('彻底忽略参考图的无衣着状态');
    expect(prompt).toContain('严禁任何裸露或未穿衣状态');
  });

  it('adapts framing words to portrait, square, and landscape aspect ratios', () => {
    expect(buildCharacterPortraitPrompt(character, { aspect: 'portrait' })).toContain('竖幅全身');
    expect(buildCharacterPortraitPrompt(character, { aspect: 'square' })).toContain('方形构图全身');
    expect(buildCharacterPortraitPrompt(character, { aspect: 'landscape' })).toContain('横幅环境全身');
  });

  it('uses explicit outfit and action when supplied', () => {
    const prompt = buildCharacterPortraitPrompt(
      character,
      { outfit: '灰色连帽衫和旧牛仔裤', action: '站在窗边低头翻书' },
    );

    expect(prompt).toContain('全身完整穿着灰色连帽衫和旧牛仔裤');
    expect(prompt).toContain('站在窗边低头翻书');
  });

  it('is deterministic for the same character and variation and changes on reshuffle', () => {
    expect(buildCharacterPortraitPrompt(character, undefined, 2))
      .toBe(buildCharacterPortraitPrompt(character, undefined, 2));
    expect(buildCharacterPortraitPrompt(character, undefined, 0))
      .not.toBe(buildCharacterPortraitPrompt(character, undefined, 1));
  });

  it('locks public and private images to real photography with no duplicate reference boilerplate', () => {
    for (let variation = 0; variation < 6; variation += 1) {
      const publicPrompt = buildCharacterPortraitPrompt(character, undefined, variation);
      const privatePrompt = buildCharacterPrivatePortraitPrompt(
        malePrivateCharacter,
        undefined,
        variation,
      );

      expect(publicPrompt).toContain('真人摄影照片');
      expect(privatePrompt).toContain('真人私密生活摄影照片');
      expect(privatePrompt).not.toContain('脸部参考：如果请求中附带参考图');
      expect(privatePrompt).not.toContain('身份参考图规则');
      for (const prompt of [publicPrompt, privatePrompt]) {
        expect(prompt).not.toContain('视觉媒介');
        expect(prompt).not.toMatch(/厚涂概念|动画关键帧|当代岩彩|数字厚涂|二次元/);
      }
    }
  });

  it('filters private body details by shot perspective and strips non-visual traits', () => {
    const frontMale = buildCharacterPrivatePortraitPrompt(malePrivateCharacter, {
      privateShotStyle: 'front-nude',
      hasReference: true,
      referenceIsPublic: true,
    });
    expect(frontMale).toContain('赤身裸体');
    expect(frontMale).toContain('阴茎：包皮环切，肤色偏深，左侧有一处浅色小痣');
    expect(frontMale).toContain('阴囊与阴毛：左右略不对称，阴毛修剪短而整齐');
    expect(frontMale).toContain('胸口有浅色痣');
    expect(frontMale).not.toContain('体味清淡');
    expect(frontMale).not.toContain('肛门');
    expect(frontMale).toContain('彻底打破并丢弃参考图中的站姿、平视构图、外出服装与原背景');

    const backMale = buildCharacterPrivatePortraitPrompt(malePrivateCharacter, {
      privateShotStyle: 'back-nude',
    });
    expect(backMale).toContain('背对或侧后方');
    expect(backMale).toContain('色泽偏浅');
    expect(backMale).not.toContain('包皮环切');

    const intimateWear = buildCharacterPrivatePortraitPrompt(malePrivateCharacter, {
      privateShotStyle: 'intimate-wear',
    });
    expect(intimateWear).toContain('平角纯棉内裤');
    expect(intimateWear).not.toContain('完全赤身裸体');
    expect(intimateWear).not.toContain('包皮环切');
  });

  it('excludes internal vagina and rear anus from female front-nude shots', () => {
    const prompt = buildCharacterPrivatePortraitPrompt({
      ...character,
      gender: '女',
      privateBody: {
        variant: 'female',
        breastsAndBody: '乳房大小适中，乳头颜色偏浅',
        vulva: '外阴色泽浅，阴毛稀疏',
        vagina: '健康，无异常',
        anus: '色泽自然，健康',
      },
    }, { privateShotStyle: 'front-nude' });

    expect(prompt).toContain('胸部与身体：乳房大小适中，乳头颜色偏浅');
    expect(prompt).toContain('外阴与阴毛：外阴色泽浅，阴毛稀疏');
    expect(prompt).not.toContain('阴道');
    expect(prompt).not.toContain('肛门');
  });

  it('computes head-and-neck face crop boxes that cut off torso clothing or nudity', () => {
    const fullBodyCrop = computeFaceCropBox(768, 1024, { eyeX: 0.5, eyeY: 0.14 });
    expect(fullBodyCrop.y + fullBodyCrop.height).toBeLessThan(350);
    expect(fullBodyCrop.width).toBeGreaterThanOrEqual(64);
    expect(fullBodyCrop.x + fullBodyCrop.width).toBeLessThanOrEqual(768);

    const closeUpCrop = computeFaceCropBox(768, 1024, { eyeX: 0.5, eyeY: 0.36 });
    expect(closeUpCrop.y + closeUpCrop.height).toBeLessThanOrEqual(660);
    expect(closeUpCrop.height).toBeLessThanOrEqual(533);
  });
});
