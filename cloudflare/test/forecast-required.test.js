import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {describe,it,expect} from 'vitest';
const policySource=readFileSync('../procurement-planning/forecast-policy.js','utf8');
const app=readFileSync('../procurement-planning/app.js','utf8');
const gateSource=app.slice(app.indexOf('  function newPlanForecastReadiness()'),app.indexOf('  function requirementsReady()'));
const plan=()=>({analysisMonth:'2026-12',updatedAt:'2026-12-04T10:00:00Z',updatedBy:'approver@company.test',revenueChannels:[{company:'寬承',channel:'官網',amount:0},{company:'寬沐',channel:'門市',amount:1000}]});
function fixture(){const shared=plan();const context={elements:{month:{value:'2026-12'}},state:{budgetLoadedMonth:'2026-12',monthPlan:structuredClone(shared),revenueChannels:structuredClone(shared.revenueChannels)},fetchMonthPlan:async()=>shared};vm.createContext(context);vm.runInContext(policySource+'\n'+gateSource,context);return {context,shared,policy:context.ProcurementForecastPolicy,check:()=>context.assertNewPlanForecast(),ready:()=>context.newPlanForecastReadiness()};}
describe('建立新母批次前的月份預估門檻',()=>{
 it('完整並已儲存，明確0可通過，不以操作者的預估管理權限限制新建',async()=>{const f=fixture();expect(f.ready().ready).toBe(true);expect(await f.check()).toEqual({analysisMonth:'2026-12',updatedAt:f.shared.updatedAt,updatedBy:f.shared.updatedBy});});
 it.each([null,{...plan(),analysisMonth:'2026-11'},{...plan(),revenueChannels:[]},{...plan(),updatedAt:'bad'},{...plan(),updatedBy:''}])('缺紀錄／錯月份／舊空明細／不完整回條停止',async saved=>{const f=fixture();f.context.state.monthPlan=saved;expect(f.ready().ready).toBe(false);await expect(f.check()).rejects.toThrow();});
 it.each([null,'',NaN,-1,Infinity])('未填或無效金額停止 %s',amount=>{const f=fixture();f.context.state.monthPlan.revenueChannels[1].amount=amount;expect(f.ready().ready).toBe(false);});
 it('重複公司通路停止，不同公司同名可保留',()=>{const f=fixture();f.context.state.monthPlan.revenueChannels.push({...f.shared.revenueChannels[0],channel:' 官網 '});expect(f.ready().ready).toBe(false);});
 it.each(['budgetDirty','forecastSaving','forecastLoading'])('未儲存／儲存中／讀取中停止 %s',flag=>{const f=fixture();f.context.state[flag]=true;expect(f.ready().ready).toBe(false);});
 it('畫面與公司已儲存內容不符，及讀取月份不符時停止',()=>{const f=fixture();f.context.state.revenueChannels[0].amount=1;expect(f.ready().ready).toBe(false);f.context.state.revenueChannels=structuredClone(f.shared.revenueChannels);f.context.state.budgetLoadedMonth='2026-11';expect(f.ready().ready).toBe(false);});
 it('每次新建都要讀公司最新版本；版本變更或讀取失敗不採用',async()=>{const f=fixture();f.shared.updatedAt='2026-12-04T11:00:00Z';await expect(f.check()).rejects.toThrow('公司業績預估版本已更新');expect(f.ready().ready).toBe(false);f.context.state.newPlanForecastError='';f.context.fetchMonthPlan=async()=>{throw new Error('offline')};await expect(f.check()).rejects.toThrow('offline');});
 it('核對期間編輯、切月或重新儲存，不採用過期結果',async()=>{for(const mutate of [c=>c.state.budgetDirty=true,c=>c.elements.month.value='2027-01',c=>c.state.budgetEditSerial=1,c=>c.state.monthPlan.updatedAt='new']){const f=fixture();f.context.fetchMonthPlan=async()=>{mutate(f.context);return f.shared};await expect(f.check()).rejects.toThrow('核對期間');}});
 it('計算後再次核對同一依據；他人更新不能採用舊結果',async()=>{const f=fixture(),proof=await f.check();expect(await f.context.assertNewPlanForecast(proof)).toEqual(proof);f.shared.updatedAt='2026-12-04T12:00:00Z';await expect(f.context.assertNewPlanForecast(proof)).rejects.toThrow('公司業績預估版本已更新');});
 it('回匯、還原既有母子批次不經此新建門檻',()=>{for(const [start,end] of [['  function restoreWorkflowDraft(', '  async function saveSharedWorkflowDraft('],['  async function reviewReturn(', '  async function confirmSecondReview(']]){const a=app.indexOf(start),b=app.indexOf(end,a+1);expect(a).toBeGreaterThanOrEqual(0);expect(b).toBeGreaterThan(a);expect(app.slice(a,b)).not.toContain('assertNewPlanForecast(');}expect(app.match(/await assertNewPlanForecast\(/g)).toHaveLength(2);});
});
