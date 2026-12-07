# Cross-build configuration for the mrbc compiler used by the mruby/c playground.
# Only the compiler executable and its compiler-library dependency are included.
MRuby::CrossBuild.new('mrubyc-mrbc-wasm') do |conf|
  conf.toolchain :emscripten
  conf.cc.flags << '-Oz'
  conf.gem :core => 'mruby-bin-mrbc'
end
