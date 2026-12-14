import {DatabaseSync} from 'node:sqlite';
import {readFileSync,readdirSync} from 'node:fs';
import {beforeEach,afterEach,it,expect,vi} from 'vitest';
vi.mock('../worker/src/access',()=>({verifyCompanyUser:vi.fn(async r=>{const email=r.headers.get('X-Test-Email');if(!email)throw new Error('登入失效');return email;}),verifyAdmin:vi.fn()}));
import {procurementRoute} from '../worker/src/procurement';
let sql,env;
beforeEach(()=>{sql=new DatabaseSync(':memory:');for(const f of readdirSync('worker/migrations').filter(f=>f.endsWith('.sql')).sort())sql.exec(readFileSync('worker/migrations/'+f,'utf8'));env={ALLOWED_ORIGINS:'https://siangstock.com',DB:{prepare(q){let args=[];return{bind(...a){args=a;return this;},async first(){return sql.prepare(q).get(...args)||null;},async all(){return{results:sql.prepare(q).all(...args)};},async run(){return{meta:{changes:Number(sql.prepare(q).run(...args).changes)}};}};}}};});
afterEach(()=>sql.close());
function request(method='GET',payload=null,patch={}){return new Request('https://siangstock.com/api/procurement/rules',{method,headers:{Origin:'https://siangstock.com','Content-Type':'application/json','X-Test-Email':'siang01@siangapato.com.tw','X-Procurement-Rules-Version':'20261214-transfer-occupied-documents-r1',...patch},...(payload?{body:JSON.stringify(payload)}:{})});}
async function read(){return(await procurementRoute(request(),env)).json();}
function otherTables(){return Object.fromEntries(sql.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('procurement_rules_current','procurement_rules_history') AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(({name})=>[name,sql.prepare('SELECT * FROM "'+name+'"').all()]));}
const fresh=(p={})=>({supplier:'上林',conditionMode:'hierarchy-v1',productCategory:'毛巾',seriesOption:'快乾精紡紗',sizeOption:'全部規格',exactSkus:'',ruleName:'毛巾分層合成測試',quantity:12,enabled:true,...p});
it('正式路由保存新規則、讀回及CAS，既有規則與所有批次資料不變',async()=>{
 const original=await read(),before=otherTables(),legacy=JSON.stringify(original.rules.purchaseUnits);const added=structuredClone(original.rules);added.purchaseUnits.push(fresh());
 const response=await(await procurementRoute(request('PUT',{expectedVersion:original.version,changeReason:'合成測試',rules:added}),env)).json();
 expect(response.version).toBe(original.version+1);expect(JSON.stringify(response.rules.purchaseUnits.slice(0,-1))).toBe(legacy);expect(response.rules.purchaseUnits.at(-1)).toMatchObject(fresh());expect(otherTables()).toEqual(before);
 const reread=await read();expect(reread.rules).toEqual(response.rules);expect(sql.prepare('SELECT count(*) AS n FROM procurement_rules_history WHERE version=?').get(response.version).n).toBe(1);
 await expect(procurementRoute(request('PUT',{expectedVersion:original.version,changeReason:'舊版衝突',rules:added}),env)).rejects.toThrow('其他同事');expect((await read()).version).toBe(response.version);expect(otherTables()).toEqual(before);
});
it('舊管理頁、跨來源及一般同仁不能改寫；完全不寫規則或歷史',async()=>{
 const original=await read(),before=sql.prepare('SELECT * FROM procurement_rules_current').all(),history=sql.prepare('SELECT * FROM procurement_rules_history').all();const payload={expectedVersion:original.version,changeReason:'測試',rules:original.rules};
 for(const patch of [{'X-Procurement-Rules-Version':'old'},{Origin:'https://evil.invalid'},{'X-Test-Email':'operator@example.test'}])await expect(procurementRoute(request('PUT',payload,patch),env)).rejects.toThrow();
 expect(sql.prepare('SELECT * FROM procurement_rules_current').all()).toEqual(before);expect(sql.prepare('SELECT * FROM procurement_rules_history').all()).toEqual(history);
});
it('重疊指定品號例外與非法數量在正式路由儲存前拒絕',async()=>{
 const original=await read();for(const units of [[fresh({quantity:0})],[fresh({exactSkus:'A1,A2'}),fresh({exactSkus:'A2,A3'})]]){const rules=structuredClone(original.rules);rules.purchaseUnits.push(...units);await expect(procurementRoute(request('PUT',{expectedVersion:original.version,changeReason:'測試',rules}),env)).rejects.toThrow();expect((await read()).version).toBe(original.version);}
});
