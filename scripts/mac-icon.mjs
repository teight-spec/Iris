import {execFileSync} from 'node:child_process';
import {readFileSync,writeFileSync,mkdirSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
export const shaFile=file=>createHash('sha256').update(readFileSync(file)).digest('hex');
export function assertLocalSvg(svg){
 if(Buffer.byteLength(svg)>64000||!svg.includes('<svg')||/<(?:script|image|foreignObject)\b|<!DOCTYPE|<!ENTITY|\bhref\s*=|@import/i.test(svg))throw Error('Icon must be a bounded self-contained tracked SVG');
 for(const match of svg.matchAll(/url\(([^)]*)\)/gi))if(!match[1].trim().replace(/^['"]|['"]$/g,'').startsWith('#'))throw Error('External icon resource is not allowed');
}
const iconTypes=[['ic11',16,2],['ic12',32,2],['ic07',128,1],['ic13',128,2],['ic08',256,1],['ic14',256,2],['ic09',512,1],['ic10',512,2]];
export function encodeIconset(iconset){
 const chunks=iconTypes.map(([type,size,scale])=>{
  const bytes=readFileSync(join(iconset,`icon_${size}x${size}${scale===2?'@2x':''}.png`));
  if(bytes.length<24||bytes.length>8*1024*1024||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.readUInt32BE(16)!==size*scale||bytes.readUInt32BE(20)!==size*scale)throw Error('Generated icon PNG dimensions are invalid');
  const header=Buffer.alloc(8);header.write(type,0,4,'ascii');header.writeUInt32BE(bytes.length+8,4);
  return Buffer.concat([header,bytes]);
 });
 const body=Buffer.concat(chunks),header=Buffer.alloc(8);header.write('icns',0,4,'ascii');header.writeUInt32BE(body.length+8,4);
 return Buffer.concat([header,body]);
}
export function generateIcon(root,output){
 if(process.platform!=='darwin')throw Error('Mac icon generation requires macOS AppKit and Xcode Command Line Tools');
 if(existsSync(output))throw Error('Icon output already exists; preserved');
 const svg=join(root,'assets/icon.svg');assertLocalSvg(readFileSync(svg,'utf8'));
 mkdirSync(output,{recursive:false});
 const run=(exe,args)=>execFileSync(exe,args,{encoding:'utf8',timeout:120000,stdio:['ignore','pipe','pipe']});
 const png=join(output,'icon1024.png'),iconset=join(output,'Iris.iconset');mkdirSync(iconset);
 try{run('/usr/bin/swift',['-module-cache-path',join(output,'module-cache'),join(root,'scripts/render-icon.swift'),svg,png]);}
 catch(error){throw Error('AppKit SVG rendering failed. Requires existing Xcode Command Line Tools; nothing was downloaded. '+String(error.stderr??error.message));}
 for(const [,size,scale] of iconTypes)run('/usr/bin/sips',['-z',String(size*scale),String(size*scale),png,'--out',join(iconset,`icon_${size}x${size}${scale===2?'@2x':''}.png`)]);
 const icns=join(output,'Iris.icns');writeFileSync(icns,encodeIconset(iconset),{flag:'wx'});
 // Native decoder checks every representation and compares normalized RGBA pixels (PNG metadata may be rewritten).
 const decoded=join(output,'Verified.iconset');run('/usr/bin/iconutil',['-c','iconset',icns,'-o',decoded]);
 run('/usr/bin/swift',['-module-cache-path',join(output,'module-cache'),join(root,'scripts/verify-icon.swift'),iconset,decoded]);
 return {path:icns,svgSha256:shaFile(svg),pngSha256:shaFile(png),icnsSha256:shaFile(icns),renderer:'macOS AppKit NSImage/NSBitmapImageRep via local Swift; sips; deterministic PNG ICNS container; native iconutil round-trip'};
}
