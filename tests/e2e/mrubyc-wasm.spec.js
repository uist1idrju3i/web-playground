import { expect, test } from '@playwright/test';

function trackExternalRequests(page, baseURL) {
  const sameOrigin = new URL(baseURL).origin;
  const cdnjs = /^\/ajax\/libs\/[^/]+\/\d+\.\d+\.\d+\//;
  const externalRequests = [];
  const listener = (request) => {
    const url = new URL(request.url());
    if (
      url.origin !== sameOrigin &&
      !(url.origin === 'https://cdnjs.cloudflare.com' && cdnjs.test(url.pathname))
    ) {
      externalRequests.push(request.url());
    }
  };
  page.context().on('request', listener);
  return { externalRequests, stop: () => page.context().off('request', listener) };
}

async function collectDiagnostics(page) {
  const consoleErrors = [];
  const pageErrors = [];
  await page.addInitScript(() => {
    window.__securityPolicyViolations = [];
    document.addEventListener('securitypolicyviolation', (event) => {
      window.__securityPolicyViolations.push({
        directive: event.violatedDirective,
        blockedURI: event.blockedURI,
        sample: event.sample,
      });
    });
  });
  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text());
  });
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  return { consoleErrors, pageErrors };
}

async function assertClean(page, diagnostics) {
  const violations = await page.evaluate(() => window.__securityPolicyViolations ?? []);
  expect(violations).toEqual([]);
  expect(diagnostics.consoleErrors).toEqual([]);
  expect(diagnostics.pageErrors).toEqual([]);
}

async function waitForBoot(page) {
  await expect(page.locator('#vm-state')).toContainText('ready', { timeout: 20_000 });
}

async function typeAndRun(page, source) {
  const cm = page.locator('.CodeMirror');
  if (await cm.count()) {
    await cm.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(source);
  } else {
    await page.locator('#code-editor').fill(source);
  }
  await page.locator('#run-button').click();
}

test('mruby/c app compiles Ruby source and executes bytecode on the small VM', async ({
  page,
  baseURL,
}) => {
  const diagnostics = await collectDiagnostics(page);
  const requestTracker = trackExternalRequests(page, baseURL);
  await page.goto('/mrubyc-wasm/');
  await expect(page.getByRole('heading', { name: 'mruby/c.wasm Playground' })).toBeVisible();
  await waitForBoot(page);
  await page.locator('#boot-panel').evaluate((el) => (el.open = true));
  await expect(page.locator('#boot-metrics')).toContainText('mruby/c upstream master');
  await expect(page.locator('#boot-metrics')).toContainText('65,536 bytes');
  await expect(page.locator('body')).toHaveAttribute('data-app-ready', 'true');
  await expect(page.locator('.irb-entry').last()).toContainText('compiled to');
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally');
  await expect(page.locator('#bytecode-view')).toContainText('RITE0400');
  await assertClean(page, diagnostics);
  expect(requestTracker.externalRequests).toEqual([]);
  requestTracker.stop();
});

test('compile errors are reported and the page can compile again', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'def broken(');
  await expect(page.locator('.irb-entry').last()).toContainText('CompileError', {
    timeout: 10_000,
  });
  await expect(page.locator('#bytecode-view')).toContainText('Compilation failed');
  await expect(page.locator('#bytecode-view')).not.toContainText('RITE0400');
  await expect(page.locator('#vm-state')).toContainText('ready');
  await typeAndRun(page, 'puts "recovered after syntax error"');
  await expect(page.locator('.irb-entry').last()).toContainText('recovered after syntax error');
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally');
  await assertClean(page, diagnostics);
});

test('runtime exceptions do not corrupt later fresh VM runs', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'raise "boom from spec"');
  await expect(page.locator('.irb-entry').last()).toContainText('boom from spec', {
    timeout: 10_000,
  });
  await expect(page.locator('#vm-state')).toContainText('ready');
  await typeAndRun(page, '$state = 41; puts "state set"');
  await expect(page.locator('.irb-entry').last()).toContainText('state set');
  await typeAndRun(page, 'puts($state.nil? ? "fresh vm" : "state leaked")');
  await expect(page.locator('.irb-entry').last()).toContainText('fresh vm');
  await assertClean(page, diagnostics);
});

test('button polling snippet observes a stage click', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await page.locator('#snippet-select').selectOption('button-poll');
  await expect(page.locator('.irb-entry').last()).toContainText('compiled to', { timeout: 10_000 });
  await page.locator('#stage-btn').click();
  await expect(page.locator('.irb-entry').last()).toContainText('button press observed', {
    timeout: 8_000,
  });
  await expect(page.locator('#stage-out')).toContainText('button press observed');
  await assertClean(page, diagnostics);
});

test('canvas snippet paints pixels through the mruby/c stage bridge', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally');
  const painted = await page.locator('#stage-canvas').evaluate((canvas) => {
    const ctx = canvas.getContext('2d');
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let colored = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] > 0) colored += 1;
    return colored;
  });
  expect(painted).toBeGreaterThan(100);
  await assertClean(page, diagnostics);
});

test('feature matrix reports support and missing mruby/c features', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  const rows = page.locator('.feature-row');
  const arrayRow = rows.filter({ hasText: 'Array and blocks' });
  await arrayRow.locator('.feature-run').click();
  await expect(arrayRow.locator('.status-chip')).toContainText('pass', { timeout: 8_000 });
  const taskRow = rows.filter({ hasText: 'Task::Queue' });
  await taskRow.locator('.feature-run').click();
  await expect(taskRow.locator('.status-chip')).toContainText('pass', { timeout: 8_000 });
  const mathRow = rows.filter({ hasText: 'Math module' });
  await mathRow.locator('.feature-run').click();
  await expect(mathRow.locator('.status-chip')).toContainText('pass', { timeout: 8_000 });
  const regexpRow = rows.filter({ hasText: 'Regexp literals' });
  await regexpRow.locator('.feature-run').click();
  await expect(regexpRow.locator('.status-chip')).toContainText('limited', { timeout: 8_000 });
  await assertClean(page, diagnostics);
});

test('long stdout lines remain one copyable output stream', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'print "a" * 5000');
  const entry = page.locator('.irb-entry').last();
  await expect(entry).toContainText('finished normally', { timeout: 8_000 });
  await expect(entry.locator('.irb-stdout')).toHaveCount(1);
  const text = await entry.locator('.irb-stdout').textContent();
  expect(text).toBe('a'.repeat(5000));
  await assertClean(page, diagnostics);
});

test('output printed before a tight loop survives Kill', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'puts "before-spin"\nloop do\nend');
  await expect(page.locator('.irb-entry').last()).toContainText('compiled to', {
    timeout: 8_000,
  });
  await expect(page.locator('#kill-button')).toBeVisible();
  await page.waitForTimeout(100);
  await page.locator('#kill-button').click();
  const entry = page.locator('.irb-entry').last();
  await expect(entry).toContainText('VM worker killed');
  await expect(entry).toContainText(/before-spin[\s\S]*before-spin/);
  await assertClean(page, diagnostics);
});

test('kill terminates a runaway worker and the next run starts cleanly', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'loop do\nend');
  await expect(page.locator('#kill-button')).toBeVisible();
  await page.locator('#kill-button').click();
  await expect(page.locator('#vm-state')).toContainText('ready');
  await typeAndRun(page, 'puts "alive after kill"');
  await expect(page.locator('.irb-entry').last()).toContainText('alive after kill');
  await assertClean(page, diagnostics);
});

test('rapid repeated run gestures collapse into one execution', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally');
  const before = await page.locator('.irb-entry').count();
  await typeAndRun(page, 'sleep 1\nputs "late"');
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally', {
    timeout: 8_000,
  });
  await page.evaluate(() => {
    const button = document.querySelector('#run-button');
    button.click();
    button.click();
    button.click();
  });
  await expect(page.locator('.irb-entry').last()).toContainText('late', { timeout: 8_000 });
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally');
  expect(await page.locator('.irb-entry').count()).toBe(before + 2);
  await assertClean(page, diagnostics);
});

test('final print without newline is captured before completion', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'print "final without newline"');
  await expect(page.locator('.irb-entry').last()).toContainText('final without newline', {
    timeout: 8_000,
  });
  await expect(page.locator('.irb-entry').last()).toContainText('finished normally');
  await assertClean(page, diagnostics);
});

test('shared links load source without auto-executing it', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  const source = 'puts "shared execution requires a click"';
  const encoded = Buffer.from(source, 'utf8').toString('base64url');
  await page.goto(`/mrubyc-wasm/#c=${encoded}`);
  await waitForBoot(page);
  await expect(page.locator('#snippet-note')).toContainText('press Compile & Run');
  await expect(page.locator('.irb-entry')).toHaveCount(0);
  await page.locator('#run-button').click();
  await expect(page.locator('.irb-entry').last()).toContainText(
    'shared execution requires a click',
  );
  await assertClean(page, diagnostics);
});

test('exceptions remain visible when verbose output exceeds the safety cap', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, '2000.times { print "abcdefghij" }\nraise "boom after verbose"');
  await expect(page.locator('.irb-entry').last()).toContainText('output truncated', {
    timeout: 10_000,
  });
  await expect(page.locator('.irb-entry').last()).toContainText('boom after verbose');
  await expect(page.locator('.irb-entry').last()).toContainText('finished with an exception');
  await assertClean(page, diagnostics);
});

test('clear is disabled while a run is active and re-enabled after kill', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'loop do\nend');
  await expect(page.locator('#clear-log')).toBeDisabled();
  await page.locator('#kill-button').click();
  await expect(page.locator('#clear-log')).toBeEnabled();
  await assertClean(page, diagnostics);
});

test('tight stage output loops are capped so Kill stays responsive', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mrubyc-wasm/');
  await waitForBoot(page);
  await typeAndRun(page, 'loop do\n Stage.out("flood")\nend');
  await expect(page.locator('.irb-entry').last()).toContainText('Stage output truncated', {
    timeout: 8_000,
  });
  await page.locator('#kill-button').click();
  await expect(page.locator('#vm-state')).toContainText('ready');
  await assertClean(page, diagnostics);
});

for (const viewport of [
  { width: 375, height: 667 },
  { width: 667, height: 375 },
]) {
  test(`iPhone viewport ${viewport.width}×${viewport.height} keeps controls in bounds`, async ({
    page,
  }) => {
    const diagnostics = await collectDiagnostics(page);
    await page.setViewportSize(viewport);
    await page.goto('/mrubyc-wasm/');
    await waitForBoot(page);
    const bounds = await page.evaluate(() => {
      const controls = [
        document.querySelector('#snippet-select'),
        document.querySelector('#run-button'),
        document.querySelector('#share-button'),
        document.querySelector('#reset-stage'),
        document.querySelector('#stage-btn'),
      ].filter(Boolean);
      return {
        documentWidth: document.documentElement.scrollWidth,
        viewportWidth: window.innerWidth,
        controls: controls.map((el) => {
          const rect = el.getBoundingClientRect();
          return { right: rect.right, width: rect.width, height: rect.height };
        }),
      };
    });
    expect(bounds.documentWidth).toBeLessThanOrEqual(bounds.viewportWidth);
    for (const control of bounds.controls) {
      expect(control.right).toBeLessThanOrEqual(bounds.viewportWidth);
      expect(control.height).toBeGreaterThanOrEqual(24);
    }
    const selectHeight = await page
      .locator('#snippet-select')
      .evaluate((el) => el.getBoundingClientRect().height);
    expect(selectHeight).toBeGreaterThanOrEqual(44);
    await assertClean(page, diagnostics);
  });
}
