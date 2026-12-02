import { describe, expect, it } from 'vitest';

import {
  buildWritingPromptExtensionBlocks,
  normalizeWritingPromptExtensions,
} from './writing-prompt-extensions';

describe('writing prompt extensions', () => {
  it('ignores deprecated content bans cleanly', () => {
    const blocks = buildWritingPromptExtensionBlocks({ bans: { gore: true, ntr: true, noncon: true } });
    expect(blocks).toEqual([]);
  });

  it('respects MOD toggle independently of legacy fields', () => {
    expect(buildWritingPromptExtensionBlocks({
      nsfwEnabled: true, nsfwPrompt: 'LEGACY_TEXT', modEnabled: false, modPrompt: 'MOD_TEXT',
    })).toEqual([]);
    expect(buildWritingPromptExtensionBlocks({
      nsfwEnabled: true, nsfwPrompt: 'LEGACY_TEXT', modEnabled: true, modPrompt: 'MOD_TEXT',
    })).toEqual(['【MOD】\nMOD_TEXT']);
  });

  it('starts MOD disabled and ignores legacy text', () => {
    const settings = normalizeWritingPromptExtensions({ nsfwEnabled: true, nsfwPrompt: '旧自定义文本' });
    expect(settings).toEqual({ modEnabled: false, modPrompt: '' });
    expect(normalizeWritingPromptExtensions(settings)).toEqual(settings);
    expect(buildWritingPromptExtensionBlocks()).toEqual([]);
  });

  it('preserves editor whitespace and saved text while disabled', () => {
    const settings = normalizeWritingPromptExtensions({ modEnabled: false, modPrompt: '  MOD\n' });
    expect(settings.modPrompt).toBe('  MOD\n');
    expect(buildWritingPromptExtensionBlocks(settings)).toEqual([]);
  });
});
