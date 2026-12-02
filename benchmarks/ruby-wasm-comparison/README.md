# Ruby.wasm vs mruby.wasm comparison

This directory contains reproducible raw results for comparing the repository's Ruby.wasm and mruby.wasm runtimes.

Run:

```bash
node scripts/bench-ruby-compare.mjs --repeats=5 --browser=chromium \
  --out-prefix=benchmarks/ruby-wasm-comparison/raw/chromium-5runs
```

The harness lives in `tests/e2e/fixtures/ruby-compare/` and is intentionally not a portal app. It records boot time, wasm linear memory, feature probes, workload timings, browser/tool metadata, raw JSONL, flattened CSV, and aggregate quartiles.

Primary caveat: memory is wasm linear memory, not browser-process RSS. The mruby artifact is the playground gembox, not a maximal mruby build.
