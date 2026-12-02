'use strict';
/* global importScripts, Module */

// mruby VM host. The Emscripten runtime is loaded in a classic worker so a
// blocking Ruby program never freezes the page and can always be terminated.

let runtimeReady;
let runtimeReadyResolve;
let runtimeReadyReject;

function resetRuntimePromise() {
  runtimeReady = new Promise((resolve, reject) => {
    runtimeReadyResolve = resolve;
    runtimeReadyReject = reject;
  });
}

resetRuntimePromise();

self.Module = {
  print: (text) => self.postMessage({ type: 'native-stdout', text }),
  printErr: (text) => self.postMessage({ type: 'native-stderr', text }),
  onRuntimeInitialized: () => runtimeReadyResolve(),
  onAbort: (reason) => runtimeReadyReject(new Error(String(reason ?? 'wasm aborted'))),
};

self.postMessage({ op: 'boot-progress', stage: 'fetch' });
importScripts('/mruby-wasm/mruby-playground.js');
self.postMessage({ op: 'boot-progress', stage: 'compile' });

const textDecoder = new TextDecoder();
const textEncoder = new TextEncoder();

function truncate(text, limit = 4096) {
  const value = String(text);
  return value.length > limit ? `${value.slice(0, limit)}…` : value;
}

function cstring(name) {
  return Module.ccall(name, 'string', [], []);
}

function withBytes(text, fn) {
  const raw = textEncoder.encode(String(text));
  const bytes = new Uint8Array(raw.length + 1);
  bytes.set(raw);
  const pointer = Module._malloc(bytes.length);
  try {
    Module.writeArrayToMemory(bytes, pointer);
    return fn(pointer, raw.length);
  } finally {
    Module._free(pointer);
  }
}

function captureOutcome(status) {
  return {
    ok: status === 0,
    status,
    value: truncate(cstring('mrb_pg_result')),
    className: cstring('mrb_pg_class_name'),
    error: {
      name: cstring('mrb_pg_error_name'),
      message: truncate(cstring('mrb_pg_error_message'), 2048),
    },
    stdout: truncate(cstring('mrb_pg_stdout')),
    stderr: truncate(cstring('mrb_pg_stderr')),
  };
}

function evalRuby(code) {
  const status = withBytes(code, (pointer, length) => Module._mrb_pg_eval(pointer, length));
  return captureOutcome(status);
}

function callbackRuby(id, payload) {
  Module._mrb_pg_clear_captures();
  const accepted = withBytes(payload ?? '', (pointer) =>
    Module._mrb_pg_callback(Number(id), pointer),
  );
  const outcome = captureOutcome(accepted ? 0 : 1);
  Module._mrb_pg_clear_captures();
  return outcome;
}

function fsSafeStat(path) {
  try {
    return Module.FS.stat(path);
  } catch {
    return null;
  }
}

function fsList() {
  const entries = [];
  const skipped = new Set(['/dev', '/proc']);
  const walk = (path, depth) => {
    if (depth > 6 || entries.length >= 500 || skipped.has(path)) return;
    let names;
    try {
      names = Module.FS.readdir(path);
    } catch {
      return;
    }
    for (const name of names) {
      if (name === '.' || name === '..') continue;
      const child = path === '/' ? `/${name}` : `${path}/${name}`;
      const stat = fsSafeStat(child);
      if (!stat) continue;
      const directory = Module.FS.isDir(stat.mode);
      entries.push({ path: child, type: directory ? 'directory' : 'file', size: stat.size ?? 0 });
      if (directory) walk(child, depth + 1);
      if (entries.length >= 500) return;
    }
  };
  walk('/', 0);
  return entries;
}

function fsRead(path) {
  try {
    const bytes = Module.FS.readFile(String(path));
    return {
      ok: true,
      content: truncate(textDecoder.decode(bytes), 8192),
      size: bytes.length,
    };
  } catch (error) {
    return { ok: false, error: String(error?.message ?? error) };
  }
}

async function boot() {
  const started = performance.now();
  await runtimeReady;
  self.postMessage({ op: 'boot-progress', stage: 'instantiate' });
  const instantiateStart = performance.now();
  if (!Module._mrb_pg_boot()) throw new Error('mrb_open or the playground prelude failed.');
  self.postMessage({ op: 'boot-progress', stage: 'prelude' });
  const instantiateMs = performance.now() - instantiateStart;
  return {
    description: cstring('mrb_pg_description'),
    platform: 'wasm32-emscripten',
    engine: 'mruby',
    version: '4.0.0',
    instantiateMs: Math.round(instantiateMs),
    totalMs: Math.round(performance.now() - started),
    wasmBytes: 0,
  };
}

async function handle(message) {
  switch (message.op) {
    case 'boot':
      return { ok: true, info: await boot() };
    case 'eval':
      return evalRuby(String(message.code ?? ''));
    case 'callback':
      return { ok: true, outcome: callbackRuby(message.callbackId, message.payload) };
    case 'reset-stage':
      Module._mrb_pg_reset_stage();
      return { ok: true };
    case 'fs-list':
      return { ok: true, entries: fsList() };
    case 'fs-read':
      return fsRead(message.path);
    default:
      return { ok: false, error: { name: 'Error', message: `Unknown op: ${message.op}` } };
  }
}

let opChain = Promise.resolve();

self.addEventListener('message', async (event) => {
  const { id, op } = event.data ?? {};
  const run = opChain.then(() => handle({ op, ...(event.data ?? {}) }));
  opChain = run.catch(() => {});
  try {
    const result = await run;
    self.postMessage({ id, ...result });
  } catch (error) {
    self.postMessage({
      id,
      ok: false,
      error: {
        name: error?.constructor?.name ?? 'Error',
        message: truncate(error?.message ?? String(error), 2048),
      },
    });
  }
});
