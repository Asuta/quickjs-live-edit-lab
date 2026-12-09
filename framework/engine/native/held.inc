// All lane calls use pinned tick/view/input function objects, never rebound browser callbacks.
static char labels[16][48]; static JSValue held_view[16],held_input[16];static int revision=1;
static char frame_json[GAME_FRAME_BYTES + 1];
static size_t frame_peak_bytes[16];
int held_frame_peak_bytes(int i){return i>=0 && i<count ? (int)frame_peak_bytes[i] : 0;}
static int open_held(const char *label){
    if(!cx||strlen(label)>=sizeof labels[0])return -1;int i=open_game(label);if(i<0)return i;
    held_view[i]=JS_GetPropertyStr(cx,lanes[i].game,"view");
    if(JS_VALUE_GET_TAG(lanes[i].original_tick)!=JS_TAG_OBJECT||JS_VALUE_GET_OBJ(lanes[i].original_tick)->class_id!=JS_CLASS_BYTECODE_FUNCTION||JS_VALUE_GET_TAG(held_view[i])!=JS_TAG_OBJECT||JS_VALUE_GET_OBJ(held_view[i])->class_id!=JS_CLASS_BYTECODE_FUNCTION){
        JS_FreeValue(cx,held_view[i]);JS_FreeValue(cx,lanes[i].original_tick);JS_FreeValue(cx,lanes[i].game);count--;snprintf(output,sizeof output,"expected ordinary tick and view functions");return -1;
    }
    held_input[i]=JS_GetPropertyStr(cx,lanes[i].game,"input");
    if(!JS_IsUndefined(held_input[i]) && (JS_VALUE_GET_TAG(held_input[i])!=JS_TAG_OBJECT||JS_VALUE_GET_OBJ(held_input[i])->class_id!=JS_CLASS_BYTECODE_FUNCTION)){
        JS_FreeValue(cx,held_input[i]);JS_FreeValue(cx,held_view[i]);JS_FreeValue(cx,lanes[i].original_tick);JS_FreeValue(cx,lanes[i].game);count--;snprintf(output,sizeof output,"expected an ordinary input callback");return -1;
    }
    frame_peak_bytes[i]=0;
    snprintf(labels[i],sizeof labels[i],"%s",label);return i;
}
int held_key(int i,const char *key){if(i<0||i>=count||JS_IsUndefined(held_input[i]))return -1;JSValue arg=JS_NewString(cx,key);JSValue r=JS_Call(cx,held_input[i],JS_UNDEFINED,1,&arg);JS_FreeValue(cx,arg);if(JS_IsException(r)){capture_error();return -2;}JS_FreeValue(cx,r);return 0;}
const char *held_snapshot_checked(int i){
    if(i<0||i>=count)return "null";
    JSValue view=JS_Call(cx,held_view[i],JS_UNDEFINED,0,NULL);
    if(JS_IsException(view)){capture_error();return NULL;}
    JSValue json=JS_JSONStringify(cx,view,JS_UNDEFINED,JS_UNDEFINED);
    JS_FreeValue(cx,view);
    if(JS_IsException(json)){capture_error();return NULL;}
    if(JS_IsUndefined(json)){snprintf(output,sizeof output,"view did not produce JSON");return NULL;}
    size_t n=0;const char *s=JS_ToCStringLen(cx,&n,json);
    int ok=s && n<=GAME_FRAME_BYTES;
    if(ok){
        memcpy(frame_json,s,n);frame_json[n]=0;
        if(n>frame_peak_bytes[i])frame_peak_bytes[i]=n;
    }else if(!s)capture_error();
    else snprintf(output,sizeof output,"view frame uses %zu bytes (limit %zu bytes)",n,(size_t)GAME_FRAME_BYTES);
    JS_FreeCString(cx,s);JS_FreeValue(cx,json);return ok?frame_json:NULL;
}
const char *held_snapshot(int i){const char *result=held_snapshot_checked(i);return result?result:"null";}
int identities(int i){if(i<0||i>=count)return 0;JSValue v=JS_GetPropertyStr(cx,lanes[i].game,"view"),k=JS_GetPropertyStr(cx,lanes[i].game,"input");int same=JS_IsStrictEqual(cx,v,held_view[i])&&JS_IsStrictEqual(cx,k,held_input[i]);JS_FreeValue(cx,k);JS_FreeValue(cx,v);return same&&same_callback(i);}
int mount_count(void){JSValue g=JS_GetGlobalObject(cx),v=JS_GetPropertyStr(cx,g,"starts");int32_t n=-1;JS_ToInt32(cx,&n,v);JS_FreeValue(cx,v);JS_FreeValue(cx,g);return n;}
int binding_revision(void){return revision;}
void binding_gc(void){if(rt)JS_RunGC(rt);}
void binding_close(void){
    if(!cx)return;
    for(int i=0;i<count;i++){JS_FreeValue(cx,held_input[i]);JS_FreeValue(cx,held_view[i]);JS_FreeValue(cx,lanes[i].original_tick);JS_FreeValue(cx,lanes[i].game);}
    JS_FreeValue(cx,factory);JS_FreeValue(cx,baseline);JS_FreeContext(cx);JS_RunGC(rt);JS_FreeRuntime(rt);
    count=0;rt=NULL;cx=NULL;factory=JS_UNDEFINED;baseline=JS_UNDEFINED;revision=1;
}
const char *binding_error(void){return output;}
