// Same QuickJS host and bytecode editor as the independent experiment.
#include "../native/host.c"
int snake_input(int id, const char *action) {
    if(id<0 || id>=count)return -1;
    JSValue game=lanes[id].game, fn=JS_GetPropertyStr(cx,game,"input"), arg=JS_NewString(cx,action);
    JSValue r=JS_Call(cx,fn,game,1,&arg); JS_FreeValue(cx,arg); JS_FreeValue(cx,fn);
    if(JS_IsException(r)){capture_error();return -2;} JS_FreeValue(cx,r);return 0;
}
