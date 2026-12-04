// Arcade-only extension of the existing game VM. Painter realms have no host callbacks.
#include "../studio/engine.c"
#define PAINT_BYTES (384 * 1024)
#define COPY_BYTES (64 * 1024)
typedef struct { JSRuntime *rt; JSContext *cx; JSValue fn; int budget; } Painter;
static Painter painters[2];
static char paint_result[PAINT_BYTES];
static uint8_t capture_blob[COPY_BYTES];
static int paint_interrupt(JSRuntime *r, void *p){return --((Painter*)p)->budget<=0;}
static int paint_exception(JSContext *c,const char *prefix){JSValue e=JS_GetException(c);const char *s=JS_ToCString(c,e);snprintf(output,sizeof output,"%s: %.380s",prefix,s?s:"异常");JS_FreeCString(c,s);JS_FreeValue(c,e);return -1;}
void arcade_paint_drop(int i){if(i<0||i>1)return;Painter *p=&painters[i];if(p->cx){JS_FreeValue(p->cx,p->fn);JS_FreeContext(p->cx);}if(p->rt)JS_FreeRuntime(p->rt);memset(p,0,sizeof(*p));}
int arcade_paint_open(const char *source){
    int i=painters[0].rt?1:0;if(painters[i].rt||strlen(source)>65536)return reject("renderer slot or source limit");
    Painter *p=&painters[i];p->fn=JS_UNDEFINED;p->rt=JS_NewRuntime();if(!p->rt)return reject("renderer runtime allocation");
    JS_SetMemoryLimit(p->rt,8*1024*1024);JS_SetMaxStackSize(p->rt,192*1024);p->budget=200;JS_SetInterruptHandler(p->rt,paint_interrupt,p);
    p->cx=JS_NewContext(p->rt);if(!p->cx){arcade_paint_drop(i);return reject("renderer context allocation");}JSContext *c=p->cx;
    JSValue mod=JS_Eval(c,source,strlen(source),"board-painter.mjs",JS_EVAL_TYPE_MODULE|JS_EVAL_FLAG_COMPILE_ONLY);
    if(JS_IsException(mod))goto error;JSModuleDef *m=JS_VALUE_GET_PTR(mod);JSValue result=JS_EvalFunction(c,mod);
    if(JS_IsException(result))goto error;if(JS_PromiseState(c,result)!=JS_PROMISE_FULFILLED){if(JS_PromiseState(c,result)==JS_PROMISE_REJECTED)JS_Throw(c,JS_PromiseResult(c,result));JS_FreeValue(c,result);goto error;}JS_FreeValue(c,result);
    JSValue ns=JS_GetModuleNamespace(c,m);p->fn=JS_GetPropertyStr(c,ns,"draw");JS_FreeValue(c,ns);
    if(!JS_IsFunction(c,p->fn)){arcade_paint_drop(i);return reject("renderer must export synchronous draw(frame, surface)");}return i;
error: paint_exception(c,"renderer compile");arcade_paint_drop(i);return -1;
}
const char *arcade_paint_draw(int i,const char *json){
    if(i<0||i>1||!painters[i].cx||strlen(json)>65536){reject("renderer/frame unavailable or too large");return NULL;}
    Painter *p=&painters[i];JSContext *c=p->cx;p->budget=200;JSValue input=JS_ParseJSON(c,json,strlen(json),"frame");if(JS_IsException(input))goto error;
    JSValue args[2]={JS_GetPropertyStr(c,input,"frame"),JS_GetPropertyStr(c,input,"surface")};JS_FreeValue(c,input);
    JSValue out=JS_Call(c,p->fn,JS_UNDEFINED,2,args);JS_FreeValue(c,args[0]);JS_FreeValue(c,args[1]);if(JS_IsException(out))goto error;
    JSValue *items;uint32_t n;if(!js_get_fast_array(c,out,&items,&n)||!n||n>4096){JS_FreeValue(c,out);reject("draw must return 1..4096 dense drawing commands");return NULL;}
    JSValue text=JS_JSONStringify(c,out,JS_UNDEFINED,JS_UNDEFINED);JS_FreeValue(c,out);if(JS_IsException(text))goto error;
    size_t len;const char *s=JS_ToCStringLen(c,&len,text);int ok=s&&len<sizeof paint_result;if(ok){memcpy(paint_result,s,len);paint_result[len]=0;}JS_FreeCString(c,s);JS_FreeValue(c,text);if(!ok){reject("renderer output too large");return NULL;}return paint_result;
error: paint_exception(c,"renderer draw");return NULL;
}
// Only registered orchard view closures with data captures can be projected. Never call candidate view in the live scene during preflight.
// Transfer detached candidate captures to a disposable VM compiled from that same source, preserving aliases within the capture vector.
uint8_t *arcade_copy_buffer(void){return capture_blob;}
int arcade_export_view(int id){if(!tx||id<0||id>=count)return reject("no prepared view");
    Held *h=NULL;for(int j=0;j<tx->n;j++)if(tx->f[j].lane==id&&JS_IsStrictEqual(cx,tx->f[j].handle,held_view[id])){h=&tx->f[j];break;}
    if(!h||!h->next||tx->lanes[id].shape||!JS_IsNull(tx->lanes[id].points))return reject("cannot preview proposed view graph");
    JSValue a=JS_NewArray(cx);if(JS_IsException(a))return paint_exception(cx,"capture copy");
    for(int k=0;k<h->next->closure_var_count;k++){JSClosureVar *v=&h->next->closure_var[k];if(v->closure_type!=JS_CLOSURE_ARG&&v->closure_type!=JS_CLOSURE_LOCAL){JS_FreeValue(cx,a);return reject("preview supports local/argument data captures only");}if(JS_SetPropertyUint32(cx,a,k,JS_DupValue(cx,*h->refs[k]->pvalue))<0){JS_FreeValue(cx,a);return paint_exception(cx,"capture copy");}}
    size_t n;uint8_t *data=JS_WriteObject(cx,&n,a,JS_WRITE_OBJ_REFERENCE);JS_FreeValue(cx,a);if(!data)return paint_exception(cx,"view capture not transferable");int ok=n>0&&n<=sizeof capture_blob;if(ok)memcpy(capture_blob,data,n);js_free(cx,data);return ok?(int)n:reject("view capture limit");
}
int arcade_import_shadow_view(int id,int len){if(tx||id<0||id>=count||len<=0||len>COPY_BYTES)return reject("invalid shadow frame");
    JSValue a=JS_ReadObject(cx,capture_blob,len,JS_READ_OBJ_REFERENCE);if(JS_IsException(a))return paint_exception(cx,"capture import");
    JSObject *o=JS_VALUE_GET_OBJ(held_view[id]);BC *b=o->u.func.function_bytecode;JSValue *items;uint32_t n;if(!js_get_fast_array(cx,a,&items,&n)||n!=(uint32_t)b->closure_var_count){JS_FreeValue(cx,a);return reject("captured view layout mismatch");}
    for(uint32_t k=0;k<n;k++){JSVarRef *r=o->u.func.var_refs[k];JSValue old=*r->pvalue;*r->pvalue=JS_DupValue(cx,items[k]);JS_FreeValue(cx,old);}JS_FreeValue(cx,a);return 0;
}
