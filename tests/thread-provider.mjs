import {createServer} from 'node:http';

// Deliberately deterministic local service for the R7 acceptance journey. Never bundled.
export async function startThreadProvider(){
  const requests=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req){raw+=part;if(Buffer.byteLength(raw)>200000){res.writeHead(413).end();return;}}
    const payload=JSON.parse(raw);requests.push(payload);
    res.writeHead(200,{'content-type':'text/event-stream'});
    const emit=x=>res.write('data: '+JSON.stringify(x)+'\n\n');
    const delta=d=>emit({choices:[{index:0,delta:d,finish_reason:null}]});
    const finish=reason=>{emit({choices:[{index:0,delta:{},finish_reason:reason}]});emit({choices:[],usage:{prompt_tokens:180,completion_tokens:47}});res.end('data: [DONE]\n\n');};
    const answer=content=>{delta({content});finish('stop');};
    const propose=list=>{list.forEach(([name,args],index)=>delta({tool_calls:[{index,id:'sample_'+requests.length+'_'+index,type:'function',function:{name,arguments:JSON.stringify(args)}}]}));finish('tool_calls');};
    const user=payload.messages.findLast(m=>m.role==='user')?.content??'';
    const last=payload.messages.at(-1);
    const result=last.role==='tool'?JSON.parse(last.content):null;
    if(result?.memoryId) return answer('交付日和文件格式已经分别记下。');
    if(result?.artifactId) return answer('这份校样安排已保存，你可以在附件里核对交付时间与格式。');
    if(user.includes('换一个话题')) return answer('我们从这里开始。');
    if(user.includes('没有开放的排版工具')) return propose([['sample_layout_choice',{theme:'paper'}]]);
    if(user.includes('样例笔记索引')) return propose([['mcp_call',{toolName:'search_notes',inputJson:JSON.stringify({query:'校样交付'})}]]);
    if(user.includes('记住我的交付偏好')) return propose([['remember',{body:'校样交付：周一上午'}],['remember',{body:'校样格式：PDF'}]]);
    if(user.includes('只查询本连接可用')) return result ? answer('这次检索返回 '+result.items.length+' 条记录。') : propose([['recall',{query:'校样'}]]);
    if(user.includes('校样安排')||user.includes('任务修订')){
      if(!result) return propose([['recall',{query:'校样'}]]);
      const day=result.items.find(m=>m.body.includes('交付'))?.body,format=result.items.find(m=>m.body.includes('格式'))?.body;
      if(!day||!format) return answer('当前范围内缺少日期或格式，无法完成这份安排。');
      const revised=day.includes('周三');
      return propose([['create_artifact',{filename:revised?'校样安排-修订.md':'校样安排.md',
        body:'# 校样交付安排\n\n'+day+'。'+format+'。\n\n1. 交付前完成文字核对。\n2. 导出经确认的格式。\n3. 复查页码后留存本机副本。'}]]);
    }
    return answer('这是隔离验收服务的回复。');
  });
  await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});
  return {endpoint:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',requests,
    close:()=>new Promise(resolve=>{server.close(resolve);server.closeAllConnections();})};
}
