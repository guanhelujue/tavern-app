import { beforeEach, describe, expect, it, vi } from 'vitest';
import storage from './novel-workspace-storage.android';

const fakes = vi.hoisted(() => ({
  primary: {
    values: new Map<string, string>(),
    getItem: vi.fn(async (name: string) => fakes.primary.values.get(name) ?? null),
    setItem: vi.fn(async (name: string, value: string) => { fakes.primary.values.set(name, value); }),
    removeItem: vi.fn(async (name: string) => { fakes.primary.values.delete(name); }),
  },
  legacy: {
    values: new Map<string, string>(),
    getItem: vi.fn(async (name: string) => fakes.legacy.values.get(name) ?? null),
    setItem: vi.fn(async (name: string, value: string) => { fakes.legacy.values.set(name, value); }),
    removeItem: vi.fn(async (name: string) => { fakes.legacy.values.delete(name); }),
  },
}));

vi.mock('expo-sqlite/kv-store', () => ({ default: fakes.primary }));
vi.mock('@react-native-async-storage/async-storage', () => ({ default: fakes.legacy }));

describe('Android novel workspace storage', () => {
  beforeEach(() => {
    fakes.primary.values.clear();
    fakes.legacy.values.clear();
    vi.clearAllMocks();
  });

  it('主存储没有值时读取旧 AsyncStorage 格式', async () => {
    fakes.legacy.values.set('workspace', '{"state":{"novels":[]}}');

    await expect(storage.getItem('workspace')).resolves.toBe('{"state":{"novels":[]}}');
    expect(fakes.primary.getItem).toHaveBeenCalledWith('workspace');
    expect(fakes.legacy.getItem).toHaveBeenCalledWith('workspace');
  });

  it('大值只写入主存储，冷读取仍得到完整正文并优先于旧值', async () => {
    const largeSnapshot = `{"state":{"cover":"${'图'.repeat(300_000)}"}}`;
    fakes.legacy.values.set('workspace', 'stale-legacy-value');

    await storage.setItem('workspace', largeSnapshot);
    expect(fakes.primary.setItem).toHaveBeenCalledWith('workspace', largeSnapshot);
    expect(fakes.legacy.setItem).not.toHaveBeenCalled();

    const coldStorage = (await import('./novel-workspace-storage.android')).default;
    await expect(coldStorage.getItem('workspace')).resolves.toBe(largeSnapshot);
    expect(fakes.legacy.getItem).not.toHaveBeenCalled();
  });

  it('主存储读取失败时直接抛出，不回退到旧存储', async () => {
    fakes.legacy.values.set('workspace', 'legacy-value');
    fakes.primary.getItem.mockRejectedValueOnce(new Error('SQLite read failed'));

    await expect(storage.getItem('workspace')).rejects.toThrow('SQLite read failed');
    expect(fakes.legacy.getItem).not.toHaveBeenCalled();
  });

  it('删除先清理旧值，再移除主值，避免旧数据复现', async () => {
    fakes.primary.values.set('workspace', 'primary-value');
    fakes.legacy.values.set('workspace', 'legacy-value');
    const order: string[] = [];
    fakes.legacy.removeItem.mockImplementationOnce(async () => { order.push('legacy'); fakes.legacy.values.delete('workspace'); });
    fakes.primary.removeItem.mockImplementationOnce(async () => { order.push('primary'); fakes.primary.values.delete('workspace'); });

    await storage.removeItem('workspace');
    expect(order).toEqual(['legacy', 'primary']);
    expect(await storage.getItem('workspace')).toBeNull();
  });
});
