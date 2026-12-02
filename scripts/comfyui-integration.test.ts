/** Opt-in hardware smoke test: COMFY_INTEGRATION=1 npm exec vitest -- run scripts/comfyui-integration.test.ts */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { buildComfyImageWorkflow } from '../src/services/comfyui-image-generation';
import { generateImage } from '../src/services/image-generation';
import { LOCAL_IMAGE_MODEL_IDS } from '../src/constants/image-models';
import type { GeneratedImageSource } from '../src/types/image-generation';

const io = vi.hoisted(() => ({ counter: 0, directory: '' }));
vi.mock('../src/services/llm', () => ({ requestCompletionWithUsage: vi.fn() }));
vi.mock('../src/utils/novel-images', () => ({
  readNovelImageAsInlineData: async (uri: string) => {
    if (uri.startsWith('data:')) {
      const match = uri.match(/^data:([^;,]+);base64,(.+)$/s);
      if (!match) throw new Error('Unsupported inline image');
      return { mimeType: match[1], base64: match[2] };
    }
    return { mimeType: 'image/png', base64: (await readFile(uri.startsWith('file:') ? fileURLToPath(uri) : uri)).toString('base64') };
  },
  persistGeneratedImage: async (source: GeneratedImageSource) => {
    if (!source.base64) throw new Error('Expected binary image source');
    const path = resolve(io.directory, `image-${String(++io.counter).padStart(2, '0')}.png`);
    await writeFile(path, Buffer.from(source.base64, 'base64'));
    return pathToFileURL(path).href;
  },
}));

const active = process.env.COMFY_INTEGRATION === '1' || process.env.COMFY_RERENDER === '1';
const baseUrl = process.env.COMFY_BASE_URL || 'http://127.0.0.1:8188';
const apiSettings = { baseUrl, apiKey: '', protocol: 'comfyui' as const, auth: 'none' as const };
const reference = pathToFileURL(resolve('output/real-photo-img2img-20261023/reference.png')).href;

async function pngSize(uri: string) {
  const bytes = await readFile(fileURLToPath(uri));
  expect(bytes.subarray(0, 8).toString('hex')).toBe('89504e470d0a1a0a');
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
}

describe.skipIf(!active)('real local image integration', () => {
  it.skipIf(process.env.COMFY_INTEGRATION !== '1')('runs all six routes and plans/renders photorealistic daily and battle pages', async () => {
    io.directory = resolve('output/comfy-integration-20261024');
    await mkdir(io.directory, { recursive: true });
    const records: object[] = [];
    const record = async (row: object) => {
      records.push(row);
      await writeFile(resolve(io.directory, 'routes.json'), JSON.stringify(records, null, 2));
    };
    // Export the exact production graphs, rather than maintaining a second set of templates.
    for (const model of LOCAL_IMAGE_MODEL_IDS) {
      const directory = resolve('integrations/comfyui/workflows', model);
      await mkdir(directory, { recursive: true });
      for (const withImage of [false, true]) {
        const built = buildComfyImageWorkflow({ model, prompt: withImage
          ? 'Keep the identity of the person in the reference photograph. A live-action medium shot of the same young man in a light blue sweatshirt sitting on a wooden park bench and reading an open paperback book, looking down at the pages, daylight, realistic photography.'
          : 'A photorealistic portrait of an adult East Asian man aged 24, short black hair, light blue sweatshirt, dark trousers, natural skin texture, soft daylight, a quiet park background, one person, no text.', seed: 20261024, referenceNames: withImage ? ['tavern-reference.png'] : [] });
        await writeFile(resolve(directory, `${built.mode}.api.json`), JSON.stringify(built.graph, null, 2));
      }
    }
    // Keep the original identity reference for story shots. Also exercise the character t2i entry.
    for (const model of LOCAL_IMAGE_MODEL_IDS) {
      for (const withImage of [false, true]) {
        const graph = buildComfyImageWorkflow({ model, prompt: 'placeholder', referenceNames: withImage ? ['tavern-reference.png'] : [], seed: 20261024 });
        const saved = JSON.parse(await readFile(resolve('integrations/comfyui/workflows', model, `${graph.mode}.api.json`), 'utf8'));
        const started = Date.now();
        console.log(`START ${model} ${graph.mode}`);
        const result = await generateImage({ apiSettings, model, purpose: withImage ? 'scene' : 'portrait', prompt: saved['4'].inputs.prompt || saved['4'].inputs.text,
          width: 768, height: 1024, seed: 20261024,
          referenceImageUri: withImage ? reference : undefined,
          onSubmitted: async (promptId) => { await writeFile(resolve(io.directory, 'pending.json'), JSON.stringify({ model, mode: graph.mode, promptId })); },
        });
        expect(result.mode).toBe(graph.mode);
        expect(await pngSize(result.uri)).toEqual({ width: 768, height: 1024 });
        await record({ seconds: Math.round((Date.now() - started) / 1000), ...result });
        console.log(`PASS ${model} ${graph.mode} ${Math.round((Date.now() - started) / 1000)}s`);
      }
    }
  }, 1_200_000);
});
