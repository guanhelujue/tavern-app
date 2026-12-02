import { DEFAULT_IMAGE_MODEL, resolveImageModelProtocol, LOCAL_IMAGE_MODEL_IDS, type LocalImageModelId } from '../constants/image-models';
import type { ComfyImageOutput, GeneratedImageSource, ImageGenerationMode, ImageGenerationOptions, ImageGenerationPurpose, ReferenceFaceCrop } from '../types/image-generation';
import type {
  ImageProviderAuth,
  ImageProviderProtocol,
} from '../types/tavern';
import { computeFaceCropBox } from '../utils/character-card-portraits';
import { persistGeneratedImage, readNovelImageAsInlineData } from '../utils/novel-images';
import { base64ToBytes } from '../utils/base64';
import { parseGeneratedImageResponse } from '../utils/image-generation-response';
import { asRecord } from '../utils/helpers';
import { geminiPermissiveSafetySettings } from './gemini-native';
import { generateComfyImage } from './comfyui-image-generation';
import { traceImageRequest, withImageRequestTrace, type ImageTraceSettings } from './image-request-trace';

export { DEFAULT_IMAGE_MODEL } from '../constants/image-models';

export type ImageApiSettings = ImageTraceSettings & {
  baseUrl: string;
  apiKey: string;
  protocol?: ImageProviderProtocol;
  auth?: ImageProviderAuth;
  /** Keep compatibility with callers that pass the broader LLM settings object. */
  [key: string]: unknown;
};

export type ImageGenerationResult = {
  uri: string;
  model: string;
  purpose: ImageGenerationPurpose;
  width?: number;
  height?: number;
  seed?: number;
  mode?: ImageGenerationMode;
  promptId?: string;
  comfyOutput?: ComfyImageOutput;
};

function sourceDimensions(source: { base64?: string; uri?: string }) {
  const data = source.base64 ?? source.uri?.match(/^data:image\/[^;]+;base64,(.+)$/i)?.[1];
  if (!data) return undefined;
  try {
    // Decode only the first 64 KiB. Image dimensions are in the header and a
    // large generated image should not be copied a second time just to inspect it.
    const bytes = base64ToBytes(data.slice(0, Math.ceil(65_536 / 3) * 4));
    const uint16 = (at: number) => (bytes[at] ?? 0) * 256 + (bytes[at + 1] ?? 0);
    const uint32 = (at: number) => (bytes[at] ?? 0) * 0x1000000 + (bytes[at + 1] ?? 0) * 0x10000 + uint16(at + 2);
    if (bytes.length >= 24 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
      return {
        width: uint32(16),
        height: uint32(20),
      };
    }
    if (bytes[0] === 0xff && bytes[1] === 0xd8) {
      let offset = 2;
      while (offset + 8 < bytes.length) {
        if (bytes[offset] !== 0xff) break;
        const marker = bytes[offset + 1] ?? 0;
        if (marker >= 0xc0 && marker <= 0xc3) {
          return { height: uint16(offset + 5), width: uint16(offset + 7) };
        }
        const length = uint16(offset + 2);
        if (length < 2 || marker === 0xda || marker === 0xd9) break;
        offset += 2 + length;
      }
    }
  } catch { /* Some providers return a URL or an unsupported image header. */ }
  return undefined;
}

export function imageProtocolSupportsReferenceImage(
  protocol?: ImageProviderProtocol,
) {
  return protocol !== undefined;
}

function inlineImageToBlob(image: { mimeType: string; base64: string }) {
  if (typeof Blob === 'undefined' || typeof Uint8Array === 'undefined') {
    throw new Error('当前运行环境不支持 OpenAI Images 参考图上传。');
  }
  const bytes = base64ToBytes(image.base64);
  const arrayBuffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(arrayBuffer).set(bytes);
  return new Blob([arrayBuffer], { type: image.mimeType || 'image/png' });
}

function sourceDisplayUri(source: GeneratedImageSource) {
  if (source.uri?.trim()) return source.uri.trim();
  if (source.base64?.trim()) return `data:${source.mimeType || 'image/png'};base64,${source.base64.trim()}`;
  throw new Error('图像模型未返回可显示的图片。');
}

function openAiImageSize(model: string, width?: number, height?: number, imageSize?: string) {
  if (!(width && height)) return 'auto';
  if (!/^gpt-image-2(?:$|[-.])/i.test(model)) {
    if (width === height) return '1024x1024';
    return width > height ? '1536x1024' : '1024x1536';
  }
  const requestedLongEdge = imageSize === '4K' ? 3840 : imageSize === '2K' ? 2048 : Math.min(3840, Math.max(width, height));
  const maxPixels = 8_294_400;
  const ratio = width / height;
  const maxLongEdgeByPixels = Math.sqrt(maxPixels * Math.max(ratio, 1 / ratio));
  const longEdge = Math.min(requestedLongEdge, maxLongEdgeByPixels);
  const primary = ratio >= 1 ? longEdge : longEdge * ratio;
  const secondary = ratio >= 1 ? longEdge / ratio : longEdge;
  const align16 = (value: number) => Math.max(16, Math.round(value / 16) * 16);
  let w = align16(primary), h = align16(secondary);
  if (w * h > maxPixels) {
    if (w >= h) w = Math.floor(maxPixels / h / 16) * 16;
    else h = Math.floor(maxPixels / w / 16) * 16;
  }
  return `${w}x${h}`;
}

function normalizeGeminiImageModel(model: string) {
  return model.trim().replace(/^models\//i, '');
}

function resolveGeminiImageRoot(baseUrl: string) {
  const root = baseUrl.trim().replace(/[?#].*$/, '').replace(/\/+$/, '');
  if (/\/v1beta\/models\/[^/]+:generateContent$/i.test(root)) {
    return root.replace(/\/models\/[^/]+:generateContent$/i, '');
  }
  if (/\/v1beta\/openai$/i.test(root)) {
    return root.replace(/\/openai$/i, '');
  }
  if (/\/v1beta$/i.test(root)) {
    return root;
  }
  if (/\/v1$/i.test(root)) {
    return root.replace(/\/v1$/i, '/v1beta');
  }
  return `${root}/v1beta`;
}

function resolveImageEndpoint(
  baseUrl: string,
  model: string,
  protocol: ImageProviderProtocol,
  hasReferenceImage: boolean,
) {
  let url: URL;
  try { url = new URL(baseUrl.trim()); }
  catch { throw new Error('请填写完整的图像接口地址，包含 http:// 或 https://。'); }
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('图像接口地址仅支持 HTTP 或 HTTPS。');
  url.hash = '';
  const prefix = url.pathname.replace(/\/+$/, '');
  if (protocol === 'google-generate-content') {
    const nativeRoot = resolveGeminiImageRoot(prefix);
    url.pathname = `${nativeRoot}/models/${encodeURIComponent(normalizeGeminiImageModel(model))}:generateContent`;
  } else {
    const suffix = protocol === 'openai-images' ? (hasReferenceImage ? '/images/edits' : '/images/generations')
      : protocol === 'openai-responses-image' ? '/responses' : '/chat/completions';
    const root = prefix.replace(/\/(?:images\/(?:edits|generations)|chat\/completions|responses)$/i, '');
    const hasEndpointOrVersion = root !== prefix || /\/v1(?:\/|$)/i.test(root);
    url.pathname = `${root}${hasEndpointOrVersion ? '' : '/v1'}${suffix}`;
  }
  return url.toString();
}

function buildHeaders(apiSettings: ImageApiSettings, useGeminiNative: boolean) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const apiKey = apiSettings.apiKey.trim();
  if (!apiKey || apiSettings.auth === 'none') return headers;
  const auth = !apiSettings.auth || apiSettings.auth === 'auto' ? (useGeminiNative ? 'x-goog-api-key' : 'bearer') : apiSettings.auth;
  if (auth === 'x-goog-api-key' || auth === 'x-api-key') headers[auth] = apiKey;
  else headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

const FACE_REFERENCE_RULE = '身份参考图规则（最高视觉优先级）：附带参考图只用于锁定目标人物的脸部身份，保持同一张脸的骨相、脸型、五官比例与神态特征；发型、服装、姿势、体态与场景均按当前提示词重新生成，延续写实真人摄影质感，不得换脸或转成插画动漫风格。';
const PRIVATE_TO_PUBLIC_REFERENCE_RULE = '身份参考图规则（最高视觉优先级）：附带参考图只用于锁定目标人物的脸部五官与身份特征，严禁延续参考图的无衣着状态、姿势或室内背景；必须严格按当前提示词为人物完整穿上日常外出服装并重新拍摄全身写实日常照。';
const PUBLIC_TO_PRIVATE_REFERENCE_RULE = '身份参考图规则（最高视觉优先级）：附带参考图只用于锁定目标人物的脸部骨相、五官比例与身份特征，必须彻底打破并丢弃参考图原有的站姿、构图、机位、光线、外出服装与背景；严禁只在原图基础上去除衣物，必须完全按当前提示词重新构建私密姿态、镜头视角、氛围光影与室内场景。';
const MAP_REFERENCE_RULE = '地图参考图规则：参考图用于继承地理方位、轮廓、水系、边界、相邻关系和制图风格；生成整体地图时保持整体空间关系，生成局部地图时放大对应区域细节。';

function withReferenceRule(
  prompt: string,
  purpose: ImageGenerationPurpose,
  hasReference: boolean,
  referenceDirection: ImageGenerationOptions['referenceDirection'] = 'default',
) {
  if (!hasReference) return prompt;
  if (purpose === 'map') {
    return prompt.includes('地图参考图规则') ? prompt : `${prompt}\n\n${MAP_REFERENCE_RULE}`;
  }
  if (prompt.includes('身份参考图规则')) return prompt;
  const rule = referenceDirection === 'private-to-public'
    ? PRIVATE_TO_PUBLIC_REFERENCE_RULE
    : referenceDirection === 'public-to-private'
      ? PUBLIC_TO_PRIVATE_REFERENCE_RULE
      : FACE_REFERENCE_RULE;
  return `${prompt}\n\n${rule}`;
}

async function cropInlineImageToFaceOnWeb(
  image: { mimeType: string; base64: string; dataUri: string },
  referenceFaceCrop: ReferenceFaceCrop | undefined,
): Promise<{ mimeType: string; base64: string; dataUri: string }> {
  if (!referenceFaceCrop || typeof document === 'undefined' || typeof Image === 'undefined') {
    return image;
  }
  try {
    const loaded = await new Promise<HTMLImageElement>((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('decode failed'));
      img.src = image.dataUri;
    });
    const srcW = loaded.naturalWidth || loaded.width;
    const srcH = loaded.naturalHeight || loaded.height;
    if (!srcW || !srcH) return image;
    const box = computeFaceCropBox(
      srcW,
      srcH,
      typeof referenceFaceCrop === 'object' ? referenceFaceCrop : undefined,
    );
    const canvas = document.createElement('canvas');
    canvas.width = box.width;
    canvas.height = box.height;
    const ctx = canvas.getContext('2d');
    if (!ctx) return image;
    ctx.drawImage(loaded, box.x, box.y, box.width, box.height, 0, 0, box.width, box.height);
    const dataUri = canvas.toDataURL('image/png');
    const base64 = dataUri.replace(/^data:image\/png;base64,/i, '');
    if (!base64) return image;
    return { mimeType: 'image/png', base64, dataUri };
  } catch {
    return image;
  }
}

function inferGeminiAspectRatio(
  aspectRatio: ImageGenerationOptions['aspectRatio'],
  width?: number,
  height?: number,
) {
  if (aspectRatio) return aspectRatio;
  if (!width || !height || width === height) return '1:1';
  const ratio = width / height;
  if (ratio >= 1.42) return '3:2';
  if (ratio >= 1.25) return '4:3';
  if (ratio <= 1 / 1.42) return '2:3';
  if (ratio <= 1 / 1.25) return '3:4';
  return '1:1';
}

export function generateImage(options: Parameters<typeof generateImageRequest>[0]): Promise<ImageGenerationResult> {
  return runImageGeneration(options, true);
}

function runImageGeneration(options: Parameters<typeof generateImageRequest>[0], persistOutput: boolean) {
  const model = options.model?.trim() || (options.apiSettings.protocol === 'comfyui' ? DEFAULT_IMAGE_MODEL : '未配置模型');
  return withImageRequestTrace(options.apiSettings, model, options.purpose, options.prompt,
    (debugTrace) => generateImageRequest({ ...options, apiSettings: { ...options.apiSettings, debugTrace },
      onProgress: (progress) => {
        debugTrace?.progress(progress.message ?? progress.phase, progress.promptId);
        options.onProgress?.(progress);
      },
    }, persistOutput));
}

/** Generate an image for an immediate preview without writing it to novel storage. */
export function generateImagePreview(options: Parameters<typeof generateImageRequest>[0]): Promise<ImageGenerationResult> {
  return runImageGeneration(options, false);
}

async function generateImageRequest({
  apiSettings,
  purpose,
  prompt,
  model,
  fetchImpl = globalThis.fetch,
  signal,
  referenceImageUri,
  referenceImageUris,
  referenceFaceCrop,
  referenceDirection,
  width,
  height,
  negativePrompt,
  seed,
  denoise,
  steps,
  imageSize,
  aspectRatio,
  atlasTiled4k,
  atlasUpscale,
  resumePromptId,
  onSubmitted,
  onProgress,
}: ImageGenerationOptions & {
  apiSettings: ImageApiSettings;
  purpose: ImageGenerationPurpose;
  prompt: string;
  model?: string;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
}, persistOutput = true): Promise<ImageGenerationResult> {
  const cleanPrompt = prompt.trim();
  if (!cleanPrompt) throw new Error('请先填写图像生成提示词。');
  const requestedModel = model?.trim() || '';
  const hasReferenceImage = Boolean(
    referenceImageUri?.trim() || referenceImageUris?.some((uri) => uri.trim()),
  );
  const explicitProtocol = apiSettings.protocol && apiSettings.protocol !== 'auto'
    ? apiSettings.protocol
    : undefined;
  const selectedModel = requestedModel || (explicitProtocol === 'comfyui' ? DEFAULT_IMAGE_MODEL : '');
  if (!selectedModel) throw new Error('请先配置图像模型 ID。');
  const resolvedProtocol = resolveImageModelProtocol(apiSettings.protocol, selectedModel, apiSettings.baseUrl);
  if (resolvedProtocol === 'comfyui') {
    if (!LOCAL_IMAGE_MODEL_IDS.includes(selectedModel as LocalImageModelId)) {
      throw new Error('本地图像接口仅支持 Qwen Image 2.1、MOSS 和 Z-Image。');
    }
    const result = await generateComfyImage({
      apiSettings, model: selectedModel as LocalImageModelId,
      prompt: withReferenceRule(cleanPrompt, purpose, hasReferenceImage, referenceDirection), fetchImpl, signal,
      referenceImageUri, referenceImageUris, referenceFaceCrop, width, height, negativePrompt, seed, denoise, steps, atlasTiled4k, atlasUpscale,
      resumePromptId, onSubmitted, onProgress,
    });
    if (persistOutput) onProgress?.({ phase: 'saving', promptId: result.promptId, message: '保存生成图片' });
    const uri = persistOutput
      ? await persistGeneratedImage(result.source, purpose === 'scene' ? 'background' : purpose)
      : sourceDisplayUri(result.source);
    return { uri, model: selectedModel, purpose, width: result.width, height: result.height,
      seed: result.seed, mode: result.mode, promptId: result.promptId, comfyOutput: result.output };
  }
  const protocol = resolvedProtocol;
  const useGeminiNative = protocol === 'google-generate-content';
  if (
    protocol &&
    !useGeminiNative &&
    !['openai-compatible', 'openai-images', 'openai-responses-image'].includes(protocol)
  ) {
    throw new Error(
      '当前图像适配版仅支持 OpenAI-compatible、OpenAI Images、OpenAI Responses image 或 Gemini generateContent 协议。',
    );
  }

  const requestUrl = resolveImageEndpoint(apiSettings.baseUrl, selectedModel, protocol, hasReferenceImage);
  // The JSON /images/generations endpoint cannot carry an input image. Other
  // supported protocols are multimodal and can receive the identity plate.
  const supportsReferenceImage = imageProtocolSupportsReferenceImage(protocol);
  const selectedReferenceUri = referenceImageUri?.trim() || referenceImageUris?.find((uri) => uri.trim())?.trim();
  const rawReferenceImage = supportsReferenceImage && selectedReferenceUri
    ? await readNovelImageAsInlineData(selectedReferenceUri, signal)
    : undefined;
  const referenceImage = rawReferenceImage && referenceFaceCrop
    ? await cropInlineImageToFaceOnWeb(rawReferenceImage, referenceFaceCrop)
    : rawReferenceImage;
  const identityInstruction = withReferenceRule(cleanPrompt, purpose, Boolean(referenceImage), referenceDirection);
  const body = useGeminiNative
    ? {
        contents: [{
          role: 'user',
          parts: [
            ...(referenceImage
              ? [{ inlineData: { mimeType: referenceImage.mimeType, data: referenceImage.base64 } }]
              : []),
            { text: identityInstruction },
          ],
        }],
        generationConfig: {
          responseModalities: ['TEXT', 'IMAGE'],
            ...(imageSize ? { imageConfig: {
              imageSize,
              aspectRatio: inferGeminiAspectRatio(aspectRatio, width, height),
            } } : {}),
        },
        safetySettings: geminiPermissiveSafetySettings(),
      }
    : protocol === 'openai-images'
      ? {
          model: selectedModel,
          prompt: identityInstruction,
          n: 1,
          size: openAiImageSize(selectedModel, width, height, imageSize),
        }
      : protocol === 'openai-responses-image'
        ? {
            model: selectedModel,
            input: referenceImage
              ? [{ role: 'user', content: [
                  { type: 'input_text', text: identityInstruction },
                  { type: 'input_image', image_url: referenceImage.dataUri },
                ] }]
              : identityInstruction,
            tools: [{ type: 'image_generation' }],
          }
        : {
            model: selectedModel,
            messages: [{
              role: 'user',
              content: referenceImage
                ? [
                    { type: 'text', text: identityInstruction },
                    { type: 'image_url', image_url: { url: referenceImage.dataUri } },
                  ]
                : identityInstruction,
            }],
            stream: false,
          };

  const openAiEdit = protocol === 'openai-images' && referenceImage;
  const requestBody: BodyInit | undefined = openAiEdit
    ? (() => {
        if (typeof FormData === 'undefined') throw new Error('当前运行环境不支持 OpenAI Images 参考图上传。');
        const form = new FormData();
        form.append('model', selectedModel);
        form.append('prompt', identityInstruction);
        form.append('n', '1');
        form.append('size', openAiImageSize(selectedModel, width, height, imageSize));
        const extension = referenceImage.mimeType.split('/')[1] || 'png';
        const filename = `reference.${extension}`;
        if (typeof navigator !== 'undefined' && navigator.product === 'ReactNative') {
          form.append('image[]', { uri: referenceImage.dataUri, name: filename, type: referenceImage.mimeType } as unknown as string);
        } else form.append('image[]', inlineImageToBlob(referenceImage), filename);
        return form;
      })()
    : JSON.stringify(body);

  const payload = await traceImageRequest(apiSettings.debugTrace,
    { label: '提交图像生成请求', method: 'POST', url: requestUrl, body }, async (report) => {
      const headers = buildHeaders(apiSettings, useGeminiNative);
      if (openAiEdit) delete headers['Content-Type'];
      const timeoutController = new AbortController();
      let timedOut = false;
      const onExternalAbort = () => timeoutController.abort(signal?.reason);
      if (signal?.aborted) timeoutController.abort(signal.reason);
      else signal?.addEventListener('abort', onExternalAbort, { once: true });
      const timeoutId = setTimeout(() => {
        timedOut = true;
        timeoutController.abort();
      }, 180_000);
      let response: Response;
      try {
        response = await fetchImpl(requestUrl, {
          method: 'POST',
          headers,
          body: requestBody,
          signal: timeoutController.signal,
        });
      } catch (cause) {
        if (timedOut) throw new Error('图像生成请求超时（>180s），请检查网络或重试。');
        throw cause;
      } finally {
        clearTimeout(timeoutId);
        signal?.removeEventListener('abort', onExternalAbort);
      }
      report(response.status);
      const raw = await response.text();
      let payload: unknown;
      try {
        payload = raw ? (JSON.parse(raw) as unknown) : undefined;
      } catch {
        payload = undefined;
      }
      report(response.status, payload ?? raw);
      if (!response.ok) {
        const error = (asRecord(asRecord(payload)?.error)?.message as string | undefined)?.trim();
        throw new Error(error || raw || `图像请求失败：HTTP ${response.status}`);
      }
      return payload;
    });

  const source = parseGeneratedImageResponse(payload);
  const dimensions = sourceDimensions(source);
  if (persistOutput) onProgress?.({ phase: 'saving', message: '保存生成图片' });
  const uri = persistOutput
    ? await persistGeneratedImage(source, purpose === 'scene' ? 'background' : purpose)
    : sourceDisplayUri(source);
  return { uri, model: selectedModel, purpose, ...dimensions };
}
