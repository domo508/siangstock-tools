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



import {procurementRoute} from '../worker/src/procurement';
const rule={id:'sku-keyword-rule',name:'合成系列',enabled:true,matchType:'sku_keyword',keywords:['ａ１０','２０６'],keywordMode:'all',action:'exclude',storeScope:'selected',stores:['R00'],scheduleMode:'always',priority:60,reasonType:'總部指定',reasonNote:''};
const save=async(r=rule,actor=hq,version)=>{const current=await(await call('/applicability-rules')).json();return call('/applicability-rules','PUT',{expectedVersion:version??current.version,changeReason:'合成驗收',transferExclusions:current.transferExclusions,applicabilityRules:[r]},actor);};
it('保存後兩個規則讀取入口皆保留品號關鍵字，原批次、其它共用規則及歷史不變',async()=>{
 const before=await detail(),old=JSON.parse(sql.prepare('SELECT payload FROM procurement_rules_current WHERE id=1').get().payload);
 expect((await save()).status).toBe(200);const result=await(await call('/applicability-rules')).json();expect(result.applicabilityRules[0]).toMatchObject({matchType:'sku_keyword',keywords:['A10','206'],keywordMode:'all',stores:['R00']});
 old.storeInventory.transferExclusions ??= [];
 const next=JSON.parse(sql.prepare('SELECT payload FROM procurement_rules_current WHERE id=1').get().payload);delete old.storeInventory.applicabilityRules;delete next.storeInventory.applicabilityRules;expect(next).toEqual(old);expect(await detail()).toEqual(before);
 const response=await procurementRoute(new Request('https://siangstock.com/api/procurement/rules',{headers:{'X-Test-Email':hq}}),env);expect(response.status).toBe(200);expect((await response.json()).rules.storeInventory.applicabilityRules[0].matchType).toBe('sku_keyword');
});
it('品號條件不能空白、中文、萬用字元、超過長度或數量；失敗保留原規則',async()=>{
 const previous=sql.prepare('SELECT * FROM procurement_rules_current').get();
 for(const keywords of [[],['中文'],['A*'],['-'],['A'.repeat(51)],Array(11).fill('A')])await expect(save({...rule,keywords})).rejects.toThrow(/品號關鍵字/);
 expect(sql.prepare('SELECT * FROM procurement_rules_current').get()).toEqual(previous);
});
it('原品名關鍵字與精準品號仍可接續，過期規則版本及非總部帳號拒絕寫入',async()=>{
 await save({...rule,matchType:'keyword',keywords:['床包']});await save({...rule,matchType:'sku',sku:'A102061',productName:'合成床包'});
 const before=sql.prepare('SELECT * FROM procurement_rules_current').get();
 await expect(save(rule,email.R00)).rejects.toThrow();await expect(save(rule,hq,1)).rejects.toThrow(/更新/);expect(sql.prepare('SELECT * FROM procurement_rules_current').get()).toEqual(before);
});

it('批次精準排除保存僅更新規則及一筆歷史，保留一般規則與原批次／ERP；衝突零寫入',async()=>{
 const current=await(await call('/applicability-rules')).json(),before=await detail();
 const old=JSON.parse(sql.prepare('SELECT payload FROM procurement_rules_current WHERE id=1').get().payload);
 const count=()=>sql.prepare('SELECT count(*) AS n FROM procurement_rules_history').get().n, n=count();
 const body={expectedVersion:current.version,changeReason:'合成批次匯入',transferExclusions:[...current.transferExclusions,{sku:'TEST-BULK-01',productName:'合成排除',enabled:true}],applicabilityRules:current.applicabilityRules};
 expect((await call('/applicability-rules','PUT',body)).status).toBe(200);
 old.storeInventory.applicabilityRules ??= [];
 const next=JSON.parse(sql.prepare('SELECT payload FROM procurement_rules_current WHERE id=1').get().payload);
 delete old.storeInventory.transferExclusions;delete next.storeInventory.transferExclusions;
 expect(next).toEqual(old);expect(count()).toBe(n+1);expect(await detail()).toEqual(before);
 const saved=sql.prepare('SELECT * FROM procurement_rules_current').get();await expect(call('/applicability-rules','PUT',body)).rejects.toThrow(/更新/);expect(sql.prepare('SELECT * FROM procurement_rules_current').get()).toEqual(saved);expect(count()).toBe(n+1);
});
