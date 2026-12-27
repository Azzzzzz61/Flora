export function normalizeIsoNow(clock) {
  const nowMs = typeof clock === 'function' ? clock() : Date.now();
  return new Date(nowMs).toISOString();
}
