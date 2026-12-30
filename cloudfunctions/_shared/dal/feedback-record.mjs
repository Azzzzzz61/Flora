import { randomBytes } from 'node:crypto';

export function newFeedbackRecord({ openid, category, content, contact, clientMeta, now }) {
  const date = new Date(now);
  const id = 'fb_' + date.getTime().toString(36) + '_' + randomBytes(10).toString('hex');
  const createdAt = date.toISOString();
  return {
    id, _openid: openid, category, content, contact, clientMeta,
    status: 'unread', devNote: '', createdAt, updatedAt: createdAt,
  };
}
