/* Independent month closing. Original workbooks and purchase workflow are never modified. */
(function(root){
  'use strict';
  const sources=[['master','商品主檔','核對成本版本；交易成本優先，主檔成本備援須揭露。'],['inventory','月底庫存','必須為結算月底快照，不能用現在庫存回填。'],['pending','全部狀態採購單','包含當月已到貨、部分到貨、已結案及未交，支援多檔。'],['transfer','期間調撥單','涵蓋整個結算月，包含最終收貨狀態。'],['sales','銷售明細','涵蓋整個結算月，可多檔或更長期間。'],['consignment','普優瑪寄庫表（選填）','請提供月底版本；未取得只揭露未知，不以目前寄庫取代歷史。']];
  const dateKeys=['inventory','pending','transfer','sales'];
  function prepare({core,month,master,inventory,pendingReports,transferReports,salesReports,openingInventoryCost=0,supplierReturns=0}){
    for(const report of [inventory,...pendingReports,...transferReports])if(report.errors?.length)throw new Error(`來源格式未通過：${report.errors.slice(0,3).map(e=>e.message||String(e)).join('；')}`);
    const end=root.ProcurementWorkflowPeriod.monthEnd(month);
    if(pendingReports.some(r=>(r.records||[]).some(row=>row.receiptDate && row.receiptDate>end)))throw new Error('採購資料含結算月底之後的收貨狀態；請提供月底全部狀態快照，避免將目前未交誤作月底未交。');
    const purchaseSummary=core.summarizePurchaseReports(pendingReports,month);
    const costSummary=core.summarizeCompanyCostFlows({analysisMonth:month,master,inventory,pendingReports,purchaseSummary,transferReports,salesReports,openingInventoryCost,supplierReturns});
    if(!costSummary.currentMonthSalesRecordCount)throw new Error('銷售資料沒有結算月份的有效紀錄，請核對月份與來源。');
    return {purchaseSummary,costSummary};
  }
  function createController({document,core,XLSX,writer,readWorkbook,ensureCurrent,getConfig,googleSources,getLoaded,version}){
    const el=id=>document.getElementById('closing-'+id), files={}, inputs={}, dates={}, statuses={};
    let epoch=0,busy=false,result=null,saved=false,mailSent=false;
    const today=()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10);
    function status(message,error=false){el('status').textContent=message;el('status').className='main-status'+(error?' error':'');}
    function lock(value){for(const node of el('card').querySelectorAll('input,button'))node.disabled=value; if(!value)el('confirm').disabled=saved||!getConfig()?.permissions?.canApprove;}
    function invalidate(){epoch++;result=null;saved=false;mailSent=false;el('result').hidden=true;el('retry').hidden=true;}
    function refreshCutoff(){try{const end=root.ProcurementWorkflowPeriod.monthEnd(el('month').value);el('cutoff').textContent=`結算截止：${end}；實際製作日：${today()}`;dateKeys.forEach(k=>{dates[k].value=end;});}catch{el('cutoff').textContent='請選擇結算月份';}}
    for(const [key,title,hint] of sources){
      const box=document.createElement('div');box.className='closing-source';
      const label=document.createElement('label');label.textContent=title+(key==='consignment'?'':'＊');
      const input=document.createElement('input');input.type='file';input.accept='.xlsx,.xls';input.id='closing-file-'+key;input.multiple=['sales','pending'].includes(key);inputs[key]=input;label.append(input);
      const note=document.createElement('p');note.textContent=hint;
      const info=document.createElement('p');info.setAttribute('role','status');info.textContent='尚未選擇';statuses[key]=info;
      box.append(label,note,info);
      if(dateKeys.includes(key)){const dl=document.createElement('label');dl.textContent='資料截止日＊';const di=document.createElement('input');di.type='date';di.id='closing-date-'+key;dates[key]=di;dl.append(di);box.append(dl);di.addEventListener('change',invalidate);}
      input.addEventListener('change',()=>{files[key]=[...input.files];statuses[key].textContent=files[key].length?files[key].map(f=>f.name).join('、'):'尚未選擇';invalidate();status('選檔已更新；請核對截止日及完整性後執行驗證。');});el('sources').append(box);
    }
    const nowMonth=today().slice(0,7);const [yy,mm]=nowMonth.split('-').map(Number);el('month').value=root.ProcurementWorkflowPeriod.monthEnd(nowMonth)===today()?nowMonth:new Date(Date.UTC(yy,mm-1,0)).toISOString().slice(0,7);refreshCutoff();
    el('month').addEventListener('change',()=>{invalidate();refreshCutoff();['complete','stock','basis'].forEach(k=>el(k).checked=false);});
    for(const key of ['complete','stock','basis','opening','returns'])el(key).addEventListener('change',invalidate);
    el('reuse').addEventListener('click',()=>{
      if(busy)return;invalidate();const loaded=getLoaded();
      for(const [key] of sources){if(loaded[key]?.length){files[key]=[...loaded[key]];statuses[key].textContent='待核對沿用：'+files[key].map(f=>f.name).join('、');if(dates[key])dates[key].value=loaded.dates?.[key]||'';}}
      ['complete','stock','basis'].forEach(k=>el(k).checked=false);
      status('已帶入可取得的原始檔供核對，尚未判定完整；不會改動採購選檔或批次。');
    });
    async function getJson(url){const r=await fetch(url,{cache:'no-store',headers:{Accept:'application/json'}});const v=await r.json();if(!r.ok)throw new Error(v.error||`HTTP ${r.status}`);return v;}
    async function run(){
      if(busy)return;busy=true;lock(true);const token=++epoch;el('run').disabled=true;el('confirm').disabled=true;el('result').hidden=true;result=null;saved=false;
      try{
        if(!await ensureCurrent())throw new Error('版本尚未確認，請查看上方提示；選檔保留。');
        if(!getConfig())throw new Error('請先完成公司登入。');
        const month=el('month').value,dt=Object.fromEntries(dateKeys.map(k=>[k,dates[k].value]));
        const check=root.ProcurementWorkflowPeriod.closingCheck({month,today:today(),dates:dt,complete:el('complete').checked,stockConfirmed:el('stock').checked,basisConfirmed:el('basis').checked});
        if(check.errors.length)throw new Error(check.errors.join('；'));
        for(const [key,title] of sources)if(key!=='consignment'&&!files[key]?.length)throw new Error(`請匯入${title}。`);
        const opening=Number(el('opening').value||0),returns=Number(el('returns').value||0);
        if(!Number.isFinite(opening)||opening<0||!Number.isFinite(returns)||returns<0)throw new Error('成本欄位請填有效非負數。');
        if(Object.values(files).reduce((n,v)=>n+v.length,0)>19)throw new Error('結算來源最多19份，請先合併同類來源再匯入，以完整保存每份來源校驗。');
        const workbooks={},hashes={};
        for(const [key,title] of sources){
          workbooks[key]=[];let index=0;
          for(const file of files[key]||[]){status(`正在讀取${title} ${++index}/${files[key].length}…`);workbooks[key].push(await readWorkbook(file));const digest=await crypto.subtle.digest('SHA-256',await file.arrayBuffer());(hashes[key]||=[]).push([...new Uint8Array(digest)].map(b=>b.toString(16).padStart(2,'0')).join(''));if(token!==epoch)throw new Error('資料已變更，請重新執行驗證。');}
        }
        const master=core.parseProductMasterWorkbook(workbooks.master[0],XLSX),inventory=core.parseInventoryWorkbook(workbooks.inventory[0],XLSX);
        const pendingReports=workbooks.pending.map(w=>core.parsePendingPurchaseWorkbook(w,XLSX));
        const transferReports=workbooks.transfer.map(w=>core.parseTransferWorkbook(w,XLSX));
        const salesReports=workbooks.sales.map(w=>core.parseSalesWorkbook(w,XLSX));
        const prepared=prepare({core,month,master,inventory,pendingReports,transferReports,salesReports,openingInventoryCost:opening,supplierReturns:returns});
        const warnings=[...(prepared.costSummary.warnings||[]),'商品主檔以本次提供版本估值；主檔備援成本不代表歷史交易成本。','來源完整及月底快照依操作人核對；資料日期聲明不能單獨證明完整。'];
        let consignment=null;
        if(workbooks.consignment.length){try{consignment=core.parseConsignmentWorkbook(workbooks.consignment[0],XLSX,{asOfDate:check.end});}catch(e){warnings.push('寄庫未驗證：'+e.message);}}
        if(!consignment)warnings.push('未取得可驗證的月底寄庫；相關現貨／供貨核對為未知。');
        const validation=core.buildAnalysis({master,inventory,pendingReports,transferReports,consignment:consignment||{records:[],dataAvailable:false},dates:{...dt,consignment:check.end}});
        const [ledger,previous]=await Promise.all([getJson('/api/procurement/ledger?month='+month),getJson('/api/procurement/cost-snapshot?month='+month)]);
        if(token!==epoch)throw new Error('資料已變更，請重新執行驗證。');
        if(!await ensureCurrent()||token!==epoch)throw new Error('版本或來源已變更；本次結果未採用。');
        const c=prepared.costSummary;
        const summary={analysisMonth:month,completedBy:getConfig().email,dataAsOfDate:check.end,managementCostToDate:c.managementCostToDate,forecastCost:c.forecastCost,actualReceiptCost:c.actualReceiptCost,committedAmount:Number(ledger.totals.committedAmount||0),currentMonthPayment:Number(ledger.totals.currentMonthPayment||0),futureMonthPayments:Number(ledger.totals.futureMonthPayments||0),warningCount:warnings.length,warnings};
        c.warnings = warnings;
        const wb=core.buildMonthEndWorkbook({analysisMonth:month,dates:dt,costSummary:c,purchaseSummary:prepared.purchaseSummary,ledger,validation},writer);
        if(!consignment){const rows=[['ERP品號','商品品名','未到貨量','月底公司庫存','月底寄倉現貨','排程後缺口','備註'],...(validation.rows||[]).map(row=>[row.sku,row.name,row.pendingQty,row.inventoryQty,'資料未取得','未驗證','未取得月底寄庫，不判定實際缺口'])];wb.Sheets['07_下月參考缺口']=writer.utils.aoa_to_sheet(rows);}
        const audit=[['結算月份',month],['結算截止',check.end],['製作時間',new Date().toISOString()],['資料核對','操作人確認整月來源及月底庫存；完整性非由有交易日推定'],['成本版本','本次主檔；歷史成本不足時列管理估值'],...warnings.map(w=>['提醒',w])];
        writer.utils.book_append_sheet(wb,writer.utils.aoa_to_sheet(audit),'07_結算依據');
        result={month,end:check.end,dates:dt,c,summary,wb,hashes,previous:previous.snapshot,validation};
        el('summary').replaceChildren();
        for(const [label,value] of [['當月成本耗用',c.managementCostToDate],['月底庫存成本',c.currentInventoryCost],['當月實際收貨成本',c.actualReceiptCost],['當月承諾認列',summary.committedAmount],['當月付款認列',summary.currentMonthPayment]]){const box=document.createElement('div'),t=document.createElement('strong'),v=document.createElement('p');t.textContent=label;v.textContent=new Intl.NumberFormat('zh-TW',{style:'currency',currency:'TWD'}).format(value);box.append(t,v);el('summary').append(box);}
        el('warnings').textContent=warnings.join('；');el('previous').textContent=previous.snapshot?`已有${previous.snapshot.checkpoint==='month-end'?'月底結算':'成本'}版本，更新於${previous.snapshot.updatedAt}；原整月成本${previous.snapshot.forecastCost}，本次${c.forecastCost}，差額${(c.forecastCost-Number(previous.snapshot.forecastCost||0)).toFixed(2)}。確認將保存修訂歷史並更新該月成本基準；原採購及其他月份保留。`:'本月尚無成本快照；確認後建立本月結算版本。';
        el('result').hidden=false;el('confirm').disabled=!getConfig()?.permissions?.canApprove;el('retry').hidden=true;
        status(`已完成${month}管理結算驗證；請核對報表及提醒。本流程沒有建立採購、核准或ERP異動。`);
      }catch(e){status('無法完成：'+e.message,true);}finally{busy=false;lock(false);}
    }
    function payload(r){return {analysisMonth:r.month,checkpoint:'month-end',dataAsOfDate:r.end,inventoryDate:r.dates.inventory,pendingDate:r.dates.pending,transferDate:r.dates.transfer,salesDate:r.dates.sales,forecastCost:r.c.forecastCost,managementCostToDate:r.c.managementCostToDate,actualReceiptCost:r.c.actualReceiptCost,directCost:r.c.directCost,kuanmuBaseCost:r.c.kuanmuBaseCost,kuanmuIntercompanyRevenue:r.c.kuanmuIntercompanyRevenue,currentInventoryCost:r.c.currentInventoryCost,inventoryBridgeCost:r.c.inventoryBridgeCost,source:r.c.source,maxSalesDate:r.c.maxSalesDate,transferReceivedCount:r.c.transferReceivedCount,b3MatchedCount:r.c.b3MatchedCount,warnings:r.summary.warnings.slice(0,30).map(w=>w.slice(0,300)),sourceHashes:Object.fromEntries(Object.entries(r.hashes).flatMap(([k,v])=>v.map((sha,i)=>[k+'-'+i,sha]))),calculationVersion:version,expectedUpdatedAt:r.previous?.updatedAt||'',expectedClosingToken:r.previous?.sourceHashes?.__closing||'',closingReason:el('reason').value.trim(),closingConfirmed:true};}
    async function send(r){if(!googleSources.token())throw new Error('公司Google授權已失效；請完成上方授權後按「只重寄」，不要重複確認結算。');const bytes=new Uint8Array(writer.write(r.wb,{type:'array',bookType:'xlsx',compression:true}));await googleSources.sendMonthEndReport(getConfig().notification?.recipient||'siang01@siangapato.com.tw',r.summary,r.month+'_月底結算驗證報表.xlsx',bytes);}
    async function confirm(){if(busy||!result||saved)return;busy=true;lock(true);el('confirm').disabled=true;const r=result,token=epoch;
      try{
        if(!await ensureCurrent())throw new Error('請先確認最新版。');if(!getConfig()?.permissions?.canApprove)throw new Error('需由採購核准者確認結算。');
        if(!el('reason').value.trim())throw new Error('請填寫結算／修訂原因。');
        const body=payload(r);status('正在保存該月結算版本…');
        const response=await fetch('/api/procurement/month-end',{method:'PUT',headers:{'Content-Type':'application/json','X-Procurement-Version':version},body:JSON.stringify(body)});const v=await response.json();if(!response.ok)throw new Error(v.error||`HTTP ${response.status}`);
        saved=true;r.previous=v.snapshot;
        if(token!==epoch){status('原結算版本已保存；選檔已變更，未寄送報表。請重新驗證並核對。',true);return;}
        // Download and email share the exact same final workbook with audit reason.
        writer.utils.sheet_add_aoa(r.wb.Sheets['07_結算依據'],[['確認時間',v.snapshot.updatedAt],['確認人',getConfig().email],['結算／修訂原因',body.closingReason]],{origin:-1});
        await send(r);mailSent=true;status('結算版本已保存，報表已寄送；原批次、核准、ERP及其他月份資料未變動。');
      }catch(e){status((saved?'結算已保存，寄送尚未完成：':'結算尚未保存：')+e.message,true);el('retry').hidden=!saved;}finally{busy=false;lock(false);el('confirm').disabled=saved||!getConfig()?.permissions?.canApprove;}
    }
    el('run').addEventListener('click',run);el('confirm').addEventListener('click',confirm);
    el('download').addEventListener('click',async()=>{if(busy||!result)return;if(await ensureCurrent())writer.writeFile(result.wb,result.month+'_月底結算驗證報表.xlsx',{compression:true});});
    el('retry').addEventListener('click',async()=>{if(busy||!saved||!result||mailSent)return;busy=true;el('retry').disabled=true;try{if(!await ensureCurrent())throw new Error('請確認最新版。');await send(result);mailSent=true;el('retry').hidden=true;status('已寄送本次已確認結算報表；沒有重複保存。');}catch(e){status(e.message,true);}finally{busy=false;el('retry').disabled=false;}});
    return {guidance:()=>({busy,ready:!!result,saved}),open:()=>{el('card').open=true;el('month').focus();}};
  }
  root.ProcurementMonthEnd=Object.freeze({prepare,createController});
})(globalThis);
