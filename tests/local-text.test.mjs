import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {readSelectedText} from '../core/local-text.mjs';

test('native text selection keeps the selected UTF-8 snapshot and basename, with a byte bound',()=>{
  const dir=mkdtempSync(join(tmpdir(),'iris-compose-file-')),path=join(dir,'清单.txt');
  writeFileSync(path,'采购\r\n🍵\n');
  assert.deepEqual(readSelectedText(path),{filename:'清单.txt',text:'采购\r\n🍵\n'});
  writeFileSync(path,'a'.repeat(128000));assert.equal(readSelectedText(path).text.length,128000);
  writeFileSync(path,'汉'.repeat(42667));assert.throws(()=>readSelectedText(path),{code:'ATTACHMENT_LIMIT'});
  for(const invalid of ['','  ','a\0b',Buffer.from([0xff])]){
    writeFileSync(path,invalid);assert.throws(()=>readSelectedText(path),{code:'ATTACHMENT_FORMAT'});
  }
  symlinkSync(path,join(dir,'alias.txt'));assert.throws(()=>readSelectedText(join(dir,'alias.txt')),{code:'ATTACHMENT_READ'});
  assert.throws(()=>readSelectedText(dir),{code:'ATTACHMENT_LIMIT'});
});
