import { checkRequirements } from '/library/js/requirements.js';
import { snippetGroups, featureChecks } from '/mrubyc-wasm/snippets.js';
import { base64UrlDecode, base64UrlEncode } from '/mrubyc-wasm/share-codec.js';

const SOURCE_LIMIT = 128 * 1024;
const STATIC_METRICS = {
  compiler: '437 KiB wasm + 55 KiB glue',
  runtime: '112 KiB wasm + 11 KiB glue',
  pool: '65,536 bytes',
};

const els = {
  requirements: document.querySelector('#requirements'),
  loadError: document.querySelector('#load-error'),
  bootStatus: document.querySelector('#boot-status'),
  bootSteps: [...document.querySelectorAll('#boot-steps li')],
  bootMetrics: document.querySelector('#boot-metrics'),
  bootPanel: document.querySelector('#boot-panel'),
  snippetSelect: document.querySelector('#snippet-select'),
  snippetNote: document.querySelector('#snippet-note'),
  editor: document.querySelector('#code-editor'),
  runButton: document.querySelector('#run-button'),
  killButton: document.querySelector('#kill-button'),
  shareButton: document.querySelector('#share-button'),
  vmState: document.querySelector('#vm-state'),
  irbLog: document.querySelector('#irb-log'),
  clearLog: document.querySelector('#clear-log'),
  resetStage: document.querySelector('#reset-stage'),
  stageCanvas: document.querySelector('#stage-canvas'),
  stageButton: document.querySelector('#stage-btn'),
  stageInput: document.querySelector('#stage-input'),
  stageOut: document.querySelector('#stage-out'),
  runMetrics: document.querySelector('#run-metrics'),
  bytecodeView: document.querySelector('#bytecode-view'),
  runAll: document.querySelector('#run-all'),
  featureList: document.querySelector('#feature-list'),
};

const requirementState = await checkRequirements({
  required: ['fetch', 'es-modules', 'webassembly', 'web-workers'],
  optional: ['wasm-streaming', 'web-audio', 'clipboard-api', 'canvas-2d'],
  container: els.requirements,
});

function failLoad(message) {
  els.loadError.textContent = message;
  els.loadError.hidden = false;
  setVmState('dead', 'unavailable');
  document.body.dataset.appReady = 'true';
}

if (!requirementState.ok) {
  failLoad(
    'This browser lacks a required capability for the mruby/c pipeline. See the checks above.',
  );
  throw new Error('requirements unmet');
}

/* ---------- state and pipeline panel ---------- */

let state = 'booting'; // booting | ready | compiling | running | dead
let runCount = 0;
let compilerWorker = null;
let compileSeq = 0;
const compilePending = new Map();
let runtime = null;
let currentEntry = null;
let currentRunStarted = 0;
let audioContext = null;
let runToken = 0;

function setVmState(next, label) {
  state = next;
  document.body.dataset.phase = next;
  const names = {
    booting: 'booting…',
    ready: 'ready',
    compiling: 'compiling…',
    running: 'running',
    dead: 'VM stopped',
  };
  els.vmState.textContent = label ?? names[next] ?? next;
  els.vmState.className = `status-chip ${
    next === 'ready'
      ? 'status-supported'
      : next === 'running' || next === 'compiling'
        ? 'status-running'
        : next === 'dead'
          ? 'status-dead'
          : 'status-info'
  }`;
  els.runButton.disabled =
    next === 'booting' || next === 'compiling' || next === 'running' || next === 'dead';
  els.shareButton.disabled = next === 'booting' || next === 'dead';
  els.killButton.hidden = next !== 'running' && next !== 'compiling';
  els.killButton.disabled = next !== 'running' && next !== 'compiling';
  els.runAll.disabled = next === 'booting' || next === 'dead';
  els.clearLog.disabled = next === 'compiling' || next === 'running';
}

function bootStage(stage) {
  const order = ['compiler', 'compile', 'vm', 'run', 'ready'];
  const index = order.indexOf(stage);
  for (const li of els.bootSteps) {
    const liIndex = order.indexOf(li.dataset.stage);
    li.classList.toggle('is-done', liIndex < index || (stage === 'ready' && liIndex === index));
    li.classList.toggle('is-active', liIndex === index);
  }
  els.bootStatus.textContent = stage;
}

function renderBootMetrics() {
  const rows = [
    ['Compiler', `mruby mrbc 4.0.0 · ${STATIC_METRICS.compiler}`],
    ['Runtime', `mruby/c upstream master · ${STATIC_METRICS.runtime}`],
    ['VM memory pool', STATIC_METRICS.pool],
    ['Execution model', 'fresh worker + fresh memory pool per run'],
  ];
  els.bootMetrics.replaceChildren(
    ...rows.map(([key, value]) => {
      const wrap = document.createElement('div');
      wrap.className = 'environment-item';
      const dt = document.createElement('dt');
      dt.textContent = key;
      const dd = document.createElement('dd');
      dd.textContent = value;
      wrap.append(dt, dd);
      return wrap;
    }),
  );
  els.bootMetrics.hidden = false;
}

/* ---------- logging ---------- */

function appendNote(text, kind = 'note', parent = els.irbLog) {
  const line = document.createElement('div');
  line.className = kind === 'error' ? 'irb-error' : kind === 'stderr' ? 'irb-stderr' : 'irb-stdout';
  line.textContent = text;
  parent.append(line);
  line.scrollIntoView({ block: 'nearest' });
  return line;
}

function appendStreamNote(text, kind, parent) {
  const lineClass = kind === 'stderr' ? 'irb-stderr' : 'irb-stdout';
  const last = parent.lastElementChild;
  if (last?.dataset.stream === kind && last.classList.contains(lineClass)) {
    last.textContent += text;
    last.scrollIntoView({ block: 'nearest' });
    return last;
  }
  const line = appendNote(text, kind, parent);
  line.dataset.stream = kind;
  return line;
}

function newRunEntry(source) {
  const entry = document.createElement('div');
  entry.className = 'irb-entry';
  const prompt = document.createElement('div');
  prompt.className = 'irb-prompt';
  const number = document.createElement('span');
  number.className = 'prompt-no';
  number.textContent = `mrbc[${++runCount}]> `;
  const code = document.createElement('span');
  code.textContent = source.length > 600 ? `${source.slice(0, 600)}…` : source;
  prompt.append(number, code);
  entry.append(prompt);
  els.irbLog.append(entry);
  entry.scrollIntoView({ block: 'nearest' });
  return entry;
}

function appendResult(entry, text) {
  const result = document.createElement('div');
  result.className = 'irb-result';
  result.textContent = text;
  entry.append(result);
  result.scrollIntoView({ block: 'nearest' });
}

/* ---------- compiler worker ---------- */

function ensureCompilerWorker() {
  if (compilerWorker) return compilerWorker;
  compilerWorker = new Worker('/mrubyc-wasm/compiler-worker.js');
  compilerWorker.addEventListener('message', (event) => {
    const data = event.data ?? {};
    const pending = compilePending.get(data.id);
    if (!pending) return;
    compilePending.delete(data.id);
    if (data.ok) pending.resolve(data);
    else pending.reject(data);
  });
  compilerWorker.addEventListener('error', (event) => {
    for (const pending of compilePending.values()) {
      pending.reject({
        error: { name: 'WorkerError', message: event.message ?? 'compiler worker failed' },
      });
    }
    compilePending.clear();
  });
  return compilerWorker;
}

function compileSource(source) {
  ensureCompilerWorker();
  const id = ++compileSeq;
  return new Promise((resolve, reject) => {
    compilePending.set(id, { resolve, reject });
    compilerWorker.postMessage({ id, source });
  });
}

/* ---------- stage bridge ---------- */

const stageContext = els.stageCanvas.getContext('2d');

function ensureAudio() {
  if (!audioContext) {
    const AudioCtor = window.AudioContext ?? window.webkitAudioContext;
    if (!AudioCtor) return null;
    audioContext = new AudioCtor();
  }
  if (audioContext.state === 'suspended' || audioContext.state === 'interrupted') {
    audioContext.resume().catch(() => {});
  }
  return audioContext;
}

function playBeep(frequency, duration, delay = 0) {
  const context = ensureAudio();
  if (!context) {
    appendNote('Web Audio is unavailable; the beep was skipped.', 'note');
    return;
  }
  const start = context.currentTime + Math.max(0, Number(delay) || 0);
  const seconds = Math.min(Math.max(Number(duration) || 0.2, 0.03), 2);
  const oscillator = context.createOscillator();
  const gain = context.createGain();
  oscillator.type = 'sine';
  oscillator.frequency.value = Math.min(Math.max(Number(frequency) || 440, 20), 12_000);
  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(0.16, start + 0.018);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + seconds);
  oscillator.connect(gain).connect(context.destination);
  oscillator.start(start);
  oscillator.stop(start + seconds + 0.04);
}

function clearStageSurface() {
  stageContext.clearRect(0, 0, els.stageCanvas.width, els.stageCanvas.height);
  els.stageOut.textContent = '';
}

function handleStageOp(data) {
  switch (data.op) {
    case 'out':
      els.stageOut.textContent = data.text ?? '';
      break;
    case 'output-truncated':
      appendNote(
        'Stage output truncated after 2,048 operations.',
        'error',
        currentEntry ?? els.irbLog,
      );
      break;
    case 'clear':
      stageContext.clearRect(
        0,
        0,
        Number(data.width) || els.stageCanvas.width,
        Number(data.height) || els.stageCanvas.height,
      );
      break;
    case 'rect':
      stageContext.fillStyle = String(data.color ?? '#ffffff');
      stageContext.fillRect(
        Number(data.x) || 0,
        Number(data.y) || 0,
        Number(data.width) || 0,
        Number(data.height) || 0,
      );
      break;
    case 'circle':
      stageContext.fillStyle = String(data.color ?? '#ffffff');
      stageContext.beginPath();
      stageContext.arc(
        Number(data.x) || 0,
        Number(data.y) || 0,
        Math.max(0, Number(data.radius) || 0),
        0,
        Math.PI * 2,
      );
      stageContext.fill();
      break;
    case 'text':
      stageContext.fillStyle = String(data.color ?? '#ffffff');
      stageContext.font = '14px system-ui, sans-serif';
      stageContext.fillText(String(data.text ?? ''), Number(data.x) || 0, Number(data.y) || 0);
      break;
    case 'beep':
      playBeep(data.frequency, data.duration, data.delay);
      break;
    case 'reset':
      clearStageSurface();
      break;
  }
}

/* ---------- runtime worker ---------- */

function startRuntime(bytecode, hooks = {}) {
  const worker = new Worker('/mrubyc-wasm/runtime-worker.js');
  let doneResolve;
  const done = new Promise((resolve) => {
    doneResolve = resolve;
  });
  const result = {
    worker,
    done,
    status: 0,
    stdout: '',
    stderr: '',
    started: false,
  };

  worker.addEventListener('message', (event) => {
    const data = event.data ?? {};
    switch (data.type) {
      case 'stdout':
        result.stdout += data.text ?? '';
        hooks.stdout?.(data.text ?? '');
        break;
      case 'stderr':
        result.stderr += data.text ?? '';
        hooks.stderr?.(data.text ?? '');
        break;
      case 'stage-op':
        hooks.stage?.(data);
        break;
      case 'started':
        result.started = true;
        hooks.started?.(data);
        break;
      case 'runtime-error':
        result.stderr += `${data.message ?? 'runtime error'}\n`;
        hooks.stderr?.(`${data.message ?? 'runtime error'}\n`);
        break;
      case 'done':
        result.status = Number(data.status) || 0;
        hooks.done?.(result);
        doneResolve(result);
        break;
    }
  });
  worker.addEventListener('error', (event) => {
    result.stderr += event.message ?? 'runtime worker failed';
    hooks.stderr?.(`${event.message ?? 'runtime worker failed'}\n`);
    hooks.done?.(result);
    doneResolve(result);
  });

  const copy = bytecode.slice(0);
  worker.postMessage({ op: 'run', bytecode: copy }, [copy]);
  return result;
}

function terminateRuntime() {
  if (!runtime) return;
  runtime.worker.terminate();
  runtime = null;
}

function forwardInput(op, extra = {}) {
  if (!runtime || state !== 'running') return;
  runtime.worker.postMessage({ op, ...extra });
}

els.stageButton.addEventListener('click', () => forwardInput('button'));
els.stageInput.addEventListener('keydown', (event) => forwardInput('key', { key: event.key }));
els.resetStage.addEventListener('click', () => {
  clearStageSurface();
  forwardInput('reset-input');
});

/* ---------- metrics ---------- */

function hexPreview(buffer, length = 128) {
  const bytes = new Uint8Array(buffer).slice(0, length);
  const rows = [];
  for (let offset = 0; offset < bytes.length; offset += 16) {
    const slice = [...bytes.slice(offset, offset + 16)];
    const hex = slice.map((byte) => byte.toString(16).padStart(2, '0')).join(' ');
    const ascii = slice
      .map((byte) => (byte >= 32 && byte < 127 ? String.fromCharCode(byte) : '.'))
      .join('');
    rows.push(`${offset.toString(16).padStart(4, '0')}  ${hex.padEnd(47)}  ${ascii}`);
  }
  const total = buffer.byteLength;
  return rows.join('\n') + (total > length ? `\n… ${total - length} more bytes` : '');
}

function renderRunMetrics(rows) {
  els.runMetrics.replaceChildren(
    ...rows.map(([key, value]) => {
      const wrap = document.createElement('div');
      wrap.className = 'environment-item';
      const dt = document.createElement('dt');
      dt.textContent = key;
      const dd = document.createElement('dd');
      dd.textContent = value;
      wrap.append(dt, dd);
      return wrap;
    }),
  );
}

/* ---------- run orchestration ---------- */

async function runCurrent({ userGesture = false } = {}) {
  if (state === 'booting' || state === 'compiling' || state === 'running' || state === 'dead')
    return;
  const source = code();
  if (source.includes('Stage.beep') && userGesture) ensureAudio();
  if (!source.trim()) return;
  if (new TextEncoder().encode(source).byteLength > SOURCE_LIMIT) {
    appendNote(`Source is over the ${SOURCE_LIMIT}-byte demo limit.`, 'error');
    return;
  }

  terminateRuntime();
  clearStageSurface();
  bootStage('compile');
  setVmState('compiling');
  currentEntry = newRunEntry(source);
  currentRunStarted = performance.now();
  const token = ++runToken;

  let compiled;
  try {
    compiled = await compileSource(source);
  } catch (failure) {
    if (token !== runToken) return;
    const message = failure?.error?.message ?? failure?.stderr ?? 'mrbc failed';
    appendNote(`CompileError: ${message}`, 'error', currentEntry);
    els.bytecodeView.textContent = 'Compilation failed; no bytecode was sent to the VM.';
    renderRunMetrics([
      ['Source bytes', String(new TextEncoder().encode(source).byteLength)],
      ['Compiler', 'failed'],
      ['Diagnostic', message.slice(0, 160)],
      ['VM', 'not started'],
    ]);
    setVmState('ready');
    bootStage('ready');
    return;
  }

  if (token !== runToken) return;
  appendResult(
    currentEntry,
    `compiled to ${compiled.byteLength} bytes of RITE0400 in ${compiled.compileMs} ms`,
  );
  els.bytecodeView.textContent = hexPreview(compiled.bytecode);
  renderRunMetrics([
    ['Source bytes', String(new TextEncoder().encode(source).byteLength)],
    ['Bytecode bytes', String(compiled.byteLength)],
    ['Compile time', `${compiled.compileMs} ms`],
    ['VM memory pool', STATIC_METRICS.pool],
  ]);

  bootStage('vm');
  setVmState('running');
  let sawStart = false;
  runtime = startRuntime(compiled.bytecode, {
    stdout: (text) => appendStreamNote(text, 'stdout', currentEntry),
    stderr: (text) => appendStreamNote(text, 'stderr', currentEntry),
    stage: handleStageOp,
    started: () => {
      sawStart = true;
      bootStage('run');
    },
  });

  const outcome = await runtime.done;
  if (token !== runToken) return;
  const elapsed = Math.max(1, Math.round(performance.now() - currentRunStarted));
  const normal = outcome.status === 1;
  appendResult(
    currentEntry,
    `${normal ? 'finished normally' : 'finished with an exception or runtime error'} · ${elapsed} ms wall time`,
  );
  renderRunMetrics([
    ['Source bytes', String(new TextEncoder().encode(source).byteLength)],
    ['Bytecode bytes', String(compiled.byteLength)],
    ['Compile time', `${compiled.compileMs} ms`],
    ['Run wall time', `${elapsed} ms`],
    ['VM memory pool', STATIC_METRICS.pool],
    ['Exit status', normal ? 'normal termination' : sawStart ? 'exception/error' : 'load failure'],
  ]);
  terminateRuntime();
  setVmState('ready');
  bootStage('ready');
}

function killCurrent() {
  if (state !== 'running' && state !== 'compiling') return;
  runToken += 1;
  terminateRuntime();
  appendNote(
    'VM worker killed. The next run starts from a clean memory pool.',
    'error',
    currentEntry ?? els.irbLog,
  );
  setVmState('ready');
  bootStage('ready');
}

/* ---------- editor, snippets, sharing ---------- */

const editor =
  typeof window.CodeMirror === 'function'
    ? window.CodeMirror.fromTextArea(els.editor, {
        mode: 'ruby',
        lineNumbers: true,
        autoCloseBrackets: true,
        matchBrackets: true,
        indentUnit: 2,
        tabSize: 2,
        extraKeys: {
          'Ctrl-Enter': () => runCurrent({ userGesture: true }),
          'Cmd-Enter': () => runCurrent({ userGesture: true }),
        },
      })
    : null;

function code() {
  return editor ? editor.getValue() : els.editor.value;
}

function setCode(value) {
  if (editor) editor.setValue(value);
  else els.editor.value = value;
}

const snippets = new Map();
for (const group of snippetGroups) {
  const optgroup = document.createElement('optgroup');
  optgroup.label = group.title;
  for (const item of group.items) {
    snippets.set(item.id, item);
    const option = document.createElement('option');
    option.value = item.id;
    option.textContent = item.title;
    optgroup.append(option);
  }
  els.snippetSelect.append(optgroup);
}

function loadSnippet(id, { autorun = false, userGesture = false } = {}) {
  const item = snippets.get(id);
  if (!item) return;
  setCode(item.code);
  els.snippetNote.textContent = item.note ?? '';
  if (autorun) runCurrent({ userGesture });
}

els.snippetSelect.addEventListener('change', () => {
  if (els.snippetSelect.value)
    loadSnippet(els.snippetSelect.value, { autorun: true, userGesture: true });
});

els.runButton.addEventListener('click', () => runCurrent({ userGesture: true }));
els.killButton.addEventListener('click', killCurrent);
els.clearLog.addEventListener('click', () => els.irbLog.replaceChildren());
els.shareButton.addEventListener('click', async () => {
  const encoded = base64UrlEncode(code());
  const url = `${location.origin}${location.pathname}#c=${encoded}`;
  try {
    await navigator.clipboard.writeText(url);
    els.shareButton.textContent = 'Copied';
  } catch {
    history.replaceState(null, '', `#c=${encoded}`);
    els.shareButton.textContent = 'URL updated';
  }
  setTimeout(() => (els.shareButton.textContent = 'Share'), 1400);
});

function loadSharedCode() {
  if (!location.hash.startsWith('#c=')) return false;
  try {
    setCode(base64UrlDecode(location.hash.slice(3)));
    els.snippetNote.textContent = 'shared source loaded from the URL fragment';
    return true;
  } catch {
    return false;
  }
}

/* ---------- feature matrix ---------- */

function featureRow(check) {
  const row = document.createElement('li');
  row.className = 'feature-row';
  const name = document.createElement('div');
  name.className = 'feature-name';
  name.textContent = check.name;
  const chip = document.createElement('span');
  chip.className = 'status-chip status-info';
  chip.textContent = 'not run';
  const description = document.createElement('div');
  description.className = 'feature-desc';
  description.textContent = check.description;
  const button = document.createElement('button');
  button.className = 'ghost-button feature-run';
  button.type = 'button';
  button.textContent = 'Run';
  const detail = document.createElement('pre');
  detail.className = 'feature-detail';
  detail.hidden = true;
  name.append(chip);
  row.append(name, button, description, detail);
  button.addEventListener('click', () => runFeature(check, { row, chip, detail, button }));
  return { row, chip, detail, button };
}

const featureRows = new Map();
for (const check of featureChecks) {
  const refs = featureRow(check);
  featureRows.set(check.id, refs);
  els.featureList.append(refs.row);
}

async function runFeature(check, refs) {
  refs.button.disabled = true;
  refs.chip.textContent = 'running…';
  refs.chip.className = 'status-chip status-running';
  refs.detail.hidden = true;
  try {
    const compiled = await compileSource(check.code);
    const probe = startRuntime(compiled.bytecode, {});
    const outcome = await probe.done;
    probe.worker.terminate();
    const actual = outcome.status === 1 && !outcome.stderr.trim() ? 'pass' : 'limited';
    refs.chip.textContent = actual;
    refs.chip.className = `status-chip ${actual === 'pass' ? 'status-supported' : 'status-dead'}`;
    refs.detail.textContent = [
      `expected: ${check.expect}; observed: ${actual}`,
      outcome.stdout.trim() ? `stdout:\n${outcome.stdout.trim()}` : '',
      outcome.stderr.trim() ? `stderr:\n${outcome.stderr.trim()}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    refs.detail.hidden = false;
  } catch (failure) {
    refs.chip.textContent = 'compile error';
    refs.chip.className = 'status-chip status-dead';
    refs.detail.textContent = failure?.error?.message ?? 'mrbc failed';
    refs.detail.hidden = false;
  } finally {
    refs.button.disabled = false;
  }
}

els.runAll.addEventListener('click', async () => {
  els.runAll.disabled = true;
  for (const check of featureChecks) {
    await runFeature(check, featureRows.get(check.id));
  }
  els.runAll.disabled = false;
});

/* ---------- boot ---------- */

async function boot() {
  setVmState('booting');
  bootStage('compiler');
  renderBootMetrics();
  try {
    ensureCompilerWorker();
    const warm = await compileSource('puts "compiler warm-up"');
    if (!warm.ok) throw new Error(warm.error?.message ?? 'compiler warm-up failed');
    setVmState('ready');
    bootStage('ready');
    els.irbLog.replaceChildren();
    const shared = loadSharedCode();
    if (!shared) loadSnippet('rainbow', { autorun: true });
    else els.snippetNote.textContent = 'shared source loaded; press Compile & Run to execute it';
    if (els.bootPanel?.tagName === 'DETAILS') els.bootPanel.open = false;
    document.body.dataset.appReady = 'true';
  } catch (error) {
    els.bootStatus.textContent = 'failed';
    els.bootStatus.className = 'status-chip status-dead';
    failLoad(`mrbc compiler could not start: ${error?.message ?? error}`);
  }
}

boot();
