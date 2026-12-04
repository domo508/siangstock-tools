import { RequestValidationError } from './schema';

// This endpoint shares computed results only. It never creates an order or changes a ledger.
export async function completeParentPayload(payload: string, encoding: string, expected: { id: string; month: string; checkpoint: string; workflowType: string }) {
  let text = payload;
  if (encoding === 'gzip-base64') {
    let bytes: Uint8Array<ArrayBuffer>;try {bytes = Uint8Array.from(atob(payload), c => c.charCodeAt(0));}catch{throw new RequestValidationError('母批次壓縮內容格式錯誤，未發布。');}
    const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true }); const parts: string[] = []; let size = 0;
    try { for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.byteLength; if (size > 32 * 1024 * 1024) throw new Error('內容超過解壓縮上限'); parts.push(decoder.decode(value, { stream: true })); } parts.push(decoder.decode()); text = parts.join(''); }
    catch { await reader.cancel().catch(() => {}); throw new RequestValidationError('完整母批次解壓縮失敗或超過安全上限，原共用批次保留。'); }
  }
  // All fields checked below are snapshot identity/completeness; quantities are never recalculated.
  let d: any; try { d = JSON.parse(text); } catch { throw new RequestValidationError('母批次不是有效計算快照。'); }
  const fail = (message: string): never => { throw new RequestValidationError(message); };
  const a = d?.analysis, c = d?.controls, cat = a?.manualAdditionCatalog, proof = a?.meta?.masterSource;
  if (d?.id !== expected.id || d.parentBatchId !== d.id || !/^PLAN-\d{14}-[a-z0-9]+$/i.test(d.id) || d.stage !== 'analysis' || d.activeWorkUnit || d.returnScope || d.batchId || d.firstReview || d.review || a?.meta?.newProductOrigin || !['system_recommendation','store_shortage_replenishment'].includes(d.workflowType) || d.workflowType !== expected.workflowType)
    fail('只允許完整新母批次自動發布；子批次、回匯、核准與ERP批次不變。');
  if (c?.month !== expected.month || c.checkpoint !== expected.checkpoint || !['month-start','mid-month'].includes(c.checkpoint) || a?.meta?.month !== expected.month || a.meta.checkpoint !== expected.checkpoint)
    fail('母批次月份或時點不一致，未發布。');
  const validDay = (s: unknown) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s+'T00:00:00Z')) && new Date(s+'T00:00:00Z').toISOString().slice(0,10) === s;
  for (const key of ['inventoryDate','pendingDate','transferDate','salesDate']) if (!validDay(c[key])) fail('母批次缺少有效來源截止日，未發布。');
  if (!proof?.id || !Number.isFinite(Date.parse(proof.modifiedTime)) || !/^[a-f0-9]{64}$/i.test(proof.sha256 || '') || cat?.version !== 1 || !Array.isArray(cat.rows) || !cat.rows.length || cat.itemCount !== cat.rows.length || cat.sourceHash !== proof.sha256 || cat.dataAsOfDate !== c.inventoryDate)
    fail('母批次缺少完整商品目錄或主檔版本，未發布。');
  if (!Array.isArray(a.rows) || !a.rows.length || a.totals?.analyzedSkuCount !== a.rows.length || !Number.isFinite(a.totals?.suggestedPurchaseQty) || !Number.isFinite(a.totals?.suggestedPurchaseAmount) || !Number.isInteger(a.appliedRules?.version) || a.appliedRules.version < 1)
    fail('母批次計算結果或規則版本不完整，未發布。');
  const skus = new Set<string>(); for (const r of cat.rows) { if (!r?.sku || skus.has(r.sku)) fail('母批次目錄品號重複或缺漏。');if(!Number.isFinite(r.inventoryQty)||r.inventoryQty<0||!Number.isFinite(r.pendingQty)||r.pendingQty<0)fail('母批次目錄庫存或未交資料缺漏，未發布。'); skus.add(r.sku); }
  const analyzed = new Set<string>(); for (const r of a.rows) { if (!r?.sku || !skus.has(r.sku) || analyzed.has(r.sku) || !Number.isFinite(r.suggestedPurchaseQty) || r.suggestedPurchaseQty < 0 || !Number.isFinite(r.suggestedPurchaseAmount) || r.suggestedPurchaseAmount < 0) fail('母批次品項範圍或數量不完整。'); analyzed.add(r.sku); }
  const qty = a.rows.reduce((n: number,r: any)=>n+r.suggestedPurchaseQty,0), amount = a.rows.reduce((n: number,r: any)=>n+r.suggestedPurchaseAmount,0);
  if (Math.abs(qty-a.totals.suggestedPurchaseQty)>0.0001 || Math.abs(amount-a.totals.suggestedPurchaseAmount)>0.01) fail('母批次品項與總數不一致，未發布。');
  const started = a.meta.calculationStartedAt;
  if (typeof started !== 'string' || !Number.isFinite(Date.parse(started)) || new Date(started).toISOString() !== started || started.replace(/[-:TZ.]/g,'').slice(0,14) !== d.id.slice(5,19) || Date.parse(started)>Date.now()+60000)
    fail('母批次建立時間無法核對，未發布。');
  return { startedAt: started };
}
