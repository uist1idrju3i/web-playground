import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { snippetGroups } from '../../public_html/mruby-wasm/snippets.js';

test('mruby snippet ids are unique and every snippet is runnable source text', () => {
  const ids = new Set();
  let count = 0;
  for (const group of snippetGroups) {
    assert.ok(group.title);
    for (const item of group.items) {
      count += 1;
      assert.ok(!ids.has(item.id), `duplicate snippet id ${item.id}`);
      ids.add(item.id);
      assert.ok(item.title, `${item.id} has no title`);
      assert.ok(item.code.trim().length > 0, `${item.id} has empty code`);
      assert.ok(!item.code.includes('JS.'), `${item.id} uses ruby.wasm-only JS interop`);
      assert.ok(!item.code.includes('require '), `${item.id} uses unsupported require`);
    }
  }
  assert.ok(
    count >= 20,
    'the gallery should cover tour, VM, browser, canvas, audio, and failure cases',
  );
});

test('stage snippets only use the implemented mruby bridge API', () => {
  const implemented = new Set([
    'out',
    'clear',
    'rect',
    'circle',
    'text',
    'beep',
    'on_click',
    'on_key',
    'on_frame',
  ]);
  for (const group of snippetGroups) {
    for (const item of group.items) {
      for (const match of item.code.matchAll(/Stage\.([a-z_]+)/g)) {
        assert.ok(implemented.has(match[1]), `${item.id} uses missing Stage.${match[1]}`);
      }
    }
  }
});

test('committed mruby wasm artifacts stay within the playground size budget', () => {
  const wasm = statSync('public_html/mruby-wasm/mruby-playground.wasm');
  const glue = statSync('public_html/mruby-wasm/mruby-playground.js');
  assert.ok(wasm.size > 500_000, 'wasm artifact is unexpectedly small');
  assert.ok(wasm.size < 1_200_000, `wasm artifact too large: ${wasm.size}`);
  assert.ok(glue.size < 150_000, `JS glue too large: ${glue.size}`);
});

test('mruby license and rebuild inputs are present', () => {
  assert.match(
    readFileSync('public_html/mruby-wasm/mruby.LICENSE.txt', 'utf8'),
    /mruby developers/,
  );
  assert.match(
    readFileSync('scripts/build-mruby-wasm.sh', 'utf8'),
    /831da26b9021de0369d17b71b5667e2941a1a32d/,
  );
  assert.match(readFileSync('wasm/apps/mruby-playground/host.c', 'utf8'), /mrb_pg_eval/);
});
