// Bounded, synchronous leaf ownership and old/new lexical signatures.
#define MAX_FNS 16
#define MAX_REFS 32
#define MAX_LIVE 256
typedef JSFunctionBytecode BC;
static int local(BC *parent,JSAtom name){int pos=-1;if(!parent->vardefs)return -2;for(int i=0;i<parent->arg_count+parent->var_count;i++)if(parent->vardefs[i].var_name==name){if(pos!=-1||i<parent->arg_count)return -2;pos=i-parent->arg_count;}return pos;}
static int sig(BC *a,BC *b){return a->func_name==b->func_name&&a->arg_count==b->arg_count&&a->defined_arg_count==b->defined_arg_count&&a->func_kind==b->func_kind&&a->has_prototype==b->has_prototype&&a->is_strict_mode==b->is_strict_mode&&a->need_home_object==b->need_home_object&&a->has_simple_parameter_list==b->has_simple_parameter_list&&a->is_derived_class_constructor==b->is_derived_class_constructor&&a->new_target_allowed==b->new_target_allowed&&a->super_call_allowed==b->super_call_allowed&&a->super_allowed==b->super_allowed&&a->arguments_allowed==b->arguments_allowed;}
static int identical_cv(JSClosureVar *a,JSClosureVar *b){return a->var_name==b->var_name&&a->closure_type==b->closure_type&&a->is_lexical==b->is_lexical&&a->is_const==b->is_const&&a->var_kind==b->var_kind;}
static int same_outer(BC *a,BC *b){if(!sig(a,b)||a->closure_var_count!=b->closure_var_count)return 0;for(int i=0;i<a->closure_var_count;i++)if(!identical_cv(&a->closure_var[i],&b->closure_var[i])||a->closure_var[i].var_idx!=b->closure_var[i].var_idx)return 0;return 1;}
static int has_int(JSValueConst v,int32_t *n){if(!JS_IsNumber(v))return 0;double d;if(JS_ToFloat64(cx,&d,v)||!isfinite(d)||d!=trunc(d)||d<INT32_MIN||d>INT32_MAX)return 0;*n=(int32_t)d;return 1;}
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
