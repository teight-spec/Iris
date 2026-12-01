import {parse} from './util.mjs';

const MASS_FACTORS = new Map([
  ['mg', 1e-6], ['毫克', 1e-6],
  ['g', 1e-3], ['gm', 1e-3], ['gr', 1e-3], ['gram', 1e-3], ['grams', 1e-3], ['克', 1e-3], ['克装', 1e-3],
  ['kg', 1], ['kilogram', 1], ['kilograms', 1], ['千克', 1], ['公斤', 1],
  ['斤', 0.5], ['市斤', 0.5], ['两', 0.05],
  ['oz', 0.028349523125], ['盎司', 0.028349523125],
  ['lb', 0.45359237], ['lbs', 0.45359237], ['磅', 0.45359237],
]);

const VOLUME_FACTORS = new Map([
  ['ml', 1e-3], ['cc', 1e-3], ['毫升', 1e-3],
  ['cl', 1e-2], ['分升', 1e-2],
  ['l', 1], ['liter', 1], ['liters', 1], ['litre', 1], ['litres', 1], ['升', 1], ['公升', 1],
]);

export function normalizeItemName(item) {
  return String(item ?? '').normalize('NFKC').trim().replace(/\s+/gu, ' ').toLowerCase();
}

export function normalizeUnit(quantity, unit) {
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) return null;
  if (typeof unit !== 'string') return null;
  const trimmed = unit.normalize('NFKC').trim();
  if (!trimmed || trimmed.length > 40) return null;
  const key = trimmed.toLowerCase();
  if (MASS_FACTORS.has(key)) {
    const baseQuantity = quantity * MASS_FACTORS.get(key);
    return baseQuantity > 0 ? {dimension: 'mass', baseUnit: 'kg', baseQuantity} : null;
  }
  if (VOLUME_FACTORS.has(key)) {
    const baseQuantity = quantity * VOLUME_FACTORS.get(key);
    return baseQuantity > 0 ? {dimension: 'volume', baseUnit: 'L', baseQuantity} : null;
  }
  return {dimension: 'unit:' + key, baseUnit: trimmed, baseQuantity: quantity};
}

function readFieldSources(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  try {
    const parsed = typeof raw === 'string' ? parse(raw) : raw;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function isQuantityKnown(row) {
  if (typeof row.quantity !== 'number' || !Number.isFinite(row.quantity) || row.quantity <= 0 || row.quantity > 100000) {
    return false;
  }
  const fields = readFieldSources(row.field_sources);
  if (fields && Object.keys(fields).length > 0) {
    const q = fields.quantity;
    if (typeof q === 'string') return q.length > 0;
    return typeof q?.sourceId === 'string' && q.sourceId.length > 0;
  }
  // Direct SQL / legacy rows without field_sources: only trust quantity when an explicit unit is also present.
  return typeof row.unit === 'string' && row.unit.trim().length > 0;
}

function effectiveDate(row) {
  if (typeof row.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.date)) return row.date;
  if (typeof row.created_at === 'string' && row.created_at.length >= 10) return row.created_at.slice(0, 10);
  return '';
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

const STATUS_PRIORITY = {alert_high: 0, new_low: 1, fair: 2, single: 3};

/**
 * Local, read-only price intelligence & shrinkflation radar.
 * Zero LLM calls, zero network, strictly reads active SQLite price rows.
 */
export function buildPriceRadar(store) {
  const rows = store.all(
    `SELECT rowid AS seq, id, item, brand, spec, amount_minor, currency, date, quantity, unit, channel,
            source_id, revision, state, created_at, field_sources
       FROM prices
      WHERE state = 'active'
      ORDER BY COALESCE(date, substr(created_at, 1, 10)) ASC, created_at ASC, rowid ASC`
  );

  const groups = new Map();
  let totalRecords = 0;

  for (const row of rows) {
    if (typeof row.item !== 'string' || !row.item.trim()) continue;
    if (!Number.isSafeInteger(row.amount_minor) || row.amount_minor < 0) continue;
    if (typeof row.currency !== 'string' || !/^[A-Z]{3}$/.test(row.currency)) continue;
    const normItem = normalizeItemName(row.item);
    if (!normItem) continue;

    totalRecords++;
    const key = `${normItem}\u0000${row.currency}`;
    let group = groups.get(key);
    if (!group) {
      group = {
        key,
        normalizedItem: normItem,
        displayItem: row.item.trim(),
        currency: row.currency,
        records: [],
      };
      groups.set(key, group);
    }

    const quantityKnown = isQuantityKnown(row);
    const normalizedUnit = quantityKnown ? normalizeUnit(row.quantity, row.unit) : null;
    const unitPriceExact = normalizedUnit ? row.amount_minor / normalizedUnit.baseQuantity : null;
    const channel = typeof row.channel === 'string' && row.channel.trim() ? row.channel.trim() : null;

    group.displayItem = row.item.trim();
    group.records.push({
      id: row.id,
      item: row.item.trim(),
      brand: typeof row.brand === 'string' && row.brand.trim() ? row.brand.trim() : null,
      spec: typeof row.spec === 'string' && row.spec.trim() ? row.spec.trim() : null,
      amountMinor: row.amount_minor,
      currency: row.currency,
      date: effectiveDate(row),
      recordedDate: typeof row.date === 'string' ? row.date : null,
      quantity: quantityKnown ? row.quantity : null,
      unit: quantityKnown && typeof row.unit === 'string' && row.unit.trim() ? row.unit.trim() : null,
      quantityKnown,
      channel,
      revision: row.revision,
      createdAt: row.created_at,
      normalizedUnit,
      unitPriceExact,
      unitPriceMinor: unitPriceExact !== null ? Math.round(unitPriceExact) : null,
    });
  }

  const items = [];
  const currencyTotals = new Map();
  const channelWinCounts = new Map();

  for (const group of groups.values()) {
    const records = group.records;
    const recordCount = records.length;
    const latest = records[recordCount - 1];
    const amounts = records.map(r => r.amountMinor);
    const minAmountMinor = Math.min(...amounts);
    const maxAmountMinor = Math.max(...amounts);
    const avgAmountMinor = Math.round(amounts.reduce((a, b) => a + b, 0) / recordCount);
    const totalSpentMinor = amounts.reduce((a, b) => a + b, 0);
    const estimatedSavingsMinor = records.reduce((sum, r) => sum + Math.max(0, maxAmountMinor - r.amountMinor), 0);

    // Unit-price comparison within same dimension as latest (or most common dimension)
    const targetDimension = latest.normalizedUnit?.dimension ?? null;
    const comparable = targetDimension
      ? records.filter(r => r.normalizedUnit?.dimension === targetDimension && r.unitPriceExact !== null)
      : [];
    const unitComparable = comparable.length >= 2;
    const unitBase = latest.normalizedUnit?.baseUnit ?? null;
    const latestUnitPriceExact = latest.unitPriceExact;
    const bestUnitPriceExact = comparable.length ? Math.min(...comparable.map(r => r.unitPriceExact)) : null;
    const maxUnitPriceExact = comparable.length ? Math.max(...comparable.map(r => r.unitPriceExact)) : null;
    const avgUnitPriceExact = comparable.length
      ? comparable.reduce((sum, r) => sum + r.unitPriceExact, 0) / comparable.length
      : null;

    let status = 'single';
    let deltaFromBestPct = 0;
    let comparedBy = 'total';
    let shrinkflation = false;
    let unitDeltaPct = null;

    if (recordCount >= 2) {
      const latestMetric = unitComparable ? latestUnitPriceExact : latest.amountMinor;
      const bestMetric = unitComparable ? bestUnitPriceExact : minAmountMinor;
      comparedBy = unitComparable ? 'unit' : 'total';
      if (bestMetric > 0) {
        deltaFromBestPct = round1(((latestMetric - bestMetric) / bestMetric) * 100);
      } else {
        deltaFromBestPct = latestMetric === 0 ? 0 : 100;
      }
      if (latestMetric <= bestMetric + 1e-9) {
        status = 'new_low';
      } else if (latestMetric > bestMetric * 1.1 + 1e-9) {
        status = 'alert_high';
      } else {
        status = 'fair';
      }

      if (unitComparable && bestUnitPriceExact > 0) {
        unitDeltaPct = round1(((latestUnitPriceExact - bestUnitPriceExact) / bestUnitPriceExact) * 100);
        // Shrinkflation signal: sticker price stayed close to or below best/avg while unit price jumped > 8%
        const stickerNotMuchHigher = latest.amountMinor <= minAmountMinor * 1.03 + 1e-9 || latest.amountMinor <= avgAmountMinor;
        const smallerPack = comparable.some(
          r => r.id !== latest.id && r.normalizedUnit.baseQuantity > latest.normalizedUnit.baseQuantity * 1.03
        );
        if (unitDeltaPct > 8 && stickerNotMuchHigher && smallerPack) {
          shrinkflation = true;
        }
      }
    }

    // Channel comparison
    const channelMap = new Map();
    for (const r of records) {
      const label = r.channel ?? '未填渠道';
      let bucket = channelMap.get(label);
      if (!bucket) {
        bucket = {
          channel: label,
          named: r.channel !== null,
          count: 0,
          minAmountMinor: Infinity,
          sumAmountMinor: 0,
          latestAmountMinor: r.amountMinor,
          bestUnitPriceExact: Infinity,
          unitBase: null,
        };
        channelMap.set(label, bucket);
      }
      bucket.count++;
      bucket.sumAmountMinor += r.amountMinor;
      bucket.latestAmountMinor = r.amountMinor;
      if (r.amountMinor < bucket.minAmountMinor) bucket.minAmountMinor = r.amountMinor;
      if (targetDimension && r.normalizedUnit?.dimension === targetDimension && r.unitPriceExact < bucket.bestUnitPriceExact) {
        bucket.bestUnitPriceExact = r.unitPriceExact;
        bucket.unitBase = r.normalizedUnit.baseUnit;
      }
    }

    const channels = [...channelMap.values()]
      .map(c => ({
        channel: c.channel,
        named: c.named,
        count: c.count,
        minAmountMinor: c.minAmountMinor,
        avgAmountMinor: Math.round(c.sumAmountMinor / c.count),
        latestAmountMinor: c.latestAmountMinor,
        bestUnitPriceMinor: Number.isFinite(c.bestUnitPriceExact) ? Math.round(c.bestUnitPriceExact) : null,
        unitBase: c.unitBase,
      }))
      .sort((a, b) => {
        if (unitComparable && a.bestUnitPriceMinor !== null && b.bestUnitPriceMinor !== null) {
          return a.bestUnitPriceMinor - b.bestUnitPriceMinor;
        }
        return a.minAmountMinor - b.minAmountMinor;
      });

    const namedChannels = channels.filter(c => c.named);
    if (namedChannels.length > 0) {
      const winner = namedChannels[0].channel;
      const existing = channelWinCounts.get(winner) ?? {channel: winner, bestCount: 0, recordCount: 0};
      existing.bestCount++;
      channelWinCounts.set(winner, existing);
      for (const nc of namedChannels) {
        const entry = channelWinCounts.get(nc.channel) ?? {channel: nc.channel, bestCount: 0, recordCount: 0};
        entry.recordCount += nc.count;
        channelWinCounts.set(nc.channel, entry);
      }
    }

    // Aggregate per currency
    let cTotal = currencyTotals.get(group.currency);
    if (!cTotal) {
      cTotal = {
        currency: group.currency,
        itemCount: 0,
        recordCount: 0,
        estimatedSavingsMinor: 0,
        totalSpentMinor: 0,
      };
      currencyTotals.set(group.currency, cTotal);
    }
    cTotal.itemCount++;
    cTotal.recordCount += recordCount;
    cTotal.estimatedSavingsMinor += estimatedSavingsMinor;
    cTotal.totalSpentMinor += totalSpentMinor;

    items.push({
      key: group.key,
      item: group.displayItem,
      normalizedItem: group.normalizedItem,
      currency: group.currency,
      recordCount,
      status,
      comparedBy,
      deltaFromBestPct,
      shrinkflation,
      unitDeltaPct,
      minAmountMinor,
      avgAmountMinor,
      maxAmountMinor,
      estimatedSavingsMinor,
      unitComparable,
      unitBase,
      latestUnitPriceMinor: latestUnitPriceExact !== null ? Math.round(latestUnitPriceExact) : null,
      bestUnitPriceMinor: bestUnitPriceExact !== null ? Math.round(bestUnitPriceExact) : null,
      avgUnitPriceMinor: avgUnitPriceExact !== null ? Math.round(avgUnitPriceExact) : null,
      maxUnitPriceMinor: maxUnitPriceExact !== null ? Math.round(maxUnitPriceExact) : null,
      latest: {
        id: latest.id,
        amountMinor: latest.amountMinor,
        currency: latest.currency,
        date: latest.date,
        recordedDate: latest.recordedDate,
        channel: latest.channel,
        brand: latest.brand,
        spec: latest.spec,
        quantity: latest.quantity,
        unit: latest.unit,
        quantityKnown: latest.quantityKnown,
        revision: latest.revision,
      },
      channels,
      trend: records.slice(-40).map(r => ({
        id: r.id,
        date: r.date,
        amountMinor: r.amountMinor,
        unitPriceMinor: r.unitPriceMinor,
        quantity: r.quantity,
        unit: r.unit,
        channel: r.channel,
        spec: r.spec,
        revision: r.revision,
      })),
    });
  }

  items.sort((a, b) => {
    const p = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (p !== 0) return p;
    if (a.status === 'alert_high' && b.deltaFromBestPct !== a.deltaFromBestPct) {
      return b.deltaFromBestPct - a.deltaFromBestPct;
    }
    return (b.latest.date || '').localeCompare(a.latest.date || '');
  });

  const bestChannels = [...channelWinCounts.values()]
    .filter(c => c.bestCount > 0)
    .sort((a, b) => b.bestCount - a.bestCount || b.recordCount - a.recordCount)
    .slice(0, 5);

  const alerts = items
    .filter(item => item.status === 'alert_high')
    .slice(0, 6)
    .map(item => ({
      item: item.item,
      currency: item.currency,
      deltaFromBestPct: item.deltaFromBestPct,
      latestAmountMinor: item.latest.amountMinor,
      minAmountMinor: item.minAmountMinor,
      shrinkflation: item.shrinkflation,
      channel: item.latest.channel,
    }));

  return {
    summary: {
      trackedItems: items.length,
      totalRecords,
      newLows: items.filter(i => i.status === 'new_low').length,
      alertCount: items.filter(i => i.status === 'alert_high').length,
      shrinkflationCount: items.filter(i => i.shrinkflation).length,
      currencies: [...currencyTotals.values()].sort((a, b) => b.recordCount - a.recordCount),
      bestChannels,
      alerts,
    },
    items,
  };
}
