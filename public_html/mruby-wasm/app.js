import { checkRequirements } from '/library/js/requirements.js';
import { snippetGroups } from '/mruby-wasm/snippets.js';
import { base64UrlDecode, base64UrlEncode } from '/mruby-wasm/share-codec.js';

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
  restartButton: document.querySelector('#restart-button'),
  shareButton: document.querySelector('#share-button'),
  vmState: document.querySelector('#vm-state'),
  irbLog: document.querySelector('#irb-log'),
  clearLog: document.querySelector('#clear-log'),
  resetStage: document.querySelector('#reset-stage'),
  stageCanvas: document.querySelector('#stage-canvas'),
  stageButton: document.querySelector('#stage-btn'),
  stageInput: document.querySelector('#stage-input'),
  stageOut: document.querySelector('#stage-out'),
  runAll: document.querySelector('#run-all'),
  featureList: document.querySelector('#feature-list'),
  fsRefresh: document.querySelector('#fs-refresh'),
  fsTree: document.querySelector('#fs-tree'),
  fsView: document.querySelector('#fs-view'),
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
  failLoad('This browser lacks a required capability for the mruby VM. See the checks above.');
  throw new Error('requirements unmet');
}

/* ---------- worker host ---------- */

let worker = null;
let reqSeq = 0;
const pending = new Map();
let state = 'booting'; // booting | ready | running | dead
let runCount = 0;
const commandHistory = [];
let historyIndex = -1;
let runStartedAt = 0;
let runTimer = null;

function setVmState(next, label) {
  state = next;
  document.body.dataset.phase = next;
  const names = {
    booting: 'booting…',
    ready: 'ready',
    running: 'running',
    dead: 'VM stopped',
  };
  els.vmState.textContent = label ?? names[next] ?? next;
  els.vmState.className = `status-chip ${
    next === 'ready'
      ? 'status-supported'
      : next === 'running'
        ? 'status-running'
        : next === 'dead'
          ? 'status-dead'
          : 'status-info'
  }`;
  els.runButton.disabled = next !== 'ready';
  els.shareButton.disabled = next === 'dead' || next === 'booting';
  els.killButton.hidden = next !== 'running';
  els.killButton.disabled = next !== 'running';
  els.restartButton.hidden = next !== 'dead';
  els.runAll.disabled = next !== 'ready';
  els.fsRefresh.disabled = next !== 'ready';
}

function bootStage(stage) {
  const order = ['fetch', 'compile', 'instantiate', 'prelude', 'ready'];
  const index = order.indexOf(stage);
  for (const li of els.bootSteps) {
    const liIndex = order.indexOf(li.dataset.stage);
    li.classList.toggle('is-done', liIndex < index || (stage === 'ready' && liIndex === index));
    li.classList.toggle('is-active', liIndex === index);
  }
  els.bootStatus.textContent = stage;
}

function send(op, extra = {}) {
  const id = ++reqSeq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, op, ...extra });
  });
}

/* ---------- stage bridge ---------- */

const stageContext = els.stageCanvas.getContext('2d');
const stageListeners = {
  click: new Map(),
  key: new Map(),
  frame: new Map(),
};
let frameLoopActive = false;
let frameInFlight = false;
let audioContext = null;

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

function clearStageListeners() {
  for (const listeners of Object.values(stageListeners)) listeners.clear();
  frameLoopActive = false;
  frameInFlight = false;
}

function handleStageOp(data) {
  switch (data.op) {
    case 'out':
      els.stageOut.textContent = data.text ?? '';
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
    case 'circle': {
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
    }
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
      clearStageListeners();
      break;
  }
}

function describeCallbackOutcome(outcome) {
  if (!outcome) return;
  if (outcome.stdout) appendNote(`callback stdout: ${outcome.stdout}`, 'note');
  if (outcome.stderr) appendNote(`callback stderr: ${outcome.stderr}`, 'stderr');
  if (!outcome.ok && outcome.error?.message) {
    appendNote(`callback error: ${outcome.error.name}: ${outcome.error.message}`, 'error');
  }
}

function dispatchStageCallback(eventName, id, payload) {
  if (!worker || state === 'dead' || state === 'booting') return;
  send('callback', { callbackId: id, payload: String(payload ?? '') })
    .then((result) => describeCallbackOutcome(result.outcome))
    .catch(() => {});
}

function frameTick(time) {
  if (!stageListeners.frame.size) {
    frameLoopActive = false;
    return;
  }
  if (frameInFlight) {
    requestAnimationFrame(frameTick);
    return;
  }
  frameInFlight = true;
  const dispatches = [...stageListeners.frame.keys()].map(
    (id) =>
      new Promise((resolve) => {
        send('callback', { callbackId: id, payload: String(Math.round(time)) })
          .then((result) => describeCallbackOutcome(result.outcome))
          .catch(() => {})
          .finally(resolve);
      }),
  );
  Promise.all(dispatches).then(() => {
    frameInFlight = false;
    if (stageListeners.frame.size) requestAnimationFrame(frameTick);
    else frameLoopActive = false;
  });
}

function registerStageListener(data) {
  const listeners = stageListeners[data.event];
  if (!listeners) return;
  listeners.set(Number(data.id), true);
  if (data.event === 'frame' && !frameLoopActive) {
    frameLoopActive = true;
    requestAnimationFrame(frameTick);
  }
}

els.stageButton.addEventListener('click', () => {
  for (const id of stageListeners.click.keys()) dispatchStageCallback('click', id, '');
});

els.stageInput.addEventListener('keydown', (event) => {
  for (const id of stageListeners.key.keys()) dispatchStageCallback('key', id, event.key);
});

function spawnWorker() {
  worker = new Worker('/mruby-wasm/worker.js');
  worker.addEventListener('message', (event) => {
    const data = event.data ?? {};
    if (data.type === 'stage-op') {
      handleStageOp(data);
      return;
    }
    if (data.type === 'stage-listener') {
      registerStageListener(data);
      return;
    }
    if (data.type === 'callback-error') {
      appendNote(`callback error: ${data.message}`, 'error');
      return;
    }
    if (data.type === 'capture-truncated') {
      appendNote(`${data.stream} capture was truncated at 16 KiB.`, 'note');
      return;
    }
    if (data.type === 'native-stdout' || data.type === 'native-stderr') {
      // The host prelude captures normal Ruby writes. Native lines are unusual
      // Emscripten or mruby diagnostics, so keep them visible for debugging.
      appendNote(
        `${data.type === 'native-stdout' ? 'native stdout' : 'native stderr'}: ${data.text}`,
        'note',
      );
      return;
    }
    if (data.op === 'boot-progress') {
      bootStage(data.stage);
      return;
    }
    const { id } = data;
    const settle = pending.get(id);
    if (settle) {
      pending.delete(id);
      settle.resolve(data);
    }
  });
  worker.addEventListener('error', (event) => {
    appendNote(`worker error: ${event.message ?? 'unknown error'}`, 'error');
  });
}

/* ---------- boot ---------- */

async function boot() {
  setVmState('booting');
  els.bootStatus.textContent = 'booting';
  els.bootStatus.className = 'status-chip status-running';
  try {
    const { ok, info, error } = await send('boot');
    if (!ok) throw new Error(error?.message ?? 'boot failed');
    bootStage('ready');
    els.bootStatus.textContent = 'ready';
    els.bootStatus.className = 'status-chip status-supported';
    renderBootMetrics(info);
    setVmState('ready');
    els.irbLog.replaceChildren();
    runCount = 0;
    refreshFs();
    if (els.bootPanel?.tagName === 'DETAILS') els.bootPanel.open = false;
    if (!code().trim()) {
      loadSnippet('rainbow');
      runCurrent();
    }
    document.body.dataset.appReady = 'true';
  } catch (error) {
    els.bootStatus.textContent = 'failed';
    els.bootStatus.className = 'status-chip status-dead';
    failLoad(`mruby VM could not start: ${error?.message ?? error}`);
  }
}

function renderBootMetrics(info) {
  const rows = [
    ['MRUBY_DESCRIPTION', info.description],
    ['Platform', `${info.platform} (${info.engine} ${info.version})`],
    ['Runtime artifact', '1004 KiB wasm + 91 KiB JS glue'],
    ['Instantiate', `${info.instantiateMs} ms`],
    ['Total boot', `${info.totalMs} ms`],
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

/* ---------- editor ---------- */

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
          'Ctrl-Enter': runCurrent,
          'Cmd-Enter': runCurrent,
          Up: (cm) =>
            cm.getCursor().line === 0 && recall(-1) ? undefined : cm.execCommand('goLineUp'),
          Down: (cm) =>
            cm.getCursor().line === cm.lineCount() - 1 && recall(1)
              ? undefined
              : cm.execCommand('goLineDown'),
        },
      })
    : null;

function code() {
  return editor ? editor.getValue() : els.editor.value;
}

function setCode(text) {
  if (editor) {
    editor.setValue(text);
    editor.focus();
  } else {
    els.editor.value = text;
    els.editor.focus();
  }
}

function setCursorEnd() {
  if (editor) {
    const last = editor.lastLine();
    editor.setCursor(last, editor.getLine(last).length);
  }
}

function recall(direction) {
  if (!commandHistory.length) return false;
  const next = historyIndex + direction;
  if (next < 0 || next > commandHistory.length - 1) {
    if (next === commandHistory.length) {
      historyIndex = next;
      setCode('');
      return true;
    }
    return false;
  }
  historyIndex = next;
  setCode(commandHistory[historyIndex]);
  return true;
}

/* ---------- snippet gallery ---------- */

const snippetsById = new Map();

function renderGallery() {
  const groups = snippetGroups.map((group) => {
    const optgroup = document.createElement('optgroup');
    optgroup.label = group.title;
    for (const item of group.items) {
      snippetsById.set(item.id, item);
      const option = document.createElement('option');
      option.value = item.id;
      option.dataset.snippet = item.id;
      option.textContent = item.title;
      optgroup.append(option);
    }
    return optgroup;
  });
  els.snippetSelect.append(...groups);
  els.snippetSelect.addEventListener('change', () => {
    const id = els.snippetSelect.value;
    if (!id) return;
    loadSnippet(id);
    if (state === 'ready') runCurrent();
  });
}

function loadSnippet(id) {
  const item = snippetsById.get(id);
  if (!item) return;
  setCode(item.code);
  setCursorEnd();
  if (els.snippetSelect.value !== id) els.snippetSelect.value = id;
  els.snippetNote.textContent = item.note ?? '';
}

/* ---------- IRB-style session log ---------- */

function scrollLog() {
  els.irbLog.scrollTop = els.irbLog.scrollHeight;
}

function appendNote(text, kind = 'error') {
  const div = document.createElement('div');
  div.className = `irb-${kind}`;
  div.textContent = text;
  els.irbLog.append(div);
  scrollLog();
}

function appendEntry(source, outcome, ms) {
  runCount += 1;
  const entry = document.createElement('div');
  entry.className = 'irb-entry';

  const prompt = document.createElement('div');
  prompt.className = 'irb-prompt';
  const no = document.createElement('span');
  no.className = 'prompt-no';
  no.textContent = `mruby:${String(runCount).padStart(3, '0')}> `;
  prompt.append(no, document.createTextNode(source));
  entry.append(prompt);

  if (outcome.stdout) {
    const stdout = document.createElement('div');
    stdout.className = 'irb-stdout';
    stdout.textContent = outcome.stdout;
    entry.append(stdout);
  }
  if (outcome.stderr) {
    const stderr = document.createElement('div');
    stderr.className = 'irb-stderr';
    stderr.textContent = outcome.stderr;
    entry.append(stderr);
  }
  if (outcome.ok) {
    const result = document.createElement('div');
    result.className = 'irb-result';
    result.append(document.createTextNode(`=> ${outcome.value}`));
    const badge = document.createElement('span');
    badge.className = 'irb-class';
    badge.textContent = outcome.className ?? '?';
    result.append(badge);
    const timing = document.createElement('span');
    timing.className = 'irb-ms';
    timing.textContent = `${ms} ms`;
    result.append(timing);
    entry.append(result);
  } else {
    const error = document.createElement('div');
    error.className = 'irb-error';
    error.textContent = `${outcome.error?.name ?? 'Error'}: ${outcome.error?.message ?? ''}`;
    entry.append(error);
  }
  els.irbLog.append(entry);
  scrollLog();
}

/* ---------- run / kill / restart ---------- */

async function runCurrent() {
  if (state !== 'ready') return;
  const source = code();
  setVmState('running');
  runStartedAt = performance.now();
  runTimer = setInterval(() => {
    els.vmState.textContent = `running ${((performance.now() - runStartedAt) / 1000).toFixed(1)}s`;
  }, 100);
  if (/\bStage\.beep\b/.test(source)) ensureAudio();
  let outcome;
  try {
    outcome = await send('eval', { code: source });
  } catch (error) {
    clearInterval(runTimer);
    appendNote(String(error?.message ?? error), 'error');
    return;
  }
  clearInterval(runTimer);
  const ms = Math.round(performance.now() - runStartedAt);
  commandHistory.push(source);
  historyIndex = commandHistory.length;
  appendEntry(source, outcome, ms);
  setVmState('ready');
  refreshFs();
}

els.runButton.addEventListener('click', runCurrent);

els.killButton.addEventListener('click', () => {
  if (state !== 'running') return;
  worker.terminate();
  for (const { reject } of pending.values()) reject(new Error('VM killed by user.'));
  pending.clear();
  clearInterval(runTimer);
  clearStageListeners();
  setVmState('dead');
  appendNote(
    'VM terminated — all mruby state and MEMFS files are gone. Press Restart to boot a fresh one.',
  );
});

els.restartButton.addEventListener('click', () => {
  clearStageSurface();
  spawnWorker();
  boot();
});

els.clearLog.addEventListener('click', () => {
  els.irbLog.replaceChildren();
  runCount = 0;
});

els.resetStage.addEventListener('click', async () => {
  clearStageSurface();
  clearStageListeners();
  if (state === 'ready') await send('reset-stage');
});

/* ---------- share ---------- */

els.shareButton.addEventListener('click', async () => {
  const encoded = base64UrlEncode(code());
  const url = `${location.origin}${location.pathname}#c=${encoded}`;
  window.history.replaceState(null, '', `#c=${encoded}`);
  try {
    await navigator.clipboard.writeText(url);
    els.shareButton.textContent = 'URL copied ✓';
  } catch {
    els.shareButton.textContent = 'URL updated in bar';
  }
  setTimeout(() => (els.shareButton.textContent = 'Share'), 1600);
});

function loadFromHash() {
  if (!location.hash.startsWith('#c=')) return;
  try {
    setCode(base64UrlDecode(location.hash.slice(3)));
  } catch {
    // Malformed share hash — start with the default snippet instead.
  }
}

/* ---------- feature matrix ---------- */

const evalOk = (result, needle) => result.ok && String(result.value ?? '').includes(String(needle));

const checks = [
  {
    group: 'eval & state',
    items: [
      {
        name: 'Synchronous eval',
        desc: 'host eval returns the last expression synchronously',
        run: async () => evalOk(await send('eval', { code: '6 * 7' }), '42'),
      },
      {
        name: 'Persistent VM state',
        desc: 'globals defined in one run survive into the next',
        run: async () => {
          await send('eval', { code: '$mruby_matrix_state = 42' });
          return evalOk(await send('eval', { code: '$mruby_matrix_state * 2' }), '84');
        },
      },
      {
        name: 'Ruby-level eval',
        desc: 'mruby-eval gem evaluates source inside the same VM',
        run: async () => evalOk(await send('eval', { code: 'eval("21 * 2")' }), '42'),
      },
      {
        name: 'Methods persist',
        desc: 'a method defined in one eval remains callable later',
        run: async () => {
          await send('eval', { code: 'def mruby_matrix_answer = 42; nil' });
          return evalOk(await send('eval', { code: 'mruby_matrix_answer' }), '42');
        },
      },
    ],
  },
  {
    group: 'stdio & exceptions',
    items: [
      {
        name: 'stdout capture',
        desc: 'puts/print are captured by the embedding host, including partial lines',
        run: async () => {
          const r = await send('eval', { code: 'puts "line"; print "partial"; nil' });
          return r.ok && r.stdout === 'line\npartial';
        },
      },
      {
        name: 'stderr capture',
        desc: 'warn is captured separately',
        run: async () => {
          const r = await send('eval', { code: 'warn "careful"; nil' });
          return r.ok && r.stderr.includes('careful');
        },
      },
      {
        name: 'Rescue inside Ruby',
        desc: 'raise/rescue handled by mruby itself',
        run: async () =>
          evalOk(
            await send('eval', { code: 'begin; raise "x"; rescue => e; e.message; end' }),
            'x',
          ),
      },
      {
        name: 'Uncaught raise → structured error',
        desc: 'class and message cross the host boundary',
        run: async () => {
          const r = await send('eval', { code: 'raise "boom"' });
          return !r.ok && r.error?.name === 'RuntimeError' && r.error.message.includes('boom');
        },
      },
      {
        name: 'Syntax error → structured error',
        desc: 'invalid Ruby is reported without killing the VM',
        run: async () => {
          const r = await send('eval', { code: 'def broken(' });
          return !r.ok && /SyntaxError|syntax error/.test(`${r.error?.name} ${r.error?.message}`);
        },
      },
    ],
  },
  {
    group: 'stdlib gems',
    items: [
      {
        name: 'Enumerable / String / Array extensions',
        run: async () =>
          evalOk(
            await send('eval', {
              code: '(1..10).select(&:even?).map { |n| n.to_s * 2 }.join("," )',
            }),
            '22,44,66,88,1010',
          ),
      },
      {
        name: 'Fiber.yield / resume',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'f = Fiber.new { Fiber.yield 7; 8 }; [f.resume, f.resume].last',
            }),
            '8',
          ),
      },
      {
        name: 'Math / Rational / Complex / Bigint',
        run: async () =>
          evalOk(
            await send('eval', {
              code: '[Math.sqrt(81), Rational(1, 2) + Rational(1, 4), Complex(1, 2).imag, (2**80).to_s.length].join("|")',
            }),
            '9.0|3/4|2|25',
          ),
      },
      {
        name: 'Time / Random / Struct / Set',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'point = Struct.new(:x).new(42); [Time.now.year >= 2025, rand(3) < 3, point.x, Set[1, 2].size].inspect',
            }),
            '[true, true, 42, 2]',
          ),
      },
      {
        name: 'ObjectSpace enumeration / GC.start',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'count = 0; ObjectSpace.each_object(String) { count += 1 }; GC.start; count > 0',
            }),
            'true',
          ),
      },
    ],
  },
  {
    group: 'mruby 4.0/4.1 language',
    items: [
      {
        name: 'Pattern matching',
        desc: 'case/in array pattern, introduced in mruby 4.0',
        run: async () =>
          evalOk(
            await send('eval', { code: 'case [40, 2]; in [a, b]; a + b; else; 0; end' }),
            '42',
          ),
      },
      {
        name: 'Endless method definition',
        run: async () =>
          evalOk(
            await send('eval', { code: 'class Answer; def value = 42; end; Answer.new.value' }),
            '42',
          ),
      },
      {
        name: 'method_missing / respond_to_missing?',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'class Ghost; def method_missing(name, *) = name.to_s; def respond_to_missing?(_, _p = nil) = true; end; [Ghost.new.boo, Ghost.new.respond_to?(:boo)].join("|")',
            }),
            'boo|true',
          ),
      },
    ],
  },
  {
    group: 'mruby 4.1 additions',
    items: [
      {
        name: 'Regexp named captures',
        desc: 'new built-in regexp engine with MatchData named access',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'm = /(?<word>ru)(?<digit>\\d)/.match("ru4"); [m[:word], m[:digit]].join("|")',
            }),
            'ru|4',
          ),
      },
      {
        name: 'Regexp lookbehind / lookahead',
        desc: 'fixed-length lookbehind and lookahead are supported',
        run: async () =>
          evalOk(await send('eval', { code: '"id=42"[/(?<=id=)\\d+(?=;?)/]' }), '42'),
      },
      {
        name: 'String regexp APIs',
        desc: 'scan, split, sub, and gsub accept regexp patterns',
        run: async () =>
          evalOk(
            await send('eval', {
              code: '["one two".scan(/\\w+/).join(","), "a-b-c".split(/-/, 2).join("|")].join(" ")',
            }),
            'one,two a|b-c',
          ),
      },
      {
        name: 'Braceless interpolation',
        desc: '"#$global" interpolation is now parsed like CRuby',
        run: async () =>
          evalOk(await send('eval', { code: '$m41_answer = 42; "#$m41_answer"' }), '42'),
      },
      {
        name: 'UTF-8 string length',
        desc: 'MRB_UTF8_STRING counts characters rather than bytes',
        run: async () => evalOk(await send('eval', { code: '"あいう".length' }), '3'),
      },
      {
        name: 'String#scrub',
        desc: 'invalid UTF-8 bytes can be replaced safely',
        run: async () =>
          evalOk(await send('eval', { code: '"abc\\x80def".scrub == "abc�def"' }), 'true'),
      },
      {
        name: 'String patterns',
        desc: 'case/in accepts string patterns in mruby 4.1',
        run: async () =>
          evalOk(
            await send('eval', { code: 'case "mruby"; in /ruby/; "matched"; else; "miss"; end' }),
            'matched',
          ),
      },
      {
        name: 'Process.clock_gettime',
        desc: 'POSIX HAL exposes a monotonic clock inside the worker',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'Process.clock_gettime(Process::CLOCK_MONOTONIC) >= 0',
            }),
            'true',
          ),
      },
      {
        name: 'Numbered block parameters',
        desc: 'mruby 4.1 fixes numbered parameter reads',
        run: async () => evalOk(await send('eval', { code: '(1..3).map { _1 * 2 }.sum' }), '12'),
      },
    ],
  },
  {
    group: 'browser embedding',
    items: [
      {
        name: 'Host.memory_bytes',
        desc: 'C embedding exposes live wasm linear memory size',
        run: async () =>
          evalOk(await send('eval', { code: 'Host.memory_bytes >= 16 * 1024 * 1024' }), 'true'),
      },
      {
        name: 'Stage canvas write',
        desc: 'Stage.rect reaches the main-thread canvas',
        run: async () => {
          const r = await send('eval', {
            code: 'Stage.clear(480, 200); Stage.rect(2, 2, 20, 20, "#ff00aa"); nil',
          });
          if (!r.ok) return false;
          await new Promise((resolve) => setTimeout(resolve, 30));
          const pixel = els.stageCanvas.getContext('2d').getImageData(10, 10, 1, 1).data;
          return pixel[0] === 255 && pixel[1] === 0 && pixel[2] === 170 && pixel[3] === 255;
        },
      },
      {
        name: 'Stage event registration',
        desc: 'a block is retained and a click callback returns into mruby',
        run: async () => {
          const r = await send('eval', {
            code: '$matrix_clicked = 0; Stage.on_click { |_e| $matrix_clicked = 42 }; nil',
          });
          if (!r.ok) return false;
          await new Promise((resolve) => setTimeout(resolve, 30));
          els.stageButton.click();
          await new Promise((resolve) => setTimeout(resolve, 80));
          return evalOk(await send('eval', { code: '$matrix_clicked' }), '42');
        },
      },
    ],
  },
  {
    group: 'filesystem & documented limits',
    items: [
      {
        name: 'MEMFS File write/read',
        desc: 'mruby-io writes volatile files in Emscripten MEMFS',
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'File.open("/_mruby_matrix.txt", "w") { |f| f.write("memfs") }; File.read("/_mruby_matrix.txt")',
            }),
            'memfs',
          ),
      },
      {
        name: 'Dir.entries sees MEMFS',
        run: async () =>
          evalOk(
            await send('eval', { code: 'Dir.entries("/").include?("_mruby_matrix.txt")' }),
            'true',
          ),
      },
      {
        name: 'Kernel#require (documented limit)',
        desc: 'mruby has no Ruby-level require in this embedding',
        expectedLimit: true,
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'begin; require "json"; "worked"; rescue NoMethodError; "limited"; end',
            }),
            'limited',
          ),
      },
      {
        name: 'Thread.new (documented limit)',
        desc: 'threads are not part of this mruby browser build',
        expectedLimit: true,
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'begin; Thread.new {}; "worked"; rescue NameError; "limited"; rescue NotImplementedError; "limited"; end',
            }),
            'limited',
          ),
      },
      {
        name: 'Kernel#sleep (documented limit)',
        desc: 'mruby does not provide CRuby-style sleep in this gembox',
        expectedLimit: true,
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'begin; sleep 0.001; "worked"; rescue NoMethodError; "limited"; end',
            }),
            'limited',
          ),
      },
      {
        name: 'TCP sockets (browser-limited)',
        desc: 'Emscripten exposes socket objects but not ordinary internet TCP',
        expectedLimit: true,
        run: async () =>
          evalOk(
            await send('eval', {
              code: 'begin; socket = TCPSocket.new("example.com", 80); socket.write("GET / HTTP/1.0\\r\\n\\r\\n"); socket.read(4); "unexpected"; rescue SystemCallError; "limited"; rescue => e; e.class.to_s.include?("Errno") ? "limited" : "unexpected"; end',
            }),
            'limited',
          ),
      },
    ],
  },
];

const checkRows = [];

function renderFeatureMatrix() {
  els.featureList.replaceChildren(
    ...checks.flatMap((group) => {
      const header = document.createElement('li');
      header.className = 'feature-row';
      const name = document.createElement('span');
      name.className = 'feature-name';
      name.textContent = group.group;
      header.append(name);
      return [
        header,
        ...group.items.map((check) => {
          const row = document.createElement('li');
          row.className = 'feature-row';
          const nameEl = document.createElement('span');
          nameEl.className = 'feature-name';
          nameEl.textContent = check.name;
          const desc = document.createElement('span');
          desc.className = 'feature-desc';
          desc.textContent = check.desc ?? '';
          const chip = document.createElement('span');
          chip.className = 'status-chip status-info';
          chip.textContent = 'idle';
          const runButton = document.createElement('button');
          runButton.className = 'feature-run ghost-button';
          runButton.type = 'button';
          runButton.textContent = 'Run';
          const detail = document.createElement('pre');
          detail.className = 'feature-detail';
          detail.hidden = true;
          const meta = document.createElement('div');
          meta.style.display = 'flex';
          meta.style.gap = '8px';
          meta.style.alignItems = 'center';
          meta.append(chip, runButton);
          row.append(nameEl, desc, meta, detail);
          checkRows.push({ check, chip, detail });
          runButton.addEventListener('click', () => runCheck({ check, chip, detail }));
          return row;
        }),
      ];
    }),
  );
}

async function runCheck(row) {
  if (state !== 'ready') return;
  const { check, chip, detail } = row;
  chip.className = 'status-chip status-running';
  chip.textContent = 'running';
  try {
    const result = await check.run();
    const pass = result === true || (result && typeof result === 'object' && result.ok);
    const limit = check.expectedLimit;
    chip.className = `status-chip ${
      pass ? (limit ? 'status-partial' : 'status-supported') : 'status-unsupported'
    }`;
    chip.textContent = pass ? (limit ? 'limited' : 'pass') : 'fail';
    detail.hidden = false;
    detail.textContent =
      typeof result === 'object' ? JSON.stringify(result, null, 2) : String(result);
    if (result === true) detail.textContent = limit ? 'limited as documented' : 'passed';
  } catch (error) {
    chip.className = 'status-chip status-unsupported';
    chip.textContent = 'error';
    detail.hidden = false;
    detail.textContent = String(error?.message ?? error);
  }
}

els.runAll.addEventListener('click', async () => {
  els.runAll.disabled = true;
  for (const row of checkRows) {
    if (state !== 'ready') break;
    if (row.chip.textContent === 'running') continue;
    await runCheck(row);
  }
  els.runAll.disabled = state !== 'ready';
  refreshFs();
});

/* ---------- MEMFS filesystem browser ---------- */

async function refreshFs() {
  if (!worker || state !== 'ready') return;
  const { entries = [] } = await send('fs-list');
  els.fsTree.replaceChildren(
    ...entries
      .sort((a, b) =>
        a.type === b.type ? a.path.localeCompare(b.path) : a.type === 'directory' ? -1 : 1,
      )
      .map((entry) => {
        const li = document.createElement('li');
        const depth = entry.path.split('/').filter(Boolean).length - 1;
        li.style.paddingLeft = `${depth * 14 + 4}px`;
        if (entry.type === 'directory') {
          li.textContent = `📁 ${entry.path.split('/').pop()}/`;
        } else {
          li.className = 'is-file';
          li.append(document.createTextNode(`📄 ${entry.path.split('/').pop()}`));
          const size = document.createElement('span');
          size.className = 'fs-size';
          size.textContent = `${entry.size} B`;
          li.append(size);
          li.addEventListener('click', async () => {
            const result = await send('fs-read', { path: entry.path });
            els.fsView.textContent = result.ok ? result.content : result.error;
          });
        }
        return li;
      }),
  );
}

els.fsRefresh.addEventListener('click', refreshFs);

/* ---------- init ---------- */

renderGallery();
loadFromHash();
renderFeatureMatrix();
spawnWorker();
await boot();
