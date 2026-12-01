import {object,text,fail,parse} from './util.mjs';
import {connectionFloor,priceScopeSQL} from './connection-scope.mjs';

const LIMIT=20;
const PROBE=LIMIT+1;
const BYTES=6000;

function optionalText(value,max) {
 if(value===null||value===undefined)return null;
 text(value,max);
 return value;
}

function fieldsOf(row) {
 if(row.field_sources===undefined)return null;
 try {
  const fields=typeof row.field_sources==='string'?parse(row.field_sources):row.field_sources;
  return fields&&typeof fields==='object'&&!Array.isArray(fields)?fields:null;
 } catch { return null; }
}

/** One canonical model observation for both a live row and its immutable receipt. */
export function priceObservation(row) {
 if(!row||typeof row!=='object'||Array.isArray(row)||
    typeof row.id!=='string'||!row.id||row.id.length>100||
    !Number.isSafeInteger(row.revision)||row.revision<1||
    !Number.isSafeInteger(row.amount_minor)||row.amount_minor<0||row.amount_minor>10000000000||
    typeof row.currency!=='string'||!/^[A-Z]{3}$/.test(row.currency))
  fail('PRICE_RECORD_INVALID','价格记录的金额、币种或版本无法核验');
 text(row.item,200);
 const item=row.item;
 const brand=optionalText(row.brand,200);
 const spec=optionalText(row.spec,200);
 const rawUnit=optionalText(row.unit,40);
 const channel=optionalText(row.channel,200);
 const date=optionalText(row.date,10);
 const rawQuantity=row.quantity??null;
 if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date))||
    new Date(date).toISOString().slice(0,10)!==date))
  fail('PRICE_RECORD_INVALID','价格记录的日期无法核验');
 if(rawQuantity!==null&&(typeof rawQuantity!=='number'||!Number.isFinite(rawQuantity)||
    rawQuantity<=0||rawQuantity>100000))
  fail('PRICE_RECORD_INVALID','价格记录的数量无法核验');
 const fields=fieldsOf(row);
 const quantityKnown=rawQuantity!==null&&(fields?
  typeof fields.quantity?.sourceId==='string'&&!!fields.quantity.sourceId:
  row.field_sources===undefined&&row.quantityKnown===true);
 // Legacy defaults must not become model evidence for a quantity or unit price.
 const quantity=quantityKnown?rawQuantity:null;
 const unit=quantityKnown?rawUnit:null;
 // Keep this exact property order for observation/receipt hashes. Exclude raw provenance.
 return {id:row.id,revision:row.revision,item,brand,spec,amount_minor:row.amount_minor,
  amount:row.amount_minor/100,currency:row.currency,date,quantity,unit,channel,quantityKnown};
}

const literal=value=>'%'+value.replace(/[\\%_]/g,'\\$&')+'%';

/** Local, scope-first, bounded query. Coverage never counts invisible rows. */
export function queryPrices(store,run,args) {
 object(args,['query','channel']);
 const query=text(args.query,1000);
 const terms=query.split(/\s+/u);
 const channel=args.channel===undefined?null:text(args.channel,200);
 if(terms.length>12)fail('PRICE_QUERY_LIMIT','请将商品关键词缩短到十二项以内');
 const owner=store.conversation(text(run?.conversation_id,100));
 if(!['main','price'].includes(owner.kind))fail('TOOL_DENIED','这个会话不能查询成交记录');
 connectionFloor(store,owner.id);
 const searchable="(p.item||' '||COALESCE(p.brand,'')||' '||COALESCE(p.spec,'')||' '||COALESCE(p.channel,''))";
 const clauses=terms.map(()=>`${searchable} LIKE ? ESCAPE '\\'`);
 const params=terms.map(literal);
 if(channel!==null) {
  clauses.push("COALESCE(p.channel,'') LIKE ? ESCAPE '\\'");
  params.push(literal(channel));
 }
 // All source filtering precedes the coverage probe. Hidden rows cannot consume it.
 const rows=store.all(`SELECT p.* FROM prices p WHERE p.state='active' AND ${priceScopeSQL} AND ${clauses.join(' AND ')} ORDER BY p.rowid DESC LIMIT ${PROBE}`,...params);
 const observations=rows.map(priceObservation);
 const exhausted=rows.length<PROBE;
 const result={items:[],hasMore:false,omittedAtLeast:0,omitted:0,bounded:true,
  order:'recorded_desc',kind:'历史成交记录，不是当前报价；按最近记入排序，不代表最近购买；数量未知不能比较单位价'};
 function coverage() {
  result.omittedAtLeast=observations.length-result.items.length;
  result.hasMore=result.omittedAtLeast>0;
  // A full probe cannot establish the total. null avoids a false exact count.
  result.omitted=exhausted?result.omittedAtLeast:null;
 }
 for(const observation of observations.slice(0,LIMIT)) {
  result.items.push(observation);
  coverage();
  if(Buffer.byteLength(JSON.stringify(result),'utf8')>BYTES) {
   result.items.pop();
   coverage();
   break;
  }
 }
 coverage();
 return result;
}
