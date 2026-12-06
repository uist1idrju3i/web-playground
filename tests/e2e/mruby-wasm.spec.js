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

test('mruby.wasm app boots the VM and runs the demo', async ({ page, baseURL }) => {
  const diagnostics = await collectDiagnostics(page);
  const requestTracker = trackExternalRequests(page, baseURL);
  await page.goto('/mruby-wasm/');
  await expect(page.getByRole('heading', { name: 'mruby.wasm Playground' })).toBeVisible();
  await waitForBoot(page);
  await page.locator('#boot-panel').evaluate((el) => (el.open = true));
  await expect(page.locator('#boot-metrics')).toContainText('mruby 4.1.0');
  await expect(page.locator('#boot-metrics')).toContainText('wasm32-emscripten');
  await expect(page.locator('body')).toHaveAttribute('data-app-ready', 'true');
  await expect(page.locator('.irb-entry').last()).toContainText('96 bars of sine');
  await assertClean(page, diagnostics);
  expect(requestTracker.externalRequests).toEqual([]);
  requestTracker.stop();
});

test('eval runs mruby code and preserves VM state', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await typeAndRun(page, 'puts "hello from spec"; 6 * 7');
  await expect(page.locator('.irb-entry').last()).toContainText('hello from spec');
  await expect(page.locator('.irb-entry').last()).toContainText('=> 42');

  await typeAndRun(page, '$spec_state = 40; nil');
  await expect(page.locator('.irb-entry').last()).toContainText('=> nil');
  await typeAndRun(page, '$spec_state + 2');
  await expect(page.locator('.irb-entry').last()).toContainText('=> 42');
  await assertClean(page, diagnostics);
});

test('exceptions are structured and do not kill the VM', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await typeAndRun(page, 'raise "boom"');
  await expect(page.locator('.irb-entry').last()).toContainText('RuntimeError: boom');
  await expect(page.locator('#vm-state')).toContainText('ready');
  await typeAndRun(page, '6 * 7');
  await expect(page.locator('.irb-entry').last()).toContainText('=> 42');
  await assertClean(page, diagnostics);
});

test('click callback returns from the page into mruby', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await page.locator('#snippet-select').selectOption('counter');
  await expect(page.locator('.irb-entry').last()).toContainText('listener armed');
  await page.locator('#stage-btn').click();
  await expect(page.locator('#stage-out')).toContainText('clicked 1 time', { timeout: 5_000 });
  await assertClean(page, diagnostics);
});

test('frame callback re-enters mruby repeatedly', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await page.locator('#snippet-select').selectOption('pulse');
  await expect(page.locator('#stage-out')).toContainText('frame 30', { timeout: 5_000 });
  await expect(page.locator('#stage-out')).toContainText('frame 60', { timeout: 5_000 });
  await assertClean(page, diagnostics);
});

test('canvas snippet paints pixels through the stage bridge', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await page.locator('#snippet-select').selectOption('rainbow');
  await expect(page.locator('.irb-entry').last()).toContainText('=>');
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

test('feature matrix rows report support and documented limits', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  const rows = page.locator('.feature-row', { has: page.locator('.feature-run') });
  const fiberRow = rows.filter({ hasText: 'Fiber.yield / resume' });
  await fiberRow.locator('.feature-run').click();
  await expect(fiberRow.locator('.status-chip')).toContainText('pass', { timeout: 5_000 });
  const threadRow = rows.filter({ hasText: 'Thread.new' });
  await threadRow.locator('.feature-run').click();
  await expect(threadRow.locator('.status-chip')).toContainText('limited', { timeout: 5_000 });
  for (const name of [
    'Regexp named captures',
    'String patterns',
    'Process.clock_gettime',
    'UTF-8 string length',
    'String#scrub',
  ]) {
    const row = rows.filter({ hasText: name });
    await row.locator('.feature-run').click();
    await expect(row.locator('.status-chip')).toContainText('pass', { timeout: 5_000 });
  }
  await assertClean(page, diagnostics);
});

test('MEMFS browser lists files written by mruby', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await page.locator('#snippet-select').selectOption('fs');
  await expect(page.locator('.irb-entry').last()).toContainText('written by mruby');
  await page.locator('#fs-refresh').click();
  const file = page.locator('.fs-tree li.is-file', { hasText: 'hello_from_mruby.txt' });
  await expect(file).toBeVisible({ timeout: 5_000 });
  await file.click();
  await expect(page.locator('#fs-view')).toContainText('written by mruby');
  await assertClean(page, diagnostics);
});

test('kill button terminates a hung VM and restart recovers it', async ({ page }) => {
  const diagnostics = await collectDiagnostics(page);
  await page.goto('/mruby-wasm/');
  await waitForBoot(page);

  await typeAndRun(page, 'loop { }');
  await page.locator('#kill-button').click();
  await expect(page.locator('#vm-state')).toContainText('stopped');
  await page.locator('#restart-button').click();
  await expect(page.locator('#vm-state')).toContainText('ready', { timeout: 20_000 });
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
    await page.goto('/mruby-wasm/');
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
    await assertClean(page, diagnostics);
  });
}
