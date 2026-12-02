/** Public compatibility barrel. Keep each task's implementation in its own module. */
export * from './shared';
export * from './framework';
export * from './prompt-polish';
export {
  createEmptyCastCharacter,
  formatStyleProfileForPrompt,
  generateNovelCastCharacter,
  normalizeAiRelations,
} from './character';
export type {
  CharacterGenerationAiPayload,
} from './character';
export * from './locations';
export * from './supporting';
