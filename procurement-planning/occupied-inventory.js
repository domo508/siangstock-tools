(function (global) {
  "use strict";
  const VERSION = 'occupied-v1';
  const norm = v => String(v ?? '').normalize('NFKC').trim();
  const code = v => norm(v).toUpperCase();
  const isHold = type => ['庫存凍結','庫存凍結單'].includes(type);
  const isStockDocument = type => ['出庫單','入庫單'].includes(type);
  const key = (warehouse,sku) => `${warehouse}|${sku}`;
  const columns = {warehouse:['店倉編號','倉庫編號'],sku:['貨號','ERP品號'],name:['品名','商品品名'],quantity:['佔用庫存','占用庫存'],type:['單據類別'],document:['單據編碼'],original:['原訂單號'],added:['單據新增時間'],color:['色號'],size:['碼號'],barcode:['條碼']};
  const header = v => norm(v).replace(/[\s\u200B-\u200D\uFEFF]/g,'');
  function collector() {
    let mapping=null, scanned=0, zeroCount=0, summaries=0,footer=null,signedTotal=0;const records=[],warehouses=new Set(),skus=new Set();
    function accept(row,number) {
      scanned++;
      if (!mapping) {
        const m={};for(const [field,aliases] of Object.entries(columns)){const hits=row.map((v,i)=>aliases.includes(header(v))?i:-1).filter(i=>i>=0);if(hits.length>1)throw Error(`佔用明細第${number}列有重複${aliases[0]}欄。`);if(hits.length)m[field]=hits[0];}
        if(['warehouse','sku','quantity','type','document','original','added'].every(f=>m[f]!=null)){mapping=m;return;}
        if(scanned>=35)throw Error('找不到完整佔用明細表頭，需含店倉編號、貨號、佔用庫存、單據類別、單據編碼、原訂單號及單據新增時間。');
        return;
      }
      const get=f=>{const v=row[mapping[f]];if(v&&typeof v==='object')throw Error(`佔用明細第${number}列「${columns[f][0]}」有公式或錯誤，請匯出純值。`);return norm(v);};
      const raw=get('quantity'),warehouse=code(get('warehouse')),sku=code(get('sku'));
      if(!raw && !warehouse && !sku)return;
      if(footer)throw Error(`佔用明細第${number}列位於合計列之後，請確認完整匯出格式。`);
      if(/^(合計|總計|小計)$/.test(warehouse)||(!warehouse&&!sku&&/合計|總計|小計/.test(row.map(norm).join(' ')))){summaries++;return;}
      if(!/^-?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d+)?$/.test(raw))throw Error(`佔用明細第${number}列佔用量不是有效數字，不能當作0。`);
      const quantity=Number(raw.replaceAll(',',''));
      if(!warehouse&&(!sku||/^\d+$/.test(sku))&&row.every((v,i)=>[mapping.quantity,mapping.sku].includes(i)||!norm(v))){footer={quantity,row:number,skuCount:sku?Number(sku):null};return;}
      if(!Number.isSafeInteger(quantity))throw Error(`佔用明細第${number}列佔用量須為安全整數。`);
      if(!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(sku)||!warehouse)throw Error(`佔用明細第${number}列缺少倉別或品號。`);
      signedTotal+=quantity; warehouses.add(warehouse); skus.add(sku);
      if(quantity===0){zeroCount++;return;}
      const record={id:`row-${number}`,sourceRow:number,warehouse,sku,quantity,name:get('name'),type:get('type'),document:code(get('document')),original:code(get('original')),added:get('added'),color:get('color'),size:get('size'),barcode:get('barcode')};
      records.push(record);if(records.length>20000)throw Error('非零佔用明細超過20,000列，請先核對報表範圍。');
    }
    return {accept,finish(){if(!mapping)throw Error('找不到佔用明細表頭，請勿使用佔用總表。');if(footer){if(footer.quantity!==signedTotal || (footer.skuCount!=null&&footer.skuCount!==skus.size))throw Error(`佔用明細末列合計不符：明細${signedTotal}件、合計${footer.quantity}件，請重新匯出。`);summaries++;}return{version:VERSION,records,warehouses:[...warehouses],scanned,zeroCount,summaryCount:summaries};}};
  }
  function acceptWorkbook(wb,XLSX,c) {
    const names=wb.SheetNames.filter(n=>wb.Sheets[n]['!ref']);if(names.length!==1)throw Error('佔用明細需單一工作表。');
    const sheet=wb.Sheets[names[0]],range=XLSX.utils.decode_range(sheet['!ref']);
    for(let r=range.s.r;r<=range.e.r;r++){const row=[];for(let col=range.s.c;col<=range.e.c;col++){const cell=sheet[XLSX.utils.encode_cell({r,c:col})];if(cell)row[col]=cell.f||cell.t==='e'?{error:'公式或錯誤'}:cell.v;}c.accept(row,r+1);}
  }
  function dateOf(value) {if(/^\d+(?:\.\d+)?$/.test(norm(value))&&Number(value)>20000&&Number(value)<100000)return new Date(Date.UTC(1899,11,30)+Math.floor(Number(value))*86400000).toISOString().slice(0,10);const m=norm(value).match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);return m?`${m[1]}-${m[2].padStart(2,'0')}-${m[3].padStart(2,'0')}`:'';}
  function validDate(value){return /^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value+'T00:00:00Z'))&&new Date(value+'T00:00:00Z').toISOString().slice(0,10)===value;}
  function review(report, transfer, options) {
    if(report?.version!==VERSION||!validDate(options.snapshotDate)||options.snapshotDate>options.proposalDate)throw Error('請確認不晚於開單日的佔用／實際庫存共同快照日。');
    if(!options.automatic&&!options.scopeConfirmed)throw Error('請確認明細包含總倉及本次全部門市，含零佔用資料。');
    const scope=new Set(['T00',...options.stores]);const rows=[],aliases=new Map();
    const missing=[...scope].filter(w=>!report.warehouses.includes(w));if(missing.length&&!options.automatic)throw Error(`佔用明細缺少${missing.join('、')}倉別，請匯出完整範圍（含零佔用），不可將缺倉當成0。`);
    for(const r of report.records){
      const inScope=scope.has(r.warehouse),customer=['POS訂單','電商訂單'].includes(r.type),hold=isHold(r.type),stock=options.automatic&&isStockDocument(r.type);
      let mode='review',reason='來源用途／狀態待確認，不自動扣除。';
      if(!inScope){mode='outside';reason='不屬本次總倉／門市，不納入本次計算。';}
      else if(r.type==='調撥單'){
        const matches=(transfer.records||[]).filter(t=>code(t.documentCode)===r.document&&code(t.sku)===r.sku&&['提交','發貨審核'].includes(t.status)&&(r.quantity>0?code(t.sourceWarehouseCode)===r.warehouse:code(t.destinationWarehouseCode)===r.warehouse));
        const qty=matches.reduce((sum,t)=>sum+Number(t.quantity),0);
        if(r.document&&matches.length&&qty===Math.abs(r.quantity)){mode='transfer';reason='已由期間調撥單處理；正式／A/B沿用各自原口徑，不再重複加減。';}
        else reason='調撥來源／數量無法對上，請更新來源或確認不另採用；不能再當客訂扣除。';
      } else if(customer)reason='顧客訂單尚缺取消／結案狀態，請總部確認仍有效且未交付。';
      else if(stock)reason='ERP目前出入庫保留數量，依正負佔用處理。';
      else if(hold)reason='庫存凍結用途待確認；確認不可用才保留數量。';
      const addedDate=dateOf(r.added),age=validDate(addedDate)?Math.floor((Date.parse(options.snapshotDate)-Date.parse(addedDate))/86400000):null;
      if(inScope && mode!=='transfer' && (age==null||age<0||age>90))reason+=age>90?' 舊單超過90天，請特別核對。':age<0?' 單據晚於快照日，不能採用。':' 單據日期不明，不能採用。';
      const canReserve=inScope&&mode==='review'&&(customer||hold||stock)&&r.quantity>0&&!!r.document&&age!=null&&age>=0;
      const row={...r,mode,reason,canReserve,customer,duplicateGroup:''};rows.push(row);
      if(inScope&&(customer||hold||stock)){for(const alias of [r.document,r.original].filter(Boolean)){const k=key(alias,r.sku);if(!aliases.has(k))aliases.set(k,[]);aliases.get(k).push(row);}}
    }
    // Connected aliases include POS-to-ecommerce handoffs across warehouses.
    let group=0;const seen=new Set();for(const row of rows.filter(r=>(r.customer||isHold(r.type)||(options.automatic&&isStockDocument(r.type)))&&scope.has(r.warehouse))){if(seen.has(row))continue;const todo=[row],component=[];while(todo.length){const x=todo.pop();if(seen.has(x))continue;seen.add(x);component.push(x);for(const a of [x.document,x.original].filter(Boolean))for(const other of aliases.get(key(a,x.sku))||[])if(!seen.has(other))todo.push(other);}if(component.length>1){const id=`overlap-${++group}`;for(const x of component){x.duplicateGroup=id;x.reason+=' 同品號／來源訂單有多列或跨倉對應，不能重複採用；請核對實際履約倉別。';}}}
    return {version:VERSION,snapshotDate:options.snapshotDate,stores:[...options.stores],rows,scopeConfirmed:true,automatic:options.automatic===true,zeroWarehouses:missing,dateBasis:options.automatic?'同批匯出／本次分析日':'人工確認快照日'};
  }
  function confirm(audit,decisions) {
    const reserves=new Map(),groups=new Set();let adopted=0,ignored=0,transfer=0;
    for(const row of audit.rows){
      if(row.mode==='outside')continue;
      if(row.mode==='transfer'){transfer++;continue;}
      const d=row.automaticDecision||decisions[row.id];if(!d||!['reserve','ignore'].includes(d.action)||!norm(d.reason))throw Error(`第${row.sourceRow}列 ${row.sku} 尚未確認有效性與原因。`);
      if(d.action==='ignore'){ignored++;continue;}
      if(!row.canReserve)throw Error(`第${row.sourceRow}列不能直接採用，請修正來源或確認不採用。`);
      if(row.duplicateGroup){if(groups.has(row.duplicateGroup))throw Error(`${row.sku} 同來源訂單有重複採用，請保留實際履約來源，其餘不採用。`);groups.add(row.duplicateGroup);}
      const k=key(row.warehouse,row.sku);reserves.set(k,(reserves.get(k)||0)+row.quantity);adopted++;
    }
    return {version:VERSION,snapshotDate:audit.snapshotDate,stores:audit.stores,reservations:[...reserves].map(([k,quantity])=>{const [warehouseCode,sku]=k.split('|');return{warehouseCode,sku,quantity};}),counts:{adopted,ignored,transfer},...(audit.automatic?{policy:'automatic-current-erp-v1',zeroWarehouses:audit.zeroWarehouses,dateBasis:audit.dateBasis,automaticRows:audit.rows.filter(r=>r.automaticDecision).length}: {})};
  }
  function automatic(report,transfer,options){
    const audit=review(report,transfer,{...options,automatic:true});
    const fingerprint=r=>JSON.stringify([r.warehouse,r.sku,r.quantity,r.type,r.document,r.original,r.added,r.color,r.size,r.barcode]);
    const components=new Map();for(const row of audit.rows)if(row.duplicateGroup){if(!components.has(row.duplicateGroup))components.set(row.duplicateGroup,[]);components.get(row.duplicateGroup).push(row);}
    for(const row of audit.rows){
      if(row.mode!=='review')continue;
      // Company workflow: negative receipt occupancy is preorder placeholder stock,
      // not physical stock. Ignore this row without netting real customer orders.
      if((row.type==='收貨單'||isStockDocument(row.type))&&row.quantity<0&&row.document&&validDate(dateOf(row.added))&&dateOf(row.added)<=options.snapshotDate){row.automaticDecision={action:'ignore',reason:'依公司收貨／出入庫規則略過負佔用；不增加實際可配庫存，不抵銷客訂佔用。'};continue;}
      const group=row.duplicateGroup?components.get(row.duplicateGroup):null;
      if(group){
        const distinctDetails=group.every(x=>x.customer&&x.canReserve&&x.type===group[0].type&&x.warehouse===group[0].warehouse&&x.document===group[0].document&&x.original&&x.original!==x.document)&&new Set(group.map(x=>x.original)).size===group.length;
        if(distinctDetails){for(const x of group){x.duplicateGroup='';x.reason='同倉同單據但原訂單號各不相同，分別保留有效明細佔用。';}}
        // Only byte-equivalent transaction facts can be safely collapsed.
        if(!distinctDetails&&!group.every(x=>x.canReserve&&fingerprint(x)===fingerprint(group[0])))continue;
        if(!distinctDetails&&row!==group[0]){row.automaticDecision={action:'ignore',reason:'同倉／同單據及全部明細欄位完全一致，重複列不再扣除。'};continue;}
      }
      if(row.canReserve)row.automaticDecision={action:'reserve',reason:isHold(row.type)?'ERP目前庫存凍結，自動保留不可用數量。':isStockDocument(row.type)?'ERP目前出入庫正佔用，自動保留不可用數量。':'ERP目前有效客訂佔用，自動保留未交付數量。'};
    }
    audit.pending=audit.rows.filter(r=>r.mode==='review'&&!r.automaticDecision).length;
    return audit;
  }
  function validateBasis(basis,stores,proposalDate){
    if(basis?.version!==VERSION||!validDate(basis.snapshotDate)||basis.snapshotDate>proposalDate||JSON.stringify([...basis.stores].sort())!==JSON.stringify([...stores].sort()))throw Error('佔用明細核對基準不符，請重新核對；原批次不變。');
    const seen=new Set();for(const r of basis.reservations){const k=key(r.warehouseCode,r.sku);if(seen.has(k)||!['T00',...stores].includes(r.warehouseCode)||!Number.isSafeInteger(r.quantity)||r.quantity<=0)throw Error('佔用確認量異常，請重新核對。');seen.add(k);}return basis;
  }
  global.OccupiedInventory=Object.freeze({VERSION,collector,acceptWorkbook,review,automatic,confirm,validateBasis});
})(typeof self !== 'undefined'?self:globalThis);
