import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {it,expect} from 'vitest';
import {STORE_REASON_OPTIONS,validStoreReason} from '../worker/src/store-transfer-reasons';
const source=readFileSync('../store-transfer/app.js','utf8');
function fn(name){const m=source.match(new RegExp(`  function ${name}\\([^]*?\\n  \\}`));if(!m)throw Error(name);return m[0];}
const state={config:{role:'store',storeReasonOptions:STORE_REASON_OPTIONS}},ctx={state};vm.createContext(ctx);
vm.runInContext(['escapeHtml','storeReasonDirection','storeReasonChoices','storeReasonSelect','validRowStoreReason'].map(fn).join('\n'),ctx);
const row=(quantity,suggested,manual,savedQuantity,savedReason,reason)=>({dataset:{suggested:String(suggested),manual:String(manual),savedQuantity:savedQuantity===null?'':String(savedQuantity),savedReason},querySelector:s=>({value:s==='[data-reason]'?reason:String(quantity)})});
it('前後台在新品、原建議、已新增、加減量、0、未改量及歷史文字矩陣逐項一致',()=>{
 for(const suggested of [0,2])for(const manual of [false,true])for(const saved of [null,0,2,3])for(const quantity of [0,1,2,3,4])for(const savedReason of ['', '舊原因Ａ／保留','當日售出回補','目前庫存足夠'])for(const reason of ['', '舊原因Ａ／保留',...STORE_REASON_OPTIONS.increase,...STORE_REASON_OPTIONS.decrease,'任意文字']){
  expect(ctx.validRowStoreReason(row(quantity,suggested,manual,saved,savedReason,reason))).toBe(validStoreReason(reason,quantity,suggested,manual,saved,savedReason));
 }
});
it('加量五項、減量三項；選單不預選；選中長原因另有完整換行文字',()=>{
 const up=ctx.storeReasonSelect('',3,2,false,2,true);expect(up).toContain('<select data-reason');expect((up.match(/<option /g)||[])).toHaveLength(6);expect(up).not.toContain(' selected');expect(up).toContain('希望配給');expect(up).not.toContain('目前庫存足夠');
 const down=ctx.storeReasonSelect('',0,2,false,2,true);expect((down.match(/<option /g)||[])).toHaveLength(4);expect(down).not.toContain('希望配給');expect(down).toContain('門市陳列／倉儲空間不足');
 const long=ctx.storeReasonSelect(STORE_REASON_OPTIONS.increase[2],3,2,false,2,true);expect(long).toContain('data-store-reason-caption>顧客詢問款式現場無展示或現貨');
});
it('舊原因與跨方向已選原因不會被靜默清除；皆跳脫HTML且不可輸入任意新答案',()=>{
 const html=ctx.storeReasonSelect('舊原因<script>',3,2,false,3,true);expect(html).toContain('舊原因&lt;script&gt;');expect(html).toContain('原原因（保留；改量請重選）');expect(html).not.toContain('<script>');expect(html).not.toContain('<textarea');
 const changed=ctx.storeReasonSelect('希望配給',0,2,false,2,true);expect(changed).toContain('value="希望配給" selected');expect(ctx.validRowStoreReason(row(0,2,false,2,'希望配給','希望配給'))).toBe(false);
});
it('總部自由文字不套用門市原因限制，門市原因缺設定則新異動停止',()=>{
 state.config.role='hq';expect(ctx.validRowStoreReason(row(3,2,false,2,'','總部說明'))).toBe(true);state.config.role='store';const previous=state.config.storeReasonOptions;state.config.storeReasonOptions=null;expect(ctx.validRowStoreReason(row(3,2,false,2,'','希望配給'))).toBe(false);state.config.storeReasonOptions=previous;
});
