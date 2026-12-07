#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MRUBY_VERSION="4.1.0"
MRUBY_COMMIT="ee059445af5fde67054fb5207482b72cc1d2e1aa"
MRUBY_CACHE="${MRUBY_SOURCE_CACHE:-$HOME/.cache/web-playground/mruby-$MRUBY_VERSION}"
APP_DIR="$ROOT/wasm/apps/mruby-playground"
OUT_DIR="$ROOT/public_html/mruby-wasm"
BUILD_NAME="mruby-wasm"

if ! command -v emcc >/dev/null 2>&1; then
  echo "emcc is not on PATH; source the pinned Emscripten SDK first" >&2
  exit 1
fi

if [[ ! -d "$MRUBY_CACHE/.git" ]]; then
  rm -rf "$MRUBY_CACHE"
  mkdir -p "$(dirname "$MRUBY_CACHE")"
  git clone --depth 1 --branch "$MRUBY_VERSION" https://github.com/mruby/mruby.git "$MRUBY_CACHE"
fi

actual="$(git -C "$MRUBY_CACHE" rev-parse HEAD)"
if [[ "$actual" != "$MRUBY_COMMIT" ]]; then
  git -C "$MRUBY_CACHE" fetch --depth 1 origin "$MRUBY_COMMIT"
  git -C "$MRUBY_CACHE" checkout --detach "$MRUBY_COMMIT"
fi

git -C "$MRUBY_CACHE" submodule update --init --recursive --depth 1

(
  cd "$MRUBY_CACHE"
  MRUBY_CONFIG="$APP_DIR/build_config.rb" rake -j"${MRUBY_BUILD_JOBS:-4}"
)

mkdir -p "$OUT_DIR"
cp "$MRUBY_CACHE/LICENSE" "$OUT_DIR/mruby.LICENSE.txt"
cp "$MRUBY_CACHE/mrbgems/mruby-compiler/LICENSE" "$OUT_DIR/mruby-compiler2.LICENSE.txt"
cp "$MRUBY_CACHE/mrbgems/mruby-compiler/lib/prism/LICENSE.md" "$OUT_DIR/prism.LICENSE.txt"
cp "$ROOT/wasm/apps/licenses/prism-utf8.LICENSE.txt" "$OUT_DIR/prism-utf8.LICENSE.txt"

emcc "$APP_DIR/host.c" \
  "$MRUBY_CACHE/build/$BUILD_NAME/lib/libmruby.a" \
  -I"$MRUBY_CACHE/build/$BUILD_NAME/include" \
  -I"$MRUBY_CACHE/include" \
  -Oz \
  -fwasm-exceptions \
  -sSUPPORT_LONGJMP=wasm \
  -sENVIRONMENT=worker \
  -sEXPORTED_FUNCTIONS=_mrb_pg_boot,_mrb_pg_eval,_mrb_pg_callback,_mrb_pg_reset_stage,_mrb_pg_result,_mrb_pg_class_name,_mrb_pg_error_name,_mrb_pg_error_message,_mrb_pg_clear_captures,_mrb_pg_stdout,_mrb_pg_stderr,_mrb_pg_description,_mrb_pg_close,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=ccall,UTF8ToString,writeArrayToMemory,FS \
  -sALLOW_MEMORY_GROWTH=1 \
  --no-entry \
  -o "$OUT_DIR/mruby-playground.js"

chmod 644 "$OUT_DIR/mruby-playground.js" "$OUT_DIR/mruby-playground.wasm" "$OUT_DIR/mruby.LICENSE.txt" "$OUT_DIR/mruby-compiler2.LICENSE.txt" "$OUT_DIR/prism.LICENSE.txt" "$OUT_DIR/prism-utf8.LICENSE.txt"
ls -lh "$OUT_DIR/mruby-playground.js" "$OUT_DIR/mruby-playground.wasm"
sha256sum "$OUT_DIR/mruby-playground.js" "$OUT_DIR/mruby-playground.wasm"
