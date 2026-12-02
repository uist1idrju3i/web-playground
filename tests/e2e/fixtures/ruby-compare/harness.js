/* global Module */
const params = new URLSearchParams(window.location.search);
const engine = params.get('engine') ?? 'mruby';
const statusNode = document.getElementById('status');

function note(text) {
  statusNode.textContent = text;
}

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = src;
    script.onload = resolve;
    script.onerror = () => reject(new Error(`Script load failed: ${src}`));
    document.head.append(script);
  });
}

function errorDetails(error) {
  return {
    name: error?.constructor?.name ?? 'Error',
    message: String(error?.message ?? error),
  };
}

const featureProbes = [
  [
    'core-class-block',
    'language',
    'class BenchFoo; def value; 40; end; end; BenchFoo.new.value + [2].map { |x| x }.sum',
  ],
  ['pattern-matching', 'language', 'case [40, 2]; in [a, b]; a + b; else; 0; end'],
  ['endless-method', 'language', 'def bench_answer = 42; bench_answer'],
  [
    'method-missing',
    'language',
    'class BenchMissing; def method_missing(name, *); name == :answer ? 42 : super; end; end; BenchMissing.new.answer',
  ],
  ['eval', 'language', 'eval("6 * 7")'],
  [
    'defined-keyword',
    'language',
    'begin; defined?(Object) ? "yes" : "no"; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'refinements',
    'language',
    'begin; module BenchRefine; refine Integer do; def answer; 42; end; end; end; using BenchRefine; 1.answer; rescue Exception => e; e.class.to_s; end',
  ],
  ['fiber', 'execution', 'f = Fiber.new { Fiber.yield 42 }; f.resume'],
  [
    'thread',
    'execution',
    'begin; Thread.new { 42 }.value; rescue Exception => e; e.class.to_s; end',
  ],
  ['sleep', 'execution', 'begin; sleep 0.001; 42; rescue Exception => e; e.class.to_s; end'],
  ['gc-start', 'execution', 'GC.start; 42'],
  [
    'objectspace',
    'execution',
    'begin; ObjectSpace.each_object(String).take(1).length; rescue Exception => e; e.class.to_s; end',
  ],
  ['integer-large', 'types', '2**80'],
  ['float', 'types', '(0.1 + 0.2).round(10)'],
  ['rational', 'types', 'begin; Rational(1, 3).to_s; rescue Exception => e; e.class.to_s; end'],
  ['complex', 'types', 'begin; Complex(1, 2).to_s; rescue Exception => e; e.class.to_s; end'],
  [
    'set',
    'types',
    'begin; require "set" rescue nil; Set[1, 2, 2].size; rescue Exception => e; e.class.to_s; end',
  ],
  ['struct', 'types', 'BenchPoint = Struct.new(:x, :y); BenchPoint.new(40, 2).x + 2'],
  ['utf8-length', 'strings', '"あいう".length'],
  ['unicode-upcase', 'strings', '"åß".upcase'],
  [
    'encoding-class',
    'strings',
    'begin; Encoding.default_external.to_s; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'regexp',
    'strings',
    'begin; "aaab".scan(/a+b/).length; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'require-json',
    'stdlib',
    'begin; require "json"; JSON.generate({a: 1}); rescue Exception => e; e.class.to_s; end',
  ],
  ['time', 'stdlib', 'Time.now.year >= 2025 ? 42 : 0'],
  [
    'date',
    'stdlib',
    'begin; require "date"; Date.new(2026, 1, 2).to_s; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'benchmark-module',
    'stdlib',
    'begin; require "benchmark"; Benchmark.measure { 1 }.real >= 0 ? 42 : 0; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'digest',
    'stdlib',
    'begin; require "digest"; Digest::SHA256.hexdigest("a")[0, 8]; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'base64',
    'stdlib',
    'begin; require "base64"; Base64.encode64("hi").strip; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'file-io',
    'io',
    'begin; File.open("/probe.txt", "w") { |f| f.write("42") }; File.open("/probe.txt", "r") { |f| f.read }.to_i; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'dir-glob',
    'io',
    'begin; Dir.glob("/*").length >= 0 ? 42 : 0; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'socket',
    'io',
    'begin; require "socket"; TCPSocket.new("example.invalid", 80); 42; rescue Exception => e; e.class.to_s; end',
  ],
  [
    'marshal',
    'stdlib',
    'begin; Marshal.load(Marshal.dump([42])); rescue Exception => e; e.class.to_s; end',
  ],
].map(([id, group, code]) => ({ id, group, code }));

const workloads = [
  {
    id: 'fib-recursive',
    description: 'recursive method calls and integer arithmetic, fib(25)',
    code: `
def bench_fib(n)
  n < 2 ? n : bench_fib(n - 1) + bench_fib(n - 2)
end
started = Time.now.to_f
$bench_sink = bench_fib(25)
Time.now.to_f - started
`,
  },
  {
    id: 'integer-loop',
    description: 'integer arithmetic in a loop, 500k iterations',
    code: `
started = Time.now.to_f
x = 0
500_000.times do |i|
  x = (x + i * 3 + 7) % 1_000_003
end
$bench_sink = x
Time.now.to_f - started
`,
  },
  {
    id: 'array-enum',
    description: 'Array creation and map/select/sum over 50k items',
    code: `
started = Time.now.to_f
values = (1..50_000).to_a
$bench_sink = values.map { |x| x * 2 }.select { |x| x % 3 == 0 }.sum
Time.now.to_f - started
`,
  },
  {
    id: 'string-build',
    description: 'string append and interpolation, 50k iterations',
    code: `
started = Time.now.to_f
s = ""
20_000.times do |i|
  s << "x#{i % 10}"
end
$bench_sink = s.bytesize
Time.now.to_f - started
`,
  },
  {
    id: 'hash-access',
    description: 'Hash insertion and lookup, 50k operations',
    code: `
started = Time.now.to_f
h = {}
50_000.times { |i| h["k#{i % 5000}"] = i }
sum = 0
50_000.times { |i| sum += h["k#{i % 5000}"] || 0 }
$bench_sink = sum
Time.now.to_f - started
`,
  },
  {
    id: 'object-alloc',
    description: 'small object allocation, 100k objects',
    code: `
class BenchObject
  def initialize(x)
    @x = x
  end
  def value
    @x
  end
end
started = Time.now.to_f
sum = 0
100_000.times do |i|
  sum += BenchObject.new(i).value
end
$bench_sink = sum
Time.now.to_f - started
`,
  },
  {
    id: 'exception',
    description: 'raise/rescue, 5k iterations',
    code: `
started = Time.now.to_f
count = 0
5_000.times do
  begin
    raise "bench"
  rescue
    count += 1
  end
end
$bench_sink = count
Time.now.to_f - started
`,
  },
  {
    id: 'fiber',
    description: 'Fiber resume/yield, 5k iterations',
    code: `
started = Time.now.to_f
fiber = Fiber.new do
  i = 0
  while i < 10_000
    Fiber.yield(i)
    i += 1
  end
end
sum = 0
10_000.times { sum += fiber.resume }
$bench_sink = sum
Time.now.to_f - started
`,
  },
  {
    id: 'regexp',
    description: 'simple regular expression matching, 50k iterations',
    code: `
started = Time.now.to_f
count = 0
50_000.times do |i|
  count += 1 if "aaab#{i}" =~ /a+b\\d/
end
$bench_sink = count
Time.now.to_f - started
`,
  },
  {
    id: 'file-io',
    description: 'in-memory filesystem write/read of 512 KiB',
    code: `
started = Time.now.to_f
payload = "x" * 524_288
File.open("/bench-io.txt", "w") { |f| f.write(payload) }
readback = File.open("/bench-io.txt", "r") { |f| f.read }
$bench_sink = readback.bytesize
Time.now.to_f - started
`,
  },
];

function cstring(name) {
  return Module.ccall(name, 'string', [], []);
}

async function bootMruby() {
  let resolveReady;
  let rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve;
    rejectReady = reject;
  });
  window.Module = {
    locateFile: (path) => (path.endsWith('.wasm') ? `/mruby-wasm/${path}` : path),
    print: () => {},
    printErr: () => {},
    onRuntimeInitialized: () => resolveReady(),
    onAbort: (reason) => rejectReady(new Error(String(reason ?? 'wasm aborted'))),
  };
  const started = performance.now();
  await loadScript('/mruby-wasm/mruby-playground.js');
  await ready;
  const bootedAt = performance.now();
  const status = Module._mrb_pg_boot();
  if (!status) throw new Error('mrb_pg_boot failed');
  const bootMs = performance.now() - started;
  const evalRuby = (code) => {
    const raw = new TextEncoder().encode(String(code));
    const bytes = new Uint8Array(raw.length + 1);
    bytes.set(raw);
    const pointer = Module._malloc(bytes.length);
    let statusCode;
    try {
      Module.writeArrayToMemory(bytes, pointer);
      statusCode = Module._mrb_pg_eval(pointer, raw.length);
    } finally {
      Module._free(pointer);
    }
    return {
      ok: statusCode === 0,
      value: cstring('mrb_pg_result'),
      className: cstring('mrb_pg_class_name'),
      error: { name: cstring('mrb_pg_error_name'), message: cstring('mrb_pg_error_message') },
    };
  };
  return {
    kind: 'mruby',
    bootMs,
    phaseMs: {
      loadCompileInstantiateMs: bootedAt - started,
      mrbBootMs: performance.now() - bootedAt,
    },
    description: cstring('mrb_pg_description'),
    memoryBytes: () => Number(evalRuby('Host.memory_bytes').value),
    evalRuby,
  };
}

async function bootRuby() {
  const started = performance.now();
  await loadScript('/ruby-wasm/vendor/browser.umd.js');
  const fetchStart = performance.now();
  const response = await fetch('/ruby-wasm/ruby+stdlib.wasm.gz');
  if (!response.ok) throw new Error(`Ruby wasm HTTP ${response.status}`);
  const gzBytes = Number(response.headers.get('content-length')) || null;
  const decompressed = response.body.pipeThrough(new DecompressionStream('gzip'));
  const fetchedMs = performance.now() - fetchStart;
  const compileStart = performance.now();
  let module;
  try {
    module = await WebAssembly.compileStreaming(
      new Response(decompressed, { headers: { 'content-type': 'application/wasm' } }),
    );
  } catch {
    module = await WebAssembly.compile(await new Response(decompressed).arrayBuffer());
  }
  const compileMs = performance.now() - compileStart;
  const instantiateStart = performance.now();
  const factory = window['ruby-wasm-wasi'];
  const instanceBundle = await factory.DefaultRubyVM(module, { consolePrint: false });
  const instantiateMs = performance.now() - instantiateStart;
  const bootMs = performance.now() - started;
  const memoryExport = instanceBundle.instance.exports.memory;
  return {
    kind: 'ruby',
    bootMs,
    phaseMs: { fetchMs: fetchedMs, compileMs, instantiateMs },
    gzBytes,
    description: instanceBundle.vm.eval('RUBY_DESCRIPTION').toString(),
    memoryBytes: () => memoryExport.buffer.byteLength,
    evalRuby: (code) => {
      try {
        const result = instanceBundle.vm.eval(String(code));
        let value;
        try {
          value = result.toString();
        } catch {
          value = '(unprintable)';
        }
        return { ok: true, value, error: null };
      } catch (error) {
        return { ok: false, value: '', error: errorDetails(error) };
      }
    },
  };
}

function parseRubySeconds(value) {
  const parsed = Number.parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : null;
}

async function runHarness() {
  note(`booting ${engine}`);
  const runtime = engine === 'ruby' ? await bootRuby() : await bootMruby();
  const memoryAfterBoot = runtime.memoryBytes();
  const warmupStarted = performance.now();
  const warmup = runtime.evalRuby(
    'started = Time.now.to_f; x = 0; 1_000.times { |i| x += i }; Time.now.to_f - started',
  );
  const warmupMs = performance.now() - warmupStarted;

  note('feature probes');
  const probes = [];
  for (const probe of featureProbes) {
    const started = performance.now();
    const outcome = runtime.evalRuby(probe.code);
    probes.push({
      ...probe,
      ms: performance.now() - started,
      ok: outcome.ok,
      value: outcome.value,
      error: outcome.error,
    });
  }

  const runs = [];
  for (const workload of workloads) {
    note(`workload ${workload.id}`);
    const memoryBefore = runtime.memoryBytes();
    const started = performance.now();
    const outcome = runtime.evalRuby(workload.code);
    const roundTripMs = performance.now() - started;
    runs.push({
      id: workload.id,
      description: workload.description,
      ok: outcome.ok,
      value: outcome.value,
      error: outcome.error,
      rubySeconds: parseRubySeconds(outcome.value),
      roundTripMs,
      memoryBefore,
      memoryAfter: runtime.memoryBytes(),
    });
  }

  const memoryAfterWorkloads = runtime.memoryBytes();
  const gcOutcome = runtime.evalRuby('GC.start; 1');
  const memoryAfterGc = runtime.memoryBytes();
  const allocOutcome = runtime.evalRuby(
    'a = []; 20_000.times { |i| a << ("x" * 64) }; $bench_sink = a.length; 1',
  );
  const memoryAfterAllocation = runtime.memoryBytes();
  const releaseOutcome = runtime.evalRuby('a = nil; GC.start; 1');
  const memoryAfterReleaseGc = runtime.memoryBytes();

  return {
    engine,
    description: runtime.description,
    bootMs: runtime.bootMs,
    phaseMs: runtime.phaseMs,
    gzBytes: runtime.gzBytes ?? null,
    memory: {
      afterBoot: memoryAfterBoot,
      afterWorkloads: memoryAfterWorkloads,
      afterGc: memoryAfterGc,
      afterAllocation: memoryAfterAllocation,
      afterReleaseGc: memoryAfterReleaseGc,
    },
    warmup: { ok: warmup.ok, value: warmup.value, roundTripMs: warmupMs },
    probes,
    workloads: runs,
    checks: {
      gcOk: gcOutcome.ok,
      allocationOk: allocOutcome.ok,
      releaseOk: releaseOutcome.ok,
    },
    userAgent: navigator.userAgent,
    hardwareConcurrency: navigator.hardwareConcurrency,
    memoryApi: performance.memory
      ? {
          usedJSHeapSize: performance.memory.usedJSHeapSize,
          totalJSHeapSize: performance.memory.totalJSHeapSize,
          jsHeapSizeLimit: performance.memory.jsHeapSizeLimit,
        }
      : null,
  };
}

window.__benchDone = false;
runHarness()
  .then((result) => {
    window.__benchResult = { ok: true, ...result };
    note('done');
  })
  .catch((error) => {
    window.__benchResult = { ok: false, engine, error: errorDetails(error) };
    note(`failed: ${error?.message ?? error}`);
  })
  .finally(() => {
    window.__benchDone = true;
  });
