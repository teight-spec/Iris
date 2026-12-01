/** Exact app-owned protocol admission, never inferred from a proxy's model name. */
export function isDeepSeekFlash(profile,{fixture=false}={}) {
 if(profile?.model!=='deepseek-flash'||typeof profile.endpoint!=='string')return false;
 let endpoint;
 try { endpoint=new URL(profile.endpoint); }
 catch { return false; }
 const authority=profile.endpoint.match(/^https?:\/\/([^/]*)(?:\/|$)/i)?.[1];
 if(endpoint.username||endpoint.password||authority?.includes('@')||
    profile.endpoint.includes('?')||profile.endpoint.includes('#')||endpoint.search||endpoint.hash||
    !['/chat/completions','/v1/chat/completions'].includes(endpoint.pathname))return false;
 if(endpoint.protocol==='https:'&&endpoint.hostname==='api.deepseek.com'&&
    (!endpoint.port||endpoint.port==='443'))return true;
 return fixture&&endpoint.protocol==='http:'&&endpoint.hostname==='127.0.0.1';
}
