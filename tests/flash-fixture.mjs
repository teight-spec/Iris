import {createServer} from 'node:http';
import {createHash,randomUUID} from 'node:crypto';
/** Synthetic loopback protocol oracle. Never logs/stores reasoning plaintext. */
export async function startFlashProvider(){
 const expected=new Map(),observations=[],requests=[];let counter=0;
 const digest=s=>createHash('sha256').update(s).digest('hex');
 const server=createServer(async(req,res)=>{let raw='';for await(const b of req)raw+=b;let body;try{body=JSON.parse(raw);}catch{res.writeHead(400).end();return;}
 const messages=body.messages??[],assistant=messages.filter(m=>m.role==='assistant');let valid=true;
 for(const m of assistant){const signature=JSON.stringify({content:m.content??'',tool_calls:m.tool_calls??null}),known=expected.get(signature);if(!known||digest(m.reasoning_content??'')!==known)valid=false;}
 observations.push({assistantCount:assistant.length,replayValid:valid,toolsPresent:!!body.tools?.length,thinkingEnabled:body.thinking?.type==='enabled'});requests.push({model:body.model,count:messages.length,replayValid:valid});
 if(!valid&&messages.at(-1)?.role==='tool'){res.writeHead(400,{'content-type':'application/json'}).end(JSON.stringify({error:{message:'synthetic replay contract mismatch'}}));return;}
 res.writeHead(200,{'content-type':'text/event-stream'});const emit=x=>res.write('data: '+JSON.stringify(x)+'\n\n'),chunk=delta=>emit({choices:[{index:0,delta,finish_reason:null}]});
 const finish=()=>{emit({choices:[],usage:{prompt_tokens:240,completion_tokens:90,prompt_cache_hit_tokens:180,prompt_cache_miss_tokens:60,prompt_tokens_details:{cached_tokens:180}}});res.end('data: [DONE]\n\n');};
 const marker='fictional_'+randomUUID(),reason=()=>{chunk({reasoning_content:marker.slice(0,17)});chunk({reasoning_content:marker.slice(17)});};
 const reply=content=>{reason();chunk({content});expected.set(JSON.stringify({content,tool_calls:null}),digest(marker));emit({choices:[{index:0,delta:{},finish_reason:'stop'}]});finish();};
 const user=messages.findLast(m=>m.role==='user')?.content??'',last=messages.at(-1);
 if(user.includes('断流')){reason();chunk({content:'合成中断片段'});setTimeout(()=>res.destroy(),80);return;}
 if(last?.role==='tool'){reply('工单已经保存为附件，验收条件与负责人明确。');return;}
 if(user.includes('生成工单')){const call={id:'synthetic_work_'+(++counter),type:'function',function:{name:'create_artifact',arguments:JSON.stringify({filename:'周末整理工单.md',body:'# 周末整理工单\n\n目标：整理书架。\n负责人：本人。\n验收：书籍分类，保留待确认清单。'})}};reason();chunk({tool_calls:[{index:0,...call,function:{name:call.function.name,arguments:call.function.arguments.slice(0,14)}}]});chunk({tool_calls:[{index:0,function:{arguments:call.function.arguments.slice(14)}}]});expected.set(JSON.stringify({content:'',tool_calls:[call]}),digest(marker));emit({choices:[{index:0,delta:{},finish_reason:'tool_calls'}]});finish();return;}
 reply(user.includes('回顾')?'本轮回顾：整理书架工单已保存，负责人本人。':'收到：周末整理书架，负责人本人。');
 });await new Promise(r=>server.listen(0,'127.0.0.1',r));return {endpoint:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',requests,observations,close:()=>new Promise(r=>{server.close(r);server.closeAllConnections();})};
}
