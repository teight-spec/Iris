import {hash, text} from './util.mjs';

const SCAN_LIMIT = 200;
const CANDIDATE_LIMIT = 13;
const ITEM_LIMIT = 12;
const RESULT_BYTES = 6000;
// Deliberately small lexical dictionary. These are string equivalences for discovery,
// not assertions about preference, negation, health, or semantic entailment.
const GROUPS = [
  {id: 'sugar_free_words', terms: ['不加糖', '无糖', '零糖']},
  {id: 'beverage_words', terms: ['饮品', '饮料', '咖啡', '茶']},
];
const asciiFold = value => value.replace(/[A-Z]/g, c => c.toLowerCase());
const normalized = value => value.normalize('NFKC').toLowerCase();
const distinct = values => [...new Set(values)];
function fallbackQuery(query) {
  const requested = GROUPS.map(group => ({...group, requestedTerms: group.terms.filter(term => query.includes(term))}));
  if (requested.some(group => !group.requestedTerms.length)) return null;
  let remainder = query;
  for (const term of requested.flatMap(group => group.requestedTerms).sort((a,b) => b.length-a.length)) remainder = remainder.split(term).join('');
  // Do not throw away meaningful extra constraints such as allergy, diabetes,
  // low-sugar, a location, or a different task to make a broad fallback match.
  if (remainder.replace(/[\s的、，,。.!！?？/／和与及]/g, '')) return null;
  return requested;
}
function selectBounded(matches) {
  const candidates = matches.slice(0, CANDIDATE_LIMIT), items = [];
  let bytes = 2;
  for (const row of candidates) {
    if (items.length >= ITEM_LIMIT) break;
    const added = Buffer.byteLength(JSON.stringify(row), 'utf8') + (items.length ? 1 : 0);
    if (bytes + added > RESULT_BYTES) continue;
    items.push(row); bytes += added;
  }
  return {items, bytes};
}

/** Read-only, current-owner, bounded lexical retrieval. No network/embedding or automatic conflict resolution. */
export function searchMemories(store, owner, query, {minSegment=0,allowed=[]}={}) {
  const scopedOwner = text(owner, 100), requestedQuery = text(query, 1000), normalizedQuery = normalized(requestedQuery);
  const rows = store.all(`SELECT m.*,s.body AS _sourceBody,s.conversation_id AS _sourceOwner
    FROM memories m LEFT JOIN messages s ON s.id=m.source_id
    WHERE m.owner=? AND m.state='active' AND (?=0 OR s.segment>=? OR EXISTS(SELECT 1 FROM json_each(?) ref WHERE json_extract(ref.value,'$.id')=m.id AND json_extract(ref.value,'$.revision')=m.revision))
    ORDER BY m.created_at DESC,m.rowid DESC LIMIT ?`, scopedOwner,minSegment,minSegment,JSON.stringify(allowed), SCAN_LIMIT+1);
  const scanIncomplete=rows.length>SCAN_LIMIT;
  if (scanIncomplete) rows.pop();
  const valid = [], sourceInvalidRows = rows.reduce((count, row) => {
    const {_sourceBody, _sourceOwner, ...memory} = row;
    if (typeof _sourceBody !== 'string' || _sourceOwner !== scopedOwner || hash(_sourceBody) !== row.source_hash) return count + 1;
    valid.push(memory); return count;
  }, 0);
  // Intentionally do not consult the transcript-level suppressed table: another
  // fact from the same original message may remain active, versioned, and valid.
  let matches = valid.filter(row => asciiFold(row.body).includes(asciiFold(requestedQuery)));
  let method = 'literal', requestedGroups = [], matchedTerms = matches.length ? [requestedQuery] : [];
  if (!matches.length) {
    const nfkcMatches = valid.filter(row => normalized(row.body).includes(normalizedQuery));
    if (nfkcMatches.length) { matches = nfkcMatches; method = 'nfkc_literal'; matchedTerms = [normalizedQuery]; }
    else {
      const groups = fallbackQuery(normalizedQuery);
      if (groups) {
        method = 'lexical_candidates_not_semantic_proof';
        requestedGroups = groups.map(group => ({id: group.id, requestedTerms: group.requestedTerms}));
        matches = valid.filter(row => {
          const body = normalized(row.body);
          return groups.every(group => group.terms.some(term => body.includes(term)));
        });
        matchedTerms = distinct(matches.slice(0, CANDIDATE_LIMIT).flatMap(row => GROUPS.flatMap(group => group.terms.filter(term => normalized(row.body).includes(term)))));
      }
    }
  }
  const {items, bytes} = selectBounded(matches), omittedAtLeast = matches.length - items.length;
  return {
    items,
    hasMore: omittedAtLeast > 0 || scanIncomplete,
    omittedAtLeast,
    coverage: {
      scope: 'current_owner_active_source_hash_valid', owner: scopedOwner,
      scanLimit: SCAN_LIMIT, scannedRows: rows.length, sourceValidRows: valid.length,
      sourceInvalidRows, scanIncomplete, matchedRowsWithinScan: matches.length,
      candidateLimit: CANDIDATE_LIMIT, itemLimit: ITEM_LIMIT, resultBytes: bytes, resultByteLimit: RESULT_BYTES,
      requestedGroups, zeroHitsDoNotProveAbsence: true,
      note: scanIncomplete
        ? '仅检查当前会话最近200条有效状态记录；更早记录未扫描，未命中不代表事实不存在。'
        : '仅核验当前会话已保存且来源哈希有效的记录；字面或词组检索未命中不代表事实不存在。',
    },
    method,
    matchedTerms,
  };
}
