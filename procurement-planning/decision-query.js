/* Read-only explanation of saved decisions. No calculation, workflow restoration or business writes. */
(function(root) {
  'use strict';
  const norm = value => String(value ?? '').normalize('NFKC').trim().toLocaleLowerCase('zh-TW');
  const number = value => value !== null && value !== '' && value !== undefined && Number.isFinite(Number(value)) ? Number(value) : null;
  const display = value => number(value) === null ? '未保存' : Number(value).toLocaleString('zh-TW', {maximumFractionDigits:2});
  function parseSkus(value) {
    const items = [...new Set(norm(value).split(/[\s,，、;；]+/u).filter(Boolean))];
    if (items.length > 500) throw new Error('一次最多查詢500個完整品號，請分批查詢。');
    return items;
  }
  function buildIndex(analysis) {
    if (!analysis || !Array.isArray(analysis.rows)) throw new Error('這份批次未保存完整分析明細，無法判斷原因；請改用完整母批次。');
    const rows = new Map();
    for (const row of analysis.rows) if (norm(row.sku)) rows.set(norm(row.sku), {...row, calculationCheckpoint:analysis.checkpoint, lookupKind:'analysis'});
    for (const row of analysis.productExclusions || []) if (norm(row.sku) && !rows.has(norm(row.sku))) rows.set(norm(row.sku), {...row, lookupKind:'exclusion'});
    const catalog = analysis.manualAdditionCatalog?.rows || [];
    for (const row of catalog) if (norm(row.sku) && !rows.has(norm(row.sku))) rows.set(norm(row.sku), {...row, lookupKind:'catalog'});
    return [...rows.values()];
  }
  function explain(row) {
    const qty = number(row.suggestedPurchaseQty), raw = number(row.rawPurchaseQty);
    const fallback = row.supplyProfileKey === 'default' || /預設/.test(row.reviewPeriodLabel || '');
    let status, reason;
    if (row.lookupKind === 'exclusion') { status='review'; reason=[row.type,row.action].filter(Boolean).join('：') || '此品項被列為排除；原批次未保存詳細原因。'; }
    else if (row.lookupKind === 'catalog') { status='review'; reason='原批次商品目錄有此品號，但未保存其分析結果，無法認定為不需採購。'; }
    else if (row.externalPurchaseBlocked) { status='review'; reason=row.automaticExclusionReason || (row.discontinued ? '商品主檔標示停售／下架，停止一般自動採購。' : row.sellThroughStop ? '售完停採品項，停止一般自動採購。' : '本批次停止此商品的一般自動採購；詳細限制未保存，請核對主檔與供應商設定。'); }
    else if (row.manualSupplierReview) { status='review'; reason='供應商資料需人工確認，本批次未自動產生採購量；不代表沒有補貨需求。'; }
    else if (qty === null) { status='review'; reason='原批次未保存建議量，無法判斷是否需要採購。'; }
    else if (qty > 0 && row.releaseProtection?.applied) { status='positive'; reason=`補貨缺口${display(raw)}件；原月初低銷釋放${display(Number(row.releaseProtection.originalRate)*100)}%，因預估${row.releaseProtection.firstShortageDate}缺貨、早於${row.releaseProtection.arrivalDate}到貨，已套用國外供應空窗保護，改為${display(Number(row.releaseProtection.effectiveRate)*100)}%，建議採購${display(qty)}件。到貨前流失需求不追加，仍須另行協調供貨。`; }
    else if (qty > 0) { status='positive'; reason=`本批次建議採購${display(qty)}件，來源：${row.recommendationSource || '原批次未保存'}。已依本批次採購單位與進位規則處理。`; }
    else if (raw !== null && raw > 0 && number(row.releaseRate)===0 && number(row.releasedPurchaseQty)===0) { status='zero'; reason=`有補貨缺口約${display(raw)}件；${row.calculationCheckpoint==='month-start'?'依月初採購規則，':''}本品項${row.tier?'屬'+row.tier+'商品，':''}本批次釋放比例為0%，因此建議0件。此結果不代表沒有補貨需求。`; }
    else if (raw !== null && raw > 0) { status='zero'; reason='原始需求大於0，但經本批次釋出、進位或採購單位處理後，建議量為0；請核對下方原始缺口與採購倍數。'; }
    else if (raw === 0) { status='zero'; reason='依本批次需求、庫存及有效未交抵扣後，淨採購缺口為0，因此未產生建議量。'; }
    else { status='zero'; reason='本批次建議量為0；舊資料未保存完整缺口依據，無法進一步確認原因。'; }
    const notices=[];
    if (fallback) notices.push('使用預設供應週期，請確認是否符合實際交期；更新規則後須重新產生建議才會套用。');
    if (row.productStatusPendingReview) notices.push('貨品狀態待確認；沿用原有回匯規則。');
    if (row.manualSupplierReview) notices.push('供應商資料需人工確認。');
    if (row.consignmentDataAvailable === false) notices.push('寄庫資料未驗證，不能將未知視為0。');
    if (row.supplyWindow?.firstShortageDate) notices.push(`到貨前預估缺貨日：${row.supplyWindow.firstShortageDate}；到貨前流失需求不遞延。`);
    return {status,reason,notices,fallback,review:status==='review'||notices.length>0};
  }
  function search(index, options={}) {
    const skus=parseSkus(options.skus), exact=new Set(skus), keyword=norm(options.keyword), supplier=norm(options.supplier);
    const scope=index.filter(r=>(!exact.size||exact.has(norm(r.sku)))&&(!keyword||norm(r.sku).includes(keyword)||norm(r.name).includes(keyword))&&(!supplier||norm(r.supplier)===supplier));
    const rows=scope.filter(row=>{const e=explain(row);return !options.filter || (options.filter==='default'?e.fallback:options.filter==='review'?e.review:e.status===options.filter);}).sort((a,b)=>norm(a.sku).localeCompare(norm(b.sku),'zh-Hant'));
    const available=new Set(index.map(r=>norm(r.sku)));
    return {rows,missing:skus.filter(s=>!available.has(s)),filteredOut:skus.filter(s=>available.has(s)&&!rows.some(r=>norm(r.sku)===s))};
  }
  function validateSnapshot(snapshot) {
    if (snapshot?.activeWorkUnit || (snapshot?.review && snapshot?.stage !== 'analysis')) throw new Error('讀到的是子批次／回匯範圍，請改用完整公司共用母批次。');
    buildIndex(snapshot?.analysis);
    if (!snapshot.analysis.rows.length) throw new Error('母批次未保存商品分析明細，請先確認來源。');
    return snapshot;
  }
  function createController({document:doc,ensureCurrent,decode,getCurrent,getRulesVersion,getMasterHash,fetch:request=root.fetch?.bind(root)}) {
    const get=id=>doc.getElementById('decision-'+id), status=get('status');
    let snapshot=null,index=[],busy=false,epoch=0,matches=[],shown=0;
    const text=(tag,value,className)=>{const e=doc.createElement(tag);e.textContent=value;if(className)e.className=className;return e;};
    function say(message,error=false){status.textContent=message;status.className='decision-status'+(error?' error':'');}
    function setBusy(value){busy=value;for(const id of ['load','search','more'])get(id).disabled=value;}
    function provenance(){
      const a=snapshot.analysis,meta=a.meta||{},master=meta.masterSource||{},hash=master.sha256||meta.sourceHashes?.master||'',rv=a.appliedRules?.version;
      const id=snapshot.parentBatchId||snapshot.id||'未保存';
      get('source-info').textContent=`${get('source').value==='latest'?'最新公司共用母批次':'目前批次'}｜資料截至 ${a.asOfDate||'未保存'}｜庫存截至 ${snapshot.controls?.inventoryDate||'未保存'}`;
      const created=String(id).match(/^PLAN-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/);
      const date=created?`${created[1]}-${created[2]}-${created[3]}T${created[4]}:${created[5]}:${created[6]}Z`:snapshot.createdAt;
      const dateLabel=date?new Date(date).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false}):'未保存';
      const currentVersion=getRulesVersion(),currentHash=getMasterHash();
      const changed=(rv!=null&&currentVersion!=null&&Number(rv)!==Number(currentVersion))||(hash&&currentHash&&hash!==currentHash);
      get('provenance').textContent=`母批次編號：${id}；母批次建立（台北）：${dateLabel}；主檔：${master.name||'未保存檔名'}；來源更新：${master.modifiedTime||'未保存'}；SHA-256：${hash||'未保存'}；原計算規則版本：${rv??'未保存'}。${changed?'目前已載入的主檔或規則版本不同，本批次尚未套用更新；需另行重新產生建議。':'查詢只沿用原批次；未在此重新讀取Google主檔或即時ERP，也不會套用後來的設定。'}`;
    }
    function renderMore(){
      const fragment=doc.createDocumentFragment();
      for(const row of matches.slice(shown,shown+30)) {
        const e=explain(row),card=text('article','', 'decision-item');
        card.append(text('h3',`${row.sku}｜${row.name||'品名未保存'}`),text('p',`主檔供應商：${row.supplier||'未保存'}；${e.status==='positive'?'有建議採購':e.status==='zero'?'無建議採購':'資料／限制待確認'}`),text('p',e.reason,'decision-reason'));
        const appliedRate=number(row.rawPurchaseQty)>0 && number(row.releasedPurchaseQty)!==null ? Number(row.releasedPurchaseQty)/Number(row.rawPurchaseQty) : number(row.effectiveReleaseRate??row.releaseRate);
        const dl=doc.createElement('dl'),stores=row.storeInventoryByCode?Object.values(row.storeInventoryByCode):[];
        const storeTotal=stores.length&&stores.every(v=>number(v)!==null)?stores.reduce((s,v)=>s+Number(v),0):null;
        for(const [label,value] of [['總倉可用庫存',display(row.inventoryQty)],['計算範圍門市庫存',display(storeTotal)],['採購未交總量',display(row.pendingQty)],['本次可抵扣未交',display(row.effectivePendingQty)],['建議採購量',display(row.suggestedPurchaseQty)],['原始淨採購缺口',display(row.rawPurchaseQty)],['商品分級',row.tier||'未保存'],['原分批釋放比例',number(row.releaseRate)===null?'未保存':display(Number(row.releaseRate)*100)+'%'],['實際釋放比例',appliedRate===null?'未保存':display(appliedRate*100)+'%'],['釋放後需求',display(row.releasedPurchaseQty)],['總部需求',display(row.hqDemandQty)],['門市扣庫存後需求',display(row.storeDemandQty)],['交期／檢視期',`${display(row.supplierLeadDays)}／${display(row.reviewDays)}天`],['實際保障天數',display(row.targetCoverageDays)],['採購倍數',display(row.packSize)],['預估到貨日',row.supplyWindow?.arrival||row.expectedArrivalDate||'未保存']]){const box=doc.createElement('div');box.append(text('dt',label),text('dd',value));dl.append(box);}
        card.append(dl);
        const details=doc.createElement('details');details.append(text('summary','查看銷售、規則與提醒'),text('p',`近6週銷售：${display(row.recent6Qty)}；近12週：${display(row.recent12Qty)}；預估日需求：${display(row.forecastDailyQty)}；供應交期類型：${row.supplyProfileLabel||'未保存'}。總部／門市需求與缺口為原計算值；海外到貨窗口、活動、保護及進位可能另有處理，不在此重新計算。`));
        for(const note of e.notices)details.append(text('p',note));card.append(details);fragment.append(card);
      }
      shown=Math.min(matches.length,shown+30);get('results').append(fragment);get('more').hidden=shown>=matches.length;
    }
    function run(){
      if(busy)return;
      if(!snapshot){say('尚無可查詢來源；請先讀取完整母批次。',true);return;}
      try{
        provenance();const result=search(index,{keyword:get('keyword').value,skus:get('skus').value,supplier:get('supplier').value,filter:get('filter').value});matches=result.rows;shown=0;get('results').replaceChildren();renderMore();
        say(`找到${matches.length}項，已顯示${shown}項。${result.missing.length?'批次中找不到：'+result.missing.join('、')+'；找不到不代表不需採購。':''}${result.filteredOut.length?'已找到但被目前條件篩除：'+result.filteredOut.join('、')+'。':''}`);
      }catch(error){say(error.message,true);get('results').replaceChildren();get('more').hidden=true;}
    }
    async function load(){
      const token=++epoch;setBusy(true);snapshot=null;index=[];matches=[];get('results').replaceChildren();get('more').hidden=true;get('source-info').textContent='正在讀取查詢來源…';get('provenance').textContent='';say('正在讀取原批次分析資料…');
      try{
        if(!await ensureCurrent())throw new Error('版本尚未確認或已有新版，請依上方提示重新載入最新版。');
        let candidate;
        if(get('source').value==='current'){
          candidate=getCurrent();
          if(candidate?.activeWorkUnit){const id=candidate.parentBatchId||candidate.id;if(!id)throw new Error('子批次缺少母批次編號，請改用最新公司共用母批次。');const response=await request('/api/procurement/collaboration-drafts/'+encodeURIComponent(id),{cache:'no-store',headers:{Accept:'application/json'}});if(!response.ok)throw new Error('無法讀取此子批次的完整母批次（HTTP '+response.status+'）。');candidate=await decode((await response.json()).draft);}
        }else{
          const response=await request('/api/procurement/decision-source',{cache:'no-store',headers:{Accept:'application/json'}});
          if(!response.ok)throw new Error('公司共用來源讀取失敗（HTTP '+response.status+'），請確認公司登入後重試。');
          const result=await response.json();if(!result.draft)throw new Error('目前沒有完整公司共用母批次；可改選目前已開啟的完整批次。');candidate=await decode(result.draft);
        }
        if(token!==epoch)return;
        if(!candidate)throw new Error('尚未開啟批次；請改用最新公司共用母批次。');
        validateSnapshot(candidate);snapshot=candidate;index=buildIndex(candidate.analysis);
        const suppliers=[...new Set(index.map(r=>r.supplier).filter(Boolean))].sort((a,b)=>a.localeCompare(b,'zh-Hant'));get('supplier').replaceChildren();const all=text('option','全部供應商');all.value='';get('supplier').append(all);for(const name of suppliers){const option=text('option',name);option.value=name;get('supplier').append(option);}
        provenance();say(`已讀取${index.length}項商品；請輸入條件後查詢，無需重新匯入四檔。`);
      }catch(error){if(token===epoch){snapshot=null;index=[];get('source-info').textContent='查詢來源未取得；未採用舊查詢資料。';say(error.message,true);}}
      finally{if(token===epoch)setBusy(false);}
    }
    get('load').addEventListener('click',load);get('source').addEventListener('change',load);get('search').addEventListener('click',run);get('more').addEventListener('click',renderMore);
    get('keyword').addEventListener('keydown',event=>{if(event.key==='Enter'){event.preventDefault();run();}});
    get('clear').addEventListener('click',()=>{for(const id of ['keyword','skus','supplier','filter'])get(id).value='';get('results').replaceChildren();get('more').hidden=true;say('已清除條件；來源保留，請重新查詢。');});
    return Object.freeze({load});
  }
  root.ProcurementDecisionQuery=Object.freeze({parseSkus,buildIndex,explain,search,validateSnapshot,createController});
})(globalThis);
