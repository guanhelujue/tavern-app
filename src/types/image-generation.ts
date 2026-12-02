/** Where a generated image will be used in the novel UI. */
export type ImageGenerationPurpose = 'cover' | 'background' | 'portrait' | 'scene' | 'map';

export type ImageGenerationMode = 'text-to-image' | 'image-to-image';

export type ComfyImageOutput = {
  filename: string;
  subfolder: string;
  type: string;
};

export type ImageGenerationProgress = {
  phase: 'starting' | 'uploading' | 'queued' | 'generating' | 'saving';
  promptId?: string;
  message?: string;
};

export type ReferenceFaceCrop =
  | boolean
  | {
      eyeX: number;
      eyeY: number;
    };

export type ImageGenerationOptions = {
  /** Preferred output framing for providers that expose an aspect-ratio control. */
  aspectRatio?: '1:1' | '4:3' | '3:2' | '16:9' | '3:4' | '2:3';
  referenceImageUri?: string | null;
  referenceImageUris?: string[];
  /**
   * Crop the primary identity reference to head-and-neck before feeding
   * reference-conditioning models (Qwen 2.1 / multimodal cloud APIs).
   * Prevents reference clothing or nudity from leaking into the new shot.
   */
  referenceFaceCrop?: ReferenceFaceCrop;
  /** Optional override for how the reference-image rule is worded. */
  referenceDirection?: 'default' | 'private-to-public' | 'public-to-private';
  width?: number;
  height?: number;
  negativePrompt?: string;
  seed?: number;
  denoise?: number;
  steps?: number;
  /** Native Gemini image output size. Ignored by providers without this option. */
  imageSize?: '1K' | '2K' | '4K';
  /** Assemble four aligned local tiles into one native 4K atlas output. */
  atlasTiled4k?: boolean;
  /** Optional local atlas upscale multiplier used by ComfyUI workflows. */
  atlasUpscale?: 2 | 4;
  /** Resume a submitted ComfyUI job instead of submitting a duplicate. */
  resumePromptId?: string;
  onProgress?: (progress: ImageGenerationProgress) => void;
  onSubmitted?: (promptId: string) => void | Promise<void>;
};

export type GeneratedImageSource = {
  /** Remote URL or data URI. */
  uri?: string;
  /** Raw base64 payload without the data URI prefix. */
  base64?: string;
  mimeType?: string;
};
