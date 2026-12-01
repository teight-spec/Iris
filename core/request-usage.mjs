// Only the receipt for this settled physical request can report cache usage.
// Missing legacy metadata and uncertain requests deliberately remain unknown.
export function reportedCache(store, request) {
  if (!request || typeof request.id !== 'string' || typeof request.run_id !== 'string' ||
      request.state !== 'settled' || !Number.isSafeInteger(request.input_tokens) || request.input_tokens < 0) {
    return null;
  }
  const receipts = store.all(`SELECT detail FROM audits WHERE run_id=? AND type='ResponseCompleted'
    AND json_valid(detail) AND json_extract(detail,'$.requestId')=? LIMIT 2`, request.run_id, request.id);
  if (receipts.length !== 1) return null;
  let detail;
  try { detail = JSON.parse(receipts[0].detail); } catch { return null; }
  const cache = detail?.cache;
  if (detail?.usageKnown !== true || !cache ||
      !Number.isSafeInteger(cache.hit) || cache.hit < 0 ||
      !Number.isSafeInteger(cache.miss) || cache.miss < 0 ||
      !Number.isSafeInteger(cache.hit + cache.miss) || cache.hit + cache.miss !== request.input_tokens) {
    return null;
  }
  return {hit:cache.hit, miss:cache.miss};
}
