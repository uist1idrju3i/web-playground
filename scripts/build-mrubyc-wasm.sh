#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MRUBY_VERSION="4.1.0"
MRUBY_COMMIT="ee059445af5fde67054fb5207482b72cc1d2e1aa"
MRUBYC_COMMIT="0e9c894c91c5c8543e05ea8e872c5bddb04b4ebd"
MRUBY_CACHE="${MRUBY_SOURCE_CACHE:-$HOME/.cache/web-playground/mruby-$MRUBY_VERSION-mrbc}"
MRUBYC_CACHE="${MRUBYC_SOURCE_CACHE:-$HOME/.cache/web-playground/mrubyc-master}"
APP_DIR="$ROOT/wasm/apps/mrubyc-playground"
OUT_DIR="$ROOT/public_html/mrubyc-wasm"
MRUBY_BUILD_NAME="mrubyc-mrbc-wasm"

if ! command -v emcc >/dev/null 2>&1; then
  echo "emcc is not on PATH; source the pinned Emscripten SDK first" >&2
  exit 1
fi
if ! command -v ruby >/dev/null 2>&1; then
  echo "ruby is required for mruby/c autogen scripts" >&2
  exit 1
fi

if [[ ! -d "$MRUBY_CACHE/.git" ]]; then
  rm -rf "$MRUBY_CACHE"
  mkdir -p "$(dirname "$MRUBY_CACHE")"
  git clone --depth 1 --branch "$MRUBY_VERSION" https://github.com/mruby/mruby.git "$MRUBY_CACHE"
fi
actual_mruby="$(git -C "$MRUBY_CACHE" rev-parse HEAD)"
if [[ "$actual_mruby" != "$MRUBY_COMMIT" ]]; then
  git -C "$MRUBY_CACHE" fetch --depth 1 origin "$MRUBY_COMMIT"
  git -C "$MRUBY_CACHE" checkout --detach "$MRUBY_COMMIT"
fi

if [[ ! -d "$MRUBYC_CACHE/.git" ]]; then
  rm -rf "$MRUBYC_CACHE"
  mkdir -p "$(dirname "$MRUBYC_CACHE")"
  git clone --depth 1 https://github.com/mrubyc/mrubyc.git "$MRUBYC_CACHE"
fi
actual_mrubyc="$(git -C "$MRUBYC_CACHE" rev-parse HEAD)"
if [[ "$actual_mrubyc" != "$MRUBYC_COMMIT" ]]; then
  git -C "$MRUBYC_CACHE" fetch --depth 1 origin "$MRUBYC_COMMIT"
  git -C "$MRUBYC_CACHE" checkout --detach "$MRUBYC_COMMIT"
fi

# Apply the small local correction for Ruby's optional Math.log(x, base)
# argument without resetting the caller-supplied source checkout.
if git -C "$MRUBYC_CACHE" apply --check "$APP_DIR/mrubyc-math-log.patch" 2>/dev/null; then
  git -C "$MRUBYC_CACHE" apply "$APP_DIR/mrubyc-math-log.patch"
elif ! git -C "$MRUBYC_CACHE" apply --reverse --check "$APP_DIR/mrubyc-math-log.patch" 2>/dev/null; then
  echo "$MRUBYC_CACHE/src/c_math.c has local changes; keeping them instead of overwriting" >&2
  exit 1
fi

(
  cd "$MRUBY_CACHE"
  MRUBY_CONFIG="$APP_DIR/mrbc-build_config.rb" rake -j"${MRUBY_BUILD_JOBS:-4}"
)

HOST_MRBC="$MRUBY_CACHE/build/host/bin/mrbc"
if [[ ! -x "$HOST_MRBC" ]]; then
  # mruby 4.1 builds the host-side compiler in its dedicated mrbc build tree.
  HOST_MRBC="$MRUBY_CACHE/build/mrbc/default/bin/mrbc"
fi
if [[ ! -x "$HOST_MRBC" ]]; then
  echo "host mrbc was not built under $MRUBY_CACHE/build" >&2
  exit 1
fi

(
  cd "$MRUBYC_CACHE/mrblib"
  make all MRBC="$HOST_MRBC"
)
(
  cd "$MRUBYC_CACHE/src"
  make autogen
  rm -rf "$MRUBYC_CACHE/build"
  env CFLAGS='-Oz -DNDEBUG -DMRBC_SUPPORT_OP_EXT=1 -DMRBC_USE_MATH=1' \
    make -j"${MRUBYC_BUILD_JOBS:-4}" \
    CC=emcc AR=emar MRBC_USE_HAL=../hal/emscripten
)

mkdir -p "$OUT_DIR"
cp "$MRUBY_CACHE/LICENSE" "$OUT_DIR/mruby-compiler.LICENSE.txt"
cp "$MRUBY_CACHE/mrbgems/mruby-compiler/LICENSE" "$OUT_DIR/mruby-compiler2.LICENSE.txt"
cp "$MRUBY_CACHE/mrbgems/mruby-compiler/lib/prism/LICENSE.md" "$OUT_DIR/prism.LICENSE.txt"
cp "$ROOT/wasm/apps/licenses/prism-utf8.LICENSE.txt" "$OUT_DIR/prism-utf8.LICENSE.txt"
cp "$MRUBYC_CACHE/LICENSE" "$OUT_DIR/mrubyc.LICENSE.txt"

MRUBY_BUILD_DIR="$MRUBY_CACHE/build/$MRUBY_BUILD_NAME"
emcc \
  "$MRUBY_BUILD_DIR/mrbgems/mruby-bin-mrbc/tools/mrbc/mrbc.o" \
  "$MRUBY_BUILD_DIR/lib/libmruby.a" \
  -Oz \
  -fwasm-exceptions \
  -sSUPPORT_LONGJMP=wasm \
  -sENVIRONMENT=worker \
  -sMODULARIZE=1 \
  -sEXPORT_NAME=MrbcFactory \
  -sINVOKE_RUN=0 \
  -sEXIT_RUNTIME=1 \
  -sFILESYSTEM=1 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=2097152 \
  -sMAXIMUM_MEMORY=67108864 \
  -sEXPORTED_RUNTIME_METHODS=FS,callMain \
  -o "$OUT_DIR/mrbc-runner.js"

emcc "$APP_DIR/host.c" \
  "$MRUBYC_CACHE/build/libmrubyc.a" \
  -I"$MRUBYC_CACHE/src" \
  -I"$MRUBYC_CACHE/hal/emscripten" \
  -Oz \
  -DNDEBUG \
  -DMRBC_SUPPORT_OP_EXT=1 \
  -DMRBC_USE_MATH=1 \
  -sENVIRONMENT=worker \
  -sMODULARIZE=1 \
  -sEXPORT_NAME=MrubycFactory \
  -sINVOKE_RUN=0 \
  -sEXIT_RUNTIME=0 \
  -sALLOW_MEMORY_GROWTH=1 \
  -sINITIAL_MEMORY=2097152 \
  -sMAXIMUM_MEMORY=67108864 \
  -sEXPORTED_FUNCTIONS=_mrubyc_pg_boot,_mrubyc_pg_load,_mrubyc_pg_tick,_mrubyc_pg_step,_mrubyc_pg_finish,_mrubyc_pg_button_down,_mrubyc_pg_set_key,_mrubyc_pg_reset_input,_malloc,_free \
  -sEXPORTED_RUNTIME_METHODS=writeArrayToMemory,UTF8ToString,HEAPU8 \
  --no-entry \
  -o "$OUT_DIR/mrubyc-playground.js"

chmod 644 \
  "$OUT_DIR/mrbc-runner.js" "$OUT_DIR/mrbc-runner.wasm" \
  "$OUT_DIR/mrubyc-playground.js" "$OUT_DIR/mrubyc-playground.wasm" \
  "$OUT_DIR/mruby-compiler.LICENSE.txt" "$OUT_DIR/mruby-compiler2.LICENSE.txt" \
  "$OUT_DIR/prism.LICENSE.txt" "$OUT_DIR/prism-utf8.LICENSE.txt" \
  "$OUT_DIR/mrubyc.LICENSE.txt"
ls -lh \
  "$OUT_DIR/mrbc-runner.js" "$OUT_DIR/mrbc-runner.wasm" \
  "$OUT_DIR/mrubyc-playground.js" "$OUT_DIR/mrubyc-playground.wasm"
sha256sum \
  "$OUT_DIR/mrbc-runner.js" "$OUT_DIR/mrbc-runner.wasm" \
  "$OUT_DIR/mrubyc-playground.js" "$OUT_DIR/mrubyc-playground.wasm"
