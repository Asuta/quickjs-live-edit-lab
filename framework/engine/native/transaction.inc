// Multi-module catalog and quiescent multi-lane transactions. studio_* names are published ABI.
#ifndef STUDIO_BUILD_LIMIT
#define STUDIO_BUILD_LIMIT 8
#endif
#define BUILDS STUDIO_BUILD_LIMIT
#define LANES 16
#define SLOTS 64
#define LIVE 128

typedef struct {
    JSValue root, make, prototype;
    bool points, has_enemy;
} Build;
typedef struct {
    JSAtom name;
    int type;
    JSVarRef *ref;
    bool owned;
} Slot;
typedef struct {
    Slot slots[SLOTS];
    int n;
    JSValue points, shield;
    JSValue state_root, before_state, staged_state, patch; // pins; never replace the live object's identity
    JSVarRef *state_cell; // borrowed from a pinned old callback
    JSObject *enemy;
    JSShape *shape;
    JSObject *body_root; // identity; independent of QuickJS fast/ordinary element storage
    JSValue *body;
    uint32_t length;
} LanePlan;
typedef struct {
    JSValue handle;
    BC *old, *next;
    int lane;
    JSVarRef **refs;
} Held;
typedef struct {
    int to, n;
    Held f[LIVE];
    LanePlan lanes[LANES];
    int helpers, retired;
} Transaction;
static Build builds[BUILDS];
static int build_count, current = -1;
static Transaction *tx;
static JSValue external_hold;
static int reject(const char *msg) {
    snprintf(output, sizeof output, "%s", msg);
    return -1;
}
static int atom_is(JSAtom a, const char *s) {
    JSAtom b = JS_NewAtom(cx, s);
    int equal = a == b;
    JS_FreeAtom(cx, b);
    return equal;
}
static BC *bytecode(JSValue v) {
    return JS_VALUE_GET_TAG(v) == JS_TAG_OBJECT &&
                   JS_VALUE_GET_OBJ(v)->class_id == JS_CLASS_BYTECODE_FUNCTION
               ? JS_VALUE_GET_OBJ(v)->u.func.function_bytecode
               : NULL;
}
static BC *child(BC *parent, JSAtom name) {
    int n = v82jsc_bytecode_child_count(parent);
    for (int i = 0; i < n; i++) {
        BC *b = v82jsc_bytecode_child_at(parent, i);
        if (b->func_name == name)
            return b;
    }
    return NULL;
}
static int direct_child(BC *parent, BC *b) { return child(parent, b->func_name) == b; }
static bool is_data(JSValue x) {
    return JS_VALUE_GET_TAG(x) == JS_TAG_OBJECT && JS_VALUE_GET_OBJ(x)->class_id == JS_CLASS_OBJECT;
}
static int checked_leaf_set(BC *p) {
    int n = v82jsc_bytecode_child_count(p);
    if (!n || n > 16)
        return 0;
    for (int i = 0; i < n; i++) {
        BC *b = v82jsc_bytecode_child_at(p, i);
        if (!b->func_name || child(p, b->func_name) != b || b->func_kind != JS_FUNC_NORMAL ||
            b->need_home_object || !b->has_simple_parameter_list || b->closure_var_count > MAX_REFS ||
            v82jsc_bytecode_child_count(b))
            return 0;
    }
    return 1;
}
// Pins from the pristine context, before any registered module or factory runs.
static JSValue object_intrinsic, enumerators[3];
static const char *const enumerator_names[]={"keys","values","entries"};
int studio_init(void) {
    if (rt)
        return -1;
    rt = JS_NewRuntime();
    if (!rt)
        return -1;
    JS_SetMemoryLimit(rt, 48 * 1024 * 1024);
    cx = JS_NewContext(rt);
    if (!cx)
        return -1;
    external_hold = JS_UNDEFINED;
    object_intrinsic=JS_GetPropertyStr(cx,cx->global_obj,"Object");
    for(int k=0;k<3;k++) enumerators[k]=JS_GetPropertyStr(cx,object_intrinsic,enumerator_names[k]);
    return 0;
}
// Versioned ES modules must have declarations-only module scope. Only the bundled, reviewed sources are
// registered.
static bool safe_module_envelope(BC *old, BC *next) {
    if (!same_outer(old, next) || old->byte_code_len != next->byte_code_len ||
        memcmp(old->byte_code_buf, next->byte_code_buf, old->byte_code_len) ||
        old->cpool_count != next->cpool_count || v82jsc_bytecode_child_count(next) != 1)
        return false;
    for (int i = 0; i < old->cpool_count; i++) {
        int tag = JS_VALUE_GET_TAG(old->cpool[i]);
        if (tag != JS_VALUE_GET_TAG(next->cpool[i]))
            return false;
        if (tag == JS_TAG_FUNCTION_BYTECODE) {
            BC *b = JS_VALUE_GET_PTR(next->cpool[i]);
            if (!atom_is(b->func_name, "startGame") || !checked_leaf_set(b))
                return false;
        } else if (!JS_IsStrictEqual(cx, old->cpool[i], next->cpool[i]))
            return false;
    }
    return true;
}
int studio_module(const char *filename, const char *source, int game, int points) {
    size_t source_bytes = strlen(source);
    if (!source_fits(source_bytes)) return -1;
    if (!cx || tx || build_count >= BUILDS || strlen(filename) > 128 ||
        (current != -1 && game != 2))
        return reject("catalog limit, busy or unreviewed dependency");
    JSAtom file = JS_NewAtom(cx, filename);
    int duplicate = js_find_loaded_module(cx, file) != NULL;
    JS_FreeAtom(cx, file);
    if (duplicate)
        return reject("duplicate module identity");
    JSValue mod =
        JS_Eval(cx, source, source_bytes, filename, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
    if (JS_IsException(mod)) {
        capture_error();
        return -1;
    }
    JSModuleDef *m = JS_VALUE_GET_PTR(mod);
    JSValue root = JS_DupValue(cx, tree(mod));
    if (current != -1 && !safe_module_envelope(JS_VALUE_GET_PTR(baseline), JS_VALUE_GET_PTR(root))) {
        JS_FreeValue(cx, root);
        JS_FreeValue(cx, mod);
        if (m->header.ref_count == 1)
            js_free_module_def(cx, m);
        return reject("candidate has changed top-level code or unsupported function tree");
    }
    JSValue res = JS_EvalFunction(cx, mod);
    if (JS_IsException(res) || JS_PromiseState(cx, res) != JS_PROMISE_FULFILLED) {
        if (JS_PromiseState(cx, res) == JS_PROMISE_REJECTED)
            JS_Throw(cx, JS_PromiseResult(cx, res));
        capture_error();
        JS_FreeValue(cx, root);
        JS_FreeValue(cx, res);
        return -1;
    }
    JS_FreeValue(cx, res);
    if (!game) {
        JS_FreeValue(cx, root);
        return 0;
    }
    bool plain = current == -1 ? game == 3 : !builds[current].has_enemy;
    JSValue ns = JS_GetModuleNamespace(cx, m), make = JS_GetPropertyStr(cx, ns, "startGame");
    JSValue model = JS_GetPropertyStr(cx, ns, "Enemy");
    JSValue proto = JS_IsUndefined(model) ? JS_UNDEFINED : JS_GetPropertyStr(cx, model, "prototype");
    JS_FreeValue(cx, model);
    JS_FreeValue(cx, ns);
    if (!bytecode(make) || (plain ? !JS_IsUndefined(proto) : !is_data(proto)) || !checked_leaf_set(bytecode(make))) {
        JS_FreeValue(cx, root);
        JS_FreeValue(cx, make);
        JS_FreeValue(cx, proto);
        return reject("unsupported game factory");
    }
    int id = build_count++;
    builds[id] = (Build){root, make, proto, current == -1 ? points != 0 : builds[current].points, !plain};
    return id;
}
int studio_direct_compatible(int target) {
    if(current<0||target<0||target>=build_count)return 0;
    Build *a=&builds[current],*b=&builds[target];
    return a->points==b->points && JS_IsStrictEqual(cx,a->prototype,b->prototype) &&
           v82jsc_bytecode_layout_matches(bytecode(a->make),bytecode(b->make));
}
int studio_start(int v) {
    if (current != -1 || v < 0 || v >= build_count)
        return -1;
    current = v;
    factory = JS_DupValue(cx, builds[v].make);
    baseline = JS_DupValue(cx, builds[v].root);
    return 0;
}
static void drop_transaction(void) {
    if (!tx)
        return;
    for (int i = 0; i < tx->n; i++) {
        Held *h = &tx->f[i];
        if (h->refs) {
            for (int k = 0; k < h->next->closure_var_count; k++)
                free_var_ref(rt, h->refs[k]);
            js_free(cx, h->refs);
        }
        JS_FreeValue(cx, h->handle);
    }
    for (int i = 0; i < count; i++) {
        LanePlan *l = &tx->lanes[i];
        for (int k = 0; k < l->n; k++)
            if (l->slots[k].owned)
                free_var_ref(rt, l->slots[k].ref);
        JS_FreeValue(cx, l->points);
        JS_FreeValue(cx, l->shield);
        JS_FreeValue(cx, l->state_root);
        JS_FreeValue(cx, l->before_state);
        JS_FreeValue(cx, l->staged_state);
        JS_FreeValue(cx, l->patch);
        js_free_shape_null(rt, l->shape);
    }
    js_free(cx, tx);
    tx = NULL;
}
void studio_abort(void) { drop_transaction(); }
static Slot *slot(LanePlan *l, int type, JSAtom name) {
    for (int k = 0; k < l->n; k++)
        if (l->slots[k].name == name && l->slots[k].type == type)
            return &l->slots[k];
    return NULL;
}
static int track_ref(LanePlan *l, int t, JSAtom a, JSVarRef *ref, bool own) {
    Slot *s = slot(l, t, a);
    if (s)
        return s->ref == ref;
    if (l->n == SLOTS || !ref || !ref->is_detached)
        return 0;
    l->slots[l->n++] = (Slot){a, t, ref, own};
    return 1;
}
// Each edge must be a detached cell of the *actual* direct factory declaration,
// containing an actual function from this bytecode tree. Names only verify the
// declaration; they never identify an object, lane, or shadow activation.
typedef struct { JSObject *fn[LIVE]; int lane[LIVE], n; } Ownership;
static bool frame_cell(BC *p, JSClosureVar *v, JSVarRef *r) {
    if (!r || !r->is_detached || !p->vardefs) return false;
    int idx = v->var_idx;
    if (v->closure_type == JS_CLOSURE_ARG)
        return idx < p->arg_count && p->vardefs[idx].var_name == v->var_name;
    if (v->closure_type != JS_CLOSURE_LOCAL || local(p,v->var_name) != idx) return false;
    JSVarDef *d = &p->vardefs[p->arg_count + idx];
    return d->scope_level <= 1 && d->is_captured;
}
static int owner_of(const Ownership *g, JSObject *o) {
    for (int i=0;i<g->n;i++) if (g->fn[i]==o) return g->lane[i];
    return -1;
}
static bool claim(Ownership *g, int lane, BC *p, JSValue value) {
    BC *b = bytecode(value);
    if (!b || !direct_child(p,b)) return false;
    JSObject *o = JS_VALUE_GET_OBJ(value);
    int prior = owner_of(g,o);
    if (prior >= 0) return prior == lane;
    if (g->n == LIVE) return false;
    for (int i=0;i<g->n;i++)
        if (g->lane[i]==lane && g->fn[i]->u.func.function_bytecode==b) return false;
    g->fn[g->n]=o; g->lane[g->n++]=lane;
    for (int k=0;k<b->closure_var_count;k++) {
        JSClosureVar *v=&b->closure_var[k];
        if (v->closure_type!=JS_CLOSURE_LOCAL && v->closure_type!=JS_CLOSURE_ARG) continue;
        JSVarRef *r=o->u.func.var_refs[k];
        if (!frame_cell(p,v,r)) return false;
        JSValue child_value=*r->pvalue;
        if (!JS_IsFunction(cx,child_value)) continue;
        BC *c=bytecode(child_value);
        // Foreign function values remain opaque in legacy code-only Studio edits.
        // They confer no ownership and cannot be projected or used in a state patch.
        if (!c || !direct_child(p,c)) continue;
        if (v->closure_type!=JS_CLOSURE_LOCAL || c!=child(p,v->var_name) ||
            !claim(g,lane,p,child_value)) return false;
    }
    return true;
}
static bool ownership(Ownership *g, BC *p) {
    for (int i=0;i<count;i++)
        if (!claim(g,i,p,lanes[i].original_tick) || !claim(g,i,p,held_view[i]) ||
            (!JS_IsUndefined(held_input[i]) && !claim(g,i,p,held_input[i]))) return false;
    // An externally held leaf need not be reached through a helper-valued cell.
    // Retain Studio's second proof: same detached declaration cell as a held
    // tick (never the same *value*). Once proved, traverse its lexical edges too.
    struct list_head *entry;
    list_for_each(entry,&rt->gc_obj_list) {
        JSGCObjectHeader *hdr=list_entry(entry,JSGCObjectHeader,link);
        if (hdr->gc_obj_type!=JS_GC_OBJ_TYPE_JS_OBJECT) continue;
        JSObject *o=(JSObject*)hdr;
        if (o->class_id!=JS_CLASS_BYTECODE_FUNCTION || !direct_child(p,o->u.func.function_bytecode)) continue;
        int lane=origin(o,o->u.func.function_bytecode,p);
        if (lane>=0 && !claim(g,lane,p,JS_MKPTR(JS_TAG_OBJECT,o))) return false;
    }
    return true;
}
static BC *parent_to(void) { return bytecode(builds[tx->to].make); }
static JSVarRef *resolve(LanePlan *l, JSClosureVar *cv) {
    if (cv->closure_type == JS_CLOSURE_REF || cv->closure_type == JS_CLOSURE_GLOBAL_REF) {
        BC *p = parent_to();
        if (cv->var_idx >= p->closure_var_count)
            return NULL;
        return JS_VALUE_GET_OBJ(builds[tx->to].make)->u.func.var_refs[cv->var_idx];
    }
    Slot *s = slot(l, cv->closure_type, cv->var_name);
    if (!s)
        return NULL;
    BC *before = bytecode(builds[current].make), *after = parent_to();
    if (cv->closure_type == JS_CLOSURE_ARG) {
        if (cv->var_idx >= before->arg_count || cv->var_idx >= after->arg_count ||
            before->vardefs[cv->var_idx].var_name != cv->var_name ||
            after->vardefs[cv->var_idx].var_name != cv->var_name)
            return NULL;
    } else if (cv->closure_type == JS_CLOSURE_LOCAL) {
        int n = local(after, cv->var_name);
        if (n != cv->var_idx)
            return NULL;
        JSVarDef *v = &after->vardefs[after->arg_count + n];
        if (v->scope_level > 1)
            return NULL;
        if (!s->owned) {
            int o = local(before, cv->var_name);
            if (o < 0)
                return NULL;
            JSVarDef *u = &before->vardefs[before->arg_count + o];
            if (u->scope_level != v->scope_level || u->is_const != v->is_const ||
                u->is_lexical != v->is_lexical || u->var_kind != v->var_kind)
                return NULL;
        }
    } else
        return NULL;
    return s->ref;
}
static int inventory(BC *old, BC *next) {
    Ownership g = {0};
    if (!ownership(&g,old)) return reject("conflicting or unsupported retained lexical graph");
    struct list_head *el;
    list_for_each(el, &rt->gc_obj_list) {
        JSGCObjectHeader *h = list_entry(el, JSGCObjectHeader, link);
        if (h->gc_obj_type != JS_GC_OBJ_TYPE_JS_OBJECT)
            continue;
        JSObject *o = (JSObject *)h;
        if (o->class_id != JS_CLASS_BYTECODE_FUNCTION)
            continue;
        BC *b = o->u.func.function_bytecode;
        if (!direct_child(old, b))
            continue;
        int id = owner_of(&g, o);
        if (id < 0) {
            const char *name=JS_AtomToCString(cx,b->func_name);
            snprintf(output,sizeof output,"unknown live callback ownership: %.120s",name?name:"?");
            JS_FreeCString(cx,name); return -1;
        }
        if (tx->n >= LIVE) return reject("live callback inventory limit");
        BC *n = child(next, b->func_name);
        if (n && !sig(b, n))
            return reject("live function signature changed");
        Held *f = &tx->f[tx->n++];
        *f = (Held){JS_DupValue(cx, JS_MKPTR(JS_TAG_OBJECT, o)), b, n, id, NULL};
        for (int j = 0; j < b->closure_var_count; j++) {
            JSClosureVar *v = &b->closure_var[j];
            if (v->closure_type != JS_CLOSURE_LOCAL && v->closure_type != JS_CLOSURE_ARG)
                continue;
            if (!track_ref(&tx->lanes[id], v->closure_type, v->var_name, o->u.func.var_refs[j], false))
                return reject("ambiguous activation binding");
        }
    }
    for (int i=0;i<count;i++) for (int j=0;j<i;j++)
        for (int a=0;a<tx->lanes[i].n;a++) for (int b=0;b<tx->lanes[j].n;b++)
            if (tx->lanes[i].slots[a].ref==tx->lanes[j].slots[b].ref)
                return reject("cross-lane lexical cell");
    for (int i = 0; i < tx->n; i++)
        if (!tx->f[i].next) {
            Held *f = &tx->f[i];
            LanePlan *l = &tx->lanes[f->lane];
            int expected = 1; // transaction pin + counted unique private cells
            for (int j = 0; j < l->n; j++)
                if (JS_IsStrictEqual(cx, *l->slots[j].ref->pvalue, f->handle))
                    expected++;
            if (JS_VALUE_GET_OBJ(f->handle)->header.ref_count != expected)
                return reject("removed helper still held outside its private bindings");
            tx->retired++;
        }
    return 0;
}
static int alloc_slot(LanePlan *l, JSAtom name, JSValue v) {
    if (slot(l, JS_CLOSURE_LOCAL, name)) return 0;
    JSVarRef *r = js_create_var_ref(cx, true);
    if (!r)
        return 0;
    r->value = JS_DupValue(cx, v);
    if (track_ref(l, JS_CLOSURE_LOCAL, name, r, true))
        return 1;
    free_var_ref(rt, r);
    return 0;
}
// Use QuickJS's own closure constructor with resolved detached cells. This frame is never executed.
static int instantiate_helper(LanePlan *l, BC *parent, BC *b) {
    if (parent->var_ref_count > 128 || parent->var_count > 128 || parent->arg_count > 8)
        return reject("factory frame limit");
    JSVarRef *slots[128] = {0};
    JSValue vars[128] = {0}, args[8] = {0};
    JSStackFrame sf = {0};
    sf.cur_func = builds[tx->to].make;
    sf.var_buf = vars;
    sf.arg_buf = args;
    sf.var_refs = slots;
    for (int j = 0; j < b->closure_var_count; j++) {
        JSClosureVar *cv = &b->closure_var[j];
        JSVarRef *r = resolve(l, cv);
        if (!r)
            return reject("new helper lacks proven capture");
        if (cv->closure_type == JS_CLOSURE_LOCAL || cv->closure_type == JS_CLOSURE_ARG) {
            int off = (cv->closure_type == JS_CLOSURE_ARG ? 0 : parent->arg_count) + cv->var_idx;
            JSVarDef *v = &parent->vardefs[off];
            if (!v->is_captured || v->var_ref_idx >= 128)
                return reject("unsupported helper frame");
            slots[v->var_ref_idx] = r;
        }
    }
    b->header.ref_count++;
    JSValue fn = js_closure(cx, JS_MKPTR(JS_TAG_FUNCTION_BYTECODE, b),
                            JS_VALUE_GET_OBJ(builds[tx->to].make)->u.func.var_refs, &sf);
    if (JS_IsException(fn)) {
        capture_error();
        return -1;
    }
    slot(l, JS_CLOSURE_LOCAL, b->func_name)->ref->value = fn;
    tx->helpers++;
    return 0;
}
static int integer_prop(JSValue o, const char *name, int *v) {
    JSValue p = JS_GetPropertyStr(cx, o, name);
    int32_t n;
    int ok = copy_i32(cx, p, &n);
    JS_FreeValue(cx, p);
    if (ok)
        *v = n;
    return ok;
}
static JSValue initial_body[LANES], initial_enemy[LANES];
// Recognize only graphs for which QuickJS's reference serializer is lossless.
// Count edges once per source object/cell; an extra reference to ANY node in
// a patchable lane indicates another owner (global, other lane, escaped alias).
#define DATA_NODES 2048
#define DATA_EDGES 32768
typedef struct { JSObject *obj[DATA_NODES]; int incoming[DATA_NODES], n, edges; } DataGraph;
static bool plain_data(JSValue v) {
    if (!is_data(v)) return false;
    JSObject *o=JS_VALUE_GET_OBJ(v);
    return !o->is_exotic && o->extensible && !o->is_prototype &&
           o->shape->proto==JS_VALUE_GET_OBJ(cx->class_proto[JS_CLASS_OBJECT]);
}
static bool data_edge(DataGraph *g, JSValue v, int depth, JSObject *world, int lane) {
    if (++g->edges>DATA_EDGES || depth>64) return false;
    if (!JS_IsObject(v)) return JS_IsString(v)||JS_IsBool(v)||JS_IsNumber(v)||JS_IsNull(v)||JS_IsUndefined(v);
    JSObject *o=JS_VALUE_GET_OBJ(v);
    for (int i=0;i<g->n;i++) if (g->obj[i]==o) { g->incoming[i]++; return true; }
    if (g->n==DATA_NODES) return false;
    g->obj[g->n]=o; g->incoming[g->n++]=1;
    bool array=o->class_id==JS_CLASS_ARRAY;
    int length=0, indices=0;
    if (array) {
        if (!o->extensible || o->is_prototype || o->shape->proto!=JS_VALUE_GET_OBJ(cx->class_proto[JS_CLASS_ARRAY]) ||
            o->shape->prop_count<1 || o->shape->prop[0].atom!=JS_ATOM_length ||
            o->shape->prop[0].flags!=(JS_PROP_LENGTH|JS_PROP_WRITABLE) ||
            !has_int(o->prop[0].u.value,&length) || length<0 || length>DATA_EDGES) return false;
        if (o->fast_array) {
            if ((uint32_t)length!=o->u.array.count) return false;
            for (int k=0;k<length;k++) if (!data_edge(g,o->u.array.u.values[k],depth+1,world,lane)) return false;
        }
    } else if (!plain_data(v)) return false;
    for (int k=array?1:0;k<o->shape->prop_count;k++) {
        JSShapeProperty p=o->shape->prop[k]; if (!p.atom) continue;
        if (p.flags!=JS_PROP_C_W_E || JS_AtomGetKind(cx,p.atom)!=JS_ATOM_KIND_STRING) return false;
        if (array) {
            if (o->fast_array || !__JS_AtomIsTaggedInt(p.atom) || __JS_AtomToUInt32(p.atom)>=(uint32_t)length) return false;
            indices++;
        }
        JSValue childval=o->prop[k].u.value;
        if (o==world && ((atom_is(p.atom,"view") && JS_IsStrictEqual(cx,childval,held_view[lane])) ||
                         (atom_is(p.atom,"input") && JS_IsStrictEqual(cx,childval,held_input[lane])) ||
                         (atom_is(p.atom,"tick") && JS_IsStrictEqual(cx,childval,lanes[lane].original_tick)))) continue;
        if (!data_edge(g,childval,depth+1,world,lane)) return false;
    }
    return !array || o->fast_array || indices==length;
}
static bool private_lane(int id) {
    DataGraph g={0}; LanePlan *l=&tx->lanes[id]; JSValue world=lanes[id].game;
    if (!plain_data(world)) return false;
    JSObject *w=JS_VALUE_GET_OBJ(world);
    if (!data_edge(&g,world,0,w,id) || !data_edge(&g,initial_body[id],0,w,id)) return false;
    for (int k=0;k<l->n;k++) {
        JSValue v=*l->slots[k].ref->pvalue;
        if (bytecode(v)) {
            bool known=false;
            for (int i=0;i<tx->n;i++) if (tx->f[i].lane==id && JS_IsStrictEqual(cx,tx->f[i].handle,v)) known=true;
            if (!known && !(l->slots[k].owned && child(parent_to(),l->slots[k].name)==bytecode(v))) return false;
        } else if (!data_edge(&g,v,0,w,id)) return false;
    }
    // Include the native pins and detached staging copies on the commit recheck.
    if (!data_edge(&g,l->state_root,0,w,id) || !data_edge(&g,l->before_state,0,w,id) ||
        !data_edge(&g,l->staged_state,0,w,id)) return false;
    for (int i=0;i<g.n;i++) if (g.obj[i]->header.ref_count!=g.incoming[i]) return false;
    return true;
}
static bool patch_key(JSAtom a) {
    if (!a || JS_AtomGetKind(cx,a)!=JS_ATOM_KIND_STRING || atom_is(a,"__proto__") ||
        atom_is(a,"prototype") || atom_is(a,"constructor")) return false;
    JSObject *p=JS_VALUE_GET_OBJ(cx->class_proto[JS_CLASS_OBJECT]);
    JSProperty *pr;
    if (p->shape->proto || find_own_property(&pr,p,a)) return false;
    size_t n=0; const char *s=JS_AtomToCStringLen(cx,&n,a);
    bool ok=s && n && n<=64;
    for (size_t i=0;ok && i<n;i++) ok=(s[i]>='A'&&s[i]<='Z')||(s[i]>='a'&&s[i]<='z')||
        s[i]=='_'||s[i]=='$'||(i && s[i]>='0'&&s[i]<='9');
    JS_FreeCString(cx,s); return ok;
}
static bool patch_scalar(JSValue v) {
    if (JS_IsString(v)) {
        size_t n=0; const char *s=JS_ToCStringLen(cx,&n,v); bool ok=s && n<=1024;
        JS_FreeCString(cx,s); return ok;
    }
    double d;
    return JS_IsNull(v) || JS_IsBool(v) || (JS_IsNumber(v) && JS_ToFloat64(cx,&d,v)==0 && isfinite(d));
}
static int copy_props(JSValue dest, JSObject *source) {
    for (int k=0;k<source->shape->prop_count;k++) {
        JSShapeProperty p=source->shape->prop[k]; if (!p.atom) continue;
        if (p.flags!=JS_PROP_C_W_E || JS_DefinePropertyValue(cx,dest,p.atom,
                JS_DupValue(cx,source->prop[k].u.value),JS_PROP_C_W_E)<0) return -1;
    }
    return 0;
}
static Slot *state_slot(LanePlan *l) {
    JSAtom a=JS_NewAtom(cx,"state"); Slot *s=slot(l,JS_CLOSURE_LOCAL,a); JS_FreeAtom(cx,a); return s;
}
static int stage_state(int id, JSValue row) {
    LanePlan *l=&tx->lanes[id];
    if (!plain_data(row)) return reject("lane plan must be a plain object");
    JSProperty *r; JSAtom key=JS_NewAtom(cx,"statePatch");
    if (!key) return reject("cannot allocate statePatch atom");
    JSShapeProperty *rp=find_own_property(&r,JS_VALUE_GET_OBJ(row),key); JS_FreeAtom(cx,key);
    if (!rp) return 0;
    if (rp->flags!=JS_PROP_C_W_E || !plain_data(r->u.value)) return reject("statePatch must be a plain object");
    JSObject *patch=JS_VALUE_GET_OBJ(r->u.value);
    if (!patch->shape->prop_count) return 0;
    if (patch->shape->prop_count>16) return reject("statePatch exceeds 16 fields");
    Slot *s=state_slot(l);
    int after=s?local(parent_to(),s->name):-1;
    if (!s || after<0 || !parent_to()->vardefs[parent_to()->arg_count+after].is_captured ||
        !plain_data(*s->ref->pvalue)) return reject("no proven plain local state");
    if (!private_lane(id)) return reject("state graph is shared, special, or outside the proven lane");
    JSObject *old=JS_VALUE_GET_OBJ(*s->ref->pvalue);
    for (int k=0;k<patch->shape->prop_count;k++) {
        JSShapeProperty p=patch->shape->prop[k]; JSProperty *pr;
        if (p.flags!=JS_PROP_C_W_E || !patch_key(p.atom) || !patch_scalar(patch->prop[k].u.value))
            return reject("invalid statePatch key or scalar");
        if (find_own_property(&pr,old,p.atom) && !patch_scalar(pr->u.value))
            return reject("statePatch may not replace a nonscalar field");
    }
    l->patch=JS_DupValue(cx,r->u.value);
    l->state_cell=s->ref;
    l->state_root=JS_DupValue(cx,*s->ref->pvalue);
    l->before_state=JS_NewObject(cx); l->staged_state=JS_NewObject(cx);
    if (JS_IsException(l->before_state) || JS_IsException(l->staged_state) ||
        copy_props(l->before_state,old)<0 || copy_props(l->staged_state,old)<0 ||
        copy_props(l->staged_state,patch)<0) return reject("statePatch allocation");
    return 0;
}
static bool unchanged_state(int id) {
    LanePlan *l=&tx->lanes[id]; if (JS_IsUndefined(l->state_root)) return true;
    if (!JS_IsStrictEqual(cx,*l->state_cell->pvalue,l->state_root) || !private_lane(id)) return false;
    JSObject *old=JS_VALUE_GET_OBJ(l->state_root), *before=JS_VALUE_GET_OBJ(l->before_state);
    if (old->shape->prop_count-old->shape->deleted_prop_count!=before->shape->prop_count) return false;
    int j=0;
    for (int k=0;k<old->shape->prop_count;k++) {
        JSAtom a=old->shape->prop[k].atom; if (!a) continue;
        if (a!=before->shape->prop[j].atom || !js_same_value(cx,old->prop[k].u.value,before->prop[j++].u.value)) return false;
    }
    return true;
}
#include "../adapters/shared-graph.inc"
static int stage_lane(int i, BC *old, BC *next) {
    LanePlan *l = &tx->lanes[i];
    int n = v82jsc_bytecode_child_count(next);
    if (stage_shield(l,old,next)<0) return -1;
    for (int j = 0; j < n; j++) {
        BC *b = v82jsc_bytecode_child_at(next, j);
        if (!child(old, b->func_name) && !alloc_slot(l, b->func_name, JS_UNDEFINED))
            return reject("helper cell allocation");
    }
    for (int j = 0; j < n; j++) {
        BC *b = v82jsc_bytecode_child_at(next, j);
        if (!child(old, b->func_name) && instantiate_helper(l, next, b) < 0)
            return -1;
    }
    return 0;
}
int studio_prepare(int expected, int to, const char *json) {
    if (tx || !count || expected != revision || to < 0 || to >= build_count || to == current ||
        rt->current_stack_frame)
        return reject("stale, busy, or invalid build");
    if (strlen(json) > 65536)
        return reject("plan too large");
    JSValue rows = JS_ParseJSON(cx, json, strlen(json), "agent-plan");
    if (JS_IsException(rows)) {
        capture_error();
        return -1;
    }
    JSValue *items;
    uint32_t n;
    if (!js_get_fast_array(cx, rows, &items, &n) || n != (uint32_t)count) {
        JS_FreeValue(cx, rows);
        return reject("lane plan count mismatch");
    }
    tx = js_mallocz(cx, sizeof(*tx));
    if (!tx) {
        JS_FreeValue(cx, rows);
        return reject("allocation");
    }
    tx->to = to;
    for (int i = 0; i < count; i++) {
        tx->lanes[i].points = JS_UNDEFINED;
        tx->lanes[i].shield = JS_UNDEFINED;
        tx->lanes[i].state_root=tx->lanes[i].before_state=JS_UNDEFINED;
        tx->lanes[i].staged_state=tx->lanes[i].patch=JS_UNDEFINED;
    }
    BC *old = bytecode(builds[current].make), *next = bytecode(builds[to].make);
    int ok = inventory(old, next);
    for (int i = 0; ok == 0 && i < count; i++) {
        ok = stage_state(i, items[i]);
        if (ok == 0) ok = stage_graph(i, items[i]);
        if (ok == 0)
            ok = stage_lane(i, old, next);
    }
    for (int i = 0; ok == 0 && i < tx->n; i++) {
        Held *h = &tx->f[i];
        if (!h->next)
            continue;
        int size = h->next->closure_var_count;
        if (size && !(h->refs = js_mallocz(cx, size * sizeof(*h->refs)))) {
            ok = reject("capture allocation");
            break;
        }
        for (int j = 0; j < size; j++) {
            JSVarRef *r = resolve(&tx->lanes[h->lane], &h->next->closure_var[j]);
            if (!r) {
                ok = reject("unavailable original binding");
                break;
            }
            r->header.ref_count++;
            h->refs[j] = r;
        }
    }
    JS_FreeValue(cx, rows);
    if (ok < 0) {
        drop_transaction();
        return -1;
    }
    snprintf(output, sizeof output, "%d live functions inspected, %d helpers staged, %d removed", tx->n,
             tx->helpers, tx->retired);
    return 0;
}
int studio_commit(int expected) {
    if (!tx || revision != expected)
        return reject("no matching transaction");
    int to = tx->to;
    for (int i=0;i<count;i++)
        if (!unchanged_state(i)) return reject("state changed or escaped since preparation");
    for (int i = 0; i < count; i++) {
        LanePlan *l = &tx->lanes[i];
        if (!JS_IsUndefined(l->staged_state)) {
            JSObject *root=JS_VALUE_GET_OBJ(l->state_root), *image=JS_VALUE_GET_OBJ(l->staged_state);
            JSShape *sh=root->shape; root->shape=image->shape; image->shape=sh;
            JSProperty *props=root->prop; root->prop=image->prop; image->prop=props;
        }
        commit_graph_adapter(l);
    }
    for (int i = 0; i < tx->n; i++) {
        Held *h = &tx->f[i];
        if (!h->next)
            continue;
        JSObject *o = JS_VALUE_GET_OBJ(h->handle);
        JSVarRef **prior = o->u.func.var_refs;
        h->next->header.ref_count++;
        o->u.func.function_bytecode = h->next;
        o->u.func.var_refs = h->refs;
        h->refs = NULL;
        for (int j = 0; j < h->old->closure_var_count; j++)
            free_var_ref(rt, prior[j]);
        js_free(cx, prior);
        JS_FreeValue(cx, JS_MKPTR(JS_TAG_FUNCTION_BYTECODE, h->old));
    }
    JS_FreeValue(cx, factory);
    JS_FreeValue(cx, baseline);
    factory = JS_DupValue(cx, builds[to].make);
    baseline = JS_DupValue(cx, builds[to].root);
    current = to;
    revision++;
    drop_transaction();
    return 0;
}
int studio_open(const char *label) {
    if (tx || current < 0)
        return reject("cannot mount now");
    int i = open_held(label);
    if (i >= 0) {
        initial_body[i] = JS_GetPropertyStr(cx, lanes[i].game, "body");
        initial_enemy[i] = JS_GetPropertyStr(cx, lanes[i].game, "enemy");
    }
    return i;
}
int binding_open(const char *label) { return studio_open(label); } // ABI alias: record the same root pins.
int studio_root_identity(int i) {
    if (i < 0 || i >= count)
        return 0;
    JSValue b = JS_GetPropertyStr(cx, lanes[i].game, "body"),
            a = JS_GetPropertyStr(cx, lanes[i].game, "collisionBody"),
            e = JS_GetPropertyStr(cx, lanes[i].game, "enemy");
    int ok = JS_IsStrictEqual(cx, initial_body[i], b) && JS_IsStrictEqual(cx, b, a) &&
             JS_IsStrictEqual(cx, e, initial_enemy[i]);
    JS_FreeValue(cx, b);
    JS_FreeValue(cx, a);
    JS_FreeValue(cx, e);
    return ok;
}
const char *studio_functions(void) {
    if (current < 0)
        return "[]";
    struct Entry {
        JSAtom name;
        int owner;
    };
    struct Entry entries[LIVE];
    int n = 0;
    BC *parent = bytecode(builds[current].make);
    Ownership g={0};
    bool proven=ownership(&g,parent);
    struct list_head *node;
    list_for_each(node, &rt->gc_obj_list) {
        JSGCObjectHeader *h = list_entry(node, JSGCObjectHeader, link);
        if (h->gc_obj_type != JS_GC_OBJ_TYPE_JS_OBJECT)
            continue;
        JSObject *o = (JSObject *)h;
        if (o->class_id != JS_CLASS_BYTECODE_FUNCTION)
            continue;
        BC *b = o->u.func.function_bytecode;
        if (!b || !direct_child(parent, b))
            continue;
        if (n == LIVE)
            return "null";
        entries[n++] = (struct Entry){b->func_name, proven ? owner_of(&g,o) : -1};
    }
    JSValue rows = JS_NewArray(cx);
    for (int i = 0; i < n; i++) {
        JSValue row = JS_NewObject(cx);
        JS_SetPropertyStr(cx, row, "function", JS_AtomToString(cx, entries[i].name));
        int id = entries[i].owner;
        JS_SetPropertyStr(cx, row, "owner", id < 0 ? JS_NULL : JS_NewString(cx, labels[id]));
        JS_SetPropertyUint32(cx, rows, i, row);
    }
    JSValue json = JS_JSONStringify(cx, rows, JS_UNDEFINED, JS_UNDEFINED);
    const char *str = JS_ToCString(cx, json);
    snprintf(frame_json, sizeof frame_json, "%s", str ? str : "null");
    JS_FreeCString(cx, str);
    JS_FreeValue(cx, json);
    JS_FreeValue(cx, rows);
    return frame_json;
}
int studio_spawns(void) {
    JSValue g = JS_GetGlobalObject(cx);
    int n = -1;
    integer_prop(g, "spawns", &n);
    JS_FreeValue(cx, g);
    return n;
}
void studio_close(void) {
    studio_abort();
    for (int i = 0; i < count; i++) {
        JS_FreeValue(cx, initial_body[i]);
        JS_FreeValue(cx, initial_enemy[i]);
    }
    JS_FreeValue(cx, external_hold);
    for (int i = 0; i < build_count; i++) {
        JS_FreeValue(cx, builds[i].make);
        JS_FreeValue(cx, builds[i].root);
        JS_FreeValue(cx, builds[i].prototype);
    }
    build_count = 0;
    current = -1;
    for(int k=0;k<3;k++) JS_FreeValue(cx,enumerators[k]);
    JS_FreeValue(cx,object_intrinsic);
    binding_close();
}
