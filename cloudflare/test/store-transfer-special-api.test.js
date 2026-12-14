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


const endpoint=(key='SPECIAL-0001')=>`/batches/${id}/special-requests/${key}`;
const request=(action='save',expectedRevision=0)=>({action,expectedRevision,storeCode:'R00',name:'冬季活動桌牌',specification:'A5直式',quantity:20,unit:'張',neededBy:'2026-11-12',reason:'活動陳列使用'});
const special=async(actor=email.R00)=> (await call(`/batches/${id}/special-requests`,'GET',undefined,actor)).json();
const productSnapshot=()=>Object.fromEntries(['store_transfer_batches','store_transfer_items','store_transfer_store_status','store_transfer_events','store_transfer_shortages','procurement_batches','procurement_batch_items','new_product_plans','new_product_plan_rows'].map(t=>[t,sql.prepare(`SELECT * FROM ${t}`).all()]));
it('特殊項目保存→送出→總部改量核准→門市查看，商品及ERP快照完全不變',async()=>{
 const before=productSnapshot();
 expect((await call(endpoint(),'PUT',request(),email.R00)).status).toBe(200);
 expect((await call(endpoint(),'PUT',request('submit',1),email.R00)).status).toBe(200);
 expect((await call(endpoint(),'PUT',{action:'approve',expectedRevision:2,approvedQuantity:12,hqNote:'本次先提供12張'})).status).toBe(200);
 const p=await special();expect(p.requests).toHaveLength(1);expect(p.requests[0]).toMatchObject({status:'approved',quantity:20,approved_quantity:12,hq_note:'本次先提供12張',revision:3});
 expect(p.events.map(e=>e.action)).toEqual(['save','submit','approve']);expect(p.events.map(e=>JSON.parse(e.snapshot).quantity)).toEqual([20,20,20]);expect(productSnapshot()).toEqual(before);
 for(const action of ['save','submit','withdraw','cancel','approve'])await expect(call(endpoint(),'PUT',{...request(action,3),approvedQuantity:12},action==='approve'?hq:email.R00)).rejects.toThrow(/已核准/);
});
it('直接送出、撤回、修改、取消保留四版歷史',async()=>{
 await call(endpoint(),'PUT',request('submit'),email.R00);
 await expect(call(endpoint(),'PUT',request('save',1),email.R00)).rejects.toThrow(/撤回/);
 await call(endpoint(),'PUT',request('withdraw',1),email.R00);
 await call(endpoint(),'PUT',{...request('save',2),name:'展示架',quantity:2,unit:'座'},email.R00);
 await call(endpoint(),'PUT',request('cancel',3),email.R00);
 expect((await special()).requests[0]).toMatchObject({status:'cancelled',name:'展示架',quantity:2});expect((await special()).events).toHaveLength(4);
});
it('角色與跨店隔離：門市不可核准、總部不代送出、督導不擴權',async()=>{
 await call(endpoint(),'PUT',request('submit'),email.R00);
 for(const actor of [email.R01,'oliver@siangapato.com.tw','xyz11619@siangapato.com.tw'])await expect(call(endpoint(),'PUT',request('withdraw',1),actor)).rejects.toThrow(/門市|唯讀/);
 await expect(call(endpoint(),'PUT',{action:'approve',expectedRevision:1,approvedQuantity:20},email.R00)).rejects.toThrow(/總部/);
 await expect(call(endpoint('SPECIAL-0002'),'PUT',request())).rejects.toThrow(/門市填寫/);
 expect((await special(email.R01)).requests).toEqual([]);expect((await special(email.R01)).events).toEqual([]);
 await expect(call(`/batches/${id}/special-requests?store=R00`,'GET',undefined,email.R01)).rejects.toThrow(/其他門市/);
});
it('名稱、數量、單位、日期與原因嚴格驗證；錯誤不寫入',async()=>{
 for(const patch of [{quantity:0},{quantity:-1},{quantity:1.5},{quantity:100001},{quantity:'2'},{name:''},{name:'a'.repeat(121)},{unit:''},{reason:''},{neededBy:'2026-02-30'},{neededBy:'11/12'},{specification:'a'.repeat(501)}]){
  await expect(call(endpoint(),'PUT',{...request(),...patch},email.R00)).rejects.toThrow();expect((await special()).requests).toEqual([]);
 }
});
it('並行衝突、回應遺失重送不重複建立，不覆寫新版',async()=>{
 await call(endpoint(),'PUT',request(),email.R00);
 await expect(call(endpoint(),'PUT',request(),email.R00)).rejects.toThrow(/更新/);
 const before=await special();await expect(call(endpoint(),'PUT',request('submit',0),email.R00)).rejects.toThrow(/更新/);expect(await special()).toEqual(before);
 beforeTransaction=()=>sql.prepare('UPDATE store_transfer_special_requests SET revision=revision+1 WHERE id=?').run('SPECIAL-0001');
 await expect(call(endpoint(),'PUT',request('submit',1),email.R00)).rejects.toThrow(/更新/);
 expect((await special()).requests[0].status).toBe('draft');expect((await special()).events).toHaveLength(1);
});
it('總部改量需說明，只能核准已送出項目且原申請量保留',async()=>{
 await call(endpoint(),'PUT',request(),email.R00);
 await expect(call(endpoint(),'PUT',{action:'approve',expectedRevision:1,approvedQuantity:20})).rejects.toThrow(/待總部/);
 await call(endpoint(),'PUT',request('submit',1),email.R00);
 await expect(call(endpoint(),'PUT',{action:'approve',expectedRevision:2,approvedQuantity:10})).rejects.toThrow(/說明/);
 await call(endpoint(),'PUT',{action:'approve',expectedRevision:2,approvedQuantity:20});expect((await special()).requests[0]).toMatchObject({quantity:20,approved_quantity:20});
});
it('截止阻擋門市送出，商品已核准或ERP不連動特殊項目核准',async()=>{
 await call(endpoint(),'PUT',request('submit'),email.R00);
 sql.exec("UPDATE store_transfer_store_status SET status='approved'; UPDATE store_transfer_batches SET status='erp_created'");
 vi.setSystemTime(new Date('2026-11-04T10:00:00Z'));
 await expect(call(endpoint('SPECIAL-0002'),'PUT',request(),email.R00)).rejects.toThrow(/截止/);
 await call(endpoint(),'PUT',{action:'approve',expectedRevision:1,approvedQuantity:20});expect((await special()).requests[0].status).toBe('approved');
});
it('完成、取消、刪除批次不許寫入，並行關閉使交易及歷史回滾',async()=>{
 beforeTransaction=()=>sql.prepare("UPDATE store_transfer_batches SET status='closed',revision=revision+1 WHERE id=?").run(id);
 await expect(call(endpoint(),'PUT',request(),email.R00)).rejects.toThrow(/更新/);expect((await special()).requests).toEqual([]);
 await expect(call(endpoint(),'PUT',request(),email.R00)).rejects.toThrow(/完成/);
 sql.exec("UPDATE store_transfer_batches SET status='cancelled'");await expect(call(endpoint(),'PUT',request(),email.R00)).rejects.toThrow(/取消/);
 sql.exec("UPDATE store_transfer_batches SET deleted_at='2026-11-02'");await expect(call(endpoint(),'PUT',request(),email.R00)).rejects.toThrow(/找不到/);
});
it('舊版、非同源寫入拒絕，沒有新增授權邊界',async()=>{
 const url=`https://siangstock.com/api/store-transfer${endpoint()}`;
 for(const headers of [{Origin:'https://evil.example','X-Store-Transfer-Version':'20261214-transfer-occupied-documents-r1'},{Origin:'https://siangstock.com','X-Store-Transfer-Version':'old'}])await expect(storeTransferRoute(new Request(url,{method:'PUT',headers:{...headers,'Content-Type':'application/json','X-Test-Email':email.R00},body:JSON.stringify(request())}),env)).rejects.toThrow();
});
it('正常商品送審核准及真實XLSX往返，不包含特殊項目',async()=>{
 await submit('R00');await approve('R00',true);
 const before=await detail();const exportRows=p=>{const w=browser.StoreTransferWorkflow.prepareExports(p,['R00'],browser.StoreTransferCore,browser.XLSX)[0].workbook;const r=browser.XLSX.read(browser.XLSX.write(w,{type:'array',bookType:'xlsx'}),{type:'array',cellDates:true,cellStyles:true,nodim:true});return browser.XLSX.utils.sheet_to_json(r.Sheets['通用貨品數量']);};
 const expected=exportRows(before);await call(endpoint(),'PUT',request('submit'),email.R00);await call(endpoint(),'PUT',{action:'approve',expectedRevision:1,approvedQuantity:20});
 expect(await detail()).toEqual(before);expect(exportRows(await detail())).toEqual(expected);expect(expected).toHaveLength(2);
});
