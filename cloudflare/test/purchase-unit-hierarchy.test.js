import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from 'typescript';
import {describe,it,expect} from 'vitest';
function load(file,extra={}){const c={console,TextEncoder,Uint8Array,ArrayBuffer,Blob,...extra};c.globalThis=c;vm.createContext(c);vm.runInContext(readFileSync(file,'utf8'),c);return c;}
const XLSX=load('../procurement-planning/assets/xlsx-js-style.bundle.js').XLSX;
const core=load('../procurement-planning/core.js',{XLSX}).ProcurementPlanningCore;
const source=readFileSync('worker/src/procurement.ts','utf8');
const ctx={TextEncoder,RequestValidationError:Error};vm.createContext(ctx);vm.runInContext(ts.transpile(source.slice(source.indexOf('function validateProcurementRules('),source.indexOf('\nasync function config(')),{target:ts.ScriptTarget.ES2022}),ctx);
const validate=ctx.validateProcurementRules;
const rule=(p={})=>({supplier:'上林',conditionMode:'hierarchy-v1',productCategory:'毛巾',seriesOption:'快乾精紡紗',sizeOption:'全部規格',exactSkus:'',ruleName:'分層規則',quantity:12,enabled:true,...p});
const product=(p={})=>({sku:'T001',name:'快乾精紡紗–加大毛巾 [灰] 50 x 90',supplier:'上林',mainCategory:'毛巾',size:'均碼',styleCategory:'家飾品_精梳純棉',...p});
const input=units=>({suppliers:[{name:'上林',aliases:['上林別名'],country:'國內',leadDays:5,reviewDays:28}],featuredSuppliers:['上林'],purchaseUnits:units,consignment:{},storeInventory:{rules:[]},blacklist:[]});
describe('採購單位分層',()=>{
 it.each(['xlsx','biff8'])('真實%s往返讀取系列、品類及0成本',bookType=>{
  const wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['貨號','品名','供應商簡稱','主類別','款式類別','系列','尺碼','進貨價'],['T001','快乾精紡紗–加大毛巾 50 x 90','上林','毛巾','家飾品_精梳純棉','翔仔寢具','均碼',0]]),'主檔');
  const bytes=XLSX.write(wb,{type:'array',bookType});const read=XLSX.read(bytes,{type:'array',cellDates:true,dense:true,nodim:true});const record=core.parseProductMasterWorkbook(read,XLSX).bySku.get('T001');
  expect(record).toMatchObject({series:'翔仔寢具',unitCost:0,mainCategory:'毛巾'});expect(core.purchaseUnitProduct(record)).toMatchObject({series:'快乾精紡紗',size:'加大毛巾/50×90'});
 });
 it.each(['經典加厚埃及棉','快乾精紡紗','FINESPUN精紡紗','FINESPUN水立方','Egyptian埃及棉','有機棉','刺繡毛巾'])('確認系列%s不含顏色',series=>expect(core.purchaseUnitProduct(product({name:series+'-毛巾[藍]'})).series).toBe(series));
 it('N31011僅新分層修正，保留原物件及停採狀態',()=>{const p=product({sku:'N31011',mainCategory:'家具',name:'Egyptian埃及棉-毛巾(斷)',externalPurchaseBlocked:true});const frozen=JSON.stringify(p);expect(core.purchaseUnitProduct(p)).toMatchObject({category:'毛巾',corrected:true});expect(JSON.stringify(p)).toBe(frozen);expect(core.purchaseUnitProduct({...p,supplier:'別人'}).category).toBe('家具');});
 it('2入組不是採購倍數，規格不同不混用',()=>{const p=product({name:'快乾精紡紗-加大毛巾 2入組 50×90'});expect(core.purchaseUnitProduct(p).size).toBe('加大毛巾/50×90/2入組');expect(core.purchaseUnitFromRules('上林',p,'',[])).toBe(1);expect(core.purchaseUnitFromRules('上林',p,'',[rule({sizeOption:'加大毛巾／50×90'})])).toBe(1);});
 it('依精確品號與系列規格排序，同優先衝突停止',()=>{const units=[rule({seriesOption:'',quantity:3}),rule(),rule({sizeOption:'加大毛巾／50×90',quantity:24}),rule({exactSkus:'T001',quantity:36})];expect(core.purchaseUnitFromRules('上林',product(),'',units)).toBe(36);expect(core.purchaseUnitFromRules('上林',product(),'',units.slice(0,3))).toBe(24);expect(()=>core.purchaseUnitFromRules('上林',product(),'', [rule(),rule({quantity:24})])).toThrow('衝突');});
 it('停用、供應商隔離及正式別名',()=>{expect(core.purchaseUnitFromRules('上林',product(),'', [rule({enabled:false})])).toBe(1);expect(core.purchaseUnitFromRules('上林分公司',product(),'', [rule()])).toBe(1);expect(core.purchaseUnitFromRules('上林別名',product({supplier:'上林別名'}),'',validate(input([rule()])).purchaseUnits)).toBe(12);});
 it('未知不猜，品類通用須明確設定',()=>{const p=product({name:'未命名商品'});expect(core.purchaseUnitProduct(p)).toMatchObject({series:'',size:''});expect(core.purchaseUnitFromRules('上林',p,'',[rule()])).toBe(1);expect(core.purchaseUnitFromRules('上林',p,'',[rule({seriesOption:''})])).toBe(12);expect(core.purchaseUnitFromRules('上林',{...p,mainCategory:''},'',[rule({seriesOption:''})])).toBe(1);});
 it('原18條規則與倍數不因無關新規則改變',()=>{
  for(const supplier of ['普優瑪寢具有限公司','力榮']){
   const legacy=[...['3.5尺','5尺','6尺','7尺'].map(size=>({supplier,conditionMode:'structured',productCategory:'床包',sizeOption:size,ruleName:'床包'+size,matchText:'床包|'+size,quantity:['5尺','6尺'].includes(size)?20:10,enabled:true})),...['薄被套','兩用被套'].flatMap(category=>['4.5×6.5尺','6×7尺'].map(size=>({supplier,conditionMode:'structured',productCategory:category,sizeOption:size,ruleName:category+size,matchText:'',quantity:supplier==='普優瑪寢具有限公司'&&category==='薄被套'&&size==='6×7尺'?20:10,enabled:true}))),{supplier,conditionMode:'structured',productCategory:'其它品項',sizeOption:'全部規格',ruleName:'其它品項',matchText:'',quantity:supplier==='力榮'?10:1,enabled:true}];
   const frozen=JSON.stringify(legacy);for(const u of legacy){expect(core.purchaseUnitFromRules(supplier,{name:u.productCategory+' '+u.sizeOption,size:u.sizeOption,mainCategory:u.productCategory,supplier},'',legacy.concat(rule()))).toBe(u.quantity);}expect(JSON.stringify(legacy)).toBe(frozen);
  }
 });
 it('舊特殊關鍵字維持原語意',()=>{const old={supplier:'上林',ruleName:'舊例外',matchText:'特殊|新品',quantity:7,enabled:true};expect(core.purchaseUnitFromRules('上林',{name:'特殊 新品'},'',[old,rule()])).toBe(7);expect(old.conditionMode).toBeUndefined();});
 it('預覽依別名及實際品號且不跨供應商',()=>{expect(core.previewPurchaseUnitRule(rule(),[product(),product({sku:'T002',supplier:'上林別名'}),product({supplier:'別人'})],[{name:'上林',aliases:['上林別名']}]).map(p=>p.sku)).toEqual(['T001','T002']);});
});
describe('分層後端檢核',()=>{
 it('新類別可用，原規則完整保留',()=>{const old={supplier:'上林',conditionMode:'structured',productCategory:'其它品項',sizeOption:'全部規格',ruleName:'舊',matchText:'',quantity:1,enabled:true};expect(validate(input([old,rule()])).purchaseUnits[0]).toEqual(old);});
 it.each([0,-1,1.5,10001,null])('拒絕啟用倍數%s',quantity=>expect(()=>validate(input([rule({quantity})]))).toThrow());
 it('停用數量留白不轉0',()=>expect(validate(input([rule({quantity:null,enabled:false})])).purchaseUnits[0].quantity).toBeNull());
 it('拒絕重複、錯誤模式、缺分類及非法品號',()=>{for(const units of [[rule(),rule()],[rule({conditionMode:'bad'})],[rule({productCategory:''})],[rule({exactSkus:'<script>'})]])expect(()=>validate(input(units))).toThrow();});
 it('舊頁寫入停止且保留同源角色CAS',()=>{const save=source.slice(source.indexOf('async function saveProcurementRules('),source.indexOf('async function accessSettings('));for(const required of ['X-Procurement-Rules-Version','verifyApprover','requireSameOrigin','AND version = ?'])expect(save).toContain(required);});
});

it('分層後端精準品號支援空白與全形，重疊例外仍拒絕',()=>{const saved=validate(input([rule({exactSkus:'Ｔ００１  T002'})]));expect(saved.purchaseUnits[0].exactSkus).toBe('T001 T002');expect(core.purchaseUnitFromRules('上林',product(),'',saved.purchaseUnits)).toBe(12);expect(()=>validate(input([rule({exactSkus:'T001 T002'}),rule({exactSkus:'T002,T003'})]))).toThrow('重疊');});
