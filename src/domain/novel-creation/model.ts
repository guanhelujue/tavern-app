export type StoryProtagonist = {
  identity: string;
  desire: string;
  obstacle: string;
};

export type StoryLongForm = {
  /** Renewable source of conflict that can keep producing consequential choices. */
  engine: string;
  /** Three to five volume-scale stages, each with escalation and a turn. */
  arcs: string[];
  /** Independent questions/relationships/problems that mature at different speeds. */
  openThreads: string[];
};

export type StoryBlueprint = {
  id: string;
  title: string;
  premise: string;
  /** This proposal contains the model's unparsed text for the author to review. */
  unparsed?: boolean;
  protagonist: StoryProtagonist;
  setting: string;
  stakes: string;
  opening: string;
  direction: string;
  tone: string;
  constraints: string[];
  longForm: StoryLongForm;
};

export type CreationSession = {
  version: 1;
  id: string;
  seed: string;
  step: 'seed' | 'ideas' | 'blueprint';
  proposals: StoryBlueprint[];
  blueprint?: StoryBlueprint;
  error?: string;
  updatedAt: string;
};

export type CreationEvent =
  | { type: 'edit-seed'; seed: string }
  | { type: 'generate-ideas'; signal?: AbortSignal }
  | { type: 'choose-idea'; id: string }
  | { type: 'start-blank' }
  | { type: 'resume-blueprint' }
  | { type: 'edit-blueprint'; patch: Partial<Omit<StoryBlueprint, 'protagonist'>> & { protagonist?: Partial<StoryProtagonist> } }
  | { type: 'back-to-seed' }
  | { type: 'restart' };

function makeId(prefix: string) {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function createEmptyBlueprint(seed = ''): StoryBlueprint {
  return {
    id: makeId('blueprint'),
    title: '',
    premise: seed.trim(),
    protagonist: { identity: '', desire: '', obstacle: '' },
    setting: '',
    stakes: '',
    opening: '',
    direction: '',
    tone: '',
    constraints: [],
    longForm: { engine: '', arcs: [], openThreads: [] },
  };
}

export function createEmptyCreationSession(): CreationSession {
  return {
    version: 1,
    id: makeId('creation'),
    seed: '',
    step: 'seed',
    proposals: [],
    updatedAt: new Date().toISOString(),
  };
}

export function validateBlueprint(blueprint: StoryBlueprint): string[] {
  const missing: string[] = [];
  if (!blueprint.title.trim()) missing.push('作品名称');
  if (!blueprint.premise.trim() && !blueprint.setting.trim()) missing.push('故事主线或世界内容');
  return missing;
}

function normalizeBlueprint(value: StoryBlueprint | undefined): StoryBlueprint | undefined {
  if (!value) return undefined;
  const longForm = value.longForm && typeof value.longForm === 'object'
    ? value.longForm
    : { engine: '', arcs: [], openThreads: [] };
  return {
    ...value,
    constraints: Array.isArray(value.constraints) ? value.constraints : [],
    longForm: {
      engine: typeof longForm.engine === 'string' ? longForm.engine : '',
      arcs: Array.isArray(longForm.arcs) ? longForm.arcs : [],
      openThreads: Array.isArray(longForm.openThreads) ? longForm.openThreads : [],
    },
  };
}

export function normalizeCreationSession(value: unknown): CreationSession | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Partial<CreationSession>;
  if (raw.version !== 1 || typeof raw.id !== 'string' || typeof raw.seed !== 'string') return null;
  if (raw.step !== 'seed' && raw.step !== 'ideas' && raw.step !== 'blueprint') return null;
  const proposals = Array.isArray(raw.proposals)
    ? raw.proposals.map((item) => normalizeBlueprint(item)).filter((item): item is StoryBlueprint => Boolean(item))
    : [];
  const usableProposals = proposals.filter((item) => typeof item.premise === 'string' && item.premise.trim());
  const staleIdeaDraft = raw.step === 'ideas' && usableProposals.length === 0;
  return {
    version: 1,
    id: raw.id,
    seed: raw.seed,
    step: staleIdeaDraft ? 'seed' : raw.step,
    proposals: staleIdeaDraft ? [] : usableProposals,
    blueprint: normalizeBlueprint(raw.blueprint),
    error: staleIdeaDraft
      ? '草稿中没有主线内容，请重新生成。'
      : typeof raw.error === 'string' ? raw.error : undefined,
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
  };
}
