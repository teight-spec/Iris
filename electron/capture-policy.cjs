'use strict';
// App-owned policy only; it never requests or changes an OS permission.
exports.capturePolicy=({getWindow,getDictation,pageURL})=>{
 const trusted=(w,d)=>{const win=getWindow();return !!win&&w===win.webContents&&win.webContents.mainFrame.url===pageURL&&d?.isMainFrame!==false&&!!getDictation()?.canCapture();};
 return {request:(w,p,cb,d)=>cb(p==='media'&&trusted(w,d)&&Array.isArray(d.mediaTypes)&&d.mediaTypes.length===1&&d.mediaTypes[0]==='audio'),check:(w,p,_origin,d)=>p==='media'&&trusted(w,d)&&d.mediaType==='audio'};
};
