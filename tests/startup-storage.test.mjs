import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,existsSync,rmSync} from 'node:fs';
import {createRequire} from 'node:module';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runInNewContext} from 'node:vm';
import {prepareStorage} from '../electron/startup-storage.cjs';

const source=new URL('../electron/main.cjs',import.meta.url);
const requireFromEntry=createRequire(source);

test('storage failure reaches the native error and exits before instance lock or fallback profile',t=>{
  const dir=mkdtempSync(join(tmpdir(),'iris-startup-root-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const blocked=join(dir,'occupied');
  writeFileSync(blocked,'synthetic existing item');
  const records=[],alerts=[],exits=[];
  const app={
    setName(){},commandLine:{appendSwitch(){}},
    getPath(){assert.fail('Unexpected access to a fallback data directory');},
    setPath(){assert.fail('Unexpected profile change');},
    requestSingleInstanceLock(){assert.fail('Unexpected instance lock');},
    exit:code=>exits.push(code)
  };
  const dialog={showErrorBox:(title,detail)=>alerts.push({title,detail})};
  runInNewContext(readFileSync(source,'utf8'),{
    __dirname:new URL('../electron/',source).pathname,
    require:key=>key==='electron'?{app,dialog}:requireFromEntry(key),
    process:{env:{IRIS_NEXT_DATA_DIR:join(blocked,'profile')}},
    console:{error:entry=>records.push(entry)}
  });
  assert.deepEqual(exits,[1]);
  assert.deepEqual(records,['[Iris startup] STORAGE_PATH']);
  assert.equal(alerts.length,1);
  assert.match(alerts[0].detail,/STORAGE_PATH/);
  assert.ok(!JSON.stringify({records,alerts}).includes(dir));
  assert.equal(readFileSync(blocked,'utf8'),'synthetic existing item');
});

test('normal and isolated launches retain their own data locations across preparation',t=>{
  const dir=mkdtempSync(join(tmpdir(),'iris-startup-locations-'));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const paths={};
  const app={getPath:key=>{assert.equal(key,'userData');return dir;},setPath:(key,path)=>{paths[key]=path;}};
  const standard=join(dir,'IrisComposeR8Data');
  assert.deepEqual(prepareStorage(app),{root:standard});
  assert.equal(paths.userData,join(standard,'electron'));
  assert.ok(existsSync(paths.sessionData));
  const fixture=join(dir,'isolated');
  assert.deepEqual(prepareStorage(app,fixture),{root:fixture});
  assert.equal(paths.sessionData,join(fixture,'electron','session'));
  assert.deepEqual(prepareStorage(app,fixture),{root:fixture});
});
