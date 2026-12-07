# Third-Party Notices

This project includes generated data from the following projects:

- **Rapier 0.21.0 (@dimforge/rapier2d-compat)** — vendored WASM rigid-body physics used by the tsumiki game (`public_html/tsumiki/vendor/`). Licensed under the Apache License 2.0; copyright Dimforge (see `rapier.LICENSE.txt`).
- **Natural Earth 10m admin-1 (Japan)** — prefecture polygons distilled into `public_html/tsumiki/data/prefectures.json` by `scripts/generate-prefecture-data.mjs`. Public domain.
- **web-features 3.47.0** — Web Platform Baseline feature metadata. Licensed under the Apache License 2.0.
- **@mdn/browser-compat-data 8.1.10** — browser compatibility data. Dedicated to the public domain under CC0 1.0 Universal.
- **Binaryen 132.0.0** — used to assemble the generated WebAssembly feature probes. Licensed under the Apache License 2.0.
- **Emscripten 7.0.1 runtime code** — embedded in the generated Emscripten modules. Licensed under the MIT License and NCSA License.
- **Rust standard library** — portions may be embedded in the generated Rust WebAssembly modules. Licensed under MIT or Apache License 2.0.
- **wasm-bindgen 0.2.130** — runtime glue generated into the rust-bindgen WebAssembly modules. Licensed under MIT or Apache License 2.0.
- **Playwright 1.65.1** — development and browser-test tooling. Licensed under Apache License 2.0.
- **parse5 8.1.1**, **Acorn 8.19.0**, and **acorn-walk 8.3.5** — development-time parser tooling. Licensed under the MIT License.
- **@ruby/wasm-wasi 2.10.1** — vendored as `public_html/ruby-wasm/vendor/browser.umd.js`. Copyright (c) 2022 Yuta Saito. Licensed under the MIT License.
- **@ruby/4.0-wasm-wasi 2.10.1** — CRuby 4.0.0 with stdlib compiled to WebAssembly, shipped compressed as `public_html/ruby-wasm/ruby+stdlib.wasm.gz`. Ruby itself is distributed under the Ruby License or the 2-clause BSDL; bundled stdlib and extension libraries carry their own permissive licenses (see the upstream `LEGAL` file in the ruby source).
- **mruby 4.1.0** — official lightweight Ruby implementation compiled to WebAssembly as `public_html/mruby-wasm/mruby-playground.wasm` with Emscripten glue in `public_html/mruby-wasm/mruby-playground.js`. Copyright (c) 2010- mruby developers. Licensed under the MIT License; upstream license text is vendored as `public_html/mruby-wasm/mruby.LICENSE.txt`.
- **mruby 4.0.0 (`mrbc` compiler)** — compiler executable compiled to WebAssembly as `public_html/mrubyc-wasm/mrbc-runner.wasm` with Emscripten glue in `public_html/mrubyc-wasm/mrbc-runner.js`. Copyright (c) 2010- mruby developers. Licensed under the MIT License; upstream license text is vendored as `public_html/mrubyc-wasm/mruby-compiler.LICENSE.txt`.
- **mruby/c upstream master** — embedded Ruby virtual machine compiled to WebAssembly as `public_html/mrubyc-wasm/mrubyc-playground.wasm` with Emscripten glue in `public_html/mrubyc-wasm/mrubyc-playground.js`. Copyright (C) 2015- Kyushu Institute of Technology, 2015-2026 Shimane IT Open-Innovation Center, and 2026- Shimane Institute for Industrial Technology. Licensed under the BSD 3-Clause License; upstream license text is vendored as `public_html/mrubyc-wasm/mrubyc.LICENSE.txt`.
- **CodeMirror 6.65.7** — editor component loaded from cdnjs with SRI (core, `mode/ruby`, `closebrackets`, `matchbrackets`). Copyright (c) Marijn Haverbeke and others. Licensed under the MIT License.

Design methods adapted into the project skills under `.agents/skills/`:

- **VibeBB UX-creator-agent** — UX method (jobs to be done, ODI scoring, feedback budgets, statechart rules) summarized in `browser-app-ux`. BSD 3-Clause License; copyright (c) 2026, VibeBB.
- **VibeBB bard-agent** — sound-cue purpose and duration table and originality rules adapted in `browser-app-sound`. BSD 3-Clause License; copyright (c) 2026, VibeBB.

The generated feature data is distributed under the corresponding upstream terms. Source and license details are also recorded in the generated JSON metadata.
