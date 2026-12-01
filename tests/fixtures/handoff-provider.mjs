import {chatStream} from '../../core/provider.mjs';

export const originalConstraint = '本批交货日为2026-12-18，每箱7件。';
export const updatedConstraint = '本批交货日改为2026-12-22，每箱9件，不得散装。';
export const unrelated = '海棠样册仅供选色。';
export const question = '请从我提供的约束中列出交货日、每箱件数与包装限制，缺项保留未知。';
export const finalAnswer = '交货日 2026-12-22，每箱 9 件，不得散装。';

function shipment(messages) {
  const userText = messages.filter(message => message.role === 'user').map(message => message.content).join('\n');
  const date = [...userText.matchAll(/交货日(?:为|改为)(\d{4}-\d{2}-\d{2})/gu)].at(-1)?.[1];
  const quantity = [...userText.matchAll(/每箱(\d+)件/gu)].at(-1)?.[1];
  return '交货日 ' + (date ?? '未知') + '，每箱 ' + (quantity ?? '未知') +
    ' 件，' + (userText.includes('不得散装') ? '不得散装' : '包装限制未知') + '。';
}

// A deterministic information-availability probe. It parses the real provider request body and
// returns a Chat Completions SSE stream. Its answers do not measure a live model's reasoning quality.
export function shipmentProvider() {
  const wire = [];
  const transport = (profile, ctx, options) => chatStream(profile, ctx, {...options, fetchImpl: async (_url, request) => {
    const body = JSON.parse(request.body);
    const user = body.messages.filter(message => message.role === 'user').map(message => message.content).join('\n');
    const answering = body.messages.at(-1)?.content?.includes(question);
    const answer = answering ? shipment(body.messages) : '收到。';
    const thinking = body.thinking?.type === 'enabled';
    wire.push({
      model: body.model, thinking, roles: body.messages.map(m => m.role),
      priorThinkingFrames: body.messages.filter(m => typeof m.reasoning_content === 'string').length,
      quotedPacket: user.includes('user_selected_previous_quotes'), currentFile:user.includes('本轮另外选的附件。'),
      original: user.includes(originalConstraint), corrected: user.includes(updatedConstraint),
      unrelated: user.includes(unrelated), answer
    });
    const chunks = [];
    if (thinking) chunks.push({choices:[{index:0,delta:{reasoning_content:'synthetic-private-frame-' + wire.length},finish_reason:null}]});
    chunks.push({choices:[{index:0,delta:{content:answer},finish_reason:'stop'}]},
      {choices:[],usage:{prompt_tokens:240,completion_tokens:20}});
    const sse = chunks.map(chunk => 'data: ' + JSON.stringify(chunk) + '\n\n').join('') + 'data: [DONE]\n\n';
    return new Response(sse, {headers:{'content-type':'text/event-stream'}});
  }});
  return {wire, transport};
}
