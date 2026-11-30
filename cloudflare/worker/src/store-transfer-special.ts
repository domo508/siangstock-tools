import { RequestValidationError } from './schema';
type Row=Record<string,unknown>;
type Actor={email:string;role:'admin'|'hq'|'store';storeCode:string|null};
const bad=(message:string,status=400):never=>{throw new RequestValidationError(message,status);};
const word=(v:unknown,label:string,max:number,optional=false)=>{if(typeof v!=='string')return bad(`${label}格式錯誤。`);const s=v.trim();if((!s&&!optional)||s.length>max)return bad(`${label}請填寫${optional?'0':'1'}至${max}字。`);return s;};
const count=(v:unknown)=>{if(typeof v!=='number'||!Number.isSafeInteger(v)||v<1||v>100000)return bad('數量須為1至100000的整數。');return v;};
const response=(body:unknown)=>Response.json(body,{headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function specialRequestRoute(request:Request,db:D1Database,who:Actor,batchId:string,id:string|undefined,input?:Row):Promise<Response>{
 const batch=await db.prepare('SELECT * FROM store_transfer_batches WHERE id=? AND deleted_at IS NULL').bind(batchId).first<Row>();
 if(!batch)return bad('找不到此週調撥批次。',404);
 const requested=new URL(request.url).searchParams.get('store');
 const scope=who.role==='store'?who.storeCode:(requested&&requested!=='all'?requested:null);
 if(who.role==='store'&&requested&&requested!=='all'&&requested!==scope)return bad('不可查看其他門市特殊項目。',403);
 if(request.method==='GET'){
  const rows=await db.prepare(`SELECT * FROM store_transfer_special_requests WHERE batch_id=? ${scope?'AND store_code=?':''} ORDER BY created_at,id`).bind(...(scope?[batchId,scope]:[batchId])).all<Row>();
  const events=await db.prepare(`SELECT e.* FROM store_transfer_special_request_events e JOIN store_transfer_special_requests r ON r.id=e.request_id WHERE r.batch_id=? ${scope?'AND r.store_code=?':''} ORDER BY e.id`).bind(...(scope?[batchId,scope]:[batchId])).all<Row>();
  return response({requests:rows.results,events:events.results,scope});
 }
 if(request.method!=='PUT'||!id||!input)return bad('不支援的特殊項目操作。',405);
 if(!/^[a-zA-Z0-9-]{8,80}$/.test(id))return bad('申請識別碼格式錯誤。');
 if(!['open','review','approved','erp_created'].includes(String(batch.status)))return bad('此批次已完成或取消，特殊項目僅供查閱。',409);
 const action=String(input.action||'');
 if(!['save','submit','withdraw','cancel','approve'].includes(action))return bad('特殊項目操作不存在。');
 const existing=await db.prepare('SELECT * FROM store_transfer_special_requests WHERE id=?').bind(id).first<Row>();
 if(existing&&existing.batch_id!==batchId)return bad('找不到此特殊項目。',404);
 const storeCode=String(existing?.store_code||input.storeCode||'');
 if(who.role==='store'&&storeCode!==who.storeCode)return bad('不可操作其他門市特殊項目。',403);
 const store=await db.prepare('SELECT * FROM store_transfer_store_status WHERE batch_id=? AND store_code=?').bind(batchId,storeCode).first<Row>();
 if(!store)return bad('此批次沒有這間門市。',404);
 if(action==='approve'&&who.role==='store')return bad('只有總部可核准特殊項目。',403);
 if(action!=='approve'&&who.role!=='store')return bad('特殊項目須由門市填寫及送出，總部僅核准。',403);
 if(action!=='approve'){
  const deadline=Math.max(Date.parse(String(batch.lock_at)),Date.parse(String(store.reply_deadline_at||batch.lock_at)));
  if(!Number.isFinite(deadline)||(Date.now()>=deadline&&store.correction_mode!=='store'))return bad('回覆時間已截止；請聯絡總部確認本店回覆期限。',409);
 }
 const rev=existing?Number(existing.revision):0;
 if(!Number.isSafeInteger(input.expectedRevision)||input.expectedRevision!==rev)return bad('特殊項目已由其他同事更新，請更新本區清單後再試；未存內容仍保留。',409);
 if(existing&&['approved','cancelled'].includes(String(existing.status)))return bad('此特殊項目已核准或取消，不能再修改。',409);
 if(['withdraw','approve'].includes(action)&&existing?.status!=='submitted')return bad('只有待總部核准的特殊項目可執行此操作。',409);
 if(['save','submit','cancel'].includes(action)&&existing?.status==='submitted')return bad('已送出總部核准，請先撤回修改。',409);
 if(!existing&&['withdraw','cancel','approve'].includes(action))return bad('找不到此特殊項目。',404);
 const now=new Date().toISOString();
 let row:Row={...existing,id,batch_id:batchId,store_code:storeCode,revision:rev+1,updated_at:now,updated_by:who.email};
 if(['save','submit'].includes(action)){
  const date=word(input.neededBy??'','需求日期',10,true);
  if(date&&(!/^\d{4}-\d{2}-\d{2}$/.test(date)||!Number.isFinite(Date.parse(date+'T00:00:00Z'))||new Date(date+'T00:00:00Z').toISOString().slice(0,10)!==date))return bad('需求日期格式錯誤。');
  row={...row,name:word(input.name,'項目名稱',120),specification:word(input.specification??'','規格／說明',500,true),quantity:count(input.quantity),unit:word(input.unit,'單位',20),needed_by:date,reason:word(input.reason,'申請原因',500),status:action==='submit'?'submitted':'draft',approved_quantity:null,hq_note:'',approved_at:null,approved_by:null,created_at:existing?.created_at||now,created_by:existing?.created_by||who.email};
 }else if(action==='approve'){
  const approved=count(input.approvedQuantity),note=word(input.hqNote??'','總部說明',500,true);
  if(approved!==existing?.quantity&&!note)return bad('總部調整核准數量時，請填寫說明。');
  row={...row,status:'approved',approved_quantity:approved,hq_note:note,approved_at:now,approved_by:who.email};
 }else row.status=action==='withdraw'?'draft':'cancelled';
 const statements:D1PreparedStatement[]=[];
 // This no-op CAS synchronizes with product batch closure/deletion, without changing its revision or quantities.
 statements.push(db.prepare("UPDATE store_transfer_batches SET revision=CASE WHEN revision=? AND deleted_at IS NULL AND status IN ('open','review','approved','erp_created') THEN revision ELSE 0 END WHERE id=?").bind(batch.revision,batchId));
 if(existing)statements.push(db.prepare('UPDATE store_transfer_special_requests SET revision=CASE WHEN revision=? THEN revision ELSE 0 END WHERE id=?').bind(rev,id));
 else{
  const total=await db.prepare('SELECT COUNT(*) n FROM store_transfer_special_requests WHERE batch_id=? AND store_code=?').bind(batchId,storeCode).first<{n:number}>();
  if(Number(total?.n)>=100)return bad('本店本批最多100筆特殊項目，請聯絡總部。',413);
 }
 const fields=['id','batch_id','store_code','name','specification','quantity','unit','needed_by','reason','status','approved_quantity','hq_note','revision','created_at','created_by','updated_at','updated_by','approved_at','approved_by'];
 if(existing)statements.push(db.prepare(`UPDATE store_transfer_special_requests SET ${fields.slice(3).map(k=>`${k}=?`).join(',')} WHERE id=?`).bind(...fields.slice(3).map(k=>row[k]),id));
 else statements.push(db.prepare(`INSERT INTO store_transfer_special_requests(${fields.join(',')}) VALUES(${fields.map(()=>'?').join(',')})`).bind(...fields.map(k=>row[k])));
 statements.push(db.prepare('INSERT INTO store_transfer_special_request_events(request_id,revision,action,snapshot,created_at,created_by)VALUES(?,?,?,?,?,?)').bind(id,rev+1,action,JSON.stringify(row),now,who.email));
 try{await db.batch(statements);}catch(error){if(/special_request_limit/.test(String(error)))return bad('本店本批最多100筆特殊項目，請聯絡總部。',413);if(/CHECK constraint failed.*revision|UNIQUE constraint failed.*store_transfer_special_requests.id/.test(String(error)))return bad('資料已由其他同事更新，請更新本區清單核對；不會自動重送。',409);throw error;}
 return response({request:row});
}
