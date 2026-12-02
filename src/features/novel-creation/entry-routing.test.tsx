import { describe, expect, it, vi } from 'vitest';
import CreateRoute from '@/app/novel/create';

const fixture = vi.hoisted(() => ({ params: {} as { draftId?: string; novelId?: string } }));
vi.mock('expo-router', () => ({ Redirect: 'redirect', useLocalSearchParams: () => fixture.params }));
vi.mock('./CreateNovelScreen', () => ({ default: 'current-creation-screen' }));

describe('unified novel entry', () => {
  it('keeps one canonical creation screen', () => {
    fixture.params = {};
    expect(CreateRoute().type).toBe('current-creation-screen');
    expect(CreateRoute().type).toBe('current-creation-screen');
  });

  it('opens saved shelf drafts in the canonical settings page', () => {
    fixture.params = { draftId: 'old-draft' };
    expect(CreateRoute().props.href).toBe('/novel/edit/old-draft');
  });
});
