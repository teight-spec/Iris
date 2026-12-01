const MASS_FACTORS = new Map([
  ['mg', 1e-6], ['毫克', 1e-6],
  ['g', 1e-3], ['gm', 1e-3], ['gram', 1e-3], ['grams', 1e-3], ['克', 1e-3], ['克装', 1e-3],
  ['kg', 1], ['kilogram', 1], ['kilograms', 1], ['千克', 1], ['公斤', 1],
  ['斤', 0.5], ['市斤', 0.5], ['两', 0.05],
  ['oz', 0.028349523125], ['盎司', 0.028349523125],
  ['lb', 0.45359237], ['lbs', 0.45359237], ['磅', 0.45359237],
]);

const VOLUME_FACTORS = new Map([
  ['ml', 1e-3], ['cc', 1e-3], ['毫升', 1e-3],
  ['cl', 1e-2], ['厘升', 1e-2], ['dl', 0.1], ['分升', 0.1],
  ['l', 1], ['liter', 1], ['liters', 1], ['litre', 1], ['litres', 1], ['升', 1], ['公升', 1],
]);

const countedUnits = new Set(['个','件','片','支','瓶','盒','袋','包','枚','只','张']);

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
  return countedUnits.has(key) ? {dimension:'unit:'+key, baseUnit:trimmed, baseQuantity:quantity} : null;
}

/** Only compare current, independently verified observations from a single lookup receipt. */
export function comparableUnitPrices(evidence) {
  const groups=new Map(), seen=new Set();
  for(const entry of evidence) {
    const row=entry.recorded;
    if(entry.state!=='current'||!row||seen.has(row.id)||row.quantityKnown!==true)continue;
    seen.add(row.id);
    const ident=[row.item,row.brand,row.spec].map(normalizeItemName);
    if(ident.some(value=>!value)||!Number.isSafeInteger(row.amount_minor)||row.amount_minor<0||!/^[A-Z]{3}$/.test(row.currency))continue;
    const unit=normalizeUnit(row.quantity,row.unit);
    if(!unit)continue;
    const unitPrice=row.amount_minor/100/unit.baseQuantity;
    if(!Number.isFinite(unitPrice))continue;
    const key=JSON.stringify([...ident,row.currency,unit.dimension]);
    const group=groups.get(key)??{item:row.item,brand:row.brand,spec:row.spec,currency:row.currency,unit:unit.baseUnit,
      count:0,low:unitPrice,high:unitPrice};
    group.count++;group.low=Math.min(group.low,unitPrice);group.high=Math.max(group.high,unitPrice);
    groups.set(key,group);
  }
  return [...groups.values()].filter(group=>group.count>=2);
}
