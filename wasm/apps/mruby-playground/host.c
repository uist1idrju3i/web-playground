// Browser embedding host for mruby. Exposes a small stable ABI to worker.js.
#include <mruby.h>
#include <mruby/array.h>
#include <mruby/class.h>
#include <mruby/compile.h>
#include <mruby/error.h>
#include <mruby/string.h>
#include <mruby/value.h>
#include <mruby/variable.h>

#include <emscripten/emscripten.h>
#include <emscripten/heap.h>

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#define OUT_LIMIT 8192
#define SMALL_LIMIT 512
#define CAPTURE_LIMIT 16384

typedef struct {
  char data[CAPTURE_LIMIT];
  size_t len;
  int truncated;
} capture_buffer;

typedef struct {
  mrb_state *mrb;
  int booted;
  int status;
  char result[OUT_LIMIT];
  char class_name[SMALL_LIMIT];
  char error_name[SMALL_LIMIT];
  char error_message[OUT_LIMIT];
  capture_buffer stdout_capture;
  capture_buffer stderr_capture;
  mrb_sym callbacks_sym;
} playground_state;

static playground_state pg = {0};

static void copy_cstr(char *dst, size_t cap, const char *src) {
  size_t n;
  if (!src) src = "";
  n = strlen(src);
  if (n >= cap) n = cap - 1;
  memcpy(dst, src, n);
  dst[n] = '\0';
}

static void copy_mrb_string(char *dst, size_t cap, mrb_value value) {
  size_t n;
  if (!mrb_string_p(value)) {
    copy_cstr(dst, cap, "");
    return;
  }
  n = (size_t)RSTRING_LEN(value);
  if (n >= cap) n = cap - 1;
  memcpy(dst, RSTRING_PTR(value), n);
  dst[n] = '\0';
}

static void capture_reset(capture_buffer *buffer) {
  buffer->len = 0;
  buffer->truncated = 0;
  buffer->data[0] = '\0';
}

static void capture_append(capture_buffer *buffer, const char *bytes, size_t len) {
  size_t available;
  size_t copy_len;
  if (!bytes || len == 0) return;
  available = CAPTURE_LIMIT - 1 - buffer->len;
  copy_len = len < available ? len : available;
  if (copy_len) {
    memcpy(buffer->data + buffer->len, bytes, copy_len);
    buffer->len += copy_len;
    buffer->data[buffer->len] = '\0';
  }
  if (copy_len < len) buffer->truncated = 1;
}

static const char *capture_cstr(capture_buffer *buffer) {
  if (buffer->truncated) {
    copy_cstr(buffer->data + buffer->len, CAPTURE_LIMIT - buffer->len, "");
  }
  return buffer->data;
}

static void post_capture_warning(const char *stream_name) {
  EM_ASM(
    {
      postMessage({
        type : 'capture-truncated',
        stream : UTF8ToString($0),
      });
    },
    stream_name);
}

static mrb_value host_write_stdout(mrb_state *mrb, mrb_value self) {
  const char *bytes;
  mrb_int len;
  (void)self;
  mrb_get_args(mrb, "s", &bytes, &len);
  capture_append(&pg.stdout_capture, bytes, (size_t)len);
  return mrb_nil_value();
}

static mrb_value host_write_stderr(mrb_state *mrb, mrb_value self) {
  const char *bytes;
  mrb_int len;
  (void)self;
  mrb_get_args(mrb, "s", &bytes, &len);
  capture_append(&pg.stderr_capture, bytes, (size_t)len);
  return mrb_nil_value();
}

static mrb_value host_memory_bytes(mrb_state *mrb, mrb_value self) {
  (void)mrb;
  (void)self;
  return mrb_int_value(mrb, (mrb_int)emscripten_get_heap_size());
}

static void stage_post0(const char *op) {
  EM_ASM({ postMessage({type : 'stage-op', op : UTF8ToString($0)}); }, op);
}

static mrb_value stage_out(mrb_state *mrb, mrb_value self) {
  mrb_value value;
  mrb_value text;
  (void)self;
  mrb_get_args(mrb, "o", &value);
  text = mrb_obj_as_string(mrb, value);
  EM_ASM(
    {
      postMessage({
        type : 'stage-op',
        op : 'out',
        text : UTF8ToString($0),
      });
    },
    RSTRING_CSTR(mrb, text));
  return mrb_nil_value();
}

static mrb_value stage_clear(mrb_state *mrb, mrb_value self) {
  mrb_float width = 480;
  mrb_float height = 200;
  (void)self;
  mrb_get_args(mrb, "|ff", &width, &height);
  EM_ASM(
    {
      postMessage({
        type : 'stage-op',
        op : 'clear',
        width : $0,
        height : $1,
      });
    },
    width, height);
  return mrb_nil_value();
}

static mrb_value stage_rect(mrb_state *mrb, mrb_value self) {
  mrb_float x, y, width, height;
  const char *color;
  (void)self;
  mrb_get_args(mrb, "ffffz", &x, &y, &width, &height, &color);
  EM_ASM(
    {
      postMessage({
        type : 'stage-op',
        op : 'rect',
        x : $0,
        y : $1,
        width : $2,
        height : $3,
        color : UTF8ToString($4),
      });
    },
    x, y, width, height, color);
  return mrb_nil_value();
}

static mrb_value stage_circle(mrb_state *mrb, mrb_value self) {
  mrb_float x, y, radius;
  const char *color;
  (void)self;
  mrb_get_args(mrb, "fffz", &x, &y, &radius, &color);
  EM_ASM(
    {
      postMessage({
        type : 'stage-op',
        op : 'circle',
        x : $0,
        y : $1,
        radius : $2,
        color : UTF8ToString($3),
      });
    },
    x, y, radius, color);
  return mrb_nil_value();
}

static mrb_value stage_text(mrb_state *mrb, mrb_value self) {
  mrb_float x, y;
  const char *text;
  const char *color = "#e9f3ec";
  (void)self;
  mrb_get_args(mrb, "ffz|z", &x, &y, &text, &color);
  EM_ASM(
    {
      postMessage({
        type : 'stage-op',
        op : 'text',
        x : $0,
        y : $1,
        text : UTF8ToString($2),
        color : UTF8ToString($3),
      });
    },
    x, y, text, color);
  return mrb_nil_value();
}

static mrb_value stage_beep(mrb_state *mrb, mrb_value self) {
  mrb_float frequency;
  mrb_float duration = 0.2;
  mrb_float delay = 0.0;
  (void)self;
  mrb_get_args(mrb, "f|ff", &frequency, &duration, &delay);
  EM_ASM(
    {
      postMessage({
        type : 'stage-op',
        op : 'beep',
        frequency : $0,
        duration : $1,
        delay : $2,
      });
    },
    frequency, duration, delay);
  return mrb_nil_value();
}

static mrb_value callback_array(mrb_state *mrb) {
  mrb_value callbacks = mrb_gv_get(mrb, pg.callbacks_sym);
  if (mrb_nil_p(callbacks)) {
    callbacks = mrb_ary_new(mrb);
    mrb_gv_set(mrb, pg.callbacks_sym, callbacks);
  }
  return callbacks;
}

static mrb_value register_callback(mrb_state *mrb, const char *event_name) {
  mrb_value block;
  mrb_value callbacks;
  mrb_int id;
  mrb_get_args(mrb, "&", &block);
  if (mrb_nil_p(block)) {
    mrb_raise(mrb, E_ARGUMENT_ERROR, "block required");
  }
  callbacks = callback_array(mrb);
  mrb_ary_push(mrb, callbacks, block);
  id = RARRAY_LEN(callbacks) - 1;
  EM_ASM(
    {
      postMessage({
        type : 'stage-listener',
        event : UTF8ToString($0),
        id : $1,
      });
    },
    event_name, (int)id);
  return mrb_int_value(mrb, id);
}

static mrb_value stage_on_click(mrb_state *mrb, mrb_value self) {
  (void)self;
  return register_callback(mrb, "click");
}

static mrb_value stage_on_key(mrb_state *mrb, mrb_value self) {
  (void)self;
  return register_callback(mrb, "key");
}

static mrb_value stage_on_frame(mrb_state *mrb, mrb_value self) {
  (void)self;
  return register_callback(mrb, "frame");
}

static const char ruby_prelude[] =
    "module Kernel\n"
    "  def print(*args)\n"
    "    args.each { |value| Host.__write_stdout(value.to_s) }\n"
    "    nil\n"
    "  end\n"
    "  def __mruby_pg_puts_value(value)\n"
    "    if value.nil?\n"
    "      Host.__write_stdout(\"\\n\")\n"
    "    elsif value.is_a?(Array)\n"
    "      value.each { |item| __mruby_pg_puts_value(item) }\n"
    "    else\n"
    "      text = value.to_s\n"
    "      Host.__write_stdout(text)\n"
    "      Host.__write_stdout(\"\\n\") unless text.end_with?(\"\\n\")\n"
    "    end\n"
    "  end\n"
    "  def puts(*args)\n"
    "    if args.empty?\n"
    "      Host.__write_stdout(\"\\n\")\n"
    "    else\n"
    "      args.each { |value| __mruby_pg_puts_value(value) }\n"
    "    end\n"
    "    nil\n"
    "  end\n"
    "  def p(*args)\n"
    "    args.each { |value| Host.__write_stdout(value.inspect + \"\\n\") }\n"
    "    args.length <= 1 ? args[0] : args\n"
    "  end\n"
    "  def warn(*args)\n"
    "    args.each { |value| Host.__write_stderr(value.to_s + \"\\n\") }\n"
    "    nil\n"
    "  end\n"
    "end\n";

EMSCRIPTEN_KEEPALIVE
int mrb_pg_boot(void) {
  struct RClass *host;
  struct RClass *stage;
  mrb_value prelude_result;

  if (pg.booted) return 1;
  pg.mrb = mrb_open();
  if (!pg.mrb) return 0;
  pg.callbacks_sym = mrb_intern_lit(pg.mrb, "$__mruby_pg_stage_callbacks");

  host = mrb_define_module(pg.mrb, "Host");
  mrb_define_module_function(pg.mrb, host, "__write_stdout", host_write_stdout, MRB_ARGS_REQ(1));
  mrb_define_module_function(pg.mrb, host, "__write_stderr", host_write_stderr, MRB_ARGS_REQ(1));
  mrb_define_module_function(pg.mrb, host, "memory_bytes", host_memory_bytes, MRB_ARGS_NONE());

  stage = mrb_define_module(pg.mrb, "Stage");
  mrb_define_module_function(pg.mrb, stage, "out", stage_out, MRB_ARGS_REQ(1));
  mrb_define_module_function(pg.mrb, stage, "clear", stage_clear, MRB_ARGS_ARG(0, 2));
  mrb_define_module_function(pg.mrb, stage, "rect", stage_rect, MRB_ARGS_REQ(5));
  mrb_define_module_function(pg.mrb, stage, "circle", stage_circle, MRB_ARGS_REQ(4));
  mrb_define_module_function(pg.mrb, stage, "text", stage_text, MRB_ARGS_ARG(3, 1));
  mrb_define_module_function(pg.mrb, stage, "beep", stage_beep, MRB_ARGS_ARG(1, 2));
  mrb_define_module_function(pg.mrb, stage, "on_click", stage_on_click, MRB_ARGS_BLOCK());
  mrb_define_module_function(pg.mrb, stage, "on_key", stage_on_key, MRB_ARGS_BLOCK());
  mrb_define_module_function(pg.mrb, stage, "on_frame", stage_on_frame, MRB_ARGS_BLOCK());

  prelude_result = mrb_load_string(pg.mrb, ruby_prelude);
  (void)prelude_result;
  if (pg.mrb->exc) {
    mrb_clear_error(pg.mrb);
    mrb_close(pg.mrb);
    pg.mrb = NULL;
    return 0;
  }
  pg.booted = 1;
  return 1;
}

EMSCRIPTEN_KEEPALIVE
int mrb_pg_eval(const char *source, size_t len) {
  int arena;
  mrb_value value;

  if (!pg.mrb && !mrb_pg_boot()) {
    pg.status = 2;
    copy_cstr(pg.error_name, sizeof(pg.error_name), "BootError");
    copy_cstr(pg.error_message, sizeof(pg.error_message), "mrb_open or playground prelude failed");
    return pg.status;
  }

  pg.status = 0;
  pg.result[0] = '\0';
  pg.class_name[0] = '\0';
  pg.error_name[0] = '\0';
  pg.error_message[0] = '\0';
  capture_reset(&pg.stdout_capture);
  capture_reset(&pg.stderr_capture);

  arena = mrb_gc_arena_save(pg.mrb);
  value = mrb_load_nstring(pg.mrb, source, len);
  if (pg.mrb->exc) {
    mrb_value exc = mrb_obj_value(pg.mrb->exc);
    mrb_value message;
    copy_cstr(pg.error_name, sizeof(pg.error_name), mrb_obj_classname(pg.mrb, exc));
    message = mrb_funcall(pg.mrb, exc, "message", 0);
    copy_mrb_string(pg.error_message, sizeof(pg.error_message), message);
    pg.status = 1;
    mrb_clear_error(pg.mrb);
  }
  else {
    mrb_value inspected = mrb_inspect(pg.mrb, value);
    copy_mrb_string(pg.result, sizeof(pg.result), inspected);
    copy_cstr(pg.class_name, sizeof(pg.class_name), mrb_obj_classname(pg.mrb, value));
  }
  mrb_gc_arena_restore(pg.mrb, arena);
  if (pg.stdout_capture.truncated) post_capture_warning("stdout");
  if (pg.stderr_capture.truncated) post_capture_warning("stderr");
  return pg.status;
}

EMSCRIPTEN_KEEPALIVE
int mrb_pg_callback(int id, const char *payload) {
  mrb_value callbacks;
  mrb_value block;
  mrb_value args[1];
  if (!pg.mrb) return 0;
  callbacks = mrb_gv_get(pg.mrb, pg.callbacks_sym);
  if (!mrb_array_p(callbacks)) return 0;
  block = mrb_ary_entry(callbacks, id);
  if (!mrb_proc_p(block)) return 0;
  args[0] = mrb_str_new_cstr(pg.mrb, payload ? payload : "");
  mrb_funcall_argv(pg.mrb, block, MRB_SYM(call), 1, args);
  if (pg.mrb->exc) {
    mrb_value exc = mrb_obj_value(pg.mrb->exc);
    mrb_value message = mrb_funcall(pg.mrb, exc, "message", 0);
    char error[OUT_LIMIT];
    copy_mrb_string(error, sizeof(error), message);
    mrb_clear_error(pg.mrb);
    EM_ASM(
      {
        postMessage({
          type : 'callback-error',
          message : UTF8ToString($0),
        });
      },
      error);
    return 0;
  }
  return 1;
}

EMSCRIPTEN_KEEPALIVE
void mrb_pg_reset_stage(void) {
  if (!pg.mrb) return;
  mrb_gv_set(pg.mrb, pg.callbacks_sym, mrb_ary_new(pg.mrb));
  stage_post0("reset");
}

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_result(void) { return pg.result; }

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_class_name(void) { return pg.class_name; }

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_error_name(void) { return pg.error_name; }

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_error_message(void) { return pg.error_message; }

EMSCRIPTEN_KEEPALIVE
void mrb_pg_clear_captures(void) {
  capture_reset(&pg.stdout_capture);
  capture_reset(&pg.stderr_capture);
}

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_stdout(void) { return capture_cstr(&pg.stdout_capture); }

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_stderr(void) { return capture_cstr(&pg.stderr_capture); }

EMSCRIPTEN_KEEPALIVE
const char *mrb_pg_description(void) {
  static char description[SMALL_LIMIT];
  mrb_value object_class;
  mrb_value desc;
  if (!pg.mrb && !mrb_pg_boot()) return "mruby unavailable";
  object_class = mrb_obj_value(pg.mrb->object_class);
  desc = mrb_const_get(pg.mrb, object_class, MRB_SYM(MRUBY_DESCRIPTION));
  copy_mrb_string(description, sizeof(description), desc);
  return description;
}

EMSCRIPTEN_KEEPALIVE
void mrb_pg_close(void) {
  if (pg.mrb) {
    mrb_close(pg.mrb);
    pg.mrb = NULL;
  }
  pg.booted = 0;
}
