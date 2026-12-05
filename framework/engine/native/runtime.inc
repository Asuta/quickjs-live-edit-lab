// QuickJS is compiled in this translation unit: live editing requires its private bytecode and GC layout.
#include "quickjs.c"
#include "live-edit.inc"

static JSRuntime *rt;
static JSContext *cx;
static JSValue baseline, factory;
static struct { JSValue game, original_tick; } lanes[16];
static int count;
static char output[2048];

static void capture_error(void) {
    JSValue e = JS_GetException(cx); const char *s = JS_ToCString(cx,e);
    snprintf(output,sizeof(output),"%s",s ? s : "QuickJS error");
    JS_FreeCString(cx,s); JS_FreeValue(cx,e);
}
static JSValue tree(JSValue module) { return ((JSModuleDef *)JS_VALUE_GET_PTR(module))->func_obj; }
int open_game(const char *label) {
    if(count>=16)return -1; JSValue arg=JS_NewString(cx,label), game=JS_Call(cx,factory,JS_UNDEFINED,1,&arg); JS_FreeValue(cx,arg);
    if(JS_IsException(game)){capture_error();return -2;}
    lanes[count].game=game;lanes[count].original_tick=JS_GetPropertyStr(cx,game,"tick"); return count++;
}
int advance(int id) {
    if(id<0||id>=count)return -1; JSValue r=JS_Call(cx,lanes[id].original_tick,JS_UNDEFINED,0,NULL);
    if(JS_IsException(r)){capture_error();return -2;} JS_FreeValue(cx,r);return 0;
}
int same_callback(int id){ if(id<0||id>=count)return 0; JSValue now=JS_GetPropertyStr(cx,lanes[id].game,"tick");int same=JS_VALUE_GET_PTR(now)==JS_VALUE_GET_PTR(lanes[id].original_tick);JS_FreeValue(cx,now);return same; }
