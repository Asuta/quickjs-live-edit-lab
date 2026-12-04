// Opt-in trusted, synchronous, single-factory lab. Original game functions have NO wrappers.
#include "../native/host.c"
#include "agent-runner.inc"
#define MAX_FNS 16
#define MAX_REFS 32
#define MAX_LIVE 256
static char labels[16][48]; static JSValue held_view[16],held_input[16];static int revision=1;
static char frame_json[65536];
int binding_open(const char *label){
    if(!cx||strlen(label)>=sizeof labels[0])return -1;int i=open_game(label);if(i<0)return i;
    held_view[i]=JS_GetPropertyStr(cx,lanes[i].game,"view");
    if(JS_VALUE_GET_TAG(lanes[i].original_tick)!=JS_TAG_OBJECT||JS_VALUE_GET_OBJ(lanes[i].original_tick)->class_id!=JS_CLASS_BYTECODE_FUNCTION||JS_VALUE_GET_TAG(held_view[i])!=JS_TAG_OBJECT||JS_VALUE_GET_OBJ(held_view[i])->class_id!=JS_CLASS_BYTECODE_FUNCTION){
        JS_FreeValue(cx,held_view[i]);JS_FreeValue(cx,lanes[i].original_tick);JS_FreeValue(cx,lanes[i].game);count--;snprintf(output,sizeof output,"expected ordinary tick and view functions");return -1;
    }
    held_input[i]=JS_GetPropertyStr(cx,lanes[i].game,"input");
    if(!JS_IsUndefined(held_input[i]) && (JS_VALUE_GET_TAG(held_input[i])!=JS_TAG_OBJECT||JS_VALUE_GET_OBJ(held_input[i])->class_id!=JS_CLASS_BYTECODE_FUNCTION)){
        JS_FreeValue(cx,held_input[i]);JS_FreeValue(cx,held_view[i]);JS_FreeValue(cx,lanes[i].original_tick);JS_FreeValue(cx,lanes[i].game);count--;snprintf(output,sizeof output,"expected an ordinary input callback");return -1;
    }
    snprintf(labels[i],sizeof labels[i],"%s",label);return i;
}
int held_key(int i,const char *key){if(i<0||i>=count||JS_IsUndefined(held_input[i]))return -1;JSValue arg=JS_NewString(cx,key);JSValue r=JS_Call(cx,held_input[i],JS_UNDEFINED,1,&arg);JS_FreeValue(cx,arg);if(JS_IsException(r)){capture_error();return -2;}JS_FreeValue(cx,r);return 0;}
const char *held_snapshot(int i){if(i<0||i>=count)return "null";JSValue r=JS_Call(cx,held_view[i],JS_UNDEFINED,0,NULL);if(JS_IsException(r)){capture_error();return "null";}JSValue j=JS_JSONStringify(cx,r,JS_UNDEFINED,JS_UNDEFINED);size_t n=0;const char *s=JS_ToCStringLen(cx,&n,j);int ok=s&&n<sizeof frame_json;if(ok){memcpy(frame_json,s,n);frame_json[n]=0;}else snprintf(output,sizeof output,"view cannot be encoded within the frame limit");JS_FreeCString(cx,s);JS_FreeValue(cx,j);JS_FreeValue(cx,r);return ok?frame_json:"null";}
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

typedef JSFunctionBytecode BC;
typedef struct { BC *old,*next; int slots[MAX_REFS],old_anchor,needs; } Shape;
typedef struct { JSObject *o; Shape *shape; JSVarRef **fresh, **prior; int owner; JSValue keep; } Live;
static int local(BC *parent,JSAtom name){int pos=-1;if(!parent->vardefs)return -2;for(int i=0;i<parent->arg_count+parent->var_count;i++)if(parent->vardefs[i].var_name==name){if(pos!=-1||i<parent->arg_count)return -2;pos=i-parent->arg_count;}return pos;}
static int unique_direct_let(BC *b,int i){if(i<0)return 0;JSVarDef *v=&b->vardefs[b->arg_count+i];return v->is_lexical&&!v->is_const&&v->var_kind==JS_VAR_NORMAL&&v->is_captured;}
static int same_frame_except(BC *a,BC *b,int extra){
    if(!a->vardefs||!b->vardefs||a->arg_count!=b->arg_count||a->var_count+1!=b->var_count)return 0;
    for(int i=0,j=0;i<a->arg_count+a->var_count;i++,j++){
        if(j==b->arg_count+extra)j++;
        JSVarDef *u=&a->vardefs[i],*v=&b->vardefs[j];
        if(u->var_name!=v->var_name||u->scope_level!=v->scope_level||u->is_const!=v->is_const||u->is_lexical!=v->is_lexical||u->var_kind!=v->var_kind||u->is_captured!=v->is_captured)return 0;
    }return 1;
}
static int sig(BC *a,BC *b){return a->func_name==b->func_name&&a->arg_count==b->arg_count&&a->defined_arg_count==b->defined_arg_count&&a->func_kind==b->func_kind&&a->has_prototype==b->has_prototype&&a->is_strict_mode==b->is_strict_mode&&a->need_home_object==b->need_home_object&&a->has_simple_parameter_list==b->has_simple_parameter_list&&a->is_derived_class_constructor==b->is_derived_class_constructor&&a->new_target_allowed==b->new_target_allowed&&a->super_call_allowed==b->super_call_allowed&&a->super_allowed==b->super_allowed&&a->arguments_allowed==b->arguments_allowed;}
static int identical_cv(JSClosureVar *a,JSClosureVar *b){return a->var_name==b->var_name&&a->closure_type==b->closure_type&&a->is_lexical==b->is_lexical&&a->is_const==b->is_const&&a->var_kind==b->var_kind;}
static int same_outer(BC *a,BC *b){if(!sig(a,b)||a->closure_var_count!=b->closure_var_count)return 0;for(int i=0;i<a->closure_var_count;i++)if(!identical_cv(&a->closure_var[i],&b->closure_var[i])||a->closure_var[i].var_idx!=b->closure_var[i].var_idx)return 0;return 1;}
static int make_shape(Shape *m,BC *a,BC *b,BC *pa,BC *pb,JSAtom want,JSAtom anchor,int new_local){
    if(!sig(a,b)||a->func_kind!=JS_FUNC_NORMAL||!a->has_simple_parameter_list||a->need_home_object||a->closure_var_count>MAX_REFS||b->closure_var_count>MAX_REFS||v82jsc_bytecode_child_count(a)||v82jsc_bytecode_child_count(b))return 0;
    int seen[MAX_REFS]={0};m->old=a;m->next=b;m->old_anchor=-1;
    for(int k=0;k<b->closure_var_count;k++){
        JSClosureVar *v=&b->closure_var[k];if(v->var_name==want){if(m->needs||v->closure_type!=JS_CLOSURE_LOCAL||v->var_idx!=new_local||!v->is_lexical||v->is_const)return 0;m->needs=1;m->slots[k]=-1;continue;}
        int j=0;for(;j<a->closure_var_count;j++)if(identical_cv(&a->closure_var[j],v))break;
        if(j==a->closure_var_count||seen[j]++)return 0;JSClosureVar *old=&a->closure_var[j];
        if(v->closure_type==JS_CLOSURE_LOCAL){int before=local(pa,v->var_name),after=local(pb,v->var_name);if(before!=old->var_idx||after!=v->var_idx||pa->vardefs[pa->arg_count+before].scope_level!=pb->vardefs[pb->arg_count+after].scope_level)return 0;}
        else if(v->var_idx!=old->var_idx)return 0;
        if(v->var_name==anchor&&v->closure_type==JS_CLOSURE_LOCAL)m->old_anchor=j;m->slots[k]=j;
    }
    for(int j=0;j<a->closure_var_count;j++)if(!seen[j])return 0;return 1;
}
static int has_int(JSValueConst v,int32_t *n){if(!JS_IsNumber(v))return 0;double d;if(JS_ToFloat64(cx,&d,v)||!isfinite(d)||d!=trunc(d)||d<INT32_MIN||d>INT32_MAX)return 0;*n=(int32_t)d;return 1;}

// 0 committed; 1 stale; 2 incompatible; 3 ownership; 4 script failure; 5 allocation/compile.
// Direct-body captures shared with a retained tick prove origin even when input doesn't use score.
// Compare the native reference AND the lexical declaration, never current values or callback names.
static int origin(JSObject *o,BC *leaf,BC *parent){
    int owner=-1;
    for(int j=0;j<leaf->closure_var_count;j++){JSClosureVar *cv=&leaf->closure_var[j];
        if(cv->closure_type!=JS_CLOSURE_LOCAL||local(parent,cv->var_name)!=cv->var_idx||parent->vardefs[parent->arg_count+cv->var_idx].scope_level!=1)continue;
        JSVarRef *ref=o->u.func.var_refs[j];if(!ref||!ref->is_detached)continue;
        for(int i=0;i<count;i++){JSObject *t=JS_VALUE_GET_OBJ(lanes[i].original_tick);BC *tb=t->u.func.function_bytecode;
            for(int k=0;k<tb->closure_var_count;k++)if(identical_cv(cv,&tb->closure_var[k])&&cv->var_idx==tb->closure_var[k].var_idx&&t->u.func.var_refs[k]==ref){if(owner!=-1&&owner!=i)return -1;owner=i;}
        }
    }return owner;
}
static int migrate_kind(int expected,const char *source,const char *name,const char *agent,int array){
    if(expected!=revision){snprintf(output,sizeof output,"stale generation %d (live %d)",expected,revision);return 1;}
    if(!count||!cx||rt->current_stack_frame||strlen(source)>65536||strlen(agent)>8192||!strlen(name)||strlen(name)>40){snprintf(output,sizeof output,"not a quiescent, populated supported session");return 2;}
    int rc=2, nf=0,nlive=0; Shape shapes[MAX_FNS]={0};Live live[MAX_LIVE]={0};JSVarRef *anchors[16]={0},*added[16]={0};int use[16]={0};int32_t score[16];
    JSValue newmod=JS_UNDEFINED,newbase=JS_UNDEFINED; JSAtom want=JS_NewAtom(cx,name),anchor=JS_NewAtom(cx,"score"),factory_name=JS_NewAtom(cx,"startGame");char path[64];snprintf(path,sizeof path,"startGame/%s",name);
#define FAIL(code,msg) do{rc=(code);snprintf(output,sizeof output,"%s",(msg));goto done;}while(0)
    if(!want||!anchor||!factory_name)FAIL(5,"cannot allocate binding atoms");
    newmod=JS_Eval(cx,source,strlen(source),"migration-candidate.mjs",JS_EVAL_TYPE_MODULE|JS_EVAL_FLAG_COMPILE_ONLY);if(JS_IsException(newmod)){capture_error();rc=5;goto done;}
    JSModuleDef *md=JS_VALUE_GET_PTR(newmod);if(md->req_module_entries_count||md->export_entries_count!=1||md->star_export_entries_count||md->export_entries[0].export_name!=factory_name)FAIL(2,"only one direct export startGame is supported");
    newbase=JS_DupValue(cx,tree(newmod));BC *a=JS_VALUE_GET_PTR(baseline),*b=JS_VALUE_GET_PTR(newbase);
    if(!same_outer(a,b)||a->byte_code_len!=b->byte_code_len||memcmp(a->byte_code_buf,b->byte_code_buf,a->byte_code_len)||a->cpool_count!=b->cpool_count||v82jsc_bytecode_child_count(a)!=1||v82jsc_bytecode_child_count(b)!=1)FAIL(2,"module structure changed");
    for(int i=0;i<a->cpool_count;i++){int t=JS_VALUE_GET_TAG(a->cpool[i]);if(t!=JS_VALUE_GET_TAG(b->cpool[i])||(t!=JS_TAG_FUNCTION_BYTECODE&&!JS_IsStrictEqual(cx,a->cpool[i],b->cpool[i])))FAIL(2,"module constant changed");}
    BC *pa=v82jsc_bytecode_child_at(a,0),*pb=v82jsc_bytecode_child_at(b,0);
    if(pa->func_name!=factory_name||!same_outer(pa,pb)||pa->func_kind!=JS_FUNC_NORMAL||!pa->has_simple_parameter_list||JS_VALUE_GET_OBJ(factory)->u.func.function_bytecode!=pa)FAIL(2,"factory mismatch");
    int oldscore=local(pa,anchor),newscore=local(pb,anchor),extra=local(pb,want);
    if(local(pa,want)!=-1||!unique_direct_let(pb,extra)||!unique_direct_let(pa,oldscore)||!unique_direct_let(pb,newscore)||pb->vardefs[pb->arg_count+extra].scope_level!=pb->vardefs[pb->arg_count+newscore].scope_level)FAIL(2,"expected a unique new captured let in score's scope");
    if(pb->vardefs[pb->arg_count+extra].scope_level!=1||!same_frame_except(pa,pb,extra))FAIL(2,"not exactly one direct-body declaration inserted into the factory frame");
    nf=v82jsc_bytecode_child_count(pa);if(nf<1||nf>MAX_FNS||nf!=v82jsc_bytecode_child_count(pb))FAIL(2,"direct function set changed");
    for(int i=0;i<nf;i++){BC *u=v82jsc_bytecode_child_at(pa,i),*v=v82jsc_bytecode_child_at(pb,i);for(int j=0;j<i;j++)if(shapes[j].old->func_name==u->func_name)FAIL(2,"ambiguous function name");if(u->func_name==JS_ATOM_NULL||!make_shape(&shapes[i],u,v,pa,pb,want,anchor,extra))FAIL(2,"unsupported function/capture change");}
    // A lane's original tick points into its own exited startGame activation. Never group by score VALUE or by function name.
    for(int i=0;i<count;i++){JSObject *o=JS_VALUE_GET_OBJ(lanes[i].original_tick);for(int f=0;f<nf;f++)if(shapes[f].old==o->u.func.function_bytecode&&shapes[f].old_anchor>=0)anchors[i]=o->u.func.var_refs[shapes[f].old_anchor];if(!anchors[i]||!anchors[i]->is_detached||!has_int(*anchors[i]->pvalue,&score[i]))FAIL(3,"missing detached int32 score anchor");for(int j=0;j<i;j++)if(anchors[j]==anchors[i])FAIL(3,"ambiguous activation anchors");}
    // Inventory before allocation; pin every selected live function, including externally held callbacks.
    struct list_head *el;list_for_each(el,&rt->gc_obj_list){JSGCObjectHeader *h=list_entry(el,JSGCObjectHeader,link);if(h->gc_obj_type!=JS_GC_OBJ_TYPE_JS_OBJECT)continue;JSObject *o=(JSObject*)h;if(!js_class_has_bytecode(o->class_id))continue;
        if(o->u.func.function_bytecode==pa && o!=JS_VALUE_GET_OBJ(factory))FAIL(3,"unregistered factory");
        Shape *m=NULL;for(int f=0;f<nf;f++)if(o->u.func.function_bytecode==shapes[f].old)m=&shapes[f];if(!m)continue;
        int owner=-1;if(m->needs){owner=origin(o,m->old,pa);if(owner<0)FAIL(3,"live callback has no provable owning activation");use[owner]++;}
        if(nlive==MAX_LIVE)FAIL(2,"live closure limit");Live *p=&live[nlive++];p->shape=m;p->owner=owner;p->o=o;p->keep=JS_DupValue(cx,JS_MKPTR(JS_TAG_OBJECT,o));
    }
    for(int i=0;i<count;i++){
        if(!use[i])FAIL(3,"no live consumer for one lane");Initial init;
        if(!stage_value(agent,path,labels[i],score[i],array,&init)){rc=4;goto done;}
        added[i]=js_create_var_ref(cx,true);if(!added[i])FAIL(5,"cannot stage native binding");
        if(init.len<0)added[i]->value=JS_NewInt32(cx,init.data[0]);
        else{JSValue values[INIT_CAP];for(int j=0;j<init.len;j++)values[j]=JS_NewInt32(cx,init.data[j]);
            JSValue arr=JS_NewArrayFrom(cx,init.len,values);if(JS_IsException(arr)){capture_error();rc=5;goto done;}added[i]->value=arr;}
    }
    for(int i=0;i<nlive;i++){Live *p=&live[i];Shape *m=p->shape;int n=m->next->closure_var_count;if(n&&!(p->fresh=js_mallocz(cx,n*sizeof(*p->fresh))))FAIL(5,"cannot stage capture table");for(int j=0;j<n;j++){int idx=m->slots[j];JSVarRef *ref=idx<0?added[p->owner]:p->o->u.func.var_refs[idx];p->fresh[j]=ref;ref->header.ref_count++;}}
    // Commit: no JS call, allocation, GC, or fallible operation in the pointer-swap section.
    for(int i=0;i<nlive;i++){Live *p=&live[i];p->prior=p->o->u.func.var_refs;p->shape->next->header.ref_count++;p->o->u.func.function_bytecode=p->shape->next;p->o->u.func.var_refs=p->fresh;p->fresh=NULL;}
    pb->header.ref_count++;JS_VALUE_GET_OBJ(factory)->u.func.function_bytecode=pb;JSValue prev=baseline;baseline=newbase;newbase=JS_UNDEFINED;revision++;
    for(int i=0;i<nlive;i++){Live *p=&live[i];for(int j=0;j<p->shape->old->closure_var_count;j++)free_var_ref(rt,p->prior[j]);js_free(cx,p->prior);JS_FreeValue(cx,JS_MKPTR(JS_TAG_FUNCTION_BYTECODE,p->shape->old));}
    JS_FreeValue(cx,JS_MKPTR(JS_TAG_FUNCTION_BYTECODE,pa));JS_FreeValue(cx,prev);rc=0;snprintf(output,sizeof output,"committed %s; %d activations; %d held functions",path,count,nlive);
 done:
    for(int i=0;i<nlive;i++){Live *p=&live[i];if(p->fresh){for(int j=0;j<p->shape->next->closure_var_count;j++)free_var_ref(rt,p->fresh[j]);js_free(cx,p->fresh);}JS_FreeValue(cx,p->keep);}
    for(int i=0;i<count;i++)free_var_ref(rt,added[i]);JS_FreeValue(cx,newbase);
    // Compile-only registers a module in ctx->loaded_modules. Drop the private, never executed candidate.
    if(JS_VALUE_GET_TAG(newmod)==JS_TAG_MODULE){JSModuleDef *candidate=JS_VALUE_GET_PTR(newmod);JS_FreeValue(cx,newmod);if(candidate->header.ref_count==1&&!candidate->req_module_entries_count)js_free_module_def(cx,candidate);}else JS_FreeValue(cx,newmod);
    JS_FreeAtom(cx,want);JS_FreeAtom(cx,anchor);JS_FreeAtom(cx,factory_name);return rc;
#undef FAIL
}
int migrate_binding(int e,const char *src,const char *name,const char *script){return migrate_kind(e,src,name,script,0);}
int migrate_array_binding(int e,const char *src,const char *name,const char *script){return migrate_kind(e,src,name,script,1);}
int binding_boot(const char *src){return boot(src);}
const char *binding_error(void){return output;}
