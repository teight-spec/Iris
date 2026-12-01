'use strict';

const {mkdirSync,accessSync,constants}=require('node:fs');
const {join}=require('node:path');

function prepareStorage(app,requested) {
  try {
    const root=requested||join(app.getPath('userData'),'IrisComposeR8Data');
    const profile=join(root,'electron'),session=join(profile,'session');
    mkdirSync(session,{recursive:true,mode:0o700});
    for(const path of [root,profile,session])accessSync(path,constants.W_OK|constants.X_OK);
    app.setPath('userData',profile);
    app.setPath('sessionData',session);
    return {root};
  } catch(error) {
    const descriptions={
      ENOTDIR:['STORAGE_PATH','资料目录的位置被同名文件占用。请保留该文件，核对资料目录后再打开 Iris。'],
      EEXIST:['STORAGE_PATH','资料目录的位置被同名文件占用。请保留该文件，核对资料目录后再打开 Iris。'],
      EACCES:['STORAGE_ACCESS','Iris 无法写入本机资料目录。请核对该目录的访问权限后重新打开。'],
      EPERM:['STORAGE_ACCESS','Iris 无法写入本机资料目录。请核对该目录的访问权限后重新打开。'],
      EROFS:['STORAGE_READ_ONLY','资料目录所在位置目前只读。请在其恢复可写后重新打开。'],
      ENOSPC:['STORAGE_FULL','磁盘可用空间不足。请腾出空间后重新打开。'],
      EDQUOT:['STORAGE_FULL','资料目录的存储配额已满。请在有足够可用空间后重新打开。']
    };
    const [code,detail]=descriptions[error?.code]??['STORAGE_UNAVAILABLE','无法准备本机资料目录。请检查磁盘是否可用，再重新打开 Iris。'];
    return {code,detail};
  }
}

module.exports={prepareStorage};
