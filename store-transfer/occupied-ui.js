(function(global){
'use strict';
const SOURCE_LABELS=Object.freeze({'inventory-file':'最新公司庫存','transfer-file':'期間調撥單','occupied-file':'佔用明細'});
async function readSource(id,file,read){
 const label=SOURCE_LABELS[id];if(!label)throw Error('無法確認匯入來源，請重新選擇報表。');
 try{if(!file)throw Error('尚未選擇檔案。');return await read(file);}
 catch(cause){const error=Error(`${label}${file?.name?'（'+file.name+'）':''}未通過檢查：${cause.message||'讀取失敗。'}`);error.sourceId=id;error.sourceLabel=label;throw error;}
}
function mount(options){
 const $=id=>document.getElementById(id),C=global.OccupiedInventory,escape=v=>String(v??'').replace(/[&<>"']/g,x=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[x]));
 let audit=null,confirmed=null,decisions={},epoch=0,busy=false,page=0;const selected=new Set();
 const contextKey=()=>JSON.stringify(options.contextKey());
 let signature='',readFailed=false,expanded=false,manualFinished=false,failure=null;
 const decided=r=>!!r.automaticDecision||(['reserve','ignore'].includes(decisions[r.id]?.action)&&!!decisions[r.id]?.reason?.trim());
 function status(text,error=false){const pending=audit?.rows.filter(r=>r.mode==='review'&&!decided(r)).length||0;$('occupied-status').textContent=confirmed&&!error?(manualFinished?'異常處理完成，可繼續產生建議。':'已自動處理，無需另外確認。'):audit&&!error?(pending?`有${pending}列異常待處理。`:'異常決策已填妥，請完成處理。'):text;$('occupied-status').classList.toggle('error',error);$('occupied-detail-status').textContent=text;}
 function clearSourceErrors(){for(const id of ['inventory-file','transfer-file']){const e=$(id+'-error');e.textContent='';e.hidden=true;}}
 function invalidate(){epoch++;clearSourceErrors();failure=null;audit=null;confirmed=null;decisions={};selected.clear();signature='';readFailed=false;expanded=false;manualFinished=false;render();options.invalidateCalculation();status('產生建議時自動檢查，無需另外確認。');}
 function render(){
  const issues=!!audit&&!confirmed;
  const prerequisite=failure&&['inventory-file','transfer-file'].includes(failure.sourceId);
  $('occupied-read').disabled=busy;$('occupied-read').hidden=busy||(!readFailed&&!issues&&!prerequisite);$('occupied-read').textContent=prerequisite?'前往'+failure.sourceLabel:readFailed?'重新檢查佔用':expanded?'收合異常明細':'查看並處理異常';$('occupied-read').setAttribute('aria-expanded',String(issues&&expanded));$('occupied-read').setAttribute('aria-controls',prerequisite?failure.sourceId+'-error':'occupied-exceptions');
  $('occupied-exceptions').hidden=!issues||!expanded;
  $('occupied-review').hidden=!audit||!!confirmed;
  $('occupied-confirm').disabled=busy||!audit;$('occupied-confirm').hidden=!!confirmed||!audit;
  if(!audit)return;
  const search=$('occupied-search').value.normalize('NFKC').trim().toUpperCase();
  const all=audit.rows.filter(r=>r.mode!=='outside'&&(!search||`${r.sku} ${r.name} ${r.document} ${r.original}`.toUpperCase().includes(search))&&(!$('occupied-pending').checked||(r.mode==='review'&&!decided(r))));
  page=Math.max(0,Math.min(page,Math.ceil(all.length/50)-1));const shown=all.slice(page*50,page*50+50);
  $('occupied-count').textContent=`本次範圍${audit.rows.filter(r=>r.mode!=='outside').length}列；待確認${audit.rows.filter(r=>r.mode==='review'&&!decided(r)).length}列；目前篩選${all.length}列，第${page+1}頁。本頁${shown.length}列，已選${selected.size}列。`;
  $('occupied-prev').disabled=page===0;$('occupied-next').disabled=(page+1)*50>=all.length;
  $('occupied-rows').innerHTML=shown.map(r=>`<tr><td><input type="checkbox" data-occupied-select="${r.id}" aria-label="選取第${r.sourceRow}列 ${escape(r.sku)}" ${selected.has(r.id)?'checked':''} ${r.mode!=='review'||r.automaticDecision?'disabled':''}></td><td>${r.sourceRow}<br>${escape(r.warehouse)}</td><td><strong>${escape(r.sku)}</strong><br>${escape(r.name)}</td><td>${r.quantity}</td><td>${escape(r.type)}<br>${escape(r.document)}<br>${escape(r.original||'')}</td><td>${escape(r.reason)}</td><td>${r.automaticDecision?escape(r.automaticDecision.reason):r.mode==='transfer'?'調撥已計入，不重扣':`<select data-occupied-action="${r.id}" aria-label="第${r.sourceRow}列確認方式"><option value="">待確認</option>${r.canReserve?'<option value="reserve" '+(decisions[r.id]?.action==='reserve'?'selected':'')+'>確認有效並保留數量</option>':''}<option value="ignore" ${decisions[r.id]?.action==='ignore'?'selected':''}>確認不另採用</option></select><input data-occupied-reason="${r.id}" aria-label="第${r.sourceRow}列確認原因" maxlength="300" value="${escape(decisions[r.id]?.reason||'')}" placeholder="請填有效性或不採用原因">`}</td></tr>`).join('');
 }
 async function readReport(file){
  if(typeof Worker!=='function')throw Error('瀏覽器不支援背景讀檔，請使用最新版Chrome或Edge。');
  const worker=new Worker('../procurement-planning/occupied-reader-worker.js?v=20261214-transfer-occupied-documents-r1');
  return new Promise((resolve,reject)=>{const end=()=>{clearTimeout(timer);worker.terminate();};const timer=setTimeout(()=>{end();reject(Error('佔用明細讀取逾時，請確認檔案並重新核對。'));},180000);
   worker.onmessage=e=>{if(e.data.progress){status(`正在背景讀取佔用明細，已檢查${Number(e.data.progress).toLocaleString()}列…原檔不會上傳。`);return;}end();e.data.ok?resolve(e.data.report):reject(Error(e.data.message));};worker.onerror=()=>{end();reject(Error('佔用讀檔元件載入失敗，請重新整理最新版後再試。'));};worker.postMessage({file});
  });
 }
 async function prepare(){
  if(busy)return;const token=++epoch,key=contextKey();busy=true;readFailed=false;expanded=false;manualFinished=false;confirmed=null;audit=null;decisions={};selected.clear();render();options.invalidateCalculation();
  failure=null;clearSourceErrors();let phase='version';
  status('正在核對庫存、調撥與佔用來源，不會建立或儲存批次…');
  try{
   if(!await options.checkVersion())throw Error('版本尚未確認，請查看上方提示。');
   phase='prerequisite';const context=await options.loadContext();
   phase='occupied';const file=$('occupied-file').files[0];
   const report=await readSource('occupied-file',file,readReport);
   if(token!==epoch)return;
   if(key!==contextKey())throw Error('核對期間來源／日期／門市已變更，請重新核對。');
   audit=C.automatic(report,context.transfer,{snapshotDate:options.proposalDate(),proposalDate:options.proposalDate(),stores:options.stores()});signature=key;page=0;
   if(!audit.pending){confirmed=C.confirm(audit,decisions);status(`佔用已自動處理：保留${confirmed.counts.adopted}列、略過${confirmed.counts.ignored}列、調撥已計入${confirmed.counts.transfer}列。未列出的本次倉別視為零佔用${audit.zeroWarehouses.length?'（'+audit.zeroWarehouses.join('、')+'）':''}；無需另行確認。`);}else status(`佔用檢查完成，只有${audit.pending}列異常需處理；正常資料已自動判讀，未列出的本次倉別視為零佔用。`);
  }catch(e){if(token===epoch){
   failure=e;
   if(['inventory-file','transfer-file'].includes(e.sourceId)){
    const target=$(e.sourceId+'-error');target.textContent=e.message;target.hidden=false;
    status(`佔用明細尚未檢查；請先修正「${e.sourceLabel}」，原選檔保留。`,true);
   }else if(phase==='occupied'){readFailed=true;status(e.message,true);}
   else status(`${phase==='version'?'版本核對':'前置來源檢查'}未完成：${e.message}`,true);
  }}finally{busy=false;render();if(token===epoch)options.onReady();}
 }
 function bulk(action){
  const reason=$('occupied-bulk-reason').value.trim();if(!reason){status('請先填寫本次批次確認原因。',true);$('occupied-bulk-reason').focus();return;}
  if(!audit)return;const rows=audit.rows.filter(r=>selected.has(r.id)&&r.mode==='review');
  if(!rows.length){status('請先勾選要確認的明細。',true);return;}
  if(action==='reserve'&&rows.some(r=>!r.canReserve||r.duplicateGroup)){status('所選明細含無法採用或來源重疊列；請逐筆選擇實際履約來源，不能整批採用。',true);return;}
  for(const row of rows)decisions[row.id]={action,reason};confirmed=null;selected.clear();render();options.invalidateCalculation();status('已更新本機核對結果，請按「完成異常處理並繼續」；尚未產生建議。');
 }
 async function finish(){
  if(!audit||busy)return;
  confirmed=null;options.invalidateCalculation();
  try{if(!await options.checkVersion())return;if(signature!==contextKey())throw Error('來源已變更，請重新核對。');confirmed=C.confirm(audit,decisions);manualFinished=true;status(`佔用核對完成：確認保留${confirmed.counts.adopted}列、不另採用${confirmed.counts.ignored}列、調撥已計入${confirmed.counts.transfer}列。下一步：由您按「產生本週調撥建議」。`);options.onReady();}
  catch(e){confirmed=null;status(`尚未完成：${e.message}`,true);}finally{render();}
 }
 $('occupied-read').addEventListener('click',()=>{if(failure&&['inventory-file','transfer-file'].includes(failure.sourceId)){const target=$(failure.sourceId+'-error');target.scrollIntoView({block:'center',behavior:'smooth'});target.focus({preventScroll:true});return;}if(readFailed)return prepare();if(!audit||confirmed||busy)return;expanded=!expanded;render();if(expanded){$('occupied-exceptions').scrollIntoView({block:'start',behavior:'smooth'});$('occupied-exceptions-title').focus({preventScroll:true});}});$('occupied-confirm').addEventListener('click',finish);
 $('occupied-adopt').addEventListener('click',()=>bulk('reserve'));$('occupied-ignore').addEventListener('click',()=>bulk('ignore'));
 $('occupied-select-page').addEventListener('click',()=>{for(const input of $('occupied-rows').querySelectorAll('[data-occupied-select]:not(:disabled)'))selected.add(input.dataset.occupiedSelect);render();});
 $('occupied-clear-selection').addEventListener('click',()=>{selected.clear();render();});
 $('occupied-rows').addEventListener('change',event=>{const t=event.target;if(t.dataset.occupiedSelect){t.checked?selected.add(t.dataset.occupiedSelect):selected.delete(t.dataset.occupiedSelect);render();return;}const id=t.dataset.occupiedAction||t.dataset.occupiedReason;if(!id)return;decisions[id]||={action:'',reason:''};if(t.dataset.occupiedAction)decisions[id].action=t.value;else decisions[id].reason=t.value;confirmed=null;options.invalidateCalculation();});
 $('occupied-rows').addEventListener('input',event=>{const id=event.target.dataset.occupiedReason;if(id){decisions[id]||={action:'',reason:''};decisions[id].reason=event.target.value;confirmed=null;options.invalidateCalculation();}});
 ['occupied-search','occupied-pending'].forEach(id=>$(id).addEventListener('input',()=>{page=0;render();}));
 $('occupied-prev').addEventListener('click',()=>{page--;render();});$('occupied-next').addEventListener('click',()=>{page++;render();});
 render();
 return {invalidate,failure:()=>failure?{sourceId:failure.sourceId||null,sourceLabel:failure.sourceLabel||null,message:failure.message}:null,hasIssues:()=>!!audit&&!confirmed,busy:()=>busy,ready:()=>!!confirmed&&!busy&&signature===contextKey(),async ensure(){if(busy)throw Error('佔用明細正在處理，請等待完成，不需重複按下。');if(this.ready())return true;if(audit&&signature===contextKey()){if(audit.rows.some(r=>r.mode==='review'&&!decided(r)))throw Error('請先處理佔用區列出的異常，再產生調撥建議。');await finish();}else await prepare();if(!this.ready()){if(failure)throw failure;throw Error(audit?.pending?'請先處理佔用區列出的異常，再產生調撥建議。':'來源或條件已變更，請依畫面提示重新檢查。');}return true;},basis(){if(!confirmed||signature!==contextKey()||busy)throw Error('請先完成本次佔用明細核對，缺資料不當成0。');return structuredClone(confirmed);}};
}
global.StoreTransferOccupiedUI={mount,readSource};
})(globalThis);
