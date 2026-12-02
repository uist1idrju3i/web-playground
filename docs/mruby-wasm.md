# mruby.wasm Playground

`/mruby-wasm/` runs the official mruby 4.0.0 C implementation in a browser Worker. It is a companion to `/ruby-wasm/`: that app shows CRuby on ruby.wasm, while this one shows mruby's smaller embeddable VM and the places where its feature set differs.

## How to use

1. Wait for the boot panel to reach `ready`.
2. Pick a snippet or edit the Ruby source.
3. Press **Run** or `Ctrl+Enter`.
4. Inspect stdout, stderr, the return value, the stage, the feature matrix, and MEMFS.
5. If code never finishes, press **Kill VM**, then **Restart**.

The **Share** button encodes the editor contents in the URL fragment as `#c=...`. The fragment is not sent to a server.

## Architecture

| Layer             | File                                                  | Role                                                                                                         |
| ----------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| UI                | `public_html/mruby-wasm/index.html`, `app.css`        | Workbench layout, boot state, feature matrix, MEMFS browser                                                  |
| Orchestration     | `public_html/mruby-wasm/app.js`                       | Worker lifecycle, editor/history/share, stage canvas/audio/events, feature checks                            |
| Worker protocol   | `public_html/mruby-wasm/worker.js`                    | Serializes boot/eval/callback/filesystem operations and captures result buffers                              |
| Embedding ABI     | `wasm/apps/mruby-playground/host.c`                   | Creates `mrb_state`, evaluates source, structures errors, captures `puts`/`warn`, defines `Host` and `Stage` |
| mruby build       | `wasm/apps/mruby-playground/build_config.rb`          | Emscripten cross-build with stdlib, stdlib-ext, stdlib-io, math, and metaprog gemboxes                       |
| Generated runtime | `public_html/mruby-wasm/mruby-playground.js`, `.wasm` | Committed Emscripten output                                                                                  |

The generated JavaScript is intentionally not module-based. The classic Worker preconfigures `self.Module`, calls `importScripts()`, and uses the exported C ABI. Evaluations are serialized through a promise chain because one `mrb_state` cannot safely run concurrent evaluations.

## Browser bridge

mruby does not ship a ruby.wasm-style `JS::Object` bridge. `host.c` therefore exposes a deliberately small API:

- `Stage.out(text)`
- `Stage.clear(width, height)`
- `Stage.rect(x, y, width, height, color)`
- `Stage.circle(x, y, radius, color)`
- `Stage.text(x, y, text, color = nil)`
- `Stage.beep(frequency, duration = 0.2, delay = 0)`
- `Stage.on_click { |event| ... }`
- `Stage.on_key { |key| ... }`
- `Stage.on_frame { |time_ms| ... }`
- `Host.memory_bytes`

Callback blocks are stored in a Ruby global array so the mruby GC retains them. Main-thread events post messages to the Worker; the Worker then re-enters the VM through `mrb_pg_callback`. Stage reset clears both sides of the listener registry.

## Rebuilding the wasm artifact

Use the pinned Emscripten SDK (7.0.1 in the current blueprint), Ruby, Rake, git, and Node 24:

```sh
source "$EMSDK/emsdk_env.sh"
scripts/build-mruby-wasm.sh
```

The script clones mruby 4.0.0 at commit `831da26b9021de0369d17b71b5667e2941a1a32d` into `$HOME/.cache/web-playground/mruby-4.0.0`, builds the custom gembox, links `host.c`, copies the upstream MIT license, and writes the committed artifacts. `MRUBY_SOURCE_CACHE` can override the source cache location.

Current output size is approximately 931 KiB wasm plus 90 KiB JavaScript glue. Rebuilding with the same toolchain produced identical SHA-256 bytes during implementation.

## Intentional limitations

- No `require`: mruby gems are selected at compile time; Ruby-level `require` is not part of this embedding.
- No CRuby stdlib gems such as JSON, YAML, zlib, or net/http.
- No `Thread` or `Kernel#sleep` in this gembox. Audio scales are scheduled through `Stage.beep(..., delay)` instead.
- TCP socket objects may exist through mruby-socket/Emscripten, but ordinary internet TCP is not available in the browser sandbox.
- Files live in volatile MEMFS. Killing or restarting the Worker deletes them.
- `$stdout.write` and other direct IO writes can bypass the high-level `puts`/`print`/`warn` capture shim.
- `Time#strftime` and some CRuby conveniences are absent; prefer `Time.now.to_s` in snippets.
- The app does not persist editor contents. URL fragments are the share mechanism.

## Verification

The scoped local checks for this app are:

```sh
npm run lint
npm run format:check
npm run test:unit
npx playwright test tests/e2e/mruby-wasm.spec.js tests/e2e/resource-policy.spec.js --project=chromium --project=webkit
```

CI additionally runs the full four-engine suite. Physical iPhone behavior, real speaker output, and a real Web Audio output device cannot be proven in headless CI.
