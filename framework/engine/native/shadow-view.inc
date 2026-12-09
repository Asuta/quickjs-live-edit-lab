// Ordinary data only; lexical edges and callback identities are validated, not serialized.
// The migration ABI stays at 1. New capture packets prefix the QuickJS data
// with a format marker and SHA-256 of the exact factory source. Legacy packets
// begin with QuickJS's BC_VERSION and include the full factory text in the layout.
#include "capture-sha256.inc"
static const uint8_t capture_magic[] = {'Q','V','C',2};
enum { CAPTURE_HEADER = sizeof capture_magic + 32, LEGACY_CAPTURE_BYTES = 65536 };
_Static_assert(sizeof capture_blob == GAME_CAPTURE_BYTES, "capture buffer capacity");
int arcade_migration_protocol(void) { return 1; }
int arcade_capture_capacity(void) { return sizeof capture_blob; }
uint8_t *arcade_copy_buffer(void) { return capture_blob; }
typedef struct { JSObject *o; BC *b; JSVarRef **refs; } ViewNode;
typedef struct {
    ViewNode nodes[MAX_FNS]; int nf;
    JSVarRef *cells[SLOTS]; int nc;
    JSValue layout; int len;
} ViewGraph;
static int part(ViewGraph *g, JSValue value) {
    if (JS_IsException(value)) return -1;
    return JS_DefinePropertyValueUint32(cx,g->layout,g->len++,value,JS_PROP_C_W_E);
}
// Keep only functions with the standard, unmaterialized callable surface.
// e.g. helper.memo or helper.prototype.state would otherwise disappear when
// retaining the shadow function instead of the live one. Do not call getters.
static bool plain_callable(JSObject *o, BC *b) {
    if (!o->extensible || o->is_prototype || o->u.func.home_object ||
        o->shape->proto!=JS_VALUE_GET_OBJ(cx->class_proto[JS_CLASS_BYTECODE_FUNCTION]) ||
        o->shape->prop_count!=2+(int)b->has_prototype) return false;
    JSProperty *p; JSShapeProperty *s=find_own_property(&p,o,JS_ATOM_length);
    if (!s || s->flags!=JS_PROP_CONFIGURABLE || !JS_IsStrictEqual(cx,p->u.value,JS_NewInt32(cx,b->defined_arg_count))) return false;
    s=find_own_property(&p,o,JS_ATOM_name);
    if (!s || s->flags!=JS_PROP_CONFIGURABLE || !JS_IsString(p->u.value)) return false;
    JSValue name=JS_AtomToString(cx,b->func_name); bool ok=JS_IsStrictEqual(cx,p->u.value,name); JS_FreeValue(cx,name);
    if (!ok || !b->has_prototype) return ok;
    s=find_own_property(&p,o,JS_ATOM_prototype); return s && s->flags==(JS_PROP_AUTOINIT|JS_PROP_WRITABLE);
}
static int view_node(ViewGraph *g, int lane, JSValue fn, BC *parent, Ownership *shadow) {
    BC *b=bytecode(fn); if (!b) return -1;
    JSObject *o=JS_VALUE_GET_OBJ(fn); JSVarRef **refs=o->u.func.var_refs;
    for (int i=0;i<g->nf;i++) if (g->nodes[i].o==o) return i;
    if (g->nf==MAX_FNS) return -1;
    if (shadow) {
        if (owner_of(shadow,o)!=lane) return -1;
    } else {
        bool ok=false;
        for (int i=0;i<tx->n;i++) {
            Held *h=&tx->f[i]; if (!JS_IsStrictEqual(cx,h->handle,fn)) continue;
            if (h->lane!=lane || !h->next) return -1;
            b=h->next; refs=h->refs; ok=true; break;
        }
        if (!ok) { // New helper instantiated into a transaction-owned factory cell.
            Slot *s=slot(&tx->lanes[lane],JS_CLOSURE_LOCAL,b->func_name);
            if (!s || !s->owned || !JS_IsStrictEqual(cx,*s->ref->pvalue,fn)) return -1;
        }
    }
    if (!direct_child(parent,b) || !plain_callable(o,b)) return -1;
    g->nodes[g->nf]=(ViewNode){o,b,refs}; return g->nf++;
}
static int view_graph(ViewGraph *g, int lane, BC *parent, Ownership *shadow, bool legacy) {
    g->layout=JS_NewArray(cx);
    if (JS_IsException(g->layout) || !parent->source || parent->source_len<=0 ||
        (legacy && part(g,JS_NewStringLen(cx,parent->source,parent->source_len))<0) ||
        view_node(g,lane,held_view[lane],parent,shadow)<0) return -1;
    for (int i=0;i<g->nf;i++) {
        ViewNode *node=&g->nodes[i]; BC *b=node->b;
        if (part(g,JS_AtomToString(cx,b->func_name))<0 || part(g,JS_NewInt32(cx,b->closure_var_count))<0) return -1;
        for (int k=0;k<b->closure_var_count;k++) {
            JSClosureVar *v=&b->closure_var[k]; JSVarRef *r=node->refs[k]; int edge;
            if (!frame_cell(parent,v,r)) return -1; // No import, global, accessor, or mutable foreign function.
            JSValue value=*r->pvalue;
            if (JS_IsFunction(cx,value)) {
                int n=view_node(g,lane,value,parent,shadow);
                if (n<0 || v->closure_type!=JS_CLOSURE_LOCAL || child(parent,v->var_name)!=g->nodes[n].b) return -1;
                edge=-1-n;
            } else {
                int n=0; while (n<g->nc && g->cells[n]!=r) n++;
                if (n==g->nc) { if (n==SLOTS) return -1; g->cells[g->nc++]=r; }
                edge=n;
            }
            if (part(g,JS_AtomToString(cx,v->var_name))<0 || part(g,JS_NewInt32(cx,v->closure_type))<0 ||
                part(g,JS_NewInt32(cx,v->var_idx))<0 || part(g,JS_NewInt32(cx,edge))<0) return -1;
        }
    }
    return 0;
}
// Use the actual values the proposed view would receive, including overlays.
// Helper identities remain local to this VM and were proved by view_graph.
static bool prove_view_graph(ViewGraph *g,JSValue *items) {
    for(int i=0;i<g->nf;i++){
        ViewNode *node=&g->nodes[i];JSValue captures[MAX_REFS];
        if(node->b->closure_var_count>MAX_REFS)return false;
        for(int k=0;k<node->b->closure_var_count;k++){
            JSVarRef *ref=node->refs[k]; captures[k]=*ref->pvalue;
            if(!JS_IsFunction(cx,captures[k])){
                int j=0;while(j<g->nc && g->cells[j]!=ref)j++;
                if(j==g->nc)return false;captures[k]=items[j];
            }
        }
        if(!view_proof(node->b,captures))return false;
    }
    return true;
}
static int capture_limit(size_t bytes, size_t limit) {
    snprintf(output,sizeof output,"view capture %zu bytes exceeds limit %zu bytes",bytes,limit);
    return -1;
}
static int transfer(JSValue packet, BC *candidate) {
    size_t n;
    uint8_t *data=JS_WriteObject(cx,&n,packet,JS_WRITE_OBJ_REFERENCE);
    if (!data) return paint_exception(cx,"view capture copy");
    size_t bytes = CAPTURE_HEADER + n;
    if (bytes > sizeof capture_blob) {
        js_free(cx,data);
        return capture_limit(bytes,sizeof capture_blob);
    }
    memcpy(capture_blob,capture_magic,sizeof capture_magic);
    capture_sha256((const uint8_t *)candidate->source,candidate->source_len,capture_blob+sizeof capture_magic);
    memcpy(capture_blob+CAPTURE_HEADER,data,n);
    js_free(cx,data);
    return (int)bytes;
}
int arcade_export_view(int id) {
    if (!tx || id<0 || id>=count) return reject("no prepared view");
    LanePlan *l=&tx->lanes[id];
    if (l->shape || !JS_IsNull(l->points) || !unchanged_state(id) ||
        (JS_IsUndefined(l->state_root) && !private_lane(id)))
        return reject("cannot preview shared, special or changed lane graph");
    ViewGraph g={0}; DataGraph data={0}; int rc=-1;
    JSValue vals=JS_UNDEFINED, envelope=JS_UNDEFINED, detached=JS_UNDEFINED, result=JS_UNDEFINED;
    BC *candidate=parent_to();
    if (view_graph(&g,id,candidate,NULL,false)<0) {reject("unproven view/helper bytecode dependencies or lexical graph"); goto out;}
    for (int i=0;i<g.nc;i++) if (!data_edge(&data,*g.cells[i]->pvalue,0,NULL,id)) {
        reject("view capture is not a lossless ordinary data graph"); goto out;
    }
    JSValue v[SLOTS]; for (int i=0;i<g.nc;i++) v[i]=JS_DupValue(cx,*g.cells[i]->pvalue);
    vals=JS_NewArrayFrom(cx,g.nc,v); if (JS_IsException(vals)) goto alloc_error;
    bool overlay=false;
    if (!JS_IsUndefined(l->state_root)) for (int i=0;i<data.n;i++) if (data.obj[i]==JS_VALUE_GET_OBJ(l->state_root)) overlay=true;
    if (overlay) {
        // Clone [captures, state] together so every nested alias points at the very
        // same copied state. Apply the overlay ONLY to that detached copy.
        JSValue pair[]={JS_DupValue(cx,vals),JS_DupValue(cx,l->state_root)};
        envelope=JS_NewArrayFrom(cx,2,pair); if (JS_IsException(envelope)) goto alloc_error;
        size_t bytes;
        uint8_t *copy=JS_WriteObject(cx,&bytes,envelope,JS_WRITE_OBJ_REFERENCE);
        if (!copy) goto alloc_error;
        // A patch can shorten up to 16 strings (1024 UTF-8 bytes each).
        // Allow their serialized UTF-16 forms and the extra envelope reference
        // while bounding the temporary decode. The final packet has its own check.
        size_t clone_limit=sizeof capture_blob + 16 * (2 * 1024 + 8) + 32;
        if (bytes>clone_limit) {
            js_free(cx,copy);
            snprintf(output,sizeof output,"view capture staging %zu bytes exceeds limit %zu bytes",bytes,clone_limit);
            goto out;
        }
        detached=JS_ReadObject(cx,copy,bytes,JS_READ_OBJ_REFERENCE);
        js_free(cx,copy);
        JSValue *clones; uint32_t n;
        if (JS_IsException(detached) || !js_get_fast_array(cx,detached,&clones,&n) || n!=2 ||
            copy_props(clones[1],JS_VALUE_GET_OBJ(l->patch))<0) goto alloc_error;
        JS_FreeValue(cx,vals); vals=JS_DupValue(cx,clones[0]);
    }
    JSValue *items;uint32_t m;
    if(!js_get_fast_array(cx,vals,&items,&m) || m!=(uint32_t)g.nc || !prove_view_graph(&g,items)){
        reject("unproven view/helper bytecode dependencies");goto out;
    }
    JSValue packet[]={JS_DupValue(cx,g.layout),JS_DupValue(cx,vals)};
    result=JS_NewArrayFrom(cx,2,packet); if (JS_IsException(result)) goto alloc_error;
    rc=transfer(result,candidate); goto out;
alloc_error: rc=paint_exception(cx,"capture allocation");
out: JS_FreeValue(cx,g.layout); JS_FreeValue(cx,vals); JS_FreeValue(cx,envelope);
    JS_FreeValue(cx,detached); JS_FreeValue(cx,result); return rc;
}
static bool same_layout(JSValue a, JSValue b) {
    JSValue *u,*v; uint32_t m,n;
    if (!js_get_fast_array(cx,a,&u,&m) || !js_get_fast_array(cx,b,&v,&n) || m!=n) return false;
    for (uint32_t i=0;i<n;i++) if (!JS_IsStrictEqual(cx,u[i],v[i])) return false;
    return true;
}
int arcade_import_shadow_view(int id, int len) {
    if (tx || id<0 || id>=count || len<=0) return reject("invalid shadow frame");
    if ((size_t)len>sizeof capture_blob) return capture_limit(len,sizeof capture_blob);
    Ownership owners={0}; ViewGraph g={0}; BC *p=bytecode(builds[current].make);
    const uint8_t *payload=capture_blob;
    bool legacy=payload[0]==BC_VERSION;
    if (legacy) {
        if (len>LEGACY_CAPTURE_BYTES) return capture_limit(len,LEGACY_CAPTURE_BYTES);
    } else {
        if (len<=CAPTURE_HEADER || memcmp(payload,capture_magic,sizeof capture_magic))
            return reject("unsupported view capture format");
        uint8_t digest[32];
        if (!p->source || p->source_len<=0) return reject("missing candidate factory source");
        capture_sha256((const uint8_t *)p->source,p->source_len,digest);
        if (memcmp(payload+sizeof capture_magic,digest,sizeof digest))
            return reject("candidate shadow factory source mismatch");
        payload+=CAPTURE_HEADER;
        len-=CAPTURE_HEADER;
    }
    if (!ownership(&owners,p)) return reject("unproven shadow helper ownership");
    JSValue packet=JS_ReadObject(cx,payload,len,JS_READ_OBJ_REFERENCE);
    if (JS_IsException(packet)) return paint_exception(cx,"capture import");
    JSValue *parts,*items; uint32_t n,m; int rc=-1;
    if (view_graph(&g,id,p,&owners,legacy)<0 || !js_get_fast_array(cx,packet,&parts,&m) || m!=2 ||
        !same_layout(g.layout,parts[0]) || !js_get_fast_array(cx,parts[1],&items,&n) || n!=(uint32_t)g.nc) {
        reject("candidate shadow lexical graph mismatch"); goto out;
    }
    DataGraph data={0};
    for (uint32_t k=0;k<n;k++) if (!data_edge(&data,items[k],0,NULL,id)) { reject("invalid shadow data"); goto out; }
    if(!prove_view_graph(&g,items)){reject("candidate shadow view/helper bytecode dependencies mismatch");goto out;}
    for (uint32_t k=0;k<n;k++) {
        JSVarRef *r=g.cells[k]; JSValue old=*r->pvalue; *r->pvalue=JS_DupValue(cx,items[k]); JS_FreeValue(cx,old);
    }
    rc=0;
out: JS_FreeValue(cx,packet); JS_FreeValue(cx,g.layout); return rc;
}
