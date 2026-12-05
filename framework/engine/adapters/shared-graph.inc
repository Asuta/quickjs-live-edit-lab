// Limited representation adapter, NOT a generic object migrator. Supports a shared body/collisionBody
// array, 8x8 coordinates, one named private array, one shield cell and a proven Enemy prototype.
// The generic statePatch, closure inventory, staged captures and pointer swaps live in transaction.inc.
int studio_root_identity(int i);
static int stage_graph(int i, JSValue row) {
    LanePlan *l = &tx->lanes[i];
    JSValue world = lanes[i].game, body = JS_GetPropertyStr(cx, world, "body"),
            alias = JS_GetPropertyStr(cx, world, "collisionBody"),
            enemy = JS_GetPropertyStr(cx, world, "enemy");
    bool has_enemy = builds[current].has_enemy;
    bool changes_layout = builds[current].points != builds[tx->to].points;
    // Plain standard factories can omit both optional legacy roots. If either is declared,
    // use the original full alias/representation proof rather than bypassing it.
    if (!has_enemy && !changes_layout && JS_IsUndefined(body) && JS_IsUndefined(alias) &&
        JS_IsUndefined(enemy) && JS_IsUndefined(initial_body[i]) && JS_IsUndefined(initial_enemy[i])) {
        l->points = JS_GetPropertyStr(cx, row, "points");
        l->shield = JS_GetPropertyStr(cx, row, "shield");
        return JS_IsNull(l->points) ? 0 : reject("no shared array for coordinate transform");
    }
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
static int stage_shield(LanePlan *l, BC *old, BC *next) {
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
    return 0;
}
static void commit_graph_adapter(LanePlan *l) {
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
int studio_pin_helper(int pin) {
    if (!cx || current < 0 || tx) return reject("no active, idle catalog");
    if (pin == 2 && !builds[current].has_enemy) return reject("no class adapter");
    if (pin == 1 && (!count || JS_IsUndefined(held_input[0]))) return reject("no held input");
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
