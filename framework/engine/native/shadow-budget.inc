// Each disposable shadow has its OWN runtime. Leave live contexts untouched. Fuel
// counts QuickJS interrupt polls (back edges / calls), not milliseconds. Once a
// hook exhausts its fuel, propagate failure even if a surrounding C API dropped
// the JS exception while trying to pin properties or encode an error/frame.
static int shadow_fuel;
static int shadow_interrupt(JSRuntime *runtime, void *unused) {
    if (shadow_fuel > 0) --shadow_fuel;
    return shadow_fuel == 0;
}
int arcade_shadow_begin(void) {
    if (!cx) return -1;
    shadow_fuel=32; cx->interrupt_counter=JS_INTERRUPT_COUNTER_INIT;
    JS_SetInterruptHandler(rt,shadow_interrupt,NULL);
    return 0;
}
int arcade_shadow_exhausted(void) { return shadow_fuel==0; }
