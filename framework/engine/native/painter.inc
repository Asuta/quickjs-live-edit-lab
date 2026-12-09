// Independent, bounded painter realm; does not share game values.
#define PAINT_BYTES (384 * 1024)
// The legacy combined-JSON ABI keeps its original wire limit. The split ABI has no envelope.
#define PAINT_LEGACY_BYTES (64 * 1024)
#define PAINT_SURFACE_BYTES (64 * 1024)
// Each migration argument adds a 16-character hash and a safe-integer dataVersion to a view.
#define MIGRATION_FRAME_BYTES (GAME_FRAME_BYTES + 128)
typedef struct { JSRuntime *rt; JSContext *cx; JSValue fn; int budget; bool migration; } Painter;
static Painter painters[2];
static char paint_result[PAINT_BYTES];
static uint8_t capture_blob[GAME_CAPTURE_BYTES];
static bool paint_fits(const char *what,size_t actual,size_t limit){
    if(actual<=limit)return true;
    snprintf(output,sizeof output,"%s uses %zu bytes (limit %zu bytes)",what,actual,limit);
    return false;
}
static int paint_interrupt(JSRuntime *r, void *p){return --((Painter*)p)->budget<=0;}
static int paint_exception(JSContext *c,const char *prefix){return capture_exception(c,prefix);}
void arcade_paint_drop(int i){if(i<0||i>1)return;Painter *p=&painters[i];if(p->cx){JS_FreeValue(p->cx,p->fn);JS_FreeContext(p->cx);}if(p->rt)JS_FreeRuntime(p->rt);memset(p,0,sizeof(*p));}
static JSValue paint_module(JSContext *c,const char *source,const char *file){
    JSValue mod=JS_Eval(c,source,strlen(source),file,JS_EVAL_TYPE_MODULE|JS_EVAL_FLAG_COMPILE_ONLY);
    if(JS_IsException(mod))return mod;
    JSModuleDef *m=JS_VALUE_GET_PTR(mod);
    JSValue result=JS_EvalFunction(c,mod);
    if(JS_IsException(result))return result;
    JSPromiseStateEnum state=JS_PromiseState(c,result);
    if(state!=JS_PROMISE_FULFILLED){
        if(state==JS_PROMISE_REJECTED)JS_Throw(c,JS_PromiseResult(c,result));
        else JS_ThrowTypeError(c,"module evaluation must be synchronous");
        JS_FreeValue(c,result);
        return JS_EXCEPTION;
    }
    JS_FreeValue(c,result);
    return JS_GetModuleNamespace(c,m);
}
static int paint_open(const char *source,const char *policy,const char *policy_file){
    int i=painters[0].rt?1:0;
    if(painters[i].rt)return reject("painter slots full");
    if(!paint_fits(policy?"migration adapter":"painter source",strlen(source),GAME_SOURCE_BYTES))return -1;
    if(policy && (!paint_fits("migration source",strlen(policy),GAME_SOURCE_BYTES) ||
                  !paint_fits("migration filename",strlen(policy_file),128)))return -1;
    Painter *p=&painters[i];p->migration=policy!=NULL;p->fn=JS_UNDEFINED;p->rt=JS_NewRuntime();if(!p->rt)return reject("renderer runtime allocation");
    JS_SetMemoryLimit(p->rt,8*1024*1024);JS_SetMaxStackSize(p->rt,192*1024);p->budget=200;JS_SetInterruptHandler(p->rt,paint_interrupt,p);
    p->cx=JS_NewContext(p->rt);if(!p->cx){arcade_paint_drop(i);return reject("renderer context allocation");}JSContext *c=p->cx;
    if(policy){
        JSValue ns=paint_module(c,policy,policy_file);
        if(JS_IsException(ns))goto error;
        JS_FreeValue(c,ns);
    }
    JSValue ns=paint_module(c,source,policy?"migration-host.mjs":"renderer.mjs");
    if(JS_IsException(ns))goto error;
    p->fn=JS_GetPropertyStr(c,ns,"draw");JS_FreeValue(c,ns);
    if(!JS_IsFunction(c,p->fn)){arcade_paint_drop(i);return reject("renderer must export synchronous draw(frame, surface)");}return i;
error: paint_exception(c,policy?"migration compile":"renderer compile");arcade_paint_drop(i);return -1;
}
int arcade_paint_open(const char *source){return paint_open(source,NULL,NULL);}
int arcade_migration_open(const char *policy,const char *file,const char *adapter){return paint_open(adapter,policy,file);}
static const char *paint_draw_args(Painter *p,JSValue args[2]){
    JSContext *c=p->cx;
    JSValue out=JS_Call(c,p->fn,JS_UNDEFINED,2,args);JS_FreeValue(c,args[0]);JS_FreeValue(c,args[1]);if(JS_IsException(out))goto error;
    JSValue *items;uint32_t n;if(!js_get_fast_array(c,out,&items,&n)||!n||n>4096){JS_FreeValue(c,out);reject("draw must return 1..4096 dense drawing commands");return NULL;}
    JSValue text=JS_JSONStringify(c,out,JS_UNDEFINED,JS_UNDEFINED);JS_FreeValue(c,out);if(JS_IsException(text))goto error;
    size_t len;const char *s=JS_ToCStringLen(c,&len,text);int ok=s&&len<sizeof paint_result;if(ok){memcpy(paint_result,s,len);paint_result[len]=0;}JS_FreeCString(c,s);JS_FreeValue(c,text);if(!ok){reject("renderer output too large");return NULL;}return paint_result;
error: paint_exception(c,p->migration?"migration plan":"renderer draw");return NULL;
}
const char *arcade_paint_draw_parts(int i,const char *frame,const char *surface){
    if(i<0||i>1||!painters[i].cx){reject("renderer unavailable");return NULL;}
    Painter *p=&painters[i];JSContext *c=p->cx;
    size_t frame_len=frame?strlen(frame):0, surface_len=surface?strlen(surface):0;
    if(!paint_fits(p->migration?"migration before":"painter frame",frame_len,
                   p->migration?MIGRATION_FRAME_BYTES:GAME_FRAME_BYTES) ||
       !paint_fits(p->migration?"migration target":"painter surface",surface_len,
                   p->migration?MIGRATION_FRAME_BYTES:PAINT_SURFACE_BYTES))return NULL;
    p->budget=200;
    JSValue args[2];
    args[0]=frame?JS_ParseJSON(c,frame,frame_len,"frame"):JS_UNDEFINED;
    if(JS_IsException(args[0]))goto error;
    args[1]=surface?JS_ParseJSON(c,surface,surface_len,p->migration?"target":"surface"):JS_UNDEFINED;
    if(JS_IsException(args[1])){JS_FreeValue(c,args[0]);goto error;}
    return paint_draw_args(p,args);
error: paint_exception(c,p->migration?"migration plan":"renderer draw");return NULL;
}
const char *arcade_paint_draw(int i,const char *json){
    if(i<0||i>1||!painters[i].cx){reject("renderer unavailable");return NULL;}
    size_t len=strlen(json);
    if(!paint_fits("renderer envelope",len,PAINT_LEGACY_BYTES))return NULL;
    Painter *p=&painters[i];JSContext *c=p->cx;p->budget=200;
    JSValue input=JS_ParseJSON(c,json,len,"frame");
    if(JS_IsException(input)){paint_exception(c,p->migration?"migration plan":"renderer draw");return NULL;}
    JSValue args[2]={JS_GetPropertyStr(c,input,"frame"),JS_GetPropertyStr(c,input,"surface")};
    JS_FreeValue(c,input);
    return paint_draw_args(p,args);
}
