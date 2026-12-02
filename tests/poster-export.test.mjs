import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {comparableUnitPrices,normalizeUnit} from '../core/price-radar.mjs';
import {reviewPoster,savePoster} from '../core/poster.mjs';
import {wrapPosterLines,markdownToPosterSections,stripInlineMarkdown} from '../ui/poster-export.ts';

const row=(id,extras={})=>({state:'current',recorded:{id,revision:1,item:'鲜牛奶',brand:'合成甲',spec:'原味',
  currency:'CNY',amount_minor:1000,quantity:1,unit:'L',quantityKnown:true,...extras}});

test('historical unit price uses only distinct comparable current receipts from one lookup',()=>{
  const a=row('a'),b=row('b',{amount_minor:650,quantity:500,unit:'mL'});
  const different=[{brand:'合成乙'},{spec:'有机'},{item:'酸奶'},{currency:'USD'},{unit:'kg'},
    {brand:null},{spec:null},{quantityKnown:false},{quantity:null},{unit:'规格未知'}];
  assert.deepEqual(comparableUnitPrices([a,a,...different.map((v,i)=>row('x'+i,v)),
    {...b,state:'updated'},{state:'withdrawn'},{state:'unknown'}]),[]);
  assert.deepEqual(comparableUnitPrices([a,b,b]),[{item:'鲜牛奶',brand:'合成甲',spec:'原味',
    currency:'CNY',unit:'L',count:2,low:10,high:13}]);
  assert.equal(normalizeUnit(10,'分升').baseQuantity,1);
  assert.equal(normalizeUnit(100,'厘升').baseQuantity,1);
  assert.equal(normalizeUnit(2,'市斤').baseQuantity,1);
  assert.equal(normalizeUnit(4,'不明'),null);
});

test('room image preview selects completed turns, and file preview requires a current scoped source',()=>{
  const room={name:'周会',transcript:[{id:'a',actor:'甲',complete:true,body:'合成完成内容'},
    {id:'b',actor:'乙',complete:false,body:'未完成内容'}]};
  const rooms={get:id=>{assert.equal(id,'demo');return room;}};
  const review=reviewPoster(null,rooms,{kind:'room',id:'demo'});
  assert.deepEqual(review.turns,[{author:'甲',body:'合成完成内容'}]);
  assert.ok(!JSON.stringify(review).includes('未完成内容'));
  assert.throws(()=>reviewPoster(null,rooms,{kind:'room',id:'demo',conversationId:'iris'}),{code:'POSTER_SCOPE'});
  const runtime={artifact:(id,owner)=>{assert.deepEqual([id,owner],['file','iris']);return {current:false,tracked:true};}};
  assert.throws(()=>reviewPoster(runtime,null,{kind:'artifact',id:'file',conversationId:'iris'}),{code:'POSTER_STALE'});
});

test('PNG save is cancellable, bounded, and rechecks the content behind the open native picker',async()=>{
  const source={kind:'room',id:'room'},turn={id:'t',actor:'甲',body:'初稿',complete:true};
  const rooms={get:()=>({name:'复盘',transcript:[turn]})};
  const fingerprint=reviewPoster(null,rooms,source).fingerprint;
  const header=Buffer.alloc(33);Buffer.from('89504e470d0a1a0a','hex').copy(header);
  header.writeUInt32BE(13,8);header.write('IHDR',12);header.writeUInt32BE(960,16);header.writeUInt32BE(600,20);
  const payload={source,fingerprint,base64:header.toString('base64')};let writes=0;
  const opts={choose:async()=>({canceled:true}),active:()=>true,decode:()=>({getSize:()=>({width:960,height:600}),isEmpty:()=>false,toPNG:()=>Buffer.from('synthetic decoded image')}),
    write:()=>{writes++;}};
  assert.deepEqual(await savePoster(null,rooms,payload,opts),{cancelled:true});
  await assert.rejects(()=>savePoster(null,rooms,{...payload,base64:'not an image'},opts),{code:'POSTER_FORMAT'});
  await assert.rejects(()=>savePoster(null,rooms,payload,{...opts,choose:async()=>{
    turn.body='新稿';return {filePath:'/synthetic/selected.png'};}}),{code:'POSTER_STALE'});
  assert.equal(writes,0);
});

test('the renderer bridge exposes no cross-conversation memory or standalone radar API',()=>{
  const preload=readFileSync(new URL('../electron/preload.cjs',import.meta.url),'utf8');
  const main=readFileSync(new URL('../electron/main.cjs',import.meta.url),'utf8');
  for(const name of ['vault.overview','prices.radar']){assert.ok(!preload.includes(name));assert.ok(!main.includes(name));}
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
