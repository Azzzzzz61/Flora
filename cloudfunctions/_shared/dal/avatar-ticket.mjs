import { ERROR_CODES, FloraError } from '../errors.mjs';

// Called under the owner's lock / document transaction. No object I/O here.
export function transition(ticket, mutation, now) {
  const { attemptId, result } = mutation.payload;
  if (!ticket) throw new FloraError(ERROR_CODES.NOT_FOUND, '头像上传票据不存在');
  if (ticket.status === 'committed') return { ...ticket };
  const conflict = () => { throw new FloraError(ERROR_CODES.VERSION_CONFLICT, '头像票据已失效或正在处理'); };
  if (ticket.status !== 'pending' || !attemptId) conflict();
  if (mutation.type === 'avatar.ticket.release') {
    if (ticket.attemptId !== attemptId) return { ...ticket };
    return { ...ticket, attemptId: null, leaseUntil: 0 };
  }
  if (!(ticket.expiresAtMs > now)) conflict();
  if (mutation.type === 'avatar.ticket.claim') {
    if (ticket.leaseUntil > now) conflict();
    const fileId = ticket.fileId.replace(/[a-f0-9]{32}\.jpg$/, attemptId + '.jpg');
    return { ...ticket, fileId, attemptId, leaseUntil: Math.min(now + 60000, ticket.expiresAtMs) };
  }
  if (mutation.type !== 'avatar.ticket.commit' || ticket.attemptId !== attemptId ||
      !(ticket.leaseUntil > now) || result?.avatarKey !== ticket.fileId) conflict();
  return { ...ticket, result, status: 'committed' };
}
