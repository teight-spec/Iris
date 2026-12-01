import {hash} from './util.mjs';
import {normalizeItemName} from './price-radar.mjs';

function makePreview(body) {
  const plain = String(body ?? '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/```[\s\S]*?```/g, '[代码块]')
    .replace(/\s+/gu, ' ')
    .trim();
  return plain.length > 180 ? plain.slice(0, 180) + '…' : plain;
}

/**
 * Read-only local personal vault overview: active source-verified memories,
 * saved artifacts across conversations, and lightweight personal stats.
 * Zero LLM calls and zero mutations.
 */
export function buildVaultOverview(store) {
  const memoryRows = store.all(
    `SELECT m.id, m.owner, m.body, m.source_id, m.source_hash, m.purpose, m.revision, m.created_at,
            s.body AS _sourceBody, s.conversation_id AS _sourceOwner,
            c.name AS owner_name
       FROM memories m
       LEFT JOIN messages s ON s.id = m.source_id
       LEFT JOIN conversations c ON c.id = m.owner
      WHERE m.state = 'active'
      ORDER BY m.created_at DESC, m.rowid DESC
      LIMIT 200`
  );

  const memories = [];
  let unverifiedMemories = 0;
  for (const row of memoryRows) {
    if (
      typeof row._sourceBody !== 'string' ||
      row._sourceOwner !== row.owner ||
      hash(row._sourceBody) !== row.source_hash
    ) {
      unverifiedMemories++;
      continue;
    }
    memories.push({
      id: row.id,
      owner: row.owner,
      ownerName: row.owner_name ?? row.owner,
      body: row.body,
      purpose: row.purpose,
      revision: row.revision,
      sourceId: row.source_id,
      createdAt: row.created_at,
    });
  }

  const artifactRows = store.all(
    `SELECT a.id, a.conversation_id, a.run_id, a.filename, a.body, a.sha256, a.created_at,
            c.name AS conversation_name
       FROM artifacts a
       LEFT JOIN conversations c ON c.id = a.conversation_id
      ORDER BY a.created_at DESC, a.rowid DESC
      LIMIT 100`
  );

  const artifacts = artifactRows.map(row => ({
    id: row.id,
    conversationId: row.conversation_id,
    conversationName: row.conversation_name ?? row.conversation_id,
    runId: row.run_id,
    filename: row.filename,
    bytes: Buffer.byteLength(row.body ?? '', 'utf8'),
    preview: makePreview(row.body),
    sha256: row.sha256,
    createdAt: row.created_at,
  }));

  const activePriceRows = store.all("SELECT item, currency FROM prices WHERE state = 'active'");
  const trackedPriceKeys = new Set();
  for (const row of activePriceRows) {
    const norm = normalizeItemName(row.item);
    if (norm && typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency)) {
      trackedPriceKeys.add(`${norm}\u0000${row.currency}`);
    }
  }

  const totalArtifacts = store.get('SELECT count(*) AS n FROM artifacts')?.n ?? 0;
  const completedRuns = store.get("SELECT count(*) AS n FROM runs WHERE state = 'completed'")?.n ?? 0;
  const rolesCount = store.get("SELECT count(*) AS n FROM conversations WHERE kind = 'role' AND id NOT LIKE 'room:%'")?.n ?? 0;

  return {
    summary: {
      activeMemories: memories.length,
      unverifiedMemories,
      savedArtifacts: totalArtifacts,
      trackedPriceItems: trackedPriceKeys.size,
      activePriceRecords: activePriceRows.length,
      completedRuns,
      rolesCount,
    },
    memories,
    artifacts,
  };
}
