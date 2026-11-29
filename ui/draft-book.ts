import {api} from './api';

export type TextFile={filename:string;text:string};
export type Composition={body:string;attachment:TextFile|null};
export type SavedDraft=Composition & {revision:number};
type Slot={value:Composition;saved:Composition;revision:number;writing?:Promise<void>;error?:string;conflict?:boolean};
const empty=():Composition=>({body:'',attachment:null});
const same=(a:Composition,b:Composition)=>a.body===b.body&&a.attachment?.filename===b.attachment?.filename&&a.attachment?.text===b.attachment?.text;

export class DraftBook {
  private slots=new Map<string,Slot>();
  constructor(private changed:()=>void){}
  read(cid:string){return this.slots.get(cid);}
  receive(cid:string,d:SavedDraft|null){
    if(!d)return;
    const old=this.read(cid);
    if(old&&(old.writing||old.error||!same(old.value,old.saved)||old.revision>=d.revision))return;
    const value={body:d.body,attachment:d.attachment??null};
    this.slots.set(cid,{value,saved:value,revision:d.revision});
  }
  edit(cid:string,patch:Partial<Composition>){
    const slot=this.read(cid);if(!slot)return;
    slot.value={...slot.value,...patch};slot.error=undefined;this.changed();
    void this.flush(cid).catch(()=>{});
  }
  async flush(cid:string):Promise<number>{
    const slot=this.read(cid);if(!slot)throw Error('草稿仍在打开，请稍候');
    if(!slot.writing&&!same(slot.value,slot.saved)){
      slot.error=undefined;
      slot.writing=(async()=>{
        while(!same(slot.value,slot.saved)){
          const value=slot.value;
          const out=await api('compose.save',{conversationId:cid,expectedRevision:slot.revision,...value});
          slot.saved=value;slot.revision=out.revision;
        }
      })().catch(e=>{slot.error=(e as Error).message;slot.conflict=(e as {code?:string}).code==='DRAFT_CHANGED';throw e;}).finally(()=>{slot.writing=undefined;this.changed();});
    }
    if(slot.writing)await slot.writing;
    return slot.revision;
  }
  async reconcile(cid:string,stored:SavedDraft,keepTyped:boolean){
    const slot=this.read(cid);if(!slot||slot.writing)throw Error('草稿仍在写入，请稍候');
    const typed=slot.value;
    this.accepted(cid,stored.revision,{body:stored.body,attachment:stored.attachment});
    if(keepTyped){this.edit(cid,typed);await this.flush(cid);}
  }
  async flushAll(){await Promise.all([...this.slots.keys()].map(cid=>this.flush(cid)));}
  accepted(cid:string,revision:number,value:Composition=empty()){
    this.slots.set(cid,{value,saved:value,revision});this.changed();
  }
  state(cid:string){
    const slot=this.read(cid);
    return slot?.error?'error':slot?.writing||slot&&!same(slot.saved,slot.value)?'saving':'saved';
  }
}
