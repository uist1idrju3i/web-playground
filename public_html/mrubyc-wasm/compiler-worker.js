'use strict';
/* global importScripts, MrbcFactory */

// mrbc compiler worker. A fresh module instance is created for each compile so
// compiler process state can never leak into the next source file.

importScripts('/mrubyc-wasm/mrbc-runner.js');

function joinLines(parts) {
  return parts.join('\n').trim();
}

async function compile(source) {
  const started = performance.now();
  const stdout = [];
  const stderr = [];
  let instance;
  try {
    instance = await MrbcFactory({
      print: (text) => stdout.push(text),
      printErr: (text) => stderr.push(text),
    });

    instance.FS.writeFile('/input.rb', String(source));
    const status = instance.callMain(['-o', '/out.mrb', '/input.rb']);
    const compileMs = Math.round(performance.now() - started);
    const errorText = joinLines(stderr) || joinLines(stdout);

    if (status !== 0) {
      return {
        ok: false,
        compileMs,
        stdout: joinLines(stdout),
        stderr: errorText || `mrbc exited with status ${status}`,
        error: {
          name: 'CompileError',
          message: errorText || `mrbc exited with status ${status}`,
        },
      };
    }

    let bytes;
    try {
      bytes = instance.FS.readFile('/out.mrb');
    } catch (error) {
      return {
        ok: false,
        compileMs,
        stdout: joinLines(stdout),
        stderr: errorText,
        error: {
          name: 'CompileError',
          message: `mrbc did not produce bytecode: ${error?.message ?? error}`,
        },
      };
    }

    const copy = bytes.slice();
    return {
      ok: true,
      compileMs,
      stdout: joinLines(stdout),
      stderr: joinLines(stderr),
      bytecode: copy.buffer,
      byteLength: copy.byteLength,
    };
  } catch (error) {
    return {
      ok: false,
      compileMs: Math.round(performance.now() - started),
      stdout: joinLines(stdout),
      stderr: joinLines(stderr),
      error: {
        name: error?.constructor?.name ?? 'CompileError',
        message: String(error?.message ?? error),
      },
    };
  }
}

self.addEventListener('message', async (event) => {
  const { id, source } = event.data ?? {};
  const result = await compile(source ?? '');
  const transfer = result.bytecode ? [result.bytecode] : [];
  self.postMessage({ id, ...result }, transfer);
});
