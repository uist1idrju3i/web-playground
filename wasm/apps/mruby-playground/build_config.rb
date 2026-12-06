# Cross-build configuration for the browser mruby playground.
# The build intentionally excludes command-line binaries; host.c embeds libmruby.
MRuby::CrossBuild.new('mruby-wasm') do |conf|
  conf.toolchain :emscripten
  conf.ports :posix
  # mruby upstream compiles gems with -O3; -Oz must come last to keep the browser artifact small.
  conf.cc.flags << "-Oz"
  # The playground teaches Ruby semantics, so opt into mruby's UTF-8 string mode.
  conf.cc.defines << "MRB_UTF8_STRING"

  conf.gembox 'stdlib'
  conf.gembox 'stdlib-ext'
  conf.gembox 'stdlib-io'
  conf.gembox 'math'
  conf.gembox 'metaprog'
end
