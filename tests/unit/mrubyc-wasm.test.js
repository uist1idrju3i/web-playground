import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, statSync } from 'node:fs';
import { snippetGroups, featureChecks } from '../../public_html/mrubyc-wasm/snippets.js';
import { base64UrlDecode, base64UrlEncode } from '../../public_html/mrubyc-wasm/share-codec.js';

test('mruby/c snippet ids are unique and snippets stay inside the implemented language surface', () => {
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
      assert.ok(!item.code.includes('Regexp.new'), `${item.id} hides missing Regexp`);
    }
  }
  assert.ok(count >= 9, 'the gallery should cover language, scheduler, browser, and failure cases');
});

test('stage and input snippets only use the implemented mruby/c bridge API', () => {
  const implemented = new Set(['out', 'clear', 'rect', 'circle', 'text', 'beep']);
  for (const group of snippetGroups) {
    for (const item of group.items) {
      for (const match of item.code.matchAll(/Stage\.([a-z_]+)/g)) {
        assert.ok(implemented.has(match[1]), `${item.id} uses missing Stage.${match[1]}`);
      }
    }
  }
  const inputApi = new Set(['button_pressed?', 'key', 'now_ms']);
  for (const group of snippetGroups) {
    for (const item of group.items) {
      for (const match of item.code.matchAll(/Input\.([a-z_?]+)/g)) {
        assert.ok(inputApi.has(match[1]), `${item.id} uses missing Input.${match[1]}`);
      }
    }
  }
});

test('committed mruby/c wasm artifacts stay within the embedded size budget', () => {
  const vmWasm = statSync('public_html/mrubyc-wasm/mrubyc-playground.wasm');
  const vmGlue = statSync('public_html/mrubyc-wasm/mrubyc-playground.js');
  const compilerWasm = statSync('public_html/mrubyc-wasm/mrbc-runner.wasm');
  const compilerGlue = statSync('public_html/mrubyc-wasm/mrbc-runner.js');
  assert.ok(vmWasm.size > 90_000, 'VM wasm artifact is unexpectedly small');
  assert.ok(vmWasm.size < 180_000, `VM wasm artifact too large: ${vmWasm.size}`);
  assert.ok(vmGlue.size < 40_000, `VM JS glue too large: ${vmGlue.size}`);
  assert.ok(compilerWasm.size < 700_000, `compiler wasm artifact too large: ${compilerWasm.size}`);
  assert.ok(compilerGlue.size < 100_000, `compiler JS glue too large: ${compilerGlue.size}`);
});

test('mruby/c and compiler licenses and pinned rebuild inputs are present', () => {
  assert.match(readFileSync('public_html/mrubyc-wasm/mrubyc.LICENSE.txt', 'utf8'), /BSD/);
  assert.match(
    readFileSync('public_html/mrubyc-wasm/mruby-compiler.LICENSE.txt', 'utf8'),
    /mruby developers/,
  );
  assert.match(
    readFileSync('public_html/mrubyc-wasm/mruby-compiler2.LICENSE.txt', 'utf8'),
    /HASUMI Hitoshi/,
  );
  assert.match(readFileSync('public_html/mrubyc-wasm/prism.LICENSE.txt', 'utf8'), /Shopify/);
  assert.match(
    readFileSync('public_html/mrubyc-wasm/prism-utf8.LICENSE.txt', 'utf8'),
    /Bjoern Hoehrmann/,
  );
  const build = readFileSync('scripts/build-mrubyc-wasm.sh', 'utf8');
  assert.match(build, /0e9c894c91c5c8543e05ea8e872c5bddb04b4ebd/);
  assert.match(build, /ee059445af5fde67054fb5207482b72cc1d2e1aa/);
  assert.equal((build.match(/sINITIAL_MEMORY=2097152/g) ?? []).length, 2);
  assert.equal((build.match(/sMAXIMUM_MEMORY=67108864/g) ?? []).length, 2);
  assert.match(build, /MRBC_USE_MATH=1/);
  assert.match(build, /git -C "\$MRUBYC_CACHE" apply "\$APP_DIR\/mrubyc-math-log\.patch"/);
  assert.match(build, /apply --reverse --check/);
  assert.ok(!build.includes('checkout -- src/c_math.c'));
  assert.match(
    readFileSync('wasm/apps/mrubyc-playground/mrubyc-math-log.patch', 'utf8'),
    /argc == 2/,
  );
  const host = readFileSync('wasm/apps/mrubyc-playground/host.c', 'utf8');
  assert.match(host, /mrubyc_pg_boot/);
  assert.match(host, /c_browser_sleep/);
  assert.match(host, /mrbc_define_method\(0, 0, "sleep", c_browser_sleep\)/);
  assert.match(host, /mrbc_define_method\(0, 0, "sleep_ms", c_browser_sleep_ms\)/);
  const step = host.slice(host.indexOf('int mrubyc_pg_step'));
  assert.ok(!step.includes('root_tcb->vm.flag_preemption = 1'));
});

test('feature matrix declares both supported and documented missing features', () => {
  const ids = new Set(featureChecks.map((check) => check.id));
  assert.equal(ids.size, featureChecks.length);
  assert.ok(featureChecks.length >= 8);
  assert.ok(featureChecks.some((check) => check.expect === 'pass'));
  assert.ok(featureChecks.some((check) => check.expect === 'limited'));
  assert.ok(featureChecks.some((check) => check.id === 'regexp' && check.expect === 'limited'));
});

test('runtime worker bounds hostile output and preserves final unterminated print', () => {
  const worker = readFileSync('public_html/mrubyc-wasm/runtime-worker.js', 'utf8');
  assert.match(worker, /OUTPUT_LIMIT = 16_384/);
  assert.match(worker, /STAGE_OP_LIMIT = 2048/);
  assert.match(worker, /output truncated/);
  assert.match(worker, /droppedTail/);
  assert.match(worker, /final dropped output tail/);
  assert.match(worker, /includeDroppedTail: finalStatus !== 1/);
});

test('killing during compilation invalidates the pending run before launch', () => {
  const app = readFileSync('public_html/mrubyc-wasm/app.js', 'utf8');
  assert.match(app, /const token = \+\+runToken/);
  assert.match(app, /runToken \+= 1;\s*terminateRuntime\(\)/);
  assert.equal((app.match(/token !== runToken/g) ?? []).length, 3);
});

test('shared source requires an explicit run gesture and audio unlock is gesture-bound', () => {
  const app = readFileSync('public_html/mrubyc-wasm/app.js', 'utf8');
  assert.match(app, /shared source loaded; press Compile & Run to execute it/);
  assert.match(app, /runCurrent\(\{ userGesture: true \}\)/);
  assert.match(app, /source\.includes\('Stage\.beep'\) && userGesture/);
});

test('share codec round-trips Unicode mruby/c source as URL-safe base64', () => {
  const source = 'puts "こんにちは 🎆"\nStage.text(10, 20, "#colors+slashes/")';
  const encoded = base64UrlEncode(source);
  assert.doesNotMatch(encoded, /[+/=]/);
  assert.equal(base64UrlDecode(encoded), source);
});

test('workbench palette meets WCAG AA contrast for rendered text roles', () => {
  const css = readFileSync('public_html/mrubyc-wasm/app.css', 'utf8');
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
