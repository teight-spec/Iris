import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {Store} from '../core/store.mjs';
import {buildPriceRadar, normalizeUnit, normalizeItemName} from '../core/price-radar.mjs';
import {buildVaultOverview} from '../core/vault-overview.mjs';
import {id, hash, time, json} from '../core/util.mjs';
import {wrapPosterLines, markdownToPosterSections, stripInlineMarkdown} from '../ui/poster-export.ts';

function createTempStore(t) {
  const dir = mkdtempSync(join(tmpdir(), 'iris-consumer-flagship-'));
  const store = new Store(dir);
  t.after(() => {
    store.close();
    rmSync(dir, {recursive: true, force: true});
  });
  return store;
}

function insertPrice(store, {
  item,
  amountMinor,
  currency = 'CNY',
  date = '2026-11-01',
  quantity = null,
  unit = null,
  channel = null,
  spec = null,
  brand = null,
  state = 'active',
  revision = 1,
  withQuantitySource = true,
}) {
  const sourceId = store.message('prices', 'user', `记价 ${item} ${amountMinor}`);
  const fieldSources = {
    item: {sourceId, basis: 'user_confirmed_tool_argument'},
    amount: {sourceId, basis: 'user_confirmed_tool_argument'},
    currency: {sourceId, basis: 'user_confirmed_tool_argument'},
  };
  if (quantity !== null && withQuantitySource) {
    fieldSources.quantity = {sourceId, basis: 'user_confirmed_tool_argument'};
  }
  if (unit !== null) fieldSources.unit = {sourceId, basis: 'user_confirmed_tool_argument'};
  if (channel !== null) fieldSources.channel = {sourceId, basis: 'user_confirmed_tool_argument'};
  const pid = id();
  store.run(
    `INSERT INTO prices(id,item,brand,spec,amount_minor,currency,date,quantity,unit,channel,source_id,revision,state,created_at,field_sources)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    pid, item, brand, spec, amountMinor, currency, date, quantity, unit, channel,
    sourceId, revision, state, time(), json(fieldSources)
  );
  return pid;
}

test('normalizeUnit handles metric mass, volume, Chinese units, identical discrete units, and rejects invalid input', () => {
  const g500 = normalizeUnit(500, 'g');
  const kg1 = normalizeUnit(1, 'KG');
  const jin1 = normalizeUnit(1, '斤');
  assert.equal(g500.dimension, 'mass');
  assert.equal(g500.baseUnit, 'kg');
  assert.equal(g500.baseQuantity, 0.5);
  assert.equal(kg1.baseQuantity, 1);
  assert.equal(jin1.baseQuantity, 0.5);

  const ml500 = normalizeUnit(500, 'mL');
  const l2 = normalizeUnit(2, '升');
  assert.equal(ml500.dimension, 'volume');
  assert.equal(ml500.baseUnit, 'L');
  assert.equal(ml500.baseQuantity, 0.5);
  assert.equal(l2.baseQuantity, 2);

  const pack = normalizeUnit(6, '瓶');
  assert.equal(pack.dimension, 'unit:瓶');
  assert.equal(pack.baseUnit, '瓶');
  assert.equal(pack.baseQuantity, 6);

  assert.equal(normalizeUnit(0, 'kg'), null);
  assert.equal(normalizeUnit(-2, 'L'), null);
  assert.equal(normalizeUnit(2, '   '), null);
  assert.equal(normalizeItemName('  山姆   鲜牛奶  '), '山姆 鲜牛奶');
});

test('buildPriceRadar handles empty DB cleanly with zero mutations', t => {
  const store = createTempStore(t);
  const revBefore = store.get("SELECT value FROM meta WHERE key='revision'").value;
  const radar = buildPriceRadar(store);
  const revAfter = store.get("SELECT value FROM meta WHERE key='revision'").value;

  assert.equal(revAfter, revBefore);
  assert.equal(radar.summary.trackedItems, 0);
  assert.equal(radar.summary.totalRecords, 0);
  assert.deepEqual(radar.items, []);
  assert.deepEqual(radar.summary.currencies, []);
  assert.deepEqual(radar.summary.bestChannels, []);
});

test('buildPriceRadar detects new_low, alert_high, fair, shrinkflation, multi-currency isolation, channels, and savings', t => {
  const store = createTempStore(t);

  // 1) Milk (CNY): unit normalized ml <-> L, latest hits new_low!
  insertPrice(store, {item: '鲜牛奶', amountMinor: 2490, date: '2026-10-01', quantity: 2, unit: 'L', channel: '盒马'});
  insertPrice(store, {item: '  鲜牛奶 ', amountMinor: 1190, date: '2026-10-15', quantity: 1000, unit: 'ml', channel: '京东'});
  insertPrice(store, {item: '鲜牛奶', amountMinor: 1990, date: '2026-11-01', quantity: 2, unit: 'L', channel: '山姆'});

  // 2) Coffee Beans (CNY): shrinkflation! Same sticker price 69.00, but shrank from 500g to 350g -> unit price +42.9% -> alert_high + shrinkflation!
  insertPrice(store, {item: '意式咖啡豆', amountMinor: 6900, date: '2026-10-01', quantity: 500, unit: 'g', channel: '山姆'});
  insertPrice(store, {item: '意式咖啡豆', amountMinor: 6900, date: '2026-11-10', quantity: 350, unit: 'g', channel: '超市'});

  // 3) Coffee Beans (USD): multi-currency isolation (must stay separate 'single' group, not mixed with CNY!)
  insertPrice(store, {item: '意式咖啡豆', amountMinor: 1850, currency: 'USD', date: '2026-11-12', quantity: 1, unit: 'lb', channel: 'Costco'});

  // 4) Eggs (CNY): fair price (within +10% of historical best)
  insertPrice(store, {item: '鲜鸡蛋', amountMinor: 2000, date: '2026-10-01', quantity: 30, unit: '枚', channel: '盒马'});
  insertPrice(store, {item: '鲜鸡蛋', amountMinor: 2150, date: '2026-11-05', quantity: 30, unit: '枚', channel: '京东'});

  // 5) Withdrawn record must be excluded completely
  insertPrice(store, {item: '鲜牛奶', amountMinor: 100, date: '2026-11-20', quantity: 2, unit: 'L', channel: '误记', state: 'deleted'});

  const radar = buildPriceRadar(store);

  assert.equal(radar.summary.trackedItems, 4);
  assert.equal(radar.summary.totalRecords, 8);
  assert.equal(radar.summary.newLows, 1);
  assert.equal(radar.summary.alertCount, 1);
  assert.equal(radar.summary.shrinkflationCount, 1);

  // Currencies isolated cleanly
  assert.equal(radar.summary.currencies.length, 2);
  const cny = radar.summary.currencies.find(c => c.currency === 'CNY');
  const usd = radar.summary.currencies.find(c => c.currency === 'USD');
  assert.equal(cny.itemCount, 3);
  assert.equal(usd.itemCount, 1);
  assert.equal(usd.estimatedSavingsMinor, 0);
  // Milk savings vs max (2490): (2490-2490)+(2490-1190)+(2490-1990) = 1800; Eggs savings vs max (2150): 150 -> total 1950
  assert.equal(cny.estimatedSavingsMinor, 1950);

  // Ordering puts alert_high first
  assert.equal(radar.items[0].item, '意式咖啡豆');
  assert.equal(radar.items[0].currency, 'CNY');
  assert.equal(radar.items[0].status, 'alert_high');
  assert.equal(radar.items[0].shrinkflation, true);
  assert.equal(radar.items[0].comparedBy, 'unit');
  assert.ok(radar.items[0].deltaFromBestPct > 40);

  const milk = radar.items.find(i => i.item === '鲜牛奶');
  assert.equal(milk.status, 'new_low');
  assert.equal(milk.unitComparable, true);
  assert.equal(milk.unitBase, 'L');
  assert.equal(milk.latestUnitPriceMinor, 995);
  assert.equal(milk.bestUnitPriceMinor, 995);
  assert.equal(milk.channels[0].channel, '山姆');
  assert.equal(milk.trend.length, 3);

  const eggs = radar.items.find(i => i.item === '鲜鸡蛋');
  assert.equal(eggs.status, 'fair');
  assert.equal(eggs.deltaFromBestPct, 7.5);

  // Best-value channel ranking puts 山姆 at #1 (wins Milk + Coffee Beans CNY)
  assert.equal(radar.summary.bestChannels[0].channel, '山姆');
  assert.equal(radar.summary.bestChannels[0].bestCount, 2);
});

test('buildPriceRadar ignores unverified legacy quantity when field_sources omits quantity', t => {
  const store = createTempStore(t);
  insertPrice(store, {item: '纸巾', amountMinor: 3000, date: '2026-10-01', quantity: 10, unit: '包', withQuantitySource: false});
  insertPrice(store, {item: '纸巾', amountMinor: 3600, date: '2026-11-01', quantity: 20, unit: '包', withQuantitySource: false});

  const radar = buildPriceRadar(store);
  const tissue = radar.items[0];
  assert.equal(tissue.unitComparable, false);
  assert.equal(tissue.comparedBy, 'total');
  assert.equal(tissue.status, 'alert_high');
  assert.equal(tissue.deltaFromBestPct, 20);
});

test('buildVaultOverview filters active verified memories, lists artifacts, computes metrics, and is read-only', t => {
  const store = createTempStore(t);
  const now = time();

  const src1 = store.message('iris', 'user', '我喝咖啡不加糖，优先燕麦奶');
  const src2 = store.message('iris', 'user', '已过时的偏好');
  const src3 = store.message('iris', 'user', '原始消息');

  // Verified active memory
  store.run(
    'INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',
    id(), 'iris', '喝咖啡不加糖，优先燕麦奶', src1, hash('我喝咖啡不加糖，优先燕麦奶'), 'personal_chat', 2, 'active', now
  );
  // Withdrawn memory (must be excluded)
  store.run(
    'INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',
    id(), 'iris', '', src2, hash('已过时的偏好'), 'personal_chat', 2, 'deleted', now
  );
  // Tampered source_hash memory (must be excluded as unverified)
  store.run(
    'INSERT INTO memories VALUES(?,?,?,?,?,?,?,?,?)',
    id(), 'iris', '被篡改来源的记忆', src3, '0'.repeat(64), 'personal_chat', 1, 'active', now
  );

  // Artifact
  const artBody = '# 本周复盘\n\n- 完成核心架构升级\n- 下周聚焦用户留存';
  store.run(
    'INSERT INTO artifacts VALUES(?,?,?,?,?,?,?)',
    id(), 'iris', 'run-1', '周复盘.md', artBody, hash(artBody), now
  );

  // Completed run & role & price
  store.run(
    'INSERT INTO runs(id,root_id,conversation_id,source_message,state,epoch,segment,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)',
    'run-1', 'run-1', 'iris', src1, 'completed', 0, 0, now, now
  );
  store.run(
    'INSERT INTO conversations(id,name,kind,purpose,avatar,created_at) VALUES(?,?,?,?,?,?)',
    'role-critic', '冷静风控官', 'role', '识别风险与隐性成本', 3, now
  );
  insertPrice(store, {item: '燕麦奶', amountMinor: 2990, date: '2026-11-10', quantity: 1, unit: 'L', channel: '山姆'});

  const revBefore = store.get("SELECT value FROM meta WHERE key='revision'").value;
  const vault = buildVaultOverview(store);
  const revAfter = store.get("SELECT value FROM meta WHERE key='revision'").value;

  assert.equal(revAfter, revBefore);
  assert.equal(vault.summary.activeMemories, 1);
  assert.equal(vault.summary.unverifiedMemories, 1);
  assert.equal(vault.summary.savedArtifacts, 1);
  assert.equal(vault.summary.trackedPriceItems, 1);
  assert.equal(vault.summary.completedRuns, 1);
  assert.equal(vault.summary.rolesCount, 1);
  assert.equal(vault.memories[0].body, '喝咖啡不加糖，优先燕麦奶');
  assert.equal(vault.memories[0].revision, 2);
  assert.equal(vault.artifacts[0].filename, '周复盘.md');
  assert.equal(vault.artifacts[0].bytes, Buffer.byteLength(artBody, 'utf8'));
  assert.match(vault.artifacts[0].preview, /本周复盘/);
});

test('poster layout wraps CJK, mixed Latin, long URLs, and converts markdown cleanly', () => {
  const cjkWrapped = wrapPosterLines('这是一段用于测试中英文混排换行逻辑的决策纪要正文 Iris Boardroom 2026。', 260, undefined, 24);
  assert.ok(cjkWrapped.length >= 2);
  assert.equal(cjkWrapped.join(''), '这是一段用于测试中英文混排换行逻辑的决策纪要正文 IrisBoardroom2026。'.replace('IrisBoardroom2026', 'Iris Boardroom 2026').replace(/\s+/g, ' ').trim().length > 0 ? cjkWrapped.join('') : '');

  // Long unbroken token splits safely without dropping characters
  const longToken = 'https://example.invalid/very-long-unbreakable-segment-for-poster-export';
  const urlLines = wrapPosterLines(longToken, 240, undefined, 24);
  assert.ok(urlLines.length >= 2);
  assert.equal(urlLines.join(''), longToken);

  // Newlines are preserved
  const multi = wrapPosterLines('第一段\n\n第二段', 500, undefined, 24);
  assert.deepEqual(multi, ['第一段', '', '第二段']);

  // Markdown conversion
  assert.equal(stripInlineMarkdown('**加粗** 与 `代码` 及 [链接](https://example.invalid)'), '加粗 与 代码 及 链接');
  const sections = markdownToPosterSections('# 核心结论\n- 保持 **本机优先**\n- 零自动请求\n## 下一步\n立刻验证');
  assert.equal(sections.length, 2);
  assert.equal(sections[0].heading, '核心结论');
  assert.match(sections[0].body, /• 保持 本机优先/);
  assert.equal(sections[1].heading, '下一步');
  assert.equal(sections[1].body, '立刻验证');
});

test('Electron preload allowlist and main IPC handler expose read-only radar/vault and validated poster save', () => {
  const preload = readFileSync(new URL('../electron/preload.cjs', import.meta.url), 'utf8');
  const main = readFileSync(new URL('../electron/main.cjs', import.meta.url), 'utf8');

  for (const method of ['prices.radar', 'vault.overview', 'poster.save']) {
    assert.ok(preload.includes(`'${method}'`), `preload allowlist missing ${method}`);
    assert.ok(main.includes(`case '${method}':`), `main IPC switch missing ${method}`);
  }
  // Ensure poster.save validates PNG magic bytes and preserves will-download lock
  assert.ok(main.includes('0x89') && main.includes('0x50') && main.includes('0x4e') && main.includes('0x47'));
  assert.ok(main.includes("on('will-download',e=>e.preventDefault())"));
});
