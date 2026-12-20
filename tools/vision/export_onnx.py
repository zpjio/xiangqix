#!/usr/bin/env python3
"""
XiangqiX ONNX metadata watermarking, structural checker, SHA-256 digesting,
and multi-model canonical manifest builder.
Matches `apps/desktop/src-tauri/src/model_install.rs`.
"""

from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any

BRAND_ID = "xiangqix.com"
ASSET_LICENSE = "XiangqiX-Asset-1.0"
DEFAULT_MODEL_ID = "xq-board-grid-64-v2"
DEFAULT_MODEL_NAME = "XiangqiX 全盘上下文识别模型 v2 (64x64)"

VALID_TASKS = ("board_corner_loc", "board_grid_cls", "piece_cell_cls", "piece_board_det")


def sha256_file(path: Path) -> tuple[str, int]:
    h = hashlib.sha256()
    size = 0
    with path.open("rb") as f:
        while True:
            chunk = f.read(65536)
            if not chunk:
                break
            h.update(chunk)
            size += len(chunk)
    return h.hexdigest(), size


def stamp_onnx_metadata(
    src_path: Path,
    dst_path: Path,
    model_id: str,
    input_size: int,
    task: str = "board_grid_cls",
    extra_meta: dict[str, str] | None = None,
) -> bool:
    """Validate ONNX graph and embed `xiangqix.com` / `XiangqiX-Asset-1.0` metadata."""
    try:
        import onnx  # type: ignore
    except ImportError:
        dst_path.parent.mkdir(parents=True, exist_ok=True)
        if src_path.resolve() != dst_path.resolve():
            dst_path.write_bytes(src_path.read_bytes())
        return False

    model = onnx.load(str(src_path))
    onnx.checker.check_model(model)
    model.producer_name = BRAND_ID
    props = {p.key: p.value for p in model.metadata_props}
    props.update(
        {
            "producer": BRAND_ID,
            "brand": BRAND_ID,
            "asset_license": ASSET_LICENSE,
            "model_id": model_id,
            "task": task,
            "classes": "15",
            "input": str(input_size),
        }
    )
    if extra_meta:
        props.update(extra_meta)
    del model.metadata_props[:]
    for k, v in props.items():
        entry = model.metadata_props.add()
        entry.key = str(k)
        entry.value = str(v)

    dst_path.parent.mkdir(parents=True, exist_ok=True)
    onnx.save(model, str(dst_path))
    return True


def build_manifest_entry(
    model_path: Path,
    model_id: str,
    model_name: str,
    input_size: int,
    urls: list[str],
    min_app: str,
    task: str = "board_grid_cls",
) -> dict[str, Any]:
    digest, size = sha256_file(model_path)
    # Key order intentionally matches `ModelCatalogEntry` in `model_install.rs`.
    return {
        "id": model_id,
        "name": model_name,
        "task": task,
        "classes": 15,
        "input": input_size,
        "format": "onnx",
        "license": ASSET_LICENSE,
        "size": size,
        "sha256": digest,
        "urls": urls,
        "minApp": min_app,
    }


def canonical_manifest_payload(manifest: dict[str, Any]) -> bytes:
    """Canonical signing payload identical to `model_install.rs::canonical_manifest_payload`."""
    models_json = json.dumps(manifest["models"], separators=(",", ":"), ensure_ascii=False)
    payload = f"xq-manifest-v1:{manifest['schema']}:{manifest['brand']}:{manifest['assetLicense']}:{models_json}"
    return payload.encode("utf-8")


def sign_ed25519_hex(payload: bytes, private_key_hex: str | None) -> str:
    if not private_key_hex:
        return ""
    seed = bytes.fromhex(private_key_hex.strip())
    if len(seed) != 32:
        raise ValueError("Ed25519 private key must be 32 bytes (64 hex chars)")
    try:
        from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey  # type: ignore

        key = Ed25519PrivateKey.from_private_bytes(seed)
        return key.sign(payload).hex()
    except ImportError:
        try:
            import nacl.signing  # type: ignore

            sk = nacl.signing.SigningKey(seed)
            return sk.sign(payload).signature.hex()
        except ImportError as exc:
            raise RuntimeError(
                "Ed25519 signing requested but neither `cryptography` nor `pynacl` is installed"
            ) from exc


def main() -> int:
    parser = argparse.ArgumentParser(description="Export watermarked XiangqiX ONNX + manifest")
    parser.add_argument("--onnx", type=Path, required=True, help="Input ONNX file path")
    parser.add_argument("--out", type=Path, required=True, help="Stamped output ONNX file path")
    parser.add_argument("--manifest-out", type=Path, default=None, help="Optional manifest JSON path")
    parser.add_argument("--merge-manifest", type=Path, default=None, help="Merge entry into existing manifest JSON")
    parser.add_argument("--task", default="board_grid_cls", choices=VALID_TASKS)
    parser.add_argument("--model-id", default=DEFAULT_MODEL_ID)
    parser.add_argument("--model-name", default=DEFAULT_MODEL_NAME)
    parser.add_argument("--input-size", type=int, default=64)
    parser.add_argument("--min-app", default="1.0.0")
    parser.add_argument("--url", action="append", dest="urls", default=None)
    parser.add_argument("--meta", action="append", default=None, help="Extra key=value metadata props")
    parser.add_argument("--sign-key-hex", default=None, help="Offline 32-byte Ed25519 private seed hex")
    args = parser.parse_args()

    if not args.onnx.is_file():
        raise FileNotFoundError(f"ONNX file not found: {args.onnx}")

    extra_meta: dict[str, str] = {}
    for item in args.meta or []:
        if "=" not in item:
            raise ValueError(f"--meta expects key=value, got {item!r}")
        k, v = item.split("=", 1)
        extra_meta[k.strip()] = v.strip()

    stamped = stamp_onnx_metadata(
        args.onnx, args.out, args.model_id, args.input_size, task=args.task, extra_meta=extra_meta
    )
    raw = args.out.read_bytes()
    has_watermark = BRAND_ID.encode("utf-8") in raw
    digest, size = sha256_file(args.out)

    print(f"model={args.out} size={size} sha256={digest} onnx_stamped={stamped} watermark={has_watermark}")
    if not has_watermark:
        print(f"WARNING: `{BRAND_ID}` watermark bytes missing (install `onnx` to embed metadata_props)")

    if args.manifest_out is not None:
        urls = args.urls or [
            f"https://api.{BRAND_ID}/v1/download/models/{args.model_id}.onnx",
            f"https://github.com/zpjio/xiangqix/releases/download/models-v1/{args.model_id}.onnx",
        ]
        new_entry = build_manifest_entry(
            args.out, args.model_id, args.model_name, args.input_size, urls, args.min_app, task=args.task
        )
        existing_models: list[dict[str, Any]] = []
        if args.merge_manifest is not None and args.merge_manifest.is_file():
            old = json.loads(args.merge_manifest.read_text(encoding="utf-8"))
            for m in old.get("models", []):
                if m.get("id") != args.model_id:
                    existing_models.append(m)
        existing_models.append(new_entry)

        manifest: dict[str, Any] = {
            "schema": 1,
            "brand": BRAND_ID,
            "assetLicense": ASSET_LICENSE,
            "models": existing_models,
            "signatureHex": "",
        }
        payload = canonical_manifest_payload(manifest)
        manifest["signatureHex"] = sign_ed25519_hex(payload, args.sign_key_hex)
        args.manifest_out.parent.mkdir(parents=True, exist_ok=True)
        args.manifest_out.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", "utf-8")
        print(f"manifest={args.manifest_out} models={len(existing_models)} canonical_bytes={len(payload)}")

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
