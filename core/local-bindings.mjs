import http from 'node:http';
import https from 'node:https';
import {hash,fail,object,text,time} from './util.mjs';
import {profileInput} from './provider.mjs';

export const LOCAL_IDENTITIES=new Map([
 ['future:sarah','Sarah'],['future:eliza','Eliza'],['future:vesper','Vesper'],['future:pip','Pip'],
]);
const KEY='local_model_bindings';

export function localEndpoint(value) {
 let url;
 try{url=new URL(text(value,2048));}catch{fail('LOCAL_ENDPOINT','请填写完整的本机 Chat Completions 地址');}
 const host=url.hostname.toLowerCase();
 if(!['http:','https:'].includes(url.protocol)||url.username||url.password||
    value.includes('?')||value.includes('#')||
    !['/v1/chat/completions','/chat/completions'].includes(url.pathname)||
    !(host==='localhost'||host==='[::1]'||/^127(?:\.\d{1,3}){3}$/.test(host)))
  fail('LOCAL_ENDPOINT','具名模型仅接受无凭据的字面回环 Chat Completions 地址');
 if(host==='localhost')url.hostname='127.0.0.1';
 return url.href;
}

function exactModel(value) {
 if(typeof value!=='string'||!value.trim()||value!==value.trim()||value.length>150||/[\u0000-\u001f\u007f]/.test(value))
  fail('LOCAL_MODEL_ID','请填写服务实际列出的精确模型 ID');
 return value;
}

/** Catalog verification only. Never starts a model or sends a prompt or a credential. */
export async function verifyLocalModel(endpoint,model) {
 endpoint=localEndpoint(endpoint);
 model=exactModel(model);
 const url=new URL('/v1/models',endpoint);
 return new Promise((resolve,reject)=>{
  let settled=false;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),5000);
  const finish=(error)=>{
   if(settled)return;
   settled=true;
   clearTimeout(timer);
   error?reject(error):resolve({endpoint,model});
  };
  const request=(url.protocol==='https:'?https:http).request(url,{
   method:'GET',agent:false,signal:controller.signal,headers:{accept:'application/json'},
  },response=>{
   if(response.statusCode>=300&&response.statusCode<400){
    response.destroy();
    finish(Object.assign(new Error('本机模型核验不跟随重定向'),{code:'LOCAL_BINDING_REDIRECT'}));
    return;
   }
   if(response.statusCode!==200){
    response.destroy();
    finish(Object.assign(new Error('本机服务没有返回模型目录'),{code:'LOCAL_BINDING_HTTP'}));
    return;
   }
   const decoder=new TextDecoder('utf-8',{fatal:true});
   let bytes=0,body='';
   response.on('data',chunk=>{
    bytes+=chunk.length;
    if(bytes>65536){
     finish(Object.assign(new Error('本机模型目录超过64KB'),{code:'LOCAL_BINDING_LIMIT'}));
     response.destroy();
     return;
    }
    try{body+=decoder.decode(chunk,{stream:true});}
    catch{finish(Object.assign(new Error('本机模型目录格式无效'),{code:'LOCAL_BINDING_FORMAT'}));response.destroy();}
   });
   response.on('end',()=>{
    if(settled)return;
    try{
     body+=decoder.decode();
     const catalog=JSON.parse(body);
     if(!Array.isArray(catalog.data)||catalog.data.length>128||
        catalog.data.some(item=>!item||typeof item.id!=='string'||item.id.length>150)||
        catalog.data.filter(item=>item.id===model).length!==1)
      fail('LOCAL_MODEL_MISSING','服务目录没有唯一匹配的精确模型 ID');
     finish();
    }catch(error){finish(Object.assign(new Error('本机模型目录无法核验指定 ID'),
     {code:error.code==='LOCAL_MODEL_MISSING'?error.code:'LOCAL_BINDING_FORMAT'}));}
   });
   response.on('error',()=>finish(Object.assign(new Error('本机模型目录连接中断'),{code:'LOCAL_BINDING_NETWORK'})));
   response.on('aborted',()=>finish(Object.assign(new Error('本机模型目录连接中断'),{code:'LOCAL_BINDING_NETWORK'})));
   response.on('close',()=>{if(!settled)finish(Object.assign(new Error('本机模型目录连接中断'),{code:'LOCAL_BINDING_NETWORK'}));});
  });
  request.on('error',()=>finish(Object.assign(new Error('本机模型服务不可达或核验超时，未绑定'),
   {code:controller.signal.aborted?'LOCAL_BINDING_TIMEOUT':'LOCAL_BINDING_NETWORK'})));
  request.end();
 });
}

export class LocalBindings {
 constructor(store) {
  this.store=store;
  this.records=new Map();
  this.generations=new Map();
  this.checking=new Set();
  const saved=store.get('SELECT value FROM meta WHERE key=?',KEY);
  if(!saved)return;
  try{
   const value=JSON.parse(saved.value);
   if(value.format!==1||!Array.isArray(value.bindings)||value.bindings.length>4)return;
   const models=new Set();
   for(const row of value.bindings){
    if(!LOCAL_IDENTITIES.has(row.identityId)||this.records.has(row.identityId)||models.has(row.model)||
       localEndpoint(row.endpoint)!==row.endpoint||exactModel(row.model)!==row.model||
       !Number.isFinite(Date.parse(row.verifiedAt))||
       (row.revision!==undefined&&(!Number.isSafeInteger(row.revision)||row.revision<1))||
       row.fingerprint!==hash({identityId:row.identityId,endpoint:row.endpoint,model:row.model,verifiedAt:row.verifiedAt,
        ...(row.revision!==undefined?{revision:row.revision}:{})})){
     this.records.clear();return;
    }
    models.add(row.model);
    this.records.set(row.identityId,{identityId:row.identityId,endpoint:row.endpoint,
     model:row.model,verifiedAt:row.verifiedAt,fingerprint:row.fingerprint,
     ...(row.revision!==undefined?{revision:row.revision}:{})});
    this.generations.set(row.identityId,row.revision??0);
   }
  }catch{this.records.clear();}
 }
 save() {
  const write=()=>{
   this.store.run('INSERT INTO meta VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value',KEY,
    JSON.stringify({format:1,bindings:[...this.records.values()]}));
   this.store.bump();
  };
  if(this.store.db?.isTransaction)write();
  else this.store.tx(write);
 }
 list() {
  return {bindings:[...LOCAL_IDENTITIES].map(([identityId,name])=>{
   const record=this.records.get(identityId);
   return {identityId,name,endpoint:record?.endpoint??null,model:record?.model??null,
    verifiedAt:record?.verifiedAt??null,fingerprint:record?.fingerprint??null,
    available:!!record&&!this.checking.has(identityId),checking:this.checking.has(identityId),
    verification:record?'explicit_models_catalog':null};
  })};
 }
 get(identityId) {
  const record=this.records.get(identityId);
  return record&&!this.checking.has(identityId)?{...record}:null;
 }
 async bind(raw) {
  object(raw,['identityId','endpoint','model']);
  if(!LOCAL_IDENTITIES.has(raw.identityId))fail('LOCAL_IDENTITY','请选择已定义的具名本机模型');
  const endpoint=localEndpoint(raw.endpoint),model=exactModel(raw.model);
  const generation=(this.generations.get(raw.identityId)??0)+1;
  this.generations.set(raw.identityId,generation);
  this.checking.add(raw.identityId);
  try{
   await verifyLocalModel(endpoint,model);
   if(this.generations.get(raw.identityId)!==generation)fail('LOCAL_BINDING_CHANGED','核验期间绑定已改变，没有应用过期结果');
   if([...this.records.values()].some(row=>row.identityId!==raw.identityId&&row.model===model))
    fail('LOCAL_MODEL_DUPLICATE','同一个精确模型 ID 不能冒充多个具名模型');
   const verifiedAt=time();
   const record={identityId:raw.identityId,endpoint,model,verifiedAt,revision:generation};
   record.fingerprint=hash(record);
   const previous=this.records.get(raw.identityId);
   this.records.set(raw.identityId,record);
   try{this.save();}catch(error){previous?this.records.set(raw.identityId,previous):this.records.delete(raw.identityId);throw error;}
   return {...record,name:LOCAL_IDENTITIES.get(raw.identityId)};
  }finally{
   if(this.generations.get(raw.identityId)===generation)this.checking.delete(raw.identityId);
  }
 }
 unbind(raw) {
  object(raw,['identityId']);
  if(!LOCAL_IDENTITIES.has(raw.identityId))fail('LOCAL_IDENTITY','请选择已定义的具名本机模型');
  this.generations.set(raw.identityId,(this.generations.get(raw.identityId)??0)+1);
  this.checking.delete(raw.identityId);
  const previous=this.records.get(raw.identityId);
  this.records.delete(raw.identityId);
  try{this.save();}catch(error){if(previous)this.records.set(raw.identityId,previous);throw error;}
  return {unbound:true,identityId:raw.identityId};
 }
}

export function localBindingProfile(binding) {
 return profileInput({endpoint:binding.endpoint,model:binding.model,inputPrice:0,outputPrice:0,
  contextTokens:16000,outputTokens:1024,allowLoopback:true});
}
