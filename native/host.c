// Trusted local experiment only: single-export, synchronous game modules. No fs, network or general eval exposed.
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
int boot(const char *source) {
    if(rt) return -1; rt=JS_NewRuntime(); cx=JS_NewContext(rt);
    JS_SetMemoryLimit(rt,32*1024*1024); JS_SetMaxStackSize(rt,256*1024);
    JSValue mod=JS_Eval(cx,source,strlen(source),"game.mjs",JS_EVAL_TYPE_MODULE|JS_EVAL_FLAG_COMPILE_ONLY);
    if(JS_IsException(mod)){capture_error();return -2;}
    baseline=JS_DupValue(cx,tree(mod)); JSModuleDef *m=JS_VALUE_GET_PTR(mod);
    JSValue res=JS_EvalFunction(cx,mod);
    if(JS_IsException(res)){capture_error();return -3;}
    if(JS_PromiseState(cx,res)==JS_PROMISE_REJECTED){JSValue why=JS_PromiseResult(cx,res);JS_Throw(cx,why);capture_error();JS_FreeValue(cx,res);return -4;}
    JS_FreeValue(cx,res); JSValue ns=JS_GetModuleNamespace(cx,m);
    factory=JS_GetPropertyStr(cx,ns,"startGame"); JS_FreeValue(cx,ns);return JS_IsFunction(cx,factory)?0:-5;
}
int patch_game(const char *source) {
    JSValue candidate=JS_Eval(cx,source,strlen(source),"game-candidate.mjs",JS_EVAL_TYPE_MODULE|JS_EVAL_FLAG_COMPILE_ONLY);
    if(JS_IsException(candidate)){capture_error();return -2;}
    JSValue next=tree(candidate);
    int rc=lab_live_edit(cx,JS_VALUE_GET_PTR(baseline),JS_VALUE_GET_PTR(next));
    if(!rc){JS_FreeValue(cx,baseline); baseline=JS_DupValue(cx,next);}
    JS_FreeValue(cx,candidate); return rc;
}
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
const char *snapshot(int id){
    if(id<0||id>=count)return "null";JSValue fn=JS_GetPropertyStr(cx,lanes[id].game,"view"),value=JS_Call(cx,fn,JS_UNDEFINED,0,NULL);JS_FreeValue(cx,fn);
    if(JS_IsException(value)){capture_error();return "null";} JSValue json=JS_JSONStringify(cx,value,JS_UNDEFINED,JS_UNDEFINED);JS_FreeValue(cx,value);
    const char *s=JS_ToCString(cx,json);snprintf(output,sizeof(output),"%s",s?s:"null");JS_FreeCString(cx,s);JS_FreeValue(cx,json);return output;
}
// Per-instance CAS, not a source edit. -1 means an absent field, not a numeric credit.
int grant(int id,int expected,int value){
    if(id<0||id>=count||value<0||value>99)return -1;JSValue state=JS_GetPropertyStr(cx,lanes[id].game,"state"),v=JS_GetPropertyStr(cx,state,"passes");
    int old=-1,valid=JS_IsUndefined(v)||(JS_IsNumber(v)&&JS_ToInt32(cx,&old,v)==0);JS_FreeValue(cx,v);
    int rc=1;if(valid&&old==expected)rc=JS_SetPropertyStr(cx,state,"passes",JS_NewInt32(cx,value))<0?-2:0;JS_FreeValue(cx,state);return rc;
}
const char *lab_error(void){return output;}
