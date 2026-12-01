/* Shared date policy. No storage, network, or business mutations. */
(function(root) {
  'use strict';
  function monthEnd(month) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('請選擇有效結算月份。');
    const [y,m]=month.split('-').map(Number);
    return `${month}-${new Date(Date.UTC(y,m,0)).getUTCDate()}`;
  }
  function closingCheck(input) {
    const end=monthEnd(input.month), errors=[];
    if (end>input.today) errors.push('結算月份尚未結束；請待月底資料完整後驗證。');
    for (const [key,label] of [['inventory','庫存'],['pending','採購單'],['transfer','調撥'],['sales','銷售']]) {
      if (input.dates?.[key]!==end) errors.push(`${label}資料截止日須為${end}；請使用月底快照或可核對的月底資料。`);
    }
    if (!input.complete) errors.push('請確認銷售、調撥及全部狀態採購資料完整涵蓋結算月份。');
    if (!input.stockConfirmed) errors.push('請確認庫存為該月底快照，非目前庫存。');
    if (!input.basisConfirmed) errors.push('請核對商品成本版本及寄庫來源日期；未知項目須揭露。');
    return {end,errors};
  }
  function continuation(input) {
    const historical=!!input.month && input.month<input.today.slice(0,7);
    const stage=input.status || input.stage;
    const valid=['analysis','downloaded','first_reviewed','second_reviewed','pending_approval','approved','erp_created'].includes(stage);
    return {historical,canResume:historical && !!input.restored && valid && !input.superseded,
      canReview:!['approved','erp_created','received','revoked'].includes(stage)};
  }
  root.ProcurementWorkflowPeriod=Object.freeze({monthEnd,closingCheck,continuation});
})(globalThis);
