// Trusted local development experiment; no dynamically downloaded modules. Reuses held JSValue handles.
#include "../bindings/engine.c"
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
    if (!cx || tx || build_count >= BUILDS || strlen(source) > 65536 || strlen(filename) > 128 ||
        (current != -1 && game != 2))
        return reject("catalog limit, busy or unreviewed dependency");
    JSAtom file = JS_NewAtom(cx, filename);
    int duplicate = js_find_loaded_module(cx, file) != NULL;
    JS_FreeAtom(cx, file);
    if (duplicate)
        return reject("duplicate module identity");
    JSValue mod =
        JS_Eval(cx, source, strlen(source), filename, JS_EVAL_TYPE_MODULE | JS_EVAL_FLAG_COMPILE_ONLY);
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
static int identity_lane(JSObject *o, BC *b, BC *parent) {
    for (int i = 0; i < count; i++)
        if (o == JS_VALUE_GET_OBJ(lanes[i].original_tick) || o == JS_VALUE_GET_OBJ(held_view[i]) ||
            o == JS_VALUE_GET_OBJ(held_input[i]))
            return i;
    return origin(o, b, parent);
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
        int id = identity_lane(o, b, old);
        if (id < 0 || tx->n >= LIVE)
            return reject("unknown live callback ownership or inventory limit");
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
int studio_root_identity(int i);
static int stage_graph(int i, JSValue row) {
    LanePlan *l = &tx->lanes[i];
    JSValue world = lanes[i].game, body = JS_GetPropertyStr(cx, world, "body"),
            alias = JS_GetPropertyStr(cx, world, "collisionBody"),
            enemy = JS_GetPropertyStr(cx, world, "enemy");
    bool has_enemy = builds[current].has_enemy;
    bool changes_layout = builds[current].points != builds[tx->to].points;
    bool valid = JS_IsStrictEqual(cx, body, alias) && JS_VALUE_GET_TAG(body) == JS_TAG_OBJECT &&
                 JS_VALUE_GET_OBJ(body)->class_id == JS_CLASS_ARRAY && (has_enemy ? is_data(enemy) : JS_IsUndefined(enemy));
    if (valid) {
        l->body_root = JS_VALUE_GET_OBJ(body);
        if (!js_get_fast_array(cx, body, &l->body, &l->length)) {
            // A restart's splice can switch an ordinary Array to property-backed storage.
            // A code-only edit never reads/writes its elements. Representation transforms still need fast slots.
            int length = 0;
            valid = !changes_layout && integer_prop(body, "length", &length) && length > 0;
            l->length = valid ? (uint32_t)length : 0;
        }
        valid = valid && l->length > 0 && l->length <= (has_enemy ? 64 : 4096);
    }
    l->enemy = valid && has_enemy ? JS_VALUE_GET_OBJ(enemy) : NULL;
    if (valid && has_enemy && l->enemy->shape->proto != JS_VALUE_GET_OBJ(builds[current].prototype))
        valid = false;
    JS_FreeValue(cx, body);
    JS_FreeValue(cx, alias);
    JS_FreeValue(cx, enemy);
    if (!valid)
        return reject("old shared array/prototype identity mismatch");
    l->points = JS_GetPropertyStr(cx, row, "points");
    l->shield = JS_GetPropertyStr(cx, row, "shield");
    JSAtom piles_name = JS_NewAtom(cx, "droppings");
    bool adds_piles =
        local(bytecode(builds[current].make), piles_name) == -1 && local(parent_to(), piles_name) >= 0;
    JS_FreeAtom(cx, piles_name);
    if (!studio_root_identity(i))
        return reject("original graph roots lost");
    for (int j = 0; j < i; j++)
        if (tx->lanes[j].body_root == l->body_root || (has_enemy && tx->lanes[j].enemy == l->enemy))
            return reject("cross-lane shared root needs a distinct graph plan");
    if (adds_piles) {
        JSValue piles = JS_GetPropertyStr(cx, row, "piles");
        JSValue *v;
        uint32_t n;
        int ok = js_get_fast_array(cx, piles, &v, &n) && n <= 1024;
        for (uint32_t k = 0; ok && k < n; k++) {
            int32_t cell;
            ok = copy_i32(cx, v[k], &cell) && cell >= 0 && cell < 64;
        }
        JSAtom key = JS_NewAtom(cx, "droppings");
        if (ok)
            ok = alloc_slot(l, key, piles);
        JS_FreeAtom(cx, key);
        JS_FreeValue(cx, piles);
        if (!ok)
            return reject("invalid new droppings binding");
    }
    if (changes_layout == JS_IsNull(l->points))
        return reject("coordinate transform must match declared body format transition");
    if (!JS_IsNull(l->points)) {
        JSValue *points;
        uint32_t n;
        if (!js_get_fast_array(cx, l->points, &points, &n) || n != l->length)
            return reject("graph transform must preserve all cells");
        for (uint32_t j = 0; j < n; j++) {
            int x, y, old;
            if (!copy_i32(cx, l->body[j], &old) || !is_data(points[j]) ||
                !integer_prop(points[j], "x", &x) || !integer_prop(points[j], "y", &y) || x < 0 || x >= 8 ||
                y < 0 || y >= 8 || y * 8 + x != old)
                return reject("coordinate preservation failed");
        }
    }
    if (has_enemy && !JS_IsStrictEqual(cx, builds[current].prototype, builds[tx->to].prototype)) {
        JSObject *prototype = JS_VALUE_GET_OBJ(builds[current].prototype);
        for (uint32_t k = 0; k < prototype->shape->prop_count; k++) {
            JSShapeProperty *property = &prototype->shape->prop[k];
            if (!property->atom || property->atom == JS_ATOM_constructor) continue;
            if ((property->flags & JS_PROP_TMASK) != JS_PROP_NORMAL)
                return reject("unsupported class accessor or special property");
            JSValue method = prototype->prop[k].u.value;
            if (!bytecode(method) || JS_VALUE_GET_OBJ(method)->header.ref_count != 1)
                return reject("old class method is externally held or cannot be proven private to the prototype");
        }
        if (!l->enemy->extensible || l->enemy->is_prototype)
            return reject("cannot migrate old class instance");
        l->shape = js_clone_shape(cx, l->enemy->shape);
        if (!l->shape)
            return reject("class shape allocation");
        JS_FreeValue(cx, JS_MKPTR(JS_TAG_OBJECT, l->shape->proto));
        l->shape->proto = JS_VALUE_GET_OBJ(JS_DupValue(cx, builds[tx->to].prototype));
    }
    return 0;
}
static int stage_lane(int i, BC *old, BC *next) {
    LanePlan *l = &tx->lanes[i];
    int n = v82jsc_bytecode_child_count(next);
    JSAtom shield = JS_NewAtom(cx, "shield");
    if (local(old, shield) < 0 && local(next, shield) >= 0) {
        int hp;
        if (!is_data(l->shield) || !integer_prop(l->shield, "hp", &hp) || hp < 0 ||
            !alloc_slot(l, shield, l->shield)) {
            JS_FreeAtom(cx, shield);
            return reject("missing or invalid one-time shield initialization");
        }
    } else if (!JS_IsNull(l->shield)) {
        JS_FreeAtom(cx, shield);
        return reject("repeated initialization");
    }
    JS_FreeAtom(cx, shield);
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
    }
    BC *old = bytecode(builds[current].make), *next = bytecode(builds[to].make);
    int ok = inventory(old, next);
    for (int i = 0; ok == 0 && i < count; i++) {
        ok = stage_graph(i, items[i]);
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
    for (int i = 0; i < count; i++) {
        LanePlan *l = &tx->lanes[i];
        if (!JS_IsNull(l->points)) {
            JSValue *v = JS_VALUE_GET_OBJ(l->points)->u.array.u.values;
            for (uint32_t j = 0; j < l->length; j++) {
                JSValue t = l->body[j];
                l->body[j] = v[j];
                v[j] = t;
            }
        }
        if (l->shape) {
            JSShape *t = l->enemy->shape;
            l->enemy->shape = l->shape;
            l->shape = t;
            l->enemy->shape->proto->is_prototype = true;
        }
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
int studio_pin_helper(int pin) {
    JS_FreeValue(cx, external_hold);
    external_hold = JS_UNDEFINED;
    if (!pin)
        return 0;
    if (pin == 2) {
        external_hold = JS_GetPropertyStr(cx, builds[current].prototype, "tag");
        return bytecode(external_hold) ? 0 : reject("class method missing");
    }
    JSObject *input = JS_VALUE_GET_OBJ(held_input[0]);
    BC *b = input->u.func.function_bytecode;
    for (int i = 0; i < b->closure_var_count; i++)
        if (atom_is(b->closure_var[i].var_name, "dropAtTail")) {
            external_hold = JS_DupValue(cx, *input->u.func.var_refs[i]->pvalue);
            return 0;
        }
    return reject("no helper to hold");
}
static JSValue initial_body[LANES], initial_enemy[LANES];
int studio_open(const char *label) {
    if (tx || current < 0)
        return reject("cannot mount now");
    int i = binding_open(label);
    if (i >= 0) {
        initial_body[i] = JS_GetPropertyStr(cx, lanes[i].game, "body");
        initial_enemy[i] = JS_GetPropertyStr(cx, lanes[i].game, "enemy");
    }
    return i;
}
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
        entries[n++] = (struct Entry){b->func_name, identity_lane(o, b, parent)};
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
    binding_close();
}
