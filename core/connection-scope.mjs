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

// Shared by bounded price reads and correction/deletion admission. The alias p is
// app-owned SQL, never supplied by model arguments.
const safePriceFields="CASE WHEN length(p.field_sources)<=16000 AND json_valid(p.field_sources) THEN p.field_sources ELSE '{}' END";
const priceSourceVisible=sourceId=>`EXISTS(SELECT 1 FROM messages source
 JOIN conversations owner ON owner.id=source.conversation_id
 LEFT JOIN meta floor ON floor.key='connection_floor:'||source.conversation_id
 WHERE source.id=${sourceId} AND source.role='user' AND owner.kind IN('main','price')
 AND (floor.value IS NULL OR (length(floor.value)>0 AND floor.value NOT GLOB '*[^0-9]*'
 AND CAST(floor.value AS INTEGER)<=owner.segment))
 AND source.segment>=CASE WHEN floor.value IS NULL THEN 0 ELSE CAST(floor.value AS INTEGER) END)`;
const fieldSource="CASE WHEN field.type='object' THEN json_extract(field.value,'$.sourceId') ELSE NULL END";
// An old correction may have overwritten primary source_id without retaining the
// inherited fields' sources. It is compatible only while no ledger input is hidden,
// or when every field we actually disclose now has independently verifiable lineage.
const isolatedLedger=`EXISTS(SELECT 1 FROM messages ledger
 JOIN conversations ledgerOwner ON ledgerOwner.id=ledger.conversation_id
 WHERE ledger.role='user' AND ledgerOwner.kind IN('main','price')
 AND NOT ${priceSourceVisible('ledger.id')})`;
const completeInheritance=`NOT EXISTS(
 SELECT 1 FROM json_each('["item","amount","currency","brand","spec","date","channel","unit"]') required
 WHERE (required.value IN('item','amount','currency')
 OR (required.value='brand' AND p.brand IS NOT NULL)
 OR (required.value='spec' AND p.spec IS NOT NULL)
 OR (required.value='date' AND p.date IS NOT NULL)
 OR (required.value='channel' AND p.channel IS NOT NULL)
 OR (required.value='unit' AND p.unit IS NOT NULL AND p.quantity IS NOT NULL
 AND json_type(${safePriceFields},'$.quantity.sourceId')='text'))
 AND json_type(${safePriceFields},'$.'||required.value||'.sourceId') IS NOT 'text')`;
export const priceScopeSQL=`length(p.field_sources)<=16000 AND json_valid(p.field_sources)
 AND json_type(${safePriceFields})='object'
 AND ${priceSourceVisible('p.source_id')}
 AND NOT EXISTS(SELECT 1 FROM json_each(${safePriceFields}) field
 WHERE field.type!='object'
 OR CASE WHEN field.type='object' THEN json_type(field.value,'$.sourceId') ELSE NULL END IS NOT 'text'
 OR NOT ${priceSourceVisible(fieldSource)})
 AND (p.revision=1 OR ${completeInheritance} OR NOT ${isolatedLedger})`;

export function priceInConnection(store,row,run) {
 return !!store.get(`SELECT 1 FROM prices p WHERE p.id=? AND p.revision=? AND ${priceScopeSQL}`,
  row.id,row.revision);
}

export function checkArtifactSegment(store, artifact) {
  const floor=connectionFloor(store,artifact.conversation_id);
  if (!floor) return;
  const run=store.get('SELECT segment FROM runs WHERE id=? AND conversation_id=?',artifact.run_id,artifact.conversation_id);
  if (!run || run.segment<floor) fail('ARTIFACT_SCOPE','这份成果属于此前连接，仅可在本机查看');
}
