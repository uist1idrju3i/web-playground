import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { snippetGroups } from '../../public_html/mruby-wasm/snippets.js';
import { base64UrlDecode, base64UrlEncode } from '../../public_html/mruby-wasm/share-codec.js';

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
    readFileSync('public_html/mruby-wasm/mruby-compiler2.LICENSE.txt', 'utf8'),
    /HASUMI Hitoshi/,
  );
  assert.match(readFileSync('public_html/mruby-wasm/prism.LICENSE.txt', 'utf8'), /Shopify/);
  assert.match(
    readFileSync('public_html/mruby-wasm/prism-utf8.LICENSE.txt', 'utf8'),
    /Bjoern Hoehrmann/,
  );
  assert.match(
    readFileSync('scripts/build-mruby-wasm.sh', 'utf8'),
    /ee059445af5fde67054fb5207482b72cc1d2e1aa/,
  );
  assert.match(readFileSync('wasm/apps/mruby-playground/host.c', 'utf8'), /mrb_pg_eval/);
});

test('share codec round-trips Unicode mruby source as URL-safe base64', () => {
  const source = 'puts "こんにちは 🎆"\nStage.text(10, 20, "#colors+slashes/")';
  const encoded = base64UrlEncode(source);
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.equal(base64UrlDecode(encoded), source);
});

test('workbench palette meets WCAG AA contrast for rendered text roles', () => {
  const css = readFileSync('public_html/mruby-wasm/app.css', 'utf8');
  const vars = Object.fromEntries(
    [...css.matchAll(/(--wb-[\w-]+):\s*(#[0-9a-f]{6})/gi)].map((match) => [match[1], match[2]]),
  );
  const rgb = (hex) =>
    hex
      .slice(1)
      .match(/../g)
      .map((part) => parseInt(part, 16) / 255);
  const luminance = (hex) => {
    const [r, g, b] = rgb(hex).map((c) =>
      c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4,
    );
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (fg, bg) => {
    const [hi, lo] = [luminance(fg), luminance(bg)].sort((a, b) => b - a);
    return (hi + 0.05) / (lo + 0.05);
  };
  const pairs = [
    ['--wb-ink', '--wb-bg'],
    ['--wb-muted', '--wb-surface'],
    ['--wb-muted', '--wb-bg'],
    ['--wb-accent-ink', '--wb-accent'],
    ['--wb-danger', '--wb-bg'],
    ['--wb-warn', '--wb-bg'],
  ];
  for (const [fgName, bgName] of pairs) {
    const value = ratio(vars[fgName], vars[bgName]);
    assert.ok(value >= 4.5, `${fgName} on ${bgName}: ${value.toFixed(2)}`);
  }
});
