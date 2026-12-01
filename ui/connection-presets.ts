export type CorrectionField = 'key' | 'model' | 'address';

export const FLASH_REFERENCE = {
  endpoint: 'https://api.deepseek.com/v1/chat/completions',
  model: 'deepseek-flash',
  inputPrice: '2',
  outputPrice: '8',
  checkedAt: '2026-12-01',
  pricingUrl: 'https://api-docs.deepseek.com/zh-cn/quick_start/pricing/',
};
export const CONNECTION_PRESETS = [
  {id:'deepseek', label:'DeepSeek V4.1 Flash（官方）', endpoint:FLASH_REFERENCE.endpoint, model:FLASH_REFERENCE.model, local:false},
  {id:'openai', label:'OpenAI 兼容接口', endpoint:'https://api.openai.com/v1/chat/completions', model:'', local:false},
  {id:'ollama', label:'Ollama（本机）', endpoint:'http://127.0.0.1:11434/v1/chat/completions', model:'', local:true},
  {id:'lmstudio', label:'LM Studio（本机）', endpoint:'http://127.0.0.1:1234/v1/chat/completions', model:'', local:true},
  {id:'custom', label:'其它兼容服务 / 自定义地址', endpoint:'', model:'', local:false},
] as const;
export function isOfficialFlash(endpoint:string, model:string) {
  return endpoint===FLASH_REFERENCE.endpoint && model===FLASH_REFERENCE.model;
}
