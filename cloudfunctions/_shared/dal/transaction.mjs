import { ERROR_CODES, FloraError } from '../errors.mjs';
export async function withPgTransaction(pgPool, owner, fn, snapshot = false) {
  const client = await pgPool.connect();
  let discard;
  try {
    await client.query(snapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN', []);
    if (owner !== null) {
      if (typeof owner !== 'string' || !owner.trim()) {
        throw new FloraError(ERROR_CODES.UNAUTHORIZED, '身份上下文缺失', 'missing_owner');
      }
      await client.query("SELECT set_config('flora.owner', $1, true)", [owner]);
    }
    const result = await fn(client);
    await client.query('COMMIT', []);
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK', []);
    } catch (rollbackErr) {
      discard = rollbackErr || new Error('Rollback failed');
    }
    throw error;
  } finally {
    client.release(discard);
  }
}
