// QuickJS is compiled in this translation unit: live editing requires its private bytecode and GC layout.
#include "quickjs.c"
#include "live-edit.inc"
#include "limits.h"

static JSRuntime *rt;
static JSContext *cx;
static JSValue baseline, factory;
static struct { JSValue game, original_tick; } lanes[16];
static int count;
static char output[2048];

static bool source_fits(size_t bytes) {
    if (bytes <= GAME_SOURCE_BYTES) return true;
    snprintf(output, sizeof output, "module source: %zu / %u bytes", bytes, GAME_SOURCE_BYTES);
    return false;
}

static int capture_exception(JSContext *context, const char *prefix) {
    JSValue error = JS_GetException(context);
    JSValue stack = JS_UNDEFINED;
    // QuickJS stores the trace as an own data property. Reading it directly also
    // avoids running a user getter while the host is reporting an exception.
    if (JS_IsObject(error)) {
        JSProperty *property;
        JSShapeProperty *shape = find_own_property(&property, JS_VALUE_GET_OBJ(error), JS_ATOM_stack);
        if (shape && !(shape->flags & JS_PROP_TMASK) && JS_IsString(property->u.value))
            stack = JS_DupValue(context, property->u.value);
    }
    const char *message = JS_ToCString(context, error);
    const char *frames = JS_IsString(stack) ? JS_ToCString(context, stack) : NULL;
    int message_limit = sizeof output - 1;
    if (frames && *frames) {
        size_t reserve = strlen(frames);
        if (reserve > sizeof output / 2) reserve = sizeof output / 2;
        message_limit -= reserve + 1 + (prefix ? strlen(prefix) + 2 : 0);
    }
    snprintf(output, sizeof output, "%s%s%.*s%s%s", prefix ? prefix : "", prefix ? ": " : "",
             message_limit, message ? message : "QuickJS error", frames && *frames ? "\n" : "", frames ? frames : "");
    JS_FreeCString(context, frames);
    JS_FreeCString(context, message);
    JS_FreeValue(context, stack);
    JS_FreeValue(context, error);
    if (JS_HasException(context)) JS_FreeValue(context, JS_GetException(context));
    return -1;
}
static void capture_error(void) { capture_exception(cx, NULL); }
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
