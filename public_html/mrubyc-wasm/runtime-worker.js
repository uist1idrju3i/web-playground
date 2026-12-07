'use strict';
/* global importScripts, MrubycFactory */

// mruby/c runtime worker. One worker executes one bytecode image; terminating
// this worker is the hard stop boundary for runaway programs.

const postToMain = self.postMessage.bind(self);
const STAGE_OP_LIMIT = 2048;
let stageOpCount = 0;
let stageTruncationPosted = false;

// EM_ASM in the native host posts stage operations directly through the worker
// global. Cap that channel here so an accidental tight drawing loop cannot
// flood the page thread faster than Kill can be pressed.
self.postMessage = function guardedPostMessage(message, ...rest) {
  if (message?.type === 'stage-op') {
    if (stageOpCount >= STAGE_OP_LIMIT) {
      if (!stageTruncationPosted) {
        stageTruncationPosted = true;
        postToMain({ type: 'stage-op', op: 'output-truncated' });
      }
      return;
    }
    stageOpCount += 1;
  }
  return postToMain(message, ...rest);
};

importScripts('/mrubyc-wasm/mrubyc-playground.js');

const textEncoder = new TextEncoder();
let moduleInstance = null;
let scheduler = null;
let finished = false;

const OUTPUT_LIMIT = 16_384;
const OUTPUT_FLUSH_MS = 25;
const outputStreams = {
  stdout: {
    buffer: '',
    accepted: 0,
    dropped: 0,
    droppedTail: '',
    overflowNoted: false,
    timer: null,
    lastFlushAt: -Infinity,
  },
  stderr: {
    buffer: '',
    accepted: 0,
    dropped: 0,
    droppedTail: '',
    overflowNoted: false,
    timer: null,
    lastFlushAt: -Infinity,
  },
};

function queueOutput(type, text) {
  const stream = outputStreams[type];
  if (!stream) return;
  const value = String(text ?? '');
  const room = Math.max(0, OUTPUT_LIMIT - stream.accepted);
  if (room > 0) {
    const kept = value.slice(0, room);
    stream.buffer += kept;
    stream.accepted += kept.length;
  }
  if (value.length > room) {
    const excess = value.slice(room);
    stream.dropped += excess.length;
    stream.droppedTail = `${stream.droppedTail}${excess}`.slice(-2048);
    if (stream.overflowNoted) return;
  }
  // postMessage itself does not need the worker to yield. Flush complete batches
  // synchronously at a bounded rate so output printed before a tight loop still
  // reaches the page; the timer remains the trailing-edge flush for normal code.
  if (stream.buffer && performance.now() - stream.lastFlushAt >= OUTPUT_FLUSH_MS) {
    flushOutput(type);
  } else if (!stream.timer) {
    stream.timer = setTimeout(() => flushOutput(type), OUTPUT_FLUSH_MS);
  }
}

function flushOutput(type, { includeDroppedTail = false } = {}) {
  const stream = outputStreams[type];
  if (!stream) return;
  stream.lastFlushAt = performance.now();
  if (stream.timer) clearTimeout(stream.timer);
  stream.timer = null;
  let text = stream.buffer;
  stream.buffer = '';
  if (stream.dropped > 0 && !stream.overflowNoted) {
    text += `${text.endsWith('\n') || text.length === 0 ? '' : '\n'}[output truncated: ${stream.dropped} bytes dropped]\n`;
    stream.dropped = 0;
    stream.overflowNoted = true;
  }
  if (includeDroppedTail && stream.droppedTail) {
    text += `${text.endsWith('\n') || text.length === 0 ? '' : '\n'}[final dropped output tail]\n${stream.droppedTail}\n`;
  }
  if (text) postToMain({ type, text });
}

function flushOutputs(options = {}) {
  flushOutput('stdout', options);
  flushOutput('stderr', options);
}

function truncate(text, limit = 8192) {
  const value = String(text);
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function postError(error) {
  postToMain({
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
  const finalStatus = moduleInstance?._mrubyc_pg_finish() || status;
  // The upstream HAL flushes unterminated print output in a microtask. Defer
  // completion by one macrotask so those bytes are posted before 'done'.
  setTimeout(() => {
    flushOutputs({ includeDroppedTail: finalStatus !== 1 });
    postToMain({ type: 'done', status: finalStatus });
  }, 0);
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
    mrubycOutput: (text) => queueOutput('stdout', text),
    mrubycError: (text) => queueOutput('stderr', text),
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

  postToMain({ type: 'started', byteLength: bytes.byteLength });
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
