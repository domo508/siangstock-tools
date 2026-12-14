import { DatabaseSync } from 'node:sqlite';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';
import { beforeEach, afterEach, it, expect, vi } from 'vitest';
vi.mock('../worker/src/access', () => ({ verifyCompanyUser: vi.fn(async r => r.headers.get('X-Test-Email')) }));
import { storeTransferRoute } from '../worker/src/store-transfer';
const browser = { console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer };
vm.createContext(browser);
for (const file of ['../procurement-planning/assets/xlsx-js-style.bundle.js', '../store-transfer/core.js', '../store-transfer/workflow.js']) vm.runInContext(readFileSync(file, 'utf8'), browser);
let sql, env, beforeTransaction;
const id = 'TR-REASONS';
const hq = 'siang01@siangapato.com.tw';
const email = { R00: 'tpzssa@siangapato.com.tw', R01: 'txg_sianga_pato@siangapato.com.tw' };
async function call(path, method = 'GET', body, actor = hq) {
  return storeTransferRoute(new Request(`https://siangstock.com/api/store-transfer${path}`, { method, headers: { Origin: 'https://siangstock.com', 'Content-Type': 'application/json', 'X-Test-Email': actor, 'X-Store-Transfer-Version': '20261214-transfer-occupied-documents-r1' }, ...(body ? { body: JSON.stringify(body) } : {}) }), env);
}
const detail = async () => (await call(`/batches/${id}`)).json();
const items = store => ['PASS', 'EDIT', 'ZERO'].map(sku => ({storeCode:store,sku,productName:`合成${sku}`,suggestedQuantity:2,itemType:'regular',calculationDate:'2026-11-04',decisionSnapshot:{hqAvailable:20,hqReleasable:20,hqSupplyCeiling:20,...(sku==='PASS'?{salesBasisVersion:2,warehouseDemandSales42:42,replenishmentSales42:46}:{} )}}));
const storeRows = store => items(store).map(item => ({...item,confirmedQuantity:2,reason:''}));
async function submit(store) { return call(`/batches/${id}/stores/${store}/submit`, 'PUT', {items:storeRows(store)}, email[store]); }
async function approve(store, changed=false) {
  const p=await detail();
  return call(`/batches/${id}/stores/${store}/approve`, 'POST', {expectedRevision:p.batch.revision,items:p.items.filter(i=>i.store_code===store).map(i=>({storeCode:store,sku:i.sku,itemType:i.item_type,approvedQuantity:changed?(i.sku==='ZERO'?0:i.sku==='EDIT'?3:2):2,reason:changed?'合成覆核':''}))});
}
beforeEach(async () => {
  vi.useFakeTimers({toFake:['Date']}); vi.setSystemTime(new Date('2026-11-02T02:00:00Z'));
  sql=new DatabaseSync(':memory:');
  for(const file of readdirSync('worker/migrations').filter(f=>f.endsWith('.sql')).sort()) sql.exec(readFileSync(`worker/migrations/${file}`,'utf8'));
  beforeTransaction=null;
  env={ALLOWED_ORIGINS:'https://siangstock.com',DB:{prepare(query){let args=[];return {bind(...a){args=a;return this;},async first(){return sql.prepare(query).get(...args)||null;},async all(){return {results:sql.prepare(query).all(...args)};},async run(){return {meta:{changes:Number(sql.prepare(query).run(...args).changes)}};}};},async batch(statements){if(beforeTransaction){const hook=beforeTransaction;beforeTransaction=null;hook();}sql.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());sql.exec('COMMIT');return r;}catch(e){sql.exec('ROLLBACK');throw e;}}}};
  const arrivalSchedule=Object.fromEntries(['R00','R01'].map(store=>[store,{storeCode:store,currentArrivalDate:'2026-11-04',nextArrivalDate:'2026-11-11'}]));
  const response=await call('/batches','POST',{id,weekKey:'2026-W45',proposalDate:'2026-11-02',responseDueAt:'2026-11-03T01:00:00Z',lockAt:'2026-11-03T01:00:00Z',arrivalSchedule,items:[...items('R00'),...items('R01')],manualItemFacts:[{storeCode:'R00',sku:'ADD',productName:'合成人工新增',hqAvailable:20,hqReleasable:20,calculationDate:'2026-11-04'}]});
  expect(response.status).toBe(201);
});
afterEach(()=>{vi.useRealTimers();sql.close();});


it('門市取得固定5項加量與3項減量，非自由填答，總部仍可自由覆核',async()=>{
 const c=await (await call('/config','GET',undefined,email.R00)).json();
 expect(c.storeReasonOptions.increase).toEqual(['當日售出回補','現場客戶預訂','顧客詢問款式現場無展示或現貨','希望配給','商品已由它店調走']);
 expect(c.storeReasonOptions.decrease).toEqual(['目前庫存足夠','銷售較慢，暫不補貨','門市陳列／倉儲空間不足']);
 await submit('R00');expect((await approve('R00',true)).status).toBe(200);
});
it('完整流程：未改量留白、加量、減量0、人工新增→暫存→送審→總部核准→ERP XLSX逐格',async()=>{
 const rows=storeRows('R00').map(i=>({...i,confirmedQuantity:i.sku==='EDIT'?3:i.sku==='ZERO'?0:2,reason:i.sku==='EDIT'?'當日售出回補':i.sku==='ZERO'?'目前庫存足夠':''}));
 rows.push({sku:'ADD',itemType:'regular',confirmedQuantity:2,reason:'現場客戶預訂'});
 expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 expect((await call(`/batches/${id}/stores/R00/submit`,'PUT',{items:rows},email.R00)).status).toBe(200);
 const p=await detail();const own=p.items.filter(i=>i.store_code==='R00');
 expect(Object.fromEntries(own.map(i=>[i.sku,[i.store_confirmed_quantity??i.suggested_quantity,i.store_reason]]))).toEqual({PASS:[2,''],EDIT:[3,'當日售出回補'],ZERO:[0,'目前庫存足夠'],ADD:[2,'現場客戶預訂']});
 expect((await call(`/batches/${id}/stores/R00/approve`,'POST',{expectedRevision:p.batch.revision,items:own.map(i=>({storeCode:'R00',sku:i.sku,itemType:i.item_type,approvedQuantity:i.store_confirmed_quantity??i.suggested_quantity,reason:i.sku==='PASS'?'':'總部具體說明仍可填'}))})).status).toBe(200);
 const approved=await detail();const wb=browser.StoreTransferWorkflow.prepareExports(approved,['R00'],browser.StoreTransferCore,browser.XLSX)[0].workbook;
 const read=browser.XLSX.read(browser.XLSX.write(wb,{type:'array',bookType:'xlsx'}),{type:'array',cellDates:true,cellStyles:true,nodim:true});
 expect(Object.fromEntries(browser.XLSX.utils.sheet_to_json(read.Sheets['通用貨品數量']).map(r=>[r.貨號,r.數量]))).toEqual({PASS:2,EDIT:3,ADD:2});
 expect(approved.items.filter(i=>i.store_code==='R01')).toEqual(p.items.filter(i=>i.store_code==='R01'));
});
it('五種加量與三種減量選項都可保存，含全形斜線不被正規化毀損',async()=>{
 for(const reason of ['當日售出回補','現場客戶預訂','顧客詢問款式現場無展示或現貨','希望配給','商品已由它店調走']){
  const rows=storeRows('R00').map(i=>({...i,confirmedQuantity:3,reason}));expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 }
 for(const reason of ['目前庫存足夠','銷售較慢，暫不補貨','門市陳列／倉儲空間不足']){
  const rows=storeRows('R00').map(i=>({...i,confirmedQuantity:0,reason}));expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 }
 expect((await detail()).items.find(i=>i.store_code==='R00').store_reason).toBe('門市陳列／倉儲空間不足');
});
it('空原因、跨方向、任意字串、其它／額外文字及偽造選項全批拒絕且無寫入',async()=>{
 for(const [quantity,reason] of [[3,''],[3,'目前庫存足夠'],[0,'當日售出回補'],[3,'其它'],[3,'現場客戶預訂，補充文字'],[0,'已由其它門市調入']]){
  const before=await detail(),events=sql.prepare('SELECT * FROM store_transfer_events').all();
  const rows=storeRows('R00').map(i=>({...i,confirmedQuantity:quantity,reason}));
  await expect(call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).rejects.toThrow(/適用的門市異動原因/);
  expect(await detail()).toEqual(before);expect(sql.prepare('SELECT * FROM store_transfer_events').all()).toEqual(events);
 }
});
it('舊自由文字未修改能接續送審，改量後須重選，不能把另一列舊原因當自訂選項',async()=>{
 const legacy='舊原因Ａ／保留原文';sql.prepare("UPDATE store_transfer_items SET store_confirmed_quantity=3,store_reason=? WHERE batch_id=? AND store_code='R00' AND sku='EDIT'").run(legacy,id);
 const rows=storeRows('R00').map(i=>i.sku==='EDIT'?{...i,confirmedQuantity:3,reason:legacy}:i);
 expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 expect((await detail()).items.find(i=>i.sku==='EDIT'&&i.store_code==='R00').store_reason).toBe(legacy);
 const before=await detail();rows.find(i=>i.sku==='EDIT').confirmedQuantity=4;
 await expect(call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).rejects.toThrow(/適用的門市異動原因/);expect(await detail()).toEqual(before);
 rows.find(i=>i.sku==='EDIT').reason='希望配給';expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 rows.find(i=>i.sku==='PASS').reason=legacy;
 await expect(call(`/batches/${id}/stores/R00/submit`,'PUT',{items:rows},email.R00)).rejects.toThrow(/適用的門市異動原因/);
});
it('已新增品項再次減量按已保存數量判斷，取消0與恢復均保留稽核',async()=>{
 const rows=storeRows('R00');rows.push({sku:'ADD',itemType:'regular',confirmedQuantity:3,reason:'現場客戶預訂'});
 await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00);
 const add=rows.find(i=>i.sku==='ADD');add.confirmedQuantity=1;
 await expect(call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).rejects.toThrow(/適用/);
 add.reason='目前庫存足夠';expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 add.confirmedQuantity=0;expect((await call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).status).toBe(200);
 add.confirmedQuantity=2;await expect(call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R00)).rejects.toThrow(/適用/);
 add.reason='希望配給';expect((await call(`/batches/${id}/stores/R00/submit`,'PUT',{items:rows},email.R00)).status).toBe(200);
 expect(sql.prepare("SELECT COUNT(*) n FROM store_transfer_events WHERE batch_id=? AND event_type='store_saved'").get(id).n).toBe(3);
});
it('原版本衝突、跨店與供應檢查仍生效，不以選單理由繞過',async()=>{
 const before=await detail();const rows=storeRows('R00').map(i=>({...i,confirmedQuantity:3,reason:'希望配給'}));
 await expect(call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows,expectedRevision:999},email.R00)).rejects.toThrow(/更新/);
 await expect(call(`/batches/${id}/stores/R00/save`,'PUT',{items:rows},email.R01)).rejects.toThrow(/門市/);
 expect(await detail()).toEqual(before);
});
