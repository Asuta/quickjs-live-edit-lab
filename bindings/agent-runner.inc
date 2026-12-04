// Runs in a separate, short-lived QuickJS runtime. Receives data, never a game JSValue.
// By-value boundary: an int32 or up to 64 dense int32 elements, with explicit expected type.
#define INIT_CAP 64
typedef struct { int len; int32_t data[INIT_CAP]; } Initial; // len=-1 is scalar
static int copy_i32(JSContext *c,JSValueConst v,int32_t *out){double n;if(!JS_IsNumber(v)||JS_ToFloat64(c,&n,v)<0||!isfinite(n)||n!=trunc(n)||n<INT32_MIN||n>INT32_MAX)return 0;*out=(int32_t)n;return 1;}
typedef struct { const char *path; int called, invalid, budget, array; Initial result; } Migration;
static int poll_migration(JSRuntime *r, void *opaque) { return --((Migration*)opaque)->budget <= 0; }
static JSValue init_binding(JSContext *mc, JSValueConst self, int argc, JSValueConst *argv) {
    Migration *s=JS_GetContextOpaque(mc);
    if (s->called++ || argc!=2 || !JS_IsString(argv[0])) goto bad;
    size_t len=0; const char *key=JS_ToCStringLen(mc,&len,argv[0]);
    int match=key && len==strlen(s->path) && !memcmp(key,s->path,len); JS_FreeCString(mc,key);
    if (!match) goto bad;
    if(s->array){
        JSValue *items;uint32_t count;int32_t len;
        if(!JS_IsArray(argv[1])||!js_get_fast_array(mc,argv[1],&items,&count)||count>INIT_CAP)goto bad;
        JSValue length=JS_GetProperty(mc,argv[1],JS_ATOM_length);int valid=copy_i32(mc,length,&len);JS_FreeValue(mc,length);
        if(!valid||len!=(int)count)goto bad;
        for(uint32_t i=0;i<count;i++)if(!copy_i32(mc,items[i],&s->result.data[i]))goto bad;
        s->result.len=len;
    }else{if(!copy_i32(mc,argv[1],&s->result.data[0]))goto bad;s->result.len=-1;}
    return JS_UNDEFINED;
 bad:
    s->invalid=1; return JS_ThrowTypeError(mc,"expected the requested binding and declared int32 or bounded dense int32[] type");
}
static int stage_value(const char *script, const char *path, const char *label, int32_t score, int array, Initial *result) {
    int ok=0; Migration s={.path=path,.budget=96,.array=array};
    JSRuntime *mr=JS_NewRuntime(); if(!mr){snprintf(output,sizeof output,"migration runtime allocation");return 0;}
    JS_SetMemoryLimit(mr,4*1024*1024); JS_SetMaxStackSize(mr,128*1024);
    JS_SetInterruptHandler(mr,poll_migration,&s);
    JSContext *mc=JS_NewContext(mr); if(!mc){JS_FreeRuntime(mr);snprintf(output,sizeof output,"migration context allocation");return 0;}
    JS_SetContextOpaque(mc,&s);
    JSValue fn=JS_UNDEFINED,old=JS_UNDEFINED,patch=JS_UNDEFINED,ret=JS_UNDEFINED;
    size_t len=strlen(script);char *expr=js_malloc(mc,len+5);if(!expr)goto err;
    snprintf(expr,len+5,"(\n%s\n)",script);fn=JS_Eval(mc,expr,strlen(expr),"agent-migration.js",JS_EVAL_TYPE_GLOBAL|JS_EVAL_FLAG_STRICT);js_free(mc,expr);
    if(JS_IsException(fn))goto err;
    if(!JS_IsFunction(mc,fn)){snprintf(output,sizeof output,"agent script is not a function");goto end;}
    old=JS_NewObject(mc);patch=JS_NewObject(mc);
    if(JS_IsException(old)||JS_IsException(patch) || JS_SetPropertyStr(mc,old,"id",JS_NewString(mc,label))<0 ||
      JS_SetPropertyStr(mc,old,"score",JS_NewInt32(mc,score))<0 || JS_SetPropertyStr(mc,patch,"initBinding",JS_NewCFunction(mc,init_binding,"initBinding",2))<0 ||
      JS_FreezeObject(mc,old)<0 || JS_FreezeObject(mc,patch)<0)goto err;
    JSValue args[]={old,patch};ret=JS_Call(mc,fn,JS_UNDEFINED,2,args);if(JS_IsException(ret))goto err;
    if(s.invalid || s.called!=1 || !JS_IsUndefined(ret)){snprintf(output,sizeof output,"lane %s: migration must stage exactly one value and return undefined synchronously",label);goto end;}
    *result=s.result;ok=1;goto end;
 err: {
    JSValue e=JS_GetException(mc);const char *msg=JS_ToCString(mc,e);
    snprintf(output,sizeof output,"lane %s: %.240s",label,msg?msg:"migration failed");JS_FreeCString(mc,msg);JS_FreeValue(mc,e);
 }
 end:
    JS_FreeValue(mc,ret);JS_FreeValue(mc,patch);JS_FreeValue(mc,old);JS_FreeValue(mc,fn);JS_FreeContext(mc);JS_FreeRuntime(mr);return ok;
}
