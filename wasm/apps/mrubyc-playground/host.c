// Browser embedding host for mruby/c. Exposes a small ABI to worker.js.
#include "mrubyc.h"

#include <emscripten/emscripten.h>
#include <emscripten/heap.h>

#include <stdint.h>
#include <stdlib.h>
#include <string.h>

#if defined(__EMSCRIPTEN__)
extern int mrbc_run_step(void);
#endif

#define MEMORY_POOL_SIZE (64 * 1024)

static uint8_t memory_pool[MEMORY_POOL_SIZE];
static mrbc_tcb *root_tcb;
static uint8_t *bytecode_ptr;
static int booted;
static int finish_status;
static int button_pressed;
static char last_key[32];
static int has_key;

static void post_stage0(const char *op) {
  EM_ASM({ postMessage({type: 'stage-op', op: UTF8ToString($0)}); }, op);
}

static double number_arg(mrbc_vm *vm, mrbc_value v[], int argc, int index, double fallback) {
  mrbc_value *value = mrbc_arg(vm, v, argc, index);
  if (!value || mrbc_type(*value) == MRBC_TT_NIL || mrbc_type(*value) == MRBC_TT_EMPTY) return fallback;
  return MRBC_TO_FLOAT(*value);
}

static const char *string_arg(mrbc_vm *vm, mrbc_value v[], int argc, int index, const char *fallback) {
  mrbc_value *value = mrbc_arg(vm, v, argc, index);
  if (!value || mrbc_type(*value) != MRBC_TT_STRING) return fallback;
  return mrbc_string_cstr(value);
}

static void c_stage_out(mrbc_vm *vm, mrbc_value v[], int argc) {
  const char *text = string_arg(vm, v, argc, 1, "");
  EM_ASM({
    postMessage({type: 'stage-op', op: 'out', text: UTF8ToString($0)});
  }, text);
  SET_NIL_RETURN();
}

static void c_stage_clear(mrbc_vm *vm, mrbc_value v[], int argc) {
  double width = number_arg(vm, v, argc, 1, 480);
  double height = number_arg(vm, v, argc, 2, 200);
  EM_ASM({
    postMessage({type: 'stage-op', op: 'clear', width: $0, height: $1});
  }, width, height);
  SET_NIL_RETURN();
}

static void c_stage_rect(mrbc_vm *vm, mrbc_value v[], int argc) {
  double x = number_arg(vm, v, argc, 1, 0);
  double y = number_arg(vm, v, argc, 2, 0);
  double width = number_arg(vm, v, argc, 3, 0);
  double height = number_arg(vm, v, argc, 4, 0);
  const char *color = string_arg(vm, v, argc, 5, "#ffffff");
  EM_ASM({
    postMessage({type: 'stage-op', op: 'rect', x: $0, y: $1, width: $2, height: $3, color: UTF8ToString($4)});
  }, x, y, width, height, color);
  SET_NIL_RETURN();
}

static void c_stage_circle(mrbc_vm *vm, mrbc_value v[], int argc) {
  double x = number_arg(vm, v, argc, 1, 0);
  double y = number_arg(vm, v, argc, 2, 0);
  double radius = number_arg(vm, v, argc, 3, 0);
  const char *color = string_arg(vm, v, argc, 4, "#ffffff");
  EM_ASM({
    postMessage({type: 'stage-op', op: 'circle', x: $0, y: $1, radius: $2, color: UTF8ToString($3)});
  }, x, y, radius, color);
  SET_NIL_RETURN();
}

static void c_stage_text(mrbc_vm *vm, mrbc_value v[], int argc) {
  double x = number_arg(vm, v, argc, 1, 0);
  double y = number_arg(vm, v, argc, 2, 0);
  const char *text = string_arg(vm, v, argc, 3, "");
  const char *color = string_arg(vm, v, argc, 4, "#e9f3ec");
  EM_ASM({
    postMessage({type: 'stage-op', op: 'text', x: $0, y: $1, text: UTF8ToString($2), color: UTF8ToString($3)});
  }, x, y, text, color);
  SET_NIL_RETURN();
}

static void c_stage_beep(mrbc_vm *vm, mrbc_value v[], int argc) {
  double frequency = number_arg(vm, v, argc, 1, 440);
  double duration = number_arg(vm, v, argc, 2, 0.2);
  double delay = number_arg(vm, v, argc, 3, 0);
  EM_ASM({
    postMessage({type: 'stage-op', op: 'beep', frequency: $0, duration: $1, delay: $2});
  }, frequency, duration, delay);
  SET_NIL_RETURN();
}

static void c_input_button_pressed(mrbc_vm *vm, mrbc_value v[], int argc) {
  (void)vm;
  (void)v;
  (void)argc;
  int pressed = button_pressed;
  button_pressed = 0;
  SET_BOOL_RETURN(pressed);
}

static void c_input_key(mrbc_vm *vm, mrbc_value v[], int argc) {
  (void)argc;
  if (!has_key) {
    SET_NIL_RETURN();
    return;
  }
  mrbc_value value = mrbc_string_new_cstr(vm, last_key);
  has_key = 0;
  last_key[0] = '\0';
  SET_RETURN(value);
}

static void c_input_now_ms(mrbc_vm *vm, mrbc_value v[], int argc) {
  (void)vm;
  (void)v;
  (void)argc;
  SET_FLOAT_RETURN(emscripten_get_now());
}

// The single-threaded Emscripten HAL cannot tick while mrbc_vm_run is executing.
// Override the Kernel sleep methods so sleeping programs explicitly hand
// control back to the outer scheduler; compute-bound programs otherwise run
// at full wasm speed in their disposable worker and can still be terminated
// hard from the page.
static void c_browser_sleep(mrbc_vm *vm, mrbc_value v[], int argc) {
  mrbc_tcb *tcb = mrbc_get_tcb(vm);
  if (argc == 0) {
    mrbc_suspend_task(tcb);
  } else if (mrbc_type(v[1]) == MRBC_TT_INTEGER) {
    mrbc_int_t sec = mrbc_integer(v[1]);
    SET_INT_RETURN(sec);
    mrbc_sleep_ms(tcb, sec * 1000);
  } else if (mrbc_type(v[1]) == MRBC_TT_FLOAT) {
    mrbc_float_t sec = mrbc_float(v[1]);
    SET_INT_RETURN(sec);
    mrbc_sleep_ms(tcb, (mrbc_int_t)(sec * 1000));
  }
  tcb->vm.flag_preemption = 1;
}

static void c_browser_sleep_ms(mrbc_vm *vm, mrbc_value v[], int argc) {
  (void)argc;
  mrbc_tcb *tcb = mrbc_get_tcb(vm);
  mrbc_int_t msec = mrbc_integer(v[1]);
  SET_INT_RETURN(msec);
  mrbc_sleep_ms(tcb, msec);
  tcb->vm.flag_preemption = 1;
}

static unsigned int memory_stat(int kind) {
  struct MRBC_ALLOC_STATISTICS stats;
  mrbc_alloc_statistics(&stats);
  switch (kind) {
    case 0: return stats.total;
    case 1: return stats.used;
    case 2: return stats.free;
    case 3: return stats.fragmentation;
    case 4: return stats.max_free_size;
  }
  return 0;
}

static void c_host_memory_total(mrbc_vm *vm, mrbc_value v[], int argc) { (void)vm; (void)argc; SET_INT_RETURN((mrbc_int_t)memory_stat(0)); }
static void c_host_memory_used(mrbc_vm *vm, mrbc_value v[], int argc) { (void)vm; (void)argc; SET_INT_RETURN((mrbc_int_t)memory_stat(1)); }
static void c_host_memory_free(mrbc_vm *vm, mrbc_value v[], int argc) { (void)vm; (void)argc; SET_INT_RETURN((mrbc_int_t)memory_stat(2)); }
static void c_host_memory_fragmentation(mrbc_vm *vm, mrbc_value v[], int argc) { (void)vm; (void)argc; SET_INT_RETURN((mrbc_int_t)memory_stat(3)); }
static void c_host_memory_max_free(mrbc_vm *vm, mrbc_value v[], int argc) { (void)vm; (void)argc; SET_INT_RETURN((mrbc_int_t)memory_stat(4)); }

static void c_host_heap_bytes(mrbc_vm *vm, mrbc_value v[], int argc) {
  (void)vm;
  (void)v;
  (void)argc;
  SET_INT_RETURN((mrbc_int_t)emscripten_get_heap_size());
}

EMSCRIPTEN_KEEPALIVE
int mrubyc_pg_boot(void) {
  if (booted) return 1;
  mrbc_init(memory_pool, MEMORY_POOL_SIZE);

  mrbc_class *stage = mrbc_define_class(0, "Stage", MRBC_CLASS(Object));
  mrbc_define_method(0, stage, "out", c_stage_out);
  mrbc_define_method(0, stage, "clear", c_stage_clear);
  mrbc_define_method(0, stage, "rect", c_stage_rect);
  mrbc_define_method(0, stage, "circle", c_stage_circle);
  mrbc_define_method(0, stage, "text", c_stage_text);
  mrbc_define_method(0, stage, "beep", c_stage_beep);

  mrbc_class *input = mrbc_define_class(0, "Input", MRBC_CLASS(Object));
  mrbc_define_method(0, input, "button_pressed?", c_input_button_pressed);
  mrbc_define_method(0, input, "key", c_input_key);
  mrbc_define_method(0, input, "now_ms", c_input_now_ms);

  mrbc_class *host = mrbc_define_class(0, "Host", MRBC_CLASS(Object));
  mrbc_define_method(0, host, "memory_total", c_host_memory_total);
  mrbc_define_method(0, host, "memory_used", c_host_memory_used);
  mrbc_define_method(0, host, "memory_free", c_host_memory_free);
  mrbc_define_method(0, host, "memory_fragmentation", c_host_memory_fragmentation);
  mrbc_define_method(0, host, "memory_max_free", c_host_memory_max_free);
  mrbc_define_method(0, host, "heap_bytes", c_host_heap_bytes);
  mrbc_define_method(0, 0, "sleep", c_browser_sleep);
  mrbc_define_method(0, 0, "sleep_ms", c_browser_sleep_ms);

  booted = 1;
  finish_status = 0;
  return 1;
}

EMSCRIPTEN_KEEPALIVE
int mrubyc_pg_load(uint8_t *bytecode, int length) {
  if (!booted && !mrubyc_pg_boot()) return 0;
  if (!bytecode || length <= 0 || root_tcb) return 0;
  bytecode_ptr = bytecode;
  finish_status = 0;
  root_tcb = mrbc_create_task(bytecode_ptr, NULL);
  if (!root_tcb) {
    bytecode_ptr = 0;
    return 0;
  }
  mrbc_set_task_name(root_tcb, "main");
  return 1;
}

EMSCRIPTEN_KEEPALIVE
void mrubyc_pg_tick(void) {
  if (booted) mrbc_tick();
}

EMSCRIPTEN_KEEPALIVE
int mrubyc_pg_step(int max_ops) {
  if (!root_tcb) return finish_status;
  if (max_ops < 1) max_ops = 1;
  if (max_ops > 1000) max_ops = 1000;

  for (int i = 0; i < max_ops; i++) {
    if (root_tcb->state == TASKSTATE_DORMANT) break;
    if (root_tcb->state != TASKSTATE_READY && root_tcb->state != TASKSTATE_RUNNING) break;

    int ret = mrbc_run_step();
    if (ret != 0) {
      finish_status = ret == 1 ? 1 : 2;
      break;
    }
  }

  if (root_tcb && root_tcb->state == TASKSTATE_DORMANT && finish_status == 0) {
    finish_status = 1;
  }
  return finish_status;
}

EMSCRIPTEN_KEEPALIVE
int mrubyc_pg_finish(void) {
  int status = finish_status;
  if (root_tcb) {
    if (root_tcb->state == TASKSTATE_DORMANT) {
      mrbc_delete_task(root_tcb);
    }
    root_tcb = 0;
  }
  if (bytecode_ptr) {
    free(bytecode_ptr);
    bytecode_ptr = 0;
  }
  return status;
}

EMSCRIPTEN_KEEPALIVE
void mrubyc_pg_button_down(void) {
  button_pressed = 1;
}

EMSCRIPTEN_KEEPALIVE
void mrubyc_pg_set_key(const char *key) {
  if (!key) return;
  strncpy(last_key, key, sizeof(last_key) - 1);
  last_key[sizeof(last_key) - 1] = '\0';
  has_key = 1;
}

EMSCRIPTEN_KEEPALIVE
void mrubyc_pg_reset_input(void) {
  button_pressed = 0;
  has_key = 0;
  last_key[0] = '\0';
  post_stage0("reset");
}
