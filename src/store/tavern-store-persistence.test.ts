import { describe, expect, it } from 'vitest';
import { migrateRetiredWorldSessions } from './tavern-store-persistence';
import type { Message, NovelConversation } from '@/types/tavern';

const message = (content: string): Message => ({ id: content, role: 'assistant', content } as Message);
const meta = (novelId: string, updatedAt: string): NovelConversation => ({
  id: `${novelId}-conversation`, novelId, title: novelId, memory: '', longTermMemory: '',
  midTermMemories: [], shortTermMemories: [], lastMessageAt: updatedAt, createdAt: updatedAt,
  updatedAt,
} as unknown as NovelConversation);

describe('migrateRetiredWorldSessions', () => {
  it('moves live web state to the explicit active world and restores the parked legacy session', () => {
    const persisted = {
      novels: [{ id: 'n1', name: '作品', quickTravel: { activeWorldId: 'w2', worlds: [{ id: 'w1' }, { id: 'w2' }] } }],
      novelConversations: { n1: [message('live')] },
      novelConversationMeta: { n1: meta('n1', '2026-02-02') },
      novelWorldSessions: {
        n1: { messages: [message('legacy')], meta: meta('n1', '2026-01-01') },
        'n1::w2': { messages: [message('stale active')], meta: meta('n1', '2025-01-01') },
      },
    } as any;

    const result = migrateRetiredWorldSessions(persisted, true);
    expect(result.novelWorldSessions['n1::w2'].messages[0].content).toBe('live');
    expect(result.novelConversations.n1[0].content).toBe('legacy');
    expect(result.novelConversationMeta.n1.updatedAt).toBe('2026-01-01');
    expect(result.novelWorldSessions.n1).toBeUndefined();
  });

  it('uses the first world when the saved selection is missing and creates a clean root when unparked', () => {
    const result = migrateRetiredWorldSessions({
      novels: [
        { id: 'marked', name: '标记', quickTravel: { worlds: [{ id: 'w1' }, { id: 'w2', isMainWorld: true }] } },
        { id: 'first', name: '首个', quickTravel: { worlds: [{ id: 'w3' }, { id: 'w4' }] } },
      ],
      novelConversations: { marked: [message('active')], first: [message('active')] },
      novelConversationMeta: { marked: meta('marked', '2026-01-02'), first: meta('first', '2026-01-02') },
      novelWorldSessions: {},
    } as any, true);

    expect(result.novelWorldSessions['marked::w1'].messages[0].content).toBe('active');
    expect(result.novelWorldSessions['first::w3'].messages[0].content).toBe('active');
    expect(result.novelConversations.marked).toEqual([]);
    expect(result.novelConversationMeta.first.updatedAt).toBe('1970-01-01T00:00:00.000Z');
  });

  it('drops cached active-world web state on native while preserving legacy metadata for SQLite merge', () => {
    const result = migrateRetiredWorldSessions({
      novels: [{ id: 'n1', name: '作品', quickTravel: { activeWorldId: 'w1', worlds: [{ id: 'w1' }] } }],
      novelConversations: { n1: [message('web active')] },
      novelConversationMeta: { n1: meta('n1', '2026-02-02') },
      novelWorldSessions: { n1: { messages: [message('legacy')], meta: meta('n1', '2026-01-01') } },
    } as any, false);

    expect(result.novelConversations).toEqual({});
    expect(result.novelWorldSessions).toEqual({});
    expect(result.novelConversationMeta.n1.updatedAt).toBe('1970-01-01T00:00:00.000Z');
  });

  it('does not modify ordinary novels', () => {
    const persisted = { novels: [{ id: 'plain', name: '普通小说' }], novelConversations: { plain: [message('x')] }, novelConversationMeta: { plain: meta('plain', 'now') }, novelWorldSessions: {} } as any;
    const result = migrateRetiredWorldSessions(persisted, true);
    expect(result.novelConversations).toEqual(persisted.novelConversations);
    expect(result.novelConversationMeta).toEqual(persisted.novelConversationMeta);
  });
});
