import {meterUsage} from './meter.mjs';
import {revisionLineage} from './work-lineage.mjs';

function rootsFor(store,rootId) {
 return revisionLineage(store,rootId).map(run=>run.id);
}

/** A revision carries its delegation's budget, without changing its authority root. */
export function revisionBudgetUsage(store,rootId) {
 const roots=rootsFor(store,rootId);
 const p=meterUsage(store,{rootIds:roots});
 return {calls:p.calls,committed:p.committed,held:p.held,tokens:p.tokens,unknown:p.modelUnknown,
  ...(p.budgetBlocked?{budgetBlocked:true}:{})};
}

/** Count physical MCP claims across revisions and their children, not role identity. */
export function revisionMcpAttempts(store,rootId) {
 const roots=rootsFor(store,rootId);
 const placeholders=roots.map(()=>'?').join(',');
 return store.get(`SELECT COUNT(*) n FROM audits
  WHERE type='MCPAttemptClaimed' AND json_extract(detail,'$.rootId') IN(${placeholders})`,...roots).n;
}
