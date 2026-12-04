/* New planning only. Existing batch continuation never calls this gate. */
(function (root) {
  'use strict';
  function completeChannels(rows) {
    if (!Array.isArray(rows) || !rows.length || rows.length > 100) return false;
    const seen = new Set();
    return rows.every(row => {
      if (!row || !['寬承','寬沐'].includes(row.company) || typeof row.channel !== 'string' || !row.channel.trim() || row.channel.length > 80 || typeof row.amount !== 'number' || !Number.isFinite(row.amount) || row.amount < 0) return false;
      const key = row.company + '::' + row.channel.trim().toLocaleLowerCase('zh-TW');
      if (seen.has(key)) return false;
      seen.add(key); return true;
    });
  }
  function channelsMatch(a, b) {
    return completeChannels(a) && completeChannels(b) && JSON.stringify(a.map(r=>[r.company,r.channel.trim(),r.amount])) === JSON.stringify(b.map(r=>[r.company,r.channel.trim(),r.amount]));
  }
  function readiness({month,loadedMonth,plan,channels,dirty,saving,loading}) {
    if (loading || loadedMonth !== month) return {ready:false,reason:'請先完成當月公司業績預估讀取，再建立新母批次。'};
    if (saving) return {ready:false,reason:'業績預估正在儲存，請等候成功結果再建立新母批次。'};
    if (!plan || plan.analysisMonth !== month) return {ready:false,reason:'當月尚無已儲存業績預估；請先完整填寫並儲存本月額度。'};
    if (!completeChannels(plan.revenueChannels) || !Number.isFinite(Date.parse(plan.updatedAt)) || typeof plan.updatedBy !== 'string' || !plan.updatedBy.trim()) return {ready:false,reason:'當月公司業績預估不完整；請確認各通路金額並重新儲存。沒有營收請明確填0。'};
    if (dirty || !channelsMatch(channels,plan.revenueChannels)) return {ready:false,reason:'本頁業績預估尚有未儲存內容；請先儲存本月額度，再建立新母批次。'};
    return {ready:true,reason:'當月業績預估已完整儲存；新建前仍會核對公司最新版本。既有批次可直接接續回匯。'};
  }
  root.ProcurementForecastPolicy = Object.freeze({completeChannels,channelsMatch,readiness});
})(globalThis);
