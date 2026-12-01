// A location, not an approval grant. The selected conversation owns the full
// proposal; other conversations see only where the person needs to return.
export function pendingReviewRoutes(store, activeRuns) {
  const groups = new Map();
  for (const run of activeRuns ?? []) {
    if (run.state !== 'waiting_approval') continue;
    // Only query outstanding runs. actions_work_run indexes this lookup even
    // with years of completed work; no global scan or proposal bodies.
    const rows = store.all(`SELECT a.id, a.created_at,
        CASE WHEN c.kind='role' THEN p.conversation_id ELSE c.id END AS surfaceId
      FROM actions a JOIN runs r ON r.id=a.run_id
      JOIN conversations c ON c.id=r.conversation_id AND c.id=a.conversation_id
      LEFT JOIN runs p ON p.id=r.parent_run
      WHERE a.run_id=? AND a.state='pending' AND r.state='waiting_approval'
        AND a.epoch=r.epoch AND c.epoch=r.epoch
        AND ((c.kind IN('main','price','topic') AND r.parent_run IS NULL)
          OR (c.kind='role' AND p.conversation_id='iris' AND p.parent_run IS NULL))
      ORDER BY a.created_at,a.id`,run.id);
    for (const row of rows) {
      if (!groups.has(row.surfaceId)) groups.set(row.surfaceId,[]);
      groups.get(row.surfaceId).push(row);
    }
  }
  return Array.from(groups, ([surfaceId,rows]) => {
    rows.sort((a,b)=>a.created_at.localeCompare(b.created_at)||a.id.localeCompare(b.id));
    return {surfaceId,actionIds:rows.map(row=>row.id)};
  }).sort((a,b)=>a.surfaceId.localeCompare(b.surfaceId));
}
