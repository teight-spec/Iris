import {readFileSync} from 'node:fs';
import {fail} from './util.mjs';

export const schemaVersion=4;
const schema=readFileSync(new URL('./schema.sql',import.meta.url),'utf8');
const definition=schema.split('\n').find(line=>line.startsWith('CREATE TABLE IF NOT EXISTS conversations('));
const create=definition.replace(' IF NOT EXISTS','').replace(/;$/,'');
const previous=create.replace("'price','topic'", "'price'");
export function schemaFor(version){
  if(version===4)return schema;
  if(version===3)return schema.replace(definition,definition.replace("'price','topic'","'price'"))
    .replace('CREATE INDEX IF NOT EXISTS runs_conversation_recent ON runs(conversation_id,created_at DESC);\n','');
  fail('RESTORE_SCHEMA','无法核验这个版本的数据库结构');
}

// Rebuild only the known parent table. Names, rowids and child references survive.
// No process can see a half-upgraded schema, including after an unclean exit.
export function initializeTopicSchema(db,{checkpoint=()=>{}}={}){
  const row=db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='conversations'").get();
  if(!row||row.sql===create){db.exec(schema);return;}
  if(row.sql!==previous||db.prepare("SELECT 1 FROM sqlite_master WHERE tbl_name='conversations' AND type IN('index','trigger') AND sql IS NOT NULL LIMIT 1").get())
    fail('MIGRATION_LAYOUT','会话表结构无法核验，未替换原表');
  db.exec('PRAGMA foreign_keys=OFF');
  try{
    db.exec('BEGIN IMMEDIATE');
    db.exec('CREATE TEMP TABLE prior_conversations AS SELECT rowid AS original_rowid,* FROM conversations');
    db.exec('DROP TABLE conversations');
    checkpoint('old_table_detached');
    db.exec(create);
    db.exec('INSERT INTO conversations(rowid,id,name,kind,purpose,avatar,revision,epoch,segment,created_at) SELECT * FROM prior_conversations');
    db.exec('DROP TABLE prior_conversations');
    if(db.prepare('PRAGMA foreign_key_check').get())fail('MIGRATION_REFERENCES','会话引用无法核验，已回滚');
    db.exec('PRAGMA user_version=4');
    checkpoint('before_commit');
    db.exec('COMMIT');
  }catch(e){if(db.isTransaction)db.exec('ROLLBACK');throw e;}
  finally{db.exec('PRAGMA foreign_keys=ON');}
  db.exec(schema);
}
