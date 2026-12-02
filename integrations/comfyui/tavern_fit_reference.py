"""Tavern image reference fitting node for ComfyUI."""

import torch
from PIL import Image, ImageOps


_MIN_SIZE = 512
_MAX_SIZE = 4096
_MAX_PIXELS = 16 * 1024 * 1024
_WARM_WHITE = (248, 246, 240)


def _validate_canvas(width, height):
    width = int(width)
    height = int(height)
    if not (_MIN_SIZE <= width <= _MAX_SIZE and _MIN_SIZE <= height <= _MAX_SIZE):
        raise ValueError(f"canvas must be between {_MIN_SIZE} and {_MAX_SIZE} pixels per side")
    if width * height > _MAX_PIXELS:
        raise ValueError("canvas exceeds 16 megapixels")
    return width, height


def _to_pil(image):
    if not isinstance(image, torch.Tensor):
        raise TypeError("image input must be a torch.Tensor")
    if image.ndim == 3:
        image = image.unsqueeze(0)
    if image.ndim != 4 or image.shape[0] != 1 or image.shape[-1] not in (3, 4):
        raise ValueError("image input must have batch 1 and shape [1,H,W,3/4]")
    image = image.detach().to(device="cpu", dtype=torch.float32).clamp(0, 1)[0]
    raw = image[..., :3].mul(255).round().to(torch.uint8).numpy()
    return Image.fromarray(raw, mode="RGB")


def _to_tensor(image):
    raw = torch.frombuffer(bytearray(image.tobytes()), dtype=torch.uint8)
    array = raw.reshape(image.height, image.width, 3).to(dtype=torch.float32) / 255.0
    return array.unsqueeze(0).contiguous()


class TavernFitReference:
    """Contain a reference image in an exact target canvas without distortion."""

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "width": ("INT", {"default": 768, "min": _MIN_SIZE, "max": _MAX_SIZE}),
                "height": ("INT", {"default": 1024, "min": _MIN_SIZE, "max": _MAX_SIZE}),
            }
        }

    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "fit"
    CATEGORY = "Tavern/Image"

    def fit(self, image, width, height):
        width, height = _validate_canvas(width, height)
        fitted = ImageOps.pad(_to_pil(image), (width, height), method=Image.Resampling.LANCZOS,
                               color=_WARM_WHITE, centering=(0.5, 0.5))
        return (_to_tensor(fitted),)


NODE_CLASS_MAPPINGS = {"TavernFitReference": TavernFitReference}
NODE_DISPLAY_NAME_MAPPINGS = {"TavernFitReference": "Tavern Fit Reference"}
