// RFC UUID text is case-insensitive. Only operation IDs are normalized: session,
// generation and the peer credential retain their existing comparison semantics.
export const isUUID = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);
export const operationId = value => isUUID(value) ? value.toLowerCase() : null;
