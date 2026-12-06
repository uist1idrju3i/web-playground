// Snippet gallery: one click loads a runnable mruby program into the editor.
// Every snippet is written for the official mruby 4.1.0 feature set.

export const snippetGroups = [
  {
    id: 'tour',
    title: 'mruby tour',
    items: [
      {
        id: 'hello',
        title: 'Hello, mruby',
        note: 'puts, interpolation, and the result of the last expression',
        code: `name = "mruby"
puts "Hello, #{name} #{RUBY_VERSION}!"
%w[small fast wasm].map(&:capitalize).join(" · ")
`,
      },
      {
        id: 'blocks',
        title: 'Block chains',
        note: 'map/select/sum — the bread and butter of Ruby',
        code: `(1..20).select(&:even?).map { |n| n * n }.sum
`,
      },
      {
        id: 'pattern',
        title: 'Pattern matching',
        note: 'mruby supports case/in array patterns',
        code: `case ["circle", 12, 8]
in [kind, x, y] if kind == "circle"
  "plot #{kind} at #{x},#{y}"
else
  "no match"
end
`,
      },
      {
        id: 'openclass',
        title: 'Open classes',
        note: 'monkey-patch String at runtime',
        code: `class String
  def shout = upcase + "!!"
end

"mruby on wasm".shout
`,
      },
      {
        id: 'metaprog',
        title: 'method_missing',
        note: 'a tiny bit of metaprogramming magic',
        code: `class Wizard
  def method_missing(name, *args)
    "cast #{name}(#{args.join(", ")})"
  end

  def respond_to_missing?(_, _private = nil)
    true
  end
end

Wizard.new.freeze_ray("ice", "snow")
`,
      },
      {
        id: 'art',
        title: 'ASCII diamond',
        code: `7.times { |i| puts " " * (7 - i) + "◆" * (2 * i + 1) }
5.downto(0) { |i| puts " " * (7 - i) + "◆" * (2 * i + 1) }
nil
`,
      },
    ],
  },
  {
    id: 'regexp41',
    title: 'mruby 4.1 regexp',
    items: [
      {
        id: 'regexp-captures',
        title: 'Named captures',
        note: 'the new built-in regexp engine supports named captures',
        code: `match = /(?<word>ru)(?<digit>\\d)/.match("ru4")
[match[:word], match[:digit], match.named_captures["word"]].join(" | ")
`,
      },
      {
        id: 'regexp-lookaround',
        title: 'Lookahead and lookbehind',
        note: 'fixed-length lookbehind and lookahead in patterns',
        code: `text = "id=42; id=99"
first = text[/(?<=id=)\\d+/]
rest = text.gsub(/id=(?=99)/, "next=")
[first, rest].join(" || ")
`,
      },
      {
        id: 'regexp-string-api',
        title: 'String regexp APIs',
        note: 'scan, split, sub, gsub, partition, and match? are available',
        code: `"one two three".scan(/\\w+/).join(",") + " :: " + "a-b-c".split(/-/, 2).join("|")
`,
      },
    ],
  },
  {
    id: 'internals',
    title: 'VM internals',
    items: [
      {
        id: 'stats',
        title: 'VM stats',
        note: 'mruby constants and live wasm memory from the embedding host',
        code: `{
  version: RUBY_VERSION,
  description: MRUBY_DESCRIPTION,
  wasm_memory_bytes: Host.memory_bytes
}
`,
      },
      {
        id: 'fiber',
        title: 'Fibonacci Fiber',
        note: 'Fibers are part of the mruby stdlib gembox',
        code: `fib = Fiber.new do
  a, b = 0, 1
  loop { Fiber.yield a; a, b = b, a + b }
end

10.times.map { fib.resume }
`,
      },
      {
        id: 'bigint',
        title: 'Big integers',
        note: 'mruby-bigint is compiled in',
        code: `n = 2**128
"2^128 has #{n.to_s.length} digits: #{n}"
`,
      },
      {
        id: 'fs',
        title: 'Write to MEMFS',
        note: 'writes a file you can see in the filesystem browser below',
        code: `File.open("/hello_from_mruby.txt", "w") do |file|
  file.write("written by mruby at #{Time.now}\\n")
end
[File.read("/hello_from_mruby.txt").strip, File.exist?("/hello_from_mruby.txt")]
`,
      },
      {
        id: 'bench',
        title: 'Tiny benchmark',
        note: 'pure Ruby work inside the wasm worker',
        code: `started = Time.now
20.times { (1..10_000).sum }
elapsed = Time.now - started
puts "measured #{elapsed.round(4)}s of pure wasm-mruby work"
elapsed
`,
      },
    ],
  },
  {
    id: 'browser',
    title: 'Play with the page',
    items: [
      {
        id: 'counter',
        title: 'Click counter',
        note: 'registers a real event listener — press the stage button afterwards',
        code: `$clicks = 0
Stage.on_click do |_event|
  $clicks += 1
  Stage.out("stage button clicked #{$clicks} time(s) — by an mruby block")
end
"listener armed — go press the stage button"
`,
      },
      {
        id: 'write',
        title: 'Write to the page',
        note: 'direct stage output from Ruby',
        code: `Stage.out("mruby #{RUBY_VERSION} wrote this at #{Time.now.to_s}")
`,
      },
      {
        id: 'keys',
        title: 'Key echo',
        note: 'keydown events on the stage input, handled by mruby',
        code: `Stage.on_key do |key|
  Stage.out("key: #{key.inspect}")
end
"listening — click the stage input and type"
`,
      },
      {
        id: 'pulse',
        title: 'Frame pulse',
        note: 'requestAnimationFrame re-enters mruby — Reset stage to stop',
        code: `$frames = 0
Stage.on_frame do |time|
  $frames += 1
  if $frames % 30 == 0
    Stage.out("frame #{$frames} — t=#{time.to_f.round}ms")
  end
end
"updating once per 30 animation frames — Reset stage to stop"
`,
      },
    ],
  },
  {
    id: 'canvas',
    title: 'Canvas painting',
    items: [
      {
        id: 'rainbow',
        title: 'Sine rainbow',
        note: '96 bars drawn by mruby through the 2D context',
        code: `Stage.clear(480, 200)
96.times do |i|
  x = i * 5
  y = 100 + Math.sin(i * 0.35) * 60
  Stage.rect(x, y, 5, [200 - y, 4].max, "hsl(#{i * 4}, 75%, 55%)")
end
"96 bars of sine"
`,
      },
      {
        id: 'mandel',
        title: 'Mandelbrot',
        note: 'a small fractal computed in mruby',
        code: `Stage.clear(480, 200)
(-100).step(95, 5) do |py|
  (-240).step(235, 5) do |px|
    x0 = px / 240.0 * 3.5 - 2.5
    y0 = py / 100.0
    x = y = 0.0
    i = 0
    while i < 24 && x * x + y * y <= 4
      x, y = x * x - y * y + x0, 2 * x * y + y0
      i += 1
    end
    color = i == 24 ? "#101a18" : "hsl(#{190 + i * 7}, 70%, #{25 + i * 3}%)"
    Stage.rect(px + 240, py + 100, 5, 5, color)
  end
end
"painted a mandelbrot thumbnail"
`,
      },
      {
        id: 'stars',
        title: 'Twinkling stars',
        note: 'rAF-driven animated canvas — Reset stage to stop',
        code: `stars = 70.times.map { [rand(480), rand(200), rand * 1.6 + 0.4, rand * 6.28] }
Stage.on_frame do |time|
  t = time.to_f
  Stage.clear(480, 200)
  stars.each do |x, y, r, phase|
    brightness = 120 + (Math.sin(t / 700.0 + phase) * 100).round
    Stage.circle(x, y, r, "rgb(#{brightness}, #{brightness + 20}, 255)")
  end
end
"70 stars twinkling — Reset stage to stop"
`,
      },
    ],
  },
  {
    id: 'audio',
    title: 'Audio synthesis',
    items: [
      {
        id: 'beep',
        title: 'Sine beep',
        note: 'two Web Audio oscillators scheduled by mruby values',
        code: `Stage.beep(523.25, 0.22, 0.0)   # C5
Stage.beep(659.25, 0.22, 0.24)  # E5
"two sine waves queued"
`,
      },
      {
        id: 'scale',
        title: 'Do-re-mi',
        note: 'a full scale scheduled ahead; mruby has no Kernel#sleep',
        code: `[261.6, 293.7, 329.6, 349.2, 392.0, 440.0, 493.9, 523.3].each_with_index do |frequency, index|
  Stage.beep(frequency, 0.28, index * 0.24)
end
"do re mi fa sol la ti do"
`,
      },
    ],
  },
  {
    id: 'break',
    title: 'Break it',
    items: [
      {
        id: 'loop',
        title: 'Infinite loop',
        note: 'never finishes — run it, then press Kill VM',
        code: `puts "looping forever… press Kill VM to recover"
loop { }
`,
      },
      {
        id: 'boom',
        title: 'Rescue an error',
        note: 'rescued inside Ruby, so the session continues',
        code: `begin
  raise "kaboom from mruby"
rescue => e
  "rescued: #{e.message}"
end
`,
      },
      {
        id: 'syntax',
        title: 'Uncaught error',
        note: 'an uncaught exception crosses the host boundary as structured error data',
        code: `raise "boom from mruby"
`,
      },
    ],
  },
];
