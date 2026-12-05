// A lexical inventory cannot see OP_get_var (or prototype lookups). Prove the
// *final* QuickJS instructions on BOTH sides. This is a small, pure, forward-
// branching expression language, not a deny-list for names such as Date.
// Values reachable through captures are independently checked by data_edge.
enum ProofTag { P_DATA=1, P_PRIMITIVE, P_INDEX, P_HELPER, P_OBJECT, P_ENUM, P_FRESH, P_KNOWN };
#define PROOF_STACK 64
#define PROOF_CODE 8192
typedef struct { uint8_t tag[PROOF_STACK], n, used; } ProofStack;
static bool pdata(int t) { return (t>=P_DATA && t<=P_INDEX) || t>=P_FRESH; }
// Only intern immutable-for-this-proof data identities. The export checks the
// live capture vector; the importer repeats this with the *incoming* vector,
// not the sample's values. No JS conversion or property accessors here.
typedef struct { JSObject *obj[96]; int n; } ProofValues;
static int pvalue(ProofValues *v,JSValue value) {
    if(!JS_IsObject(value)) return P_PRIMITIVE; // bounded data_edge accepted the primitive
    JSObject *o=JS_VALUE_GET_OBJ(value);
    for(int k=0;k<v->n;k++) if(v->obj[k]==o) return P_KNOWN+k;
    if(v->n==96)return P_DATA;
    v->obj[v->n]=o;return P_KNOWN+v->n++;
}
static int pfield(ProofValues *v,int type,JSAtom a) {
    if(type<P_KNOWN) return type==P_PRIMITIVE||type==P_INDEX?P_PRIMITIVE:P_DATA;
    JSObject *o=v->obj[type-P_KNOWN]; JSProperty *p;
    JSShapeProperty *s=find_own_property(&p,o,a);
    if(s) return (s->flags&JS_PROP_TMASK)?P_DATA:pvalue(v,p->u.value);
    if(o->class_id==JS_CLASS_ARRAY && o->fast_array && __JS_AtomIsTaggedInt(a)) {
        uint32_t k=__JS_AtomToUInt32(a);
        if(k<o->u.array.count)return pvalue(v,o->u.array.u.values[k]);
    }
    return P_PRIMITIVE; // absent on checked data + corresponding prototype path => undefined
}
static bool ppush(ProofStack *s,int t) { if(s->n==PROOF_STACK)return false;s->tag[s->n++]=t;return true; }
static int ppop(ProofStack *s) { return s->n?s->tag[--s->n]:0; }
static bool pmerge(ProofStack *to,ProofStack *from) {
    if(!to->used){*to=*from;to->used=1;return true;}
    if(to->n!=from->n)return false;
    for(int i=0;i<to->n;i++) if(to->tag[i]!=from->tag[i]){
        if(!pdata(to->tag[i])||!pdata(from->tag[i]))return false;
        to->tag[i]=to->tag[i]>=P_FRESH || from->tag[i]>=P_FRESH ? P_DATA :
                   to->tag[i]<from->tag[i]?to->tag[i]:from->tag[i];
    }
    return true;
}
static bool own_is(JSValue obj,JSAtom name,JSValue expected) {
    JSProperty *p;JSShapeProperty *s=find_own_property(&p,JS_VALUE_GET_OBJ(obj),name);
    return s && !(s->flags&JS_PROP_TMASK) && JS_IsStrictEqual(cx,p->u.value,expected);
}
// Reads from ordinary data must not fall back to mutable realm state. Look at
// descriptors directly (never invoke a getter). Fast-array and boxed-string
// own indices/length are deterministic; reject inherited numeric indices.
static const int data_protos[]={JS_CLASS_OBJECT,JS_CLASS_ARRAY,JS_CLASS_STRING,JS_CLASS_NUMBER,JS_CLASS_BOOLEAN};
static bool safe_lookup(JSAtom prop, bool indices) {
    JSObject *base=JS_VALUE_GET_OBJ(cx->class_proto[JS_CLASS_OBJECT]);
    for(int i=0;i<5;i++) {
        int cl=data_protos[i]; JSObject *p=JS_VALUE_GET_OBJ(cx->class_proto[cl]);
        if(p->shape->proto!=(i?base:NULL))return false;
        if(indices){
            // Enumeration of ordinary prototype descriptors is explicitly bounded.
            if(p->shape->prop_count>512 || (cl==JS_CLASS_ARRAY && p->fast_array && p->u.array.count))return false;
            for(int k=0;k<p->shape->prop_count;k++)if(__JS_AtomIsTaggedInt(p->shape->prop[k].atom))return false;
        }else{
            if(prop==JS_ATOM_length && (cl==JS_CLASS_ARRAY||cl==JS_CLASS_STRING))continue;
            JSProperty *unused;if(find_own_property(&unused,p,prop))return false;
        }
    }
    return true;
}
static bool view_proof(BC *b,JSValue *captures) {
    ProofValues known={0};
    int len=b->byte_code_len;
    if(len<1 || len>PROOF_CODE || b->stack_size>PROOF_STACK || !safe_lookup(JS_ATOM_toJSON,false))return false;
    // At most one forward pass. Reject loops, dynamic dispatch, coercion of
    // unknown data, writes, this/arguments/eval, foreign globals, and anything
    // not explicitly implemented here. Call-frame locals never hold handles.
    ProofStack *at=js_mallocz(cx,((size_t)len+1)*sizeof(*at)); if(!at)return false;
    at[0].used=1; bool ok=false;
    for(int pc=0;pc<len;){
        uint8_t *p=b->byte_code_buf+pc; int op=*p;
        if(op>=OP_COUNT)goto done;
        int size=short_opcode_info(op).size, next=pc+size;
        if(size<=0||next>len)goto done;
        if(!at[pc].used){ pc=next;continue; } // QuickJS generated immutable code, not supplied bytes
        ProofStack s=at[pc]; int args=0,target=-1,idx=0; bool fall=true;
#define REQUIRE(x) do { if(!(x))goto done; } while(0)
#define PUSH(t) REQUIRE(ppush(&s,t))
#define DATA() REQUIRE(pdata(ppop(&s)))
#define PRIM() do { int tag_=ppop(&s); REQUIRE(tag_==P_PRIMITIVE||tag_==P_INDEX); } while(0)
        switch(op){
        case OP_push_0 ... OP_push_7: PUSH(P_INDEX); break;
        case OP_push_i8: PUSH((int8_t)p[1]>=0?P_INDEX:P_PRIMITIVE);break;
        case OP_push_i16: PUSH(get_i16(p+1)>=0?P_INDEX:P_PRIMITIVE);break;
        case OP_push_i32: PUSH(get_i32(p+1)>=0?P_INDEX:P_PRIMITIVE);break;
        case OP_push_const: case OP_push_const8:{
            uint32_t k=op==OP_push_const?get_u32(p+1):p[1];REQUIRE(k<(uint32_t)b->cpool_count);
            REQUIRE(JS_IsString(b->cpool[k])||JS_IsNumber(b->cpool[k]));PUSH(P_PRIMITIVE);break;}
        case OP_push_atom_value: REQUIRE(JS_AtomGetKind(cx,get_u32(p+1))==JS_ATOM_KIND_STRING); // fall through
        case OP_push_empty_string: case OP_push_minus1: case OP_push_true: case OP_push_false:
        case OP_null: case OP_undefined: PUSH(P_PRIMITIVE);break;
        case OP_object:PUSH(P_FRESH);break;
        case OP_array_from: args=get_u16(p+1);while(args--){DATA();} PUSH(P_DATA);break;
        case OP_define_field: DATA();REQUIRE(ppop(&s)==P_FRESH);PUSH(P_FRESH);break;
        case OP_get_loc0_loc1: PUSH(P_DATA); // fall through
        case OP_get_loc0 ... OP_get_loc3: case OP_get_loc8: case OP_get_loc: case OP_get_loc_check:
        case OP_get_arg0 ... OP_get_arg3: case OP_get_arg:PUSH(P_DATA);break;
        case OP_put_loc0 ... OP_put_loc3:case OP_put_loc8:case OP_put_loc:case OP_put_loc_check:
        case OP_put_loc_check_init: DATA();break;
        case OP_set_loc_uninitialized:case OP_nop:break;
        case OP_set_loc0 ... OP_set_loc3:case OP_set_loc8:case OP_set_loc: REQUIRE(s.n && pdata(s.tag[s.n-1]));break;
        case OP_get_var_ref0 ... OP_get_var_ref3: case OP_get_var_ref:case OP_get_var_ref_check:
            idx=op>=OP_get_var_ref0 && op<=OP_get_var_ref3?op-OP_get_var_ref0:get_u16(p+1);
            REQUIRE(idx<b->closure_var_count);
            PUSH(JS_IsFunction(cx,captures[idx])?P_HELPER:pvalue(&known,captures[idx]));break;
        case OP_get_var:{ // Lookup through the same two objects as JS_GetGlobalVar.
            JSAtom a=get_u32(p+1); JSProperty *unused;
            REQUIRE(atom_is(a,"Object") && !find_own_property(&unused,JS_VALUE_GET_OBJ(cx->global_var_obj),a) &&
                    own_is(cx->global_obj,a,object_intrinsic));PUSH(P_OBJECT);break;}
        case OP_get_field2:{
            REQUIRE(ppop(&s)==P_OBJECT); JSAtom a=get_u32(p+1);bool found=false;
            for(int k=0;k<3;k++) if(atom_is(a,enumerator_names[k]) && own_is(object_intrinsic,a,enumerators[k]))found=true;
            REQUIRE(found);PUSH(P_OBJECT);PUSH(P_ENUM);break;}
        case OP_get_field:case OP_get_length:{
            JSAtom a=op==OP_get_length?JS_ATOM_length:get_u32(p+1);
            int t=ppop(&s); REQUIRE(pdata(t) && safe_lookup(a,__JS_AtomIsTaggedInt(a)));
            PUSH(pfield(&known,t,a));break;}
        case OP_get_array_el: REQUIRE(ppop(&s)==P_INDEX && safe_lookup(JS_ATOM_NULL,true)); DATA();PUSH(P_DATA);break;
        case OP_call_method:case OP_tail_call_method:
            REQUIRE(get_u16(p+1)==1); DATA();REQUIRE(ppop(&s)==P_ENUM && ppop(&s)==P_OBJECT);
            PUSH(P_DATA);fall=op!=OP_tail_call_method;break;
        case OP_call0 ... OP_call3: case OP_call:case OP_tail_call:
            args=(op>=OP_call0 && op<=OP_call3)?op-OP_call0:get_u16(p+1);while(args--){DATA();}
            REQUIRE(ppop(&s)==P_HELPER);PUSH(P_DATA);fall=op!=OP_tail_call;break;
        case OP_dup:REQUIRE(s.n && pdata(s.tag[s.n-1]));{int t=s.tag[s.n-1];PUSH(t);}break;
        case OP_drop:DATA();break;
        case OP_strict_eq:case OP_strict_neq:DATA();DATA();PUSH(P_PRIMITIVE);break;
        case OP_lnot:case OP_typeof:case OP_is_undefined_or_null:case OP_is_undefined:case OP_is_null:
            DATA();PUSH(P_PRIMITIVE);break;
        case OP_add:case OP_sub:case OP_div:case OP_mul:case OP_mod:case OP_lt:case OP_lte:case OP_gt:case OP_gte:
            PRIM();PRIM();PUSH(P_PRIMITIVE);break;
        case OP_neg:case OP_plus: PRIM();PUSH(P_PRIMITIVE);break;
        case OP_if_false8:case OP_if_true8:case OP_if_false:case OP_if_true:
            DATA();target=pc+1+(size==2?(int8_t)p[1]:get_i32(p+1));break;
        case OP_goto8:case OP_goto16:case OP_goto:
            target=pc+1+(size==2?(int8_t)p[1]:size==3?get_i16(p+1):get_i32(p+1));fall=false;break;
        case OP_return:DATA();fall=false;break;
        case OP_return_undef:fall=false;break;
        default:goto done;
        }
        if(target!=-1){ REQUIRE(target>=next && target<len && pmerge(&at[target],&s)); }
        if(fall){ REQUIRE(next<len && pmerge(&at[next],&s)); }
        pc=next;
#undef REQUIRE
#undef PUSH
#undef DATA
#undef PRIM
    }
    ok=true;
done:js_free(cx,at);return ok;
}
