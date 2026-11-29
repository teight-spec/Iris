import {fail,parse} from './util.mjs';

export function connectionFloor(store, cid) {
  const row=store.get('SELECT value FROM meta WHERE key=?','connection_floor:'+cid);
  if (!row) return 0;
  const floor=Number(row.value);
  if (!Number.isSafeInteger(floor) || floor<0 || floor>store.conversation(cid).segment)
    fail('CONNECTION_SCOPE','当前连接的资料范围无法核验');
  return floor;
}

export function startConnectionSegments(store, continued) {
  for (const c of store.all('SELECT id,segment FROM conversations')) {
    if (c.id===continued) continue;
    store.run('INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',
      'connection_floor:'+c.id,String(c.segment));
  }
}

// A reviewed task revision may carry the exact fact versions shown to the user across a model change.
export function explicitRefs(store, run, field) {
  const origin=store.get('SELECT m.memory_refs,m.price_refs,m.attachment FROM messages m JOIN runs r ON r.source_message=m.id AND r.conversation_id=m.conversation_id WHERE r.id=? AND r.conversation_id=?',run.id,run.conversation_id);
  if (!origin?.attachment || parse(origin.attachment).type!=='work_revision' ||
      !store.get('SELECT key FROM meta WHERE key=?','work_revision:'+run.id)) return [];
  return parse(origin[field]).filter(x=>typeof x?.id==='string' && Number.isSafeInteger(x.revision));
}

export function memoryInConnection(store, row, run) {
  const source=store.get('SELECT segment FROM messages WHERE id=? AND conversation_id=?',row.source_id,row.owner);
  return source && (source.segment>=connectionFloor(store,row.owner) ||
    explicitRefs(store,run,'memory_refs').some(ref=>ref.id===row.id && ref.revision===row.revision));
}

export function priceInConnection(store, row, run) {
  const sourceIds=new Set([row.source_id,...Object.values(parse(row.field_sources)).map(field=>field?.sourceId)]);
  return [...sourceIds].every(id=>{
    if (typeof id!=='string') return false;
    const src=store.get('SELECT conversation_id,segment FROM messages WHERE id=?',id);
    return src && src.segment>=connectionFloor(store,src.conversation_id);
  });
}

export function checkArtifactSegment(store, artifact) {
  const floor=connectionFloor(store,artifact.conversation_id);
  if (!floor) return;
  const run=store.get('SELECT segment FROM runs WHERE id=? AND conversation_id=?',artifact.run_id,artifact.conversation_id);
  if (!run || run.segment<floor) fail('ARTIFACT_SCOPE','这份成果属于此前连接，仅可在本机查看');
}
