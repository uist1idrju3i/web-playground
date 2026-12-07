'use strict';
/* global importScripts, MrubycFactory */

// mruby/c runtime worker. One worker executes one bytecode image; terminating
// this worker is the hard stop boundary for runaway programs.

importScripts('/mrubyc-wasm/mrubyc-playground.js');

const textEncoder = new TextEncoder();
let moduleInstance = null;
let scheduler = null;
let finished = false;

function truncate(text, limit = 8192) {
  const value = String(text);
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function postError(error) {
  self.postMessage({
    type: 'runtime-error',
    message: truncate(error?.message ?? String(error), 2048),
  });
}

function withCString(text, fn) {
  const raw = textEncoder.encode(String(text));
  const bytes = new Uint8Array(raw.length + 1);
  bytes.set(raw);
  const pointer = moduleInstance._malloc(bytes.length);
  try {
    moduleInstance.writeArrayToMemory(bytes, pointer);
    return fn(pointer);
  } finally {
    moduleInstance._free(pointer);
  }
}

function stopTimer() {
  if (scheduler) clearInterval(scheduler);
  scheduler = null;
}

function finish(status) {
  if (finished) return;
  finished = true;
  stopTimer();
  const finalStatus = moduleInstance._mrubyc_pg_finish();
  self.postMessage({ type: 'done', status: finalStatus || status });
}

function pump() {
  if (!moduleInstance || finished) return;
  try {
    moduleInstance._mrubyc_pg_tick();
    const status = moduleInstance._mrubyc_pg_step(200);
    if (status !== 0) finish(status);
  } catch (error) {
    postError(error);
    finish(2);
  }
}

async function run(bytecode) {
  moduleInstance = await MrubycFactory({
    mrubycOutput: (text) => self.postMessage({ type: 'stdout', text }),
    mrubycError: (text) => self.postMessage({ type: 'stderr', text }),
    onAbort: (reason) => postError(new Error(String(reason ?? 'wasm aborted'))),
  });

  if (!moduleInstance._mrubyc_pg_boot()) throw new Error('mrbc_init failed');
  const bytes = new Uint8Array(bytecode);
  const pointer = moduleInstance._malloc(bytes.byteLength);
  moduleInstance.HEAPU8.set(bytes, pointer);
  if (!moduleInstance._mrubyc_pg_load(pointer, bytes.byteLength)) {
    moduleInstance._free(pointer);
    throw new Error('mruby/c rejected the RITE bytecode');
  }

  self.postMessage({ type: 'started', byteLength: bytes.byteLength });
  scheduler = setInterval(pump, 10);
  pump();
}

self.addEventListener('message', (event) => {
  const data = event.data ?? {};
  try {
    switch (data.op) {
      case 'run':
        run(data.bytecode).catch((error) => {
          postError(error);
          finish(2);
        });
        break;
      case 'button':
        moduleInstance?._mrubyc_pg_button_down();
        break;
      case 'key':
        if (moduleInstance)
          withCString(data.key ?? '', (pointer) => moduleInstance._mrubyc_pg_set_key(pointer));
        break;
      case 'reset-input':
        moduleInstance?._mrubyc_pg_reset_input();
        break;
    }
  } catch (error) {
    postError(error);
  }
});
