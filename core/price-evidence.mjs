import {comparableUnitPrices} from './price-radar.mjs';
import {hash, json} from './util.mjs';
import {priceObservation} from './price-query.mjs';

const readJSON = value => { try { return JSON.parse(value); } catch { return null; } };
const validRevision = value => Number.isSafeInteger(value) && value > 0;
const keyFor = (id, revision) => json([id, revision]);

// Keep the tool message itself as the key. Quoted tool output in chat history and
// inherited task dependencies cannot become evidence for a new physical request.
export function appendReadResult(state, call, result) {
  const message = {role:'tool', tool_call_id:call.id, content:json(result)};
  state.append.push(message);
  if (call.name !== 'query_prices') return;
  state.priceObservations ??= new Map();
  state.priceObservations.set(message, {
    items:result.items.map(item => ({id:item.id, revision:item.revision, digest:hash(item)})),
    hasMore:result.hasMore, omittedAtLeast:result.omittedAtLeast
  });
}

export function priceRequestEvidence(messages, state) {
  const observations = state.priceObservations;
  const lookups = observations ? messages.filter(m => observations.has(m)).map(m => observations.get(m)) : [];
  return {version:1, lookups};
}

const validRef = ref => typeof ref?.id === 'string' && ref.id.length > 0 && ref.id.length <= 100 &&
  validRevision(ref.revision) && typeof ref.digest === 'string' && /^[0-9a-f]{64}$/.test(ref.digest);
function validLookup(lookup) {
  return lookup && typeof lookup.hasMore === 'boolean' && Number.isSafeInteger(lookup.omittedAtLeast) &&
    lookup.omittedAtLeast >= 0 && lookup.hasMore === (lookup.omittedAtLeast > 0) &&
    Array.isArray(lookup.items) && lookup.items.length <= 20 && lookup.items.every(validRef);
}

const priceFields = ['item','brand','spec','currency','date','quantity','unit','channel'];

function agreesWithApproval(row, entry) {
  const args = readJSON(entry.args);
  if (!args || hash({type:entry.type,args}) !== entry.signature) return false;
  const prior = entry.type === 'correct_price' ? args.current : null;
  if (entry.type === 'correct_price') {
    if (prior?.id !== row.id || prior.revision !== args.expectedRevision ||
        args.recordId !== row.id || prior.revision + 1 !== row.revision) return false;
  } else if (row.revision !== 1) return false;
  const fields = readJSON(row.field_sources);
  const inherited = prior ? readJSON(prior.field_sources) : {};
  if (!fields || !inherited || typeof fields !== 'object' || Array.isArray(fields)) return false;
  for (const [name,field] of Object.entries(fields)) {
    const source = Object.hasOwn(args,name) ? entry.sourceId : inherited[name]?.sourceId;
    if (!source || field?.sourceId !== source) return false;
  }
  const minor = args.amount === undefined ? prior?.amount_minor : Math.round(args.amount*100);
  if (minor !== row.amount_minor) return false;
  return priceFields.every(field => {
    let expected = args[field] ?? prior?.[field] ?? null;
    if (field === 'item' && !prior && typeof expected === 'string') expected = expected.trim();
    return (row[field] ?? null) === expected;
  });
}

// Index the exact committed actions and receipts in one batch when the user opens
// the sheet. Earlier databases already have both; they need no migration or backfill.
function committedReceipts(store, versions) {
  const rows = store.all(`WITH wanted(id,rev) AS MATERIALIZED (
    SELECT json_extract(value,'$.id'),json_extract(value,'$.revision') FROM json_each(?)
  ), approved AS MATERIALIZED (
    SELECT a.run_id,a.conversation_id,a.args,a.signature,a.type,w.id,w.rev FROM actions a
    JOIN wanted w ON w.id=json_extract(CASE WHEN json_valid(a.result) THEN a.result END,'$.recordId')
      AND w.rev=json_extract(CASE WHEN json_valid(a.result) THEN a.result END,'$.revision')
    WHERE a.state='approved' AND a.type IN ('record_price','correct_price')
  )
  SELECT m.rowid AS seq,m.attachment,r.source_message AS sourceId,a.id,a.rev,a.args,a.signature,a.type FROM approved a
    JOIN runs r ON r.id=a.run_id AND r.conversation_id=a.conversation_id
    JOIN conversations c ON c.id=r.conversation_id AND c.kind IN ('main','price')
    JOIN messages s ON s.id=r.source_message AND s.conversation_id=c.id AND s.role='user'
    JOIN messages m ON m.run_id=r.id AND m.conversation_id=c.id AND m.role='system'
    WHERE m.attachment IS NOT NULL`, json(versions));
  const receipts = new Map();
  const sourceIds = new Set();
  for (const entry of rows) {
    const proof = readJSON(entry.attachment);
    const row = proof?.record;
    if (proof?.type !== 'price_receipt' || proof.sourceId !== entry.sourceId ||
        row?.source_id !== entry.sourceId || row.id !== entry.id || row.revision !== entry.rev ||
        !agreesWithApproval(row,entry)) continue;
    const fields = readJSON(row.field_sources);
    if (!fields || typeof fields !== 'object' || Array.isArray(fields)) continue;
    const origins = Object.values(fields).map(field=>field?.sourceId);
    if (origins.some(id=>typeof id !== 'string' || !id || id.length>100)) continue;
    for (const id of origins) sourceIds.add(id);
    const key = keyFor(row.id,row.revision);
    // Two distinct receipts for one version are ambiguous after a damaged import.
    const previous = receipts.get(key);
    if (previous === undefined) receipts.set(key,{seq:entry.seq, row, origins});
    else if (previous?.seq !== entry.seq) receipts.set(key,null);
  }
  if (sourceIds.size) {
    const sources = store.all(`SELECT m.id FROM messages m JOIN conversations c ON c.id=m.conversation_id
      WHERE m.id IN (SELECT value FROM json_each(?)) AND m.role='user' AND c.kind IN ('main','price')`, json([...sourceIds]));
    const known = new Set(sources.map(source=>source.id));
    for (const [key,receipt] of receipts) {
      if (receipt?.origins.some(id=>!known.has(id))) receipts.set(key,null);
    }
  }
  return receipts;
}

function verifiedSnapshot(receipt) {
  const row = receipt?.row;
  if (row?.state !== 'active' || typeof row.item !== 'string' || !row.item.trim() ||
      typeof row.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency) ||
      !Number.isSafeInteger(row.amount_minor) || row.amount_minor < 0 || !validRevision(row.revision)) return null;
  const fields = readJSON(row.field_sources);
  if (!fields || Array.isArray(fields) || typeof fields !== 'object') return null;
  try { return priceObservation(row); } catch { return null; }
}

// The old amount is released only for an observed, verifiable version. A withdrawal
// masks historical details. A correction must also match its own approved receipt.
export function resolvePriceEvidence(store, evidence, message) {
  if (evidence?.version !== 1 || !Array.isArray(evidence.lookups) ||
      evidence.lookups.length > 16 || !evidence.lookups.every(validLookup)) return null;
  const dependencies = readJSON(message.price_refs);
  if (!Array.isArray(dependencies)) return null;
  const allowed = new Set(dependencies.map(ref => keyFor(ref?.id,ref?.revision)));
  const seen = evidence.lookups.flatMap(lookup => lookup.items);
  const ids = [...new Set(seen.filter(ref => allowed.has(keyFor(ref.id,ref.revision))).map(ref=>ref.id))];
  const currentRows = ids.length ?
    store.all('SELECT * FROM prices WHERE id IN (SELECT value FROM json_each(?))',json(ids)) : [];
  const current = new Map(currentRows.map(row => [row.id,row]));
  const versions = new Map();
  for (const ref of [...seen,...currentRows]) {
    if (current.get(ref.id)?.state === 'active') versions.set(keyFor(ref.id,ref.revision),{id:ref.id,revision:ref.revision});
  }
  const receipts = versions.size ? committedReceipts(store,[...versions.values()]) : new Map();
  const resolve = ref => {
    const unknown = {state:'unknown', revision:ref.revision};
    if (!allowed.has(keyFor(ref.id,ref.revision))) return unknown;
    const row = current.get(ref.id);
    if (row?.state === 'deleted') return {state:'withdrawn', revision:ref.revision};
    if (!row || row.state !== 'active' || row.revision < ref.revision) return unknown;
    const earlier = receipts.get(keyFor(ref.id,ref.revision));
    const recorded = verifiedSnapshot(earlier);
    if (!recorded || earlier.seq >= message.sequence || hash(recorded) !== ref.digest) return unknown;
    const latestReceipt = receipts.get(keyFor(ref.id,row.revision));
    if (latestReceipt?.row.source_id !== row.source_id || latestReceipt.row.field_sources !== row.field_sources) return unknown;
    const latest = verifiedSnapshot(latestReceipt);
    const live = verifiedSnapshot({row});
    if (!latest || !live || hash(latest) !== hash(live)) return unknown;
    return row.revision === ref.revision ? {state:'current',revision:ref.revision,recorded} :
      {state:'updated',revision:ref.revision,recorded,current:latest};
  };
  return evidence.lookups.map(group => {
    const items=group.items.map(resolve);
    const comparisons=comparableUnitPrices(items);
    return {hasMore:group.hasMore,omittedAtLeast:group.omittedAtLeast,items,...(comparisons.length?{comparisons}:{})};
  });
}
