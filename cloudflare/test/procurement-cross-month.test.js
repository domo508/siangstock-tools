import {readFileSync,readdirSync} from 'node:fs';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import {it,expect,vi,beforeEach,afterEach} from 'vitest';
vi.mock('../worker/src/access',()=>({verifyCompanyUser:vi.fn(async r=>{const e=r.headers.get('X-Test-Email');if(!e)throw new Error('需要登入');return e;}),verifyAdmin:vi.fn()}));
import {procurementRoute} from '../worker/src/procurement';
import {ACTIVITY_VERSION} from '../worker/src/procurement-activities';
const ctx={console,TextEncoder,TextDecoder,Uint8Array,ArrayBuffer};vm.createContext(ctx);
for(const name of ['../inventory/assets/xlsx.full.min.js','../procurement-planning/core.js','../procurement-planning/workflow-period.js','../procurement-planning/month-end.js'])vm.runInContext(readFileSync(name,'utf8'),ctx);
const {ProcurementWorkflowPeriod:policy,ProcurementPlanningCore:core,ProcurementMonthEnd:closing,XLSX:X}=ctx;
it('月底補做日期、跨年、閏年及完整性確認',()=>{
 expect(policy.monthEnd('2026-11')).toBe('2026-11-30');expect(policy.monthEnd('2028-02')).toBe('2028-02-29');expect(policy.monthEnd('2026-12')).toBe('2026-12-31');expect(()=>policy.monthEnd('2026-13')).toThrow();
 const input={month:'2026-11',today:'2026-12-15',dates:Object.fromEntries(['inventory','pending','transfer','sales'].map(k=>[k,'2026-11-30'])),complete:true,stockConfirmed:true,basisConfirmed:true};
 expect(policy.closingCheck(input).errors).toEqual([]);expect(policy.closingCheck({...input,dates:{...input.dates,inventory:'2026-12-15'}}).errors.length).toBeGreaterThan(0);expect(policy.closingCheck({...input,today:'2026-11-15'}).errors.length).toBeGreaterThan(0);expect(policy.closingCheck({...input,complete:false,stockConfirmed:false,basisConfirmed:false}).errors).toHaveLength(3);
});
it('歷史查看與明確續作不同；已核准ERP不可再回匯',()=>{
 const input={month:'2026-11',today:'2026-12-01',stage:'downloaded',restored:true};expect(policy.continuation(input)).toMatchObject({historical:true,canResume:true,canReview:true});expect(policy.continuation({...input,restored:false}).canResume).toBe(false);expect(policy.continuation({...input,superseded:true}).canResume).toBe(false);for(const status of ['approved','erp_created','received','revoked'])expect(policy.continuation({...input,status}).canReview).toBe(false);expect(policy.continuation({...input,month:'2026-12',today:'2027-01-01'}).canResume).toBe(true);
});
it('月底計算沿正式XLSX讀取，11月成本不混12月，原始物件守恆',()=>{
 const book=X.utils.book_new();X.utils.book_append_sheet(book,X.utils.json_to_sheet([{銷別:'銷貨',結帳時間:'2026-11-30',貨號:'TEST',品名:'測試',銷售量:2,開單倉編號:'T00',出貨倉編號:'T00',進貨價:200},{銷別:'銷貨',結帳時間:'2026-12-01',貨號:'TEST',品名:'測試',銷售量:50,開單倉編號:'T00',出貨倉編號:'T00',進貨價:100}]),'銷售');
 const raw=X.write(book,{type:'array',bookType:'xlsx'}),w=X.read(raw,{type:'array',cellDates:true,cellStyles:true,nodim:true});
 const sales=core.parseSalesWorkbook(w,X),input={core,month:'2026-11',master:{bySku:new Map([['TEST',{unitCost:100}]])},inventory:{records:[]},pendingReports:[],transferReports:[],salesReports:[sales]};
 const before=JSON.stringify(sales);const r=closing.prepare(input);expect(r.costSummary.currentMonthSalesRecordCount).toBe(1);expect(r.costSummary.directCost).toBe(200);expect(JSON.stringify(sales)).toBe(before);
 expect(()=>closing.prepare({...input,month:'2026-10'})).toThrow('沒有');expect(()=>closing.prepare({...input,pendingReports:[{records:[{receiptDate:'2026-12-01'}]}]})).toThrow('之後');expect(()=>closing.prepare({...input,inventory:{errors:[{message:'數量錯誤'}]}})).toThrow('數量錯誤');
});
let db,env;
beforeEach(()=>{db=new DatabaseSync(':memory:');for(const f of readdirSync('worker/migrations').filter(f=>f.endsWith('.sql')).sort())db.exec(readFileSync('worker/migrations/'+f,'utf8'));
 const prepare=q=>{
  let args=[];
  return {
   bind(...v){args=v;return this;},
   async first(){return db.prepare(q).get(...args)||null;},
   async all(){return {results:db.prepare(q).all(...args)};},
   async run(){const r=db.prepare(q).run(...args);return {meta:{changes:Number(r.changes)}};}
  };
 };
 env={ALLOWED_ORIGINS:'https://siangstock.com',DB:{prepare,async batch(statements){db.exec('BEGIN');try{const r=[];for(const s of statements)r.push(await s.run());db.exec('COMMIT');return r;}catch(e){db.exec('ROLLBACK');throw e;}}}};
});
afterEach(()=>{db.close();vi.useRealTimers();});
const data=over=>({analysisMonth:'2026-11',checkpoint:'month-end',dataAsOfDate:'2026-11-30',inventoryDate:'2026-11-30',pendingDate:'2026-11-30',transferDate:'2026-11-30',salesDate:'2026-11-30',forecastCost:200,managementCostToDate:200,actualReceiptCost:300,directCost:200,kuanmuBaseCost:0,kuanmuIntercompanyRevenue:0,currentInventoryCost:900,inventoryBridgeCost:null,source:'actual_weighted',maxSalesDate:'2026-11-30',transferReceivedCount:0,b3MatchedCount:0,warnings:[],sourceHashes:{sales:'a'.repeat(64)},calculationVersion:ACTIVITY_VERSION,expectedUpdatedAt:'',closingReason:'補做月底結算',closingConfirmed:true,...over});
const call=(body=data(),{path='month-end',email='siang01@siangapato.com.tw',version=ACTIVITY_VERSION,method='PUT'}={})=>procurementRoute(new Request('https://siangstock.com/api/procurement/'+path,{method,headers:{Origin:'https://siangstock.com','Content-Type':'application/json','X-Test-Email':email,'X-Procurement-Version':version},...(method==='GET'?{}:{body:JSON.stringify(body)})}),env);
it('補做與修訂只寫該月成本及歷史，拒絕舊版本／衝突，原採購ERP與其他月份不變',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-15T02:00:00Z'));
 const before=db.prepare('SELECT * FROM procurement_batches ORDER BY id').all();
 const first=await call();expect(first.status).toBe(200);const r=await first.json();expect(r.snapshot.analysisMonth).toBe('2026-11');expect(db.prepare('SELECT count(*) n FROM procurement_cost_snapshot_history').get().n).toBe(1);
 await expect(call()).rejects.toThrow('更新');await expect(call(data(),{version:'old'})).rejects.toThrow('新版');
 await expect(call(data({inventoryDate:'2026-12-15'}))).rejects.toThrow('截止');await expect(call(data(),{email:'operator@example.test'})).rejects.toThrow('核准');
 vi.setSystemTime(new Date('2026-12-16T02:00:00Z'));await call(data({expectedUpdatedAt:r.snapshot.updatedAt,expectedClosingToken:r.snapshot.sourceHashes.__closing,closingReason:'修正來源',managementCostToDate:180,forecastCost:180}));
 const history=db.prepare('SELECT * FROM procurement_cost_snapshot_history ORDER BY id').all();expect(history).toHaveLength(2);expect(JSON.parse(history[1].snapshot).closingReason).toBe('修正來源');expect(JSON.parse(history[0].snapshot).forecastCost).toBe(200);expect(db.prepare('SELECT * FROM procurement_batches ORDER BY id').all()).toEqual(before);
 await expect(call(data(),{path:'cost-snapshot'})).rejects.toThrow('月底結算');expect(db.prepare('SELECT count(*) n FROM procurement_cost_snapshots').get().n).toBe(1);
});
it('日期與登入保護不降級，12月未結束不能結算',async()=>{vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-15'));await expect(call(data(),{email:''})).rejects.toThrow('登入');await expect(call(data({closingConfirmed:false}))).rejects.toThrow('完整');await expect(call(data({closingReason:''}))).rejects.toThrow('原因');await expect(call(data({analysisMonth:'2026-12',dataAsOfDate:'2026-12-31',inventoryDate:'2026-12-31',pendingDate:'2026-12-31',transferDate:'2026-12-31',salesDate:'2026-12-31'}))).rejects.toThrow('月份');});
it('跨月清單唯讀且依台北當月，完成及移除草稿不列待辦',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-30T17:00:00Z'));
 const insert=db.prepare("INSERT INTO procurement_collaboration_drafts(id,analysis_month,checkpoint,workflow_type,batch_id,stage,work_unit_label,supplier_summary,amount,payload_encoding,payload,payload_sha256,revision,created_at,created_by,updated_at,updated_by,removed_at) VALUES(?,?,'mid-month','system_recommendation','',?,'','[]',0,'json','{}',?,1,'now','test','now','test',?)");
 for(const [id,month,stage,removed] of [['nov-draft','2026-11','analysis',null],['dec-draft','2026-12','analysis',null],['done-draft','2026-11','erp_created',null],['removed-draft','2026-11','downloaded','now']])insert.run(id,month,stage,'a'.repeat(64),removed);
 const before=db.prepare('SELECT * FROM procurement_collaboration_drafts ORDER BY id').all();const r=await call(null,{method:'GET',path:'collaboration-drafts?month=2026-12&scope=cross-month'});expect((await r.json()).drafts.map(d=>d.id)).toEqual(['nov-draft']);expect(db.prepare('SELECT * FROM procurement_collaboration_drafts ORDER BY id').all()).toEqual(before);
});
it('第5→6→查詢，月底來源獨立，指引只導航；不執行ERP同步或採購動作',()=>{
 const html=readFileSync('../procurement-planning/index.html','utf8');expect(html.indexOf('id="workflow-panel"')).toBeLessThan(html.indexOf('id="closing-card"'));expect(html.indexOf('id="closing-card"')).toBeLessThan(html.indexOf('id="decision-query-card"'));expect(html).toContain('id="cross-month-list"');
 const m=readFileSync('../procurement-planning/month-end.js','utf8');expect(m).not.toMatch(/syncErpReconciliations|restoreWorkflowDraft|invalidateAnalysis|innerHTML|localStorage|indexedDB/);expect(m).toContain('if(busy||!result||saved)return');expect(m).toContain('expectedUpdatedAt');
});
it('兩人同時確認只採用一次，即使時鐘同毫秒也不能覆蓋',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-12-15T02:00:00Z'));
 const r=await Promise.allSettled([call(),call()]);expect(r.filter(x=>x.status==='fulfilled')).toHaveLength(1);expect(db.prepare('SELECT count(*) n FROM procurement_cost_snapshot_history').get().n).toBe(1);
 const row=await (await call(null,{method:'GET',path:'cost-snapshot?month=2026-11'})).json();
 await call(data({expectedUpdatedAt:row.snapshot.updatedAt,expectedClosingToken:row.snapshot.sourceHashes.__closing,closingReason:'同毫秒修訂'}));
 await expect(call(data({expectedUpdatedAt:row.snapshot.updatedAt,expectedClosingToken:row.snapshot.sourceHashes.__closing}))).rejects.toThrow('更新');expect(db.prepare('SELECT count(*) n FROM procurement_cost_snapshot_history').get().n).toBe(2);
});
it('國內跨月正式核准按台北月份認列，原分析月份不改，重複核准不重複認列',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-30T17:00:00Z'));
 db.prepare("INSERT INTO procurement_batches (id,analysis_month,supplier_summary,status,suggested_amount,manual_amount,blocked_amount,approved_amount,adjustment_amount,budget_amount,payment_current_month,payment_future_months,payment_schedule,warning_summary,created_at,created_by,updated_at,idempotency_key) VALUES('SYNTH-CROSS','2026-11','[]','pending_approval',100,100,0,100,0,1000,0,100,?,'','2026-11-30','test','2026-11-30','SYNTH-CROSS')").run(JSON.stringify([{supplier:'上林',country:'國內',trigger:'預計到貨100%',date:'2026-12-05',month:'2026-12',amount:100}]));
 const request=()=>call({idempotencyKey:'SYNTH-CROSS:approve'},{path:'batches/SYNTH-CROSS/approve',method:'POST'});await request();await request();const events=db.prepare("SELECT * FROM procurement_commitment_events WHERE batch_id='SYNTH-CROSS'").all();expect(events).toHaveLength(1);expect(events[0].recognition_month).toBe('2026-12');expect(db.prepare("SELECT analysis_month,status FROM procurement_batches WHERE id='SYNTH-CROSS'").get()).toEqual({analysis_month:'2026-11',status:'approved'});
});
it('跨月摘要明列原分析月及實際事件月，寄送不重複核准',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-30T17:00:00Z'));
 db.prepare("INSERT INTO procurement_batches(id,analysis_month,supplier_summary,status,suggested_amount,manual_amount,blocked_amount,approved_amount,adjustment_amount,budget_amount,payment_current_month,payment_future_months,payment_schedule,warning_summary,created_at,created_by,updated_at,idempotency_key) VALUES('SYNTH-MAIL','2026-11','[]','pending_approval',100,100,0,100,0,1000,0,100,?,'','2026-11-30','test','2026-11-30','SYNTH-MAIL')").run(JSON.stringify([{supplier:'上林',country:'國內',trigger:'預計到貨100%',date:'2026-12-05',month:'2026-12',amount:100}]));
 await call({idempotencyKey:'SYNTH-MAIL:approve'},{path:'batches/SYNTH-MAIL/approve',method:'POST'});
 const before=db.prepare("SELECT * FROM procurement_batches WHERE id='SYNTH-MAIL'").get();let message='';
 vi.stubGlobal('fetch',vi.fn(async(url,init)=>{if(String(url).includes('userinfo'))return Response.json({email:'siang01@siangapato.com.tw'});const raw=JSON.parse(init.body).raw;message=Buffer.from(raw.replace(/-/g,'+').replace(/_/g,'/'),'base64').toString('utf8');return Response.json({id:'synthetic-message'});}));
 try{const request=new Request('https://siangstock.com/api/procurement/batches/SYNTH-MAIL/notify',{method:'POST',headers:{Origin:'https://siangstock.com','Content-Type':'application/json','X-Test-Email':'siang01@siangapato.com.tw','X-Google-Access-Token':'synthetic'},body:'{}'});const r=await procurementRoute(request,env);expect(r.status).toBe(200);expect(message).toContain('原分析月份：2026-11；額度摘要月份：2026-12');expect(message).toContain('本月累計已承諾採購金額：100.00');expect(message).toContain('目前已釋放可採購額度：0.00');expect(db.prepare("SELECT * FROM procurement_batches WHERE id='SYNTH-MAIL'").get()).toEqual(before);}finally{vi.unstubAllGlobals();}
});
