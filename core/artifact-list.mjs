import {fail, object, text} from './util.mjs';

const pageSize = 20;
const invalidCursor = () => fail('FILE_LIST_CHANGED', '当前页的位置已改变，请从第一页重新查找。');

export function listConversationArtifacts(store, payload) {
  object(payload, ['conversationId', 'query', 'cursor']);
  const conversationId = text(payload.conversationId, 100);
  const query = text(payload.query ?? '', 100, true);
  const owner = store.conversation(conversationId);
  if (!['main', 'price', 'role', 'topic'].includes(owner.kind)) fail('ARTIFACT_SCOPE', '请选择聊天中的会话。');

  const args = [conversationId];
  let before = '';
  if (payload.cursor != null) {
    const cursor = object(payload.cursor, ['conversationId', 'query', 'id']);
    if (cursor.conversationId !== conversationId || cursor.query !== query) invalidCursor();
    const anchor = store.get('SELECT id,created_at FROM artifacts WHERE conversation_id=? AND id=? AND instr(lower(filename),lower(?))>0',
      conversationId, text(cursor.id, 100), query);
    if (!anchor) invalidCursor();
    before = ' AND (created_at,id) < (?,?)';
    args.push(anchor.created_at, anchor.id);
  }
  const match = query ? ' AND instr(lower(filename),lower(?)) > 0' : '';
  if (query) args.push(query);
  const files = store.all(`SELECT id,filename,created_at FROM artifacts
    WHERE conversation_id=?${before}${match}
    ORDER BY created_at DESC,id DESC LIMIT ?`, ...args, pageSize + 1);
  const hasMore = files.length > pageSize;
  if (hasMore) files.pop();
  return {files, next: hasMore ? {conversationId, query, id: files.at(-1).id} : null};
}
