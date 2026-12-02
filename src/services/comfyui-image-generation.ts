import type { LocalImageModelId } from '../constants/image-models';
import type {
  ComfyImageOutput,
  GeneratedImageSource,
  ImageGenerationMode,
  ImageGenerationOptions,
} from '../types/image-generation';
import { computeFaceCropBox, type FaceCropBox } from '../utils/character-card-portraits';
import { asRecord } from '../utils/helpers';
import { readNovelImageAsInlineData } from '../utils/novel-images';
import { base64ToBytes, bytesToBase64 } from '../utils/base64';
import { ensureLocalComfyReady } from './local-comfy-launcher';
import { traceImageRequest, withImageRequestTrace, type ImageTraceSettings } from './image-request-trace';

export type ComfyWorkflow = Record<string, {
  class_type: string;
  inputs: Record<string, unknown>;
}>;

export type ComfyApiSettings = ImageTraceSettings & { auth?: string };

export const COMFY_IMAGE_PRESETS = {
  portrait: { width: 768, height: 1024 },
  square: { width: 768, height: 768 },
  landscape: { width: 1024, height: 768 },
  wide: { width: 1024, height: 576 },
  tall: { width: 768, height: 1152 },
} as const;

function imageSize(width = 768, height = 1024) {
  if (![width, height].every((value) => Number.isInteger(value) && value >= 512 && value <= 1536 && value % 32 === 0)
    || width * height > 1024 * 1024) {
    throw new Error('单幕图片的边长须为 512–1536、32 的倍数，总像素不超过 1024×1024。');
  }
  return { width, height };
}

const tiledVae = { tile_size: 512, overlap: 64, temporal_size: 64, temporal_overlap: 8 };
const negativeDefault = 'bad anatomy, extra fingers, watermark, text, logo, collage, panel border';

/** Split a single basemap so each quadrant sees neighboring terrain while being enlarged. */
function addAtlasUpscale(graph: ComfyWorkflow, width: number, height: number, scale = 4) {
  graph['30'] = { class_type: 'UpscaleModelLoader', inputs: { model_name: '4xNomos8k_atd_jpg.safetensors' } };
  graph['31'] = { class_type: 'EmptyImage', inputs: { width: width * 4, height: height * 4, batch_size: 1, color: 0 } };
  const halfWidth = width / 2;
  const halfHeight = height / 2;
  const margin = 32;
  let canvas = '31';
  for (let index = 0; index < 4; index++) {
    const x = (index % 2) * halfWidth;
    const y = Math.floor(index / 2) * halfHeight;
    const left = x ? margin : 0;
    const top = y ? margin : 0;
    const first = 32 + index * 4;
    graph[first] = { class_type: 'ImageCrop', inputs: {
      image: ['9', 0], x: x - left, y: y - top, width: halfWidth + margin, height: halfHeight + margin,
    } };
    graph[first + 1] = { class_type: 'ImageUpscaleWithModel', inputs: { image: [String(first), 0], upscale_model: ['30', 0] } };
    graph[first + 2] = { class_type: 'ImageCrop', inputs: {
      image: [String(first + 1), 0], x: left * 4, y: top * 4, width: halfWidth * 4, height: halfHeight * 4,
    } };
    graph[first + 3] = { class_type: 'ImageCompositeMasked', inputs: {
      destination: [canvas, 0], source: [String(first + 2), 0], x: x * 4, y: y * 4, resize_source: false,
    } };
    canvas = String(first + 3);
  }
  if (scale === 2) {
    graph['50'] = { class_type: 'ImageScale', inputs: {
      image: [canvas, 0], upscale_method: 'lanczos', width: width * 2, height: height * 2, crop: 'disabled',
    } };
    return '50';
  }
  return canvas;
}

/** Build one versioned local workflow; callers never need ComfyUI node IDs. */
export function buildComfyImageWorkflow({
  model, prompt, negativePrompt = negativeDefault, width: requestedWidth, height: requestedHeight,
  seed = Math.floor(Math.random() * 2 ** 48), referenceNames = [], referenceFaceCropBox, denoise, steps, atlasTiled4k = false, atlasUpscale,
}: {
  model: LocalImageModelId;
  prompt: string;
  negativePrompt?: string;
  width?: number;
  height?: number;
  seed?: number;
  referenceNames?: string[];
  /** Optional head-and-neck pixel crop applied to reference 1 on Qwen Image 2.1. */
  referenceFaceCropBox?: FaceCropBox;
  denoise?: number;
  steps?: number;
  atlasTiled4k?: boolean;
  /** Render within the normal latent budget, then enlarge an atlas to 2x or 4x. */
  atlasUpscale?: 2 | 4;
}): { graph: ComfyWorkflow; width: number; height: number; mode: ImageGenerationMode; seed: number } {
  if (atlasUpscale !== undefined && atlasUpscale !== 2 && atlasUpscale !== 4) {
    throw new Error('舆图放大倍率只能是 2 或 4。');
  }
  if (atlasTiled4k && (!requestedWidth || !requestedHeight || Math.max(requestedWidth, requestedHeight) !== 4096)) {
    throw new Error('四分区 4K 地图的长边须为 4096 像素。');
  }
  if (atlasTiled4k && atlasUpscale !== undefined && atlasUpscale !== 4) {
    throw new Error('四分区 4K 地图只能使用 4 倍放大。');
  }
  const upscale = atlasTiled4k ? 4 : atlasUpscale ?? 1;
  if (upscale > 1 && (!requestedWidth || !requestedHeight
    || requestedWidth % upscale !== 0 || requestedHeight % upscale !== 0)) {
    throw new Error('舆图目标尺寸必须能被放大倍率整除。');
  }
  const { width, height } = upscale > 1
    ? imageSize(requestedWidth! / upscale, requestedHeight! / upscale)
    : imageSize(requestedWidth, requestedHeight);
  const mode = referenceNames.length ? 'image-to-image' : 'text-to-image';
  if (!Number.isSafeInteger(seed) || seed < 0) throw new Error('随机种子须为非负安全整数。');
  if (referenceNames.length > (model === 'qwen-image-2.1' ? 4 : 1)) {
    throw new Error(model === 'qwen-image-2.1'
      ? '当前 12GB 工作流每次请求最多使用四张角色参考图，请拆分请求。'
      : 'MOSS 和 Z-Image 当前只支持单张原图重绘；多角色参考请选择 Qwen Image 2.1。');
  }
  if (denoise !== undefined && (!Number.isFinite(denoise) || denoise <= 0 || denoise > 1)) {
    throw new Error('重绘强度须大于 0 且不超过 1。');
  }
  if (steps !== undefined && (!Number.isInteger(steps) || steps < 4 || steps > 80)) {
    throw new Error('采样步数须为 4–80 的整数。');
  }
  const node = (class_type: string, inputs: Record<string, unknown>) => ({ class_type, inputs });
  const graph: ComfyWorkflow = {};
  const isQwen = model === 'qwen-image-2.1';
  const isMoss = model === 'moss-image';
  graph['1'] = isQwen
    ? node('UnetLoaderGGUF', { unet_name: 'qwen-image-2.1-UC-Q6_K.gguf' })
    : node('UNETLoader', { unet_name: isMoss ? 'moss_image_sft_int8_convrot.safetensors' : 'zImageTurbo_turbo.safetensors', weight_dtype: 'default' });
  graph['2'] = node('CLIPLoader', {
    clip_name: isQwen ? 'qwen3vl_8b_int8_convrot.safetensors' : isMoss ? 'qwen3.5_9b_w4a8_gptq.safetensors' : 'qwen_3_4b.safetensors',
    type: isQwen ? 'qwen_image' : isMoss ? 'moss_image' : 'lumina2', device: 'default',
  });
  graph['3'] = node('VAELoader', { vae_name: isQwen ? 'qwen_image_2.1_vae_bf16.safetensors' : isMoss ? 'flux2-vae.safetensors' : 'ae.safetensors' });
  if (isQwen) {
    graph['4'] = node('TextEncodeQwenImage21', {
      clip: ['2', 0], prompt, negative_prompt: negativePrompt,
      // Zero preserves the exact, already fitted reference dimensions. In t2i
      // the encoder's square latent is unused; node 7 owns the requested size.
      resolution: 0, ...(referenceNames.length ? { vae: ['3', 0] } : {}),
    });
    graph['5'] = node('QwenImage21Cache', { model: ['1', 0], device: 'cpu', dtype: 'int8' });
  } else {
    graph['4'] = node('CLIPTextEncode', { clip: ['2', 0], text: prompt });
    graph['5'] = isMoss
      ? node('CLIPTextEncode', { clip: ['2', 0], text: negativePrompt })
      : node('ConditioningZeroOut', { conditioning: ['4', 0] });
    graph['6'] = isMoss
      ? node('SkipLayerGuidanceDiTSimple', { model: ['1', 0], double_layers: '', single_layers: '22', start_percent: 0, end_percent: 1 })
      : node('ModelSamplingAuraFlow', { model: ['1', 0], shift: 3, sampling: 'flow' });
  }
  for (const [index, name] of referenceNames.entries()) {
    const loadId = String(11 + index * 2);
    const fitId = String(12 + index * 2);
    graph[loadId] = node('LoadImage', { image: name });
    let fitSource: [string, number] = [loadId, 0];
    // Only reference-conditioning models (Qwen 2.1) can freely recompose a full-body shot
    // from a head-only reference; VAE img2img models (MOSS / Z-Image) require full-frame pixels.
    if (isQwen && index === 0 && referenceFaceCropBox) {
      const cropId = '21';
      graph[cropId] = node('ImageCrop', {
        image: [loadId, 0],
        x: referenceFaceCropBox.x,
        y: referenceFaceCropBox.y,
        width: referenceFaceCropBox.width,
        height: referenceFaceCropBox.height,
      });
      fitSource = [cropId, 0];
    }
    graph[fitId] = node('TavernFitReference', { image: fitSource, width, height });
    if (isQwen) graph['4'].inputs[`images.image_${index + 1}`] = [fitId, 0];
  }
  let latent: [string, number];
  if (!referenceNames.length) {
    graph['7'] = node(isQwen || isMoss ? 'EmptyFlux2LatentImage' : 'EmptySD3LatentImage', { width, height, batch_size: 1 });
    latent = ['7', 0];
  } else if (isQwen) {
    latent = ['4', 2];
  } else {
    graph['7'] = node('VAEEncodeTiled', { pixels: ['12', 0], vae: ['3', 0], ...tiledVae });
    latent = ['7', 0];
  }
  graph['8'] = node('KSampler', {
    model: [isQwen ? '5' : '6', 0], seed, steps: steps ?? (isQwen ? 40 : isMoss ? 50 : 8),
    cfg: isMoss ? 3 : 1, sampler_name: model === 'z-image' ? 'res_multistep' : 'euler', scheduler: 'simple',
    positive: ['4', 0], negative: isQwen ? ['4', 1] : ['5', 0], latent_image: latent,
    denoise: isQwen || !referenceNames.length ? 1 : denoise ?? (isMoss ? 0.55 : 0.75),
  });
  graph['9'] = node('VAEDecodeTiled', { samples: ['8', 0], vae: ['3', 0], ...tiledVae });
  const output = upscale > 1 ? addAtlasUpscale(graph, width, height, upscale) : '9';
  graph['90'] = node('SaveImage', { images: [output, 0], filename_prefix: `Tavern/Images/${model}/${mode}` });
  return { graph, width: width * upscale, height: height * upscale, mode, seed };
}

export function comfyRoot(baseUrl: string) {
  const root = baseUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '').replace(/\/(?:system_stats|prompt|history|view|upload\/image)$/, '');
  let parsed: URL;
  try { parsed = new URL(root); } catch { throw new Error('请填写有效的 ComfyUI HTTP 地址，例如 http://192.168.1.20:8188。'); }
  if (!/^https?:$/i.test(parsed.protocol) || !parsed.hostname) {
    throw new Error('请填写有效的 ComfyUI HTTP 地址，例如 http://192.168.1.20:8188。');
  }
  if (typeof navigator !== 'undefined' && navigator.product === 'ReactNative') {
    const hostname = parsed.hostname.toLowerCase();
    if (hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '[::1]' || hostname === '::1') {
      throw new Error('手机端不能访问电脑的环回地址，请把 ComfyUI 地址改成电脑局域网 IP，例如 http://192.168.1.20:8188。');
    }
  }
  return root;
}

export function comfyRequestHeaders(settings: ComfyApiSettings): Record<string, string> {
  const key = settings.apiKey?.trim();
  if (!key || settings.auth === 'none') return {};
  if (settings.auth === 'x-api-key' || settings.auth === 'x-goog-api-key') return { [settings.auth]: key };
  return { Authorization: `Bearer ${key}` };
}

function aborted() { const error = new Error('图像任务已停止等待；已提交的 ComfyUI 任务可稍后恢复。'); error.name = 'AbortError'; return error; }

async function jsonRequest(base: string, path: string, settings: ComfyApiSettings, fetchImpl: typeof fetch,
  signal?: AbortSignal, payload?: unknown) {
  const label = path === '/prompt' ? '提交 ComfyUI 工作流' : path === '/queue' ? '查询队列' : '查询任务结果';
  return traceImageRequest(settings.debugTrace,
    { label, url: `${base}${path}`, method: payload === undefined ? 'GET' : 'POST', body: payload }, async (report) => {
      if (signal?.aborted) throw aborted();
      const response = await fetchImpl(`${base}${path}`, {
        method: payload === undefined ? 'GET' : 'POST',
        headers: { ...comfyRequestHeaders(settings), ...(payload === undefined ? {} : { 'Content-Type': 'application/json' }) },
        signal, ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      report(response.status);
      const raw = await response.text();
      let data: Record<string, unknown>;
      try { data = asRecord(JSON.parse(raw)); } catch {
        report(response.status, raw);
        throw new Error(`ComfyUI 返回了无效数据（HTTP ${response.status}）。`);
      }
      report(response.status, data);
      if (!response.ok) {
        const details = asRecord(data.error);
        const nodeErrors = asRecord(data.node_errors);
        const firstNode = asRecord(Object.values(nodeErrors)[0]);
        const firstError = asRecord(Array.isArray(firstNode.errors) ? firstNode.errors[0] : undefined);
        const hint = firstError.details || firstError.message
          ? ` ${String(firstNode.class_type || '工作流节点')}：${String(firstError.details || firstError.message).slice(0, 350)}` : '';
        throw new Error(`ComfyUI 请求失败：${String(details.message || data.error || response.status)}。${hint}`);
      }
      return data;
    });
}

function delay(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) { reject(aborted()); return; }
    const onAbort = () => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(aborted()); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function readImageDimensionsFromBytes(bytes: Uint8Array): { width: number; height: number } | undefined {
  if (bytes.length < 24) return undefined;
  // PNG: 8-byte signature + IHDR chunk (width @ 16..19, height @ 20..23)
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    const width = (bytes[16] << 24) | (bytes[17] << 16) | (bytes[18] << 8) | bytes[19];
    const height = (bytes[20] << 24) | (bytes[21] << 16) | (bytes[22] << 8) | bytes[23];
    if (width > 0 && height > 0) return { width, height };
  }
  // JPEG: SOF0..SOF3 markers
  if (bytes[0] === 0xff && bytes[1] === 0xd8) {
    let offset = 2;
    while (offset + 8 < bytes.length) {
      if (bytes[offset] !== 0xff) break;
      const marker = bytes[offset + 1];
      const length = (bytes[offset + 2] << 8) | bytes[offset + 3];
      if (marker >= 0xc0 && marker <= 0xc3) {
        const height = (bytes[offset + 5] << 8) | bytes[offset + 6];
        const width = (bytes[offset + 7] << 8) | bytes[offset + 8];
        if (width > 0 && height > 0) return { width, height };
      }
      if (length < 2 || marker === 0xda || marker === 0xd9) break;
      offset += 2 + length;
    }
  }
  // WebP: RIFF....WEBP + VP8 / VP8L / VP8X
  if (
    bytes.length >= 30 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    const chunk = String.fromCharCode(bytes[12], bytes[13], bytes[14], bytes[15]);
    if (chunk === 'VP8X') {
      const width = 1 + (bytes[24] | (bytes[25] << 8) | (bytes[26] << 16));
      const height = 1 + (bytes[27] | (bytes[28] << 8) | (bytes[29] << 16));
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === 'VP8 ' && bytes[23] === 0x9d && bytes[24] === 0x01 && bytes[25] === 0x2a) {
      const width = (bytes[26] | (bytes[27] << 8)) & 0x3fff;
      const height = (bytes[28] | (bytes[29] << 8)) & 0x3fff;
      if (width > 0 && height > 0) return { width, height };
    } else if (chunk === 'VP8L' && bytes[20] === 0x2f) {
      const bits = bytes[21] | (bytes[22] << 8) | (bytes[23] << 16) | (bytes[24] << 24);
      const width = (bits & 0x3fff) + 1;
      const height = ((bits >> 14) & 0x3fff) + 1;
      if (width > 0 && height > 0) return { width, height };
    }
  }
  return undefined;
}

async function uploadComfyImageWithMeta(
  uri: string,
  settings: ComfyApiSettings,
  fetchImpl: typeof fetch = globalThis.fetch,
  signal?: AbortSignal,
): Promise<{ name: string; dimensions?: { width: number; height: number } }> {
  const inline = await readNovelImageAsInlineData(uri, signal);
  if (signal?.aborted) throw aborted();
  if (!/^image\/[a-z0-9.+-]+$/i.test(inline.mimeType)) throw new Error('参考文件须为图片。');
  const decoded = base64ToBytes(inline.base64);
  const dimensions = readImageDimensionsFromBytes(decoded);
  const boundary = `tavern-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  // Every header character is ASCII (the filename is fixed and MIME is validated).
  const encodeHeader = (value: string) => Uint8Array.from(value, (char) => char.charCodeAt(0));
  const head = encodeHeader(`--${boundary}\r\nContent-Disposition: form-data; name="image"; filename="tavern-reference.png"\r\nContent-Type: ${inline.mimeType}\r\n\r\n`);
  const tail = encodeHeader(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + decoded.length + tail.length);
  body.set(head);
  body.set(decoded, head.length);
  body.set(tail, head.length + decoded.length);
  const url = `${comfyRoot(settings.baseUrl)}/upload/image`;
  const name = await traceImageRequest(settings.debugTrace, { label: '上传参考图', url, method: 'POST',
    body: { contentType: 'multipart/form-data', filename: 'tavern-reference.png', mimeType: inline.mimeType, bytes: decoded.length } }, async (report) => {
      const response = await fetchImpl(url, {
        method: 'POST', headers: { ...comfyRequestHeaders(settings), 'Content-Type': `multipart/form-data; boundary=${boundary}` },
        body: body.buffer, signal,
      });
      report(response.status);
      const raw = await response.text();
      let data: Record<string, unknown> = {};
      try { data = raw ? asRecord(JSON.parse(raw)) : {}; } catch { data = {}; }
      report(response.status, Object.keys(data).length ? data : raw);
      if (!response.ok || typeof data.name !== 'string') throw new Error(`参考图上传失败（HTTP ${response.status}）。`);
      const subfolder = typeof data.subfolder === 'string' ? data.subfolder : '';
      return subfolder ? `${subfolder}/${data.name}` : data.name;
    });
  return { name, dimensions };
}

export async function uploadComfyImage(uri: string, settings: ComfyApiSettings, fetchImpl: typeof fetch = globalThis.fetch, signal?: AbortSignal) {
  const { name } = await uploadComfyImageWithMeta(uri, settings, fetchImpl, signal);
  return name;
}

export function comfyOutputUrl(baseUrl: string, output: ComfyImageOutput) {
  const params = new URLSearchParams({ filename: output.filename, subfolder: output.subfolder, type: output.type });
  return `${comfyRoot(baseUrl)}/view?${params.toString()}`;
}

/** Only observes this prompt ID; stopping one client never interrupts another user's GPU job. */
export function executeComfyWorkflow(options: Parameters<typeof executeComfyWorkflowRequest>[0]) {
  return withImageRequestTrace(options.apiSettings, 'ComfyUI workflow', 'workflow', undefined,
    (debugTrace) => executeComfyWorkflowRequest({ ...options, apiSettings: { ...options.apiSettings, debugTrace } }));
}

async function executeComfyWorkflowRequest({ apiSettings, graph, resumePromptId, fetchImpl = globalThis.fetch,
  signal, onSubmitted, onProgress, outputNodeId = '90', timeoutMs = 20 * 60_000, pollIntervalMs = 1500,
}: {
  apiSettings: ComfyApiSettings;
  graph?: ComfyWorkflow;
  resumePromptId?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onSubmitted?: ImageGenerationOptions['onSubmitted'];
  onProgress?: ImageGenerationOptions['onProgress'];
  outputNodeId?: string;
  timeoutMs?: number;
  pollIntervalMs?: number;
}): Promise<{ source: GeneratedImageSource; promptId: string; output: ComfyImageOutput }> {
  const base = comfyRoot(apiSettings.baseUrl);
  let promptId = resumePromptId;
  if (promptId) apiSettings.debugTrace?.progress('恢复已有任务，不重复提交工作流', promptId);
  if (!promptId) {
    if (!graph) throw new Error('缺少生图工作流。');
    const response = await jsonRequest(base, '/prompt', apiSettings, fetchImpl, signal, {
      prompt: graph, client_id: `tavern-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    });
    if (typeof response.prompt_id !== 'string') throw new Error('ComfyUI 未返回任务编号。');
    promptId = response.prompt_id;
    apiSettings.debugTrace?.progress('已提交 ComfyUI 工作流', promptId);
    await onSubmitted?.(promptId);
  }
  onProgress?.({ phase: 'queued', promptId, message: '已进入 ComfyUI 队列' });
  const deadline = Date.now() + timeoutMs;
  let polls = 0;
  let missingResumeChecks = 0;
  let consecutivePollErrors = 0;
  while (Date.now() < deadline) {
    if (signal?.aborted) throw aborted();
    let history: Record<string, unknown>;
    try {
      history = await jsonRequest(base, `/history/${encodeURIComponent(promptId)}`, apiSettings, fetchImpl, signal);
      consecutivePollErrors = 0;
    } catch (pollError) {
      if (signal?.aborted || ++consecutivePollErrors >= 4) throw pollError;
      await delay(pollIntervalMs, signal);
      continue;
    }
    const item = asRecord(history[promptId]);
    const status = asRecord(item.status);
    if (status.status_str === 'error') {
      const messages = Array.isArray(status.messages) ? status.messages : [];
      const failure = messages.find((message) => Array.isArray(message) && message[0] === 'execution_error');
      const details = Array.isArray(failure) ? asRecord(failure[1]) : {};
      const failureError = new Error(`ComfyUI 生成失败：${String(details.exception_message || '请检查工作流与模型加载日志。')}`);
      failureError.name = 'ComfyExecutionError';
      throw failureError;
    }
    const images = asRecord(asRecord(item.outputs)[outputNodeId]).images;
    if (status.status_str === 'success' && Array.isArray(images) && images.length) {
      const file = asRecord(images[0]);
      if (typeof file.filename !== 'string') throw new Error('ComfyUI 输出缺少文件名。');
      const output = { filename: file.filename, subfolder: String(file.subfolder ?? ''), type: String(file.type ?? 'output') };
      onProgress?.({ phase: 'saving', promptId, message: '下载生成图片' });
      const source = await traceImageRequest(apiSettings.debugTrace,
        { label: '下载生成图片', url: comfyOutputUrl(base, output) }, async (report) => {
          const response = await fetchImpl(comfyOutputUrl(base, output), { headers: comfyRequestHeaders(apiSettings), signal });
          report(response.status);
          if (!response.ok) throw new Error(`生成图片下载失败（HTTP ${response.status}），可恢复此任务重试下载。`);
          const bytes = new Uint8Array(await response.arrayBuffer());
          report(response.status, { ...output, bytes: bytes.length, mimeType: response.headers.get('content-type') });
          return { base64: bytesToBase64(bytes), mimeType: response.headers.get('content-type')?.split(';')[0] || 'image/png' };
        });
      return { source, promptId, output };
    }
    if (status.status_str === 'success' || status.completed === true) {
      const error = new Error(status.status_str === 'success'
        ? 'ComfyUI 任务完成但没有返回图片，请重试该幕。'
        : 'ComfyUI 任务被中断，请重试该幕。');
      error.name = 'ComfyExecutionError';
      throw error;
    }
    if (polls++ % 3 === 0) {
      let queue: Record<string, unknown>;
      try {
        queue = await jsonRequest(base, '/queue', apiSettings, fetchImpl, signal);
        consecutivePollErrors = 0;
      } catch (pollError) {
        if (signal?.aborted || ++consecutivePollErrors >= 4) throw pollError;
        await delay(pollIntervalMs, signal);
        continue;
      }
      const running = Array.isArray(queue.queue_running) && queue.queue_running.some((job) => Array.isArray(job) && job[1] === promptId);
      const queued = Array.isArray(queue.queue_pending) && queue.queue_pending.some((job) => Array.isArray(job) && job[1] === promptId);
      if (resumePromptId && !Object.keys(item).length && !running && !queued) {
        if (++missingResumeChecks >= 2) {
          const error = new Error('ComfyUI 找不到已保存的任务，服务可能已重启。请继续生成以重新提交这一幕。');
          error.name = 'ComfyExecutionError';
          throw error;
        }
      } else { missingResumeChecks = 0; }
      onProgress?.({ phase: running ? 'generating' : 'queued', promptId, message: running ? 'ComfyUI 正在生成' : '等待前面的图像任务完成' });
    }
    await delay(pollIntervalMs, signal);
  }
  throw new Error(`图像任务等待超时，可凭任务编号 ${promptId} 恢复，无需重复提交。`);
}

export function generateComfyImage(options: Parameters<typeof generateComfyImageRequest>[0]) {
  return withImageRequestTrace(options.apiSettings, options.model, 'generation', options.prompt,
    (debugTrace) => generateComfyImageRequest({ ...options, apiSettings: { ...options.apiSettings, debugTrace } }));
}

async function generateComfyImageRequest({ apiSettings, model, prompt, fetchImpl = globalThis.fetch, signal,
  referenceImageUri, referenceImageUris, referenceFaceCrop, width, height, negativePrompt, seed, denoise, steps, atlasTiled4k, atlasUpscale,
  resumePromptId, onSubmitted, onProgress,
}: ImageGenerationOptions & {
  apiSettings: ComfyApiSettings;
  model: LocalImageModelId;
  prompt: string;
  atlasUpscale?: 2 | 4;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}) {
  const uris = [...new Set([referenceImageUri, ...(referenceImageUris ?? [])].filter((uri): uri is string => Boolean(uri?.trim())).map((uri) => uri.trim()))];
  // Validate before uploading. A resumed job needs no reference-image re-upload.
  const preview = buildComfyImageWorkflow({ model, prompt, width, height, negativePrompt, seed, denoise, steps, atlasTiled4k, atlasUpscale, referenceNames: uris.map((_, index) => `reference-${index}.png`) });
  await ensureLocalComfyReady({ baseUrl: apiSettings.baseUrl, headers: comfyRequestHeaders(apiSettings), fetchImpl, signal, onProgress, debugTrace: apiSettings.debugTrace });
  let graph = preview.graph;
  if (!resumePromptId && uris.length) {
    onProgress?.({ phase: 'uploading', message: '上传角色原图' });
    const uploaded: { name: string; dimensions?: { width: number; height: number } }[] = [];
    for (const uri of uris) uploaded.push(await uploadComfyImageWithMeta(uri, apiSettings, fetchImpl, signal));
    const firstDims = uploaded[0]?.dimensions;
    const referenceFaceCropBox = referenceFaceCrop && model === 'qwen-image-2.1' && firstDims
      ? computeFaceCropBox(
          firstDims.width,
          firstDims.height,
          typeof referenceFaceCrop === 'object' ? referenceFaceCrop : undefined,
        )
      : undefined;
    graph = buildComfyImageWorkflow({
      model, prompt, width, height, negativePrompt, seed: preview.seed, denoise, steps, atlasTiled4k, atlasUpscale,
      referenceNames: uploaded.map((item) => item.name),
      referenceFaceCropBox,
    }).graph;
  }
  const result = await executeComfyWorkflow({ apiSettings, graph, resumePromptId, fetchImpl, signal, onSubmitted, onProgress });
  return { ...result, width: preview.width, height: preview.height, seed: preview.seed, mode: preview.mode };
}
