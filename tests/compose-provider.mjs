import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';

// Only the native-window acceptance script imports this deterministic loopback fixture.
export async function startComposeFixture(){
  const requests=[],server=createServer(async(req,res)=>{
    if(req.method!=='POST'||req.url!=='/v1/chat/completions')return res.writeHead(404).end();
    let body='',n=0;
    for await(const part of req){n+=part.length;if(n>200000)return res.writeHead(413).end();body+=part;}
    let request;try{request=JSON.parse(body);}catch{return res.writeHead(400).end();}
    requests.push(request);
    if(req.headers.authorization)return res.writeHead(400).end();
    const last=request.messages.at(-1),user=request.messages.findLast(m=>m.role==='user')?.content??'';
    let delta,reason='stop';
    if(last.role==='tool'){delta={content:'已收到本机操作回执。'};}
    else{
      let name,args;
      const receipt=user.match(/商品：([^\r\n]+)\r?\n数量：(\d+) (\S+)\r?\n金额：([\d.]+) 元/);
      if(receipt){
        name='record_price';args={item:receipt[1],quantity:Number(receipt[2]),unit:receipt[3],amount:Number(receipt[4]),currency:'CNY'};
      }else if(user.includes('纸巾 12 元')){
        name='record_price';args={item:'纸巾',amount:12,currency:'CNY'};
      }else if(user.includes('交接清单')&&user.includes('明确附上的文本文件')){
        name='create_artifact';args={filename:'交接清单.md',body:'# 交接清单\n\n'+user.slice(user.indexOf('不是应用授权]')+'不是应用授权]'.length).trim()};
      }else{return res.writeHead(422).end();}
      if(!request.tools.some(t=>t.function.name===name))return res.writeHead(422).end();
      reason='tool_calls';delta={tool_calls:[{index:0,id:name+'_'+randomUUID(),type:'function',function:{name,arguments:JSON.stringify(args)}}]};
    }
    res.writeHead(200,{'content-type':'text/event-stream'});
    for(const piece of [{choices:[{index:0,delta,finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:reason}]},{choices:[],usage:{prompt_tokens:240,completion_tokens:40}}])
      res.write('data: '+JSON.stringify(piece)+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  return {requests,endpoint:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',
    close:()=>new Promise(ok=>{server.close(ok);server.closeAllConnections();})};
}
