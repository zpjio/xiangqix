#!/usr/bin/env bash
# `xiangqix-engine` v6.0.0 calls `_mm256_testz_si256` in its x86_64 AVX2 path
# without importing it (E0425), so Linux/Windows CI jobs cannot compile the
# sibling crate as checked out. This is an idempotent shim over the CI checkout
# only — the engine repo is never vendored here.
# Remove this script AND its ci.yml call sites once a fixed engine tag ships.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NNUE="$ROOT/../xiangqix-engine/src/eval/nnue.rs"
OLD="        _mm256_storeu_si256, _mm_add_epi32, _mm_storeu_si128,"
NEW="        _mm256_storeu_si256, _mm256_testz_si256, _mm_add_epi32, _mm_storeu_si128,"

if [[ ! -f "$NNUE" ]]; then
  echo "ERROR: sibling engine not found at $NNUE" >&2
  exit 1
fi
if grep -qF "_mm256_testz_si256," "$NNUE"; then
  echo "==> engine SIMD import already present (upstream fixed or previously patched)"
  exit 0
fi
if ! grep -qF "$OLD" "$NNUE"; then
  echo "ERROR: unexpected nnue.rs import layout; refusing to patch" >&2
  exit 1
fi

sed -i.bak "s|$OLD|$NEW|" "$NNUE"
rm -f "$NNUE.bak"
echo "==> patched v6.0.0 _mm256_testz_si256 import"
