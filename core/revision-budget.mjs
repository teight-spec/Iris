import {revisionLineage} from './work-lineage.mjs';

function rootsFor(store,rootId) {
 return revisionLineage(store,rootId).map(run=>run.id);
}

/** A revision carries its delegation's budget, without changing its authority root. */
export function revisionBudgetUsage(store,rootId) {
 const roots=rootsFor(store,rootId);
 const placeholders=roots.map(()=>'?').join(',');
 return store.get(`SELECT COUNT(*) calls,
  COALESCE(SUM(CASE WHEN state='settled' THEN cost
   WHEN state IN('reserved','claimed','unknown') THEN upper_cost ELSE 0 END),0) committed,
  COALESCE(SUM(CASE WHEN state IN('reserved','claimed','unknown') THEN upper_cost ELSE 0 END),0) held,
  COALESCE(SUM(CASE WHEN state='settled' THEN input_tokens+output_tokens
   WHEN state IN('reserved','claimed','unknown') THEN input_bound+output_bound ELSE 0 END),0) tokens,
  COALESCE(SUM(state='unknown'),0) unknown
  FROM requests WHERE root_id IN(${placeholders})`,...roots);
}

/** Count physical MCP claims across revisions and their children, not role identity. */
export function revisionMcpAttempts(store,rootId) {
 const roots=rootsFor(store,rootId);
 const placeholders=roots.map(()=>'?').join(',');
 return store.get(`SELECT COUNT(*) n FROM audits
  WHERE type='MCPAttemptClaimed' AND json_extract(detail,'$.rootId') IN(${placeholders})`,...roots).n;
}
