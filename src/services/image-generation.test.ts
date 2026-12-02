import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';

import { persistGeneratedImage, readNovelImageAsInlineData } from '../utils/novel-images';

import { generateImage, generateImagePreview } from './image-generation';

vi.mock('../utils/novel-images', () => ({
  persistGeneratedImage: vi.fn(async () => 'file:///generated.png'),
  readNovelImageAsInlineData: vi.fn(),
}));

describe('Gemini image generation request', () => {
  it('sends OFF safety settings for every configured category', async () => {
    const fetchImpl = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }],
    }), { status: 200 }));

    await generateImage({
      apiSettings: {
        baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
        protocol: 'google-generate-content',
      },
      model: 'gemini-2.5-flash-image', purpose: 'portrait', prompt: 'portrait', fetchImpl,
    });

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.safetySettings).toEqual(expect.arrayContaining([
      { category: 'HARM_CATEGORY_SEXUALLY_EXPLICIT', threshold: 'OFF' },
    ]));
    expect(body.safetySettings.every((setting: { threshold: string }) => setting.threshold === 'OFF')).toBe(true);
  });

  it('passes native resolution to Gemini image generation when requested', async () => {
    const fetchImpl = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }],
    }), { status: 200 }));

    await generateImage({
      apiSettings: {
        baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
        protocol: 'google-generate-content',
      },
      model: 'gemini-nano-banana-2.1', purpose: 'map', prompt: '底图', imageSize: '4K', fetchImpl,
    });

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    expect(body.generationConfig).toMatchObject({
      responseModalities: ['TEXT', 'IMAGE'], imageConfig: { imageSize: '4K' },
    });
  });

  it('records dimensions from Gemini inline PNG bytes instead of requested size', async () => {
    const pngHeader = Uint8Array.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52,
      0, 0, 0x07, 0x80, 0, 0, 0x04, 0x38,
    ]);
    const base64 = Buffer.from(pngHeader).toString('base64');
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: base64 } }] } }],
    }), { status: 200 }));
    const result = await generateImage({
      apiSettings: { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key', protocol: 'google-generate-content' },
      model: 'gemini-nano-banana-2.1', purpose: 'map', prompt: '底图', imageSize: '4K', fetchImpl,
    });
    expect(result).toMatchObject({ width: 1920, height: 1080 });
  });

  it('locks only the face when a reference image is attached', async () => {
    vi.mocked(readNovelImageAsInlineData).mockResolvedValueOnce({
      base64: 'ZmFrZQ==',
      dataUri: 'data:image/png;base64,ZmFrZQ==',
      mimeType: 'image/png',
    });
    const fetchImpl = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }],
    }), { status: 200 }));

    await generateImage({
      apiSettings: {
        baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
        protocol: 'google-generate-content',
      },
      model: 'gemini-2.5-flash-image', purpose: 'portrait', prompt: 'portrait',
      referenceImageUri: 'file:///reference.png', fetchImpl,
    });

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    const text = body.contents[0].parts.find((part: { text?: string }) => part.text)?.text ?? '';
    expect(text).toContain('只用于锁定目标人物的脸部身份');
    expect(text).toContain('发型、服装、姿势、体态与场景均按当前提示词重新生成');
  });

  it('uses explicit anti-nudity reference rules when generating a public portrait from a private reference', async () => {
    vi.mocked(readNovelImageAsInlineData).mockResolvedValueOnce({
      base64: 'ZmFrZQ==',
      dataUri: 'data:image/png;base64,ZmFrZQ==',
      mimeType: 'image/png',
    });
    const fetchImpl = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }],
    }), { status: 200 }));

    await generateImage({
      apiSettings: {
        baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key',
        protocol: 'google-generate-content',
      },
      model: 'gemini-2.5-flash-image', purpose: 'portrait', prompt: '日常全身照',
      referenceImageUri: 'file:///private.png', referenceDirection: 'private-to-public',
      width: 768, height: 1024, imageSize: '1K', fetchImpl,
    });

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    const text = body.contents[0].parts.find((part: { text?: string }) => part.text)?.text ?? '';
    expect(text).toContain('严禁延续参考图的无衣着状态');
    expect(body.generationConfig.imageConfig.aspectRatio).toBe('3:4');
  });

  it('passes the request cancellation signal into reference-image reading', async () => {
    const signal = new AbortController().signal;
    vi.mocked(readNovelImageAsInlineData).mockResolvedValueOnce({
      base64: 'ZmFrZQ==', dataUri: 'data:image/png;base64,ZmFrZQ==', mimeType: 'image/png',
    });
    const fetchImpl = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }],
    }), { status: 200 }));

    await generateImage({
      apiSettings: { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key', protocol: 'google-generate-content' },
      model: 'gemini-2.5-flash-image', purpose: 'portrait', prompt: 'portrait',
      referenceImageUri: 'https://example.test/reference.png', fetchImpl, signal,
    });

    expect(readNovelImageAsInlineData).toHaveBeenCalledWith('https://example.test/reference.png', signal);
  });

  it('uses map geography rules instead of face identity rules for a map reference', async () => {
    vi.mocked(readNovelImageAsInlineData).mockResolvedValueOnce({
      base64: 'ZmFrZQ==', dataUri: 'data:image/png;base64,ZmFrZQ==', mimeType: 'image/png',
    });
    vi.mocked(persistGeneratedImage).mockClear();
    const fetchImpl = vi.fn(async (_input: unknown, _init?: RequestInit) => new Response(JSON.stringify({
      candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }],
    }), { status: 200 }));

    await generateImage({
      apiSettings: { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key', protocol: 'google-generate-content' },
      model: 'gemini-2.5-flash-image', purpose: 'map', prompt: '绘制整体山河舆图',
      referenceImageUri: 'file:///map-reference.png', fetchImpl,
    });

    const body = JSON.parse(String(fetchImpl.mock.calls[0]?.[1]?.body));
    const text = body.contents[0].parts.find((part: { text?: string }) => part.text)?.text ?? '';
    expect(text).toContain('继承地理方位、轮廓、水系、边界、相邻关系和制图风格');
    expect(text).not.toContain('身份参考图规则');
    expect(persistGeneratedImage).toHaveBeenCalledWith(expect.anything(), 'map');
  });
});

describe('image protocol routing', () => {
  it('previews images from independent GPT and Gemini proxy connections over HTTP on the native code path', async () => {
    const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
    const calls: { path: string; key?: string; otherKey?: string; model?: string }[] = [];
    const server = createServer(async (request, response) => {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const body = JSON.parse(raw);
      calls.push({ path: request.url!, key: request.headers.authorization,
        otherKey: request.headers['x-goog-api-key'] as string | undefined, model: body.model });
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(body.contents
        ? { candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: png } }] } }] }
        : { data: [{ b64_json: png }] }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const root = `http://127.0.0.1:${(server.address() as AddressInfo).port}/gateway`;
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    vi.stubGlobal('atob', undefined);
    vi.mocked(persistGeneratedImage).mockClear();
    try {
      const gpt = await generateImagePreview({ apiSettings: { baseUrl: `${root}/v1`, apiKey: 'gpt-test', protocol: 'openai-images' },
        model: 'private-gpt-alias', purpose: 'portrait', prompt: 'teapot' });
      const gemini = await generateImagePreview({ apiSettings: { baseUrl: `${root}/v1beta`, apiKey: 'gemini-test',
        protocol: 'google-generate-content', auth: 'bearer' }, model: 'private-gemini-alias', purpose: 'map', prompt: 'teapot' });
      expect(calls).toEqual([
        { path: '/gateway/v1/images/generations', key: 'Bearer gpt-test', model: 'private-gpt-alias' },
        { path: '/gateway/v1beta/models/private-gemini-alias:generateContent', key: 'Bearer gemini-test' },
      ]);
      for (const result of [gpt, gemini]) expect(result).toMatchObject({ uri: `data:image/png;base64,${png}`, width: 1, height: 1 });
      expect(persistGeneratedImage).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('honors manual authentication with an automatic model and parses chat image_url data URIs', async () => {
    const uri = 'data:image/jpeg;base64,ZmFrZQ==';
    const fetchImpl = vi.fn(async (_url: unknown, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get('authorization')).toBeNull();
      expect(headers.get('x-api-key')).toBe('custom-key');
      return Response.json({ choices: [{ message: { images: [{ image_url: { url: uri } }] } }] });
    });
    const result = await generateImagePreview({ apiSettings: { baseUrl: 'https://proxy.example/svc/v1/chat/completions',
      apiKey: 'custom-key', protocol: 'auto', auth: 'x-api-key' }, model: 'custom-image', purpose: 'map', prompt: 'teapot', fetchImpl });
    expect(fetchImpl).toHaveBeenCalledWith('https://proxy.example/svc/v1/chat/completions', expect.anything());
    expect(result.uri).toBe(uri);
  });
  it('rejects a missing model for a remote provider instead of silently using Qwen', async () => {
    await expect(generateImage({
      apiSettings: { baseUrl: 'https://proxy.example/v1', apiKey: 'proxy-key', protocol: 'openai-compatible', auth: 'bearer' },
      purpose: 'portrait', prompt: 'portrait', fetchImpl: vi.fn(),
    })).rejects.toThrow('模型 ID');
  });
  it('keeps an explicitly remote protocol when the model id matches a local preset', async () => {
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe('qwen-image-2.1');
      return new Response(JSON.stringify({ choices: [{ message: { content: 'data:image/png;base64,ZmFrZQ==' } }] }), { status: 200 });
    });
    await generateImage({
      apiSettings: {
        baseUrl: 'https://proxy.example/v1', apiKey: 'proxy-key',
        protocol: 'openai-compatible', auth: 'bearer',
      },
      model: 'qwen-image-2.1', purpose: 'portrait', prompt: 'portrait', fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledWith('https://proxy.example/v1/chat/completions', expect.anything());
  });

  it('uses an explicit remote API key even when the model id is a local preset', async () => {
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer proxy-key');
      return new Response(JSON.stringify({ choices: [{ message: { content: 'data:image/png;base64,ZmFrZQ==' } }] }), { status: 200 });
    });
    await generateImage({
      apiSettings: {
        baseUrl: 'https://proxy.example/v1', apiKey: 'proxy-key',
        protocol: 'openai-compatible', auth: 'auto',
      },
      model: 'qwen-image-2.1', purpose: 'portrait', prompt: 'portrait', fetchImpl,
    });
  });

  it('uses the OpenAI Images endpoint and response shape', async () => {
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer proxy-key');
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'gpt-image-2', n: 1 });
      return new Response(JSON.stringify({ data: [{ b64_json: 'ZmFrZQ==' }] }), { status: 200 });
    });
    await generateImage({
      apiSettings: { baseUrl: 'https://proxy.example/v1', apiKey: 'proxy-key', protocol: 'openai-images', auth: 'bearer' },
      model: 'gpt-image-2', purpose: 'portrait', prompt: 'portrait', fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledWith('https://proxy.example/v1/images/generations', expect.anything());
  });

  it('uses OpenAI Images edits multipart for a map reference', async () => {
    vi.mocked(readNovelImageAsInlineData).mockResolvedValueOnce({
      base64: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      dataUri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      mimeType: 'image/png',
    });
    const fetchImpl = vi.fn(async (input: unknown, init?: RequestInit) => {
      expect(input).toBe('https://proxy.example/v1/images/edits');
      expect(init?.body).toBeInstanceOf(FormData);
      const form = init?.body as FormData;
      expect(form.get('model')).toBe('gpt-image-2');
      expect(form.get('size')).toBe('2048x1360');
      expect(form.get('image[]')).toBeTruthy();
      return new Response(JSON.stringify({ data: [{ b64_json: 'ZmFrZQ==' }] }), { status: 200 });
    });
    await generateImage({
      apiSettings: { baseUrl: 'https://proxy.example/v1/images/generations', apiKey: 'proxy-key', protocol: 'openai-images', auth: 'bearer' },
      model: 'gpt-image-2', purpose: 'map', prompt: '绘制区域地图', width: 1800, height: 1200, imageSize: '2K',
      referenceImageUri: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', fetchImpl,
    });
  });

  it('uses the OpenAI Responses image tool endpoint and output result', async () => {
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'gpt-5.5', tools: [{ type: 'image_generation' }] });
      return new Response(JSON.stringify({ output: [{ type: 'image_generation_call', result: 'ZmFrZQ==' }] }), { status: 200 });
    });
    await generateImage({
      apiSettings: { baseUrl: 'https://proxy.example/v1', apiKey: 'proxy-key', protocol: 'openai-responses-image', auth: 'bearer' },
      model: 'gpt-5.5', purpose: 'portrait', prompt: 'portrait', fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledWith('https://proxy.example/v1/responses', expect.anything());
  });

  it('still infers Gemini native protocol when protocol is auto', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: 'image/png', data: 'ZmFrZQ==' } }] } }] }), { status: 200 }));
    await generateImage({
      apiSettings: { baseUrl: 'https://generativelanguage.googleapis.com', apiKey: 'test-key', protocol: 'auto', auth: 'auto' },
      model: 'gemini-2.5-flash-image', purpose: 'portrait', prompt: 'portrait', fetchImpl,
    });
    expect(fetchImpl).toHaveBeenCalledWith('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-image:generateContent', expect.objectContaining({
      headers: expect.objectContaining({ 'x-goog-api-key': 'test-key' }),
    }));
  });

  it('allows native remote providers and ComfyUI to reach their configured service', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ data: [{ b64_json: 'ZmFrZQ==' }] })));
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    try {
      await generateImage({
        apiSettings: { baseUrl: 'https://proxy.example/v1', apiKey: '', protocol: 'openai-images', auth: 'none' },
        model: 'gpt-image-1', purpose: 'portrait', prompt: 'portrait', fetchImpl,
      });
      expect(fetchImpl).toHaveBeenCalledWith('https://proxy.example/v1/images/generations', expect.anything());

      const comfyFetch = vi.fn(async (url: Parameters<typeof fetch>[0]) => {
        const path = new URL(String(url)).pathname;
        if (path === '/system_stats') return new Response(JSON.stringify({ system: { comfyui_version: 'test' } }));
        if (path === '/prompt') return new Response(JSON.stringify({ prompt_id: 'native' }));
        if (path === '/history/native') return new Response(JSON.stringify({ native: { status: { status_str: 'success' }, outputs: { '90': { images: [{ filename: 'out.png' }] } } } }));
        if (path === '/view') return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
        throw new Error(`unexpected ${path}`);
      });
      await generateImage({
        apiSettings: { baseUrl: 'http://192.168.3.6:8188', apiKey: '', protocol: 'comfyui', auth: 'none' },
        model: 'qwen-image-2.1', purpose: 'portrait', prompt: 'portrait', fetchImpl: comfyFetch,
      });
      expect(comfyFetch).toHaveBeenCalledWith(expect.stringContaining('192.168.3.6:8188'), expect.anything());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('uploads a native reference image to the LAN ComfyUI and downloads its result without launching a bridge', async () => {
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('btoa', undefined);
    vi.mocked(persistGeneratedImage).mockClear();
    vi.mocked(readNovelImageAsInlineData).mockResolvedValueOnce({
      mimeType: 'image/png', base64: 'AQIDBA==', dataUri: 'data:image/png;base64,AQIDBA==',
    });
    const calls: string[] = [];
    const origins: string[] = [];
    const fetchImpl = vi.fn(async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const parsed = new URL(String(url));
      calls.push(parsed.pathname);
      origins.push(parsed.origin);
      if (parsed.pathname === '/upload/image') {
        const body = new TextDecoder().decode(new Uint8Array(init?.body as ArrayBuffer));
        expect(body).toContain('tavern-reference.png');
        return new Response(JSON.stringify({ name: 'actor.png' }));
      }
      if (parsed.pathname === '/prompt') return new Response(JSON.stringify({ prompt_id: 'native-reference' }));
      if (parsed.pathname === '/history/native-reference') {
        return new Response(JSON.stringify({ 'native-reference': {
          status: { status_str: 'success' }, outputs: { '90': { images: [{ filename: 'out.png' }] } },
        } }));
      }
      if (parsed.pathname === '/view') return new Response(new Uint8Array([137, 80, 78, 71]), { headers: { 'content-type': 'image/png' } });
      throw new Error(`unexpected ${parsed.pathname}`);
    });
    try {
      await generateImage({
        apiSettings: { baseUrl: 'http://192.168.1.20:8188', apiKey: '', protocol: 'comfyui', auth: 'none' },
        model: 'qwen-image-2.1', purpose: 'portrait', prompt: 'portrait', referenceImageUri: 'file:///actor.png', fetchImpl,
      });
      expect(calls).toEqual(['/upload/image', '/prompt', '/history/native-reference', '/view']);
      expect(origins.every((origin) => origin === 'http://192.168.1.20:8188')).toBe(true);
      expect(calls).not.toContain('/api/local-comfy');
      expect(calls.every((path) => path !== '/api/local-comfy')).toBe(true);
      expect(persistGeneratedImage).toHaveBeenCalledWith(expect.objectContaining({ mimeType: 'image/png' }), 'portrait');
    } finally { vi.unstubAllGlobals(); }
  });
});
