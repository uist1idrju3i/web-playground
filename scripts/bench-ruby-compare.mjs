#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import process from 'node:process';
import { chromium, firefox, webkit } from 'playwright';

const args = new Map();
for (const arg of process.argv.slice(2)) {
  const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
  args.set(key, value);
}

const repeats = Number(args.get('repeats') ?? 5);
const browserName = args.get('browser') ?? 'chromium';
const outPrefix =
  args.get('out-prefix') ?? `benchmarks/ruby-wasm-comparison/raw/${browserName}-${repeats}runs`;
const timeoutMs = Number(args.get('timeout-ms') ?? 180_000);
const port = 4300 + Math.floor(Math.random() * 700);

if (!Number.isInteger(repeats) || repeats < 1)
  throw new Error('--repeats must be a positive integer');
const browsers = { chromium, firefox, webkit };
const browserType = browsers[browserName];
if (!browserType) throw new Error(`Unsupported browser: ${browserName}`);

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer() {
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/index.html`);
      if (response.ok) return;
    } catch {
      // Retry until the child process binds the port.
    }
    await sleep(100);
  }
  throw new Error('Static server did not start');
}

function median(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return null;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function quartiles(values) {
  const sorted = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  if (!sorted.length) return { min: null, q1: null, median: null, q3: null, max: null, iqr: null };
  return {
    min: sorted[0],
    q1: median(sorted.slice(0, Math.floor(sorted.length / 2))),
    median: median(sorted),
    q3: median(sorted.slice(Math.ceil(sorted.length / 2))),
    max: sorted[sorted.length - 1],
    iqr:
      median(sorted.slice(Math.ceil(sorted.length / 2))) -
      median(sorted.slice(0, Math.floor(sorted.length / 2))),
  };
}

function summarize(records) {
  const successful = records.filter((record) => record.ok);
  const engines = [...new Set(records.map((record) => record.engine))].sort();
  const byEngine = {};
  for (const engine of engines) {
    const rows = successful.filter((record) => record.engine === engine);
    byEngine[engine] = {
      runs: rows.length,
      failures: records.filter((record) => record.engine === engine && !record.ok).length,
      bootMs: quartiles(rows.map((row) => row.bootMs)),
      memory: Object.fromEntries(
        ['afterBoot', 'afterWorkloads', 'afterGc', 'afterAllocation', 'afterReleaseGc'].map(
          (key) => [key, quartiles(rows.map((row) => row.memory?.[key]))],
        ),
      ),
      workloads: {},
      probes: {},
    };
    const workloadIds = [
      ...new Set(rows.flatMap((row) => row.workloads.map((workload) => workload.id))),
    ];
    for (const id of workloadIds) {
      const entries = rows
        .map((row) => row.workloads.find((workload) => workload.id === id))
        .filter(Boolean);
      byEngine[engine].workloads[id] = {
        successes: entries.filter((entry) => entry.ok).length,
        failures: entries.filter((entry) => !entry.ok).length,
        rubySeconds: quartiles(entries.map((entry) => entry.rubySeconds)),
        roundTripMs: quartiles(entries.map((entry) => entry.roundTripMs)),
      };
    }
    const probeIds = [...new Set(rows.flatMap((row) => row.probes.map((probe) => probe.id)))];
    for (const id of probeIds) {
      const entries = rows
        .map((row) => row.probes.find((probe) => probe.id === id))
        .filter(Boolean);
      const values = [
        ...new Set(entries.map((entry) => `${entry.ok}:${entry.value}:${entry.error?.name ?? ''}`)),
      ];
      byEngine[engine].probes[id] = {
        group: entries[0]?.group,
        consistent: values.length === 1,
        successCount: entries.filter((entry) => entry.ok).length,
        examples: entries.slice(0, 2).map((entry) => ({
          ok: entry.ok,
          value: entry.value,
          error: entry.error,
        })),
      };
    }
  }
  return {
    generatedAt: new Date().toISOString(),
    repeatsRequested: repeats,
    browser: browserName,
    records: records.length,
    successfulRecords: successful.length,
    engines: byEngine,
  };
}

function csvEscape(value) {
  if (value == null) return '';
  const text = String(value);
  return /[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

async function writeOutputs(records) {
  await fs.mkdir('benchmarks/ruby-wasm-comparison/raw', { recursive: true });
  const jsonl = `${outPrefix}.jsonl`;
  const csv = `${outPrefix}.csv`;
  const summaryPath = `${outPrefix}-summary.json`;
  await fs.writeFile(jsonl, `${records.map((record) => JSON.stringify(record)).join('\n')}\n`);

  const rows = [];
  for (const record of records) {
    rows.push({
      kind: 'run',
      engine: record.engine,
      repeat: record.repeat,
      ok: record.ok,
      bootMs: record.bootMs,
      memoryAfterBoot: record.memory?.afterBoot,
      memoryAfterWorkloads: record.memory?.afterWorkloads,
      memoryAfterGc: record.memory?.afterGc,
      memoryAfterAllocation: record.memory?.afterAllocation,
      memoryAfterReleaseGc: record.memory?.afterReleaseGc,
      error: record.error?.message,
    });
    for (const workload of record.workloads ?? []) {
      rows.push({
        kind: 'workload',
        engine: record.engine,
        repeat: record.repeat,
        id: workload.id,
        ok: workload.ok,
        rubySeconds: workload.rubySeconds,
        roundTripMs: workload.roundTripMs,
        memoryBefore: workload.memoryBefore,
        memoryAfter: workload.memoryAfter,
        error: workload.error?.message,
      });
    }
    for (const probe of record.probes ?? []) {
      rows.push({
        kind: 'probe',
        engine: record.engine,
        repeat: record.repeat,
        id: probe.id,
        group: probe.group,
        ok: probe.ok,
        value: probe.value,
        error: probe.error?.name ? `${probe.error.name}: ${probe.error.message}` : '',
      });
    }
  }
  const keys = [...new Set(rows.flatMap((row) => Object.keys(row)))];
  const csvText = [
    keys.join(','),
    ...rows.map((row) => keys.map((key) => csvEscape(row[key])).join(',')),
  ].join('\n');
  await fs.writeFile(csv, `${csvText}\n`);
  await fs.writeFile(summaryPath, `${JSON.stringify(summarize(records), null, 2)}\n`);
  return { jsonl, csv, summaryPath };
}

const server = spawn(process.execPath, ['scripts/serve.mjs'], {
  env: { ...process.env, PORT: String(port), HOST: '127.0.0.1' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
server.stdout.on('data', (chunk) => (serverLog += chunk));
server.stderr.on('data', (chunk) => (serverLog += chunk));

const records = [];
let browser;
try {
  await waitForServer();
  browser = await browserType.launch({ headless: true });
  const browserVersion = browser.version();
  for (let repeat = 1; repeat <= repeats; repeat += 1) {
    const order = repeat % 2 ? ['mruby', 'ruby'] : ['ruby', 'mruby'];
    for (const engine of order) {
      const context = await browser.newContext();
      const page = await context.newPage();
      const consoleErrors = [];
      page.on('console', (message) => {
        if (message.type() === 'error') consoleErrors.push(message.text());
      });
      const startedAt = new Date().toISOString();
      try {
        await page.goto(`http://127.0.0.1:${port}/__tests__/ruby-compare/?engine=${engine}`, {
          waitUntil: 'domcontentloaded',
        });
        await page
          .locator('#status')
          .filter({ hasText: /done|failed/ })
          .waitFor({ timeout: timeoutMs });
        const result = await page.evaluate('window.__benchResult');
        records.push({
          ...result,
          repeat,
          startedAt,
          browser: browserName,
          browserVersion,
          consoleErrors,
          metadata: {
            node: process.version,
            platform: `${os.type()} ${os.release()} ${os.arch()}`,
            cpuCount: os.cpus().length,
            baseCommit: process.env.GITHUB_SHA ?? null,
          },
        });
      } catch (error) {
        records.push({
          ok: false,
          engine,
          repeat,
          startedAt,
          browser: browserName,
          browserVersion,
          consoleErrors,
          error: { name: error.name, message: error.message },
          metadata: {
            node: process.version,
            platform: `${os.type()} ${os.release()} ${os.arch()}`,
            cpuCount: os.cpus().length,
          },
        });
      } finally {
        await context.close();
      }
    }
  }
  const outputs = await writeOutputs(records);
  console.log(JSON.stringify({ ok: true, outputs, records: records.length }, null, 2));
} finally {
  if (browser) await browser.close();
  server.kill('SIGTERM');
  if (!records.length && serverLog) console.error(serverLog);
}
