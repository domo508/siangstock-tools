/* Pure snapshot checks. No mutations, requests or business writes. */
(function (root) {
    'use strict';
    const maxAgeDays = 14;
    const fields = [['inventoryDate', '庫存'], ['pendingDate', '採購未交'], ['transferDate', '調撥'], ['salesDate', '銷售']];
    function day(value) { if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value))
        return NaN; const n = Date.parse(value + 'T00:00:00Z'); return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === value ? n : NaN; }
    function parent(d) { return !!d?.analysis && d.stage === 'analysis' && (!d.parentBatchId || d.parentBatchId === d.id) && !d.activeWorkUnit && !d.returnScope && (!d.workflowType || ['system_recommendation', 'store_shortage_replenishment'].includes(d.workflowType)) && !d.analysis.meta?.newProductOrigin; }
    function created(d) { const m = String(d?.id || '').match(/^PLAN-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/),started=d?.analysis?.meta?.calculationStartedAt; if(m&&typeof started==='string'&&Number.isFinite(Date.parse(started))&&started.replace(/\D/g,'').slice(0,14)===m.slice(1).join(''))return started.replace(/\D/g,'').slice(0,17);return m ? m.slice(1).join('')+'000' : String(d.createdAt || d.updatedAt || '').replace(/\D/g, '').slice(0, 17).padEnd(17,'0'); }
    function newest(records) { return records.filter(parent).sort((a, b) => created(b).localeCompare(created(a)) || String(b.id).localeCompare(String(a.id)))[0] || null; }
    function assess(d, today, requested = []) {
        const issues = [], base = d?.analysis, catalog = base?.manualAdditionCatalog, dates = d?.controls || {}, now = day(today);
        if (!parent(d))
            issues.push('找不到完整母批次；請先在本頁完成一次最新資料計算，或發布完整母批次。');
        for (const [key, label] of fields) {
            const n = day(dates[key]);
            if (!Number.isFinite(n) || !Number.isFinite(now) || n > now || now - n > maxAgeDays * 86400000)
                issues.push(`${label}資料${!Number.isFinite(n) ? '缺少截止日' : n > now ? '日期在未來' : `已超過${maxAgeDays}天`}；請補最新${label}資料並完成計算。`);
        }
        if (!Array.isArray(base?.rows) || !base.rows.length || base.rows.some(r => typeof r.forecastDailyQty !== 'number' || !Number.isFinite(r.forecastDailyQty) || r.forecastDailyQty < 0 || typeof r.recent12Qty !== 'number' || !Number.isFinite(r.recent12Qty) || !r.storeDailyByCode || typeof r.storeDailyByCode !== 'object'))
            issues.push('母批次缺少完整同類商品銷售／通路基準；請補銷售與正式季節模型並完成最新資料計算。');
        const proof = base?.meta?.masterSource;
        if (!proof?.id || !proof.modifiedTime || !/^[a-f0-9]{64}$/i.test(proof.sha256 || ''))
            issues.push('母批次未保存可核對的商品主檔版本；請補最新主檔並完成計算。');
        if (catalog?.version !== 1 || !Array.isArray(catalog.rows) || catalog.itemCount !== catalog.rows.length || catalog.sourceHash !== proof?.sha256 || catalog.dataAsOfDate !== dates.inventoryDate)
            issues.push('母批次的完整商品／庫存目錄缺漏或版本不符；請補最新主檔、庫存、採購與調撥資料並完成計算。');
        const bySku = new Map();
        for (const r of catalog?.rows || []) {
            if (!r?.sku || bySku.has(r.sku)) {
                issues.push('母批次商品目錄有重複或空白品號，請重新計算。');
                break;
            }
            bySku.set(r.sku, r);
        }
        for (const source of requested) {
            const r = bySku.get(source.sku);
            if (!r) {
                issues.push(`${source.sku}不在母批次商品／庫存快照；請補最新主檔、庫存、採購與調撥資料，不能假設庫存及未交量為0。`);
                continue;
            }
            for (const [key, label] of [['inventoryQty', '庫存'], ['pendingQty', '採購未交']])
                if (typeof r[key] !== 'number' || !Number.isFinite(r[key]) || r[key] < 0)
                    issues.push(`${source.sku}缺少有效${label}數量，請補資料；未使用0代替。`);
            if (r.automaticExclusionReason || r.ruleFlags?.blacklisted || r.ruleFlags?.gift)
                issues.push(`${source.sku}受原批次排除規則限制：${r.automaticExclusionReason || '黑名單／贈品'}。`);
        }
        return { ready: !issues.length, issues: [...new Set(issues)], dates: Object.fromEntries(fields.map(([key, label]) => [label, dates[key] || '未記錄'])), maxAgeDays };
    }
    function missing(d, requested) {
        const known = new Set((d?.analysis?.manualAdditionCatalog?.rows || []).map(r => r.sku));
        return requested.filter(r => !known.has(r.sku));
    }
    function supplement(d, requested, master, data, today, account) {
        const needed = missing(d, requested), now = day(today);
        if (!needed.length) return [];
        if (!master?.bySku) throw new Error('請先讀取最新商品主檔，核對母批次尚無的新品。');
        if (data && Object.prototype.hasOwnProperty.call(data,'mode') && !['zero','quantities'].includes(data.mode))
            throw new Error('請先選擇「已核對庫存及ERP未交均為0」或「有庫存或ERP未交，展開逐項填量」；尚未採用數量。');
        if (data?.confirmed !== true || !String(data.source || '').trim() || String(data.source).length > 200)
            throw new Error('請補填ERP核對來源，並勾選已核對庫存與全部已下單未交量；未填不能當0。');
        for (const [key, parentKey, label] of [['inventoryDate','inventoryDate','庫存'],['pendingDate','pendingDate','採購未交']]) {
            const value = day(data[key]);
            if (!Number.isFinite(value) || !Number.isFinite(now) || value > now || now-value > maxAgeDays*86400000 || value < day(d.controls[parentKey]))
                throw new Error(`${label}補充截止日需不早於母批次、在最近${maxAgeDays}天內且不晚於今天。`);
        }
        if (!Array.isArray(data.rows) || data.rows.length !== needed.length || new Set(data.rows.map(r=>r.sku)).size !== needed.length || data.rows.some(r=>!needed.some(n=>n.sku===r.sku)))
            throw new Error('新品補充品號與名單不符；請重新核對，不能覆蓋母批次既有品項。');
        if(data.mode==='zero' && data.rows.some(r=>r.inventoryQty!==0||r.pendingQty!==0))
            throw new Error('均為0確認與本次數量不一致；請重新核對，不會自動把數量改0。');
        return needed.map(item => {
            const record = master.bySku.get(item.sku), row = data.rows.find(r=>r.sku===item.sku);
            if (!record) throw new Error(`${item.sku}不在最新商品主檔，請先更新商品主檔。`);
            if (record.discontinued || record.sellThroughStop || record.externalPurchaseBlocked) throw new Error(`${item.sku}的最新主檔已停止新增採購。`);
            const quantities = {};
            for (const [key,label] of [['inventoryQty','可用公司庫存'],['pendingQty','ERP已下單未交量']]) {
                const value = row[key];
                if (!['string','number'].includes(typeof value) || !/^\d+(?:\.\d+)?$/.test(String(value).trim()) || !Number.isFinite(Number(value)) || Number(value)<0 || Number(value)>1e9)
                    throw new Error(`${item.sku}的${label}需明確填寫非負數；沒有請填0，缺值不能當0。`);
                quantities[key] = Number(value);
            }
            return {...structuredClone(record),...quantities,forecastDailyQty:0,recent12Qty:0,storeDailyByCode:{},newProductSupplement:{inventoryDate:data.inventoryDate,pendingDate:data.pendingDate,source:String(data.source).trim(),confirmedBy:account,confirmedAt:new Date().toISOString(),...(data.mode?{confirmationMode:data.mode}:{})}};
        });
    }
    function inputs(d, requested, master, supplemental = []) {
        const base = d.analysis, cat = base.manualAdditionCatalog.rows, bySku = new Map(cat.map(r => [r.sku, r]));
        for (const row of supplemental) {
            if (bySku.has(row.sku) || !requested.some(r=>r.sku===row.sku)) throw new Error('新品補充資料不得覆蓋母批次既有品項。');
            bySku.set(row.sku,row);
        }
        for (const row of requested) if (!bySku.has(row.sku)) throw new Error(`${row.sku}缺少庫存及未交資料，未使用0代替。`);
        const baseCopy = structuredClone(base), seen = new Set(baseCopy.rows.map(r => r.sku));
        for (const source of requested)
            if (!seen.has(source.sku)) {
                baseCopy.rows.push(structuredClone(bySku.get(source.sku)));
                seen.add(source.sku);
            }
        const records = master?.records || cat.map(r => ({ ...structuredClone(r) }));
        return { baseAnalysis: baseCopy, master: master || { records, bySku: new Map(records.map(r => [r.sku, r])) }, inventory: { bySku: new Map(requested.map(r => [r.sku, { availableQuantity: bySku.get(r.sku).inventoryQty, quantity: bySku.get(r.sku).inventoryQty }])) }, pendingReports: [] };
    }
    function conflicts(batches, requested, cutoff, parentId) { const skus = new Set(requested.map(r => r.sku)); return batches.filter(b => b.status !== 'revoked').flatMap(b => (b.processed_items || []).filter(r => skus.has(r.sku) && Number(r.approved_quantity) > 0 && (b.parent_batch_id === parentId || b.workflow_type === 'new_product' || String(b.created_at || '').slice(0, 10) >= cutoff)).map(r => ({ sku: r.sku, batchId: b.id }))); }
    function appendEvidence(workbook,XLSX,origin) {
        if (!origin?.supplements?.length) return;
        const choice=origin.supplements.some(r=>['zero','quantities'].includes(r.confirmationMode));
        const rows=[['新品補充依據（僅供核對，不是採購數量回匯欄）'],['原母批次',origin.id],['同類需求沿用原母批次；以下新增品號使用人工核對的庫存及ERP已下單未交量，並非即時ERP同步。'],['品號','可用公司庫存','庫存截止日','ERP已下單未交量','未交截止日','核對來源','核對帳號','核對時間（UTC）',...(choice?['數量核對方式']:[])],...origin.supplements.map(r=>[r.sku,r.inventoryQty,r.inventoryDate,r.pendingQty,r.pendingDate,r.source,r.confirmedBy,r.confirmedAt,...(choice?[r.confirmationMode==='zero'?'已核對庫存及ERP未交均為0':r.confirmationMode==='quantities'?'逐項填量核對':'既有人工核對']:[])])];
        const sheet=XLSX.utils.aoa_to_sheet(rows);sheet['!cols']=[{wch:20},{wch:18},{wch:16},{wch:22},{wch:16},{wch:42},{wch:40},{wch:28},...(choice?[{wch:32}]:[])];
        XLSX.utils.book_append_sheet(workbook,sheet,'04_新品補充依據');
    }
    root.NewProductReuse = Object.freeze({ maxAgeDays, parent, newest, assess, missing, supplement, inputs, conflicts, appendEvidence });
})(globalThis);
