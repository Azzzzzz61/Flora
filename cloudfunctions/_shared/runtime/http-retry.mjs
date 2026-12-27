const TRANSIENT = new Set([429, 500, 502, 503, 504]);
const SOCKET_ERRORS = new Set(['ECONNRESET', 'ETIMEDOUT', 'UND_ERR_SOCKET']);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

export function transientConnection(error) {
  return error?.name === 'TimeoutError' || SOCKET_ERRORS.has(error?.code) || SOCKET_ERRORS.has(error?.cause?.code);
}

// Keep body reads inside the same attempt budget as the request. Never replay
// a rejected HTTP response because of an error while disposing of its body.
export async function retryHttp(send, { sleep = delay, random = Math.random, onRetry, replayTimeout = true, beforeRetry } = {}, consume = r => r) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await send();
      if (response.redirected || (!replayTimeout && response.status === 504) || !TRANSIENT.has(response.status) || attempt === 5) {
        return await consume(response);
      }
    } catch (error) {
      if (!replayTimeout && [error, error?.cause].some(e => e?.name === 'AbortError' || e?.name === 'TimeoutError' ||
          e?.code === 'ETIMEDOUT' || e?.code === 'ABORT_ERR')) throw error;
      if (attempt === 5 || !transientConnection(error) ||
          (response && (response.redirected || response.status !== 200))) throw error;
    }
    const after = response?.headers?.get('retry-after')?.trim();
    await response?.body?.cancel().catch(() => {});
    const ms = after && /^\d+$/.test(after)
      ? Math.min(15, Number(after)) * 1000
      : Math.floor(random() * Math.min(8000, 300 * 2 ** attempt));
    beforeRetry?.(ms);
    onRetry?.();
    await sleep(ms);
  }
}
