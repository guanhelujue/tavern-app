#!/usr/bin/env python3
"""Minimal image-generation probe for a local EasyCLIProxyAPI gateway.

Stdlib only. Gemini image models use the proxy's native ``generateContent``
route by default; OpenAI-compatible chat remains available as a fallback.
No request is made when this file is imported.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import json
import mimetypes
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime
from pathlib import Path
from typing import Any


DEFAULT_BASE_URL = "http://127.0.0.1:8317"
DEFAULT_API_KEY = "123456"
DEFAULT_MODEL = "gemini-3.1-flash-image"
DEFAULT_PROTOCOL = "auto"
DEFAULT_PROMPT = "生成一张方形图：暖金色灯笼放在深棕色背景前，电影感光影，画面干净，不要文字和水印。"


class ImageFound(Exception):
    """Internal control-flow exception used to stop recursive response scans."""

    def __init__(self, source: dict[str, str]):
        super().__init__()
        self.source = source


def as_text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def mime_from_data_url(value: str) -> str | None:
    match = re.match(r"^data:([^;,]+)[;,]", value, re.IGNORECASE)
    return match.group(1).strip() if match else None


def is_base64(value: str) -> bool:
    compact = re.sub(r"\s+", "", value)
    if len(compact) < 16 or len(compact) % 4 == 1:
        return False
    return bool(re.fullmatch(r"[A-Za-z0-9+/=_-]+", compact))


def image_source_from_value(value: Any) -> dict[str, str] | None:
    if isinstance(value, str):
        text = value.strip()
        if text.lower().startswith("data:image/"):
            return {"kind": "uri", "value": text, "mime_type": mime_from_data_url(text) or "image/png"}
        markdown = re.search(r"!\[[^\]]*\]\((https?://[^)]+)\)", text, re.IGNORECASE)
        if markdown:
            return {"kind": "uri", "value": markdown.group(1)}
        if re.fullmatch(r"https?://\S+", text, re.IGNORECASE):
            return {"kind": "uri", "value": text}
        return None

    if not isinstance(value, dict):
        return None

    mime_type = (
        as_text(value.get("mime_type"))
        or as_text(value.get("mimeType"))
        or as_text((value.get("inline_data") or {}).get("mime_type") if isinstance(value.get("inline_data"), dict) else "")
        or as_text((value.get("inlineData") or {}).get("mimeType") if isinstance(value.get("inlineData"), dict) else "")
    )

    inline_data = value.get("inline_data") or value.get("inlineData")
    if isinstance(inline_data, dict) and as_text(inline_data.get("data")):
        return {
            "kind": "base64",
            "value": as_text(inline_data["data"]),
            "mime_type": mime_type or "image/png",
        }

    image_url = value.get("image_url") or value.get("imageUrl")
    if isinstance(image_url, dict) and as_text(image_url.get("url")):
        url = as_text(image_url["url"])
        return {"kind": "uri", "value": url, "mime_type": mime_type or mime_from_data_url(url) or "image/png"}
    if isinstance(image_url, str) and image_url.strip():
        url = image_url.strip()
        return {"kind": "uri", "value": url, "mime_type": mime_type or mime_from_data_url(url) or "image/png"}

    for key in ("url", "uri"):
        url = as_text(value.get(key))
        if url.startswith("http://") or url.startswith("https://") or url.lower().startswith("data:image/"):
            return {"kind": "uri", "value": url, "mime_type": mime_type or mime_from_data_url(url) or "image/png"}

    for key in ("b64_json", "b64Json", "base64"):
        encoded = as_text(value.get(key))
        if encoded:
            return {"kind": "base64", "value": encoded, "mime_type": mime_type or "image/png"}

    # Some gateways put raw base64 in a field named `data`.
    encoded = as_text(value.get("data"))
    if encoded and is_base64(encoded):
        return {"kind": "base64", "value": encoded, "mime_type": mime_type or "image/png"}

    return None


def find_image_source(value: Any, depth: int = 0) -> dict[str, str] | None:
    if depth > 8:
        return None

    direct = image_source_from_value(value)
    if direct:
        return direct

    if isinstance(value, list):
        for item in value:
            found = find_image_source(item, depth + 1)
            if found:
                return found
        return None

    if isinstance(value, dict):
        preferred_keys = (
            "data",
            "images",
            "output",
            "outputs",
            "content",
            "message",
            "parts",
            "candidates",
            "choices",
        )
        for key in preferred_keys:
            if key in value:
                found = find_image_source(value[key], depth + 1)
                if found:
                    return found
        for key, child in value.items():
            if key not in preferred_keys:
                found = find_image_source(child, depth + 1)
                if found:
                    return found
    return None


def image_extension(mime_type: str, uri: str = "") -> str:
    guessed = mimetypes.guess_extension(mime_type.split(";", 1)[0].lower()) if mime_type else None
    if guessed:
        return guessed.lstrip(".")
    suffix = Path(uri.split("?", 1)[0]).suffix.lstrip(".")
    return suffix or "png"


def save_image(source: dict[str, str], output: Path) -> None:
    output.parent.mkdir(parents=True, exist_ok=True)
    if source["kind"] == "base64":
        encoded = source["value"]
        if encoded.startswith("data:"):
            encoded = encoded.split(",", 1)[1]
        try:
            output.write_bytes(base64.b64decode(re.sub(r"\s+", "", encoded), validate=False))
        except (binascii.Error, ValueError) as exc:
            raise RuntimeError(f"base64 图片解码失败：{exc}") from exc
        return

    uri = source["value"]
    if uri.lower().startswith("data:image/"):
        _, encoded = uri.split(",", 1)
        try:
            output.write_bytes(base64.b64decode(encoded, validate=False))
        except (binascii.Error, ValueError) as exc:
            raise RuntimeError(f"data URL 图片解码失败：{exc}") from exc
        return

    request = urllib.request.Request(uri, headers={"User-Agent": "tavern-image-demo/1.0"})
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            output.write_bytes(response.read())
    except urllib.error.URLError as exc:
        raise RuntimeError(f"图片 URL 下载失败：{exc}") from exc


def resolve_protocol(protocol: str, model: str) -> str:
    requested = protocol.strip().lower()
    if requested != "auto":
        return requested

    model_id = model.strip().lower()
    if "gemini" in model_id and "image" in model_id:
        return "gemini"
    return "chat"


def gateway_origin(base_url: str) -> str:
    """Strip a known API route while preserving any reverse-proxy path prefix."""
    parsed = urllib.parse.urlsplit(base_url.strip().rstrip("/"))
    path = parsed.path.rstrip("/")
    path = re.sub(
        r"/v1beta/models/[^/]+:(?:generateContent|streamGenerateContent)$",
        "",
        path,
        flags=re.IGNORECASE,
    )
    path = re.sub(r"/v1/(?:chat/completions|responses)$", "", path, flags=re.IGNORECASE)
    path = re.sub(r"/(?:v1|v1beta)$", "", path, flags=re.IGNORECASE)
    return urllib.parse.urlunsplit((parsed.scheme, parsed.netloc, path, "", "")).rstrip("/")


def resolve_chat_endpoint(base_url: str) -> str:
    root = base_url.strip().rstrip("/")
    if re.search(r"/v1/chat/completions(?:\?.*)?$", root, re.IGNORECASE):
        return root
    return f"{gateway_origin(root)}/v1/chat/completions"


def resolve_gemini_endpoint(base_url: str, model: str) -> str:
    root = base_url.strip().rstrip("/")
    if re.search(r"/v1beta/models/[^/]+:generateContent(?:\?.*)?$", root, re.IGNORECASE):
        return root
    model_id = re.sub(r"^models/", "", model.strip(), flags=re.IGNORECASE)
    encoded_model = urllib.parse.quote(model_id, safe="-._~")
    return f"{gateway_origin(root)}/v1beta/models/{encoded_model}:generateContent"


def resolve_endpoint(base_url: str, model: str, protocol: str) -> str:
    selected = resolve_protocol(protocol, model)
    if selected == "gemini":
        return resolve_gemini_endpoint(base_url, model)
    return resolve_chat_endpoint(base_url)


def request_image(
    base_url: str,
    api_key: str,
    model: str,
    prompt: str,
    timeout: int,
    protocol: str = DEFAULT_PROTOCOL,
) -> tuple[dict[str, Any], str]:
    selected = resolve_protocol(protocol, model)
    endpoint = resolve_endpoint(base_url, model, selected)
    if selected == "gemini":
        payload = {
            "contents": [
                {
                    "role": "user",
                    "parts": [{"text": prompt}],
                }
            ],
            "generationConfig": {
                "responseModalities": ["TEXT", "IMAGE"],
            },
        }
    else:
        payload = {
            "model": model,
            "messages": [{"role": "user", "content": prompt}],
            "modalities": ["text", "image"],
            "stream": False,
        }

    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    headers = {
        "Authorization": f"Bearer {api_key}",
        "Content-Type": "application/json",
        "Accept": "application/json",
    }
    if selected == "gemini":
        headers["x-goog-api-key"] = api_key
    request = urllib.request.Request(
        endpoint,
        data=body,
        method="POST",
        headers=headers,
    )
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            raw = response.read().decode("utf-8", errors="replace")
            status = response.status
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode("utf-8", errors="replace")
        try:
            detail = json.loads(raw)
        except json.JSONDecodeError:
            detail = raw
        raise RuntimeError(f"网关返回 HTTP {exc.code}: {json.dumps(detail, ensure_ascii=False)}") from exc
    except urllib.error.URLError as exc:
        raise RuntimeError(f"无法连接本地网关：{exc}") from exc
    except TimeoutError as exc:
        raise RuntimeError(f"请求本地网关超时（>{timeout} 秒）。") from exc
    except OSError as exc:
        raise RuntimeError(f"本地网关网络错误：{exc}") from exc

    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"网关返回的不是 JSON（HTTP {status}）：{raw[:500]}") from exc
    if not isinstance(parsed, dict):
        raise RuntimeError("网关返回的 JSON 顶层不是对象。")
    return parsed, raw


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="调用本地 EasyCLIProxyAPI 图像模型并保存第一张返回图片")
    parser.add_argument("--base-url", default=DEFAULT_BASE_URL, help=f"Base URL，默认 {DEFAULT_BASE_URL}")
    parser.add_argument("--api-key", default=DEFAULT_API_KEY, help="Bearer API Key，默认使用本地开发 Key")
    parser.add_argument("--model", default=DEFAULT_MODEL, help=f"模型 ID，默认 {DEFAULT_MODEL}")
    parser.add_argument(
        "--protocol",
        choices=("auto", "gemini", "chat"),
        default=DEFAULT_PROTOCOL,
        help="调用协议；auto 会为 Gemini 生图模型选择原生 generateContent",
    )
    parser.add_argument("--prompt", default=DEFAULT_PROMPT, help="生图提示词")
    parser.add_argument("--output", type=Path, help="输出文件路径；不填则生成当前目录下的时间戳文件名")
    parser.add_argument("--timeout", type=int, default=120, help="请求超时秒数，默认 120")
    parser.add_argument("--dump-json", type=Path, help="可选：把原始 JSON 响应保存到文件，便于适配未知格式")
    return parser.parse_args()


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", line_buffering=True)
        except (AttributeError, OSError):
            pass
    args = parse_args()
    selected_protocol = resolve_protocol(args.protocol, args.model)
    print(f"协议：{selected_protocol}")
    print(f"请求：{resolve_endpoint(args.base_url, args.model, selected_protocol)}")
    print(f"模型：{args.model}")
    print(f"提示词：{args.prompt}")
    try:
        payload, raw = request_image(
            args.base_url,
            args.api_key,
            args.model,
            args.prompt,
            args.timeout,
            args.protocol,
        )
        if args.dump_json:
            args.dump_json.write_text(raw, encoding="utf-8")
            print(f"原始响应已保存：{args.dump_json}")
        print(f"响应顶层字段：{', '.join(payload.keys()) or '（无）'}")
        source = find_image_source(payload)
        if not source:
            print("没有找到图片数据。网关可能返回了文本，或需要另一种图像响应格式。")
            print(json.dumps(payload, ensure_ascii=False, indent=2)[:4000])
            return 2

        output = args.output
        if output is None:
            extension = image_extension(source.get("mime_type", "image/png"), source.get("value", ""))
            stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
            output = Path(f"generated-image-{stamp}.{extension}")
        save_image(source, output)
        print(f"图片已保存：{output.resolve()}")
        print(f"返回类型：{source['kind']}，MIME：{source.get('mime_type', 'unknown')}")
        return 0
    except RuntimeError as exc:
        print(f"失败：{exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
