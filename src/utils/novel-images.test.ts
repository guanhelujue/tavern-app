import { afterEach, describe, expect, it, vi } from 'vitest';
import { Platform } from 'react-native';
import { MAX_REMOTE_IMAGE_BYTES, persistGeneratedImage, readNovelImageAsInlineData } from './novel-images';

const { readLocal } = vi.hoisted(() => ({ readLocal: vi.fn(async () => 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=') }));
const { download, remove } = vi.hoisted(() => ({ download: vi.fn(), remove: vi.fn() }));

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));
vi.mock('expo-image-picker', () => ({}));
vi.mock('expo-file-system/legacy', () => ({
  EncodingType: { Base64: 'base64' },
  documentDirectory: 'file:///app/',
  readAsStringAsync: readLocal,
  makeDirectoryAsync: vi.fn(),
  getInfoAsync: vi.fn(async () => ({ exists: true })),
  downloadAsync: download,
  deleteAsync: remove,
}));

describe('remote novel image reads', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('uses the actual image signature instead of a misleading response MIME type', async () => {
    const fetchMock = vi.fn(async () => new Response(
      new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      { headers: { 'content-type': 'text/html' } },
    ));
    vi.stubGlobal('fetch', fetchMock);

    await expect(readNovelImageAsInlineData('https://example.test/reference')).resolves.toMatchObject({ mimeType: 'image/png' });
  });

  it('reads SVG bytes from a local stored path with the SVG MIME type', async () => {
    await expect(readNovelImageAsInlineData('novel-images/map.svg')).resolves.toMatchObject({ mimeType: 'image/svg+xml', base64: 'PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciLz4=' });
    expect(readLocal).toHaveBeenCalled();
  });

  it('rejects local files outside the novel-images directory', async () => {
    readLocal.mockClear();
    await expect(readNovelImageAsInlineData('file:///app/SQLite/tavern-v1.db')).rejects.toThrow('应用图片目录之外');
    await expect(readNovelImageAsInlineData('novel-images/../SQLite/tavern-v1.db')).rejects.toThrow('应用图片目录之外');
    expect(readLocal).not.toHaveBeenCalled();
  });

  it('enforces the byte limit when the remote response omits content-length', async () => {
    const cancel = vi.fn();
    let pulls = 0;
    const fetchMock = vi.fn(async () => new Response(new ReadableStream({
      pull(controller) {
        if (pulls++ === 0) controller.enqueue(new Uint8Array([0xff, 0xd8, 0xff]));
        else controller.enqueue(new Uint8Array(MAX_REMOTE_IMAGE_BYTES));
      },
      cancel,
    })));
    vi.stubGlobal('fetch', fetchMock);

    await expect(readNovelImageAsInlineData('https://example.test/unknown-size')).rejects.toThrow('20 MB');
    expect(cancel).toHaveBeenCalled();
  });

  it('rejects an unstreamable response without a trusted content-length before buffering it', async () => {
    const arrayBuffer = vi.fn();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      headers: new Headers(),
      body: null,
      arrayBuffer,
    })));

    await expect(readNovelImageAsInlineData('https://example.test/no-stream')).rejects.toThrow('不支持安全的受限读取');
    expect(arrayBuffer).not.toHaveBeenCalled();
  });

  it('rejects a non-image before it can be forwarded', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not an image', { headers: { 'content-type': 'image/jpeg' } })));
    await expect(readNovelImageAsInlineData('https://example.test/photo')).rejects.toThrow('受支持的图片格式');
  });

  it('passes cancellation through to the actual remote fetch', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBe(controller.signal);
      return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
    });
    vi.stubGlobal('fetch', fetchMock);

    const pending = readNovelImageAsInlineData('https://example.test/cancel', controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  });
});

it('saves a proxy image URL on Android and discards an expired download', async () => {
  const previous = Platform.OS;
  Platform.OS = 'android';
  const source = { uri: 'https://cdn.example/image/42' };
  try {
    download.mockResolvedValueOnce({ status: 200 }).mockResolvedValueOnce({ status: 403 });
    await expect(persistGeneratedImage(source, 'portrait')).resolves.toMatch(/^novel-images\/generated-portrait-/);
    await expect(persistGeneratedImage(source, 'portrait')).rejects.toThrow('HTTP 403');
    expect(remove).toHaveBeenCalledWith(download.mock.calls[1][1], { idempotent: true });
  } finally {
    Platform.OS = previous;
  }
});
