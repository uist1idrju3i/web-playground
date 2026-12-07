// Snippet gallery for the mruby/c bytecode pipeline.
// Keep examples within the mruby/c 4.0 language surface: no Regexp, Fiber,
// Time, JSON, threads, require, or JavaScript object bridge.

export const snippetGroups = [
  {
    id: 'tour',
    title: 'mruby/c tour',
    items: [
      {
        id: 'hello',
        title: 'Hello, mruby/c',
        note: 'constants, interpolation, puts, and bytecode execution',
        code: `puts "Hello from #{RUBY_ENGINE} #{MRUBYC_VERSION}"
puts "Ruby source was compiled outside the VM, then executed as RITE0400 bytecode"
`,
      },
      {
        id: 'collections',
        title: 'Small collections',
        note: 'Array, Hash, block iteration, sprintf, and join',
        code: `parts = []
[1, 2, 3, 4].each do |n|
  parts << sprintf("%02d", n * n)
end

info = { "engine" => RUBY_ENGINE, "pool" => Host.memory_total }
puts "squares: #{parts.join(" · ")}"
puts "#{info["engine"]} pool: #{info["pool"]} bytes"
`,
      },
      {
        id: 'exceptions',
        title: 'Rescue and ensure',
        note: 'structured Ruby exceptions inside the small VM',
        code: `begin
  raise ArgumentError, "a controlled failure"
rescue ArgumentError => error
  puts "rescued: #{error.message}"
ensure
  puts "ensure still ran"
end
`,
      },
      {
        id: 'memory',
        title: 'Memory pool inspection',
        note: 'read the fixed allocator while the program runs',
        code: `before = Host.memory_used
values = []
40.times { |n| values << "item-#{n}" }
after = Host.memory_used

puts "used before: #{before} bytes"
puts "used after:  #{after} bytes"
puts "free now:    #{Host.memory_free} bytes"
puts "largest free block: #{Host.memory_max_free} bytes"
puts "wasm heap:   #{Host.heap_bytes} bytes"
`,
      },
    ],
  },
  {
    id: 'scheduler',
    title: 'Cooperative scheduler',
    items: [
      {
        id: 'animation',
        title: 'Sleeping canvas animation',
        note: 'sleep slices return control to the browser instead of freezing it',
        code: `Stage.clear(480, 200)
x = 8
30.times do |n|
  Stage.rect(x, 45 + (n % 4) * 18, 20, 12, n % 2 == 0 ? "#8fd3ff" : "#f0c27a")
  Stage.out("animation step #{n + 1}/30 — page input remains responsive")
  x += 14
  sleep 0.04
end
puts "animation finished"
`,
      },
      {
        id: 'button-poll',
        title: 'Button polling loop',
        note: 'press the stage button within five seconds; mruby/c polls the input latch',
        code: `pressed = false
250.times do
  if Input.button_pressed?
    pressed = true
    break
  end
  sleep 0.02
end

if pressed
  Stage.out("button press observed by polling")
  Stage.beep(880, 0.12, 0)
  puts "button press observed"
else
  Stage.out("no press yet — run again and press the stage button")
  puts "timed out politely"
end
`,
      },
      {
        id: 'key-poll',
        title: 'Key polling loop',
        note: 'focus the stage input and type within five seconds',
        code: `key = nil
250.times do
  key = Input.key
  break unless key.nil?
  sleep 0.02
end

if key
  Stage.out("key observed by polling: #{key}")
  puts "key=#{key}"
else
  Stage.out("no key yet — run again, focus the input, and type")
  puts "no key observed"
end
`,
      },
    ],
  },
  {
    id: 'browser',
    title: 'Play with the page',
    items: [
      {
        id: 'rainbow',
        title: 'Procedural canvas bars',
        note: 'small arithmetic loop drawing through the Stage bridge',
        code: `Stage.clear(480, 200)
colors = ["#ff8a7a", "#f0c27a", "#a6ecc9", "#8fd3ff", "#d0a8f5"]
96.times do |i|
  height = 20 + (i * 37 % 91)
  Stage.rect(i * 5, 180 - height, 4, height, colors[i % colors.length])
end
Stage.text(10, 24, "96 bars painted by bytecode", "#e9f3ec")
puts "painted 96 bars"
`,
      },
      {
        id: 'melody',
        title: 'Tiny scheduled melody',
        note: 'Web Audio beeps are scheduled by Ruby without a sleeping melody thread',
        code: `notes = [523, 587, 659, 784, 659, 587, 523]
notes.each_with_index do |frequency, index|
  Stage.beep(frequency, 0.14, index * 0.16)
end
Stage.out("seven sine notes scheduled")
puts "scheduled #{notes.length} notes"
`,
      },
      {
        id: 'keyboard-pet',
        title: 'Polling interaction toy',
        note: 'combines button and key polling in one short-lived program',
        code: `Stage.clear(480, 200)
Stage.text(12, 28, "press button or type a key", "#e9f3ec")
seen = nil
250.times do
  if Input.button_pressed?
    seen = "button"
    break
  end
  key = Input.key
  unless key.nil?
    seen = "key #{key}"
    break
  end
  sleep 0.02
end

if seen
  Stage.rect(90, 70, 300, 54, "#223029")
  Stage.text(104, 101, "observed #{seen}", "#8fd3ff")
  puts "observed #{seen}"
else
  puts "no input observed"
end
`,
      },
    ],
  },
  {
    id: 'failure',
    title: 'Failure behavior',
    items: [
      {
        id: 'runtime-error',
        title: 'Uncaught exception',
        note: 'the VM reports the exception and the page remains alive',
        code: `puts "before the failure"
raise "boom from mruby/c"
`,
      },
      {
        id: 'missing-feature',
        title: 'Regexp is not mruby/c',
        note: 'shows a real language boundary instead of emulating it in JavaScript',
        code: `puts "trying Regexp..."
/needle/.match("hay needle")
`,
      },
      {
        id: 'infinite-loop',
        title: 'Infinite loop (use Kill VM)',
        note: 'the isolated worker keeps the tab responsive; kill terminates it',
        code: `n = 0
loop do
  n += 1
end
`,
      },
    ],
  },
];

export const featureChecks = [
  {
    id: 'arrays',
    name: 'Array and blocks',
    description: 'Array literals, each, push, and join',
    expect: 'pass',
    code: `a = []\n[1,2,3].each { |n| a << n * 2 }\nputs a.join(",")`,
  },
  {
    id: 'hashes',
    name: 'Hash iteration',
    description: 'Hash literals and each_pair-style block iteration through each',
    expect: 'pass',
    code: `h = {"a" => 1, "b" => 2}\nh.each { |pair| puts pair[0] }`,
  },
  {
    id: 'floats',
    name: 'Float arithmetic',
    description: 'double-precision Float in the default mruby/c configuration',
    expect: 'pass',
    code: `puts((1.5 + 2.25).to_s)`,
  },
  {
    id: 'sleep',
    name: 'Kernel sleep',
    description: 'cooperative sleep returns to the scheduler',
    expect: 'pass',
    code: `sleep 0.01\nputs "awake"`,
  },
  {
    id: 'tasks',
    name: 'Task::Queue',
    description: 'cooperative Task objects and the blocking queue primitive',
    expect: 'pass',
    code: `puts Task.current.class
q = Task::Queue.new
q << 1
puts q.pop`,
  },
  {
    id: 'pattern',
    name: 'Simple pattern matching',
    description: 'case/in works for simple array shapes, with documented edge differences',
    expect: 'pass',
    code: `case [1, 2]\nin [a, b]\n  puts a + b\nend`,
  },
  {
    id: 'regexp',
    name: 'Regexp literals',
    description: 'mruby/c has no built-in Regexp class',
    expect: 'limited',
    code: `/x/.match("x")`,
  },
  {
    id: 'fiber',
    name: 'Fiber',
    description: 'Fiber is part of mruby, not this mruby/c runtime',
    expect: 'limited',
    code: `Fiber.new { }.resume`,
  },
  {
    id: 'time',
    name: 'Time',
    description: 'no Time class in the small core; use Input.now_ms here',
    expect: 'limited',
    code: `Time.now`,
  },
  {
    id: 'math',
    name: 'Math module',
    description: 'MRBC_USE_MATH is enabled for browser use at a small size cost',
    expect: 'pass',
    code: `raise "bad sqrt" unless Math.sqrt(4) == 2
raise "bad log base" unless Math.log(16, 2) > 3.999999 && Math.log(16, 2) < 4.000001`,
  },
];
