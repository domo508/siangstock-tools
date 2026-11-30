(function(){
 'use strict';
 const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
 const actions={save:'暫存',submit:'送出申請',withdraw:'撤回修改',cancel:'取消申請',approve:'總部核准'};
 const labels={draft:'草稿',submitted:'待總部核准',approved:'已核准',cancelled:'已取消'};
 function mount(host,{api,batch,config,isBusy,setBusy}){
  const store=config.role==='store',open=['open','review','approved','erp_created'].includes(batch.batch.status);
  const own=batch.storeStatuses.find(s=>s.store_code===config.storeCode);
  const deadline=Math.max(Date.parse(batch.batch.lock_at),Date.parse(own?.reply_deadline_at||batch.batch.lock_at));
  const editable=store&&open&&(Date.now()<deadline||own?.correction_mode==='store');
  const path=`/batches/${encodeURIComponent(batch.batch.id)}/special-requests`;
  let rows=[],events=[],newId=crypto.randomUUID(),loading=false;
  const dirty=el=>[...el.querySelectorAll('[data-special-field]')].some(f=>f.value!==f.defaultValue);
  const field=(key,label,type='text',value='',max=120)=>`<label><span>${label}</span>${type==='textarea'?`<textarea data-special-field="${key}" maxlength="${max}" rows="2">${esc(value)}</textarea>`:`<input data-special-field="${key}" type="${type}" value="${esc(value)}" ${type==='number'?'min="1" max="100000" step="1"':`maxlength="${max}"`}>`}</label>`;
  const form=r=>`<div class="special-request-fields">${field('name','項目名稱','text',r.name||'')}${field('specification','規格／說明（選填）','textarea',r.specification||'',500)}${field('quantity','申請數量','number',r.quantity??1)}${field('unit','單位','text',r.unit||'',20)}${field('neededBy','需求日期（選填）','date',r.needed_by||'',10)}${field('reason','申請原因','textarea',r.reason||'',500)}</div>`;
  const action=(a,t)=>`<button type="button" class="${a==='submit'||a==='approve'?'primary':'secondary'}-button" data-special-action="${a}">${t}</button>`;
  const record=r=>{
   const edit=editable&&r.status==='draft',review=!store&&open&&r.status==='submitted';
   return `<article class="special-request-card" data-special-id="${esc(r.id)}" data-special-store="${esc(r.store_code)}" data-special-revision="${r.revision}"><h4>${esc(r.name)} <span class="batch-status">${labels[r.status]||'狀態未知'}</span></h4><p>${esc(r.store_code)} ${esc(config.stores[r.store_code]?.name||'')}</p>${edit?form(r):`<dl><dt>申請數量</dt><dd>${r.quantity} ${esc(r.unit)}</dd><dt>規格／說明</dt><dd>${esc(r.specification||'未填')}</dd><dt>需求日期</dt><dd>${esc(r.needed_by||'未指定')}</dd><dt>申請原因</dt><dd>${esc(r.reason)}</dd>${r.status==='approved'?`<dt>核准數量</dt><dd><strong>${r.approved_quantity} ${esc(r.unit)}</strong></dd><dt>總部說明</dt><dd>${esc(r.hq_note||'依申請核准')}</dd><dt>核准紀錄</dt><dd>${esc(r.approved_by)}・${esc(r.approved_at)}</dd>`:''}</dl>`}${review?`<div class="special-request-fields">${field('approvedQuantity','總部核准數量','number',r.quantity)}${field('hqNote','總部說明（改量必填）','textarea','',500)}</div>`:''}<div class="detail-actions">${edit?action('save','暫存此項目')+action('submit','送出此項目')+action('cancel','取消此項目'):editable&&r.status==='submitted'?action('withdraw','撤回修改'):review?action('approve','核准此特殊項目'):''}</div><p data-special-row-status role="status" aria-live="polite"></p>${edit||review?'<button type="button" class="secondary-button" data-special-discard>捨棄本項未存修改並讀取最新</button>':''}<details><summary>異動紀錄（${events.filter(e=>e.request_id===r.id).length}筆）</summary><ul>${events.filter(e=>e.request_id===r.id).map(e=>`<li>${esc(actions[e.action]||e.action)}・${esc(e.created_by)}・${esc(e.created_at)}</li>`).join('')}</ul></details></article>`;
  };
  host.innerHTML=`<h3>特殊項目申請（無品號）</h3><p>文宣、展示架等無品號項目，在本區獨立暫存、送出與總部核准；不計入商品件數、庫存、調撥數量或ERP檔。核准表示同意申請，尚未包含出貨追蹤。</p><p data-special-status role="status" aria-live="polite">目前狀態：正在讀取特殊項目。下一步：讀取完成後查看本區清單。</p><button type="button" class="secondary-button" data-special-refresh>更新特殊項目清單</button><button type="button" class="secondary-button" data-special-locate>前往${store?'申請區':'待核准清單'}</button>${!store?`<label><span>特殊項目門市篩選</span><select data-special-filter><option value="all">全部門市</option>${batch.storeStatuses.map(s=>`<option value="${esc(s.store_code)}">${esc(s.store_code)} ${esc(config.stores[s.store_code]?.name||'')}</option>`).join('')}</select></label>`:''}${editable?`<details open data-special-new><summary>新增特殊項目</summary><div data-special-new-form>${form({})}<div class="detail-actions">${action('save','暫存特殊項目')}${action('submit','送出特殊項目')}</div><p data-special-row-status role="status" aria-live="polite"></p></div></details>`:store?'<p>本批目前僅供查看；需新增或修改時，請聯絡總部確認回覆期限及批次狀態。</p>':''}<div data-special-list tabindex="-1"></div>`;
  async function confirmAt(container,message){
   setBusy(true);
   const box=document.createElement('div');box.className='result-alert';box.setAttribute('role','alert');
   const text=document.createElement('p');text.textContent=message;box.append(text);
   const yes=document.createElement('button'),no=document.createElement('button');yes.type=no.type='button';yes.className='primary-button';no.className='secondary-button';yes.textContent='確認執行';no.textContent='取消返回';box.append(yes,no);container.append(box);yes.focus();
   const answer=await new Promise(resolve=>{yes.addEventListener('click',()=>resolve(true),{once:true});no.addEventListener('click',()=>resolve(false),{once:true});});
   box.remove();setBusy(false);return answer;
  }
  const status=host.querySelector('[data-special-status]'),list=host.querySelector('[data-special-list]');
  function summary(){const n=rows.filter(r=>r.status==='submitted').length;status.textContent=`目前狀態：共${rows.length}項，${n}項待總部核准。下一步：${store?(editable?'在本區填寫後暫存或送出；一般商品另行確認。':'查看核准結果。'):open?'查看待核准項目及數量，逐項核准。':'本批已完成或取消，僅供查閱。'}`;}
  function filter(){const code=host.querySelector('[data-special-filter]')?.value||'all';list.querySelectorAll('[data-special-store]').forEach(el=>{el.hidden=code!=='all'&&el.dataset.specialStore!==code;});}
  async function reload(){
   if(loading||isBusy())return;loading=true;status.textContent='目前狀態：讀取中；保留目前輸入，不會自動送出。';
   try{const payload=await api(path);rows=payload.requests;events=payload.events;
    // Refresh never replaces an existing form. A stale form is rejected by its own revision at save time.
    for(const r of rows){const card=list.querySelector(`[data-special-id="${r.id}"]`);if(!card)list.insertAdjacentHTML('beforeend',record(r));else if(!dirty(card))card.outerHTML=record(r);else if(Number(card.dataset.specialRevision)!==r.revision)card.querySelector('[data-special-row-status]').textContent='此項已有新版；未存輸入仍保留。請先核對，再按捨棄本項未存修改讀取最新。';}
    list.querySelector('[data-special-empty]')?.remove();if(!rows.length)list.innerHTML='<p data-special-empty>尚無特殊項目申請。</p>';
    summary();filter();
   }catch(e){status.textContent=`讀取特殊項目失敗：${e.message} 請按更新清單重試；目前輸入保留。`;}finally{loading=false;}
  }
  host.addEventListener('change',e=>{if(e.target.matches('[data-special-filter]'))filter();});
  host.addEventListener('click',async e=>{
   if(e.target.closest('[data-special-locate]')){const target=host.querySelector('[data-special-new]')||list;if(target.tagName==='DETAILS')target.open=true;target.scrollIntoView({block:'start',behavior:'smooth'});(target.querySelector('input,button')||target).focus();return;}
   if(e.target.closest('[data-special-refresh]')){await reload();return;}
   const discard=e.target.closest('[data-special-discard]');if(discard){if(isBusy()||loading)return;const card=discard.closest('[data-special-id]');if(!await confirmAt(card,'確認捨棄此特殊項目的未存輸入並讀取最新？其它項目與商品輸入保留。'))return;try{setBusy(true);const payload=await api(path);const row=payload.requests.find(r=>r.id===card.dataset.specialId);if(!row)throw Error('找不到此項目');events=payload.events;card.outerHTML=record(row);filter();}catch(error){card.querySelector('[data-special-row-status]').textContent=error.message;}finally{setBusy(false);}return;}
   const button=e.target.closest('[data-special-action]');if(!button||isBusy()||loading)return;
   const card=button.closest('[data-special-id]'),container=card||host.querySelector('[data-special-new-form]'),feedback=container.querySelector('[data-special-row-status]');
   const action=button.dataset.specialAction,id=card?.dataset.specialId||newId;
   const input={action,expectedRevision:Number(card?.dataset.specialRevision||0),storeCode:config.storeCode};
   container.querySelectorAll('[data-special-field]').forEach(el=>{input[el.dataset.specialField]=['quantity','approvedQuantity'].includes(el.dataset.specialField)?Number(el.value):el.value;});
   const text=action==='approve'?'確認核准此特殊項目？此操作不會核准商品或產生ERP。':action==='submit'?'確認將此特殊項目送交總部核准？一般商品仍須另行送出。':action==='cancel'?'確認取消此草稿？紀錄仍會保留。':action==='withdraw'?'確認撤回此特殊項目以便修改？':null;
   if(text&&!await confirmAt(container,text))return;
   setBusy(true);button.disabled=true;feedback.textContent='目前狀態：處理中，請稍候；不會自動重送。';
   try{
    const result=await api(`${path}/${encodeURIComponent(id)}`,{method:'PUT',body:input});
    const r=result.request;rows=rows.filter(x=>x.id!==id).concat(r);events.push({request_id:id,action,created_by:r.updated_by,created_at:r.updated_at});
    if(card)card.outerHTML=record(r);else{list.querySelector('[data-special-empty]')?.remove();list.insertAdjacentHTML('beforeend',record(r));newId=crypto.randomUUID();container.querySelectorAll('[data-special-field]').forEach(el=>{el.value=el.type==='number'?'1':'';});feedback.textContent=`已${action==='submit'?'送出':'暫存'}特殊項目，可在下方清單查看。`;}
    const updated=list.querySelector(`[data-special-id="${r.id}"]`);updated.querySelector('[data-special-row-status]').textContent=`已完成：${labels[r.status]}。${r.status==='approved'?'原商品核准、數量及ERP不受影響。':''}`;summary();filter();
   }catch(error){feedback.textContent=`操作未完成：${error.message} 目前輸入保留；請先核對清單，不會自動重送。`;}
   finally{setBusy(false);if(button.isConnected)button.disabled=false;}
  });
  reload();
  return {hasUnsaved:()=>dirty(host)};
 }
 globalThis.StoreTransferSpecialRequests=Object.freeze({mount});
})();
