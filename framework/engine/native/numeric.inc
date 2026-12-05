// Strict by-value integer boundary shared by the adapters.
static int copy_i32(JSContext *c,JSValueConst v,int32_t *out){double n;if(!JS_IsNumber(v)||JS_ToFloat64(c,&n,v)<0||!isfinite(n)||n!=trunc(n)||n<INT32_MIN||n>INT32_MAX)return 0;*out=(int32_t)n;return 1;}
