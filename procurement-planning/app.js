(function () {
  "use strict";

  const core = globalThis.ProcurementPlanningCore;
  const googleSources = globalThis.ProcurementGoogleSources;
  const masterGuard = globalThis.ProcurementMasterSourceGuard;
  const shortageBatch = globalThis.ProcurementShortageBatch;
  const outputXlsx = globalThis.ProcurementXlsxWriter || globalThis.XLSX;
  const MODEL_CACHE = Object.freeze({ database: "siangstock-procurement-local", store: "files", key: "seasonal-model", refreshMonths: 6 });
  const WORKFLOW_CACHE = Object.freeze({ key: "procurement-workflow-drafts", version: 1, maxRecords: 30 });
  const DEFAULT_COST_RATE = 2659538.3 / 5936068.44;
  const CUSTOM_CHANNEL_VALUE = "__custom__";
  const REVENUE_CHANNEL_OPTIONS = Object.freeze({
    "寬承": Object.freeze(["官網", "MOMO", "蝦皮", "其它線上通路", "台北中山門市", "台中北屯門市"]),
    "寬沐": Object.freeze(["新竹東區門市", "文心秀泰門市", "誠品480門市", "新莊門市", "其它實體門市"])
  });
  const MAX_SEASONAL_SOURCE_BYTES = 45 * 1024 * 1024;
  const APP_VERSION = "20261228-procurement-parent-source-r1";
  const state = {
    newCalculationBusy: false, masterGuardBusy: false, parentSnapshotSaving: false,
    importProgress: null, shortageBulkBusy: false, shortageBulkRetry: null, config: null, masterFile: null, masterWorkbook: null, inventoryFile: null, pendingFiles: [], transferFile: null,
    consignmentFile: null, consignmentWorkbook: null, lirongConsignmentFile: null, lirongConsignmentWorkbook: null,
    salesFiles: [], modelFile: null, marketingFile: null, analysis: null, reviewFile: null, reviewWorkbook: null, manualReasonCandidates: [], firstReview: null,
    secondReviewFile: null, review: null, ledger: null, monthPlan: null, procurementRules: null, revenueChannels: [], budgetDirty: false, sourceMetadata: null, modelMetadata: null, batchId: "", approved: false, erpDownloaded: false,
    selectedSuppliers: new Set(), returnScope: null, consignmentSource: null,
    pendingSummaryAction: null, googleConnecting: false, summaryActionBusy: false, googleAuthorized: false, modelWorker: null, modelDraft: null,
    baseAnalysis: null, parsedSources: null, workflowType: "system_recommendation",
    newProductFile: null, manualDraftFiles: [], postedOrderFiles: [], storeShortageNeeds: [], storeShortagePermissions: { canDecide: false }, storeShortageRendered: false, shortageRunMode: "merge_next",
    workflowLoading: false, lastPurchaseCheckpoint: "month-start", restoredWorkflow: false, crossMonthVerified: false, crossMonthDrafts: [], crossMonthBudget: null, monthEndWorkbook: null, monthEndReportBytes: null, monthEndSummary: null,
    purchaseStatusSummary: null, costSummary: null, sharedCostSnapshot: null, draftId: "", draftStage: "", latestDraft: null, workflowDrafts: [], sharedDrafts: [], sharedDraftId: "", sharedDraftRevision: 0, parentBatchId: "", activeWorkUnit: null, selectedWorkUnitIds: new Set(), forecastCostRate: DEFAULT_COST_RATE,
    activityTargets: {}, activityTargetSignature: "", activityPlanRequests: new Map(), legacyActivity: null, runtimeOutdated: false, latestRuntimeVersion: "", history: null, historyMode: false
  };

  let sharedActivity;
  const get = (selector) => document.querySelector(selector);
  const elements = {
    versionWarning: get("#version-warning"), reloadLatest: get("#reload-latest-button"),
    summaryAuth: get("#summary-auth"), summaryAuthMessage: get("#summary-auth-message"), summaryAuthConnect: get("#summary-auth-connect"),
    accountBadge: get("#account-badge"), googleAuthPriority: get("#google-auth-priority"), googleAuthStatus: get("#google-auth-status"), googleConnect: get("#google-connect-button"), autoSource: get("#auto-source-button"), autoSourceLabel: get("#auto-source-label"),
    autoSourceProgress: get("#auto-source-progress"), sourceStatus: get("#source-status"),
    masterGuardStatus: get("#master-guard-status"), masterRefresh: get("#master-refresh-button"), masterRecheck: get("#master-recheck-button"), calculationMaster: get("#calculation-master-source"),
    month: get("#analysis-month"), checkpoint: get("#checkpoint"), orderDate: get("#order-date"), inventoryDate: get("#inventory-date"),
    salesSourceTitle: get("#sales-source-title"), salesSourcePeriod: get("#sales-source-period"),
    pendingDate: get("#pending-date"), transferDate: get("#transfer-date"), consignmentDate: get("#consignment-date"), salesDate: get("#sales-date"),
    masterFile: get("#master-file"), inventoryFile: get("#inventory-file"), pendingFiles: get("#pending-files"), transferFile: get("#transfer-file"), consignmentFile: get("#consignment-file"),
    lirongConsignmentFile: get("#lirong-consignment-file"), salesFiles: get("#sales-files"), modelFile: get("#model-file"), marketingFile: get("#marketing-file"),
    masterFileName: get("#master-file-name"), inventoryFileName: get("#inventory-file-name"), pendingFilesName: get("#pending-files-name"), transferFileName: get("#transfer-file-name"),
    consignmentFileName: get("#consignment-file-name"), lirongConsignmentFileName: get("#lirong-consignment-file-name"), salesFilesName: get("#sales-files-name"),
    modelFileName: get("#model-file-name"), modelBadge: get("#model-badge"), marketingFileName: get("#marketing-file-name"),
    modelRunBadge: get("#model-run-badge"), modelRefresh: get("#model-refresh-button"), modelRefreshLabel: get("#model-refresh-label"),
    modelDownloadDraft: get("#model-download-draft-button"), modelApprove: get("#model-approve-button"), modelProgressBar: get("#model-progress-bar"),
    modelProgressText: get("#model-progress-text"), modelRunSummary: get("#model-run-summary"),
    analyze: get("#analyze-button"), download: get("#download-button"), status: get("#main-status"),
    resultPanel: get("#result-panel"), dateCheck: get("#date-check-message"), summaryCards: get("#summary-cards"), resultAlert: get("#result-alert"), resultRows: get("#result-rows"),
    supplierFilterList: get("#supplier-filter-list"), otherSupplierFilterList: get("#other-supplier-filter-list"), otherSupplierGroup: get("#other-supplier-group"), otherSupplierSummary: get("#other-supplier-summary"),
    supplierScopeStatus: get("#supplier-scope-status"), selectAllSuppliers: get("#select-all-suppliers"), clearSuppliers: get("#clear-suppliers"), workUnitList: get("#work-unit-list"), workUnitTotal: get("#work-unit-total"), workUnitSelectionStatus: get("#work-unit-selection-status"),
    excludedResultPanel: get("#excluded-result-panel"), excludedResultCount: get("#excluded-result-count"), excludedResultRows: get("#excluded-result-rows"),
    forecastRevenue: get("#forecast-revenue"), terminalForecastRevenue: get("#terminal-forecast-revenue"), forecastCost: get("#forecast-cost"), targetEndingCost: get("#target-ending-cost"), openingCost: get("#opening-cost"),
    supplierReturns: get("#supplier-returns"), releasedBudget: get("#released-budget"), purchasedToDate: get("#purchased-to-date"), budgetSourceNote: get("#budget-source-note"),
    saveBudget: get("#save-budget-button"), budgetPlanStatus: get("#budget-plan-status"), budgetSummary: get("#budget-summary"), ledgerStatus: get("#ledger-status"), costBreakdown: get("#cost-breakdown"), costSnapshotStatus: get("#cost-snapshot-status"),
    channelRows: get("#channel-rows"), kuanchengTotal: get("#kuancheng-total"), kuanmuTotal: get("#kuanmu-total"), addChannel: get("#add-channel-button"),
    activityCard: get("#activity-demand-card"), activityEnabled: get("#activity-enabled"), activityFields: get("#activity-demand-fields"), activityName: get("#activity-name"), activityStartDate: get("#activity-start-date"), activityEndDate: get("#activity-end-date"), activityScope: get("#activity-scope"), activityMonthlyTargets: get("#activity-monthly-targets"), activityPreview: get("#activity-demand-preview"), activityStockResults: get("#activity-stock-results"), activityStockSummary: get("#activity-stock-summary"), activityModelSummary: get("#activity-model-summary"), activityStockRows: get("#activity-stock-rows"),
    reviewFile: get("#review-file"), reviewButton: get("#review-button"), secondReviewFile: get("#second-review-file"), confirmReview: get("#confirm-review-button"),
    submitApproval: get("#submit-approval-button"), approve: get("#approve-button"), retryNotification: get("#retry-notification-button"),
    erp: get("#erp-button"), workflowStatus: get("#workflow-status"), workflowSummary: get("#workflow-summary"),
    workflowErrors: get("#workflow-errors"), workflowErrorTitle: get("#workflow-error-title"), workflowErrorList: get("#workflow-error-list"),
    reasonBatchPanel: get("#reason-batch-panel"), reasonBatchCount: get("#reason-batch-count"), reasonBatchRows: get("#reason-batch-rows"), reasonBatchStatus: get("#reason-batch-status"),
    reasonBatchCategory: get("#reason-batch-category"), reasonBatchDetail: get("#reason-batch-detail"), reasonApplySelected: get("#reason-apply-selected"),
    reasonSelectAll: get("#reason-select-all"), reasonSelectChanged: get("#reason-select-changed"), reasonSelectAdded: get("#reason-select-added"), reasonSelectS: get("#reason-select-s"), reasonClearSelection: get("#reason-clear-selection"),
    approvalQueueRows: get("#approval-queue-rows"), refreshQueue: get("#refresh-queue-button"),
    reviewFileLabel: get("#review-file-label"), secondReviewFileLabel: get("#second-review-file-label"),
    workflowStepDownload: get("#workflow-step-download"), workflowStepFirst: get("#workflow-step-first"), workflowStepSecond: get("#workflow-step-second"), workflowStepApproval: get("#workflow-step-approval"),
    resumeDraftCard: get("#resume-draft-card"), resumeDraftList: get("#resume-draft-list"), sharedDraftList: get("#shared-draft-list"), sharedDraftStatus: get("#shared-draft-status"), refreshSharedDrafts: get("#refresh-shared-drafts-button"), restoreReportFile: get("#restore-report-file"), restoreReportLabel: get("#restore-report-label")
    ,newProductFile: get("#new-product-file"), newProductButton: get("#new-product-button"), manualDraftFiles: get("#manual-draft-files"), manualDraftButton: get("#manual-draft-button"),
    postedOrderFiles: get("#posted-order-files"), postedOrderButton: get("#posted-order-button"), specialWorkflowStatus: get("#special-workflow-status"), activeLedgerRows: get("#active-ledger-rows"), erpReconciliationPanel: get("#erp-reconciliation-panel"), erpReconciliationList: get("#erp-reconciliation-list"),
    storeShortageCard: get("#store-shortage-card"), storeShortageTopCount: get("#store-shortage-top-count"), storeShortageCount: get("#store-shortage-count"), storeShortageEmpty: get("#store-shortage-empty"), storeShortageBatchBar: get("#store-shortage-batch-bar"), storeShortageSelectAll: get("#store-shortage-select-all"), storeShortageSelectedCount: get("#store-shortage-selected-count"), storeShortageTableWrap: get("#store-shortage-table-wrap"), storeShortageRows: get("#store-shortage-rows"), storeShortageStatus: get("#store-shortage-status"), runShortageOrder: get("#run-shortage-order-button"),
    workflowPanel: get("#workflow-panel"), monthEndPanel: get("#month-end-panel"), monthEndSummary: get("#month-end-summary"), monthEndAlert: get("#month-end-alert"), monthEndStatus: get("#month-end-status"), monthEndDownload: get("#month-end-download-button"), monthEndConfirm: get("#month-end-confirm-button"), monthEndRetryEmail: get("#month-end-retry-email-button"),
    historyModeBanner: get("#history-mode-banner"), historyPanel: get("#history-panel"), historyStatus: get("#history-status"), historySummary: get("#history-summary"), historyBatches: get("#history-batches"), historyOpenOrders: get("#history-open-orders")
  };

  function today() { return new Date(Date.now()+8*3600000).toISOString().slice(0, 10); }
  function setInitialDates() { const value = today(); elements.month.value = value.slice(0, 7); elements.orderDate.value = value; }
  function fileLabel(files) {
    if (!files.length) return "尚未選擇";
    if (files.length === 1) return files[0].name;
    return `已選擇${files.length}份：${files.map((file) => file.name).join("、")}`;
  }
  function formatNumber(value) { return new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 2 }).format(Number(value || 0)); }
  function formatIntegerAmount(value) { return new Intl.NumberFormat("zh-TW", { maximumFractionDigits: 0 }).format(Number(value || 0)); }
  function formatCurrency(value) { return new Intl.NumberFormat("zh-TW", { style: "currency", currency: "TWD", maximumFractionDigits: 0 }).format(Number(value || 0)); }
  function formatCurrencyPrecise(value) { return new Intl.NumberFormat("zh-TW", { style: "currency", currency: "TWD", minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value || 0)); }
  function escapeHtml(value) { return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]); }
  function sourceProof(id, metadata) { return `ID…${String(id || "").slice(-6)}・更新${metadata?.modifiedTime ? masterGuard.taipei(metadata.modifiedTime) : "依工作表內容"}・抓取${masterGuard.taipei(metadata?.fetchedAt)}・SHA-256 ${String(metadata?.sha256 || "").slice(0, 12)}…`; }
  function setStatus(message, type = "") { elements.status.textContent = message; elements.status.className = `main-status ${type}`.trim(); }
  function renderCalculationMaster(analysis = state.analysis) {
    elements.calculationMaster.textContent = masterGuard.describe(masterGuard.proofForAnalysis(analysis));
  }
  function masterGuardMessage(message, error = false) {
    elements.masterGuardStatus.textContent = message;
    elements.masterGuardStatus.className = `main-status ${error ? "error" : ""}`;
    elements.masterRefresh.hidden = !error;
    elements.masterRecheck.hidden = !error;
  }
  async function latestPlanningMaster() {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try { return await googleSources.latestMasterMetadata(state.config?.fixedSources?.productMasterFolderId, { signal: controller.signal }); }
    catch (error) { throw new Error(`無法核對最新商品主檔：${controller.signal.aborted ? "查詢逾時" : error.message}。已停止新計算，原草稿與選檔保留；完成公司Google授權或稍後重新確認。`); }
    finally { clearTimeout(timer); }
  }
  async function verifyPlanningMaster() {
    masterGuardMessage("正在核對雲端最新商品主檔…");
    const file = state.masterFile;
    const source = state.sourceMetadata?.master;
    const metadata = source?.file === file ? source.metadata : null;
    try {
      const proof = await masterGuard.verify({ file, metadata, latest: await latestPlanningMaster(), download: latest => googleSources.downloadDriveFile(latest.id, latest.name, { cache: "no-store" }) });
      masterGuard.assertUnchanged(proof, await latestPlanningMaster(), file === state.masterFile);
      masterGuardMessage(`新計算主檔已核對：${proof.name}；核對${masterGuard.taipei(proof.checkedAt)}。`);
      return { file, proof };
    } catch (error) { masterGuardMessage(error.message, true); throw error; }
  }
  async function assertPlanningMasterUnchanged(verified) {
    try { masterGuard.assertUnchanged(verified.proof, await latestPlanningMaster(), verified.file === state.masterFile); }
    catch (error) { masterGuardMessage(error.message, true); throw error; }
  }
  async function assertBaseMasterCurrent() {
    const proof = state.baseAnalysis?.meta?.masterSource;
    if (!proof?.id) throw new Error("此試算基礎未保存完整主檔版本；請以最新主檔重新產生一般建議，再建立新的新品／臨時追加。原回匯與核准批次保留。");
    masterGuard.assertUnchanged(proof, await latestPlanningMaster(), true);
  }
  async function refreshPlanningMaster() {
    if (state.masterGuardBusy || state.newCalculationBusy) return;
    state.masterGuardBusy = true; elements.masterRefresh.disabled = true; elements.masterRecheck.disabled = true; updateReadyState();
    masterGuardMessage("正在重新取得最新主檔；其他選檔與目前批次保留…");
    try {
      if (!(await checkRuntimeVersion())) return;
      const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 60000);
      let source;
      try { source = await googleSources.loadLatestMaster(state.config?.fixedSources?.productMasterFolderId, { signal: controller.signal }); }
      finally { clearTimeout(timer); }
      validateAutoMaster(await readWorkbook(source.file));
      if (!(await checkRuntimeVersion())) throw new Error("工具版本未確認，尚未採用新主檔；請依上方版本提示處理。");
      state.masterFile = source.file; state.masterWorkbook = null;
      state.sourceMetadata = { ...state.sourceMetadata, master: source };
      elements.masterFileName.textContent = `下次新計算來源：${source.metadata.name}・${sourceProof(source.metadata.id, source.metadata)}`;
      masterGuardMessage("最新主檔已取得，請再次按產生採購建議；目前批次仍保留原計算依據，沒有自動重算或改量。");
    } catch (error) { masterGuardMessage(`取得主檔失敗：${error.message}；原主檔、草稿與其他選檔保留。`, true); }
    finally { state.masterGuardBusy = false; elements.masterRefresh.disabled = false; elements.masterRecheck.disabled = false; updateReadyState(); }
  }
  async function recheckPlanningMaster() {
    if (state.masterGuardBusy || state.newCalculationBusy) return;
    state.masterGuardBusy = true; updateReadyState();
    try { if (await checkRuntimeVersion()) await verifyPlanningMaster(); } catch (_) { /* shown beside the calculation button */ }
    finally { state.masterGuardBusy = false; updateReadyState(); }
  }
  function pendingNotificationCount() {
    return (state.ledger?.batches || []).filter((row) => ["pending", "failed"].includes(String(row.notification_status || ""))).length;
  }
  function renderGoogleAuthorizationStatus() {
    if (!elements.googleAuthPriority || !elements.googleAuthStatus) return;
    const pending = pendingNotificationCount();
    if (!state.config?.googleOAuthClientId) {
      elements.googleAuthPriority.dataset.status = "attention";
      elements.googleAuthStatus.textContent = "Google OAuth尚未設定；自動來源與摘要寄送暫停";
      elements.googleConnect.textContent = "Google 授權暫停";
      return;
    }
    if (state.googleAuthorized) {
      elements.googleAuthPriority.dataset.status = pending ? "attention" : "ready";
      elements.googleAuthStatus.textContent = pending ? `已授權・仍有${pending}筆摘要待重送` : "已授權・可取得資料與寄送核准摘要";
      elements.googleConnect.textContent = "Google 已授權";
      return;
    }
    elements.googleAuthPriority.dataset.status = pending ? "attention" : "required";
    elements.googleAuthStatus.textContent = pending ? `尚未授權・有${pending}筆摘要待重送` : "尚未授權・核准與補登摘要將無法立即寄送";
    elements.googleConnect.textContent = pending ? `立即授權（${pending}筆待寄）` : "公司 Google 授權";
  }
  async function checkRuntimeVersion() {
    if (!globalThis.CompanyGuidance || !(await globalThis.CompanyGuidance.ensureCurrent())) return false;
    if (state.runtimeOutdated) return false;
    try {
      const response = await fetch(`version.json?check=${Date.now()}`, { cache: "no-store", credentials: "same-origin", signal: AbortSignal.timeout(15000) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const manifest = await response.json();
      const latestVersion = String(manifest?.version || "").trim();
      if (!/^[A-Za-z0-9-]{1,100}$/.test(latestVersion)) throw new Error("版本資訊格式異常");
      if (latestVersion === APP_VERSION) return true;
      state.runtimeOutdated = true;
      state.latestRuntimeVersion = latestVersion;
      elements.versionWarning.hidden = false;
      document.body.classList.add("runtime-outdated");
      setStatus("已有新版工具：為避免使用舊規則計算，本分頁已停止操作。請按上方「重新載入最新版」。", "error");
      updateReadyState();
      return false;
    } catch (_) {
      setStatus("暫時無法確認主採購工具版本；本頁資料保留，請稍候重新操作。未確認前不產生或寫入新結果。", "warning");
      return false;
    }
  }
  function setWorkflowStatus(message, type = "") { elements.workflowStatus.textContent = message; elements.workflowStatus.className = `main-status ${type}`.trim(); if(state.recommendationDownloading)setRecommendationDownloadStatus(message,type); }
  function setRecommendationDownloadStatus(message,type='') { const node=get('#recommendation-download-status');node.hidden=false;node.textContent=message;node.className=`recommendation-download-status ${type}`.trim(); }
  function recommendationDownloadProgress(stage) { state.recommendationDownloadStage=stage;setRecommendationDownloadStatus(`處理中：${stage}，請稍候，勿重複點擊。`); }
  async function recommendationDownloadGate() {
    const previous=elements.workflowStatus.textContent;
    if(await workflowGate(false))return true;
    setRecommendationDownloadStatus(elements.workflowStatus.textContent!==previous?elements.workflowStatus.textContent:(get('#company-guide-title')?.textContent||elements.status.textContent||'版本核對未完成，請重新確認版本後重試。'),'error');return false;
  }
  function clearWorkflowErrors() {
    elements.workflowErrorList.replaceChildren();
    elements.workflowErrors.hidden = true;
  }
  function renderWorkflowErrors(errors, title = "尚有阻擋") {
    clearWorkflowErrors();
    elements.workflowErrorTitle.textContent = title;
    errors.slice(0, 20).forEach((error) => {
      const item = document.createElement("li");
      const location = [error.sheetName, error.sourceRow ? `第${error.sourceRow}列` : "", error.sku].filter(Boolean).join("・");
      item.textContent = `${location ? `${location}：` : ""}${error.message}`;
      elements.workflowErrorList.append(item);
    });
    if (errors.length > 20) {
      const item = document.createElement("li");
      item.textContent = `另有${errors.length - 20}項；請先修正上述同類問題後重新檢查。`;
      elements.workflowErrorList.append(item);
    }
    elements.workflowErrors.hidden = false;
  }
  function reasonOptionNodes(selected = "") {
    const fragment = document.createDocumentFragment();
    const placeholder = document.createElement("option");
    placeholder.value = ""; placeholder.textContent = "請選擇原因";
    fragment.append(placeholder);
    core.MANUAL_REASON_OPTIONS.forEach((reason) => {
      const option = document.createElement("option");
      option.value = reason; option.textContent = reason; option.selected = reason === selected;
      fragment.append(option);
    });
    return fragment;
  }
  function resetReasonBatchPanel() {
    state.reviewWorkbook = null;
    state.manualReasonCandidates = [];
    elements.reasonBatchRows?.replaceChildren();
    if (elements.reasonBatchPanel) elements.reasonBatchPanel.hidden = true;
    if (elements.reasonBatchStatus) elements.reasonBatchStatus.textContent = "尚未選取品項。";
    if (elements.reasonBatchCategory) elements.reasonBatchCategory.value = "";
    if (elements.reasonBatchDetail) elements.reasonBatchDetail.value = "";
  }
  function manualReasonComplete(row) {
    return Boolean(row.reasonCategory) && (row.reasonCategory !== "其他" || Boolean(String(row.reasonDetail || "").trim()));
  }
  function updateReasonBatchStatus(message = "") {
    if (!elements.reasonBatchPanel || elements.reasonBatchPanel.hidden) return;
    const selected = elements.reasonBatchRows.querySelectorAll("[data-reason-select]:checked").length;
    const pending = state.manualReasonCandidates.filter((row) => !manualReasonComplete(row)).length;
    elements.reasonBatchCount.textContent = `${state.manualReasonCandidates.length}項需確認・${pending}項未完成`;
    elements.reasonBatchStatus.textContent = message || (selected ? `已選${selected}項；選擇批次原因後可一次套用。` : `尚未選取品項；目前有${pending}項尚未填妥原因。`);
  }
  function syncManualReasonCandidate(candidate, category, detail) {
    candidate.reasonCategory = category;
    candidate.reasonDetail = detail;
    core.applyManualReasonUpdates(state.reviewWorkbook, XLSX, [{
      sheetName: candidate.sheetName,
      sourceRow: candidate.sourceRow,
      reasonCategory: category,
      reasonDetail: detail
    }]);
  }
  function renderReasonBatchPanel() {
    const rows = state.manualReasonCandidates;
    if (!elements.reasonBatchPanel || !rows.length) {
      if (elements.reasonBatchPanel) elements.reasonBatchPanel.hidden = true;
      return;
    }
    const fragment = document.createDocumentFragment();
    rows.forEach((candidate) => {
      const tr = document.createElement("tr");
      tr.dataset.reasonId = candidate.id;
      tr.dataset.reasonType = candidate.type;
      tr.dataset.reasonComplete = String(manualReasonComplete(candidate));
      const selectCell = document.createElement("td");
      const checkbox = document.createElement("input");
      checkbox.type = "checkbox"; checkbox.dataset.reasonSelect = candidate.id; checkbox.setAttribute("aria-label", `選取${candidate.sku}`);
      selectCell.append(checkbox);
      const values = [candidate.type, candidate.sku, candidate.name || "—", candidate.suggestedQty, candidate.manualQty === "" ? "未填" : candidate.manualQty];
      const cells = values.map((value) => { const td = document.createElement("td"); td.textContent = String(value); return td; });
      const categoryCell = document.createElement("td");
      const category = document.createElement("select"); category.dataset.reasonCategory = candidate.id; category.append(reasonOptionNodes(candidate.reasonCategory));
      const detailCell = document.createElement("td");
      const detail = document.createElement("input"); detail.type = "text"; detail.value = candidate.reasonDetail || ""; detail.placeholder = "需要時補充；選其他必填"; detail.dataset.reasonDetail = candidate.id;
      categoryCell.append(category); detailCell.append(detail);
      tr.append(selectCell, ...cells, categoryCell, detailCell);
      fragment.append(tr);
    });
    elements.reasonBatchRows.replaceChildren(fragment);
    elements.reasonBatchPanel.hidden = false;
    updateReasonBatchStatus();
  }
  function selectReasonRows(predicate) {
    elements.reasonBatchRows.querySelectorAll("tr[data-reason-id]").forEach((row) => {
      const candidate = state.manualReasonCandidates.find((item) => item.id === row.dataset.reasonId);
      row.querySelector("[data-reason-select]").checked = Boolean(candidate && predicate(candidate));
    });
    updateReasonBatchStatus();
  }
  function applyReasonToSelected() {
    const category = elements.reasonBatchCategory.value;
    const detail = elements.reasonBatchDetail.value.trim();
    const selectedIds = new Set([...elements.reasonBatchRows.querySelectorAll("[data-reason-select]:checked")].map((input) => input.dataset.reasonSelect));
    if (!selectedIds.size) return updateReasonBatchStatus("請先勾選至少一項品項。");
    if (!category) return updateReasonBatchStatus("請先選擇要批次套用的人工調整原因。");
    if (category === "其他" && !detail) return updateReasonBatchStatus("原因選擇「其他」時，必須填寫補充說明。");
    state.manualReasonCandidates.filter((row) => selectedIds.has(row.id)).forEach((candidate) => {
      syncManualReasonCandidate(candidate, category, detail);
      const tr = elements.reasonBatchRows.querySelector(`tr[data-reason-id="${CSS.escape(candidate.id)}"]`);
      tr.querySelector("[data-reason-category]").value = category;
      tr.querySelector("[data-reason-detail]").value = detail;
      tr.dataset.reasonComplete = String(manualReasonComplete(candidate));
    });
    updateReasonBatchStatus(`已將「${category}」套用至${selectedIds.size}項品項；仍可逐項修改。`);
  }
  function updateSourceProgress(id, status, message) {
    const item = elements.autoSourceProgress.querySelector(`[data-source-progress="${id}"]`);
    if (!item) return;
    const icons = { waiting: "○", loading: "…", success: "✓", error: "!" };
    item.dataset.status = status;
    item.querySelector(".source-progress-icon").textContent = icons[status] || "○";
    item.querySelector("[data-source-message]").textContent = message;
  }
  function resetSourceProgress() {
    elements.autoSourceProgress.hidden = false;
    ["master", "marketing", "puyouma", "lirong"].forEach((id) => updateSourceProgress(id, "waiting", "等待取得"));
  }
  const automaticSourceLabels = {
    master: "商品主檔", marketing: "整體行銷策略", puyouma: "普優瑪寄庫表", lirong: "力榮寄庫表"
  };
  function identifySourceError(error, sourceId, failureStage) {
    error.sourceId ||= sourceId;
    error.sourceLabel ||= automaticSourceLabels[sourceId] || "固定Google資料";
    error.failureStage ||= failureStage;
    return error;
  }
  function automaticSourceFailureMessage(error, hasPreviousSources) {
    const failures = Array.isArray(error?.sourceFailures) && error.sourceFailures.length ? error.sourceFailures : [error];
    const labels = [...new Set(failures.map((item) => item?.sourceLabel || automaticSourceLabels[item?.sourceId] || "固定Google資料"))];
    const stages = [...new Set(failures.map((item) => item?.failureStage || "資料取得或格式檢核"))];
    const sourceLabel = labels.join("、");
    const stage = stages.join("、");
    const reason = failures.map((item) => {
      const label = item?.sourceLabel || automaticSourceLabels[item?.sourceId] || "固定Google資料";
      return `${label}：${item?.message || "未提供錯誤原因"}`;
    }).join("；");
    const result = hasPreviousSources
      ? "本分頁先前成功取得的四項資料仍保留，這次重新整理未覆蓋舊資料"
      : "本次自動來源尚未完成，尚未採用不完整資料";
    const nextStep = hasPreviousSources
      ? "稍後可再按「重新取得最新資料」；不必重做門市不足量或重新選擇本次臨時追加檔"
      : `先重試「自動取得最新資料」；若只有${sourceLabel}持續失敗，再使用該來源卡片的「手動備援」`;
    return `操作環節：自動取得最新資料｜失敗區塊：${sourceLabel}｜失敗階段：${stage}｜原因：${reason}｜處理結果：${result}｜建議處理：${nextStep}。`;
  }
  function setAutomaticSourceBusy(busy, label) {
    elements.autoSource.disabled = busy;
    elements.autoSource.classList.toggle("is-loading", busy);
    elements.autoSource.setAttribute("aria-busy", String(busy));
    elements.autoSourceLabel.textContent = label;
  }
  function blacklistEntries() { return Array.isArray(state.procurementRules?.blacklist) ? state.procurementRules.blacklist : []; }
  async function readWorkbook(file, options = {}) {
    const data = await file.arrayBuffer();
    return XLSX.read(data, { type: "array", cellDates: options.cellDates !== false, cellStyles: true, nodim: true });
  }
  async function readNewProductWorkbook(file) {
    const data = await file.arrayBuffer();
    return XLSX.read(data, core.NEW_PRODUCT_WORKBOOK_READ_OPTIONS);
  }
  function inventoryReadError(error) {
    const message = String(error?.message || "庫存檔讀取失敗");
    if (/庫存檔(?:缺少|重複異常)/.test(message)) return new Error(message);
    if (/array buffer|allocation|out of memory|memory|invalid array length/i.test(message)) {
      return new Error("庫存檔讀取容量不足：Excel展開後超過目前瀏覽器可用記憶體。請關閉其它大型分頁後重試；若仍失敗，再將報表依月份或店倉拆分，請勿刪除門市店倉資料。");
    }
    return new Error(`庫存檔讀取失敗：${message}`);
  }
  async function parseInventoryFile(file) {
    if (typeof Worker === "function") {
      return new Promise((resolve, reject) => {
        const worker = new Worker("inventory-reader-worker.js?v=20261228-procurement-parent-source-r1");
        const finish = (callback, value) => { worker.terminate(); callback(value); };
        worker.addEventListener("message", (event) => {
          if (event.data?.ok) finish(resolve, event.data.inventory);
          else finish(reject, inventoryReadError(event.data));
        }, { once: true });
        worker.addEventListener("error", (event) => finish(reject, inventoryReadError(event.error || new Error(event.message))), { once: true });
        worker.postMessage({ file });
      });
    }
    try {
      const data = await file.arrayBuffer();
      const workbook = XLSX.read(data, { type: "array", dense: true, cellDates: false, cellStyles: false });
      return core.parseInventoryWorkbook(workbook, XLSX, { fileName: file.name || "本次庫存" });
    } catch (error) {
      throw inventoryReadError(error);
    }
  }
  async function downloadWorkbookWithManualReasonValidation(workbook, fileName) {
    const bytes = await core.buildWorkbookBytesWithManualReasonValidation(workbook, outputXlsx, globalThis.JSZip);
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = fileName;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  }
  function monthAfter(isoDate, months) {
    const date = new Date(isoDate);
    if (Number.isNaN(date.getTime())) return "";
    date.setUTCDate(1);
    date.setUTCMonth(date.getUTCMonth() + months);
    return date.toISOString().slice(0, 7);
  }
  function modelRefreshMonth() { return state.modelMetadata ? monthAfter(state.modelMetadata.importedAt, MODEL_CACHE.refreshMonths) : ""; }
  function modelRefreshRequired() {
    const refreshMonth = modelRefreshMonth();
    return !state.modelFile || !refreshMonth || !elements.month.value || elements.month.value >= refreshMonth;
  }
  function renderModelStatus() {
    const refreshMonth = modelRefreshMonth();
    const required = modelRefreshRequired();
    elements.modelBadge.className = `source-badge ${required ? "required" : "recommended"}`;
    elements.modelBadge.textContent = required ? "本月必要更新" : `沿用中・${refreshMonth}必要`;
    if (!state.modelFile || !state.modelMetadata) {
      elements.modelFileName.textContent = "本機沒有可沿用版本，請選擇季節模型";
      return;
    }
    const importedDate = new Date(state.modelMetadata.importedAt);
    const imported = Number.isNaN(importedDate.getTime())
      ? "日期不明"
      : importedDate.toLocaleString("zh-TW", { hour12: false });
    elements.modelFileName.textContent = required
      ? `沿用版本已到期：${state.modelMetadata.name}・上次提供${imported}；本月須重新選擇並通過檢核`
      : `本次沿用：${state.modelMetadata.name}・提供${imported}・下次必要更新${refreshMonth}`;
  }
  function openModelCache() {
    return new Promise((resolve, reject) => {
      if (!globalThis.indexedDB) { reject(new Error("這個瀏覽器不支援本機版本保留")); return; }
      const request = indexedDB.open(MODEL_CACHE.database, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains(MODEL_CACHE.store)) request.result.createObjectStore(MODEL_CACHE.store);
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error || new Error("無法開啟本機版本儲存"));
    });
  }
  async function readCachedModel() {
    const database = await openModelCache();
    try {
      return await new Promise((resolve, reject) => {
        const request = database.transaction(MODEL_CACHE.store, "readonly").objectStore(MODEL_CACHE.store).get(MODEL_CACHE.key);
        request.onsuccess = () => resolve(request.result || null);
        request.onerror = () => reject(request.error || new Error("無法讀取本機季節模型"));
      });
    } finally { database.close(); }
  }
  async function writeCachedModel(record) {
    const database = await openModelCache();
    try {
      await new Promise((resolve, reject) => {
        const request = database.transaction(MODEL_CACHE.store, "readwrite").objectStore(MODEL_CACHE.store).put(record, MODEL_CACHE.key);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error || new Error("無法保存本機季節模型"));
      });
    } finally { database.close(); }
  }

  async function readWorkflowDrafts() {
    const database = await openModelCache();
    try {
      return await new Promise((resolve, reject) => {
        const request = database.transaction(MODEL_CACHE.store, "readonly").objectStore(MODEL_CACHE.store).get(WORKFLOW_CACHE.key);
        request.onsuccess = () => resolve(Array.isArray(request.result) ? request.result : []);
        request.onerror = () => reject(request.error || new Error("無法讀取未完成採購批次"));
      });
    } finally { database.close(); }
  }

  async function writeWorkflowDrafts(records) {
    const database = await openModelCache();
    try {
      await new Promise((resolve, reject) => {
        const request = database.transaction(MODEL_CACHE.store, "readwrite").objectStore(MODEL_CACHE.store).put(records, WORKFLOW_CACHE.key);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error || new Error("無法保存未完成採購批次"));
      });
    } finally { database.close(); }
  }

  function workflowStageLabel(stage) {
    return ({ analysis: "已產生採購建議", downloaded: "等待第一次人工回匯", first_reviewed: "第一次覆核完成，可直接送出或回匯異動", second_reviewed: "可送出待核准", pending_approval: "等待正式核准", approved: "已核准，待建立ERP", erp_created: "ERP已建立" })[stage] || "未完成批次";
  }

  function isUnfinishedWorkflowDraft(draft) {
    if (!draft || draft.stage === "erp_created") return false;
    const ledgerBatch = draft.batchId && state.ledger?.batches?.find((batch) => batch.id === draft.batchId);
    return !ledgerBatch || !["erp_created", "received"].includes(ledgerBatch.status);
  }

  function isParentWorkflowDraft(draft) {
    return Boolean(draft) && !draft.activeWorkUnit && (!draft.parentBatchId || draft.id === draft.parentBatchId);
  }

  function detachChildSharedIdentity(draft) {
    if (draft?.activeWorkUnit && draft.sharedDraftId && draft.sharedDraftId === draft.parentBatchId) {
      draft.sharedDraftId = "";
      draft.sharedDraftRevision = 0;
    }
    return draft;
  }

  function taipeiDateTime(value) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "時間未記錄" : new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: false }).format(date);
  }

  function parentCreatedAt(draft) {
    if (draft?._parentCreatedAt) return draft._parentCreatedAt;
    const started=draft?.analysis?.meta?.calculationStartedAt;if(typeof started==='string'&&Number.isFinite(Date.parse(started))&&started.replace(/[-:TZ.]/g,'').slice(0,14)===String(draft?.parentBatchId||draft?.id).slice(5,19))return started;
    const match = String(draft?.parentBatchId || draft?.id || "").match(/^PLAN-(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-/);
    if (!match) return draft?.createdAt || draft?.updatedAt || "";
    const [, year, month, day, hour, minute, second] = match;
    return `${year}-${month}-${day}T${hour}:${minute}:${second}.000Z`;
  }

  function draftDataAsOf(draft) {
    return draft?._sourceAsOfDate || draft?.controls?.salesDate || draft?.analysis?.asOfDate || draft?.analysis?.meta?.dataAsOfDate || "";
  }

  function parentDraftKey(draft) {
    return `${draft?.analysisMonth || draft?.controls?.month || ""}::${draft?.checkpoint || draft?.controls?.checkpoint || ""}`;
  }

  function latestParentIds(drafts) {
    const latest = new Map();
    drafts.filter(isParentWorkflowDraft).forEach((draft) => {
      const key = parentDraftKey(draft);
      const current = latest.get(key);
      if (!current || String(parentCreatedAt(draft)).localeCompare(String(parentCreatedAt(current))) > 0) latest.set(key, draft);
    });
    return new Set([...latest.values()].map((draft) => draft.id));
  }

  function parentVersionSummary(draft) {
    const cutoff = draftDataAsOf(draft);
    return `資料截止${cutoff || "未記錄"}・母批次建立${taipeiDateTime(parentCreatedAt(draft))}`;
  }

  function newParentBatchId(date = new Date()) {
    const stamp = date.toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
    return `PLAN-${stamp}-${Math.random().toString(36).slice(2, 7)}`;
  }

  function workflowSnapshot(stage = state.draftStage || "analysis") {
    state.draftId ||= `LOCAL-${new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14)}-${Math.random().toString(36).slice(2, 8)}`;
    if (state.activeWorkUnit && state.sharedDraftId === state.parentBatchId) {
      state.sharedDraftId = "";
      state.sharedDraftRevision = 0;
    }
    return {
      version: WORKFLOW_CACHE.version, id: state.draftId, stage, updatedAt: new Date().toISOString(), sharedDraftId: state.sharedDraftId, sharedDraftRevision: state.sharedDraftRevision, parentBatchId: state.parentBatchId, activeWorkUnit: state.activeWorkUnit, batchId: state.batchId,
      analysis: state.analysis, baseAnalysis: state.baseAnalysis === state.analysis ? null : state.baseAnalysis, workflowType: state.workflowType,
      transferActivityDraft: state.transferSourceAnalysis === transferAnalysis() && !state.transferDraftDirty ? state.transferDraft || null : null,
      transferActivityCorrection: state.transferCorrection || null,
      selectedSuppliers: [...state.selectedSuppliers], returnScope: state.returnScope ? [...state.returnScope] : null,
      firstReview: state.firstReview, review: state.review, purchaseStatusSummary: state.purchaseStatusSummary, costSummary: state.costSummary,
      consignmentStyleAudit: state.consignmentSource?.styleAudit || { pinkDetected: false, pinkCells: 0 },
      controls: { month: elements.month.value, checkpoint: elements.checkpoint.value, orderDate: elements.orderDate.value, inventoryDate: elements.inventoryDate.value, pendingDate: elements.pendingDate.value, transferDate: elements.transferDate.value, consignmentDate: elements.consignmentDate.value, salesDate: elements.salesDate.value, activityDemand: activitySettings(), foreignBackorders: get("#foreign-backorders").value, foreignBackordersConfirmed: get("#foreign-backorders-confirmed").checked }
    };
  }

  async function saveIndependentNewProductChild(snapshot,createOnly=false){
    const origin=snapshot.analysis?.meta?.newProductOrigin;if(!origin||snapshot.id===origin.id||snapshot.parentBatchId!==origin.id)throw new Error('新品子批次身分不完整，未寫入原母批次。');
    const database=await openModelCache();
    try{return await new Promise((resolve,reject)=>{
      const transaction=database.transaction(MODEL_CACHE.store,'readwrite'),store=transaction.objectStore(MODEL_CACHE.store);let result;
      transaction.oncomplete=()=>resolve(result);transaction.onerror=()=>reject(transaction.error||new Error('新品子批次本機保存失敗'));transaction.onabort=()=>reject(transaction.error||new Error('新品子批次保存中止；原草稿保留'));
      const request=store.get(WORKFLOW_CACHE.key);
      request.onsuccess=()=>{const rows=Array.isArray(request.result)?request.result:[],existing=rows.find(r=>r.id===snapshot.id);
        if(createOnly&&existing){result={records:rows,child:existing,created:false};return;}
        if(existing&&String(existing.updatedAt||'')>String(snapshot.updatedAt||'')){transaction.abort();return;}
        const records=[snapshot,...rows.filter(r=>r.id!==snapshot.id)];store.put(records,WORKFLOW_CACHE.key);result={records,child:snapshot,created:!existing};
      };
    });}finally{database.close();}
  }
  function retainWorkflowDrafts(records) {
    const kept=records.slice(0,WORKFLOW_CACHE.maxRecords),needed=new Set(kept.filter(d=>!isParentWorkflowDraft(d)&&isUnfinishedWorkflowDraft(d)).map(d=>d.parentBatchId));
    return [...kept,...records.slice(WORKFLOW_CACHE.maxRecords).filter(d=>isParentWorkflowDraft(d)&&needed.has(d.id))];
  }
  async function persistWorkflowDraft(stage) {
    if (!state.analysis) return;
    try {
      state.draftStage = stage;
      const snapshot = workflowSnapshot(stage);
      if(isParentWorkflowDraft(snapshot)&&snapshot.stage==='analysis'&&!snapshot.batchId&&!snapshot.firstReview&&!snapshot.review)state.workflowDrafts=await saveCompleteParentLocal(snapshot);
      else if(snapshot.analysis?.meta?.newProductOrigin)state.workflowDrafts=(await saveIndependentNewProductChild(snapshot)).records;
      else {const records=(await readWorkflowDrafts()).filter(row=>row.id!==snapshot.id);records.unshift(snapshot);state.workflowDrafts=retainWorkflowDrafts(records);await writeWorkflowDrafts(state.workflowDrafts);}
      state.latestDraft = state.workflowDrafts.find(isUnfinishedWorkflowDraft) || null;
      renderResumeDrafts();
      renderWorkUnitDashboard();
      if (snapshot.sharedDraftId) await syncSharedWorkflowDraft(snapshot);
    } catch (error) { console.warn("未完成採購批次無法保存於本機", error); }
  }

  async function removeWorkflowDraft(id = state.draftId) {
    const records = (await readWorkflowDrafts()).filter((row) => row.id !== id);
    await writeWorkflowDrafts(records);
    state.workflowDrafts = records;
    if (state.latestDraft?.id === id) state.latestDraft = records.find(isUnfinishedWorkflowDraft) || null;
    renderResumeDrafts();
    renderWorkUnitDashboard();
  }

  function localParentPublicationMessage(draft) {
    if(!draft.autoShare)return '';
    if(draft.autoShare.status==='shared')return draft.autoShare.previousFailure?`已共用成功；最近一次未完成紀錄（已恢復）：${draft.autoShare.previousFailure.message}。${draft.autoShare.previousFailure.failedAt?`記錄時間：${taipeiDateTime(draft.autoShare.previousFailure.failedAt)}。`:''}`:'';
    return `母批次編號：${draft.parentBatchId||draft.id}；未共用原因：${draft.autoShare.message||'上次發布尚未完成，未確認公司共用成功。請保留本機結果，核對公司登入及版本後重試。'}`;
  }
  function renderResumeDrafts() {
    if (!elements.resumeDraftCard || !elements.resumeDraftList) return;
    const drafts = state.workflowDrafts.filter(isUnfinishedWorkflowDraft);
    elements.resumeDraftCard.hidden = !state.config && drafts.length === 0 && state.sharedDrafts.length === 0 && state.crossMonthDrafts.length === 0;
    const fragment = document.createDocumentFragment();
    const newestParentIds = latestParentIds(drafts);
    drafts.forEach((draft) => {
      const checkpoint = ({ "month-start": "月初採購", "mid-month": "月中採購", "month-end": "月底驗證" })[draft.controls?.checkpoint] || "採購";
      const parentDraft = isParentWorkflowDraft(draft);
      const supersededParent = parentDraft && !newestParentIds.has(draft.id);
      const item = document.createElement("article"); item.className = `resume-draft-item${parentDraft ? " is-parent" : ""}${supersededParent ? " is-superseded" : ""}`;
      const copy = document.createElement("div");
      const title = document.createElement("strong"); title.textContent = `${draft.controls?.month || "月份未標示"}・${checkpoint}`;
      const summary = document.createElement("p");
      const amount = sharedDraftAmount(draft);
      summary.textContent = `${supersededParent ? "舊版母批次・已被新版取代・" : parentDraft ? "目前母批次・" : ""}${draft.activeWorkUnit?.label || "尚未選擇審核單位"}・${workflowStageLabel(draft.stage)}${amount > 0 ? `・${formatCurrency(amount)}` : ""}・${parentVersionSummary(draft)}・最後保存${taipeiDateTime(draft.updatedAt)}`;
      if(draft.autoShare)summary.textContent+=draft.autoShare.status==='shared'?"・已共用":"・尚未確認共用成功，請重試發布";
      copy.append(title, summary);
      const livePublication=state.parentPublicationFeedback?.[draft.id],publicationMessage=livePublication?.message||localParentPublicationMessage(draft);if(publicationMessage){const note=document.createElement('p');note.className=(livePublication?!livePublication.error:draft.autoShare?.status==='shared')?'local-parent-publication-progress':'local-parent-publication-error';note.setAttribute('role','status');note.setAttribute('aria-live','polite');note.dataset.parentPublicationId=draft.id;note.textContent=publicationMessage;copy.append(note);}
      const actions = document.createElement("div"); actions.className = "resume-draft-actions";
      const resume = document.createElement("button"); resume.type = "button"; resume.className = "primary-button"; resume.textContent = "繼續操作";
      resume.addEventListener("click", async () => {
        if (supersededParent && !globalThis.confirm(`這是已被新版取代的舊母批次（${parentVersionSummary(draft)}）。\n\n只建議查閱；若繼續操作，系統仍會在分批前再次阻擋。確定開啟？`)) return;
        try { if (draft.sharedDraftId) await openSharedWorkflowDraft(draft.sharedDraftId); else restoreWorkflowDraft(draft); } catch (error) { setWorkflowStatus(`無法恢復：${error.message}`, "error"); }
      });
      const redownload = document.createElement("button"); redownload.type = "button"; redownload.className = "secondary-button"; redownload.textContent = "重新下載本批報表";
      redownload.addEventListener("click", async () => { try { restoreWorkflowDraft(draft); await downloadRecommendation(); } catch (error) { setWorkflowStatus(`無法重新下載：${error.message}`, "error"); } });
      const publish = document.createElement("button"); publish.type = "button"; publish.className = "secondary-button"; publish.textContent = draft.sharedDraftId ? "更新協作草稿" : "發布協作草稿";
      if(draft.autoShare&&draft.autoShare.status!=='shared')publish.textContent="重試共用發布";
      publish.disabled=!!state.parentPublishing;
      if(state.parentPublishing&&state.parentPublicationId===draft.id)publish.textContent="正在處理共用發布…";
      publish.addEventListener("click", async () => { publish.disabled = true; try { if(isParentWorkflowDraft(draft)&&draft.analysis?.meta?.calculationStartedAt&&draft.stage==='analysis')await autoPublishCompleteParent(draft);else await publishWorkflowDraft(draft); } catch (error) { parentPublicationStatus(`協作草稿發布未完成：${error.message}。原本機母批次保留。`,true,draft.id);setWorkflowStatus(`協作草稿發布失敗：${error.message}`, "error"); } finally { publish.disabled = !!state.parentPublishing; } });
      const discard = document.createElement("button"); discard.type = "button"; discard.className = "secondary-button"; discard.textContent = "移除本機紀錄";
      discard.addEventListener("click", async () => { if (globalThis.confirm("只移除這筆瀏覽器本機續作紀錄，不會刪除已下載Excel或公司台帳。確定移除？")) await removeWorkflowDraft(draft.id); });
      actions.append(resume, redownload, publish, discard); item.append(copy, actions); fragment.append(item);
    });
    elements.resumeDraftList.replaceChildren(fragment);
  }

  function updateSupplierChecks() {
    [elements.supplierFilterList, elements.otherSupplierFilterList].forEach((list) => list.querySelectorAll('input[type="checkbox"]').forEach((input) => { input.checked = state.selectedSuppliers.has(input.value); }));
    renderSelectedAnalysis();
  }

  function restoreWorkflowDraft(draft) {
    if(state.parentSnapshotSaving)throw new Error("完整母批次正在保存，請稍候再接續其他批次；目前資料保留。");
    state.restoredWorkflow = true; state.crossMonthVerified = false; state.crossMonthBudget = null;
    state.transferPeriodGeneration=(state.transferPeriodGeneration || 0)+1;state.transferParentContext=null;state.transferPeriodSyncing=false;state.transferPeriodError=false;
    if (!draft?.analysis) throw new Error("續作資料缺少採購建議內容，請重新產生建議。");
    Object.entries(draft.controls || {}).forEach(([key, value]) => {
      if (key === "activityDemand") return;
      const target = ({ month: elements.month, checkpoint: elements.checkpoint, orderDate: elements.orderDate, inventoryDate: elements.inventoryDate, pendingDate: elements.pendingDate, transferDate: elements.transferDate, consignmentDate: elements.consignmentDate, salesDate: elements.salesDate })[key];
      if (target && value) target.value = value;
    });
    get("#foreign-backorders").value = draft.controls?.foreignBackorders || "";
    get("#foreign-backorders-confirmed").checked = draft.controls?.foreignBackordersConfirmed === true;
    const activity = draft.controls?.activityDemand || draft.analysis?.appliedRules?.activityDemand;
    sharedActivity?.restore(activity);
    if (activity) {
      elements.activityEnabled.checked = activity.enabled !== false;
      elements.activityName.value = activity.name || "";
      elements.activityStartDate.value = activity.startDate || "";
      elements.activityEndDate.value = activity.endDate || "";
      elements.activityScope.value = activity.scope || "all";
      state.legacyActivity = activity.method === "monthly-target" ? null : activity;
      state.activityTargets = activity.monthlyTargets ? structuredClone(activity.monthlyTargets) : {};
      state.activityTargetSignature = "";
    } else {
      elements.activityEnabled.checked = false;
    }
    state.lastPurchaseCheckpoint = elements.checkpoint.value === "month-end" ? "mid-month" : elements.checkpoint.value;
    renderActivityControls();
    state.analysis = draft.analysis; state.baseAnalysis = draft.baseAnalysis || draft.analysis; state.workflowType = draft.workflowType || "system_recommendation";
    state.transferRestoredDraft=draft.transferActivityDraft || null;state.transferCorrection=draft.transferActivityCorrection || null;state.transferSourceAnalysis=null;
    state.parentBatchId = draft.parentBatchId || draft.id; state.activeWorkUnit = draft.activeWorkUnit || null; state.sharedDraftId = draft.sharedDraftId || ""; state.sharedDraftRevision = Number(draft.sharedDraftRevision || 0);
    state.selectedWorkUnitIds = new Set();
    const restoredSuppliers = new Set(draft.selectedSuppliers || []); state.returnScope = draft.returnScope ? new Set(draft.returnScope) : null;
    state.firstReview = draft.firstReview || null; state.review = draft.review || null; state.purchaseStatusSummary = draft.purchaseStatusSummary || null; state.costSummary = draft.costSummary || null; state.consignmentSource = { styleAudit: draft.consignmentStyleAudit || { pinkDetected: false, pinkCells: 0 } };
    state.draftId = draft.id; state.draftStage = draft.stage; state.latestDraft = draft;
    updateAutomaticForecastCost();
    renderSummary(state.analysis, state.consignmentSource); state.selectedSuppliers = restoredSuppliers; updateSupplierChecks(); elements.resultPanel.hidden = false;
    resetReviewWorkflow();
    state.batchId = draft.batchId || "";
    state.firstReview = draft.firstReview || null; state.review = draft.review || null;
    if (draft.stage === "downloaded") {
      setFileInputEnabled(elements.reviewFile, elements.reviewFileLabel, true);
      setWorkflowStep(elements.workflowStepDownload, "done", `已恢復${state.activeWorkUnit?.label || `${state.returnScope?.size || 0}家供應商`}`);
      setWorkflowStep(elements.workflowStepFirst, "active", "可繼續第一次人工回匯");
      setWorkflowStatus("已恢復未完成批次；請選擇先前填寫的第一次人工回匯檔。", "success");
    } else if (draft.stage === "first_reviewed" && state.firstReview) {
      state.review = state.firstReview;
      setWorkflowStep(elements.workflowStepDownload, "done", "本批建議已下載"); setWorkflowStep(elements.workflowStepFirst, "done", "第一次覆核已通過");
      setWorkflowStep(elements.workflowStepSecond, "active", "無異動可直接送出；有異動才回匯"); setFileInputEnabled(elements.secondReviewFile, elements.secondReviewFileLabel, true);
      setFileInputEnabled(elements.reviewFile, elements.reviewFileLabel, true);
      elements.submitApproval.disabled = false; elements.submitApproval.textContent = "全部沿用並送出待核准";
      setWorkflowStatus("已恢復第一次覆核結果；可直接送出、回匯異動，或重新選擇第一次人工回匯檔。重新回匯會取代本批尚未送出的覆核結果，不會改動母批次或其它供應商批次。", "success");
    } else if (draft.stage === "second_reviewed" && state.review) {
      setWorkflowStep(elements.workflowStepDownload, "done", "本批建議已下載"); setWorkflowStep(elements.workflowStepFirst, "done", "第一次覆核已通過");
      setWorkflowStep(elements.workflowStepSecond, "done", "異動確認已通過"); setWorkflowStep(elements.workflowStepApproval, "active", "可送出待核准台帳");
      setFileInputEnabled(elements.reviewFile, elements.reviewFileLabel, true);
      elements.submitApproval.disabled = state.review.errors?.length > 0; elements.submitApproval.textContent = "送出異動後待核准"; setWorkflowStatus("已恢復至待送核准階段；如仍需修改，可重新選擇第一次人工回匯檔。重新回匯只會覆蓋本子批次尚未送出的覆核結果。", "warning");
    } else if (draft.stage === "pending_approval" && state.review) {
      setWorkflowStep(elements.workflowStepDownload, "done", "本批建議已下載"); setWorkflowStep(elements.workflowStepFirst, "done", "第一次覆核已通過");
      setWorkflowStep(elements.workflowStepSecond, "done", "覆核結果已確認"); setWorkflowStep(elements.workflowStepApproval, "active", "已送待核准");
      elements.approve.disabled = !state.config?.permissions?.canApprove; setWorkflowStatus(`批次${state.batchId}已送待核准；尚未寄信。`, "success");
    } else if (["approved", "erp_created"].includes(draft.stage) && state.review) {
      state.approved = true; setWorkflowStep(elements.workflowStepDownload, "done", "本批建議已下載"); setWorkflowStep(elements.workflowStepFirst, "done", "第一次覆核已通過");
      setWorkflowStep(elements.workflowStepSecond, "done", "覆核結果已確認"); setWorkflowStep(elements.workflowStepApproval, "done", workflowStageLabel(draft.stage));
      elements.erp.disabled = draft.stage === "erp_created";
      setWorkflowStatus(draft.stage === "erp_created" ? "此審核單位已完成ERP建立。" : "此審核單位已正式核准，可下載ERP採購檔。", "success");
    } else resetReviewWorkflow("已恢復採購建議；請重新選擇供應商並下載本批Excel。");
    applyHistoryMode(); if (!state.workflowLoading) void verifyCrossMonthContinuation().catch(error => setWorkflowStatus(error.message, "error"));
    renderWorkUnitDashboard(); renderBudget(); elements.resultPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    void syncParentActivityPeriod();
  }

  async function hydrateWorkflowDrafts() {
    try {
      state.workflowDrafts = await readWorkflowDrafts();
      state.latestDraft = state.workflowDrafts.find(isUnfinishedWorkflowDraft) || null;
      renderResumeDrafts();
    }
    catch (error) { console.warn("無法讀取未完成採購批次", error); }
  }

  function snapshotJson(snapshot) {
    return JSON.stringify(snapshot, (_key, value) => {
      if (value instanceof Map) return { __localType: "Map", value: [...value.entries()] };
      if (value instanceof Set) return { __localType: "Set", value: [...value.values()] };
      return value;
    });
  }

  function snapshotFromJson(text) {
    return JSON.parse(text, (_key, value) => {
      if (value?.__localType === "Map") return new Map(value.value || []);
      if (value?.__localType === "Set") return new Set(value.value || []);
      return value;
    });
  }

  function sharedSnapshotJson(draft) {
    const clone = JSON.parse(snapshotJson(draft));
    clone.baseAnalysis = null;
    if (clone.analysis) {
      delete clone.analysis.model;
      delete clone.analysis.pending;
      delete clone.analysis.transfers;
    }
    const stripLocalSourceNames = (value) => {
      if (Array.isArray(value)) return value.map(stripLocalSourceNames);
      if (!value || typeof value !== "object") return value;
      for (const key of Object.keys(value)) {
        if (["fileName", "sourceFile", "sourceFiles"].includes(key)) delete value[key];
        else value[key] = stripLocalSourceNames(value[key]);
      }
      return value;
    };
    return JSON.stringify(stripLocalSourceNames(clone));
  }

  function bytesToBase64(bytes) {
    let binary = "";
    for (let offset = 0; offset < bytes.length; offset += 32768) binary += String.fromCharCode(...bytes.subarray(offset, offset + 32768));
    return btoa(binary);
  }

  function base64ToBytes(value) {
    const binary = atob(value);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return bytes;
  }

  async function sha256(value) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function encodeSharedSnapshot(draft) {
    const json = sharedSnapshotJson(draft);
    if (typeof CompressionStream === "function") {
      const stream = new Blob([json]).stream().pipeThrough(new CompressionStream("gzip"));
      const payload = bytesToBase64(new Uint8Array(await new Response(stream).arrayBuffer()));
      return { payloadEncoding: "gzip-base64", payload, payloadSha256: await sha256(payload) };
    }
    return { payloadEncoding: "json", payload: json, payloadSha256: await sha256(json) };
  }

  async function decodeSharedSnapshot(draft) {
    if (await sha256(draft.payload) !== draft.payloadSha256) throw new Error("協作草稿內容檢核失敗，請重新整理後再試。");
    let json = draft.payload;
    if (draft.payloadEncoding === "gzip-base64") {
      if (typeof DecompressionStream !== "function") throw new Error("目前瀏覽器不支援協作草稿解壓縮，請更新 Chrome 後再試。");
      const stream = new Blob([base64ToBytes(draft.payload)]).stream().pipeThrough(new DecompressionStream("gzip"));
      json = await new Response(stream).text();
    }
    if (draft.payloadEncoding !== "gzip-base64" && draft.payloadEncoding !== "json") throw new Error("協作草稿格式不相容。");
    const snapshot = snapshotFromJson(json);
    snapshot.sharedDraftId = draft.id;
    snapshot.sharedDraftRevision = draft.revision;
    return snapshot;
  }

  function sharedDraftSuppliers(draft) {
    const fromReview = draft.review?.rows?.map((row) => row.supplier) || draft.firstReview?.rows?.map((row) => row.supplier) || [];
    const fromWorkUnit = draft.activeWorkUnit?.memberLabels || (draft.activeWorkUnit?.label ? [draft.activeWorkUnit.label] : []);
    return [...new Set([...fromReview, ...fromWorkUnit].map((value) => String(value || "").trim()).filter(Boolean))].slice(0, 100);
  }

  function sharedDraftAmount(draft) {
    return Math.max(0, Number(draft.review?.totals?.approvedAmount ?? draft.firstReview?.totals?.manualAmount ?? draft.activeWorkUnit?.amount ?? 0));
  }

  async function saveLocalDraftSnapshot(snapshot) {
    if(isParentWorkflowDraft(snapshot)&&snapshot.stage==='analysis'&&!snapshot.batchId&&!snapshot.firstReview&&!snapshot.review)state.workflowDrafts=await saveCompleteParentLocal(snapshot);
    else if(snapshot.analysis?.meta?.newProductOrigin)state.workflowDrafts=(await saveIndependentNewProductChild(snapshot)).records;
    else {const records=(await readWorkflowDrafts()).filter(row=>row.id!==snapshot.id);records.unshift(snapshot);state.workflowDrafts=retainWorkflowDrafts(records);await writeWorkflowDrafts(state.workflowDrafts);}
    state.latestDraft=state.workflowDrafts.find(isUnfinishedWorkflowDraft)||null;
  }

  async function saveCompleteParentLocal(snapshot){
    if(!isParentWorkflowDraft(snapshot)||snapshot.stage!=='analysis'||snapshot.returnScope||snapshot.batchId||snapshot.firstReview||snapshot.review)throw new Error('本機保存只允許完整母批次，不覆蓋已回匯或正式批次。');
    const database=await openModelCache();
    try{return await new Promise((resolve,reject)=>{const transaction=database.transaction(MODEL_CACHE.store,'readwrite'),store=transaction.objectStore(MODEL_CACHE.store);let records;
      transaction.oncomplete=()=>resolve(records);transaction.onerror=()=>reject(transaction.error||new Error('母批次本機保存失敗'));transaction.onabort=()=>reject(new Error('原紀錄已變更，未覆蓋本機草稿'));
      const request=store.get(WORKFLOW_CACHE.key);request.onsuccess=()=>{const rows=Array.isArray(request.result)?request.result:[],prior=rows.find(r=>r.id===snapshot.id);if(prior&&(!isParentWorkflowDraft(prior)||prior.stage!=='analysis'||prior.returnScope||prior.batchId||prior.firstReview||prior.review)){transaction.abort();return;}records=[snapshot,...rows.filter(r=>r.id!==snapshot.id)];store.put(records,WORKFLOW_CACHE.key);};
    });}finally{database.close();}
  }

  function parentPublicationStatus(message,error=false,id=state.parentPublicationId||state.parentPublishDraft?.id){
    const node=get('#parent-publication-status');node.hidden=false;node.textContent=message;node.className=`main-status ${error?'error':'success'}`;
    if(id){state.parentPublicationFeedback||={};state.parentPublicationFeedback[id]={message,error};for(const note of document.querySelectorAll('[data-parent-publication-id]'))if(note.dataset.parentPublicationId===id){note.textContent=message;note.className=error?'local-parent-publication-error':'local-parent-publication-progress';}}
    get('#retry-parent-publication').hidden=!state.parentPublishDraft||!!state.parentPublishing;
  }
  function completeParentShareSnapshot(draft){
    const stable=structuredClone(draft),analysis=stable.analysis,cat=analysis?.manualAdditionCatalog;
    if(!cat||!Array.isArray(cat.rows)||cat.itemCount!==cat.rows.length)throw new Error('母批次商品目錄不完整，未發布；請保留原資料核對。');
    const known=new Set(cat.rows.map(r=>r.sku));
    for(const row of analysis.rows||[]){
      if(known.has(row.sku))continue;
      if(!row.sku||row.externalPurchaseBlocked!==true||row.suggestedPurchaseQty!==0||row.suggestedPurchaseAmount!==0||!Number.isFinite(row.inventoryQty)||row.inventoryQty<0||!Number.isFinite(row.pendingQty)||row.pendingQty<0)throw new Error(`${row.sku||'未記錄品號'}不在主檔商品目錄，且無法確認為禁止採購的0量稽核列；未發布，不會猜測數量或放行採購。`);
      cat.rows.push({sku:row.sku,name:row.name,supplier:row.supplier,inventoryQty:row.inventoryQty,pendingQty:row.pendingQty,suggestedPurchaseQty:0,sourceInAnalysis:true,externalPurchaseBlocked:true,automaticExclusionReason:row.automaticExclusionReason||'商品主檔未收錄：僅供歷史分析與稽核，不可新增採購。',masterRecordAvailable:false,readOnlyAuditRow:true});known.add(row.sku);
    }
    cat.itemCount=cat.rows.length;
    return stable;
  }
  async function autoPublishCompleteParent(draft){
    if(state.parentPublishing){parentPublicationStatus(`目前仍在處理母批次 ${state.parentPublicationId||state.parentPublishDraft?.id||''} 的共用發布，尚未確認完成；請保留原頁，不會重複送出。`,false,draft.id);return false;}
    state.parentPublicationId=draft.id;
    parentPublicationStatus(`已收到母批次 ${draft.id} 的共用發布請求，正在核對本機資料…`,false,draft.id);
    if(!isParentWorkflowDraft(draft)||draft.stage!=='analysis'||draft.returnScope||draft.firstReview||draft.review||draft.activeWorkUnit||draft.batchId||!draft.analysis?.meta?.calculationStartedAt){parentPublicationStatus('發布已停止：目前資料是子批次或已回匯批次，不能當作完整母批次發布。原回匯內容保留；請從原子批次接續送審，由系統核對原母批次。',true,draft.id);return false;}
    state.parentPublishing=true;
    let local,confirmedDraft,phase='保存本機母批次',timer;
    const progress=step=>{phase=step;parentPublicationStatus(`母批次 ${draft.id}：${step}，尚未確認共用完成。`,false,draft.id);};
    try{
      updateReadyState();await new Promise(resolve=>setTimeout(resolve,0));
      state.parentPublishDraft=structuredClone(draft);local=structuredClone(draft);get('#retry-parent-publication').hidden=true;
      progress(phase);timer=setInterval(()=>parentPublicationStatus(`母批次 ${draft.id} 仍在等待「${phase}」完成；請保留原頁，不會自動重送。`,false,draft.id),20000);
      renderResumeDrafts();
      const previousFailure=draft.autoShare?.message?{message:draft.autoShare.message,failedAt:draft.autoShare.failedAt||''}:draft.autoShare?.previousFailure;
      local.autoShare={status:'pending',...(previousFailure?{previousFailure}: {})};await saveLocalDraftSnapshot(local);
      progress('核對工具版本');if(!await checkRuntimeVersion())throw new Error('請保留本機母批次並重新載入最新版後重試共用，不需重新計算。');
      const stable=completeParentShareSnapshot(draft);delete stable.autoShare;stable.updatedAt=stable.analysis.meta.calculationStartedAt;stable.sharedDraftId='';stable.sharedDraftRevision=0;
      progress('壓縮與檢查計算快照');const encoded=await encodeSharedSnapshot(stable);
      progress('傳送公司共用並等待確認');
      let result;
      try{result=await postJson('/api/procurement/auto-publish-parent/'+encodeURIComponent(draft.id),{analysisMonth:draft.controls.month,checkpoint:draft.controls.checkpoint,workflowType:draft.workflowType,batchId:'',stage:'analysis',workUnitLabel:'尚未選擇審核單位',parentBatchId:draft.id,workUnitIds:[],supplierSummary:[],amount:0,...encoded,expectedRevision:0},{'X-Procurement-Version':APP_VERSION},'PUT',{signal:AbortSignal.timeout(45000)});}
      catch(error){if(['AbortError','TimeoutError'].includes(error.name))throw new Error('發布回覆逾時，結果尚未確認；請保留本機資料並核對公司共用狀態。重試仍使用同一母批次，不會另建編號。');throw error;}
      if(result.draft?.id!==draft.id||result.draft.parentBatchId!==draft.id||result.draft.stage!=='analysis')throw new Error('共用回應身分無法核對，請重新讀取公司來源確認。');
      confirmedDraft=result.draft;local.autoShare={status:'shared',updatedAt:result.draft.updatedAt,updatedBy:result.draft.updatedBy,...(local.autoShare?.previousFailure?{previousFailure:local.autoShare.previousFailure}:{})};local.sharedDraftId=result.draft.id;local.sharedDraftRevision=result.draft.revision;
      progress('保存已確認的共用結果');await saveLocalDraftSnapshot(local);if(state.parentBatchId===draft.id&&!state.activeWorkUnit){state.sharedDraftId=local.sharedDraftId;state.sharedDraftRevision=local.sharedDraftRevision;}
      state.parentPublishDraft=null;
      progress('更新公司共用入口');await loadLatestSharedParent(true);
      parentPublicationStatus(`母批次 ${draft.id} 已發布公司共用；${result.draft.updatedBy}・${taipeiDateTime(result.draft.updatedAt)}。${local.autoShare.previousFailure?`最近一次未完成紀錄（已恢復）：${local.autoShare.previousFailure.message}。`:''}${state.latestSharedParent?.id===draft.id?'主入口已採用此筆完整母批次。':state.latestSharedParent?'主入口已有較新母批次，本筆保留於舊批次供接續／查詢。':'主入口狀態暫時無法核對，請重新整理確認；不需重新計算。'}`,false,draft.id);
      renderResumeDrafts();return true;
    }catch(error){
      if(confirmedDraft){state.parentPublishDraft=null;if(state.parentBatchId===draft.id&&!state.activeWorkUnit){state.sharedDraftId=confirmedDraft.id;state.sharedDraftRevision=confirmedDraft.revision;}parentPublicationStatus(`公司已確認母批次 ${draft.id} 共用成功，但「${phase}」未完成：${error.message}。請重新整理公司共用入口核對，不需重算或另建母批次。`,true,draft.id);renderResumeDrafts();return false;}
      local||=structuredClone(draft);local.autoShare={status:'failed',message:`${phase}：${error.message}`,failedAt:new Date().toISOString()};
      try{await saveLocalDraftSnapshot(local);}catch(storageError){console.warn('本機母批次保存未完成',storageError);}
      state.parentPublishDraft=local;parentPublicationStatus(`母批次 ${draft.id} 尚未確認共用成功：${local.autoShare.message}。原公司共用及本機資料保留，不需重新計算。`,true,draft.id);renderResumeDrafts();return false;
    }finally{clearInterval(timer);state.parentPublishing=false;get('#retry-parent-publication').hidden=!state.parentPublishDraft;renderResumeDrafts();updateReadyState();}
  }

  async function loadLatestSharedParent(force=false){
    if(state.latestParentLoadPromise){await state.latestParentLoadPromise;if(!force)return;}
    const pending=loadLatestSharedParentNow();state.latestParentLoadPromise=pending;try{await pending;}finally{if(state.latestParentLoadPromise===pending)state.latestParentLoadPromise=null;}
  }
  async function loadLatestSharedParentNow(){
    if(!state.config||state.latestParentLoading)return;
    state.latestParentLoading=true;
    try{const data=await fetchContinuationJson('/api/procurement/decision-source?metadata=1');if(!Object.prototype.hasOwnProperty.call(data,'draft'))throw new Error('共用來源回應不完整');
      let parent=data.draft;
      if(parent&&(state.latestSharedParent?.id!==parent.id||state.latestSharedParent?.revision!==parent.revision)){const full=await fetchSharedWorkflowDraft(parent.id),snapshot=await decodeSharedSnapshot(full);if(!isParentWorkflowDraft(snapshot)||snapshot.id!==parent.id)throw new Error('共用母批次身分不符');parent={...parent,_sourceAsOfDate:draftDataAsOf(snapshot),_parentCreatedAt:parentCreatedAt(snapshot)};}
      else if(parent)parent={...state.latestSharedParent,...parent};
      state.latestSharedParent=parent;state.latestSharedParentError='';
    }catch(error){state.latestSharedParent=null;state.latestSharedParentError=error.message;}
    finally{state.latestParentLoading=false;renderLatestSharedParent();renderSharedDrafts();}
  }
  function renderLatestSharedParent(){
    const target=get('#latest-shared-parent');target.replaceChildren();const p=state.latestSharedParent;
    const text=document.createElement('p');text.textContent=state.latestSharedParentError?`最新共用母批次讀取失敗：${state.latestSharedParentError}。請重新整理；舊批次與本機資料保留。`:p?`${p.analysisMonth}・${p.checkpoint==='month-start'?'月初採購':'月中採購'}；${parentVersionSummary(p)}；發布者 ${p.updatedBy}・${taipeiDateTime(p.updatedAt)}。`:'目前尚無公司共用完整母批次；之後新計算成功會自動發布。';target.append(text);
    if(p){const id=document.createElement('p');id.textContent=`母批次編號：${p.id}`;const button=document.createElement('button');button.type='button';button.className='primary-button';button.textContent='開啟最新共用母批次';button.onclick=async()=>{button.disabled=true;try{await openSharedWorkflowDraft(p.id);}catch(error){setWorkflowStatus(`無法開啟：${error.message}`,'error');}finally{button.disabled=false;}};target.append(id,button);}
    elements.resumeDraftCard.hidden=false;
  }

  async function saveSharedWorkflowDraft(draft, expectedRevision) {
    detachChildSharedIdentity(draft);
    const encoded = await encodeSharedSnapshot(draft);
    const result = await postJson(`/api/procurement/collaboration-drafts/${encodeURIComponent(draft.sharedDraftId || draft.id)}`, {
      analysisMonth: draft.controls?.month,
      checkpoint: draft.controls?.checkpoint,
      workflowType: draft.workflowType || "system_recommendation",
      batchId: draft.batchId || "",
      stage: draft.stage || "analysis",
      workUnitLabel: draft.activeWorkUnit?.label || "尚未選擇審核單位",
      parentBatchId: draft.parentBatchId || draft.id,
      workUnitIds: effectiveDraftWorkUnitIds(draft),
      supplierSummary: sharedDraftSuppliers(draft),
      amount: sharedDraftAmount(draft),
      ...encoded,
      expectedRevision
    }, {}, "PUT");
    return result.draft;
  }

  async function updateSharedMetadata(localDraft, shared) {
    localDraft.sharedDraftId = shared.id;
    localDraft.sharedDraftRevision = shared.revision;
    localDraft.updatedAt = shared.updatedAt;
    await saveLocalDraftSnapshot(localDraft);
    if (state.draftId === localDraft.id) {
      state.sharedDraftId = shared.id;
      state.sharedDraftRevision = shared.revision;
    }
    const index = state.sharedDrafts.findIndex((row) => row.id === shared.id);
    if (shared.stage === "erp_created") {
      if (index >= 0) state.sharedDrafts.splice(index, 1);
    } else if (index >= 0) state.sharedDrafts[index] = shared;
    else state.sharedDrafts.unshift(shared);
    renderResumeDrafts();
    renderSharedDrafts();
  }

  async function publishWorkflowDraft(draft) {
    const localDraft = detachChildSharedIdentity({ ...draft, sharedDraftId: draft.sharedDraftId || draft.id, sharedDraftRevision: Number(draft.sharedDraftRevision || 0) });
    if (!localDraft.sharedDraftId) localDraft.sharedDraftId = localDraft.id;
    setWorkflowStatus("正在發布公司共用協作草稿；原始Excel不會上傳…");
    let shared;
    let repairedParent = false;
    try {
      shared = await saveSharedWorkflowDraft(localDraft, localDraft.sharedDraftRevision);
    } catch (error) {
      if (error.status !== 409 || !isParentWorkflowDraft(localDraft)) throw error;
      shared = await repairOverwrittenParentDraft(localDraft);
      if (!shared) throw error;
      repairedParent = true;
    }
    await updateSharedMetadata(localDraft, shared);
    setWorkflowStatus(repairedParent
      ? "已保留原子批次並恢復公司共用母批次；其他授權同事現在可分別查看母批次與子批次。"
      : `協作草稿已發布；${shared.updatedBy}與其他授權同事現在都能查看並接續。`, "success");
  }

  async function syncSharedWorkflowDraft(snapshot) {
    try {
      const shared = await saveSharedWorkflowDraft(snapshot, Number(snapshot.sharedDraftRevision || 0));
      await updateSharedMetadata(snapshot, shared);
    } catch (error) {
      setWorkflowStatus(`本機進度已保存，但公司共用草稿未同步：${error.message}`, "error");
      throw error;
    }
  }

  function renderSharedDrafts() {
    if (!elements.sharedDraftList || !elements.sharedDraftStatus) return;
    const fragment = document.createDocumentFragment(),history=document.createElement('details'),historyTitle=document.createElement('summary');historyTitle.textContent='查看本月份舊母批次（接續／查詢）';history.append(historyTitle);
    const isParentDraft = (draft) => draft.stage === "analysis" && (!draft.workUnitLabel || draft.workUnitLabel === "尚未選擇審核單位");
    const parentDrafts = [...state.sharedDrafts.filter(isParentDraft),...(state.latestSharedParent?[state.latestSharedParent]:[])];
    const newestParentIds = latestParentIds(parentDrafts);
    const drafts = [...state.sharedDrafts].sort((left, right) => Number(isParentDraft(right)) - Number(isParentDraft(left)) || String(parentCreatedAt(right)).localeCompare(String(parentCreatedAt(left))) || String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")));
    drafts.forEach((draft) => {
      const parentDraft = isParentDraft(draft);
      if(parentDraft&&draft.id===state.latestSharedParent?.id)return;
      const supersededParent = parentDraft && !newestParentIds.has(draft.id);
      const item = document.createElement("article"); item.className = `resume-draft-item is-shared${parentDraft ? " is-parent" : ""}${supersededParent ? " is-superseded" : ""}`;
      const copy = document.createElement("div");
      const checkpoint = ({ "month-start": "月初採購", "mid-month": "月中採購", "month-end": "月底驗證" })[draft.checkpoint] || "採購";
      const title = document.createElement("strong"); title.textContent = `${draft.analysisMonth}・${checkpoint}・${draft.workUnitLabel || "尚未選擇審核單位"}`;
      const summary = document.createElement("p");
      summary.textContent = `${supersededParent ? "舊版母批次・已被新版取代・僅供查閱・" : parentDraft ? "本月份保留母批次・接續／查閱・" : ""}${workflowStageLabel(draft.stage)}・${formatCurrency(draft.amount)}・第${draft.revision}版・${parentVersionSummary(draft)}・${draft.updatedBy}更新於${taipeiDateTime(draft.updatedAt)}`;
      copy.append(title, summary);
      const livePublication=state.parentPublicationFeedback?.[draft.id],publicationMessage=livePublication?.message||localParentPublicationMessage(draft);if(publicationMessage){const note=document.createElement('p');note.className=(livePublication?!livePublication.error:draft.autoShare?.status==='shared')?'local-parent-publication-progress':'local-parent-publication-error';note.setAttribute('role','status');note.setAttribute('aria-live','polite');note.dataset.parentPublicationId=draft.id;note.textContent=publicationMessage;copy.append(note);}
      const actions = document.createElement("div"); actions.className = "resume-draft-actions";
      const open = document.createElement("button"); open.type = "button"; open.className = "primary-button"; open.textContent = supersededParent ? "查看舊版" : "接續操作";
      open.addEventListener("click", async () => {
        if (supersededParent && !globalThis.confirm(`這是已被新版取代的舊母批次（${parentVersionSummary(draft)}）。\n\n只建議查閱；若繼續操作，系統仍會在分批前再次阻擋。確定開啟？`)) return;
        open.disabled = true; try { await openSharedWorkflowDraft(draft.id); } catch (error) { setWorkflowStatus(`無法開啟協作草稿：${error.message}`, "error"); } finally { open.disabled = false; }
      });
      actions.append(open);
      if (state.config?.permissions?.canManageCollaborationDrafts && !parentDraft && !["pending_approval", "approved", "erp_created"].includes(draft.stage)) {
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "secondary-button"; remove.textContent = "移出協作區";
        remove.addEventListener("click", async () => {
          if (!globalThis.confirm(`確定將「${draft.workUnitLabel || "這筆草稿"}」移出公司共用協作區？\n\n不會影響正式核准台帳、ERP紀錄或已下載檔案；系統仍保留移除者與時間供稽核。`)) return;
          remove.disabled = true;
          try {
            const response = await fetch(`/api/procurement/collaboration-drafts/${encodeURIComponent(draft.id)}`, { method: "DELETE", headers: { Accept: "application/json" }, cache: "no-store" });
            const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
            if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
            state.sharedDrafts = state.sharedDrafts.filter((row) => row.id !== draft.id);
            renderSharedDrafts();
            setWorkflowStatus(`已將${draft.workUnitLabel || "協作草稿"}移出公司共用協作區；正式台帳與ERP紀錄未受影響。`, "success");
          } catch (error) {
            remove.disabled = false;
            setWorkflowStatus(`共用草稿移除失敗：${error.message}`, "error");
          }
        });
        actions.append(remove);
      }
      item.append(copy, actions); (parentDraft?history:fragment).append(item);
    });
    if(history.children.length>1)fragment.append(history);
    elements.sharedDraftList.replaceChildren(fragment);
    elements.sharedDraftStatus.textContent = state.sharedDrafts.length ? `目前有${state.sharedDrafts.length}筆未完成公司共用草稿。` : "本月份目前沒有公司共用協作草稿。";
    elements.resumeDraftCard.hidden = !state.config && state.sharedDrafts.length === 0 && state.workflowDrafts.filter(isUnfinishedWorkflowDraft).length === 0 && state.crossMonthDrafts.length === 0;
  }

  async function loadSharedWorkflowDrafts() {
    void loadCrossMonthDrafts();
    if (!state.config || !elements.month.value) return;
    await loadLatestSharedParent();
    elements.sharedDraftStatus.textContent = "正在讀取公司共用草稿…";
    try {
      const response = await fetch(`/api/procurement/collaboration-drafts?month=${encodeURIComponent(elements.month.value)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
      const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      state.sharedDrafts = result.drafts || [];
      await Promise.all(state.sharedDrafts.filter((draft) => draft.stage === "analysis" && (!draft.workUnitLabel || draft.workUnitLabel === "尚未選擇審核單位")).map(async (metadata) => {
        try {
          const fullDraft = await fetchSharedWorkflowDraft(metadata.id);
          const snapshot = await decodeSharedSnapshot(fullDraft);
          metadata._sourceAsOfDate = draftDataAsOf(snapshot);
          metadata._parentCreatedAt = parentCreatedAt(snapshot);
        } catch (error) {
          console.warn("母批次版本摘要讀取失敗", metadata.id, error);
        }
      }));
      renderSharedDrafts();
    } catch (error) {
      state.sharedDrafts = [];
      elements.sharedDraftStatus.textContent = `公司共用草稿同步失敗：${error.message}`;
      renderResumeDrafts();
    }
  }

  async function openSharedWorkflowDraft(id) {
    if(state.workflowLoading) return;
    state.workflowLoading=true; applyHistoryMode();
    try {
    setWorkflowStatus("正在載入公司共用最新版…");
    const draft = await fetchSharedWorkflowDraft(id);
    const snapshot = await decodeSharedSnapshot(draft);
    restoreWorkflowDraft(snapshot);
    await saveLocalDraftSnapshot(snapshot);
    await Promise.all([loadLedger(),loadMonthPlan(),loadSharedWorkflowDrafts()]);
    await verifyCrossMonthContinuation();
    renderResumeDrafts();
    setWorkflowStatus(`已載入公司共用第${draft.revision}版；後續回匯與確認會同步給其他協作者。`, "success");
    } finally { state.workflowLoading=false; applyHistoryMode(); }
  }

  async function fetchSharedWorkflowDraft(id) {
    const response = await fetch(`/api/procurement/collaboration-drafts/${encodeURIComponent(id)}`, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(30000) });
    const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
    if (!response.ok) {
      const error = new Error(result.error || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return result.draft;
  }

  async function repairOverwrittenParentDraft(localParent) {
    const remoteDraft = await fetchSharedWorkflowDraft(localParent.sharedDraftId || localParent.id);
    const overwrittenChild = await decodeSharedSnapshot(remoteDraft);
    const matchesKnownBug = overwrittenChild.activeWorkUnit
      && overwrittenChild.parentBatchId === localParent.id
      && overwrittenChild.id !== localParent.id;
    if (!matchesKnownBug) return null;

    const rescuedChild = detachChildSharedIdentity({ ...overwrittenChild, sharedDraftId: "", sharedDraftRevision: 0 });
    let childShared;
    try {
      childShared = await saveSharedWorkflowDraft(rescuedChild, 0);
    } catch (error) {
      if (error.status !== 409) throw error;
      childShared = await fetchSharedWorkflowDraft(rescuedChild.id);
    }
    await updateSharedMetadata(rescuedChild, childShared);

    const refreshedParent = { ...localParent, sharedDraftId: remoteDraft.id, sharedDraftRevision: remoteDraft.revision };
    return saveSharedWorkflowDraft(refreshedParent, remoteDraft.revision);
  }

  function appendWorkflowSnapshotSheet(workbook, snapshot) {
    const json = snapshotJson(snapshot);
    const chunks = [];
    for (let index = 0; index < json.length; index += 30000) chunks.push([json.slice(index, index + 30000)]);
    const sheetName = "99_本機續作資料";
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["請勿修改；供換機或清除瀏覽器後續作"], ...chunks]), sheetName);
    workbook.Workbook ||= {};
    workbook.Workbook.Sheets ||= workbook.SheetNames.map((name) => ({ name, Hidden: 0 }));
    const info = workbook.Workbook.Sheets.find((row) => row.name === sheetName);
    if (info) info.Hidden = 2;
  }

  function extractWorkflowSnapshot(workbook) {
    const sheet = workbook.Sheets["99_本機續作資料"];
    if (!sheet) throw new Error("這份Excel沒有續作資料；請使用本工具下載的本批採購建議報表。");
    const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "", raw: true });
    const json = rows.slice(1).map((row) => String(row[0] || "")).join("");
    const snapshot = snapshotFromJson(json);
    if (snapshot?.version !== WORKFLOW_CACHE.version || !snapshot?.analysis) throw new Error("續作資料版本不相容，請重新產生採購建議。");
    return snapshot;
  }
  async function hydrateCachedModel() {
    try {
      const cached = await readCachedModel();
      if (cached?.file && cached?.metadata) {
        core.parseForecastModelWorkbook(await readWorkbook(cached.file), XLSX, { fileName: cached.metadata.name });
        state.modelFile = cached.file;
        state.modelMetadata = cached.metadata;
      }
    } catch (error) {
      console.warn("無法沿用本機季節模型", error);
    }
    renderModelStatus(); updateReadyState();
  }
  async function selectSeasonalModel() {
    const selected = elements.modelFile.files[0] || null;
    if (!selected) { renderModelStatus(); return; }
    const previousFile = state.modelFile;
    const previousMetadata = state.modelMetadata;
    elements.modelFileName.textContent = `正在檢核${selected.name}…`;
    try {
      core.parseForecastModelWorkbook(await readWorkbook(selected), XLSX, { fileName: selected.name });
      const metadata = { name: selected.name, importedAt: new Date().toISOString(), size: selected.size, lastModified: selected.lastModified };
      state.modelFile = selected;
      state.modelMetadata = metadata;
      await writeCachedModel({ file: selected, metadata });
      invalidateAnalysis(); renderModelStatus(); updateReadyState();
    } catch (error) {
      state.modelFile = previousFile;
      state.modelMetadata = previousMetadata;
      elements.modelFile.value = "";
      renderModelStatus();
      setStatus(`季節模型未採用：${error.message}`, "error");
      updateReadyState();
    }
  }
  function updateModelControls() {
    const canBuild = Boolean(state.googleAuthorized && state.config?.permissions?.canApprove && !state.modelWorker);
    elements.modelRefresh.disabled = !canBuild;
    elements.modelDownloadDraft.disabled = !state.modelDraft?.blob;
    elements.modelApprove.disabled = !(state.googleAuthorized && state.config?.permissions?.canApprove && state.modelWorker && state.modelDraft?.blob && state.modelDraft?.driveFile);
  }
  function setModelProgress(message, type = "") {
    elements.modelProgressText.textContent = message;
    elements.modelProgressText.className = `model-progress-text ${type}`.trim();
  }
  function renderModelRunSummary(summary) {
    if (!summary) { elements.modelRunSummary.hidden = true; elements.modelRunSummary.replaceChildren(); return; }
    const values = [
      ["歷史範圍", `${summary.minDate}～${summary.maxDate}`],
      ["來源Excel", `${summary.sourceFileCount}份・${formatNumber(summary.sourceBytes / 1024 / 1024)} MB`],
      ["納入／去重", `${formatNumber(summary.acceptedRows)}／${formatNumber(summary.duplicateRows)}列`],
      ["活躍SKU／WAPE", `${formatNumber(summary.activeSkuCount)}／${summary.skuWape == null ? "—" : `${(summary.skuWape * 100).toFixed(2)}%`}`]
    ];
    elements.modelRunSummary.replaceChildren(...values.map(([label, value]) => {
      const article = document.createElement("article");
      const small = document.createElement("small"); small.textContent = label;
      const strong = document.createElement("strong"); strong.textContent = value;
      article.append(small, strong); return article;
    }));
    elements.modelRunSummary.hidden = false;
  }
  function workerRequest(worker, payload, transfer = []) {
    return new Promise((resolve, reject) => {
      const onMessage = (event) => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        if (event.data?.type === "error") reject(new Error(event.data.message));
        else resolve(event.data);
      };
      const onError = (event) => {
        worker.removeEventListener("message", onMessage);
        worker.removeEventListener("error", onError);
        reject(new Error(event.message || "背景回測工作失敗。"));
      };
      worker.addEventListener("message", onMessage);
      worker.addEventListener("error", onError);
      worker.postMessage(payload, transfer);
    });
  }
  function modelStamp() { return new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 12); }
  async function loadApprovedSeasonalModel() {
    const folderId = state.config?.fixedSources?.seasonalApprovedFolderId;
    if (!folderId) return;
    elements.modelRunBadge.textContent = "正在取得正式版";
    try {
      const approved = await googleSources.loadLatestApprovedModel(folderId);
      if (!approved) {
        elements.modelRunBadge.className = "source-badge required";
        elements.modelRunBadge.textContent = "尚無正式版";
        setModelProgress("正式模型資料夾尚無檔案；請由採購核准者建立第一次回測草稿。", "error");
        return;
      }
      core.parseForecastModelWorkbook(await readWorkbook(approved.file), XLSX, { fileName: approved.file.name });
      state.modelFile = approved.file;
      state.modelMetadata = approved.metadata;
      await writeCachedModel({ file: approved.file, metadata: approved.metadata });
      elements.modelRunBadge.className = "source-badge recommended";
      elements.modelRunBadge.textContent = "正式版已自動取得";
      setModelProgress(`已自動取得公司正式版：${approved.file.name}。平常直接沿用，到期月份再重跑。`, "success");
      renderModelStatus(); updateReadyState();
    } catch (error) {
      elements.modelRunBadge.className = "source-badge required";
      elements.modelRunBadge.textContent = "正式版取得失敗";
      setModelProgress(`無法取得正式模型：${error.message}；仍可使用本機快取或手動備援。`, "error");
    } finally { updateModelControls(); }
  }
  async function buildSeasonalModelDraft() {
    if (!state.googleAuthorized || !state.config?.permissions?.canApprove || state.modelWorker) return;
    const fixed = state.config.fixedSources || {};
    elements.modelProgressBar.hidden = false; elements.modelProgressBar.value = 0;
    elements.modelRefresh.classList.add("is-loading"); elements.modelRefreshLabel.textContent = "正在準備歷史銷售…";
    elements.modelRunBadge.className = "source-badge required"; elements.modelRunBadge.textContent = "回測進行中";
    state.modelDraft = null; renderModelRunSummary(null);
    try {
      if (!state.masterFile) {
        setModelProgress("正在取得最新版商品主檔…");
        const master = await googleSources.loadLatestMaster(fixed.productMasterFolderId);
        state.masterFile = master.file; state.masterWorkbook = null;
        elements.masterFileName.textContent = `自動取得：${master.file.name}`;
      }
      const sourceFiles = await googleSources.listDriveExcelFiles(fixed.seasonalSalesFolderId);
      if (!sourceFiles.length) throw new Error("近三年歷史銷售資料夾沒有直屬.xlsx檔案。");
      const oversized = sourceFiles.filter((file) => Number(file.size || 0) > MAX_SEASONAL_SOURCE_BYTES);
      if (oversized.length) {
        const details = oversized.map((file) => `${file.name}（${formatNumber(Number(file.size || 0) / 1024 / 1024)} MB）`).join("、");
        throw new Error(`大型檔案預檢未通過：${details}超過單檔45 MB安全上限。請把該期間拆成較小Excel後再重跑；這不是欄位缺漏。`);
      }
      const totalBytes = sourceFiles.reduce((sum, file) => sum + Number(file.size || 0), 0);
      setModelProgress(`已找到${sourceFiles.length}份Excel（${formatNumber(totalBytes / 1024 / 1024)} MB），正在啟動背景回測…`);
      const worker = new Worker("seasonal-model-worker.js?v=20261228-procurement-parent-source-r1");
      state.modelWorker = worker; updateModelControls();
      const masterBuffer = await state.masterFile.arrayBuffer();
      await workerRequest(worker, { type: "initialize", masterBuffer, masterName: state.masterFile.name, blacklist: blacklistEntries() }, [masterBuffer]);
      for (let index = 0; index < sourceFiles.length; index += 1) {
        const file = sourceFiles[index];
        elements.modelRefreshLabel.textContent = `正在處理 ${index + 1}/${sourceFiles.length}`;
        setModelProgress(`下載並分析 ${file.name}（${index + 1}/${sourceFiles.length}）…`);
        const downloaded = await googleSources.downloadDriveFile(file.id, file.name);
        const buffer = await downloaded.arrayBuffer();
        let response;
        try {
          response = await workerRequest(worker, { type: "ingest", index, file, buffer }, [buffer]);
        } catch (error) {
          throw new Error(`${file.name}處理失敗：${error.message}`);
        }
        elements.modelProgressBar.value = Math.round(((index + 1) / (sourceFiles.length + 1)) * 100);
        setModelProgress(`${file.name}完成：納入${formatNumber(response.stats.acceptedRows)}列、跨檔去重${formatNumber(response.stats.duplicateRows)}列。`);
      }
      elements.modelRefreshLabel.textContent = "正在彙整回測結果…";
      const draft = await workerRequest(worker, { type: "finalize", metadata: { generatedAt: new Date().toISOString(), generatedBy: state.config.email, sourceFolderId: fixed.seasonalSalesFolderId } });
      const fileName = `季節模型回測_草稿_${modelStamp()}.xlsx`;
      const blob = new Blob([draft.buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const driveFile = await googleSources.uploadDriveExcel(fixed.seasonalDraftFolderId, fileName, blob, { status: "draft", generatedBy: state.config.email });
      state.modelDraft = { blob, fileName, summary: draft.summary, metadata: draft.metadata, driveFile };
      elements.modelProgressBar.value = 100;
      elements.modelRunBadge.className = "source-badge recommended"; elements.modelRunBadge.textContent = "草稿待核准";
      setModelProgress(`草稿已寫入Google Drive：${fileName}。請先看下方摘要；核准後才會成為公司共用正式版。`, "success");
      renderModelRunSummary(draft.summary);
    } catch (error) {
      elements.modelRunBadge.className = "source-badge required"; elements.modelRunBadge.textContent = "回測未完成";
      setModelProgress(`季節模型回測停止：${error.message}`, "error");
      if (state.modelWorker) { state.modelWorker.terminate(); state.modelWorker = null; }
    } finally {
      elements.modelRefresh.classList.remove("is-loading"); elements.modelRefreshLabel.textContent = "建立／更新回測草稿";
      updateModelControls();
    }
  }
  function downloadModelDraft() {
    if (!state.modelDraft?.blob) return;
    const link = document.createElement("a");
    link.href = URL.createObjectURL(state.modelDraft.blob); link.download = state.modelDraft.fileName; link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  async function approveSeasonalModel() {
    if (!state.modelWorker || !state.modelDraft?.driveFile || !state.config?.permissions?.canApprove) return;
    elements.modelApprove.disabled = true;
    const approvedAt = new Date().toISOString();
    setModelProgress("正在建立正式版、寫入Google Drive並寄送核准摘要…");
    try {
      const formal = await workerRequest(state.modelWorker, { type: "approve", approvedBy: state.config.email, approvedAt });
      const fileName = `季節模型回測_正式版_${modelStamp()}.xlsx`;
      const blob = new Blob([formal.buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
      const driveFile = await googleSources.uploadDriveExcel(state.config.fixedSources.seasonalApprovedFolderId, fileName, blob, { status: "approved", approvedBy: state.config.email, approvedAt });
      const file = new File([blob], fileName, { type: blob.type, lastModified: Date.now() });
      core.parseForecastModelWorkbook(await readWorkbook(file), XLSX, { fileName });
      const metadata = { ...formal.metadata, name: fileName, importedAt: approvedAt, source: "Google Drive正式版", approved: true, fileId: driveFile.id };
      state.modelFile = file; state.modelMetadata = metadata;
      await writeCachedModel({ file, metadata });
      let mailMessage = "核准摘要已寄出";
      try {
        await googleSources.sendSeasonalModelSummary(state.config.notification?.recipient || "siang01@siangapato.com.tw", formal.summary, metadata, driveFile);
      } catch (error) { mailMessage = `正式版已發布，但摘要寄送失敗：${error.message}`; }
      state.modelDraft = null;
      state.modelWorker.terminate(); state.modelWorker = null;
      elements.modelRunBadge.className = "source-badge recommended"; elements.modelRunBadge.textContent = "正式版已發布";
      setModelProgress(`公司正式版已發布：${fileName}；${mailMessage}。`, mailMessage.includes("失敗") ? "error" : "success");
      renderModelStatus(); updateReadyState();
    } catch (error) {
      setModelProgress(`正式版發布失敗：${error.message}；草稿仍保留，可重試核准。`, "error");
    } finally { updateModelControls(); }
  }
  function createSummaryCard(label, value, note, className = "") {
    const card = document.createElement("article"); card.className = "summary-card";
    const small = document.createElement("small"); small.textContent = label;
    const strong = document.createElement("strong"); strong.className = `value ${className}`.trim(); strong.textContent = value;
    const span = document.createElement("span"); span.textContent = note; card.append(small, strong, span); return card;
  }
  function newPlanForecastReadiness() {
    if(state.newPlanForecastError)return {ready:false,reason:state.newPlanForecastError};
    return globalThis.ProcurementForecastPolicy.readiness({month:elements.month.value,loadedMonth:state.budgetLoadedMonth,plan:state.monthPlan,channels:state.revenueChannels,dirty:state.budgetDirty,saving:state.forecastSaving,loading:state.forecastLoading});
  }
  async function assertNewPlanForecast(expected) {
    const before=newPlanForecastReadiness();
    if(!before.ready)throw new Error(before.reason);
    const month=elements.month.value,updatedAt=state.monthPlan.updatedAt,serial=state.budgetEditSerial||0;
    if(expected&&(expected.analysisMonth!==month||expected.updatedAt!==updatedAt))throw new Error('業績預估已在計算期間變更，未建立新母批次；請確認並重新產生建議。');
    let shared;try{shared=await fetchMonthPlan(month);}catch(error){state.newPlanForecastError=`無法核對公司業績預估：${error.message}；未建立新母批次，請重新讀取公司預估後再試。`;throw new Error(state.newPlanForecastError);}
    const after=newPlanForecastReadiness();
    if(!after.ready||elements.month.value!==month||(state.budgetEditSerial||0)!==serial||state.monthPlan?.updatedAt!==updatedAt)throw new Error('業績預估或月份在核對期間有變更，未建立新母批次；請先儲存並重新確認。');
    if(!shared||shared.updatedAt!==updatedAt||shared.updatedBy!==state.monthPlan.updatedBy||!globalThis.ProcurementForecastPolicy.channelsMatch(shared.revenueChannels,state.revenueChannels)){state.newPlanForecastError='公司業績預估版本已更新或不完整，未建立新母批次；本頁輸入保留，請重新讀取公司預估並比對本機暫存。';throw new Error(state.newPlanForecastError);}
    return {analysisMonth:month,updatedAt,updatedBy:shared.updatedBy};
  }
  function requirementsReady() {
    if (state.runtimeOutdated || elements.month.value < today().slice(0,7) || elements.checkpoint.value === "month-end") return false;
    const common = Boolean(state.config && state.procurementRules && (state.masterFile || state.masterWorkbook) && state.inventoryFile && state.pendingFiles.length && state.transferFile
      && state.salesFiles.length && elements.month.value
      && elements.inventoryDate.value && elements.pendingDate.value && elements.transferDate.value && elements.consignmentDate.value && elements.salesDate.value);
    if (elements.checkpoint.value === "month-end") return common;
    return Boolean(common && newPlanForecastReadiness().ready && state.marketingFile && state.modelFile && !modelRefreshRequired() && elements.orderDate.value);
  }
  function updateReadyState() {
    const monthEndMode = elements.checkpoint.value === "month-end";
    elements.salesSourceTitle.textContent = monthEndMode ? "銷售明細（月底驗證）" : "銷售明細（月初、月中採購）";
    elements.salesSourcePeriod.textContent = monthEndMode ? "本月1號至月底，共計一個月" : "本次資料截止日往前推三個月";
    elements.analyze.textContent = monthEndMode ? "執行月底結算驗證" : "產生採購建議";
    elements.workflowPanel.hidden = monthEndMode;
    if (!monthEndMode && !state.monthEndWorkbook) elements.monthEndPanel.hidden = true;
    renderActivityControls();
    renderModelStatus();
    elements.analyze.disabled = state.newCalculationBusy || state.masterGuardBusy || state.parentPublishing || !requirementsReady();
    elements.runShortageOrder.disabled = !requirementsReady() || (state.newCalculationBusy || state.masterGuardBusy) || !state.storeShortageNeeds.some((row) => row.handling_mode === "new_order" && shortageBatch.remainingNeed(row) > 0);
    updateSpecialWorkflowReady();
    const forecastGate=newPlanForecastReadiness();
    get('#new-plan-forecast-status').textContent=forecastGate.reason;
    get('#new-plan-forecast-goto').hidden=forecastGate.ready;
    if (!requirementsReady() && !state.analysis) setStatus(!monthEndMode && !forecastGate.ready ? "新建前請先完成上方預估檢查；接續既有批次不用重填，請到第5張卡片操作。" : monthEndMode
      ? "月底驗證需準備商品主檔、最新庫存、全部狀態採購單、期間調撥單、普優瑪寄庫表與本月銷售；不需要季節模型或產生採購建議。"
      : (modelRefreshRequired()
        ? "請完成公司登入、日期與必要資料；本月季節模型需要提供或更新。"
        : "請完成公司登入、日期與必要資料；商品主檔與寄庫表可自動取得或手動備援。"));
  }
  function setFileInputEnabled(input, label, enabled) {
    input.disabled = !enabled;
    label.classList.toggle("is-disabled", !enabled);
  }
  function setWorkflowStep(element, status, note = "") {
    element.dataset.status = status;
    if (note) element.querySelector("small").textContent = note;
  }
  function resetReviewWorkflow(message = "請先在分批審核區勾選一個或多個單位並下載本批Excel；下載後才會開放第一次人工回匯。") {
    state.reviewFile = null; state.firstReview = null; state.secondReviewFile = null; state.review = null; state.approved = false; state.erpDownloaded = false; state.batchId = "";
    resetReasonBatchPanel();
    elements.reviewFile.value = ""; elements.secondReviewFile.value = "";
    setFileInputEnabled(elements.reviewFile, elements.reviewFileLabel, false);
    setFileInputEnabled(elements.secondReviewFile, elements.secondReviewFileLabel, false);
    elements.reviewButton.disabled = true; elements.confirmReview.disabled = true; elements.submitApproval.disabled = true; elements.submitApproval.textContent = "全部沿用並送出待核准"; elements.approve.disabled = true;
    elements.retryNotification.disabled = true; elements.erp.disabled = true;
    elements.workflowSummary.replaceChildren();
    clearWorkflowErrors();
    setWorkflowStep(elements.workflowStepDownload, state.returnScope ? "done" : (state.analysis ? "active" : "waiting"), state.returnScope ? `已下載${state.activeWorkUnit?.label || `${state.returnScope.size}家供應商`}` : "先選擇一個分批審核單位並下載");
    setWorkflowStep(elements.workflowStepFirst, state.returnScope ? "active" : "locked", state.returnScope ? "已開放第一次人工回匯" : "下載本批Excel後開放");
    setWorkflowStep(elements.workflowStepSecond, "locked", "第一次覆核通過後開放");
    setWorkflowStep(elements.workflowStepApproval, "locked", "第一次覆核通過後開放");
    setWorkflowStatus(message);
  }
  function invalidateAnalysis() {
    state.restoredWorkflow = false; state.crossMonthVerified = false; state.crossMonthBudget = null;
    state.importProgress = null;
    state.pendingSummaryAction = null;
    state.transferDraft=null;state.transferSourceAnalysis=null;state.transferRestoredDraft=null;state.transferCorrection=null;state.transferDraftDirty=false;state.transferParentContext=null;state.transferPeriodGeneration=(state.transferPeriodGeneration || 0)+1;state.transferPeriodSyncing=false;state.transferPeriodError=false;
    state.analysis = null; state.baseAnalysis = null; state.parsedSources = null; state.workflowType = "system_recommendation"; state.consignmentSource = null; state.selectedSuppliers = new Set(); state.returnScope = null; state.purchaseStatusSummary = null; state.costSummary = null; state.monthEndWorkbook = null; state.monthEndReportBytes = null; state.monthEndSummary = null; state.draftId = ""; state.draftStage = ""; state.sharedDraftId = ""; state.sharedDraftRevision = 0; state.parentBatchId = ""; state.activeWorkUnit = null; state.selectedWorkUnitIds = new Set();
    renderCalculationMaster();
    elements.download.disabled = true; elements.resultPanel.hidden = true; elements.supplierFilterList.replaceChildren();
    elements.monthEndPanel.hidden = true; elements.monthEndSummary.replaceChildren(); elements.monthEndDownload.disabled = true; elements.monthEndConfirm.disabled = true; elements.monthEndRetryEmail.disabled = true;
    resetReviewWorkflow("請先產生建議，再於分批審核區勾選一個或多個單位並下載本批Excel；下載後才會開放第一次人工回匯。");
    renderBudget();
  }
  function updateSpecialWorkflowReady() {
    if (state.runtimeOutdated) {
      elements.newProductButton.disabled = true;
      elements.manualDraftButton.disabled = true;
      elements.postedOrderButton.disabled = true;
      return;
    }
    const hasBase = Boolean(state.baseAnalysis && state.parsedSources);
    elements.newProductButton.disabled = !state.config || !state.newProductFile || !!state.newProductBusy || !!state.newCalculationBusy || !!state.summaryActionBusy || !!state.parentPublishing || !!state.historyMode;
    get('#new-product-load-parent').disabled=!state.config||!!state.newProductBusy;
    elements.manualDraftButton.disabled = !(hasBase && state.manualDraftFiles.length);
    elements.postedOrderButton.disabled = !(state.postedOrderFiles.length && state.config?.permissions?.canApprove);
  }
  function bindFileInput(input, key, label, multiple = false, workbookKey = "") {
    input.addEventListener("change", () => {
      const files = [...input.files]; state[key] = multiple ? files : (files[0] || null);
      if (workbookKey) state[workbookKey] = null;
      if (key === "masterFile" && state.sourceMetadata) state.sourceMetadata = { ...state.sourceMetadata, master: null };
      label.textContent = fileLabel(files); invalidateAnalysis(); updateReadyState();
    });
  }
  function validateAutoMaster(workbook) {
    const inspection = core.inspectWorkbook(workbook, XLSX, "master").sheets[0];
    if (!inspection?.validation?.valid) throw new Error(`商品主檔缺少：${inspection?.validation?.missing?.join("、") || "必要欄位"}`);
    const requiredColumns = [["supplier", "供應商"], ["unitCost", "進貨價"], ["moq", "MOQ／最小配貨數"], ["productStatus", "貨品狀態"], ["discontinued", "已下架"]];
    const missingColumns = requiredColumns.filter(([field]) => inspection.mapping[field] == null).map(([, label]) => label);
    if (missingColumns.length) throw new Error(`最新商品主檔缺少必要欄位：${missingColumns.join("、")}`);
    const parsed = core.parseProductMasterWorkbook(workbook, XLSX);
    if (parsed.records.length !== parsed.bySku.size) throw new Error("最新商品主檔有重複ERP品號，已停止採用。");
    const hardInvalidCount = parsed.records.filter((row) => !row.supplier || !(row.unitCost > 0) || !(row.moq > 0)).length;
    const statusReviewCount = parsed.records.filter((row) => !row.productStatus).length;
    return { parsed, invalidCount: hardInvalidCount + statusReviewCount, hardInvalidCount, statusReviewCount };
  }
  async function loadLedger() {
    if (!state.config || !elements.month.value) return false;
    try {
      const response = await fetch(`/api/procurement/ledger?month=${encodeURIComponent(elements.month.value)}`, { headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(30000) });
      const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      state.ledger = result; elements.purchasedToDate.value = String(Number(result.totals.committedAmount || 0));
      elements.ledgerStatus.textContent = `台帳已同步：本月承諾認列${formatCurrency(result.totals.committedAmount)}；尚待到貨認列${formatCurrency(result.totals.pendingCommitmentAmount)}；待核准${formatCurrency(result.totals.pendingAmount)}；已核准未建ERP${formatCurrency(result.totals.approvedNotErpAmount)}；已建ERP未到貨${formatCurrency(result.totals.erpNotReceivedAmount)}；本月實際付款${formatCurrency(result.totals.currentMonthPayment)}（其中前月採購${formatCurrency(result.totals.priorMonthPurchasesPaidThisMonth)}）；尚未到貨付款${formatCurrency(result.totals.futureMonthPayments)}。`;
      elements.ledgerStatus.classList.remove("error");
      renderApprovalQueue();
      renderActiveLedger();
      renderGoogleAuthorizationStatus();
      renderErpReconciliations();
      renderResumeDrafts();
      renderBudget();
      renderWorkUnitDashboard();
      return true;
    } catch (error) {
      state.ledger = null; elements.ledgerStatus.textContent = `台帳同步失敗：${error.message}；為避免錯算，正式核准前請重新整理。`;
      elements.ledgerStatus.classList.add("error");
      renderGoogleAuthorizationStatus();
      return false;
    }
  }
  function applyHistoryMode() {
    const policy = globalThis.ProcurementWorkflowPeriod.continuation({month:elements.month.value,today:today(),stage:state.draftStage,restored:state.restoredWorkflow && state.crossMonthVerified && !state.workflowLoading});
    const historical = policy.historical, resume = policy.canResume;
    state.historyMode = historical;
    document.body.classList.toggle("cross-month-resume", resume);
    document.body.classList.toggle("history-readonly", historical);
    elements.historyModeBanner.hidden = !historical;
    elements.historyModeBanner.querySelector('strong').textContent = resume ? '跨月接續原採購批次' : '歷史查詢模式';
    elements.historyModeBanner.querySelector('span').textContent = resume ? `正在接續${elements.month.value}原批次；保留原建議與分析月份，未完成部分可回匯，舊月份目標及已核准／ERP數量不改。` : '舊月份規劃僅供查看；未完成批次請按接續操作，月底補做請到第6張獨立卡片。';
    [get(".stage-two"), elements.activityCard, get("#budget-details")].filter(Boolean).forEach(section => section.inert = historical);
    elements.resultPanel.inert = historical && !resume;
    // Keep resume/history navigation reachable even when no active batch has been restored.
    elements.workflowPanel.inert = false;
    get("#workflow-operations").inert = state.workflowLoading || historical && !resume;
    elements.orderDate.disabled = historical;
    const context=get('#cross-month-context');context.hidden=!state.workflowLoading && (!historical || !state.restoredWorkflow);
    context.textContent=resume ? `正在接續${elements.month.value}原批次。國內承諾依實際核准月；國外訂金依原下單日、餘款依到貨月。${state.crossMonthBudget?.message || '核准前將核對當月額度。'}` : '正在核對原批次與最新台帳；核對完成前不能回匯或送出。';
  }
  async function fetchContinuationJson(url) {
    const response=await fetch(url,{cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.timeout(30000)});
    const data=await response.json();if(!response.ok)throw new Error(data.error||`HTTP ${response.status}`);return data;
  }
  async function verifyCrossMonthContinuation(edit=false) {
    if(elements.month.value>=today().slice(0,7))return true;
    state.crossMonthVerified=false;applyHistoryMode();
    if(!state.restoredWorkflow || !state.analysis || !state.parentBatchId)throw new Error('請先接續原母／子批次；歷史瀏覽不能建立或改寫採購。');
    const parentId=state.parentBatchId, draftId=state.sharedDraftId, month=elements.month.value;
    const [parents,ledger]=await Promise.all([fetchContinuationJson('/api/procurement/collaboration-drafts?month='+(state.analysis?.meta?.newProductOrigin?.analysisMonth||month)),fetchContinuationJson('/api/procurement/ledger?month='+month)]);
    if(parentId!==state.parentBatchId || month!==elements.month.value)throw new Error('批次已切換，請重新操作。');
    const parent=parents.drafts.find(d=>d.id===parentId && d.stage==='analysis');
    if(!parent)throw new Error('原公司共用母批次無法核對或已移除；請確認原母批次，不要重建已處理品項。');
    const newer=parents.drafts.filter(d=>d.stage==='analysis' && d.checkpoint===parent.checkpoint).some(d=>String(parentCreatedAt(d))>String(parentCreatedAt(parent)));
    // Existing child batches remain valid even if a later planning run exists; old parents cannot create new children.
    if(newer && !state.activeWorkUnit)throw new Error('此母批次已被新版取代，只能查看；既有未完成子批次請從原子批次接續。');
    if(draftId && draftId!==parentId){
      const latest=await fetchSharedWorkflowDraft(draftId);
      if(Number(latest.revision)!==Number(state.sharedDraftRevision))throw new Error('共用子批次已更新；請重新接續最新版，原未存內容保留。');
      if(edit && ['pending_approval','approved','erp_created'].includes(latest.stage))throw new Error('本子批次已送核准或完成，不能再回匯改量；請依原狀態接續。');
    }
    const formal=ledger.batches?.find(b=>b.id===state.batchId);
    if(formal && (['revoked','received'].includes(formal.status) || edit && ['approved','erp_created','pending_approval'].includes(formal.status)))throw new Error('正式台帳已送核准、完成或撤銷；不能重新回匯改量。');
    state.crossMonthVerified=true;applyHistoryMode();return true;
  }
  async function workflowGate(edit=false) {
    if(state.workflowLoading){setWorkflowStatus("原批次仍在載入，請等待載入完成後再操作。", "warning");return false;}
    try {if(!await checkRuntimeVersion())return false;return await verifyCrossMonthContinuation(edit);}
    catch(error){setWorkflowStatus(error.message,'error');return false;}
  }
  async function refreshCrossMonthBudget() {
    if(!state.historyMode)return;
    const month=today().slice(0,7);
    const [p,l]=await Promise.all([fetchContinuationJson('/api/procurement/month-plan?month='+month),fetchContinuationJson('/api/procurement/ledger?month='+month)]);
    const remaining=p.plan?Number(p.plan.releasedBudgetAmount)-Number(l.totals.committedAmount||0):null;
    state.crossMonthBudget={month,remaining,amount:p.plan?.releasedBudgetAmount,message:p.plan?`${month}已釋放額度${formatCurrency(p.plan.releasedBudgetAmount)}，已認列${formatCurrency(l.totals.committedAmount)}，餘額${formatCurrency(remaining)}（僅當月承諾口徑）。`:`${month}尚未保存額度；請先由有權限同仁建立當月預估，原批次保留。`};
    applyHistoryMode();
    if(!p.plan)throw new Error(state.crossMonthBudget.message);
  }
  async function loadCrossMonthDrafts() {
    if(!state.config)return;
    const status=get('#cross-month-status'),list=get('#cross-month-list');status.textContent='正在核對跨月未完成批次…';
    try{
      const response=await fetchContinuationJson('/api/procurement/collaboration-drafts?month='+today().slice(0,7)+'&scope=cross-month');
      const expanded=!!list.querySelector('details[open]');
      state.crossMonthDrafts=response.drafts;list.replaceChildren();
      const parentIds=latestParentIds(response.drafts.filter(d=>d.stage==='analysis'));
      const drafts=response.drafts.filter(d=>d.stage!=='analysis'||parentIds.has(d.id)).sort((a,b)=>String(parentCreatedAt(b)).localeCompare(String(parentCreatedAt(a))) || String(b.updatedAt||'').localeCompare(String(a.updatedAt||'')) || String(a.id).localeCompare(String(b.id)));
      const more=document.createElement('details'),summary=document.createElement('summary');more.className='cross-month-more';more.open=expanded;summary.textContent=`查看其他${Math.max(0,drafts.length-2)}筆未完成批次（共${drafts.length}筆）`;more.append(summary);
      drafts.forEach((draft,index)=>{
        const box=document.createElement('article');box.className='resume-draft-item';const copy=document.createElement('div'),title=document.createElement('strong'),detail=document.createElement('p'),button=document.createElement('button');
        const known=state.sharedDrafts.find(row=>row.id===(draft.parentBatchId||draft.id));
        const identifiableParent=!draft.parentBatchId || draft.parentBatchId===draft.id || /^PLAN-\d{14}-/.test(draft.parentBatchId) || !!known;
        const parentDate=identifiableParent?taipeiDateTime(parentCreatedAt(known||draft)):'時間未記錄';
        title.textContent=`${draft.analysisMonth}・${draft.checkpoint==='month-start'?'月初採購':'月中採購'}・${draft.workUnitLabel||'原母批次'}`;
        const date=document.createElement('p');date.className='cross-month-origin';date.textContent=`母批次建立：${parentDate}（台北時間）`;
        const cutoff=draftDataAsOf(known)||draftDataAsOf(draft);
        detail.textContent=`${workflowStageLabel(draft.stage)}・第${draft.revision}版・資料截止${cutoff||'尚未讀取，接續後顯示'}；接續時重新核對，已完成品項不重算。`;copy.append(title,date,detail);
        button.type='button';button.className='primary-button';button.textContent='接續操作';button.setAttribute('aria-label',`接續操作：${title.textContent}，母批次建立${parentDate}`);button.addEventListener('click',async()=>{button.disabled=true;try{if(await checkRuntimeVersion())await openSharedWorkflowDraft(draft.id);}catch(e){status.textContent=e.message;}finally{button.disabled=false;}});box.append(copy,button);(index<2?list:more).append(box);
      });
      if(drafts.length>2)list.append(more);
      status.textContent=drafts.length?`共${drafts.length}筆跨月未完成批次，預設顯示最新${Math.min(2,drafts.length)}筆；其他可展開查看。已完成子批次不重新回匯。`:'目前沒有跨月未完成批次。';
      elements.resumeDraftCard.hidden=false;
    }catch(e){status.textContent='跨月清單讀取失敗：'+e.message;elements.resumeDraftCard.hidden=false;}
  }
  function historyErpReferences(row) {
    const references = [...new Set([...(Array.isArray(row?.erp_references) ? row.erp_references : []), row?.erp_reference].map((value) => String(value || "").trim()).filter(Boolean))];
    return references;
  }
  function historyItem(title, detail, row) {
    const item = document.createElement("article"); item.className = "history-item";
    const heading = document.createElement("strong"); heading.textContent = title;
    const references = historyErpReferences(row);
    const revoked = row?.status === "revoked";
    const erp = document.createElement("span"); erp.className = `history-erp ${references.length ? "has-reference" : revoked ? "is-neutral" : "is-pending"}`;
    erp.textContent = references.length ? `ERP：${references.join("、")}` : revoked ? "ERP：不適用（已撤銷）" : "ERP：待填ERP";
    const meta = document.createElement("small"); meta.textContent = detail;
    item.append(heading, erp, meta); return item;
  }
  function renderHistory() {
    const history = state.history;
    if (!history) return;
    const commitments = history.recognized?.commitments || [];
    const payments = history.recognized?.payments || [];
    const receipts = history.recognized?.receipts || [];
    const batches = history.snapshot?.batches || [];
    const currentBatchIds = new Set(batches.map((row) => row.id));
    const openOrders = (history.live?.openOrders || []).filter((row) => !currentBatchIds.has(row.id));
    const sum = (rows, field = "amount") => rows.reduce((total, row) => total + Number(row[field] || 0), 0);
    const plan = history.snapshot?.monthPlan;
    const pendingErpCount = batches.filter((row) => !historyErpReferences(row).length && row.status === "approved").length;
    const openCount = batches.filter((row) => ["approved", "erp_created"].includes(row.status)).length;
    const closedCount = batches.filter((row) => row.status === "received").length;
    const checkpointLabel = history.purchaseCheckpoint === "mid-month" ? "月中採購" : "月初採購";
    elements.historySummary.innerHTML = `
      <div><span>當月營業額快照</span><strong>${plan ? formatCurrency(plan.forecastRevenue || 0) : "尚無快照"}</strong><small>${plan ? "保存於本次使用時點" : "此時點尚未儲存"}</small></div>
      <div><span>當月承諾認列</span><strong>${formatCurrency(sum(commitments))}</strong><small>國內100%；國外訂金30%＋實際到貨70%</small></div>
      <div><span>當月實際付款</span><strong>${formatCurrency(sum(payments))}</strong><small>${receipts.length}筆到貨異動</small></div>
      <div><span>該時點採購批次</span><strong>${formatNumber(batches.length)}筆</strong><small>${formatCurrency(sum(batches.filter((row) => row.status !== "revoked"), "approved_amount"))}（不含已撤銷）</small></div>`;
    const batchNodes = batches.map((row) => historyItem(`${row.id}・${statusLabel(row.status)}`, `${(row.supplier_summary || []).join("、") || "未提供供應商"}・核准${formatCurrency(row.approved_amount)}・${(row.items || []).length}項`, row));
    elements.historyBatches.replaceChildren(...(batchNodes.length ? batchNodes : [Object.assign(document.createElement("p"), { className: "history-empty", textContent: `此月份尚無${checkpointLabel}採購單。` })]));
    const openNodes = openOrders.map((row) => historyItem(`${row.id}・${statusLabel(row.status)}`, `${(row.supplier_summary || []).join("、") || "未提供供應商"}・未認列承諾${formatCurrency(row.pending_commitment_amount)}・更新${String(row.updated_at || "").replace("T", " ").slice(0, 19)}`, row));
    elements.historyOpenOrders.replaceChildren(...(openNodes.length ? openNodes : [Object.assign(document.createElement("p"), { className: "history-empty", textContent: "沒有其他時點仍待填ERP或尚未到貨的採購單。" })]));
    elements.historyStatus.textContent = `${history.month}・${checkpointLabel}${batches.length}筆：待填ERP ${pendingErpCount}筆・未結案 ${openCount}筆・已結案 ${closedCount}筆；其他時點未結案 ${openOrders.length}筆。`;
  }
  async function loadHistory() {
    if (!state.config || !elements.month.value) return;
    applyHistoryMode();
    try {
      const response = await fetch(`/api/procurement/history?month=${encodeURIComponent(elements.month.value)}&checkpoint=${encodeURIComponent(elements.checkpoint.value)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
      const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      state.history = result; renderHistory();
    } catch (error) {
      state.history = null;
      elements.historyStatus.textContent = `歷史資料讀取失敗：${error.message}`;
      elements.historySummary.replaceChildren(); elements.historyBatches.replaceChildren(); elements.historyOpenOrders.replaceChildren();
    }
  }
  function renderApprovalQueue() {
    const pending = (state.ledger?.batches || []).filter((row) => row.status === "pending_approval");
    if (!pending.length) {
      const row = document.createElement("tr"); const cell = document.createElement("td"); cell.colSpan = 6; cell.textContent = "目前沒有待核准批次。"; row.appendChild(cell); elements.approvalQueueRows.replaceChildren(row); return;
    }
    const fragment = document.createDocumentFragment();
    pending.forEach((item) => {
      const row = document.createElement("tr");
      appendCell(row, item.id); appendCell(row, (item.supplier_summary || []).join("、") || "未提供"); appendCell(row, item.created_by || "");
      appendCell(row, String(item.created_at || "").replace("T", " ").slice(0, 19)); appendCell(row, formatCurrency(item.approved_amount));
      const action = document.createElement("td");
      if (state.config?.permissions?.canApprove) {
        const button = document.createElement("button"); button.type = "button"; button.className = "secondary-button queue-approve"; button.textContent = "核准並寄摘要";
        button.addEventListener("click", () => approveQueuedBatch(item.id, button)); action.appendChild(button);
      } else action.textContent = "待核准";
      row.appendChild(action); fragment.appendChild(row);
    });
    elements.approvalQueueRows.replaceChildren(fragment);
  }
  function statusLabel(status) {
    return ({ pending_approval: "待核准", approved: "已核准", erp_created: "ERP已建立／未到貨", received: "已到貨", revoked: "已撤銷" })[status] || status;
  }
  function workflowLabel(type) {
    return ({ system_recommendation: "一般採購", new_product: "新品首批", manual_draft: "臨時追加", manual_posted: "補登已採購", customer_custom: "客製採購" })[type] || "一般採購";
  }
  function appendLedgerClosureSummary(cell, item) {
    const summary = item.closure_summary || {};
    const details = document.createElement("details"); details.className = "ledger-closure-summary";
    const trigger = document.createElement("summary"); trigger.textContent = "查看ERP閉環摘要"; details.appendChild(trigger);
    if (!summary.hasItemBaseline) {
      const empty = document.createElement("p"); empty.textContent = "此舊批次尚無逐品項閉環基準；回填ERP單號或補回原核准報表後才會顯示收貨數量。"; details.appendChild(empty);
      cell.appendChild(details); return;
    }
    const waitingForErp = item.status === "approved";
    const values = [
      ["原核准金額", formatCurrencyPrecise(summary.originalApprovedAmount)],
      ["ERP／調整後金額", formatCurrencyPrecise(summary.currentCommittedAmount)],
      ["承諾差額", formatCurrencyPrecise(summary.amountDelta)],
      ["ERP訂購量", waitingForErp ? "尚未回填ERP" : `${formatNumber(summary.erpOrderedQuantity)}件`],
      ["累計實收", waitingForErp ? "尚未比對" : `${formatNumber(summary.receivedQuantity)}件`],
      ["剩餘未到", waitingForErp ? "尚未比對" : `${formatNumber(summary.remainingQuantity)}件`]
    ];
    const grid = document.createElement("dl"); grid.className = "ledger-closure-grid";
    values.forEach(([label, value]) => {
      const term = document.createElement("dt"); term.textContent = label;
      const description = document.createElement("dd"); description.textContent = value;
      grid.append(term, description);
    });
    details.appendChild(grid); cell.appendChild(details);
  }
  function renderActiveLedger() {
    const active = (state.ledger?.batches || []).filter((row) => ["approved", "erp_created", "received"].includes(row.status));
    if (!active.length) {
      const row = document.createElement("tr"); const cell = document.createElement("td"); cell.colSpan = 8; cell.textContent = "本月目前沒有已承諾批次。"; row.appendChild(cell); elements.activeLedgerRows.replaceChildren(row); return;
    }
    const fragment = document.createDocumentFragment();
    active.forEach((item) => {
      const row = document.createElement("tr");
      appendCell(row, item.id); appendCell(row, workflowLabel(item.workflow_type));
      const erpCell = document.createElement("td");
      if (item.status === "approved" && state.config?.permissions?.canApprove && !["manual_posted", "customer_custom"].includes(item.workflow_type)) {
        const documents = item.erp_documents || (item.supplier_summary || []).map((supplier) => ({ supplier, status: "pending" }));
        documents.forEach((erpDocument) => {
          const entry = document.createElement("div"); entry.className = "ledger-erp-entry";
          const title = document.createElement("strong"); title.textContent = erpDocument.supplier;
          if (erpDocument.status === "erp_created") {
            const done = document.createElement("small"); done.textContent = `已回填：${erpDocument.erp_reference}`; entry.append(title, done); erpCell.appendChild(entry); return;
          }
          const download = document.createElement("button"); download.type = "button"; download.className = "table-action"; download.textContent = "下載此供應商ERP檔";
          download.addEventListener("click", () => downloadLedgerErpSupplier(item, erpDocument.supplier, download));
          const input = document.createElement("input"); input.type = "text"; input.maxLength = 120; input.placeholder = "輸入ERP採購單號"; input.setAttribute("aria-label", `${item.id} ${erpDocument.supplier} ERP採購單號`);
          const confirm = document.createElement("button"); confirm.type = "button"; confirm.className = "secondary-button"; confirm.textContent = "確認此供應商ERP已開立"; confirm.disabled = true;
          input.addEventListener("input", () => { confirm.disabled = !input.value.trim(); });
          confirm.addEventListener("click", () => confirmLedgerErpCreated(item, erpDocument.supplier, input, confirm));
          const hint = document.createElement("small"); hint.textContent = "各供應商分別下載、分別回填；全部完成後母批次才結案。";
          entry.append(title, download, input, confirm, hint); erpCell.appendChild(entry);
        });
      } else {
        const reference = document.createElement("strong"); reference.textContent = item.erp_reference || "—"; erpCell.appendChild(reference);
        if (item.erp_reference && item.erp_created_at) {
          const meta = document.createElement("small"); meta.textContent = `由${item.erp_created_by || "核准者"}・${String(item.erp_created_at).replace("T", " ").slice(0, 19)}`; meta.style.display = "block"; erpCell.appendChild(meta);
        }
      }
      row.appendChild(erpCell);
      appendCell(row, (item.supplier_summary || []).join("、") || "未提供"); appendCell(row, statusLabel(item.status));
      const amountCell = document.createElement("td");
      const amount = document.createElement("strong"); amount.textContent = formatCurrency(item.approved_amount); amountCell.appendChild(amount);
      appendLedgerClosureSummary(amountCell, item); row.appendChild(amountCell);
      appendCell(row, `v${item.revision}`);
      const action = document.createElement("td"); action.className = "ledger-action-stack";
      if ((item.supplier_summary || []).some(globalThis.PuyoumaOrder.isPuyouma)) {
        const supplierExport = document.createElement("button"); supplierExport.type = "button"; supplierExport.className = "secondary-button"; supplierExport.textContent = "匯出普優瑪採購單";
        supplierExport.addEventListener("click", () => puyoumaOrderExport.open(item, supplierExport));
        action.appendChild(supplierExport);
      }
      if (state.config?.role === "admin" && item.status !== "received") {
        const correctButton = document.createElement("button"); correctButton.type = "button"; correctButton.className = "table-action"; correctButton.textContent = "更正金額";
        correctButton.addEventListener("click", () => correctLedgerBatch(item, correctButton));
        const revokeButton = document.createElement("button"); revokeButton.type = "button"; revokeButton.className = "table-action"; revokeButton.textContent = "撤銷";
        revokeButton.addEventListener("click", () => revokeLedgerBatch(item, revokeButton));
        action.append(correctButton, revokeButton);
      }
      const notificationStatus = String(item.notification_status || "");
      const notificationState = document.createElement("div"); notificationState.className = "notification-state"; notificationState.dataset.status = notificationStatus || "none";
      const notificationTitle = document.createElement("strong");
      const notificationDetail = document.createElement("small");
      if (notificationStatus === "sent") {
        notificationTitle.textContent = "摘要已寄送";
        notificationDetail.textContent = `${item.notification_recipient || "未記錄收件人"}・${item.notification_sent_at ? String(item.notification_sent_at).replace("T", " ").slice(0, 19) : "寄送紀錄已完成"}`;
      } else if (notificationStatus === "failed") {
        notificationTitle.textContent = "摘要寄送失敗";
        notificationDetail.textContent = `${item.notification_error_summary || "請完成Google授權後重送"}${item.notification_last_attempt_at ? `・最後嘗試${String(item.notification_last_attempt_at).replace("T", " ").slice(0, 19)}` : ""}${Number(item.notification_retry_count || 0) ? `・共${Number(item.notification_retry_count)}次` : ""}`;
      } else if (notificationStatus === "pending") {
        notificationTitle.textContent = "摘要待寄送";
        notificationDetail.textContent = `${item.notification_recipient || "收件人待確認"}・尚未完成Gmail寄送`;
      } else {
        notificationTitle.textContent = "無摘要通知";
        notificationDetail.textContent = "歷史匯入或本事件不需寄送";
      }
      notificationState.append(notificationTitle, notificationDetail); action.appendChild(notificationState);
      if (state.config?.permissions?.canApprove && ["pending", "failed"].includes(notificationStatus)) {
        const notifyButton = document.createElement("button"); notifyButton.type = "button"; notifyButton.className = "table-action"; notifyButton.textContent = "重送摘要";
        notifyButton.addEventListener("click", () => retryLedgerNotification(item.id, notifyButton));
        action.appendChild(notifyButton);
      }
      if (!action.childNodes.length) action.textContent = item.status === "received" ? "已由收貨結案" : "僅最高權限可更正／撤銷";
      row.appendChild(action); fragment.appendChild(row);
    });
    elements.activeLedgerRows.replaceChildren(fragment);
  }
  function draftReviewForBatch(item) {
    if (state.batchId === item.id && state.review) return state.review;
    return state.workflowDrafts.find((draft) => draft.batchId === item.id && draft.review)?.review || null;
  }
  function downloadLedgerErpSupplier(item, supplier, button) {
    const review = draftReviewForBatch(item);
    if (!review) { setWorkflowStatus(`找不到批次${item.id}的逐品項草稿；請先從公司共用協作區開啟該批次。`, "error"); return; }
    button.disabled = true;
    try {
      const safeSupplier = supplier.replace(/[\\/:*?"<>|]/g, "-").slice(0, 45);
      XLSX.writeFile(core.buildErpPurchaseWorkbook(review, XLSX, { approved: true, batchId: item.id, supplier }), `${item.id}_${safeSupplier}_ERP正式採購單.xlsx`, { compression: true });
      setWorkflowStatus(`已下載${supplier}的ERP採購檔；匯入ERP後請在同一列回填單號。`, "success");
    } catch (error) { setWorkflowStatus(`ERP檔下載失敗（${supplier}）：${error.message}`, "error"); }
    finally { button.disabled = false; }
  }
  async function confirmLedgerErpCreated(item, supplier, input, button) {
    const erpReference = input.value.trim();
    if (!erpReference) return;
    button.disabled = true; input.disabled = true;
    try {
      const review = draftReviewForBatch(item);
      if (!review && !item.closure_summary?.hasItemBaseline) {
        throw new Error(`${supplier}的集中台帳與目前瀏覽器都沒有核准逐品項明細；請先從公司共用協作區開啟該批次。`);
      }
      const approvedItems = (review?.rows || []).filter((row) => Number(row.finalQty || 0) > 0 && row.supplier === supplier).map((row) => ({
        sku: row.sku, name: row.name || "", supplier: row.supplier || "", quantity: Number(row.finalQty || 0),
        unitCost: Number(row.unitCost || 0), amount: Number(row.finalQty || 0) * Number(row.unitCost || 0)
      }));
      await postJson(`/api/procurement/batches/${encodeURIComponent(item.id)}/erp-created`, {
        supplier, erpReference, approvedItems, idempotencyKey: `${item.id}:erp:${supplier}:${erpReference}`
      });
      if (item.id === state.batchId) {
        const refreshed = await fetch(`/api/procurement/ledger?month=${encodeURIComponent(elements.month.value)}`, { headers: { Accept: "application/json" }, cache: "no-store" }).then((response) => response.json());
        const latest = refreshed.batches?.find((batch) => batch.id === item.id);
        if (latest?.status === "erp_created") await persistWorkflowDraft("erp_created");
      }
      await loadLedger();
      setWorkflowStatus(`${supplier}已使用集中台帳核准明細連結ERP採購單${erpReference}；全部供應商完成後，批次會自動結案並移出未完成協作區。`, "success");
    } catch (error) {
      button.disabled = false; input.disabled = false;
      setWorkflowStatus(`ERP單號回填失敗（已承諾批次${item.id}）：${error.message}`, "error");
    }
  }
  function reconciliationTypeLabel(type) {
    return ({ added: "ERP新增品項", removed: "ERP少了品項", quantity: "數量不同", price: "價格不同" })[type] || "內容不同";
  }
  function renderErpReconciliations() {
    const records = state.ledger?.reconciliations || [];
    elements.erpReconciliationPanel.hidden = records.length === 0;
    if (!records.length) { elements.erpReconciliationList.replaceChildren(); return; }
    const fragment = document.createDocumentFragment();
    records.forEach((record) => {
      const card = document.createElement("article"); card.className = "erp-reconciliation-card";
      const heading = document.createElement("h5"); heading.textContent = `${record.erp_reference}・${(record.supplier_summary || []).join("、") || "未提供供應商"}`;
      const summary = document.createElement("p"); summary.textContent = `原承諾${formatCurrencyPrecise(record.amount_before)}，ERP目前${formatCurrencyPrecise(record.amount_after)}，差額${formatCurrencyPrecise(record.amount_delta)}；共${record.difference_count}項需確認。`;
      const items = document.createElement("ul"); items.className = "erp-difference-items";
      items.setAttribute("aria-label", `ERP差異明細・${record.erp_reference}`);
      (record.items || []).forEach((item) => {
        const entry = document.createElement("li"); entry.className = "erp-difference-item";
        const identity = document.createElement("div"); identity.className = "erp-difference-identity";
        const product = document.createElement("div"); product.className = "erp-difference-product";
        const sku = document.createElement("span"); sku.className = "erp-difference-sku"; sku.textContent = `ERP品號 ${item.sku}`;
        const name = document.createElement("strong"); name.textContent = item.name || "未提供品名";
        const type = document.createElement("span"); type.className = "erp-difference-type"; type.textContent = reconciliationTypeLabel(item.difference_type);
        product.append(sku, name); identity.append(product, type);
        const values = document.createElement("dl"); values.className = "erp-difference-values";
        [
          ["核准數量", formatNumber(item.approved_quantity)], ["ERP數量", formatNumber(item.erp_quantity)],
          ["原單價", formatCurrencyPrecise(item.unit_cost_before)], ["ERP單價", formatCurrencyPrecise(item.unit_cost_after)],
          ["金額差異", formatCurrencyPrecise(item.amount_delta)]
        ].forEach(([label, value]) => {
          const metric = document.createElement("div");
          const term = document.createElement("dt"); term.textContent = label;
          const amount = document.createElement("dd"); amount.textContent = value;
          metric.append(term, amount); values.appendChild(metric);
        });
        entry.append(identity, values); items.appendChild(entry);
      });
      const actions = document.createElement("div"); actions.className = "erp-reconciliation-actions";
      const label = document.createElement("label"); label.textContent = "差異原因";
      const reason = document.createElement("textarea"); reason.rows = 2; reason.maxLength = 500; reason.placeholder = "例如：臨時追加贈品抱枕套，已向主管確認"; label.appendChild(reason);
      const confirm = document.createElement("button"); confirm.type = "button"; confirm.className = "primary-button"; confirm.textContent = "確認並更新台帳"; confirm.disabled = !state.config?.permissions?.canApprove;
      const sourceError = document.createElement("button"); sourceError.type = "button"; sourceError.className = "secondary-button"; sourceError.textContent = "標記ERP資料有誤"; sourceError.disabled = !state.config?.permissions?.canApprove;
      const status = document.createElement("p"); status.className = "erp-reconciliation-status main-status"; status.setAttribute("role", "status");
      confirm.addEventListener("click", () => resolveErpReconciliation(record, reason, confirm, status, "confirm"));
      sourceError.addEventListener("click", () => resolveErpReconciliation(record, reason, sourceError, status, "source-error"));
      actions.append(label, confirm, sourceError, status); card.append(heading, summary, items, actions); fragment.appendChild(card);
    });
    elements.erpReconciliationList.replaceChildren(fragment);
  }
  async function resolveErpReconciliation(record, reasonInput, button, status, action) {
    const reason = reasonInput.value.trim();
    if (!reason) { status.textContent = "請先填寫差異原因。"; status.className = "erp-reconciliation-status main-status error"; return; }
    button.disabled = true; status.textContent = action === "confirm" ? "正在更新原批次台帳…" : "正在標記本次ERP來源資料…";
    try {
      await postJson(`/api/procurement/erp-reconciliations/${record.id}/${action}`, { reason });
      if (action === "confirm") await sendPendingNotification(record.batch_id).catch(() => false);
      await loadLedger();
      setWorkflowStatus(action === "confirm" ? `${record.erp_reference}差異已確認並更新原批次台帳。` : `${record.erp_reference}已標記為ERP來源資料有誤；台帳未變更。`, "success");
    } catch (error) { button.disabled = false; status.textContent = `ERP差異處理失敗（${record.erp_reference}）：${error.message}`; status.className = "erp-reconciliation-status main-status error"; }
  }
  async function sendPendingNotification(batchId) {
    const token = googleSources.token();
    if (!token) return false;
    await postJson(`/api/procurement/batches/${encodeURIComponent(batchId)}/notify`, {}, { "X-Google-Access-Token": token });
    return true;
  }
  function clearSummaryAuthorization() {
    googleSources.clearAuthorization();
    state.googleAuthorized = false;
    elements.googleConnect.disabled = false;
    elements.autoSource.disabled = true;
    renderGoogleAuthorizationStatus();
  }
  function requestSummaryAuthorization(message, action = null) {
    state.pendingSummaryAction = action;
    elements.summaryAuth.hidden = false;
    elements.summaryAuthMessage.textContent = message;
    elements.summaryAuthConnect.textContent = action ? "重新授權並接續完成" : "完成公司 Google 授權";
    if (action) { elements.summaryAuth.scrollIntoView({ block: "center" }); elements.summaryAuthConnect.focus({ preventScroll: true }); }
  }
  async function checkSummaryAuthorization(action = null) {
    try {
      if (!googleSources.canSendSummary()) throw Object.assign(new Error("Google 授權未完成、已到期或未允許寄送摘要。"), { status: 401 });
      const identity = await googleSources.verifyCompanyIdentity();
      if (identity.email !== state.config.email) throw Object.assign(new Error("請使用目前公司登入的相同帳號授權。"), { status: 403 });
      state.googleAuthorized = true;
      renderGoogleAuthorizationStatus();
      elements.summaryAuth.hidden = true;
      return true;
    } catch (error) {
      if ([401, 403].includes(Number(error.status)) || !googleSources.token()) clearSummaryAuthorization();
      requestSummaryAuthorization(`${error.message} 回匯結果已保留；${action ? "請補登入授權，成功後會接續剛才的操作並寄送摘要。" : "請補登入授權。正式核准前不寄信。"}`, action);
      return false;
    }
  }
  function currentSummaryAction(run) {
    const batchId = state.batchId;
    const review = state.review;
    return { run, isCurrent: () => state.batchId === batchId && state.review === review };
  }
  function handleSummarySendFailure(error, action) {
    if (![401, 403].includes(Number(error.status))) return;
    clearSummaryAuthorization();
    requestSummaryAuthorization("採購核准與台帳已完成；寄送時授權失效。請補登入授權，成功後只接續寄送摘要，不會重新核准。", action);
  }
  async function retryLedgerNotification(batchId, button) {
    if (state.summaryActionBusy) return;
    state.summaryActionBusy = true; button.disabled = true;
    const action = { run: () => retryLedgerNotification(batchId, button), isCurrent: () => true };
    try {
      if (!await checkRuntimeVersion() || !await checkSummaryAuthorization(action)) return;
      const result = await postJson(`/api/procurement/batches/${encodeURIComponent(batchId)}/notify`, {}, { "X-Google-Access-Token": googleSources.token() });
      setWorkflowStatus(result.status === "sent" ? `批次${batchId}摘要已寄送。` : `批次${batchId}目前沒有待寄摘要。`, "success");
      await loadLedger();
    } catch (error) {
      handleSummarySendFailure(error, action);
      await loadLedger().catch(() => false);
      setWorkflowStatus(`摘要重送失敗：${error.message}`, "error");
    } finally { state.summaryActionBusy = false; button.disabled = false; }
  }
  async function revokeLedgerBatch(item, button) {
    const reason = globalThis.prompt(`請輸入撤銷批次${item.id}的原因（撤銷後會沖回${formatCurrency(item.approved_amount)}）：`, "");
    if (!reason?.trim()) return;
    button.disabled = true;
    try {
      await postJson(`/api/procurement/batches/${encodeURIComponent(item.id)}/revoke`, { reason: reason.trim(), idempotencyKey: `${item.id}:revoke:${item.revision}` });
      const sent = await sendPendingNotification(item.id).catch(() => false);
      await loadLedger();
      setWorkflowStatus(`批次${item.id}已撤銷並沖回額度；摘要${sent ? "已寄送" : "待Google授權後重送"}。`, sent ? "success" : "error");
    } catch (error) { button.disabled = false; setWorkflowStatus(`撤銷失敗：${error.message}`, "error"); }
  }
  function scaledPaymentValues(item, approvedAmount) {
    const original = Number(item.approved_amount || 0);
    const schedule = Array.isArray(item.payment_schedule) ? item.payment_schedule.map((row) => ({ ...row })) : [];
    if (schedule.length && original > 0) {
      let allocated = 0;
      schedule.forEach((entry, index) => {
        const amount = index === schedule.length - 1 ? approvedAmount - allocated : Math.round(Number(entry.amount || 0) / original * approvedAmount * 100) / 100;
        entry.amount = amount; allocated += amount;
      });
      const current = schedule.filter((row) => row.month === elements.month.value).reduce((sum, row) => sum + Number(row.amount || 0), 0);
      return { schedule, current, future: approvedAmount - current };
    }
    const currentRatio = original > 0 ? Number(item.payment_current_month || 0) / original : 1;
    const current = Math.round(approvedAmount * currentRatio * 100) / 100;
    return { schedule, current, future: approvedAmount - current };
  }
  async function correctLedgerBatch(item, button) {
    const amountText = globalThis.prompt(`批次${item.id}目前承諾${formatCurrency(item.approved_amount)}。請輸入更正後承諾金額：`, String(item.approved_amount));
    if (amountText == null) return;
    const approvedAmount = Number(amountText.replace(/,/g, ""));
    if (!Number.isFinite(approvedAmount) || approvedAmount < 0) { setWorkflowStatus("更正金額必須是0或正數。", "error"); return; }
    const reason = globalThis.prompt("請輸入本次更正原因：", "");
    if (!reason?.trim()) return;
    const payment = scaledPaymentValues(item, approvedAmount);
    button.disabled = true;
    try {
      await postJson(`/api/procurement/batches/${encodeURIComponent(item.id)}/correct`, {
        expectedRevision: Number(item.revision), suggestedAmount: Number(item.suggested_amount || 0), manualAmount: approvedAmount + Number(item.blocked_amount || 0),
        blockedAmount: Number(item.blocked_amount || 0), approvedAmount, adjustmentAmount: approvedAmount - Number(item.suggested_amount || 0),
        paymentCurrentMonth: payment.current, paymentFutureMonths: payment.future, paymentSchedule: payment.schedule,
        reason: reason.trim(), idempotencyKey: `${item.id}:correct:${item.revision}:${approvedAmount}`
      });
      const sent = await sendPendingNotification(item.id).catch(() => false);
      await loadLedger();
      setWorkflowStatus(`批次${item.id}已更正為${formatCurrency(approvedAmount)}；摘要${sent ? "已寄送" : "待Google授權後重送"}。`, sent ? "success" : "error");
    } catch (error) { button.disabled = false; setWorkflowStatus(`更正失敗：${error.message}`, "error"); }
  }
  async function approveQueuedBatch(batchId, button) {
    if (state.summaryActionBusy) return;
    state.summaryActionBusy = true; button.disabled = true;
    let approved = false;
    try {
      if (!await checkRuntimeVersion() || !await checkSummaryAuthorization({ run: () => approveQueuedBatch(batchId, button), isCurrent: () => true })) return;
      await loadLedger();
      const queuedBatch = state.ledger?.batches?.find(item => item.id === batchId);
      if (!queuedBatch || queuedBatch.status !== "pending_approval") throw new Error("待核准批次狀態無法確認，請重新整理清單。");
      if (/寄庫資料未取得\d+項/.test(String(queuedBatch.warning_summary || "")) && !globalThis.confirm(`批次${batchId}：${queuedBatch.warning_summary}\n數量不代表已確認寄庫現貨。總部是否已確認供貨並繼續核准？`)) {
        setWorkflowStatus("已取消核准；請先確認寄庫供貨，原待核准批次保留。", "warning");
        return;
      }
      setWorkflowStatus(`正在核准批次${batchId}…`);
      await postJson(`/api/procurement/batches/${encodeURIComponent(batchId)}/approve`, { idempotencyKey: `${batchId}:approve` });
      approved = true;
      const noticeResult=await postJson(`/api/procurement/batches/${encodeURIComponent(batchId)}/notify`, {}, { "X-Google-Access-Token": googleSources.token() });
      setWorkflowStatus(`批次${batchId}已核准，摘要已寄送給siang01。${noticeResult?.newProductNotifications?.total?`新品首配門市通知已寄${noticeResult.newProductNotifications.sent}封。`:""}`, "success");
    } catch (error) {
      if (approved) handleSummarySendFailure(error, { run: () => retryLedgerNotification(batchId, button), isCurrent: () => true });
      setWorkflowStatus(`${approved ? "核准與台帳已完成；摘要待重送" : "核准失敗"}：${error.message}`, "error");
    } finally { state.summaryActionBusy = false; button.disabled = false; await loadLedger().catch(() => false); }
  }

  async function loadProcurementRules() {
    const response = await fetch("/api/procurement/rules", { headers: { Accept: "application/json" }, cache: "no-store" });
    const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if (!result.rules || !Number.isSafeInteger(result.version) || result.version < 1) throw new Error("公司採購規則回應不完整，請重新確認公司登入。");
    state.procurementRules = result.rules; state.procurementRulesVersion = result.version;
  }
  function previousMonthValue(value) {
    const match = /^(\d{4})-(\d{2})$/.exec(String(value || ""));
    if (!match) return "";
    let year = Number(match[1]);
    let month = Number(match[2]) - 1;
    if (month === 0) { year -= 1; month = 12; }
    return `${year}-${String(month).padStart(2, "0")}`;
  }
  let forecastStore;
  const forecastWriterId = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random()}`;
  function localForecastStore() { return forecastStore ||= globalThis.ProcurementForecastDraft.createStore({ storage: localStorage, writerId: forecastWriterId }); }
  function captureForecastInputs() {
    return { revenueChannels: state.revenueChannels.map(row=>({...row})), forecastCostRate: state.forecastCostRate,
      ...Object.fromEntries(['forecastRevenue','forecastCost','targetEndingCost','openingCost','supplierReturns','releasedBudget'].map(key=>[key,String(elements[key].value)])), sourceNote:elements.budgetSourceNote.value };
  }
  function forecastTime(value) { return value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('zh-TW',{timeZone:'Asia/Taipei',hour12:false})+'（台北）' : '時間未記錄'; }
  function preserveForecastInputs() {
    if(!state.budgetDirty||!state.config?.permissions?.canManageBudget||!state.budgetEditingMonth)return;
    try { state.forecastDraftRecord=localForecastStore().write(state.config.email,state.budgetEditingMonth,captureForecastInputs(),state.monthPlan?.analysisMonth===state.budgetEditingMonth?state.monthPlan.updatedAt:'');state.forecastStorageError=''; }
    catch(error){state.forecastStorageError=`本機暫存失敗：${error.message}。請勿關閉頁面，先儲存至公司或另行保留輸入。`;}
  }
  function renderForecastGuard() {
    const saveState=get('#forecast-save-state'); if(!saveState)return;
    const editable=state.config?.permissions?.canManageBudget===true,month=elements.month.value,plan=state.monthPlan?.analysisMonth===month?state.monthPlan:null;
    saveState.textContent=state.forecastSaving?'正在儲存至公司，請等候結果…':state.budgetDirty?'尚未儲存至公司':state.budgetLoadedMonth!==month?'尚未完成公司預估讀取':plan?'已儲存至公司':'本月尚無公司已儲存預估';
    get('#forecast-last-saved').textContent=plan?`公司共用最後成功儲存：${forecastTime(plan.updatedAt)}・帳號：${plan.updatedBy||'未記錄'}。`:state.budgetLoadedMonth===month?'公司共用最後成功儲存：本月尚無紀錄。':'公司共用最後成功儲存：尚未確認，請完成讀取；不能視為沒有資料。';
    const record=state.forecastDraftRecord?.month===month?state.forecastDraftRecord:null;
    get('#forecast-local-state').textContent=state.forecastStorageError||(record&&state.budgetDirty?`未儲存輸入已暫存於本機：${forecastTime(record.updatedAt)}・${record.email}。僅限這台電腦的這個瀏覽器，不是公司已儲存資料。`:'本機暫存只留在這台電腦、這個瀏覽器，依帳號及月份區分；不是公司已儲存資料。');
    if(state.forecastSwitchNotice)get('#forecast-local-state').textContent+=' '+state.forecastSwitchNotice;
    let candidates=[];try{if(editable){const found=localForecastStore().list(state.config.email,month);candidates=found.records.filter(r=>!(state.budgetDirty&&(r.key===record?.key||r.key===state.forecastRestoredRecord?.key)));if(found.invalidCount)get('#forecast-local-state').textContent+=` 另有${found.invalidCount}份暫存格式無法驗證，未自動採用或刪除。`;}}catch(error){get('#forecast-local-state').textContent+=` 本機暫存無法讀取：${error.message}`;}
    state.forecastRecovery=candidates[0]||null;get('#forecast-recovery').hidden=!state.forecastRecovery;
    const candidate=state.forecastRecovery;
    if(candidate){
      get('#forecast-recovery-info').textContent=`找到${candidates.length}份${month}本機暫存；將恢復最近一份：${forecastTime(candidate.updatedAt)}・${candidate.email}。${candidate.baseUpdatedAt!==(plan?.updatedAt||'')?'公司版本已變更，請先比對差異。':''}恢復只填回本頁，仍須另按儲存至公司。`;
      const table=document.createElement('table'),head=document.createElement('tr');for(const label of ['公司／通路','本機暫存','公司已儲存']){const th=document.createElement('th');th.textContent=label;head.append(th);}table.append(head);
      const cloud=plan?.revenueChannels||[],local=candidate.values.revenueChannels,key=r=>r.company+'／'+r.channel;
      for(const row of [...local,...cloud.filter(r=>!local.some(x=>key(x)===key(r)))]){const tr=document.createElement('tr'),l=local.find(x=>key(x)===key(row)),c=cloud.find(x=>key(x)===key(row));for(const value of [key(row),!l?'無此列':l.amount===null?'未填':formatCurrency(l.amount),!c?'無此列':c.amount===null?'未填':formatCurrency(c.amount)]){const td=document.createElement('td');td.textContent=value;tr.append(td);}table.append(tr);}
      const comparisonFields=[['寬承預估營收','forecastRevenue','forecastRevenue'],['整月預估成本耗用','forecastCost','forecastCostOutflow'],['目標期末庫存成本','targetEndingCost','targetEndingInventoryCost'],['期初庫存成本','openingCost','openingInventoryCost'],['預計供應商退貨','supplierReturns','expectedSupplierReturns'],['已釋放額度','releasedBudget','releasedBudgetAmount'],['來源註記','sourceNote','sourceNote']];
      for(const [label,localKey,cloudKey] of comparisonFields){const tr=document.createElement('tr');for(const value of [label,candidate.values[localKey]||'未填',plan?.[cloudKey]??'無紀錄']){const td=document.createElement('td');td.textContent=String(value);tr.append(td);}table.append(tr);}
      get('#forecast-recovery-comparison').replaceChildren(table);
    }
    for(const id of ['forecast-restore','forecast-discard'])get('#'+id).disabled=!editable||state.historyMode||state.budgetLoadedMonth!==month||!!state.forecastSaving||!!state.forecastLoading;
    get('#forecast-reload').disabled=!state.config||!!state.forecastSaving||!!state.forecastLoading;
    const inputsDisabled=!editable||state.historyMode||state.budgetLoadedMonth!==month||!!state.forecastLoading;
    [elements.addChannel,elements.forecastRevenue,elements.releasedBudget,elements.budgetSourceNote].forEach(element=>{element.disabled=inputsDisabled;});
    elements.saveBudget.disabled=inputsDisabled||!!state.forecastSaving;
    updateReadyState();
  }
  function restoreForecastDraft() {
    const draft=state.forecastRecovery;if(!draft||state.historyMode||!state.config?.permissions?.canManageBudget||draft.email!==state.config.email.toLowerCase()||draft.month!==elements.month.value||state.forecastSaving)return;
    const changed=draft.baseUpdatedAt!==(state.monthPlan?.updatedAt||'');
    if((changed||state.budgetDirty)&&!confirm(`${changed?'公司已儲存版本與這份暫存的原依據不同，請先比對上方金額。':''}恢復會替換本頁預估欄位，不會寫入公司。確定恢復？`))return;
    preserveForecastInputs();const data=globalThis.ProcurementForecastDraft.values(draft.values);state.revenueChannels=data.revenueChannels;state.forecastCostRate=data.forecastCostRate;
    for(const key of ['forecastRevenue','forecastCost','targetEndingCost','openingCost','supplierReturns','releasedBudget'])elements[key].value=data[key];elements.budgetSourceNote.value=data.sourceNote;
    state.forecastRestoredRecord=draft;renderChannels();markBudgetDirty();elements.budgetPlanStatus.textContent='已恢復本機暫存至本頁，尚未儲存至公司；請確認內容後再按「儲存本月額度」。';
  }
  function applyMonthPlan(plan) {
    state.newPlanForecastError="";
    state.monthPlan = plan;
    state.budgetEditingMonth = elements.month.value;
    state.budgetLoadedMonth = elements.month.value;
    state.forecastDraftRecord = null;
    state.forecastRestoredRecord = null;
    state.budgetDirty = false;
    state.revenueChannels = Array.isArray(plan?.revenueChannels) ? plan.revenueChannels.map((row) => ({ ...row })) : [];
    elements.forecastRevenue.value = String(plan?.forecastRevenue ?? 0);
    const savedRevenue = Number(plan?.forecastRevenue || 0);
    const savedCost = Number(plan?.forecastCostOutflow || 0);
    state.forecastCostRate = savedRevenue > 0 && savedCost > 0 ? savedCost / savedRevenue : DEFAULT_COST_RATE;
    elements.forecastCost.value = String(Math.round(Number(elements.forecastRevenue.value || 0) * state.forecastCostRate * 100) / 100);
    elements.targetEndingCost.value = String(plan?.targetEndingInventoryCost ?? 0);
    elements.openingCost.value = String(plan?.openingInventoryCost ?? 0);
    elements.supplierReturns.value = String(plan?.expectedSupplierReturns ?? 0);
    const savedRelease = core.resolveReleasedBudgetAmount({
      checkpoint: "month-start",
      fullBudgetAmount: Number(plan?.fullBudgetAmount || 0),
      monthStartReleasedAmount: Number(plan?.releasedBudgetAmount ?? plan?.budgetAmount ?? 0)
    });
    elements.releasedBudget.value = String(savedRelease.monthStartReleasedAmount);
    elements.budgetSourceNote.value = plan?.sourceNote || "";
    elements.budgetPlanStatus.textContent = plan
      ? `已同步${plan.analysisMonth}中性情境：整月額度${formatCurrency(plan.fullBudgetAmount)}・已釋放${formatCurrency(plan.releasedBudgetAmount)}・儲存成功${forecastTime(plan.updatedAt)}・帳號${plan.updatedBy||'未記錄'}。`
      : `${elements.month.value}尚無已核准月份快照；目前欄位只在本頁暫存。`;
    renderChannels(); renderBudget(); renderForecastGuard();
  }
  function appendChannelOption(select, value, label = value) {
    const option = document.createElement("option");
    option.value = value; option.textContent = label; select.appendChild(option);
  }
  function renderChannels({ syncForecastRevenue = false } = {}) {
    const editable = state.config?.permissions?.canManageBudget === true && state.budgetLoadedMonth===elements.month.value && !state.historyMode && !state.forecastLoading;
    const fragment = document.createDocumentFragment();
    state.revenueChannels.forEach((item, index) => {
      const row = document.createElement("tr");
      const companyCell = document.createElement("td"); const company = document.createElement("select");
      ["寬承", "寬沐"].forEach((name) => appendChannelOption(company, name)); company.value = item.company; company.disabled = !editable;
      const channelCell = document.createElement("td");
      const channelWrap = document.createElement("div"); channelWrap.className = "channel-select-wrap";
      const channel = document.createElement("select"); channel.disabled = !editable; channel.setAttribute("aria-label", "通路或門市");
      appendChannelOption(channel, "", "請選擇通路／門市");
      const channelOptions = REVENUE_CHANNEL_OPTIONS[item.company] || [];
      channelOptions.forEach((name) => appendChannelOption(channel, name));
      appendChannelOption(channel, CUSTOM_CHANNEL_VALUE, "其它－自行填寫");
      const isCustomChannel = Boolean(item.channel) && !channelOptions.includes(item.channel);
      channel.value = isCustomChannel ? CUSTOM_CHANNEL_VALUE : (item.channel || "");
      const customChannel = document.createElement("input"); customChannel.type = "text"; customChannel.maxLength = 80; customChannel.placeholder = "輸入其它通路／門市名稱"; customChannel.value = isCustomChannel ? item.channel : ""; customChannel.disabled = !editable; customChannel.hidden = !isCustomChannel;
      channelWrap.append(channel, customChannel); channelCell.append(channelWrap);
      const amountCell = document.createElement("td"); const amount = document.createElement("input"); amount.type = "text"; amount.inputMode = "numeric"; amount.autocomplete = "off"; amount.placeholder = "待填寫"; amount.className = "money-input"; amount.value = item.amount == null || item.amount === "" ? "" : formatIntegerAmount(item.amount); amount.disabled = !editable;
      const actionCell = document.createElement("td"); const remove = document.createElement("button"); remove.type = "button"; remove.className = "table-action"; remove.textContent = "刪除"; remove.disabled = !editable;
      company.addEventListener("change", () => {
        state.revenueChannels[index] = { ...state.revenueChannels[index], company: company.value, channel: "" };
        renderChannels({ syncForecastRevenue: true }); markBudgetDirty();
      });
      channel.addEventListener("change", () => {
        customChannel.hidden = channel.value !== CUSTOM_CHANNEL_VALUE;
        state.revenueChannels[index].channel = channel.value === CUSTOM_CHANNEL_VALUE ? customChannel.value.trim() : channel.value;
        if (!customChannel.hidden) customChannel.focus();
        markBudgetDirty();
      });
      customChannel.addEventListener("input", () => { state.revenueChannels[index].channel = customChannel.value.trim(); markBudgetDirty(); });
      amount.addEventListener("focus", () => { if (state.revenueChannels[index].amount != null) amount.value = String(state.revenueChannels[index].amount); });
      amount.addEventListener("input", () => {
        const digits = amount.value.replace(/[^\d]/g, "");
        if (amount.value !== digits) amount.value = digits;
        state.revenueChannels[index].amount = digits === "" ? null : Number(digits);
        renderChannelTotals({ syncForecastRevenue: true }); markBudgetDirty();
      });
      amount.addEventListener("blur", () => { amount.value = state.revenueChannels[index].amount == null ? "" : formatIntegerAmount(state.revenueChannels[index].amount); });
      remove.addEventListener("click", () => { state.revenueChannels.splice(index, 1); renderChannels({ syncForecastRevenue: true }); markBudgetDirty(); });
      companyCell.appendChild(company); amountCell.appendChild(amount); actionCell.appendChild(remove); row.append(companyCell, channelCell, amountCell, actionCell); fragment.appendChild(row);
    });
    if (!state.revenueChannels.length) {
      const row = document.createElement("tr"); const cell = document.createElement("td"); cell.colSpan = 4; cell.className = "channel-empty-state"; cell.textContent = editable ? "本月尚未建立通路，請按「新增營收預估通路」開始填寫。" : "本月尚未建立通路營收預估。"; row.append(cell); fragment.append(row);
    }
    elements.channelRows.replaceChildren(fragment); renderChannelTotals({ syncForecastRevenue });
  }
  function renderChannelTotals({ syncForecastRevenue = false } = {}) {
    const subtotal = (company) => state.revenueChannels.filter((row) => row.company === company).reduce((sum, row) => sum + Number(row.amount || 0), 0);
    const kuancheng = subtotal("寬承"); const kuanmu = subtotal("寬沐");
    elements.kuanchengTotal.textContent = formatCurrency(kuancheng); elements.kuanmuTotal.textContent = formatCurrency(kuanmu);
    elements.terminalForecastRevenue.value = String(kuancheng + kuanmu);
    if (syncForecastRevenue) {
      elements.forecastRevenue.value = String(kuancheng);
      updateAutomaticForecastCost();
    }
    const activityMonth = elements.month.value;
    if (state.activityTargets[activityMonth]?.source === "本次分析月份通路營收，已含活動") {
      state.activityTargets[activityMonth].amount = kuancheng + kuanmu;
      renderActivityTargets(true);
    }
    renderActivityControls();
  }
  function activitySettings() {
    if (state.legacyActivity && elements.activityEnabled.checked) return { ...state.legacyActivity };
    return { enabled: Boolean(elements.activityEnabled.checked), name: elements.activityName.value.trim(), startDate: elements.activityStartDate.value, endDate: elements.activityEndDate.value, scope: elements.activityScope.value, method: "monthly-target", monthlyTargets: structuredClone(state.activityTargets),...sharedActivity?.metadata() };
  }
  function activityMonthList() { return globalThis.ProcurementActivityPlanning.months(elements.activityStartDate.value, elements.activityEndDate.value); }
  function renderActivityTargets(force = false) {
    const list = activityMonthList();
    const signature = list.join("|");
    if (!force && signature === state.activityTargetSignature) return;
    state.activityTargetSignature = signature;
    const fragment = document.createDocumentFragment();
    for (const month of list) {
      const current = state.activityTargets[month] || {};
      const label = document.createElement("label"); label.className = "activity-target-field";
      const title = document.createElement("span"); title.textContent = `${month}整月營收目標（元，已含活動）＊`;
      const input = document.createElement("input"); input.type = "text"; input.inputMode = "numeric"; input.maxLength = 16; input.placeholder = "請填整月終端通路營收目標"; input.value = current.amount > 0 ? formatIntegerAmount(current.amount) : ""; input.setAttribute("aria-label", `${month}整月營收目標`);
      const source = document.createElement("small"); source.textContent = current.source || "本次活動草稿；不改寫正式月份計畫";
      input.addEventListener("input", () => { input.value = input.value.replace(/[^\d]/g, ""); state.legacyActivity = null; state.activityTargets[month] = { ...state.activityTargets[month], amount: input.value === "" ? null : Number(input.value), source: "本次活動草稿" }; source.textContent = "本次活動草稿；不改寫正式月份計畫"; if (state.analysis) invalidateAnalysis(); renderActivityControls(); });
      input.addEventListener("blur", () => { const value = state.activityTargets[month]?.amount; input.value = value > 0 ? formatIntegerAmount(value) : ""; });
      label.append(title, input, source); fragment.appendChild(label);
      const retailLabel=document.createElement("label"),retailTitle=document.createElement("span"),retailInput=document.createElement("input"),retailHint=document.createElement("small");
      retailLabel.className="activity-target-field";retailTitle.textContent=`${month}其中實體六店目標（元，已含活動）`;
      retailInput.type="text";retailInput.inputMode="decimal";retailInput.setAttribute("aria-label",`${month}實體六店目標`);const formatRetailAmount=value=>value==null?"":new Intl.NumberFormat("zh-TW",{maximumFractionDigits:2}).format(value);retailInput.value=formatRetailAmount(current.retailAmount);retailInput.placeholder="留白由歷史分配，提供草稿前核對";
      retailHint.textContent="其餘為線上／其他；此設定同時納入主採購計算及門市活動草稿。";
      retailInput.addEventListener("input",()=>{retailInput.value=retailInput.value.replace(/,/g,"");state.legacyActivity=null;state.activityTargets[month]={...state.activityTargets[month],source:"本次活動草稿",retailAmount:retailInput.value===""?null:Number(retailInput.value)};if(state.analysis)invalidateAnalysis();renderActivityControls();});
      retailInput.addEventListener("blur",()=>{retailInput.value=formatRetailAmount(state.activityTargets[month]?.retailAmount);});
      retailLabel.append(retailTitle,retailInput,retailHint);fragment.appendChild(retailLabel);
    }
    elements.activityMonthlyTargets.replaceChildren(fragment);
  }
  async function loadActivityMonthTargets() {
    const list = activityMonthList();
    for (const month of list) {
      if (state.activityTargets[month]?.amount > 0 || state.activityPlanRequests.has(month)) continue;
      if (month === elements.month.value && state.revenueChannels.length && state.revenueChannels.every(row => row.amount != null)) {
        const amount = state.revenueChannels.reduce((sum, row) => sum + Number(row.amount || 0), 0);
        if (amount > 0) state.activityTargets[month] = { amount, source: "本次分析月份通路營收，已含活動" };
        continue;
      }
      const request = fetchMonthPlan(month).then(plan => {
        if (state.activityTargets[month]?.source === "本次活動草稿") return;
        const rows = plan?.revenueChannels || [];
        if (rows.length && rows.every(row => row.amount != null && Number.isFinite(Number(row.amount)))) {
          const amount = rows.reduce((sum, row) => sum + Number(row.amount), 0);
          if (amount > 0) state.activityTargets[month] = { amount, source: "已儲存月份通路營收（唯讀帶入）", updatedAt: plan.updatedAt || "" };
        }
      }).catch(error => { state.activityTargets[month] ||= { amount: null, source: `月份目標未取得：${error.message}；可填本次草稿` }; }).finally(() => { state.activityPlanRequests.delete(month); renderActivityTargets(true); });
      state.activityPlanRequests.set(month, request);
    }
    renderActivityTargets(true);
  }
  function renderActivityControls() {
    if (!elements.activityCard) return;
    const monthEndMode = elements.checkpoint.value === "month-end";
    const context=get("#activity-analysis-context");context.hidden=monthEndMode || !elements.activityEnabled.checked;
    context.textContent=`本次將納入活動「${elements.activityName.value.trim() || "未命名"}」：${Object.entries(state.activityTargets).filter(([m])=>activityMonthList().includes(m)).map(([m,v])=>`${m}全通路${formatCurrency(v.amount)}，實體六店${v.retailAmount==null?"依歷史分配":formatCurrency(v.retailAmount)}`).join("；")}。門市草稿將顯示於分析結果區。`;
    elements.activityCard.hidden = monthEndMode;
    elements.activityFields.hidden = !elements.activityEnabled.checked;
    if (monthEndMode || !elements.activityEnabled.checked) return;
    renderActivityTargets();
    let warning = false, message = "設定隨主工具「產生採購建議」一起套用；活動月份可不同於本次分析月份。";
    if (state.legacyActivity) { message = "這是舊批次活動設定，原結果與報表保持原快照；重新計算前請重新填寫新版活動月份目標。"; warning = true; }
    else { try { globalThis.ProcurementActivityPlanning.normalize(activitySettings(), elements.salesDate.value || today()); } catch (error) { message = error.message; warning = true; } }
    elements.activityPreview.textContent = message; elements.activityPreview.classList.toggle("is-warning", warning);
  }
  function renderActivityStock(analysis) {
    renderTransferActivity(analysis);
    const rows = (analysis?.rows || []).filter(row => row.activityPlanning);
    if (!rows.length) { elements.activityStockSummary.textContent = "產生採購建議後顯示供貨、寄庫與缺口。"; elements.activityStockRows.replaceChildren(); elements.activityModelSummary.replaceChildren(); return; }
    const summary = analysis.activitySummary || {};
    const notes = analysis.appliedRules?.activityDemand?.notes || [];
    elements.activityStockSummary.textContent = `現有供貨可備妥 ${summary.ready || 0}項・需要採購／寄庫拉貨 ${summary.action || 0}項・活動前仍缺或待確認 ${summary.shortage || 0}項。${notes.join("；")}`;
    const modelFragment = document.createDocumentFragment();
    for (const month of analysis.appliedRules?.activityDemand?.monthlyForecasts || []) {
      const paragraph = document.createElement("p");
      paragraph.textContent = `${month.month}：資料推估 ${formatCurrency(month.forecast)}；本次整月目標 ${formatCurrency(month.target)}。${month.channels.map(c => `${c.channel}：${c.model}，${c.samples >= 3 ? `${c.samples}個月回測，營收加權誤差${Math.round(c.wape * 100)}%` : "回測樣本不足，採可用基準"}；${c.distribution}`).join("。")}`;
      modelFragment.appendChild(paragraph);
    }
    elements.activityModelSummary.replaceChildren(modelFragment);
    const fragment = document.createDocumentFragment();
    for (const row of [...rows].sort((a, b) => Number(b.activityPlanning.shortage || 0) - Number(a.activityPlanning.shortage || 0))) {
      const plan = row.activityPlanning, tr = document.createElement("tr");
      [row.name, formatNumber(plan.grossNeed), formatNumber(plan.pendingTimelyQty), plan.pullQty == null ? "未驗證" : formatNumber(plan.pullQty), plan.shortage == null ? "未驗證" : formatNumber(plan.shortage), `${plan.status}；總部需用${plan.hqDeadline}；最晚下單${plan.lastOrderDate}；預計到貨${plan.expectedArrival}`].forEach(value => appendCell(tr, value));
      fragment.appendChild(tr);
    }
    elements.activityStockRows.replaceChildren(fragment);
  }
  async function sourceSha256(data) { const bytes = await crypto.subtle.digest("SHA-256", data); return [...new Uint8Array(bytes)].map(n => n.toString(16).padStart(2, "0")).join(""); }
  function transferAnalysis() { return (state.transferParentContext?.parentId===state.parentBatchId ? state.transferParentContext.snapshot.analysis : null) || state.baseAnalysis || state.analysis; }
  function activityPeriodOperationKey() { return `${state.transferPeriodGeneration || 0}:${state.draftId}:${state.parentBatchId}`; }
  async function syncParentActivityPeriod() {
    const parentId=state.parentBatchId || (!state.activeWorkUnit ? state.sharedDraftId : "");
    if(!state.analysis || !parentId || (!state.activeWorkUnit && !state.sharedDraftId)) return;
    const key=activityPeriodOperationKey();
    state.transferPeriodSyncing=true;state.transferPeriodError=false;updateTransferDraftActions();
    setActivityRebuildStatus("正在讀取同母批次共用的門市期間；原採購與人工量保持不變…");
    try {
      const record=await activityHistoryStep("正在讀取原共用母批次…",()=>fetchSharedWorkflowDraft(parentId),setActivityRebuildStatus,30000);
      const snapshot=await decodeSharedSnapshot(record);
      globalThis.ProcurementActivityPeriod.assertParent(snapshot,parentId);
      if(key!==activityPeriodOperationKey())return;
      state.transferParentContext={parentId,snapshot};
      state.transferRestoredDraft=snapshot.transferActivityDraft || null;state.transferCorrection=snapshot.transferActivityCorrection || null;state.transferSourceAnalysis=null;
      renderTransferActivity(snapshot.analysis);
      setActivityRebuildStatus(snapshot.transferActivityDraft ? `已讀取母批次第${snapshot.sharedDraftRevision}版的共用門市期間 ${snapshot.transferActivityDraft.startDate}～${snapshot.transferActivityDraft.endDate}；不需逐個子批次重建，原採購量與回匯結果保留。` : "已讀取完整母批次；可在目前子批次重建並保存門市期間，原採購與人工量不變。", "success");
    } catch(error) {
      if(key!==activityPeriodOperationKey())return;
      state.transferPeriodError=true;
      setActivityRebuildStatus(`無法讀取原公司共用完整母批次：${error.message} 原子批次回匯與人工量保留；請確認母批次仍在公司共用清單，再按「更新共用門市期間」。`,"error");
    } finally {
      if(key===activityPeriodOperationKey()){state.transferPeriodSyncing=false;updateTransferDraftActions();}
    }
  }
  async function saveTransferActivityPeriod() {
    const original=transferAnalysis(),signature=transferInputSignature(),key=activityPeriodOperationKey();
    const context=state.transferParentContext;
    if(!context || context.parentId!==state.parentBatchId)throw new Error("請先將原完整母批次發布至公司共用，再更新共用門市期間；不需要重做子批次回匯。");
    const source=transferActivitySource();
    const snapshot=globalThis.ProcurementActivityPeriod.createParentPatch(context.snapshot,context.parentId,source,state.transferCorrection);
    const saved=await saveSharedWorkflowDraft(snapshot,context.snapshot.sharedDraftRevision);
    let localWarning="";
    try { await updateSharedMetadata(snapshot,saved); } catch(error) { localWarning=`本機副本更新失敗：${error.message}；公司共用保存已完成，可重新接續讀取。`; }
    snapshot.sharedDraftId=saved.id;snapshot.sharedDraftRevision=saved.revision;
    if(key===activityPeriodOperationKey()){
      state.transferParentContext={parentId:context.parentId,snapshot};
      if(original===state.transferSourceAnalysis)state.transferSourceAnalysis=snapshot.analysis;
      state.transferSavedSignature=signature;
      setActivityRebuildStatus(`門市期間已保存至原母批次第${saved.revision}版；三個子批次可繼續原人工量與回匯，其他子批次接續時會讀取同一份期間，不需重做。尚未發布至週調撥，原採購決策不變。${localWarning}`,localWarning?"warning":"success");
    }
    return saved;
  }
  function transferInputSignature() {
    return JSON.stringify([
      [...get("#activity-backfill-targets").querySelectorAll("[data-backfill-month]")].map(f=>[f.dataset.backfillMonth,f.value===""?null:Number(f.value)]),
      get("#activity-correction-start").value,get("#activity-correction-end").value,get("#activity-correction-reason").value.trim()
    ]);
  }
  function updateTransferDraftActions() {
    const signature=transferInputSignature(),available=state.transferSourceAnalysis===transferAnalysis() && !!state.analysis;
    state.transferDraftDirty=!!state.transferDraft && signature!==state.transferBuiltSignature;
    const blocked=state.runtimeOutdated || state.transferActionBusy || state.transferPeriodSyncing || state.transferPeriodError || !available;
    get("#build-transfer-activity-draft").disabled=blocked || (!!state.transferDraft && !state.transferDraftDirty);
    get("#save-transfer-activity-draft").disabled=blocked || !state.transferDraft || state.transferDraftDirty || signature===state.transferSavedSignature;
    get("#publish-transfer-activity").disabled=blocked || !state.transferDraft || state.transferDraftDirty;
    if(state.transferDraftDirty){get("#read-transfer-activity-feedback").disabled=true;get("#activity-transfer-badge").textContent="設定已變更，需重建草稿";}
    else if(get("#activity-transfer-badge").textContent==="設定已變更，需重建草稿")get("#activity-transfer-badge").textContent="尚未發布";
  }
  function transferActivitySource() {
    if (!state.analysis || state.transferSourceAnalysis!==transferAnalysis() || state.transferDraftDirty || !state.transferDraft) throw new Error("草稿尚未建立或目標已變更，請重建門市草稿；原採購結果不變。");
    return state.transferDraft;
  }
  function renderTransferActivity(analysis) {
    const original=transferAnalysis() || analysis,rule=original?.appliedRules?.activityDemand,panel=get("#activity-transfer-result");
    panel.hidden=!rule || rule.enabled===false || rule.method!=="monthly-target";
    if(panel.hidden)return;
    get("#activity-backfill-targets").closest("details").hidden=!!rule.activityId;
    if(state.transferSourceAnalysis!==original){
      get("#activity-rebuild-status").hidden=true;
      if(state.transferSourceAnalysis && !state.transferRestoredDraft)state.transferCorrection=null;
      state.transferSourceAnalysis=original;state.transferDraft=state.transferRestoredDraft?structuredClone(state.transferRestoredDraft):original.activityTransferSource?structuredClone(original.activityTransferSource):null;state.transferRestoredDraft=null;state.transferDraftDirty=false;
      get("#activity-correction-start").value=state.transferDraft?.startDate || rule.startDate;get("#activity-correction-end").value=state.transferDraft?.endDate || rule.endDate;get("#activity-correction-reason").value=state.transferCorrection?.reason || "";
      get("#transfer-activity-status").textContent=state.transferDraft?"尚未發布；可直接在此核對發布，不需等待採購回匯。":"原採購結果已保留，請補填門市目標並建立分配草稿。";
      get("#transfer-activity-feedback").replaceChildren();get("#read-transfer-activity-feedback").disabled=true;
      get("#activity-backfill-targets").replaceChildren(...(rule.months || Object.keys(rule.monthlyTargets || {})).map(month=>{
        const label=document.createElement("label"),title=document.createElement("span"),field=document.createElement("input");
        title.textContent=`${month}六店整月目標（原全通路${formatCurrency(rule.monthlyTargets[month]?.amount)}）`;field.type="number";field.min="0";field.step="0.01";field.dataset.backfillMonth=month;field.value=state.transferDraft?.months.find(m=>m.month===month)?.retailTarget??rule.monthlyTargets[month]?.retailAmount??"";field.placeholder="例如3500000";
        field.addEventListener("input",updateTransferDraftActions);label.append(title,field);return label;
      }));get("#activity-transfer-backfill").open=!state.transferDraft;
      state.transferBuiltSignature=transferInputSignature();state.transferSavedSignature=state.transferDraft?state.transferBuiltSignature:null;
      state.transferActionBusy=false;
    }
    const source=state.transferDraft;
    const note=get("#activity-period-shared-note");note.hidden=!source;
    note.textContent=source?`門市備貨／分配期間：${source.startDate}～${source.endDate}。原採購計算依據仍為${rule.startDate}～${rule.endDate}；本階段保留原採購決策。`:"";
    get("#activity-transfer-summary").textContent=`${rule.name}・${source?.startDate || rule.startDate}～${source?.endDate || rule.endDate}・來源截止${original.asOfDate}。${source?source.months.map(m=>`${m.month}實體六店${formatCurrency(m.retailTarget)}、線上／其他${formatCurrency(m.onlineAndOtherTarget)}`).join("；"):"等待重建門市分配草稿。"}${state.transferCorrection?`日期已更正，原採購計算快照${rule.startDate}～${rule.endDate}仍保留；未自動補改採購量。`:""}本區為需求規劃，不代表調撥件數或總倉已有貨。`;
    get("#activity-transfer-badge").textContent=state.transferDraftDirty?"需重建草稿":"尚未發布";
    get("#publish-transfer-activity").disabled=!source || state.transferDraftDirty;
    updateTransferDraftActions();
    const names={R00:"台北中山",R01:"台中北屯",R03:"新竹東區",R06:"文心秀泰",R07:"誠品480",R10:"新莊"};
    get("#activity-retail-targets").replaceChildren(...(source?.months || []).map(month=>{
      const block=document.createElement("div");block.className="activity-allocation-month";const heading=document.createElement("h4");heading.textContent=month.month;block.append(heading);
      for(const [store,target] of Object.entries(month.targets)){const p=document.createElement("p");p.textContent=`${store} ${names[store] || store}：${formatCurrency(target)}（${month.retailTarget>0?(target/month.retailTarget*100).toFixed(1):0}%）`;block.append(p);}return block;
    }));
  }
  function setActivityRebuildStatus(message, type = "") {
    const status = get("#activity-rebuild-status");
    status.hidden = false; status.textContent = message; status.className = `main-status ${type}`.trim();
    get("#transfer-activity-status").textContent = message;
    if (type === "error") status.focus({ preventScroll: false });
  }
  async function activityHistoryStep(message, operation, report, timeoutMs = 180000) {
    report(message);
    const controller = new AbortController();
    let timer;
    try {
      return await Promise.race([
        operation(controller.signal),
        new Promise((_, reject) => { timer = setTimeout(() => {
          reject(new Error(`${message} 超過等待時間，已停止本次重建；原採購結果與原門市草稿保留。請確認網路與 Google 授權後重試。`));
          controller.abort();
        }, timeoutMs); })
      ]);
    } finally { clearTimeout(timer); }
  }
  get("#build-transfer-activity-draft").addEventListener("click",async()=>{
    const button=get("#build-transfer-activity-draft"),status=get("#transfer-activity-status"),original=transferAnalysis();
    updateTransferDraftActions();if(button.disabled)return;
    state.transferActionBusy=true;updateTransferDraftActions();
    const originalLabel=button.textContent;button.textContent="正在重建門市分配…";button.setAttribute("aria-busy","true");
    setActivityRebuildStatus("正在檢查日期、目標與工具版本…");
    try{
      if(!(await activityHistoryStep("正在檢查工具版本…",()=>checkRuntimeVersion(),setActivityRebuildStatus,30000))){setActivityRebuildStatus("工具已有新版，請先重新載入最新版後接續。","error");return;}
      const fields=()=>Object.fromEntries([...get("#activity-backfill-targets").querySelectorAll("[data-backfill-month]")].map(f=>[f.dataset.backfillMonth,f.value===""?NaN:Number(f.value)]));
      const period=()=>({startDate:get("#activity-correction-start").value,endDate:get("#activity-correction-end").value}),p=period(),rule=original?.appliedRules?.activityDemand;
      if(!p.startDate || !p.endDate)throw new Error("請填寫完整活動期間。");
      const changed=p.startDate!==rule.startDate || p.endDate!==rule.endDate,reason=get("#activity-correction-reason").value.trim();
      if(changed && !reason)throw new Error("日期變更須填更正原因，原採購快照會保留。");
      const targets=fields(),signature=JSON.stringify([targets,p,reason]);
      for(const [m,v] of Object.entries(targets))if(!Number.isFinite(v)||v<=0||v>original?.appliedRules?.activityDemand?.monthlyTargets?.[m]?.amount)throw new Error(`${m}門市目標須大於0且不超過原全通路目標。`);
      setActivityRebuildStatus("正在重建門市草稿；原採購量、金額、覆核與核准狀態保持不變…");
      const history=original?.activityTransferSource && !changed?null:await loadActivityHistory([], { onProgress: setActivityRebuildStatus });
      if(!state.analysis || original!==transferAnalysis() || signature!==JSON.stringify([fields(),period(),get("#activity-correction-reason").value.trim()]))throw new Error("來源或門市目標已變更，請重建草稿。");
      setActivityRebuildStatus("歷史讀取完成，正在重新分配活動日期與六店目標…");
      const source=globalThis.ProcurementActivityPlanning.transferDraftFromAnalysis(original,targets,history,p);
      globalThis.StoreTransferActivity.validateSource(source);
      state.transferDraft=source;state.transferSourceAnalysis=original;state.transferDraftDirty=false;state.transferCorrection=changed?{...p,reason,originalStartDate:rule.startDate,originalEndDate:rule.endDate,correctedAt:new Date().toISOString(),correctedBy:state.config?.email}:null;
      state.transferBuiltSignature=transferInputSignature();
      renderActivityControls();renderTransferActivity(original);
      setActivityRebuildStatus("門市草稿已重建，請展開核對六店分配後發布。原採購結果與核准狀態未變；新的門市分配如與原採購配置不同，須另行覆核供貨。", "success");
    }catch(error){setActivityRebuildStatus(error.message,"error");}finally{state.transferActionBusy=false;button.textContent=originalLabel;button.removeAttribute("aria-busy");updateTransferDraftActions();}
  });
  ["activity-correction-start","activity-correction-end","activity-correction-reason"].forEach(id=>get(`#${id}`).addEventListener("input",updateTransferDraftActions));
  get("#save-transfer-activity-draft").addEventListener("click",async()=>{
    updateTransferDraftActions();if(get("#save-transfer-activity-draft").disabled)return;
    state.transferActionBusy=true;updateTransferDraftActions();
    try{if(!(await checkRuntimeVersion()))return;await saveTransferActivityPeriod();}
    catch(error){setActivityRebuildStatus(`門市期間未儲存：${error.message} 原採購與子批次人工量保留；若有版本衝突，請更新共用門市期間後再核對。`,"error");}
    finally{state.transferActionBusy=false;updateTransferDraftActions();}
  });
  get("#refresh-transfer-activity-period").addEventListener("click",()=>{if(!state.transferActionBusy && !state.transferPeriodSyncing)void syncParentActivityPeriod();});
  get("#publish-transfer-activity").addEventListener("click", async () => {
    const button = get("#publish-transfer-activity"), status = get("#transfer-activity-status");
    button.disabled = true;
    try {
      if (!(await checkRuntimeVersion())) return;
      const source = structuredClone(transferActivitySource());
      source.originParentId=state.parentBatchId;
      for (const month of source.months) if(!(month.retailTarget>0)) throw new Error(`${month.month}沒有可提供的實體門市需求，請先確認目標及歷史資料。`);
      const send=async body=>fetch("/api/store-transfer/activity-plans", { method:"POST", cache:"no-store", headers:{Accept:"application/json","Content-Type":"application/json","X-Store-Transfer-Version":"20261214-transfer-occupied-documents-r1"},body:JSON.stringify(body) });
      let response=await send({source}), result=await response.json();
      if(response.status===409 && result.existingId && confirm(`${result.error}\n\n確認更新此活動來源？`)) {response=await send({source,expectedRevision:result.existingRevision});result=await response.json();}
      if (!response.ok) throw new Error(result.error || "提供活動草稿失敗；須具備週調撥總部權限。");
      get("#activity-transfer-badge").textContent="已發布・待週調撥總部確認";get("#read-transfer-activity-feedback").disabled=false;
      status.textContent = `已發布活動草稿 ${result.id}；請至週調撥總部端確認逐店分配及週次。未建立調撥單、未通知門市。`;
    } catch(error) { status.textContent=error.message; } finally { button.disabled=state.runtimeOutdated || state.transferDraftDirty || !state.analysis; }
  });
  get("#read-transfer-activity-feedback").addEventListener("click",async()=>{
    const status=get("#transfer-activity-status"),output=get("#transfer-activity-feedback");output.replaceChildren();
    try {
      if(!(await checkRuntimeVersion()))return;
      const source=transferActivitySource();
      if(!source) throw new Error("請先產生本次活動採購建議。");
      const read=async path=>{const r=await fetch(`/api/store-transfer/activity-plans${path}`,{cache:"no-store",headers:{Accept:"application/json"}});const p=await r.json();if(!r.ok)throw new Error(p.error || "讀取失敗");return p;};
      const matched=(await read("")).plans.find(p=>p.name===source.name && p.startDate===source.startDate && p.endDate===source.endDate);
      if(!matched) throw new Error("尚未提供此活動草稿。");
      const {plan}=await read(`/${matched.id}`);
      if(plan.status!=="confirmed") throw new Error("週調撥總部尚未確認最新分配。");
      const differences=new Map();
      if(plan.source.asOfDate!==source.asOfDate) throw new Error("門市分配與本次採購的來源截止日不同，請先更新共用活動來源再核對。");
      for(const row of source.rows) for(const month of source.months) {
        const weight=month.weights[row.storeCode].reduce((s,w,i)=>{const d=`${month.month}-${String(i+1).padStart(2,"0")}`;return s+(d>=source.startDate && d<=source.endDate && d>source.asOfDate?w:0);},0);
        differences.set(row.sku,(differences.get(row.sku)||0)-(row.quantities[month.month] || 0)*weight);
      }
      for(const row of plan.source.rows) for(const month of plan.source.months) {
        const base=month.targets[row.storeCode],target=plan.config.targets[month.month][row.storeCode];
        if(!(base>0)) continue;
        const activeWeight=month.weights[row.storeCode].reduce((s,w,i)=>{const d=`${month.month}-${String(i+1).padStart(2,"0")}`;return s+(d>=plan.source.startDate && d<=plan.source.endDate && d>plan.source.asOfDate?w:0);},0);
        const delta=(row.quantities[month.month] || 0)*target/base*activeWeight;
        differences.set(row.sku,(differences.get(row.sku)||0)+delta);
      }
      const changed=[...differences].filter(([,q])=>Math.abs(q)>0.01);
      status.textContent=`週調撥已確認v${plan.revision}；開始備貨${plan.config.startProposalDate}。${changed.length}個品號活動需求較原門市分配改變；僅供採購覆核，未自動改寫採購單。`;
      const details=document.createElement("details"),summary=document.createElement("summary");summary.textContent="查看逐品號預估差額（四捨五入前）";details.append(summary);
      for(const [sku,q] of changed) {const p=document.createElement("p");p.textContent=`${sku}：${q>0?"＋":""}${q.toFixed(2)}件`;details.append(p);}output.append(details);
    }catch(error){status.textContent=error.message;}
  });
  async function activityHistoryCache(mode, key, value, signal) {
    const database = await openModelCache();
    let transaction, onAbort;
    try {
      if (signal.aborted) throw new Error("本次歷史彙總讀取已停止。");
      transaction = database.transaction(MODEL_CACHE.store, mode);
      return await new Promise((resolve, reject) => {
        onAbort = () => { transaction.abort(); reject(new Error("本次歷史彙總讀取已停止。")); };
        signal.addEventListener("abort", onAbort, { once: true });
        const request = mode === "readonly" ? transaction.objectStore(MODEL_CACHE.store).get(key) : transaction.objectStore(MODEL_CACHE.store).put(value, key);
        let result;
        request.onsuccess = () => { result = request.result; };
        request.onerror = () => reject(request.error);
        transaction.oncomplete = () => resolve(result);
        transaction.onabort = () => reject(transaction.error || new Error("歷史彙總暫存未完成。"));
        transaction.onerror = () => reject(transaction.error || new Error("歷史彙總暫存失敗。"));
      });
    } finally { if (onAbort) signal.removeEventListener("abort", onAbort); database.close(); }
  }
  async function loadActivityHistory(recentReports, { onProgress = setStatus } = {}) {
    if (!state.googleAuthorized) throw new Error("活動跨月備貨須先完成公司Google授權，以核對歷史來源與版本。");
    const folderId = state.config?.fixedSources?.seasonalSalesFolderId;
    if (!folderId) throw new Error("尚未設定歷史銷售固定來源，不能估算活動備貨。");
    const files = await activityHistoryStep("正在確認歷史銷售檔案清單…", signal => googleSources.listDriveExcelFiles(folderId, { signal }), onProgress, 120000);
    if (!files.length || files.some(file => Number(file.size || 0) > MAX_SEASONAL_SOURCE_BYTES)) throw new Error("活動歷史來源缺少有效Excel，或單檔超過45 MB，請確認固定資料夾。");
    const recentHashes = [];
    for (const file of state.salesFiles) recentHashes.push(await activityHistoryStep("正在核對近期待用銷售來源…", async () => sourceSha256(await file.arrayBuffer()), onProgress));
    const manifest = JSON.stringify({ version: APP_VERSION, files: files.map(f => [f.id, f.modifiedTime, f.md5Checksum, f.size]), recentHashes });
    const cacheKey = `activity-history:${await activityHistoryStep("正在確認歷史彙總版本…", () => sourceSha256(new TextEncoder().encode(manifest)), onProgress, 30000)}`;
    const cached = await activityHistoryStep("正在檢查本機歷史彙總…", signal => activityHistoryCache("readonly", cacheKey, null, signal), onProgress, 30000);
    if (cached?.version === 1) { onProgress("已取得本機已驗證的歷史銷售彙總，正在重建…"); return cached; }
    const worker = new Worker(`activity-history-worker.js?v=${APP_VERSION}`);
    try {
      await activityHistoryStep("正在啟動歷史銷售背景處理…", () => workerRequest(worker, { type: "initialize" }), onProgress, 30000);
      for (let i = 0; i < files.length; i += 1) {
        const file = files[i];
        const downloaded = await activityHistoryStep(`正在下載歷史銷售 ${i + 1}/${files.length}；只在本機彙總…`, signal => googleSources.downloadDriveFile(file.id, file.name, { signal }), onProgress);
        const buffer = await activityHistoryStep(`正在準備歷史銷售 ${i + 1}/${files.length}…`, () => downloaded.arrayBuffer(), onProgress);
        await activityHistoryStep(`正在解析歷史銷售 ${i + 1}/${files.length}；請保留分頁…`, () => workerRequest(worker, { type: "ingest", file, buffer }, [buffer]), onProgress);

      }
      await activityHistoryStep("正在核對近期銷售與歷史重疊資料…", () => workerRequest(worker, { type: "recent", reports: recentReports }), onProgress);
      const response = await activityHistoryStep("正在彙整歷史銷售結果…", () => workerRequest(worker, { type: "finalize" }), onProgress);
      await activityHistoryStep("正在保存已驗證的本機歷史彙總…", signal => activityHistoryCache("readwrite", cacheKey, response.history, signal), onProgress, 30000);
      return response.history;
    } finally { worker.terminate(); }
  }
  function updateAutomaticForecastCost() {
    if (state.sharedCostSnapshot?.forecastCost >= 0) {
      elements.forecastCost.value = String(Math.round(Number(state.sharedCostSnapshot.forecastCost || 0) * 100) / 100);
      return;
    }
    if (Number(state.monthPlan?.forecastCostOutflow || 0) > 0) {
      elements.forecastCost.value = String(Math.round(Number(state.monthPlan.forecastCostOutflow) * 100) / 100);
      return;
    }
    const revenue = Math.max(0, Number(elements.forecastRevenue.value || 0));
    elements.forecastCost.value = String(Math.round(revenue * state.forecastCostRate * 100) / 100);
  }
  function addRevenueChannel() {
    state.revenueChannels.push({ company: "寬承", channel: "", amount: null }); renderChannels({ syncForecastRevenue: true }); markBudgetDirty();
  }
  function inheritedChannelRows(plan) {
    return Array.isArray(plan?.revenueChannels)
      ? plan.revenueChannels.filter((row) => row && ["寬承", "寬沐"].includes(row.company) && String(row.channel || "").trim()).map((row) => ({ company: row.company, channel: String(row.channel).trim(), amount: null }))
      : [];
  }
  async function fetchMonthPlan(monthValue) {
    const response = await fetch(`/api/procurement/month-plan?month=${encodeURIComponent(monthValue)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
    const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    if(!Object.prototype.hasOwnProperty.call(result,'plan'))throw new Error('公司預估回應不完整，未採用。');
    if(result.plan&&(result.plan.analysisMonth!==monthValue||!Number.isFinite(Date.parse(result.plan.updatedAt))||!result.plan.updatedBy))throw new Error('公司預估回應的月份或儲存版本不完整，未採用。');
    return result.plan || null;
  }
  async function loadMonthPlan({force=false}={}) {
    if (!state.config || !elements.month.value) return;
    const requestedMonth = elements.month.value;
    if(state.forecastSaving)return;
    if(state.budgetDirty&&state.budgetEditingMonth===requestedMonth&&!force){preserveForecastInputs();renderForecastGuard();return;}
    if(state.budgetDirty&&state.budgetEditingMonth!==requestedMonth){preserveForecastInputs();state.forecastSwitchNotice=`已保留${state.budgetEditingMonth}未儲存輸入；切回該月份可恢復。`;}
    const loadId=(state.forecastLoadId||0)+1;state.forecastLoadId=loadId;state.forecastLoading=true;renderChannels();renderForecastGuard();
    try {
      const plan = await fetchMonthPlan(requestedMonth);
      if (elements.month.value !== requestedMonth||state.forecastLoadId!==loadId) return;
      if (plan) return applyMonthPlan(plan);
      const priorMonth = previousMonthValue(requestedMonth);
      const priorPlan = priorMonth ? await fetchMonthPlan(priorMonth) : null;
      if (elements.month.value !== requestedMonth||state.forecastLoadId!==loadId) return;
      applyMonthPlan(null);
      const inheritedRows = inheritedChannelRows(priorPlan);
      if (inheritedRows.length) {
        state.revenueChannels = inheritedRows;
        state.budgetDirty = false;
        elements.budgetPlanStatus.textContent = `已沿用${priorMonth}的公司與通路／門市，共${inheritedRows.length}列；本月預估營收金額均留白，請逐列填寫後再儲存。`;
        renderChannels(); renderBudget();
      }
    } catch (error) {
      if(elements.month.value!==requestedMonth||state.forecastLoadId!==loadId)return;
      elements.budgetPlanStatus.textContent = `月份額度同步失敗：${error.message}；正式核准前請重新整理。`;
      renderBudget();
    } finally {
      if(state.forecastLoadId===loadId){state.forecastLoading=false;renderChannels();renderForecastGuard();}
    }
  }
  function effectiveCostSummary() {
    return state.sharedCostSnapshot || state.costSummary;
  }
  function renderCostSnapshotStatus() {
    if (!elements.costSnapshotStatus) return;
    const snapshot = state.sharedCostSnapshot;
    const official = snapshot
      ? `公司共用成本快照：資料截至${snapshot.dataAsOfDate}・由${snapshot.updatedBy}更新於${String(snapshot.updatedAt || "").replace("T", " ").slice(0, 19)}。`
      : `${elements.month.value}尚無公司共用成本快照。`;
    const trial = state.costSummary
      ? ` 本次資料試算整月成本${formatCurrencyPrecise(state.costSummary.forecastCost)}，只供本批採購建議檢查，不會改動正式額度；正式核准時通過完整性檢查才會更新共用快照。`
      : "";
    elements.costSnapshotStatus.textContent = `${official}${trial}`;
  }
  async function loadCostSnapshot() {
    if (!state.config || !elements.month.value) return;
    try {
      const response = await fetch(`/api/procurement/cost-snapshot?month=${encodeURIComponent(elements.month.value)}`, { headers: { Accept: "application/json" }, cache: "no-store" });
      const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      state.sharedCostSnapshot = result.snapshot || null;
      if (state.sharedCostSnapshot?.forecastCost >= 0) elements.forecastCost.value = String(state.sharedCostSnapshot.forecastCost);
      renderCostSnapshotStatus(); renderBudget();
    } catch (error) {
      state.sharedCostSnapshot = null;
      if (elements.costSnapshotStatus) elements.costSnapshotStatus.textContent = `公司共用成本快照同步失敗：${error.message}`;
      renderBudget();
    }
  }
  async function saveCostSnapshot() {
    if (state.historyMode) return false; // Cross-month continuation preserves original cost snapshots.
    if (!state.config?.permissions?.canApprove || !state.costSummary) {
      renderCostSnapshotStatus();
      return;
    }
    const summary = state.costSummary;
    const assessment = core.assessCostSnapshotPromotion({ analysisMonth: elements.month.value, summary, previous: state.sharedCostSnapshot });
    if (!assessment.allowed) {
      if (elements.costSnapshotStatus) elements.costSnapshotStatus.textContent = `正式核准已完成，但本次成本試算未更新公司共用快照：${assessment.reasons.join("；")}。目前仍保留前一筆有效額度基準。`;
      return false;
    }
    try {
      const result = await postJson("/api/procurement/cost-snapshot", {
        analysisMonth: elements.month.value,
        checkpoint: elements.checkpoint.value,
        dataAsOfDate: [elements.inventoryDate.value, elements.pendingDate.value, elements.transferDate.value, elements.salesDate.value].filter(Boolean).sort().at(-1),
        inventoryDate: elements.inventoryDate.value,
        pendingDate: elements.pendingDate.value,
        transferDate: elements.transferDate.value,
        salesDate: elements.salesDate.value,
        forecastCost: Number(summary.forecastCost || 0),
        managementCostToDate: Number(summary.managementCostToDate || 0),
        actualReceiptCost: Number(summary.actualReceiptCost || 0),
        directCost: Number(summary.directCost || 0),
        kuanmuBaseCost: Number(summary.kuanmuBaseCost || 0),
        kuanmuIntercompanyRevenue: Number(summary.kuanmuIntercompanyRevenue || 0),
        currentInventoryCost: Number(summary.currentInventoryCost || 0),
        inventoryBridgeCost: summary.inventoryBridgeCost == null ? null : Number(summary.inventoryBridgeCost),
        source: summary.source || "actual_weighted",
        maxSalesDate: summary.maxSalesDate || elements.salesDate.value,
        transferReceivedCount: Number(summary.transferReceivedCount || 0),
        b3MatchedCount: Number(summary.b3MatchedCount || 0),
        warnings: summary.warnings || [],
        sourceHashes: state.analysis?.meta?.sourceHashes || {},
        calculationVersion: "20260918-custom-cost-r1"
      }, {}, "PUT");
      state.sharedCostSnapshot = result.snapshot;
      elements.forecastCost.value = String(result.snapshot.forecastCost);
      renderCostSnapshotStatus();
      renderBudget();
      return true;
    } catch (error) {
      if (elements.costSnapshotStatus) elements.costSnapshotStatus.textContent = `本次採購建議已完成，但公司共用成本快照未更新：${error.message}`;
      return false;
    }
  }
  async function loadConfig() {
    try {
      const response = await fetch("/api/procurement/config", { headers: { Accept: "application/json" }, cache: "no-store" });
      if (!response.ok) throw new Error(response.status === 401 ? "請先完成公司帳號登入。" : `權限服務回應${response.status}`);
      state.config = await response.json();
      void decisionQuery.load();
      const roleLabel = { admin: "最高權限", approver: "採購核准者", operator: "採購操作" }[state.config.role] || "公司使用者";
      elements.accountBadge.textContent = `${state.config.email}・${roleLabel}`;
      if (state.config.googleOAuthClientId) { elements.googleConnect.disabled = false; }
      else {
        elements.googleConnect.disabled = true;
        elements.sourceStatus.textContent = "Cloudflare 尚未設定 GOOGLE_OAUTH_CLIENT_ID；自動來源與郵件暫停。";
        elements.sourceStatus.classList.add("error");
      }
      renderGoogleAuthorizationStatus();
      const canManageBudget = state.config.permissions?.canManageBudget === true;
      elements.saveBudget.disabled = !canManageBudget;
      elements.addChannel.disabled = !canManageBudget;
      [elements.forecastRevenue, elements.releasedBudget, elements.budgetSourceNote].forEach((element) => { element.disabled = !canManageBudget; });
      await Promise.all([loadProcurementRules(), loadLedger(), loadMonthPlan(), loadStoreShortageNeeds(), loadSharedWorkflowDrafts(), loadHistory()]);
      await loadCostSnapshot();
      await sharedActivity.configure(state.config);
    } catch (error) {
      state.config = null; elements.accountBadge.textContent = "公司登入驗證失敗";
      elements.sourceStatus.textContent = error.message; elements.sourceStatus.classList.add("error");
    }
    updateReadyState();
  }

  function handlingLabel(row) {
    if (row.status === "covered_waiting") return "有歷史採購關聯；未交以ERP清單為準";
    if (row.status === "arrived") return "歷史到貨註記；實際供應請核對庫存";
    return ({ pending_decision: "待決定", merge_next: "等待併入下一張採購單", new_order: "建立門市不足補採新單" })[row.handling_mode] || row.status || "待決定";
  }
  function selectedStoreShortageKeys() {
    return [...elements.storeShortageRows.querySelectorAll("[data-shortage-select]:checked")].map((input) => ({ storeCode: input.dataset.store, sku: input.dataset.sku, sourceBatchId: state.storeShortageNeeds.find(row => row.store_code === input.dataset.store && row.sku === input.dataset.sku)?.source_batch_id }));
  }
  function updateStoreShortageSelection() {
    const checkboxes = [...elements.storeShortageRows.querySelectorAll("[data-shortage-select]")];
    const selected = checkboxes.filter((input) => input.checked).length;
    const products = new Set(checkboxes.filter(input => input.checked).map(input => input.dataset.sku)).size;
    elements.storeShortageSelectedCount.textContent = `${products}項商品／${selected}筆門市需求`;
    elements.storeShortageRows.querySelectorAll("[data-shortage-product-select]").forEach(input => {
      const children = checkboxes.filter(child => child.dataset.sku === input.dataset.shortageProductSelect);
      const count = children.filter(child => child.checked).length;
      input.checked = children.length > 0 && count === children.length;
      input.indeterminate = count > 0 && count < children.length;
    });
    elements.storeShortageSelectAll.checked = checkboxes.length > 0 && selected === checkboxes.length;
    elements.storeShortageSelectAll.indeterminate = selected > 0 && selected < checkboxes.length;
    elements.storeShortageBatchBar.querySelectorAll("[data-shortage-bulk-mode], [data-shortage-bulk-close]").forEach((button) => { button.disabled = state.shortageBulkBusy || selected === 0 || !state.storeShortagePermissions?.canDecide; });
  }
  function renderStoreShortageNeeds() {
    const rows = state.storeShortageNeeds || [];
    const canDecide = Boolean(state.storeShortagePermissions?.canDecide && !state.shortageBulkBusy);
    const groups = shortageBatch.groupProducts(rows);
    const remaining = groups.reduce((sum, group) => sum + group.transferRemaining, 0);
    const countLabel = rows.length ? `${groups.length}項商品・待補配${formatNumber(remaining)}件／${rows.length}筆門市需求` : "目前無待辦";
    elements.storeShortageCount.textContent = countLabel;
    elements.storeShortageTopCount.textContent = rows.length ? `門市不足 ${countLabel}` : "門市不足目前無待辦";
    elements.storeShortageEmpty.hidden = rows.length > 0;
    elements.storeShortageBatchBar.hidden = rows.length === 0;
    elements.storeShortageTableWrap.hidden = rows.length === 0;
    if (!state.storeShortageRendered || (rows.length > 0 && !elements.storeShortageCard.open)) elements.storeShortageCard.open = rows.length > 0;
    state.storeShortageRendered = true;
    const detailRow = (row) => {
      const transferRemaining = Math.max(0, Number(row.unfilled_quantity || 0) - Number(row.fulfilled_quantity || 0));
      const disabled = canDecide ? "" : " disabled";
      const facts = [["核准需求", row.approved_demand_quantity], ["已配", row.allocated_quantity], ["確認未配", row.unfilled_quantity], ["後續已補配", row.fulfilled_quantity || 0], ["尚待門市補配", transferRemaining]];
      return `<article class="shortage-store-detail"><label class="shortage-store-detail-title"><input type="checkbox" data-shortage-select data-store="${escapeHtml(row.store_code)}" data-sku="${escapeHtml(row.sku)}" aria-label="選取${escapeHtml(row.store_code)} ${escapeHtml(row.sku)}"${disabled}><strong>${escapeHtml(row.store_code)}</strong><span>${escapeHtml(handlingLabel(row))}</span></label><p class="budget-note">${escapeHtml(row.product_name)}・補貨需要日（週調撥下一輪到店日）：${escapeHtml(row.needed_by || "待確認")}</p><dl class="shortage-store-facts">${facts.map(([label, value]) => `<div><dt>${label}</dt><dd>${formatNumber(value)}</dd></div>`).join("")}</dl><div class="shortage-actions"><button type="button" data-shortage-mode="merge_next" data-store="${escapeHtml(row.store_code)}" data-sku="${escapeHtml(row.sku)}" class="${row.handling_mode === "merge_next" ? "is-selected" : ""}"${disabled}>併入下一張</button><button type="button" data-shortage-mode="new_order" data-store="${escapeHtml(row.store_code)}" data-sku="${escapeHtml(row.sku)}" class="${row.handling_mode === "new_order" ? "is-selected" : ""}"${disabled}>建立補採新單</button><button type="button" data-shortage-close="resolved" data-store="${escapeHtml(row.store_code)}" data-sku="${escapeHtml(row.sku)}"${disabled}>已補配結案</button><button type="button" data-shortage-close="cancelled" data-store="${escapeHtml(row.store_code)}" data-sku="${escapeHtml(row.sku)}"${disabled}>取消需求</button></div></article>`;
    };
    elements.storeShortageRows.innerHTML = groups.map(group => {
      const stores = group.stores.map(store => {
        const quantity = group.rows.filter(row => row.store_code === store).reduce((sum, row) => sum + Math.max(0, Number(row.unfilled_quantity || 0) - Number(row.fulfilled_quantity || 0)), 0);
        return `<span class="shortage-store-chip">${escapeHtml(store)}：${formatNumber(quantity)}件</span>`;
      }).join("");
      return `<article class="shortage-product-card"><div class="shortage-product-heading"><label class="shortage-product-identity"><input type="checkbox" data-shortage-product-select="${escapeHtml(group.sku)}" aria-label="選取${escapeHtml(group.sku)}全部門市需求"${canDecide ? "" : " disabled"}><span><strong>${escapeHtml(group.sku)}</strong><span>${escapeHtml(group.name)}</span></span></label><strong class="shortage-product-total">待補配 ${formatNumber(group.transferRemaining)}件</strong></div><div class="shortage-product-facts"><div><span>缺貨門市（待補配量）</span><div class="shortage-store-list">${stores}</div></div><div><span>補貨需要日（最早）</span><strong>${escapeHtml(group.earliestNeededBy || "待確認")}</strong></div></div>${shortageBatch.renderPendingInfo(group.sku, state.pendingPurchaseSnapshot, escapeHtml)}<details class="shortage-product-details"><summary>查看／處理 ${group.rows.length}筆門市明細</summary><p>各店狀態與到店日可能不同；勾選商品會選取其全部門市需求，亦可逐店勾選後使用上方批次處理。</p><div class="shortage-store-details">${group.rows.map(detailRow).join("")}</div></details></article>`;
    }).join("");
    elements.storeShortageSelectAll.disabled = !canDecide || rows.length === 0;
    updateStoreShortageSelection();
    elements.runShortageOrder.disabled = !rows.some((row) => row.handling_mode === "new_order" && shortageBatch.remainingNeed(row) > 0) || !requirementsReady();
  }
  async function loadStoreShortageNeeds() {
    try {
      const response = await fetch("/api/procurement/store-shortages", { headers: { Accept: "application/json" }, cache: "no-store" });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
      state.storeShortageNeeds = result.rows || [];
      state.pendingPurchaseSnapshot = result.pendingSnapshot || { available: false };
      state.storeShortagePermissions = result.permissions || { canDecide: false };
      renderStoreShortageNeeds();
      elements.storeShortageStatus.textContent = state.storeShortageNeeds.length ? "請先選擇處理方式；已選擇的最新版需求會在本次計算與未到貨量交叉檢查。" : "目前沒有已由總部核准、仍未配足的門市需求。";
    } catch (error) {
      state.storeShortageNeeds = [];
      state.pendingPurchaseSnapshot = { available: false, error: "ERP未交資料讀取失敗，請重新整理。" };
      state.storeShortagePermissions = { canDecide: false };
      renderStoreShortageNeeds();
      elements.storeShortageStatus.textContent = `門市未配需求同步失敗：${error.message}`;
    }
  }
  async function decideStoreShortage(event) {
    if (state.shortageBulkBusy) return;
    const closeButton = event.target.closest("[data-shortage-close]");
    if (closeButton) {
      const actionLabel = closeButton.dataset.shortageClose === "resolved" ? "已補配結案" : "取消需求";
      const reason = globalThis.prompt(`請輸入${closeButton.dataset.store}／${closeButton.dataset.sku}${actionLabel}的原因：`, "");
      if (!reason?.trim()) return;
      closeButton.disabled = true;
      try {
        await postJson(`/api/procurement/store-shortages/${encodeURIComponent(closeButton.dataset.store)}/${encodeURIComponent(closeButton.dataset.sku)}/close`, { resolutionType: closeButton.dataset.shortageClose, reason: reason.trim() });
        await loadStoreShortageNeeds();
        if (state.analysis || state.monthEndWorkbook) invalidateAnalysis();
        elements.storeShortageStatus.textContent = `${closeButton.dataset.store}／${closeButton.dataset.sku}已${actionLabel}，並保留結案紀錄。`;
      } catch (error) {
        closeButton.disabled = false;
        elements.storeShortageStatus.textContent = `結案失敗：${error.message}`;
      }
      return;
    }
    const button = event.target.closest("[data-shortage-mode]");
    if (!button) return;
    button.disabled = true;
    try {
      await postJson(`/api/procurement/store-shortages/${encodeURIComponent(button.dataset.store)}/${encodeURIComponent(button.dataset.sku)}`, { handlingMode: button.dataset.shortageMode }, {}, "PUT");
      await loadStoreShortageNeeds();
      if (state.analysis || state.monthEndWorkbook) invalidateAnalysis();
      elements.storeShortageStatus.textContent = "處理方式已儲存；請重新產生採購建議，系統會用最新版需求防重計算。";
    } catch (error) {
      button.disabled = false;
      elements.storeShortageStatus.textContent = `處理方式儲存失敗：${error.message}`;
    }
  }

  function confirmStoreShortageBulk(actionLabel, count, needsReason, previousReason = "", notice = "") {
    const dialog = get("#shortage-bulk-confirm");
    if (dialog.open) return Promise.resolve(null);
    get("#shortage-bulk-confirm-title").textContent = `${actionLabel}・${count}項`;
    get("#shortage-bulk-confirm-notice").textContent = notice || "僅處理本次勾選的門市與品號；保留逐筆處理紀錄。";
    const input = get("#shortage-bulk-reason"); input.value = previousReason; input.required = needsReason;
    get("#shortage-bulk-reason-label").hidden = !needsReason;
    dialog.returnValue = "";
    return new Promise(resolve => {
      dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm" ? { reason: input.value.trim() } : null), { once: true });
      dialog.showModal();
    });
  }
  function renderShortageBulkBusy(busy) {
    state.shortageBulkBusy = busy;
    elements.storeShortageBatchBar.querySelectorAll("button, input").forEach(item => { item.disabled = busy; });
    elements.storeShortageRows.querySelectorAll("button, input").forEach(item => { item.disabled = busy || !state.storeShortagePermissions?.canDecide; });
    updateStoreShortageSelection();
    get("#shortage-batch-retry").disabled = busy || !state.shortageBulkRetry || !state.storeShortagePermissions?.canDecide;
  }
  async function runStoreShortageBatch(operation) {
    if (state.shortageBulkBusy || !state.storeShortagePermissions?.canDecide) return;
    renderShortageBulkBusy(true);
    if (!await checkRuntimeVersion()) { renderShortageBulkBusy(false); return; }
    get("#shortage-batch-retry").hidden = true;
    state.shortageBulkRetry = null;
    let results = [];
    try {
      results = await shortageBatch.run({
        items: operation.items,
        shouldContinue: () => !state.runtimeOutdated,
        onProgress: p => { elements.storeShortageStatus.textContent = `「${operation.actionLabel}」已處理${p.completed}／${p.total}項：成功${p.success}、失敗${p.failed}、結果待確認${p.uncertain}；執行中${p.active}、尚未送出${p.remaining}。請保留本分頁。`; },
        execute: item => shortageBatch.requestJson(`/api/procurement/store-shortages/${encodeURIComponent(item.storeCode)}/${encodeURIComponent(item.sku)}${operation.resolutionType ? "/close" : ""}`, operation.resolutionType ? { resolutionType: operation.resolutionType, reason: operation.reason } : { handlingMode: operation.mode }, operation.resolutionType ? "POST" : "PUT")
      });
      const unsuccessful = results.filter(result => result.status !== "success");
      state.shortageBulkRetry = unsuccessful.length ? { ...operation, results: unsuccessful } : null;
      // 刷新失敗時保留失敗項與訊息，不把同步失敗當作全部完成。
      const latest = await shortageBatch.requestJson("/api/procurement/store-shortages", null, "GET");
      if (!Array.isArray(latest.rows)) throw new Error("待辦回應格式錯誤，尚未確認最新結果");
      state.storeShortageNeeds = latest.rows; state.storeShortagePermissions = latest.permissions || { canDecide: false };
      renderStoreShortageNeeds();
      const uncertain = unsuccessful.filter(r => r.status === "uncertain").length;
      elements.storeShortageStatus.textContent = `「${operation.actionLabel}」成功${results.length - unsuccessful.length}項；失敗或未送出${unsuccessful.length - uncertain}項；結果待確認${uncertain}項。${unsuccessful.length ? unsuccessful.slice(0, 3).map(r => `${r.item.storeCode}／${r.item.sku}：${r.error}`).join("；") : "已同步最新待辦並保留逐筆稽核紀錄。"}`;
    } catch (error) {
      elements.storeShortageStatus.textContent = `批次結果／待辦同步未完成：${error.message}。已完成項目不會回滾；請重新確認待辦後處理剩餘項。`;
    } finally {
      if (results.some(r => r.status === "success" || r.status === "uncertain") && (state.analysis || state.monthEndWorkbook)) invalidateAnalysis();
      renderShortageBulkBusy(false);
      get("#shortage-batch-retry").hidden = !state.shortageBulkRetry;
    }
  }
  async function retryStoreShortageBatch() {
    if (state.shortageBulkBusy || !state.shortageBulkRetry || !state.storeShortagePermissions?.canDecide) return;
    renderShortageBulkBusy(true);
    if (!await checkRuntimeVersion()) { renderShortageBulkBusy(false); return; }
    const operation = state.shortageBulkRetry;
    try {
      const latest = await shortageBatch.requestJson("/api/procurement/store-shortages", null, "GET");
      if (!Array.isArray(latest.rows)) throw new Error("待辦回應格式錯誤，尚未重送");
      const plan = shortageBatch.retryPlan(operation.results, latest.rows, Boolean(operation.resolutionType));
      if (!Array.isArray(latest.rows)) throw new Error("待辦回應格式錯誤，尚未確認最新結果");
      state.storeShortageNeeds = latest.rows; state.storeShortagePermissions = latest.permissions || { canDecide: false };
      renderStoreShortageNeeds();
      if (!plan.items.length) {
        elements.storeShortageStatus.textContent = `重新確認：${plan.alreadyClosed}項已不在待辦，不再重送；${plan.changed.length}項來源已變更，請重新勾選確認；${plan.uncertain.length}項先前結果待確認，未自動重送。`;
        state.shortageBulkRetry = null; get("#shortage-batch-retry").hidden = true;
        return;
      }
      const confirmation = await confirmStoreShortageBulk(`重試${operation.actionLabel}`, plan.items.length, Boolean(operation.resolutionType), operation.reason, `已不在待辦${plan.alreadyClosed}項、來源變更${plan.changed.length}項、結果待確認${plan.uncertain.length}項都不會重送。只處理仍有效的失敗／未送出項。`);
      if (!confirmation) return;
      renderShortageBulkBusy(false);
      await runStoreShortageBatch({ ...operation, items: plan.items, reason: confirmation.reason });
    } catch (error) { elements.storeShortageStatus.textContent = `重試前同步失敗：${error.message}；尚未重送。`; }
    finally { renderShortageBulkBusy(false); }
  }
  async function batchDecideStoreShortages(button) {
    if (state.shortageBulkBusy) return;
    const selected = selectedStoreShortageKeys();
    if (!selected.length) return;
    const mode = button.dataset.shortageBulkMode;
    const resolutionType = button.dataset.shortageBulkClose;
    const actionLabel = mode === "merge_next" ? "併入下一張採購" : mode === "new_order" ? "建立補採新單" : resolutionType === "resolved" ? "已補配結案" : "取消需求";
    const confirmation = await confirmStoreShortageBulk(actionLabel, selected.length, Boolean(resolutionType));
    if (!confirmation || (resolutionType && !confirmation.reason)) return;
    await runStoreShortageBatch({ items: selected, mode, resolutionType, actionLabel, reason: confirmation.reason });
  }

  async function savePendingSnapshot(pendingReports) {
    const pending = core.aggregatePendingReports(pendingReports);
    const rows = [...pending.bySku.values()].map((row) => ({
      sku: row.sku, productName: row.name || "", pendingQuantity: row.quantity,
      expectedDeliveryDate: (row.deliveries || []).map((item) => item.deliveryDate).filter(Boolean).sort()[0] || "",
      orders: (row.orders || []).map(item => ({ quantity: item.quantity, documentCode: item.documentCode || "", deliveryDate: item.deliveryDate || null }))
    }));
    await postJson("/api/procurement/pending-purchase-snapshot", { sourceDate: elements.pendingDate.value, rows }, { "X-Procurement-Version": APP_VERSION }, "PUT");
    await loadStoreShortageNeeds();
  }
  async function syncErpReconciliations(pendingReports) {
    const response = await fetch("/api/procurement/erp-reconciliation-references", { headers: { Accept: "application/json" }, cache: "no-store" });
    const referenceResult = await response.json();
    if (!response.ok || !Array.isArray(referenceResult.references)) throw new Error(referenceResult.error || "無法取得跨月份ERP收貨比對清單，請保留檔案後重試。");
    const orders = core.buildErpReconciliationOrders(pendingReports, referenceResult.references);
    if (!orders.length) return { pendingCount: 0, missing: [] };
    // Existing API accepts up to 200 documents. Match registered references only.
    if (orders.length > 200) throw new Error("本次ERP收貨比對超過200張單，請依期間拆分完整採購來源後重試。");
    const result = await postJson("/api/procurement/erp-reconciliations", { orders });
    const pendingCount = (result.results || []).filter((row) => row.status === "pending").length;
    const missing = (result.results || []).filter((row) => row.status === "missing_baseline").map((row) => row.erpReference);
    await loadLedger();
    const messages = [];
    if (pendingCount) messages.push(`完整採購檔已找到${pendingCount}筆ERP內容差異，請在「ERP差異待確認」逐筆填寫原因後更新台帳。`);
    if (missing.length) messages.push(`ERP差異比對提醒：${missing.join("、")}缺少舊版逐品項基準，已略過這些單據，本次採購建議仍正常完成。請在「補登已採購單」重新匯入原始ERP採購檔；系統核對單號與總額後，只補回明細，不會重複占用額度。`);
    if (messages.length) setWorkflowStatus(messages.join(" "), "error");
    return { pendingCount, missing };
  }
  async function connectGoogle() {
    if (state.googleConnecting) return;
    state.googleConnecting = true;
    elements.googleConnect.disabled = true; elements.summaryAuthConnect.disabled = true;
    elements.googleAuthStatus.textContent = "正在等待公司 Google 授權…"; elements.sourceStatus.textContent = "正在等待公司 Google 授權…";
    let authorized = false;
    try {
      googleSources.initialize(state.config.googleOAuthClientId);
      await googleSources.authorize();
      authorized = await checkSummaryAuthorization(state.pendingSummaryAction);
      if (!authorized) return;
      elements.autoSource.disabled = false;
      elements.sourceStatus.textContent = "授權完成；授權只保存在目前分頁。";
      elements.sourceStatus.className = "result-alert";
    } catch (error) {
      clearSummaryAuthorization();
      elements.sourceStatus.textContent = error.message; elements.sourceStatus.className = "result-alert error";
      requestSummaryAuthorization(`Google 授權未完成：${error.message}。回匯與已完成的核准仍保留，可再次授權後接續。`, state.pendingSummaryAction);
    } finally {
      state.googleConnecting = false; elements.googleConnect.disabled = false; elements.summaryAuthConnect.disabled = false;
      renderGoogleAuthorizationStatus(); updateModelControls();
    }
    if (!authorized) return;
    const action = state.pendingSummaryAction;
    state.pendingSummaryAction = null;
    if (action) {
      if (!action.isCurrent()) { setWorkflowStatus("授權已完成，但操作批次或回匯內容已變更；請確認目前資料後重新按核准或重送。", "warning"); return; }
      if (!await checkRuntimeVersion()) return;
      await action.run();
      return;
    }
    // 補授權本身不代表核准，也不自動重送其他批次。
    await loadApprovedSeasonalModel().catch((error) => { elements.sourceStatus.textContent = `Google 已授權；季節模型讀取失敗：${error.message}`; });
  }
  async function loadAutomaticSources() {
    resetSourceProgress();
    setAutomaticSourceBusy(true, "正在取得 4 項最新資料…");
    elements.sourceStatus.textContent = "已開始唯讀取得固定 Google 資料；下方會逐項顯示進度與結果。";
    elements.sourceStatus.className = "result-alert";
    let completed = false;
    try {
      const sources = await googleSources.loadAll(state.config, XLSX, ({ id, status, message }) => updateSourceProgress(id, status, message));
      let masterValidation;
      try {
        masterValidation = validateAutoMaster(await readWorkbook(sources.master.file));
        updateSourceProgress("master", "success", "已取得並通過格式檢核");
      } catch (error) {
        const sourceError = identifySourceError(error, "master", "檔案格式檢核");
        updateSourceProgress("master", "error", `檔案格式檢核失敗：${sourceError.message}`);
        throw sourceError;
      }
      state.masterFile = sources.master.file; state.masterWorkbook = null; state.marketingFile = sources.marketingFile;
      state.consignmentWorkbook = sources.puyoumaWorkbook; state.consignmentFile = null;
      state.lirongConsignmentWorkbook = sources.lirongWorkbook; state.lirongConsignmentFile = null;
      state.sourceMetadata = sources;
      const optionalWarnings = [...(sources.optionalFailures || [])];
      let puyouma;
      try {
        if (!state.consignmentWorkbook) throw new Error("固定來源未取得");
        puyouma = core.parseConsignmentWorkbook(state.consignmentWorkbook, XLSX, { asOfDate: elements.consignmentDate.value || today() });
      } catch (error) {
        const sourceError = identifySourceError(error, "puyouma", "內容解析");
        optionalWarnings.push(sourceError);
        puyouma = unavailableConsignmentSource("普優瑪寄庫表", sourceError.message);
        updateSourceProgress("puyouma", "error", `未驗證但可繼續：${sourceError.message}`);
      }
      let lirong;
      try {
        if (!state.lirongConsignmentWorkbook) throw new Error("固定來源未取得");
        lirong = core.parseLirongConsignmentWorkbook(state.lirongConsignmentWorkbook, XLSX, { asOfDate: elements.consignmentDate.value || today() });
      } catch (error) {
        const sourceError = identifySourceError(error, "lirong", "內容解析");
        optionalWarnings.push(sourceError);
        lirong = unavailableConsignmentSource("力榮寄庫表", sourceError.message);
        updateSourceProgress("lirong", "error", `未驗證但可繼續：${sourceError.message}`);
      }
      if (!puyouma.unavailable && !puyouma.styleAudit.pinkDetected) {
        updateSourceProgress("puyouma", "error", "未辨識粉紅排程格式");
        const sourceError = identifySourceError(new Error("未辨識到粉紅排程格式，寄庫量改為未驗證"), "puyouma", "內容規則檢核");
        optionalWarnings.push(sourceError);
        puyouma = unavailableConsignmentSource("普優瑪寄庫表", sourceError.message);
      }
      updateSourceProgress("marketing", "success", "已取得並完成內容驗證");
      if (!puyouma.unavailable) updateSourceProgress("puyouma", "success", `已取得並讀取${puyouma.records.length}列`);
      if (!lirong.unavailable) updateSourceProgress("lirong", "success", `已取得並讀取${lirong.records.length}列；採用「${lirong.currentHeader}」${lirong.corrections.length ? `；${lirong.corrections.join("、")}` : ""}`);
      elements.masterFileName.textContent = `自動：${sources.master.metadata.name}・${sourceProof(sources.master.metadata.id, sources.master.metadata)}`;
      elements.marketingFileName.textContent = `自動：整體行銷策略・${sourceProof(sources.marketingMetadata.fileId, sources.marketingMetadata)}`;
      elements.consignmentFileName.textContent = puyouma.unavailable ? `未驗證：${puyouma.unavailableReason}` : `自動：${sources.puyoumaMetadata.sheets.join("／")}，共${puyouma.records.length}列・${sourceProof(sources.puyoumaMetadata.spreadsheetId, sources.puyoumaMetadata)}`;
      elements.lirongConsignmentFileName.textContent = lirong.unavailable ? `未驗證：${lirong.unavailableReason}` : `自動：${sources.lirongMetadata.selectedSheet || lirong.sheetName || "力榮寄庫"}，共${lirong.records.length}列・採用「${lirong.currentHeader}」・${sourceProof(sources.lirongMetadata.spreadsheetId, sources.lirongMetadata)}`;
      const validationMessage = masterValidation.invalidCount
        ? `固定 Google 資料源已完成格式檢核；${masterValidation.hardInvalidCount}列缺供應商、正數進貨價或MOQ並停止自動採購，${masterValidation.statusReviewCount}列貨品狀態空白仍顯示試算建議；僅提示主檔待補，未改量不需原因。`
        : "固定 Google 資料源已完成格式檢核；本次採用自動來源。";
      elements.sourceStatus.textContent = optionalWarnings.length
        ? `${validationMessage} 寄庫來源警示：${[...new Set(optionalWarnings.map((item) => `${item.sourceLabel || "寄庫表"}－${item.message}`))].join("；")}。一般採購建議仍可產生，但寄庫現貨、缺口、可拉貨量及寄庫建議標示為未驗證，不會把缺值當成0。`
        : validationMessage;
      elements.sourceStatus.className = `result-alert ${masterValidation.invalidCount || optionalWarnings.length ? "warn" : ""}`.trim();
      completed = true; invalidateAnalysis(); updateReadyState();
    } catch (error) {
      const hasPreviousSources = Boolean(state.sourceMetadata && state.masterFile && state.consignmentWorkbook && state.lirongConsignmentWorkbook);
      elements.sourceStatus.textContent = automaticSourceFailureMessage(error, hasPreviousSources);
      elements.sourceStatus.className = `result-alert ${hasPreviousSources ? "warn" : "error"}`;
    } finally {
      setAutomaticSourceBusy(false, completed ? "重新取得最新資料" : "重試取得最新資料");
      if (!googleSources.token()) {
        state.googleAuthorized = false;
        elements.autoSource.disabled = true;
        elements.googleConnect.disabled = false;
        renderGoogleAuthorizationStatus();
      }
    }
  }
  function unavailableConsignmentSource(label, reason) {
    return {
      unavailable: true, dataAvailable: false, unavailableReason: `${label}：${reason}`,
      records: [], bySku: new Map(), exceptions: [], confirmedExclusions: [],
      styleAudit: { pinkDetected: false, pinkCells: 0 }
    };
  }
  function supplierCatalog(analysis = state.analysis) {
    return core.supplierSelectionCatalog(
      analysis,
      state.procurementRules?.suppliers || core.SUPPLIER_RULES,
      state.procurementRules?.featuredSuppliers || core.PRIMARY_SUPPLIERS
    );
  }
  function canonicalSupplierName(value) {
    const name = String(value || "").trim();
    return core.findSupplierRule(name, state.procurementRules?.suppliers || core.SUPPLIER_RULES)?.name || name;
  }
  function supplierNames(analysis) {
    return supplierCatalog(analysis).all.map((item) => item.name);
  }
  function positiveSupplierNames(analysis = state.analysis) {
    return supplierCatalog(analysis).all.filter((item) => item.suggestedCount > 0).map((item) => item.name);
  }
  function workUnitRows(unit, rows = state.analysis?.suggestedRows || []) {
    return rows.filter((row) => core.rowMatchesProcurementWorkUnit(row, unit));
  }
  function analysisBaselineRows(analysis = state.analysis) {
    const bySku = new Map();
    (analysis?.manualAdditionCatalog?.rows || []).forEach((row) => bySku.set(core.normalizeSku(row?.sku), row));
    (analysis?.rows || []).forEach((row) => bySku.set(core.normalizeSku(row?.sku), row));
    return [...bySku.values()];
  }
  function workUnitBaselineRows(unit, analysis = state.analysis) {
    return analysisBaselineRows(analysis).filter((row) => core.rowMatchesProcurementWorkUnit(row, unit));
  }
  function workUnitMemberIds(unit) {
    if (!unit) return [];
    return Array.isArray(unit.memberIds) && unit.memberIds.length ? unit.memberIds : (unit.id ? [unit.id] : []);
  }
  function effectiveDraftWorkUnitIds(draft) {
    const selectedIds = workUnitMemberIds(draft?.activeWorkUnit);
    const reviewRows = draft?.review?.rows || draft?.firstReview?.rows;
    if (!Array.isArray(reviewRows)) return selectedIds;
    return core.procurementWorkUnitIdsForReview(reviewRows, analysisBaselineRows(draft?.analysis));
  }
  function ledgerStage(batch) {
    return ({ pending_approval: "pending_approval", approved: "approved", erp_created: "erp_created", received: "erp_created" })[batch?.status] || "analysis";
  }
  function workUnitContinuation(unit) {
    return core.procurementWorkUnitContinuation(state.analysis, unit, state.ledger?.batches || [], state.parentBatchId, state.workflowDrafts);
  }
  function planningWorkUnits() {
    return core.listProcurementWorkUnits(state.analysis).map(unit => {
      const continuation = workUnitContinuation(unit);
      return continuation ? { ...unit, ...continuation, originalSkuCount: unit.skuCount, continuation: true } : unit;
    });
  }
  function draftSelectedUnit(draft, unit) {
    if (draft.activeWorkUnit) return workUnitMemberIds(draft.activeWorkUnit).includes(unit.id);
    return String(draft.workUnitLabel || "").includes(unit.label);
  }
  function workUnitDraft(unit) {
    const continuation = workUnitContinuation(unit);
    const locals = state.workflowDrafts.filter((row) => row.parentBatchId === state.parentBatchId && effectiveDraftWorkUnitIds(row).includes(unit.id) && (!continuation || draftSelectedUnit(row, unit)));
    const local = locals.find(row => draftSelectedUnit(row, unit));
    if (local) return local;
    const shared = state.sharedDrafts.find((row) => row.parentBatchId === state.parentBatchId && (row.workUnitIds || []).includes(unit.id) && draftSelectedUnit(row, unit));
    if (shared) return { ...shared, sharedMetadataOnly: true, activeWorkUnit: { id: unit.id, memberIds: [unit.id], label: unit.label } };
    const ledger = !continuation && (state.ledger?.batches || []).find((row) => row.parent_batch_id === state.parentBatchId && (row.work_unit_ids || []).includes(unit.id) && row.status !== "revoked");
    return ledger ? { id: ledger.id, batchId: ledger.id, stage: ledgerStage(ledger), activeWorkUnit: { id: unit.id, memberIds: [unit.id], label: unit.label } } : locals[0] || null;
  }
  function matchingDraftWorkUnitIds(draft) {
    const ids = draft?.workUnitIds || effectiveDraftWorkUnitIds(draft);
    return Array.isArray(ids) ? ids : [];
  }
  function existingDraftForSelectedUnits(units) {
    const selectedIds = new Set(units.map((unit) => unit.id));
    const overlaps = (draft) => units.some(unit => matchingDraftWorkUnitIds(draft).includes(unit.id) && (!workUnitContinuation(unit) || draftSelectedUnit(draft, unit)));
    const local = state.workflowDrafts.find((draft) => draft.parentBatchId === state.parentBatchId && overlaps(draft));
    if (local) return local;
    const shared = state.sharedDrafts.find((draft) => draft.parentBatchId === state.parentBatchId && overlaps(draft));
    return shared ? { ...shared, sharedMetadataOnly: true } : null;
  }
  function newestParentForCurrentPeriod() {
    const currentKey = `${elements.month.value}::${elements.checkpoint.value}`;
    const parents = [
      ...(state.latestSharedParent?[state.latestSharedParent]:[]),
      ...state.workflowDrafts.filter(isParentWorkflowDraft),
      ...state.sharedDrafts.filter((draft) => draft.stage === "analysis" && (!draft.workUnitLabel || draft.workUnitLabel === "尚未選擇審核單位"))
    ].filter((draft) => parentDraftKey(draft) === currentKey);
    return parents.sort((left, right) => String(parentCreatedAt(right)).localeCompare(String(parentCreatedAt(left))))[0] || null;
  }
  function sharedParentsForCurrentPeriod() {
    const currentKey = `${elements.month.value}::${elements.checkpoint.value}`;
    return [...new Map([...state.sharedDrafts,...(state.latestSharedParent?[state.latestSharedParent]:[])].map(d=>[d.id,d])).values()].filter((draft) => draft.stage === "analysis"
      && (!draft.workUnitLabel || draft.workUnitLabel === "尚未選擇審核單位")
      && parentDraftKey(draft) === currentKey);
  }
  function crossParentWorkUnitDraft(units) {
    const selectedIds = new Set(units.map((unit) => unit.id));
    const currentPeriod = `${elements.month.value}::${elements.checkpoint.value}`;
    const drafts = [...state.workflowDrafts, ...state.sharedDrafts].filter((draft) => {
      if (!draft || isParentWorkflowDraft(draft) || draft.parentBatchId === state.parentBatchId) return false;
      if (parentDraftKey(draft) !== currentPeriod) return false;
      return matchingDraftWorkUnitIds(draft).some((id) => selectedIds.has(id));
    });
    return drafts.sort((left, right) => String(right.updatedAt || "").localeCompare(String(left.updatedAt || "")))[0] || null;
  }
  function combinedWorkUnit(units) {
    const sorted = [...units].sort((left, right) => left.label.localeCompare(right.label, "zh-Hant"));
    const memberIds = sorted.map((unit) => unit.id);
    const suppliers = [...new Set(sorted.map((unit) => canonicalSupplierName(unit.supplier)))];
    return {
      id: `GROUP::${memberIds.join("||")}`,
      memberIds,
      suppliers,
      supplier: suppliers[0] || "",
      label: sorted.map((unit) => unit.label).join("＋"),
      excludedSkus: [...new Set(sorted.flatMap(unit => unit.excludedSkus || []))],
      skuCount: sorted.reduce((sum, unit) => sum + Number(unit.skuCount || 0), 0),
      quantity: sorted.reduce((sum, unit) => sum + Number(unit.quantity || 0), 0),
      amount: sorted.reduce((sum, unit) => sum + Number(unit.amount || 0), 0)
    };
  }
  function renderWorkUnitDashboard() {
    if(state.analysis?.meta?.newProductOrigin&&state.activeWorkUnit){const origin=state.analysis.meta.newProductOrigin;const note=document.createElement('p');note.textContent=`獨立新品子批次 ${state.draftId}；原母批次 ${origin.id}，庫存截至${origin.sourceDates['庫存']}。僅本次新品進行回匯與核准；原母批次不改。`;elements.workUnitList.replaceChildren(note);for(const r of origin.supplements||[]){const p=document.createElement('p');p.textContent=`${r.sku}補充依據：可用庫存${r.inventoryQty}件（${r.inventoryDate}）、ERP已下單未交${r.pendingQty}件（${r.pendingDate}）；來源${r.source}，由${r.confirmedBy}於${forecastTime(r.confirmedAt)}核對。`;elements.workUnitList.append(p);}elements.workUnitTotal.textContent=`新品 ${state.activeWorkUnit.skuCount}個SKU・${formatCurrency(state.activeWorkUnit.amount)}`;elements.workUnitSelectionStatus.textContent=state.activeWorkUnit.label;elements.download.textContent='下載新品子批次審核表';elements.download.disabled=!!state.recommendationDownloading||!!state.returnScope;return;}
    if (!elements.workUnitList || !elements.workUnitTotal) return;
    const units = state.analysis ? planningWorkUnits() : [];
    const total = units.reduce((sum, unit) => sum + Number(unit.amount || 0), 0);
    elements.workUnitTotal.textContent = units.length ? `${units.length}個審核單位・${formatCurrency(total)}` : "產生建議後顯示";
    const activeIds = new Set(workUnitMemberIds(state.activeWorkUnit));
    const fragment = document.createDocumentFragment();
    units.forEach((unit) => {
      const draft = workUnitDraft(unit);
      const selected = state.selectedWorkUnitIds.has(unit.id);
      const card = document.createElement("article"); card.className = `work-unit-card ${activeIds.has(unit.id) ? "is-active" : ""} ${selected ? "is-selected" : ""}`.trim();
      const heading = document.createElement("label"); heading.className = "work-unit-card-heading";
      const checkbox = document.createElement("input"); checkbox.type = "checkbox"; checkbox.checked = selected; checkbox.disabled = Boolean(draft);
      checkbox.setAttribute("aria-label", `選擇${unit.label}`);checkbox.disabled=!!state.recommendationDownloading;
      const title = document.createElement("strong"); title.textContent = unit.label;
      heading.append(checkbox, title);
      const detail = document.createElement("small"); detail.textContent = `${formatNumber(unit.skuCount)}個SKU・${formatNumber(unit.quantity)}件・${formatCurrency(unit.amount)}`;
      const status = document.createElement("span"); status.className = "work-unit-status"; status.textContent = draft ? workflowStageLabel(draft.stage) : unit.continuation ? `部分品項已處理，剩餘${unit.skuCount}項可接續` : "尚未開始";
      checkbox.addEventListener("change", () => {
        if (checkbox.checked) state.selectedWorkUnitIds.add(unit.id); else state.selectedWorkUnitIds.delete(unit.id);
        state.activeWorkUnit = null; state.returnScope = null; state.draftId = ""; state.draftStage = "";
        const selectedUnits = units.filter((item) => state.selectedWorkUnitIds.has(item.id));
        state.selectedSuppliers = new Set(selectedUnits.map((item) => canonicalSupplierName(item.supplier)));
        updateSupplierChecks(); resetReviewWorkflow("已更新分批範圍；確認勾選後，可直接在此下載本批Excel。"); renderWorkUnitDashboard();
      });
      card.append(heading, detail, status);
      if (unit.continuation) {
        const note = document.createElement("small");
        note.textContent = `已排除${unit.excludedSkus.length}項；原分類${unit.originalSkuCount}項。${unit.sources.map(source => `${source.sku}：${source.quantity}件，${source.erpReference || source.batchId}`).join("；")}。本卡數量與金額僅為剩餘原建議，不追加已處理品項的差額。`;
        card.append(note);
      }
      if (draft && !draft.sharedMetadataOnly && draft.analysis) {
        const button = document.createElement("button"); button.type = "button"; button.className = activeIds.has(unit.id) ? "primary-button" : "secondary-button";
        button.textContent = "開啟此批次";
        button.addEventListener("click", () => restoreWorkflowDraft(draft));
        card.append(button);
      } else if (draft?.sharedMetadataOnly) {
        const button = document.createElement("button"); button.type = "button"; button.className = "secondary-button";
        button.textContent = "開啟此批次";
        button.addEventListener("click", async () => { try { await openSharedWorkflowDraft(draft.id); } catch (error) { setWorkflowStatus(`無法開啟公司共用批次：${error.message}`, "error"); } });
        card.append(button);
      }
      fragment.appendChild(card);
    });
    elements.workUnitList.replaceChildren(fragment);
    const selectedUnits = units.filter((unit) => state.selectedWorkUnitIds.has(unit.id));
    const selectedAmount = selectedUnits.reduce((sum, unit) => sum + Number(unit.amount || 0), 0);
    elements.workUnitSelectionStatus.textContent = selectedUnits.length
      ? `已選${selectedUnits.length}個審核單位・${formatNumber(selectedUnits.reduce((sum, unit) => sum + Number(unit.skuCount || 0), 0))}個SKU・${formatCurrency(selectedAmount)}`
      : "請勾選一個或多個審核單位；下載完成後會自動清空，避免帶入下一批。";
    elements.download.disabled = !!state.parentSnapshotSaving || !!state.recommendationDownloading || !selectedUnits.length || Boolean(state.activeWorkUnit && state.returnScope);
    elements.download.textContent = selectedUnits.length ? `下載已選${selectedUnits.length}個單位的本批報表` : "勾選後下載本批報表";
  }
  async function startSelectedWorkUnits() {
    if(state.parentSnapshotSaving){setRecommendationDownloadStatus("完整母批次正在保存，請稍候；保存完成後即可下載，不需重新計算。","warning");return;}
    if(state.recommendationDownloading)return;
    state.recommendationDownloading=true;
    const button=elements.download;button.disabled=true;button.setAttribute('aria-busy','true');
    const sourceNode=get('#recommendation-download-source');if(sourceNode){sourceNode.hidden=false;sourceNode.textContent=`本次母批次：${state.parentBatchId||state.draftId||'尚未取得編號'}；分析月份：${elements.month.value}；庫存截止：${elements.inventoryDate?.value||'未記錄'}；銷售截止：${elements.salesDate?.value||'未記錄'}。`;}
    recommendationDownloadProgress('確認工具版本與所選批次');
    try { renderWorkUnitDashboard();await runSelectedWorkUnitsDownload(); }
    catch(error) { setWorkflowStatus(`下載未完成（${state.recommendationDownloadStage||'來源核對'}）：${error.message||'未知錯誤'}。原批次資料保留，請依提示修正後重試。`,'error'); }
    finally { state.recommendationDownloading=false;button.removeAttribute('aria-busy');try{renderWorkUnitDashboard();}catch(error){setRecommendationDownloadStatus(`無法更新下載狀態：${error.message}。請保留原頁資料。`,'error');} }
  }
  async function runSelectedWorkUnitsDownload() {
    if(state.analysis?.meta?.newProductOrigin&&state.activeWorkUnit){if(!await recommendationDownloadGate()||state.returnScope)return;try{await assertNewProductNotCommitted(state.analysis.meta.newProductOrigin,state.analysis.rows);await downloadRecommendation();}catch(error){setWorkflowStatus(`新品子批次下載停止：${error.message}`,'error');}return;}
    if (!await recommendationDownloadGate()) return;
    recommendationDownloadProgress('核對最新公司台帳');
    if (!await loadLedger()) { setWorkflowStatus(`無法核對最新已處理品項，已停止建立分批；${elements.ledgerStatus?.textContent||'請先重新整理公司台帳。'}`, "error"); return; }
    const units = planningWorkUnits().filter((unit) => state.selectedWorkUnitIds.has(unit.id));
    if (!units.length) { setWorkflowStatus("核對後沒有可下載的審核單位；可能已處理或範圍已更新，請重新確認卡片及勾選內容。", "warning"); return; }
    const committed = units.map(unit => workUnitDraft(unit)).find(draft => draft && !draft.analysis && !draft.sharedMetadataOnly);
    if (committed) { setWorkflowStatus(`本審核單位已有正式批次${committed.batchId}，已停止重複建立；請查看已承諾批次。`, "warning"); return; }
    const existing = existingDraftForSelectedUnits(units);
    if (existing) {
      setWorkflowStatus(`同一母批次的${existing.workUnitLabel || existing.activeWorkUnit?.label || "審核單位"}已存在，已改為開啟原批次，未重複建立。`, "warning");
      if (existing.sharedMetadataOnly) await openSharedWorkflowDraft(existing.id);
      else restoreWorkflowDraft(existing);
      return;
    }
    const continuations = units.filter(unit => unit.continuation);
    if (continuations.length && !globalThis.confirm(`接續以下分類的剩餘原建議：\n${continuations.map(unit => `${unit.label}：${unit.skuCount}項／${formatNumber(unit.quantity)}件／${formatCurrency(unit.amount)}；已排除${unit.excludedSkus.join("、")}`).join("\n")}\n\n已處理品項及其差額不會再採購，原ERP與核准量不變。請確認剩餘品項確實尚未處理；若先前曾人工填0取消，請接續原批次，不要重新建立。是否建立剩餘品項的審核報表？`)) {
      setWorkflowStatus("已取消建立剩餘分批；原批次與核准數量未變動。", "warning"); return;
    }
    const sharedParents = sharedParentsForCurrentPeriod();
    const currentParentIsShared = sharedParents.some((draft) => draft.id === state.parentBatchId);
    state.localDownloadNeedsPublication = !currentParentIsShared && !state.sharedDraftId;
    const newestParent = newestParentForCurrentPeriod();
    if (newestParent && newestParent.id !== state.parentBatchId && String(parentCreatedAt(newestParent)).localeCompare(String(parentCreatedAt({ id: state.parentBatchId }))) > 0) {
      const currentParent = state.workflowDrafts.find((draft) => draft.id === state.parentBatchId) || { id: state.parentBatchId, controls: { salesDate: elements.salesDate.value } };
      setWorkflowStatus(`已停止建立：目前開啟的是舊版母批次（${parentVersionSummary(currentParent)}）；公司／本機已有較新的母批次（${parentVersionSummary(newestParent)}）。請回到協作區開啟「目前母批次」後再操作。`, "error");
      elements.resumeDraftCard?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    const priorDraft = crossParentWorkUnitDraft(units);
    if (priorDraft) {
      const currentAmount = units.reduce((sum, unit) => sum + Number(unit.amount || 0), 0);
      const currentSkus = units.reduce((sum, unit) => sum + Number(unit.skuCount || 0), 0);
      const priorAmount = Number(priorDraft.amount || priorDraft.activeWorkUnit?.amount || 0);
      const priorSkus = Number(priorDraft.activeWorkUnit?.skuCount || 0);
      const currentParent = state.workflowDrafts.find((draft) => draft.id === state.parentBatchId) || { id: state.parentBatchId, controls: { salesDate: elements.salesDate.value } };
      const message = `同月份另一個母批次已有「${priorDraft.workUnitLabel || priorDraft.activeWorkUnit?.label || "相同審核單位"}」。\n\n先前：${priorSkus ? `${formatNumber(priorSkus)}個SKU・` : ""}${formatCurrency(priorAmount)}・${parentVersionSummary(priorDraft)}\n本次：${formatNumber(currentSkus)}個SKU・${formatCurrency(currentAmount)}・${parentVersionSummary(currentParent)}\n\n確認資料截止日與版本不同後，才可建立本次新批次。是否繼續？`;
      if (!globalThis.confirm(message)) {
        setWorkflowStatus("已取消建立新子批次；原有批次與母批次都沒有變更。", "warning");
        return;
      }
    }
    recommendationDownloadProgress('核對批次版本及供應商付款規則');
    const unitRows = units.flatMap((unit) => workUnitRows(unit));
    const missingPaymentRules = selectedPaymentSummary(unitRows).reviewSuppliers;
    if (missingPaymentRules.length) {
      setWorkflowStatus(`本批尚不能下載：${missingPaymentRules.join("、")}缺少可計算付款月份的供應商規則。請先到「規則管理 → 供應商規則」補齊國內／國外、平均採購週期與付款條件。`, "error");
      return;
    }
    state.activeWorkUnit = combinedWorkUnit(units); state.parentBatchId ||= newParentBatchId();
    state.draftId = `${state.parentBatchId}-${Math.random().toString(36).slice(2, 8)}`;
    state.draftStage = "analysis"; state.batchId = ""; state.returnScope = null; state.sharedDraftId = ""; state.sharedDraftRevision = 0;
    state.selectedSuppliers = new Set(state.activeWorkUnit.suppliers); updateSupplierChecks();
    resetReviewWorkflow(`已選擇${units.length}個審核單位，正在下載合併審核報表。`);
    renderWorkUnitDashboard();
    elements.download.disabled = true;
    try {
      await downloadRecommendation();
    } catch (error) {
      state.returnScope = null;
      setWorkflowStatus(`本批報表下載失敗：${error.message}。已保留勾選內容，可修正後直接重試。`, "error");
      renderWorkUnitDashboard();
    }
  }
  function selectedRows() {
    if (!state.analysis) return [];
    if (state.activeWorkUnit) return workUnitRows(state.activeWorkUnit);
    return state.analysis.suggestedRows.filter((row) => state.selectedSuppliers.has(canonicalSupplierName(row.supplier)));
  }
  function selectedExcludedRows() {
    if (!state.analysis) return [];
    return state.analysis.rows.filter((row) => (!state.activeWorkUnit ? state.selectedSuppliers.has(canonicalSupplierName(row.supplier)) : core.rowMatchesProcurementWorkUnit(row, state.activeWorkUnit)) && (row.externalPurchaseBlocked || row.manualSupplierReview || row.productStatusPendingReview));
  }
  function renderExcludedRows() {
    const rows = selectedExcludedRows();
    elements.excludedResultPanel.hidden = !rows.length;
    elements.excludedResultCount.textContent = `${formatNumber(rows.length)}項`;
    const fragment = document.createDocumentFragment();
    rows.sort((left, right) => Number(right.rawPurchaseQty || 0) - Number(left.rawPurchaseQty || 0) || String(left.sku).localeCompare(String(right.sku))).forEach((item) => {
      const row = document.createElement("tr");
      [item.supplier, item.sku, item.name, formatNumber(item.rawPurchaseQty), formatNumber(item.suggestedPurchaseQty), item.supplyStatus].forEach((value) => appendCell(row, value));
      fragment.appendChild(row);
    });
    elements.excludedResultRows.replaceChildren(fragment);
  }
  function selectedPaymentSummary(rows) {
    const bySupplier = new Map();
    rows.forEach((row) => {
      const summary = bySupplier.get(row.supplier) || { supplier: row.supplier, amount: 0, confirmedQty: 0, consignmentAvailableQty: 0 };
      summary.amount += Number(row.suggestedPurchaseAmount || 0);
      summary.confirmedQty += Number(row.suggestedPurchaseQty || 0);
      summary.consignmentAvailableQty += Number(row.consignmentCurrentQty || 0);
      bySupplier.set(row.supplier, summary);
    });
    let current = 0; let future = 0; const reviewSuppliers = [];
    bySupplier.forEach((summary) => {
      const schedule = core.calculatePaymentSchedule({ ...summary, orderDate: elements.orderDate.value, supplyMode: /力榮|普優[瑪碼]/.test(summary.supplier) ? "consignment" : "direct", supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES });
      if (schedule.status !== "PASS") { reviewSuppliers.push(summary.supplier); return; }
      schedule.entries.forEach((entry) => { if (entry.month === elements.month.value) current += entry.amount; else future += entry.amount; });
    });
    return { current, future, reviewSuppliers };
  }
  function foreignBackorderSettings() {
    const map = new Map();
    const text = get("#foreign-backorders").value.trim();
    text.split(/\r?\n/).forEach((line, index) => {
      if (!line.trim()) return;
      const parts = line.trim().split(/[,，\t]/).map(value => value.trim());
      if (parts.length !== 2 || !parts[0] || !/^\d+$/.test(parts[1]) || !Number.isFinite(Number(parts[1])) || Number(parts[1]) > 10000000 || map.has(parts[0])) throw new Error(`有效欠單第${index + 1}列格式錯誤或品號重複，請填入「品號,非負數量」。`);
      map.set(parts[0], Number(parts[1]));
    });
    return { backordersBySku: map, backordersConfirmed: get("#foreign-backorders-confirmed").checked };
  }
  function renderForeignSupplyRows(rows) {
    const affected = rows.filter(row => row.supplyWindow);
    get("#foreign-supply-result").hidden = !affected.length;
    get("#foreign-supply-result-rows").innerHTML = affected.map(row => {
      const w = row.supplyWindow;
      return `<article class="shortage-store-detail"><strong>${escapeHtml(row.sku)} ${escapeHtml(row.name)}</strong><dl class="shortage-store-facts"><div><dt>預估缺貨起日</dt><dd>${escapeHtml(w.firstShortageDate || "到貨前未見缺口")}</dd></div><div><dt>本次預估到貨</dt><dd>${escapeHtml(w.arrival)}</dd></div><div><dt>到貨後保障至</dt><dd>${escapeHtml(w.protectionEnd)}</dd></div><div><dt>到貨前預估流失</dt><dd>${formatNumber(w.lostQty)}件</dd></div><div><dt>已知有效欠單</dt><dd>${formatNumber(w.backorderQty)}件</dd></div><div><dt>到貨後預估可售至</dt><dd>${escapeHtml(w.projectedAvailableUntil)}</dd></div><div><dt>建議採購</dt><dd>${formatNumber(row.suggestedPurchaseQty)}件</dd></div></dl><p class="budget-note">${escapeHtml(w.backlogStatus)}；${escapeHtml(w.allocationNote)}${w.undatedPendingQty ? `；${formatNumber(w.undatedPendingQty)}件未到貨日期待確認，未抵扣及時供應。` : ""}</p></article>`;
    }).join("");
  }
  function renderSelectedAnalysis() {
    if (!state.analysis) return;
    const rows = selectedRows();
    renderForeignSupplyRows(state.analysis.rows.filter(row => !state.activeWorkUnit ? state.selectedSuppliers.has(canonicalSupplierName(row.supplier)) : core.rowMatchesProcurementWorkUnit(row, state.activeWorkUnit)));
    const amount = rows.reduce((sum, row) => sum + Number(row.suggestedPurchaseAmount || 0), 0);
    const quantity = rows.reduce((sum, row) => sum + Number(row.suggestedPurchaseQty || 0), 0);
    const payments = selectedPaymentSummary(rows);
    const remainingAfter = currentBudget().remainingBudget - amount;
    const statusReviewRows = rows.filter((row) => row.productStatusPendingReview);
    const statusReviewAmount = statusReviewRows.reduce((sum, row) => sum + Number(row.suggestedPurchaseAmount || 0), 0);
    const springFestivalRows = rows.filter((row) => row.springFestivalApplied);
    const springFestivalExtraQty = springFestivalRows.reduce((sum, row) => sum + Number(row.springFestivalExtraSuggestedQty || 0), 0);
    const springFestivalExtraAmount = springFestivalRows.reduce((sum, row) => sum + Number(row.springFestivalExtraAmount || 0), 0);
    const activityRows = rows.filter((row) => Number(row.activityDemandAdditionalSuggestedQty || 0) > 0);
    const activityExtraQty = activityRows.reduce((sum, row) => sum + Number(row.activityDemandAdditionalSuggestedQty || 0), 0);
    const activityExtraAmount = activityRows.reduce((sum, row) => sum + Number(row.activityDemandAdditionalSuggestedQty || 0) * Number(row.unitCost || 0), 0);
      elements.summaryCards.replaceChildren(
      createSummaryCard("已選供應商", formatNumber(state.selectedSuppliers.size), "可逐家查看與匯出"),
      createSummaryCard("建議採購SKU", formatNumber(rows.length), "只計本次勾選範圍"),
      createSummaryCard("建議採購數量", formatNumber(quantity), "已套用箱規／10件單位"),
      createSummaryCard("建議採購金額", formatCurrency(amount), "依最新商品主檔", "currency"),
      createSummaryCard("期間調撥", formatNumber(state.analysis.totals.activeTransferDocumentCount || 0), `有效單據・提交${formatNumber(state.analysis.totals.transferSubmittedQty || 0)}件・發貨在途${formatNumber(state.analysis.totals.transferInTransitQty || 0)}件`),
      createSummaryCard("春節停工備貨", formatCurrency(springFestivalExtraAmount), `${formatNumber(springFestivalRows.length)}個SKU・額外${formatNumber(springFestivalExtraQty)}件；已含在建議金額`, "currency"),
      createSummaryCard("大活動需求", formatCurrency(activityExtraAmount), activityRows.length ? `${formatNumber(activityRows.length)}個SKU・增加${formatNumber(activityExtraQty)}件；已含在建議金額` : "本次未增加採購量", "currency"),
      createSummaryCard("預計本月付款", formatCurrency(payments.current), "依下單日與付款規則", "currency"),
      createSummaryCard("預計未來付款", formatCurrency(payments.future), "依平均採購週期", "currency"),
      createSummaryCard("採購後尚可承諾", formatCurrency(remainingAfter), remainingAfter < 0 ? "超出目前已釋放額度" : "已釋放額度扣除已承諾與本批", `currency ${remainingAfter < 0 ? "negative" : ""}`),
      createSummaryCard("待人工確認試算", formatCurrency(statusReviewAmount), `${formatNumber(statusReviewRows.length)}個貨品狀態空白SKU；尚未核准`, "currency"),
      createSummaryCard("寬沐45%管理參考", formatCurrency(state.analysis.totals.kuanMuManagementTargetAmount || 0), `營運需求${formatCurrency(state.analysis.totals.kuanMuOperationalDemandAmount || 0)}・差額${formatCurrency(state.analysis.totals.kuanMuManagementGapAmount || 0)}；未加進建議`, "currency")
    );
    renderRows(rows);
    const scopeNames = [...state.selectedSuppliers];
    const missingPayment = payments.reviewSuppliers.length ? `；${payments.reviewSuppliers.join("、")}付款規則待確認` : "";
    elements.supplierScopeStatus.textContent = scopeNames.length
      ? `目前查看：${state.activeWorkUnit?.label || scopeNames.join("、")}；請在下方複選要合併審核的單位並直接下載${statusReviewRows.length ? `；其中${statusReviewRows.length}項貨品狀態空白僅提示主檔待補，未改量不需原因` : ""}${missingPayment}。`
      : "尚未選擇供應商；請至少勾選一家後再下載。";
    elements.supplierScopeStatus.className = `supplier-scope-status ${scopeNames.length && !payments.reviewSuppliers.length ? "" : "warn"}`.trim();
    renderExcludedRows();
  }
  function resetScopeForNewExport() {
    state.pendingSummaryAction = null;
    state.activeWorkUnit = null; state.selectedWorkUnitIds = new Set(); state.returnScope = null; state.draftId = ""; state.draftStage = "";
    resetReviewWorkflow("查看範圍已變更；請在「分批審核與開單」勾選一個或多個單位後直接下載Excel。");
    renderSelectedAnalysis();
    renderWorkUnitDashboard();
  }
  function renderSupplierFilters(analysis) {
    const catalog = supplierCatalog(analysis);
    state.selectedSuppliers = new Set(catalog.all.filter((item) => item.suggestedCount > 0).map((item) => item.name));
    const option = (item) => {
      const supplier = item.name;
      const label = document.createElement("label"); label.className = "supplier-option";
      if (item.reviewCount) label.classList.add("has-review");
      const input = document.createElement("input"); input.type = "checkbox"; input.checked = state.selectedSuppliers.has(supplier); input.value = supplier;
      const strong = document.createElement("strong"); strong.textContent = supplier;
      const small = document.createElement("small");
      const review = item.reviewCount ? `・${item.reviewCount}項待確認／排除` : "";
      small.textContent = `${item.suggestedCount}個建議SKU・${formatCurrency(item.suggestedAmount)}${review}`;
      input.addEventListener("change", () => {
        if (input.checked) state.selectedSuppliers.add(supplier); else state.selectedSuppliers.delete(supplier);
        resetScopeForNewExport();
      });
      label.append(input, strong, small);
      return label;
    };
    const primaryFragment = document.createDocumentFragment();
    catalog.primary.forEach((item) => primaryFragment.appendChild(option(item)));
    const otherFragment = document.createDocumentFragment();
    catalog.other.forEach((item) => otherFragment.appendChild(option(item)));
    elements.supplierFilterList.replaceChildren(primaryFragment);
    elements.otherSupplierFilterList.replaceChildren(otherFragment);
    const otherPositive = catalog.other.filter((item) => item.suggestedCount > 0).length;
    const otherReview = catalog.other.reduce((sum, item) => sum + item.reviewCount, 0);
    elements.otherSupplierSummary.textContent = `${catalog.other.length}家・${otherPositive}家有建議・${otherReview}項待確認／排除`;
    renderSelectedAnalysis();
  }
  function renderSummary(analysis, consignmentSource) {
    renderCalculationMaster(analysis);
    elements.dateCheck.textContent = `銷售截止日：${analysis.asOfDate}｜檔案最新：${analysis.sourceMaxSalesDate}`;
    const styleNote = consignmentSource.styleAudit.pinkDetected ? `已辨識${formatNumber(consignmentSource.styleAudit.pinkCells)}個粉紅排程格。` : "未辨識粉紅排程。";
    const activityRule = analysis.appliedRules?.activityDemand;
    const activityNote = activityRule?.enabled === false || !activityRule
      ? "本次未啟用大活動需求。"
      : `大活動「${activityRule.name}」採${activityRule.methodLabel}${activityRule.method === "monthly-target" ? "（不另加乘）" : `、${Number(activityRule.multiplier || 1).toFixed(2)}倍`}，影響${formatNumber(analysis.totals.activityDemandSkuCount || 0)}個SKU、增加建議${formatNumber(analysis.totals.activityDemandAdditionalSuggestedQty || 0)}件。`;
    elements.resultAlert.textContent = `${analysis.validation.dateCheck.message} ${styleNote} ${activityNote} 上林採28天檢視；普優瑪與力榮採購／寄庫分頁處理。`;
    const reservationIssues = analysis.consignmentReservationIssues || [];
    if (reservationIssues.length) elements.resultAlert.textContent += ` 寄庫預留待確認：${reservationIssues.map(issue => issue.message).join("；")}`;
    elements.resultAlert.className = `result-alert ${analysis.validation.dateCheck.status === "PASS" && consignmentSource.styleAudit.pinkDetected && !reservationIssues.length ? "" : "warn"}`.trim();
    renderSupplierFilters(analysis);
    renderActivityStock(analysis);
    renderWorkUnitDashboard();
  }

  function monthEndFileName() { return `${elements.month.value}_月底結算驗證報表.xlsx`; }
  function buildMonthEndSummary(validation) {
    const warnings = [
      ...(state.costSummary?.warnings || []),
      ...(validation.dateCheck?.status === "PASS" ? [] : [validation.dateCheck?.message || "來源日期待確認"]),
      ...((state.ledger?.reconciliations || []).map((row) => `${row.erp_reference}有${Number(row.difference_count || 0)}項ERP差異待確認`))
    ];
    return {
      analysisMonth: elements.month.value,
      completedBy: state.config?.email || "",
      dataAsOfDate: [elements.inventoryDate.value, elements.pendingDate.value, elements.transferDate.value, elements.salesDate.value].filter(Boolean).sort().at(-1) || "",
      managementCostToDate: Number(state.costSummary?.managementCostToDate || 0),
      forecastCost: Number(state.costSummary?.forecastCost || 0),
      actualReceiptCost: Number(state.costSummary?.actualReceiptCost || 0),
      committedAmount: Number(state.ledger?.totals?.committedAmount || 0),
      currentMonthPayment: Number(state.ledger?.totals?.currentMonthPayment || 0),
      futureMonthPayments: Number(state.ledger?.totals?.futureMonthPayments || 0),
      warningCount: warnings.length,
      warnings
    };
  }
  function renderMonthEndResult(validation) {
    const summary = state.monthEndSummary;
    elements.monthEndSummary.replaceChildren(
      createSummaryCard("本月至今成本耗用", formatCurrencyPrecise(summary.managementCostToDate), "寬承直接成本＋寬沐供貨原始成本", "currency"),
      createSummaryCard("整月預估成本耗用", formatCurrencyPrecise(summary.forecastCost), `資料截至${summary.dataAsOfDate}`, "currency"),
      createSummaryCard("本月實際收貨成本", formatCurrencyPrecise(summary.actualReceiptCost), "依採購單實際交貨日", "currency"),
      createSummaryCard("截至目前正式承諾", formatCurrencyPrecise(summary.committedAmount), "公司共用採購台帳", "currency"),
      createSummaryCard("本月實際付款", formatCurrencyPrecise(summary.currentMonthPayment), "依ERP實際到貨日跨月份彙總", "currency"),
      createSummaryCard("待處理事項", formatNumber(summary.warningCount), summary.warningCount ? "請先查看報表第6頁" : "本次未發現阻擋性異常")
    );
    elements.monthEndAlert.textContent = `${validation.dateCheck?.message || "來源日期已檢查"} 本流程未產生任何採購建議、採購草稿或額度承諾。`;
    elements.monthEndAlert.className = `result-alert ${summary.warningCount ? "warn" : ""}`.trim();
    elements.monthEndStatus.textContent = "月底結算驗證報表已產生；可先下載檢查，再由採購核准者確認並寄送。";
    elements.monthEndStatus.className = "main-status success";
    elements.monthEndDownload.disabled = false;
    elements.monthEndConfirm.disabled = !state.config?.permissions?.canApprove;
    elements.monthEndRetryEmail.disabled = true;
    elements.monthEndPanel.hidden = false;
    elements.monthEndPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function createMonthEndReport(validation) {
    state.monthEndSummary = buildMonthEndSummary(validation);
    state.monthEndWorkbook = core.buildMonthEndWorkbook({
      analysisMonth: elements.month.value,
      dates: { inventory: elements.inventoryDate.value, pending: elements.pendingDate.value, transfer: elements.transferDate.value, sales: elements.salesDate.value },
      costSummary: state.costSummary,
      purchaseSummary: state.purchaseStatusSummary,
      ledger: state.ledger,
      validation
    }, outputXlsx);
    state.monthEndReportBytes = new Uint8Array(outputXlsx.write(state.monthEndWorkbook, { type: "array", bookType: "xlsx", compression: true }));
    renderMonthEndResult(validation);
  }
  function downloadMonthEndReport() {
    if (!state.monthEndWorkbook) return;
    outputXlsx.writeFile(state.monthEndWorkbook, monthEndFileName(), { compression: true });
    elements.monthEndStatus.textContent = "月底結算驗證報表已下載；確認內容後可按「確認結算並寄送報表」。";
  }
  async function sendMonthEndEmail() {
    if (!state.monthEndSummary || !state.monthEndReportBytes) throw new Error("尚未產生月底結算驗證報表。");
    if (!googleSources.token()) throw new Error("請先完成公司Google授權，才能寄送月底報表。");
    await googleSources.sendMonthEndReport(state.config.notification?.recipient || "siang01@siangapato.com.tw", state.monthEndSummary, monthEndFileName(), state.monthEndReportBytes);
  }
  async function confirmMonthEnd() {
    if (!state.config?.permissions?.canApprove || !state.monthEndSummary) return;
    elements.monthEndConfirm.disabled = true; elements.monthEndRetryEmail.disabled = true;
    elements.monthEndStatus.textContent = "正在保存公司共用月底成本快照並寄送報表…";
    try {
      const saved = await saveCostSnapshot();
      if (!saved) throw new Error("本次資料未通過公司共用成本快照檢查，請依上方提示補齊資料。");
      await sendMonthEndEmail();
      elements.monthEndStatus.textContent = `月底結算驗證完成；公司共用成本快照已更新，報表已寄給${state.config.notification?.recipient || "siang01@siangapato.com.tw"}。`;
      elements.monthEndStatus.className = "main-status success";
    } catch (error) {
      elements.monthEndStatus.textContent = `月底結算尚未完整完成：${error.message}`;
      elements.monthEndStatus.className = "main-status error";
      elements.monthEndRetryEmail.disabled = !state.sharedCostSnapshot || !state.monthEndReportBytes;
    } finally { elements.monthEndConfirm.disabled = false; }
  }
  async function retryMonthEndEmail() {
    elements.monthEndRetryEmail.disabled = true;
    try {
      await sendMonthEndEmail();
      elements.monthEndStatus.textContent = `月底結算報表已重新寄給${state.config.notification?.recipient || "siang01@siangapato.com.tw"}。`;
      elements.monthEndStatus.className = "main-status success";
    } catch (error) {
      elements.monthEndStatus.textContent = `月底報表寄送失敗：${error.message}`;
      elements.monthEndStatus.className = "main-status error";
      elements.monthEndRetryEmail.disabled = false;
    }
  }
  function appendCell(row, value, className = "") { const cell = document.createElement("td"); cell.textContent = value; if (className) cell.className = className; row.appendChild(cell); }
  function renderRows(rows) {
    const fragment = document.createDocumentFragment();
    rows.forEach((item) => {
      const row = document.createElement("tr");
      if (item.shopeeProtectionApplied) row.classList.add("shopee-protection-row");
      [item.supplier, item.sku, item.name, `${item.tier}・${item.abcClass}${item.xyzClass}`, item.supplyProfileLabel,
        item.supplierLeadDays, item.targetCoverageDays, item.recent6Qty, item.recent12Qty, item.forecastDailyQty,
        item.activityDemandApplied ? item.activityDemandName : "—", item.activityPlanning ? "整月目標分配" : item.activityDemandApplied ? `${Number(item.activityDemandMultiplier || 1).toFixed(2)}倍` : "—", item.activityDemandAdditionalSuggestedQty || 0,
        item.inventoryQty, item.pendingQty, item.transferSubmittedQty, item.transferInTransitQty, item.suggestedPurchaseQty, formatCurrency(item.suggestedPurchaseAmount),
        item.recommendationSource || "一般需求", item.shopeeProtectionAdditionalQty || 0, item.holidayProtectionAdditionalQty || 0,
        item.springFestivalExtraSuggestedQty, formatCurrency(item.springFestivalExtraAmount),
        item.consignmentCurrentQty, item.suggestedConsignmentQty, item.supplyStatus].forEach((value, index) => appendCell(row, typeof value === "number" ? formatNumber(value) : value, index === 25 && item.immediateConsignmentGap > 0 ? "negative" : ""));
      fragment.appendChild(row);
    });
    elements.resultRows.replaceChildren(fragment);
  }
  async function resolveWorkbook(file, loaded) { return loaded || readWorkbook(file); }
  async function analyze() {
    if (state.newCalculationBusy || state.masterGuardBusy || state.parentPublishing) return;
    state.newCalculationBusy = true; updateReadyState();
    if (!(await checkRuntimeVersion()) || !requirementsReady()) { state.newCalculationBusy = false; updateReadyState(); return; }
    let verifiedMaster,forecastProof;
    try { forecastProof=await assertNewPlanForecast(); verifiedMaster = await verifyPlanningMaster(); }
    catch (error) { state.newCalculationBusy = false; updateReadyState(); setStatus(error.message, "error"); return; }
    if (elements.activityEnabled.checked && state.legacyActivity) { setStatus("請重新設定新版活動月份目標，再產生新的母批次；舊批次可直接續作與下載。", "warning"); state.newCalculationBusy = false; updateReadyState(); return; }
    if (elements.activityEnabled.checked && elements.checkpoint.value !== "month-end") { try { globalThis.ProcurementActivityPlanning.normalize(activitySettings(), elements.salesDate.value); } catch (error) { setStatus(error.message, "error"); state.newCalculationBusy = false; updateReadyState(); return; } }
    let activityToken=null;
    try{if(elements.activityEnabled.checked && elements.checkpoint.value!=="month-end")activityToken=await sharedActivity.assertReady();}catch(error){setStatus(error.message,"error");state.newCalculationBusy=false;updateReadyState();return;}
    state.newCalculationBusy = true;
    elements.analyze.disabled = true; elements.download.disabled = true; setStatus("正在以大型檔專用模式預檢庫存；門市店倉會完整保留…");
    const previousPlanning = Object.fromEntries(["analysis", "baseAnalysis", "parsedSources", "purchaseStatusSummary", "costSummary", "consignmentSource"].map(key => [key, state[key]]));
    const calculationStartedAt=new Date().toISOString(),calculationParentId=newParentBatchId(new Date(calculationStartedAt));
    let resultAdopted = false;
    const importProgress = state.importProgress = {current:0,total:2+state.pendingFiles.length+state.salesFiles.length};
    const markFileRead = () => { if (state.importProgress === importProgress && !importProgress.stopped) { importProgress.current++; globalThis.CompanyGuidance?.reportProgress({id:"required-file-read",message:`必要檔案已讀取 ${importProgress.current}／${importProgress.total} 份`,status:"processing",current:importProgress.current,total:importProgress.total}); } };
    const readRequired = async file => { const workbook = await readWorkbook(file); markFileRead(); return workbook; };
    try {
      const monthEndMode = elements.checkpoint.value === "month-end";
      const backorderStamp = JSON.stringify([get("#foreign-backorders").value, get("#foreign-backorders-confirmed").checked]);
      const backorderSettings = monthEndMode ? {} : foreignBackorderSettings();
      let calculationRulesVersion = null;
      if (!monthEndMode) {
        await loadProcurementRules();
        calculationRulesVersion = state.procurementRulesVersion;
        if (state.procurementRules?.springFestival?.mode !== "supply-window-v1") throw new Error("公司採購規則尚在更新，請保留選檔，稍後重新確認最新版再產生建議；舊批次可續作。");
      }
      const inventory = await parseInventoryFile(state.inventoryFile); markFileRead();
      setStatus("庫存預檢完成，正在解析其它資料並套用正式採購、寄庫與付款規則…");
      const [masterWorkbook, transferWorkbook, consignmentWorkbook, lirongWorkbook, modelWorkbook, pendingWorkbooks, salesWorkbooks] = await Promise.all([
        resolveWorkbook(state.masterFile, state.masterWorkbook), readRequired(state.transferFile),
        state.consignmentFile || state.consignmentWorkbook ? resolveWorkbook(state.consignmentFile, state.consignmentWorkbook) : Promise.resolve(null),
        monthEndMode && !(state.lirongConsignmentFile || state.lirongConsignmentWorkbook) ? Promise.resolve(null) : resolveWorkbook(state.lirongConsignmentFile, state.lirongConsignmentWorkbook),
        monthEndMode && !state.modelFile ? Promise.resolve(null) : readWorkbook(state.modelFile),
        Promise.all(state.pendingFiles.map(readRequired)), Promise.all(state.salesFiles.map(readRequired))
      ]);
      if (verifiedMaster.file !== state.masterFile) throw new Error("計算期間主檔選檔已變更，請重新計算；原批次保留。");
      const master = core.parseProductMasterWorkbook(masterWorkbook, XLSX, { fileName: verifiedMaster.proof.name });
      const transferReport = core.parseTransferWorkbook(transferWorkbook, XLSX, { fileName: state.transferFile.name || "期間調撥單" });
      let consignment;
      let lirongConsignment;
      try {
        consignment = consignmentWorkbook ? core.parseConsignmentWorkbook(consignmentWorkbook, XLSX, { fileName: "普優瑪寄庫", asOfDate: elements.consignmentDate.value || today() }) : unavailableConsignmentSource("普優瑪寄庫表", "本次未取得");
      } catch (error) {
        consignment = unavailableConsignmentSource("普優瑪寄庫表", error.message);
      }
      try {
        lirongConsignment = lirongWorkbook ? core.parseLirongConsignmentWorkbook(lirongWorkbook, XLSX, { fileName: "力榮寄庫", asOfDate: elements.consignmentDate.value || today() }) : unavailableConsignmentSource("力榮寄庫表", "本次未取得");
      } catch (error) {
        lirongConsignment = unavailableConsignmentSource("力榮寄庫表", error.message);
      }
      const pendingReports = pendingWorkbooks.map((workbook, index) => core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: state.pendingFiles[index]?.name || "未到貨採購單" }));
      const overReceiptRows = pendingReports.flatMap(report => report.records || []).filter(row => Number(row.overReceivedQuantity || 0) > 0);
      const overReceiptNote = overReceiptRows.length ? ` 提醒：採購來源有${overReceiptRows.length}列超收、共${formatNumber(overReceiptRows.reduce((sum, row) => sum + row.overReceivedQuantity, 0))}件；這些列未交抵扣為0，原始資料與實收量保留，請核對ERP差異。` : "";
      state.purchaseStatusSummary = core.summarizePurchaseReports(pendingReports, elements.month.value);
      const salesReports = salesWorkbooks.map((workbook, index) => core.parseSalesWorkbook(workbook, XLSX, { fileName: state.salesFiles[index]?.name || "銷售明細" }));
      state.costSummary = core.summarizeCompanyCostFlows({
        analysisMonth: elements.month.value, master, inventory, salesReports, transferReports: [transferReport],
        purchaseSummary: state.purchaseStatusSummary, openingInventoryCost: Number(elements.openingCost.value || 0), supplierReturns: Number(elements.supplierReturns.value || 0)
      });
      const model = modelWorkbook ? core.parseForecastModelWorkbook(modelWorkbook, XLSX, { fileName: "季節模型" }) : null;
      const validation = core.buildAnalysis({ master, inventory, pendingReports, transferReports: [transferReport], consignment, blacklist: blacklistEntries(), dates: {
        inventory: elements.inventoryDate.value, pending: elements.pendingDate.value, transfer: elements.transferDate.value, consignment: elements.consignmentDate.value, sales: elements.salesDate.value
      } });
      if (elements.checkpoint.value === "month-end") {
        await assertPlanningMasterUnchanged(verifiedMaster);
        state.analysis = null; state.baseAnalysis = null; state.parsedSources = { master, inventory, pendingReports, transferReports: [transferReport], consignment, lirongConsignment, salesReports, model };
        state.consignmentSource = consignment;
        await syncErpReconciliations(pendingReports);
        await loadLedger();
        createMonthEndReport(validation);
        setStatus(`月底結算驗證完成：本月至今成本耗用${formatCurrencyPrecise(state.costSummary.managementCostToDate)}，實際收貨成本${formatCurrencyPrecise(state.costSummary.actualReceiptCost)}；未產生採購建議。${overReceiptNote}`, "success");
        renderCostSnapshotStatus(); renderBudget();
        return;
      }
      const selectedStoreShortageNeeds = state.storeShortageNeeds.filter((row) => row.handling_mode === state.shortageRunMode);
      const outstandingStoreShortageNeeds = selectedStoreShortageNeeds.map((row) => ({ ...row, unfilledQuantity: shortageBatch.remainingNeed(row) }));
      const activity = activitySettings();
      const activityHistory = activity.enabled ? await loadActivityHistory(salesReports) : null;
      const reservedConsignmentBySku = activity.enabled ? await activeConsignmentReservations([], { planning: true }) : new Map();
      const analysis = core.buildProcurementRecommendations({ master, inventory, pendingReports, transferReports: [transferReport], inventoryDate: elements.inventoryDate.value, consignment, lirongConsignment, salesReports, model,
        blacklist: blacklistEntries(), asOfDate: elements.salesDate.value, checkpoint: elements.checkpoint.value,
        analysisMonth: elements.month.value, orderDate: elements.orderDate.value, activityDemand: activity, activityHistory, reservedConsignmentBySku,
        supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES,
        springFestivalRule: state.procurementRules?.springFestival,
        ...backorderSettings,
        purchaseUnitRules: state.procurementRules?.purchaseUnits,
        consignmentRules: state.procurementRules?.consignment,
        storeInventoryRules: state.procurementRules?.storeInventory,
        revenueChannels: state.revenueChannels, storeTransferNeeds: outstandingStoreShortageNeeds, onlyStoreTransferNeedSkus: state.shortageRunMode === "new_order" });
      analysis.validation = validation;
      analysis.lirongConsignmentRows = core.buildLirongConsignmentRecommendations(analysis, lirongConsignment, {
        orderDate: elements.orderDate.value, purchaseUnitRules: state.procurementRules?.purchaseUnits, consignmentRules: state.procurementRules?.consignment
      });
      analysis.manualAdditionCatalog = core.buildManualAdditionCatalog({
        master,
        analysis,
        inventory,
        pendingReports,
        consignment,
        lirongConsignment,
        blacklist: blacklistEntries(),
        supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES,
        purchaseUnitRules: state.procurementRules?.purchaseUnits,
        sourceHash: verifiedMaster.proof.sha256,
        sourceModifiedTime: verifiedMaster.proof.modifiedTime,
        dataAsOfDate: elements.inventoryDate.value
      });
      analysis.meta = {
        masterSource: verifiedMaster.proof,
        calculationStartedAt, month: elements.month.value, checkpoint: elements.checkpoint.value, sourceMode: state.consignmentWorkbook ? "Google自動" : "手動備援",
        consignmentSources: { puyouma: { header: consignment.currentHeader || "未驗證", date: consignment.currentStockDate || "" }, lirong: { header: lirongConsignment.currentHeader || "未驗證", date: lirongConsignment.currentStockDate || "" } },
        seasonalModel: state.modelMetadata ? { ...state.modelMetadata, refreshMonth: modelRefreshMonth(), status: "本次沿用／已更新" } : null,
        sourceHashes: state.sourceMetadata ? {
          master: verifiedMaster.proof.sha256,
          marketing: state.sourceMetadata.marketingMetadata?.sha256 || "",
          puyouma: state.sourceMetadata.puyoumaMetadata?.sha256 || "unavailable",
          lirong: state.sourceMetadata.lirongMetadata?.sha256 || "unavailable"
        } : { master: verifiedMaster.proof.sha256 }
      };
      if (!(await checkRuntimeVersion())) throw new Error("本機計算已結束，但版本尚未確認或已有新版，結果未採用且尚未寫入台帳。請先確認上方版本訊息。");
      await assertPlanningMasterUnchanged(verifiedMaster);
      await sharedActivity.verify(activityToken);
      await loadProcurementRules();
      if (state.procurementRulesVersion !== calculationRulesVersion) throw new Error("公司採購規則已在計算期間更新，請保留檔案並重新產生建議。");
      if (backorderStamp !== JSON.stringify([get("#foreign-backorders").value, get("#foreign-backorders-confirmed").checked])) throw new Error("有效欠單設定已在計算期間變更，請重新產生建議。");
      analysis.appliedRules.version = calculationRulesVersion;
      await assertNewPlanForecast(forecastProof);
      analysis.meta.monthForecast=forecastProof;
      resultAdopted = true;
      state.analysis = analysis; state.baseAnalysis = analysis; state.workflowType = state.shortageRunMode === "new_order" ? "store_shortage_replenishment" : "system_recommendation";
      state.transferParentContext=null;state.transferPeriodError=false;state.transferPeriodSyncing=false;
      state.parentBatchId = calculationParentId; state.activeWorkUnit = null; state.selectedWorkUnitIds = new Set(); state.draftId = state.parentBatchId; state.draftStage = "analysis";
      state.sharedDraftId = ""; state.sharedDraftRevision = 0;
      state.parsedSources = { master, inventory, pendingReports, transferReports: [transferReport], consignment, lirongConsignment, salesReports, model };
      state.consignmentSource = consignment; state.returnScope = null;
      resetReviewWorkflow("採購建議已完成；請在「分批審核與開單」勾選一個或多個供應商／普優瑪分類，直接下載本批Excel。");
      // Capture once before any asynchronous post-processing can switch to a child.
      const completeParentSnapshot=structuredClone(workflowSnapshot("analysis"));
      state.parentSnapshotSaving=true;
      try { state.workflowDrafts=await saveCompleteParentLocal(completeParentSnapshot); }
      catch(error){state.parentPublishDraft=completeParentSnapshot;parentPublicationStatus(`完整母批次保存未完成：${error.message}。請保留本頁並重試共用發布，不需重新計算。`,true,completeParentSnapshot.id);throw error;}
      finally { state.parentSnapshotSaving=false; }
      renderResumeDrafts();renderSummary(analysis, consignment);
      elements.resultPanel.hidden = false;
      const springFestivalNote = analysis.totals.springFestivalSkuCount > 0
        ? `其中春節停工備貨${analysis.totals.springFestivalSkuCount}個SKU、加量${formatNumber(analysis.totals.springFestivalExtraQty)}件、增加${formatCurrency(analysis.totals.springFestivalExtraAmount)}。`
        : "本次無春節停工備貨加量。";
      const duplicateNote = (analysis.totals.duplicateSalesRows || analysis.totals.duplicatePendingRows)
        ? ` 已自動排除重疊資料：銷售${formatNumber(analysis.totals.duplicateSalesRows || 0)}列、採購${formatNumber(analysis.totals.duplicatePendingRows || 0)}列，未重複計算。`
        : "";
      const streamNote = inventory.diagnostics?.readerMode === "stream" ? " 已自動使用大型庫存串流讀取。" : "";
      const inventoryNote = inventory.diagnostics?.collapsedZeroDuplicateRows
        ? ` 庫存預檢已合併${formatNumber(inventory.diagnostics.collapsedZeroDuplicateRows)}列因尺碼／條碼展開的零庫存資料；各門市店倉均保留。`
        : " 庫存預檢完成；各門市店倉均保留。";
      setStatus(`完成：${analysis.totals.suggestedSkuCount}個SKU，建議金額${formatCurrency(analysis.totals.suggestedPurchaseAmount)}。${springFestivalNote}${duplicateNote}${streamNote}${inventoryNote}${overReceiptNote}`, "success");
      await syncDetectedCustomOrders(pendingReports, master);
      await savePendingSnapshot(pendingReports);
      await syncErpReconciliations(pendingReports);
      await autoPublishCompleteParent(completeParentSnapshot);
      renderCostSnapshotStatus();
      renderBudget(); updateSpecialWorkflowReady(); elements.resultPanel.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (error) {
      if (!resultAdopted) Object.assign(state, previousPlanning);
      elements.resultPanel.hidden = !state.analysis; renderCalculationMaster(); setStatus(`無法完成：${error.message || "請確認檔案格式"}`, "error");
    } finally { importProgress.stopped = true; state.newCalculationBusy = false; updateReadyState(); }
  }
  function activateSpecialAnalysis(analysis, label) {
    state.analysis = analysis;
    state.workflowType = analysis.meta?.workflowType || "system_recommendation";
    state.returnScope = null;
    renderSummary(analysis, state.parsedSources.consignment);
    elements.resultPanel.hidden = false;
    resetReviewWorkflow(`${label}已建立；請先勾選供應商並下載Excel，再走第一次回匯、需要時異動與正式核准。`);
    setStatus(`${label}完成：${analysis.rows.length}個SKU，系統建議金額${formatCurrency(analysis.totals.suggestedPurchaseAmount)}。`, "success");
    elements.specialWorkflowStatus.textContent = `${label}已切換為目前工作批次；草稿尚未占用正式額度。`;
    elements.specialWorkflowStatus.className = "main-status success";
    renderBudget();
    elements.resultPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  }
  function newProductStatus(message,error=false){get('#new-product-reuse-status').textContent=message;get('#new-product-reuse-status').className=`main-status ${error?'error':''}`;}
  async function recentNewProductParent(){
    const response=await fetch('/api/procurement/decision-source',{cache:'no-store',headers:{Accept:'application/json'}}),result=await response.json();
    if(!response.ok||!Object.prototype.hasOwnProperty.call(result,'draft'))throw new Error(result.error||'無法核對最近公司母批次；原批次保留，請稍後再試。');
    const cloud=result.draft?await decodeSharedSnapshot(result.draft):null;
    if(cloud&&(cloud.id!==result.draft.id||cloud.controls?.month!==result.draft.analysisMonth))throw new Error('公司母批次身分或月份不符，未採用。');
    const records=await readWorkflowDrafts(),selected=globalThis.NewProductReuse.newest([...records,...(cloud?[cloud]:[])]);
    if(!selected)throw new Error('尚無可沿用的完整母批次；請先完成一次最新資料計算，或發布母批次。');
    const isCloud=!!cloud&&selected.id===cloud.id;
    const snapshot=isCloud?cloud:selected;
    const fingerprint=await sha256(snapshotJson({id:snapshot.id,analysis:snapshot.analysis,controls:snapshot.controls}));
    return {snapshot,fingerprint,kind:isCloud?'公司共用':'本機',revision:isCloud?result.draft.revision:null};
  }
  async function loadNewProductParent(){
    if(state.newProductBusy)return;state.newProductBusy=true;updateSpecialWorkflowReady();newProductStatus('正在唯讀核對最近母批次，原作業不變…');
    try{if(!await checkRuntimeVersion())return;const source=await recentNewProductParent(),check=globalThis.NewProductReuse.assess(source.snapshot,today());state.newProductSource=source;
      newProductStatus(`${source.kind}母批次 ${source.snapshot.id}；${Object.entries(check.dates).map(([k,v])=>`${k}截至${v}`).join('、')}。${check.ready?'可沿用；建立時再核對商品主檔與新品清單。':check.issues.join('；')}`,!check.ready);
    }catch(error){newProductStatus(error.message,true);}finally{state.newProductBusy=false;updateSpecialWorkflowReady();}
  }
  async function reusedNewProductMaster(source){
    const original=source.snapshot.analysis.meta.masterSource,latest=await latestPlanningMaster();
    let unchanged=false;try{masterGuard.assertUnchanged(original,latest,true);unchanged=true;}catch{}
    if(unchanged)return {master:null,proof:{...structuredClone(original),checkedAt:new Date().toISOString()},updated:false};
    newProductStatus('正在讀取最新商品主檔，核對新品品號；庫存及銷售仍保留原快照…');
    const loaded=await googleSources.loadLatestMaster(state.config?.fixedSources?.productMasterFolderId);
    const parsed=validateAutoMaster(await readWorkbook(loaded.file)).parsed;
    const proof=await masterGuard.verify({file:loaded.file,metadata:loaded.metadata,latest:await latestPlanningMaster(),download:meta=>googleSources.downloadDriveFile(meta.id,meta.name,{cache:'no-store'})});
    masterGuard.assertUnchanged(proof,await latestPlanningMaster(),true);
    return {master:parsed,proof,updated:!unchanged};
  }
  async function assertNewProductNotCommitted(source,records){
    const sourceMonth=source.snapshot?.controls?.month||source.analysisMonth,cutoff=source.snapshot?.controls?.pendingDate||source.pendingDate,parentId=source.snapshot?.id||source.id;
    const months=[...new Set([sourceMonth,elements.month.value])],batches=[];
    for(const month of months){const data=await fetchContinuationJson('/api/procurement/ledger?month='+encodeURIComponent(month));if(!Array.isArray(data.batches)||data.batches.length>=200||data.batches.some(b=>!Array.isArray(b.processed_items)))throw new Error('已處理品項台帳不完整，請先核對正式台帳後再建立新品子批次。');batches.push(...data.batches);}
    const conflicts=globalThis.NewProductReuse.conflicts(batches,records,cutoff,parentId);
    if(conflicts.length)throw new Error(`新品清單已有採購／核准紀錄：${conflicts.slice(0,12).map(r=>`${r.sku}（${r.batchId}）`).join('、')}；請接續原批次或更新庫存、未交資料後再核對，不新增重複採購。`);
  }
  async function buildNewProductFlow(){
    if(!state.newProductFile||state.newProductBusy||state.newCalculationBusy||state.summaryActionBusy)return;
    if(state.activeWorkUnit&&!confirm('建立新品會切換至獨立子批次，原母批次及已完成數量不改。若目前有尚未保存的回匯內容，請先保留。確定切換？'))return;
    const file=state.newProductFile,month=elements.month.value,checkpoint=elements.checkpoint.value;
    state.newProductBusy=true;state.newProductMissing=false;updateSpecialWorkflowReady();newProductStatus('正在核對新品名單與最近母批次…');
    try{
      if(!await checkRuntimeVersion())return;
      if(month<today().slice(0,7)||checkpoint==='month-end')throw new Error('建立新品子批次請選目前可操作月份；原歷史批次仍可接續回匯。');
      const parsed=core.parseNewProductWorkbook(await readNewProductWorkbook(file),XLSX,{fileName:file.name});
      if(parsed.errors.length)throw new Error(parsed.errors.slice(0,8).map(r=>`第${r.sourceRow}列${r.sku||''}：${r.message}`).join('；'));
      const source=await recentNewProductParent(),snapshot=source.snapshot,check=globalThis.NewProductReuse.assess(snapshot,today(),parsed.records);
      state.newProductSource=source;
      const childId=`NP-${month.replace('-','')}-${(await sha256(snapshot.id+'|'+parsed.records.map(r=>r.sku).sort().join('|'))).slice(0,24)}`;
      const local=(await readWorkflowDrafts()).find(d=>d.id===childId);
      let shared=null;try{shared=await fetchSharedWorkflowDraft(childId);}catch(error){if(error.status!==404&&!/找不到這筆/.test(error.message))throw error;}
      if(local||shared){const prior=shared?await decodeSharedSnapshot(shared):local;if(prior.id!==childId||prior.parentBatchId!==snapshot.id||prior.workflowType!=='new_product')throw new Error('既有新品子批次身分不符，未採用或改寫。');restoreWorkflowDraft(prior);await Promise.all([loadLedger(),loadMonthPlan()]);await verifyCrossMonthContinuation();newProductStatus(`此新品清單已有獨立子批次 ${childId}，已開啟原批次，未重複建立或改寫原數量。`);return;}
      state.newProductMissing=globalThis.NewProductReuse.missing(snapshot,parsed.records).length>0;
      if(!check.ready)throw new Error(check.issues.join('；'));
      await assertNewProductNotCommitted(source,parsed.records);
      const masterSource=await reusedNewProductMaster(source),inputs=globalThis.NewProductReuse.inputs(snapshot,parsed.records,masterSource.master);
      for(const item of parsed.records){const r=inputs.master.bySku.get(item.sku);if(!r)throw new Error(`${item.sku}不在最新主檔，請更新商品主檔。`);if(r.discontinued||r.sellThroughStop||r.externalPurchaseBlocked)throw new Error(`${item.sku}的最新主檔已停止新增採購，未建立新品首批。`);}
      await loadProcurementRules();
      const rulesVersion=state.procurementRulesVersion;
      const analysis=core.buildSpecialProcurementAnalysis({...inputs,workflowType:'new_product',rows:parsed.records,fileName:file.name,supplierRules:state.procurementRules.suppliers,purchaseUnitRules:state.procurementRules.purchaseUnits});
      const setup=await fetchContinuationJson('/api/procurement/new-products/config');
      if(!setup.storeInventory||!Array.isArray(setup.displayExceptions))throw new Error('新品展示規則未取得，未建立。');
      for(const row of analysis.rows)row.newProductAllocation=globalThis.NewProductAllocation.draft(row,inputs.baseAnalysis.rows,setup.storeInventory,setup.displayExceptions);
      const finalDates=globalThis.NewProductReuse.assess(snapshot,today(),parsed.records);if(!finalDates.ready)throw new Error(finalDates.issues.join('；'));
      const newest=await recentNewProductParent();if(newest.snapshot.id!==snapshot.id||newest.fingerprint!==source.fingerprint||newest.revision!==source.revision)throw new Error('母批次已在計算期間更新，原子批次未建立；請重新讀取後再試。');
      masterGuard.assertUnchanged(masterSource.proof,await latestPlanningMaster(),true);
      await assertNewProductNotCommitted(source,parsed.records);await loadProcurementRules();
      if(month<today().slice(0,7)||rulesVersion!==state.procurementRulesVersion||file!==state.newProductFile||month!==elements.month.value||checkpoint!==elements.checkpoint.value)throw new Error('規則、名單或操作月份在計算期間變更，未採用結果，請重試。');
      if(!await checkRuntimeVersion())return;
      const origin={id:snapshot.id,analysisMonth:snapshot.controls.month,pendingDate:snapshot.controls.pendingDate,sourceDates:check.dates,fingerprint:source.fingerprint,revision:source.revision,kind:source.kind,masterUpdated:masterSource.updated,originalMasterHash:snapshot.analysis.meta.masterSource.sha256};
      analysis.meta={...analysis.meta,month,checkpoint,orderDate:elements.orderDate.value,masterSource:masterSource.proof,sourceHashes:{...analysis.meta?.sourceHashes,master:masterSource.proof.sha256},newProductOrigin:origin};analysis.appliedRules={...analysis.appliedRules,version:rulesVersion,activityDemand:{enabled:false}};analysis.productExclusions=(analysis.productExclusions||[]).filter(r=>parsed.records.some(p=>p.sku===r.sku));for(const row of analysis.rows){delete row.activityPlanning;row.activityDemandApplied=false;}
      const cat=new Map(snapshot.analysis.manualAdditionCatalog.rows.map(r=>[r.sku,r]));analysis.manualAdditionCatalog={...snapshot.analysis.manualAdditionCatalog,sourceHash:masterSource.proof.sha256,itemCount:analysis.rows.length,rows:analysis.rows.map(r=>({...structuredClone(cat.get(r.sku)),...inputs.master.bySku.get(r.sku),...r}))};
      const units=core.listProcurementWorkUnits(analysis);if(!units.length||units.length>100)throw new Error('本次新品審核單位為空或超過100個，請調整新品名單。');const unit=combinedWorkUnit(units);
      unit.label=('新品首批子批次・'+unit.label).slice(0,280);
      // Persist the new child first. Never save through the source parent's identity.
      const controls={...snapshot.controls,month,checkpoint,orderDate:elements.orderDate.value,activityDemand:{enabled:false}};
      const child={version:WORKFLOW_CACHE.version,id:childId,parentBatchId:snapshot.id,sharedDraftId:'',sharedDraftRevision:0,stage:'analysis',updatedAt:new Date().toISOString(),workflowType:'new_product',analysis,baseAnalysis:null,activeWorkUnit:unit,selectedSuppliers:unit.suppliers,returnScope:null,batchId:'',controls};
      const savedChild=await saveIndependentNewProductChild(child,true);
      state.workflowDrafts=savedChild.records;state.parsedSources=null;restoreWorkflowDraft(savedChild.child);await loadLedger();await verifyCrossMonthContinuation();renderResumeDrafts();
      newProductStatus(`已建立新品子批次 ${childId}；沿用${source.kind}母批次 ${snapshot.id}，同類需求／原庫存基準截至${snapshot.controls.inventoryDate}。${masterSource.updated?'商品主檔已補讀最新版。':''}請下載新品子批次審核表，再進行人工回匯；原母批次與完成數量不變。`);
      elements.specialWorkflowStatus.textContent='新品子批次已建立，請在下方下載審核表。';
    }catch(error){newProductStatus(`新品首批停止：${error.message}`,true);}
    finally{state.newProductBusy=false;updateSpecialWorkflowReady();}
  }
  async function buildManualDraftFlow() {
    if (!state.baseAnalysis || !state.manualDraftFiles.length) return;
    elements.manualDraftButton.disabled = true;
    elements.specialWorkflowStatus.textContent = "正在把臨時追加名單與最新淨需求比對…";
    try {
      await assertBaseMasterCurrent();
      const workbooks = await Promise.all(state.manualDraftFiles.map(readWorkbook));
      const reports = workbooks.map((workbook, index) => core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: state.manualDraftFiles[index].name }));
      const rows = core.buildTemporaryAdditionalPurchaseRows(reports);
      const duplicate = rows.find((row, index) => rows.findIndex((item) => item.sku === row.sku) !== index);
      if (duplicate) throw new Error(`${duplicate.sku}在臨時追加名單中重複，請先合併為單一數量。`);
      const analysis = core.buildSpecialProcurementAnalysis({
        baseAnalysis: state.baseAnalysis, workflowType: "manual_draft", rows, fileName: state.manualDraftFiles.map((file) => file.name).join("、"),
        master: state.parsedSources.master, inventory: state.parsedSources.inventory, pendingReports: state.parsedSources.pendingReports,
        supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES, purchaseUnitRules: state.procurementRules?.purchaseUnits
      });
      await assertBaseMasterCurrent();
      activateSpecialAnalysis(analysis, "臨時追加採購");
    } catch (error) {
      elements.specialWorkflowStatus.textContent = `臨時追加採購停止：${error.message}`;
      elements.specialWorkflowStatus.className = "main-status error";
    } finally { updateSpecialWorkflowReady(); }
  }
  function postedOrderPayload(report, master, workflowType) {
    const erpReference = String(report.metadata.documentCode || "").trim();
    if (!erpReference) throw new Error(`${report.fileName}缺少ERP單據編碼，禁止補登。`);
    const validRows = report.records.filter((row) => workflowType !== "customer_custom" || row.isCustomOrder);
    if (!validRows.length) throw new Error(`${report.fileName}沒有可補登的採購明細。`);
    const bySupplier = new Map();
    const approvedItems = [];
    validRows.forEach((row) => {
      const masterRow = master?.bySku?.get(row.sku);
      const supplier = String(report.metadata.supplier || masterRow?.supplier || "").trim();
      if (!supplier) throw new Error(`${report.fileName}的${row.sku}無法辨識供應商。`);
      const quantity = Number(row.orderedQuantity ?? row.quantity ?? 0);
      const unitCost = Number(row.unitCost || masterRow?.unitCost || 0);
      const amount = Number(row.orderedAmount || 0) || quantity * unitCost;
      if (!(amount > 0)) throw new Error(`${report.fileName}的${row.sku}缺少可計算的採購金額。`);
      const item = bySupplier.get(supplier) || { supplier, amount: 0, confirmedQty: 0, consignmentAvailableQty: 0 };
      item.amount += amount; item.confirmedQty += quantity; bySupplier.set(supplier, item);
      approvedItems.push({ sku: row.sku, name: row.name || masterRow?.name || "", supplier, quantity, unitCost, amount });
    });
    const paymentSchedule = [];
    let paymentCurrentMonth = 0;
    let paymentFutureMonths = 0;
    bySupplier.forEach((supplier) => {
      const schedule = core.calculatePaymentSchedule({ ...supplier, orderDate: report.metadata.purchaseDate || elements.orderDate.value, supplyMode: /力榮|普優[瑪碼]/.test(supplier.supplier) ? "consignment" : "direct", supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES });
      if (schedule.status !== "PASS") throw new Error(`${supplier.supplier}付款月份無法判斷：${schedule.message}`);
      schedule.entries.forEach((entry) => {
        paymentSchedule.push({ supplier: supplier.supplier, country: schedule.supplierCountry, ...entry });
        if (entry.month === elements.month.value) paymentCurrentMonth += entry.amount; else paymentFutureMonths += entry.amount;
      });
    });
    const amount = [...bySupplier.values()].reduce((sum, row) => sum + row.amount, 0);
    const safeReference = erpReference.replace(/[^A-Za-z0-9_-]/g, "-").slice(0, 45) || "ERP";
    return {
      batchId: `ERP-${safeReference}`, analysisMonth: elements.month.value, erpReference,
      workflowType, supplierSummary: [...bySupplier.keys()], suggestedAmount: 0, manualAmount: amount, blockedAmount: 0,
      approvedAmount: amount, adjustmentAmount: amount, budgetAmount: state.historyMode ? Number(state.crossMonthBudget?.amount || 0) : currentBudget().availableBudget,
      paymentCurrentMonth, paymentFutureMonths, paymentSchedule,
      approvedItems,
      warningSummary: workflowType === "customer_custom" ? "有客訂對應；不得扣一般淨需求" : "補登既有ERP採購單",
      idempotencyKey: `erp-import:${erpReference}`
    };
  }
  async function importPostedReport(report, master, workflowType) {
    const payload = postedOrderPayload(report, master, workflowType);
    const result = await postJson("/api/procurement/manual-orders", payload);
    let notificationStatus = result.notification;
    if (!result.duplicate && result.notification === "pending" && googleSources.token()) {
      try {
        const sent = await postJson(`/api/procurement/batches/${encodeURIComponent(payload.batchId)}/notify`, {}, { "X-Google-Access-Token": googleSources.token() });
        notificationStatus = sent.status;
      } catch { notificationStatus = "failed"; }
    }
    return { ...result, payload, notificationStatus };
  }
  async function syncDetectedCustomOrders(reports, master) {
    const customReports = reports.filter((report) => report.records.some((row) => row.isCustomOrder && row.quantity > 0));
    if (!customReports.length) return;
    if (!state.config?.permissions?.canApprove) {
      elements.specialWorkflowStatus.textContent = `偵測到${customReports.length}張客製未到貨採購單；請由採購核准者重新執行計算後自動納入台帳。`;
      elements.specialWorkflowStatus.className = "main-status error";
      return;
    }
    let added = 0; let duplicate = 0; const failures = [];
    for (const report of customReports) {
      try {
        const result = await importPostedReport(report, master, "customer_custom");
        if (result.duplicate) duplicate += 1; else added += 1;
      } catch (error) { failures.push(`${report.fileName}：${error.message}`); }
    }
    await loadLedger();
    elements.specialWorkflowStatus.textContent = `客製單自動辨識完成：新增${added}張、既有或重複${duplicate}張${failures.length ? `、${failures.length}張待處理（${failures.join("；")}）` : ""}；只納入承諾與付款，不扣一般淨需求。`;
    elements.specialWorkflowStatus.className = `main-status ${failures.length ? "error" : "success"}`;
  }
  async function importPostedOrders() {
    if (!state.postedOrderFiles.length || !state.config?.permissions?.canApprove) return;
    elements.postedOrderButton.disabled = true;
    elements.specialWorkflowStatus.textContent = "正在檢查ERP單號、金額、付款月份與重複台帳…";
    try {
      const workbooks = await Promise.all(state.postedOrderFiles.map(readWorkbook));
      const reports = workbooks.map((workbook, index) => core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: state.postedOrderFiles[index].name }));
      let added = 0; let duplicate = 0; let backfilled = 0; let notificationSent = 0; let notificationPending = 0; let notificationFailed = 0;
      for (const report of reports) {
        const result = await importPostedReport(report, state.parsedSources?.master, "manual_posted");
        if (result.baselineBackfilled) backfilled += 1;
        else if (result.duplicate) duplicate += 1;
        else {
          added += 1;
          if (result.notificationStatus === "sent") notificationSent += 1;
          else if (result.notificationStatus === "failed") notificationFailed += 1;
          else if (result.notificationStatus === "pending") notificationPending += 1;
        }
      }
      await loadLedger();
      const notificationMessage = notificationFailed
        ? `；其中${notificationFailed}張摘要寄送失敗，請完成頁首Google授權後在台帳重送`
        : notificationPending
          ? `；其中${notificationPending}張摘要待寄，請先完成頁首Google授權後在台帳重送`
          : notificationSent
            ? `；${notificationSent}張摘要已寄送`
            : "";
      elements.specialWorkflowStatus.textContent = `補登完成：新增${added}張、補回舊版逐品項基準${backfilled}張、重複未計價${duplicate}張${notificationMessage}。新增單已納入目前額度與付款月份；補回基準不會重複占用額度。`;
      elements.specialWorkflowStatus.className = `main-status ${notificationFailed || notificationPending ? "error" : "success"}`;
    } catch (error) {
      elements.specialWorkflowStatus.textContent = `補登停止：${error.message}`;
      elements.specialWorkflowStatus.className = "main-status error";
    } finally { updateSpecialWorkflowReady(); }
  }
  function currentBudget() {
    const read = (element) => Number.isFinite(Number(element.value)) ? Number(element.value) : 0;
    const calculated = core.calculatePurchaseBudget({ forecastCostOutflow: read(elements.forecastCost), targetEndingInventoryCost: read(elements.targetEndingCost),
      openingInventoryCost: read(elements.openingCost), expectedSupplierReturns: read(elements.supplierReturns), purchasedAmountToDate: read(elements.purchasedToDate) });
    const fullBudgetAmount = calculated.availableBudget;
    const release = core.resolveReleasedBudgetAmount({
      checkpoint: elements.checkpoint.value,
      fullBudgetAmount,
      monthStartReleasedAmount: Number(elements.releasedBudget.value || 0)
    });
    return { ...calculated, ...release, fullBudgetAmount, availableBudget: release.releasedBudgetAmount, remainingBudget: release.releasedBudgetAmount - calculated.purchasedAmountToDate };
  }
  function renderBudget() {
    const result = currentBudget(); const revenue = Number(elements.forecastRevenue.value || 0); const terminalRevenue = Number(elements.terminalForecastRevenue.value || 0); const cost = Number(elements.forecastCost.value || 0);
    const summary = effectiveCostSummary();
    const actualCost = summary?.managementCostToDate;
    const cards = [
      createSummaryCard("最新預估整月成本耗用", formatCurrency(cost), summary?.source === "actual_weighted" ? `依${summary.maxSalesDate}前實際成本日均推估` : "資料不足，暫用核准比率備援", "currency"),
      createSummaryCard("本月至今成本耗用", actualCost == null ? "待匯入" : formatCurrencyPrecise(actualCost), summary ? "寬承直接成本＋寬沐供貨原始成本" : state.analysis ? "既有舊草稿未保存成本摘要；本次需重新匯入一次" : "匯入本月銷售後自動計算", "currency"),
      createSummaryCard("目前已釋放可採購額度", formatCurrency(result.releasedBudgetAmount), elements.checkpoint.value === "month-start" ? "月初階段額度" : "月中起自動累計釋放整月額度", "currency"),
      createSummaryCard("截至目前已承諾", formatCurrency(result.purchasedAmountToDate), "正式核准互斥狀態加總", "currency"),
      createSummaryCard("截至目前尚可承諾", formatCurrency(result.remainingBudget), result.remainingBudget < 0 ? "已超出額度" : "尚可核准", `currency ${result.remainingBudget < 0 ? "negative" : ""}`)
    ];
    if (state.review) {
      const currentPayment = state.review.payments.flatMap((row) => row.entries).filter((row) => row.month === elements.month.value).reduce((sum, row) => sum + row.amount, 0);
      cards.push(createSummaryCard("本批核准後尚可承諾", formatCurrency(result.remainingBudget - state.review.totals.approvedAmount), "依最終可核准金額", "currency"));
      cards.push(createSummaryCard("本批本月／未來付款", `${formatCurrency(currentPayment)}／${formatCurrency(state.review.totals.approvedAmount - currentPayment)}`, "依供應商付款觸發點", "currency"));
    }
    elements.budgetSummary.replaceChildren(...cards);
    if (elements.costBreakdown) {
      const releaseDetails = `
        <div><span>月初已釋放額度</span><strong>${formatCurrencyPrecise(result.monthStartReleasedAmount)}</strong><small>未另填正數時，自動釋放整月額度50%</small></div>
        <div><span>月中新增釋放額度</span><strong>${formatCurrencyPrecise(result.additionalReleasedAmount)}</strong><small>${elements.checkpoint.value === "month-start" ? "月中採購時才自動釋放" : "已隨使用時點自動釋放"}</small></div>
        <div><span>累計已釋放額度</span><strong>${formatCurrencyPrecise(result.releasedBudgetAmount)}</strong><small>首頁尚可承諾以此金額扣除正式承諾</small></div>`;
      elements.costBreakdown.innerHTML = summary ? `${releaseDetails}
        <div><span>寬承直接銷售成本</span><strong>${formatCurrencyPrecise(summary.directCost)}</strong><small>所有線上通路＋R00、R01；依進貨價金額</small></div>
        <div><span>寬沐門市供貨原始成本</span><strong>${formatCurrencyPrecise(summary.kuanmuBaseCost)}</strong><small>調撥收貨${summary.transferReceivedCount}筆＋B3配對${summary.b3MatchedCount}筆</small></div>
        <div><span>寬承對寬沐計價參考</span><strong>${formatCurrencyPrecise(summary.kuanmuIntercompanyRevenue)}</strong><small>原始成本×1.11；合併檢視時抵銷</small></div>
        <div><span>本月實際收貨成本</span><strong>${formatCurrencyPrecise(summary.actualReceiptCost)}</strong><small>依採購單實際交貨日</small></div>
        <div><span>目前寬承體系庫存成本</span><strong>${formatCurrencyPrecise(summary.currentInventoryCost)}</strong><small>總倉＋R00＋R01；不含寬沐門市</small></div>
        <div><span>庫存公式驗證</span><strong>${summary.inventoryBridgeCost == null ? "待月初快照" : formatCurrencyPrecise(summary.inventoryBridgeCost)}</strong><small>${escapeHtml(summary.warnings.join(" ") || "期初＋收貨－退貨－目前庫存")}</small></div>` : `${releaseDetails}<p class="budget-note">匯入本月銷售、最新庫存、全部狀態採購單與期間調撥單後，系統會在此拆解成本。</p>`;
    }
    if (state.analysis) renderSelectedAnalysis();
  }
  function markBudgetDirty() {
    state.budgetDirty = true;
    state.budgetEditingMonth ||= elements.month.value;
    state.budgetEditSerial=(state.budgetEditSerial||0)+1;
    elements.budgetPlanStatus.textContent = state.config?.permissions?.canManageBudget
      ? "通路預估或月份額度有尚未儲存的變更；儲存後其他使用者才會讀到。"
      : "目前是本頁暫算；採購核准者或最高權限可儲存為公司共用月份快照。";
    preserveForecastInputs();renderBudget();renderForecastGuard();
  }
  async function saveMonthPlan() {
    if (state.historyMode) { elements.budgetPlanStatus.textContent = "歷史查詢模式只能查看，不能改寫舊月份額度。"; return; }
    if (!state.config?.permissions?.canManageBudget) return;
    if(state.forecastSaving||state.forecastLoading)return;
    if(state.budgetLoadedMonth!==elements.month.value){elements.budgetPlanStatus.textContent='請先完成公司預估讀取，再儲存；本頁內容與本機暫存保留。';return;}
    if(!await checkRuntimeVersion())return;
    if (!state.revenueChannels.length) {
      elements.budgetPlanStatus.textContent = "請先新增至少一個營收預估通路。";
      return;
    }
    const incompleteIndex = state.revenueChannels.findIndex((row) => !["寬承", "寬沐"].includes(row.company) || !String(row.channel || "").trim() || row.amount == null || !Number.isFinite(Number(row.amount)) || Number(row.amount) < 0);
    if (incompleteIndex >= 0) {
      elements.budgetPlanStatus.textContent = `第${incompleteIndex + 1}列尚未完成；請選擇公司與通路／門市，並填入本月預估營收。沒有營收也要明確填0。`;
      return;
    }
    const duplicateKeys = new Set();
    const duplicateIndex = state.revenueChannels.findIndex((row) => {
      const key = `${row.company}::${String(row.channel).trim().toLocaleLowerCase("zh-TW")}`;
      if (duplicateKeys.has(key)) return true;
      duplicateKeys.add(key); return false;
    });
    if (duplicateIndex >= 0) {
      elements.budgetPlanStatus.textContent = `第${duplicateIndex + 1}列與前面的公司及通路／門市重複，請合併金額或刪除重複列。`;
      return;
    }
    elements.saveBudget.disabled = true;
    preserveForecastInputs();const month=elements.month.value,email=state.config.email.toLowerCase(),serial=state.budgetEditSerial||0,draft=state.forecastDraftRecord,restored=state.forecastRestoredRecord;
    state.forecastSaving=true;renderForecastGuard();
    const budget = currentBudget();
    const sourceNote = elements.budgetSourceNote.value.trim() || `${elements.month.value}中性情境管理輸入`;
    try {
      const result = await postJson("/api/procurement/month-plan", {
        analysisMonth: month,
        expectedUpdatedAt:state.monthPlan?.analysisMonth===month?state.monthPlan.updatedAt:'',
        checkpoint: elements.checkpoint.value,
        forecastRevenue: Number(elements.forecastRevenue.value || 0),
        revenueChannels: state.revenueChannels,
        forecastCostOutflow: Number(elements.forecastCost.value || 0),
        targetEndingInventoryCost: Number(elements.targetEndingCost.value || 0),
        openingInventoryCost: Number(elements.openingCost.value || 0),
        expectedSupplierReturns: Number(elements.supplierReturns.value || 0),
        fullBudgetAmount: budget.fullBudgetAmount,
        releasedBudgetAmount: budget.monthStartReleasedAmount,
        sourceNote
      }, {}, "PUT");
      if(result.plan?.analysisMonth!==month||!Number.isFinite(Date.parse(result.plan?.updatedAt))||result.plan?.updatedBy?.toLowerCase()!==email)throw new Error('儲存回覆不完整，尚不能確認成功；請重新讀取公司預估核對，勿重複送出。');
      try{localForecastStore().clear(draft);localForecastStore().clear(restored);state.forecastStorageError='';}catch(error){state.forecastStorageError=`公司已儲存成功，但本機舊暫存無法清除：${error.message}`;}
      if(elements.month.value===month&&state.config?.email?.toLowerCase()===email){
        if((state.budgetEditSerial||0)===serial)applyMonthPlan(result.plan);
        else {state.monthPlan=result.plan;state.budgetDirty=true;preserveForecastInputs();elements.budgetPlanStatus.textContent=`送出時的內容已於${forecastTime(result.plan.updatedAt)}由${result.plan.updatedBy}儲存成功；之後的新輸入尚未儲存，已保留本頁及本機暫存。`;}
      }
    } catch (error) {
      preserveForecastInputs();elements.budgetPlanStatus.textContent = `月份額度儲存未完成：${error.message}；本頁輸入與可用的本機暫存保留，不會自動重送。`;
    } finally { state.forecastSaving=false;renderForecastGuard(); }
  }
  async function downloadRecommendation() {
    if (!state.analysis || !state.activeWorkUnit) return;
    const selected = Array.isArray(state.activeWorkUnit.suppliers) && state.activeWorkUnit.suppliers.length
      ? state.activeWorkUnit.suppliers
      : [state.activeWorkUnit.supplier];
    const scopeLabel = state.activeWorkUnit.label.replace(/[\\/:*?"<>|]/g, "-").slice(0, 80);
    const workflowLabel = state.analysis.meta?.workflowLabel || "採購建議";
    state.returnScope = new Set(selected);
    if(state.recommendationDownloading){recommendationDownloadProgress('產生Excel報表與回匯依據');await new Promise(resolve=>setTimeout(resolve,0));}
    const workbook = core.buildRecommendationWorkbook(state.analysis, outputXlsx, { budget: currentBudget(), selectedSuppliers: selected, workUnit: state.activeWorkUnit });
    globalThis.NewProductReuse.appendEvidence(workbook,outputXlsx,state.analysis.meta?.newProductOrigin);
    appendWorkflowSnapshotSheet(workbook, workflowSnapshot("downloaded"));
    await downloadWorkbookWithManualReasonValidation(workbook, `${elements.month.value}_${elements.checkpoint.value === "mid-month" ? "月中" : elements.checkpoint.value === "month-end" ? "月底" : "月初"}_${scopeLabel}_${workflowLabel}_人工審核.xlsx`);
    state.selectedWorkUnitIds = new Set();
    resetReviewWorkflow(`已下載${state.activeWorkUnit.memberIds?.length || 1}個審核單位的合併採購建議；完成Excel人工填量後，請選擇這一份第一次回匯檔。`);
    setFileInputEnabled(elements.reviewFile, elements.reviewFileLabel, true);
    setWorkflowStep(elements.workflowStepDownload, "done", `已下載${state.activeWorkUnit.label}`);
    setWorkflowStep(elements.workflowStepFirst, "active", "請回匯剛下載並完成填量的Excel");
    await persistWorkflowDraft("downloaded");
    if(state.recommendationDownloading)setRecommendationDownloadStatus(state.localDownloadNeedsPublication
      ? "已送出本機Excel下載；母批次尚未確認共用，其他同仁暫時讀不到。可先填量回匯，送出待核准前必須完成公司共用與台帳核對。原母批次編號保留，不需重新計算。"
      : "已送出Excel下載，請查看瀏覽器下載清單；完成人工填量後，再至第5區回匯這份檔案。",state.localDownloadNeedsPublication?"warning":"success");
  }

  async function activeConsignmentReservations(suppliers = [], { planning = false } = {}) {
    const query = new URLSearchParams();
    [...new Set(suppliers)].filter((supplier) => /普優[瑪碼]|力榮/.test(supplier)).forEach((supplier) => query.append("supplier", supplier));
    if (suppliers.length && !query.size) return new Map();
    if (planning) query.set("purpose", "planning");
    const response = await fetch(`/api/procurement/consignment-reservations?${query}`, {
      headers: { Accept: "application/json" }, cache: "no-store", signal: AbortSignal.timeout(30000)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || result.version !== 1 || result.source !== "approved_not_erp" || !Array.isArray(result.reservations)) {
      throw new Error(`無法核對公司已核准寄庫預留；請確認公司登入及最新版後重試。${result.error || `HTTP ${response.status}`}`);
    }
    const reservations = new Map();
    reservations.sourcesBySku = new Map();
    reservations.issues = [];
    reservations.unverifiedSupplierGroups = new Set();
    if (planning) {
      if (result.purpose !== "planning" || !Array.isArray(result.issues) || typeof result.verified !== "boolean" || result.verified !== (result.issues.length === 0)) throw new Error("公司寄庫預留核對狀態不完整，請確認最新版後重試。");
      for (const issue of result.issues) {
        if (issue.code !== "incomplete_approved_detail" || !issue.batchId || typeof issue.message !== "string" || !Array.isArray(issue.suppliers) || !issue.suppliers.length || !issue.suppliers.every(s => typeof s === "string" && /普優[瑪碼]|力榮/.test(s))) throw new Error("公司寄庫預留警示範圍無法確認，已停止核對。");
        reservations.issues.push(issue);
        issue.suppliers.forEach(s => reservations.unverifiedSupplierGroups.add(/力榮/.test(s) ? "lirong" : "puyouma"));
      }
    }
    const seen = new Set();
    for (const row of result.reservations) {
      const sku = core.normalizeSku(row.sku);
      const key = `${row.batchId}::${sku}`;
      if (!sku || !row.batchId || row.status !== "approved" || !Number.isSafeInteger(row.quantity) || row.quantity <= 0 || seen.has(key)) {
        throw new Error("公司已核准寄庫預留資料不完整或重複，已停止核對，請重新載入後重試。");
      }
      seen.add(key);
      if (row.batchId === state.batchId) continue;
      reservations.set(sku, Number(reservations.get(sku) || 0) + row.quantity);
      if (!reservations.sourcesBySku.has(sku)) reservations.sourcesBySku.set(sku, []);
      reservations.sourcesBySku.get(sku).push(row);
    }
    return reservations;
  }

  function confirmConsignmentReservations(review) {
    const warnings = (review?.warnings || []).filter((warning) => warning.type === "consignment_reservation_conflict");
    if (!warnings.length) return true;
    const confirmed = globalThis.confirm(`公司已核准預留造成以下供貨差異：\n\n${warnings.map((warning) => warning.message).join("\n")}\n\n原人工量保持不變；此提醒不代表供貨已確保。是否確認供貨差異並繼續覆核？`);
    if (!confirmed) return false;
    const skus = new Set(warnings.map((warning) => warning.sku));
    for (const row of review.rows || []) {
      if (!skus.has(row.sku)) continue;
      row.consignmentReservationConfirmed = true;
      row.consignmentReservationConfirmedAt = new Date().toISOString();
      row.consignmentReservationConfirmedBy = state.config?.email || "公司授權使用者";
    }
    return true;
  }

  function confirmPurchaseUnitExceptions(review) {
    const warnings = (review?.warnings || []).filter((warning) => warning.type === "purchase_unit_exception");
    if (!warnings.length) return true;
    const preview = warnings.slice(0, 8).map((warning) => `• ${warning.sku}：人工量${warning.quantity}件／採購單位${warning.packSize}件`).join("\n");
    const remainder = warnings.length > 8 ? `\n另有${warnings.length - 8}項。` : "";
    const confirmed = globalThis.confirm(`本次有${warnings.length}項人工量不符合箱數／採購單位：\n\n${preview}${remainder}\n\n系統不會自動改量。是否確認「仍採用人工量」並繼續？`);
    if (!confirmed) return false;
    const confirmedAt = new Date().toISOString();
    const confirmedBy = state.config?.email || "公司授權使用者";
    const warningSkus = new Set(warnings.map((warning) => warning.sku));
    for (const row of review.rows || []) {
      if (!warningSkus.has(row.sku)) continue;
      row.purchaseUnitExceptionConfirmed = true;
      row.purchaseUnitExceptionConfirmedBy = confirmedBy;
      row.purchaseUnitExceptionConfirmedAt = confirmedAt;
    }
    return true;
  }

  async function reviewReturn() {
    if (!await workflowGate(true)) return;
    state.pendingSummaryAction = null;
    if (!state.reviewFile || !state.analysis || !state.returnScope) return;
    elements.reviewButton.disabled = true; setWorkflowStatus("正在重新檢查人工數量、力榮10件規則、可售至、付款月份與額度…");
    try {
      if (!await loadLedger()) throw new Error("無法核對最新已處理品項，已停止回匯；請先重新整理公司台帳。");
      const baselineRows = workUnitBaselineRows(state.activeWorkUnit);
      const exportedRows = state.analysis.suggestedRows.filter((row) => core.rowMatchesProcurementWorkUnit(row, state.activeWorkUnit));
      const reservedConsignmentBySku = await activeConsignmentReservations(baselineRows.map((row) => row.supplier));
      state.firstReview = core.reviewReturnedWorkbook(state.reviewWorkbook || await readWorkbook(state.reviewFile), XLSX, {
        asOfDate: elements.salesDate.value || today(),
        orderDate: elements.orderDate.value,
        supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES,
        baselineBySku: new Map(analysisBaselineRows().map((row) => [row.sku, row])),
        allowedSkuSet: new Set(baselineRows.map((row) => row.sku)),
        workUnit: state.activeWorkUnit,
        processedSkuSet: new Set((state.ledger?.batches || []).filter(batch => batch.parent_batch_id === state.parentBatchId && batch.id !== state.batchId && batch.status !== "revoked").flatMap(batch => (batch.processed_items || []).filter(item => Number(item.approved_quantity) > 0).map(item => item.sku))),
        exportedSkuSet: new Set(exportedRows.map((row) => row.sku)),
        workflowType: state.analysis?.meta?.workflowType || "general",
        manualAdditionCatalogAvailable: Boolean(state.analysis.manualAdditionCatalog?.rows?.length),
        reservedConsignmentBySku
      });
      if (!state.firstReview.errors.length && (!confirmConsignmentReservations(state.firstReview) || !confirmPurchaseUnitExceptions(state.firstReview))) {
        state.review = null;
        setWorkflowStatus("已取消供貨差異或箱數例外確認；尚未產生覆核表，也未寫入批次。可調整人工量後重新檢查。", "warning");
        return;
      }
      const t = state.firstReview.totals;
      elements.workflowSummary.replaceChildren(
        createSummaryCard("系統建議金額", formatCurrency(t.suggestedAmount), "原始工具建議", "currency"),
        createSummaryCard("人工回匯採購總額", formatCurrency(t.manualAmount), "規則排除前", "currency"),
        createSummaryCard("規則阻擋金額", formatCurrency(t.blockedAmount), "S／專屬週期／贈品", "currency"),
        createSummaryCard("最終可核准金額", formatCurrency(t.approvedAmount), "人工回匯－規則阻擋", "currency"),
        createSummaryCard("本次人工新增", `${state.firstReview.rows.filter((row) => row.manuallyAdded).length}項`, "已由本次計算批次補齊資料")
      );
      setFileInputEnabled(elements.secondReviewFile, elements.secondReviewFileLabel, state.firstReview.errors.length === 0);
      state.review = state.firstReview.errors.length ? null : state.firstReview;
      elements.submitApproval.disabled = state.firstReview.errors.length > 0;
      elements.submitApproval.textContent = "全部沿用並送出待核准";
      if (state.firstReview.errors.length) renderWorkflowErrors(state.firstReview.errors, "第一次回匯尚有阻擋，未產生覆核與異動確認表");
      else {
        clearWorkflowErrors();
        const unitLabel = (state.activeWorkUnit?.label || "採購").replace(/[\\/:*?"<>|]/g, "-").slice(0, 80);
        await downloadWorkbookWithManualReasonValidation(core.buildSecondReviewWorkbook(state.firstReview, outputXlsx), `${elements.month.value}_${unitLabel}_第一次覆核暨異動確認表.xlsx`);
      }
      setWorkflowStep(elements.workflowStepFirst, state.firstReview.errors.length ? "blocked" : "done", state.firstReview.errors.length ? `有${state.firstReview.errors.length}項阻擋` : "第一次覆核已通過");
      setWorkflowStep(elements.workflowStepSecond, state.firstReview.errors.length ? "locked" : "active", state.firstReview.errors.length ? "修正第一次回匯後重跑" : "無異動直接送出；有異動只填變更列");
      setWorkflowStep(elements.workflowStepApproval, state.firstReview.errors.length ? "locked" : "active", state.firstReview.errors.length ? "覆核通過後開放" : "可全部沿用並送出待核准");
      setWorkflowStatus(state.firstReview.errors.length ? `覆核完成但有${state.firstReview.errors.length}項阻擋；請修正第一次回匯後重跑。` : "第一次覆核通過且已下載確認表；沒有異動可直接送出，有異動只需填寫變更品項後回匯同一份檔案。", state.firstReview.errors.length ? "error" : "success");
      if (!state.firstReview.errors.length) { await persistWorkflowDraft("first_reviewed"); await checkSummaryAuthorization(); }
      renderBudget();
    } catch (error) {
      state.firstReview = null; state.review = null;
      renderWorkflowErrors([{ message: error.message }], "第一次回匯失敗，未產生覆核與異動確認表");
      setWorkflowStep(elements.workflowStepFirst, "blocked", "檔案或內容未通過檢查");
      setWorkflowStep(elements.workflowStepSecond, "locked", "第一次覆核通過後開放");
      setWorkflowStatus(`回匯失敗：${error.message}`, "error");
    }
    finally { elements.reviewButton.disabled = !state.reviewFile; }
  }
  async function confirmSecondReview() {
    if (!await workflowGate(true)) return;
    state.pendingSummaryAction = null;
    if (!state.secondReviewFile) return;
    elements.confirmReview.disabled = true; setWorkflowStatus("正在檢查第二次異動量、原因、付款月份與核准金額…");
    try {
      clearWorkflowErrors();
      state.review = core.reviewSecondApprovalWorkbook(await readWorkbook(state.secondReviewFile), XLSX, { asOfDate: elements.salesDate.value || today(), orderDate: elements.orderDate.value, supplierRules: state.procurementRules?.suppliers || core.SUPPLIER_RULES, baselineBySku: new Map(state.firstReview.rows.map((row) => [row.sku, row])) });
      if (!state.review.errors.length && (!confirmConsignmentReservations(state.review) || !confirmPurchaseUnitExceptions(state.review))) {
        state.review = null;
        setWorkflowStatus("已取消供貨差異或箱數例外確認；本次第二次異動尚未套用。", "warning");
        return;
      }
      const t = state.review.totals;
      elements.workflowSummary.replaceChildren(
        createSummaryCard("系統建議金額", formatCurrency(t.suggestedAmount), "原始工具建議", "currency"),
        createSummaryCard("第一次人工回匯", formatCurrency(t.manualAmount), "規則排除前", "currency"),
        createSummaryCard("規則阻擋金額", formatCurrency(t.blockedAmount), "不可核准", "currency"),
        createSummaryCard("異動後核准金額", formatCurrency(t.approvedAmount), "將寫入集中台帳", "currency")
      );
      elements.submitApproval.disabled = state.review.errors.length > 0; elements.submitApproval.textContent = "送出異動後待核准";
      if (state.review.errors.length) renderWorkflowErrors(state.review.errors, "覆核與異動確認表尚有阻擋，禁止送出");
      setWorkflowStep(elements.workflowStepSecond, state.review.errors.length ? "blocked" : "done", state.review.errors.length ? `仍有${state.review.errors.length}項阻擋` : "異動確認已通過");
      setWorkflowStep(elements.workflowStepApproval, state.review.errors.length ? "locked" : "active", state.review.errors.length ? "修正異動確認表後重跑" : "可送出待核准台帳");
      setWorkflowStatus(state.review.errors.length ? `覆核與異動確認表仍有${state.review.errors.length}項阻擋，禁止送出。` : "異動確認通過；可送出待核准台帳，此步驟不寄信。", state.review.errors.length ? "error" : "success");
      if (!state.review.errors.length) { await persistWorkflowDraft("second_reviewed"); await checkSummaryAuthorization(); }
      renderBudget();
    } catch (error) {
      state.review = null; elements.submitApproval.disabled = true;
      renderWorkflowErrors([{ message: error.message }], "覆核與異動確認表檢查失敗，禁止送出");
      setWorkflowStep(elements.workflowStepSecond, "blocked", "檔案或內容未通過檢查");
      setWorkflowStep(elements.workflowStepApproval, "locked", "異動確認通過後開放");
      setWorkflowStatus(`異動確認失敗：${error.message}`, "error");
    }
    finally { elements.confirmReview.disabled = !state.secondReviewFile; }
  }
  function batchPayload() {
    const currentMonthPayment = state.review.payments.flatMap((row) => row.entries).filter((row) => row.month === elements.month.value).reduce((sum, row) => sum + row.amount, 0);
    const availableBySku = new Map();
    state.review.rows.filter((row) => row.finalQty > 0).forEach((row) => availableBySku.set(row.sku, (availableBySku.get(row.sku) || 0) + row.finalQty));
    const mode = state.workflowType === "store_shortage_replenishment" ? "new_order" : "merge_next";
    const linkedNeeds = state.storeShortageNeeds.filter((row) => row.handling_mode === mode).sort((left, right) => String(left.needed_by || "9999").localeCompare(String(right.needed_by || "9999"))).map((row) => {
      const remaining = Math.max(0, Number(availableBySku.get(row.sku) || 0));
      const quantity = Math.min(remaining, shortageBatch.remainingNeed(row));
      availableBySku.set(row.sku, remaining - quantity);
      return { storeCode: row.store_code, sku: row.sku, quantity };
    }).filter((row) => row.quantity > 0);
    const warningParts = [];
    if(state.historyMode && state.crossMonthBudget) warningParts.push(`跨月接續：原分析${elements.month.value}，當月額度${state.crossMonthBudget.month}餘額${state.crossMonthBudget.remaining}`);
    if (currentBudget().remainingBudget - state.review.totals.approvedAmount < 0) warningParts.push("本批核准後超出中性情境尚可承諾額度");
    const purchaseUnitExceptionCount = state.review.rows.filter((row) => row.finalQty > 0 && row.purchaseUnitException && row.purchaseUnitExceptionConfirmed).length;
    if (purchaseUnitExceptionCount) warningParts.push(`箱數例外${purchaseUnitExceptionCount}項（已確認仍採用人工量）`);
    const activityRiskCount = state.review.rows.filter(row => row.activityPlanning && (row.activityPlanning.approvedShortage == null || row.activityPlanning.approvedShortage > 0)).length;
    if (activityRiskCount) warningParts.push(`活動前供貨仍缺或未驗證${activityRiskCount}項，請核對活動備貨明細`);
    const unverifiedSupplyCount = state.review.rows.filter(row => row.finalQty > 0 && row.consignmentSupplyUnverified).length;
    if (unverifiedSupplyCount) warningParts.push(`寄庫資料未取得${unverifiedSupplyCount}項；數量依原建議，供貨尚待總部確認`);
    return {
      ...((state.baseAnalysis||state.analysis)?.appliedRules?.activityDemand?.activityId?{activityId:(state.baseAnalysis||state.analysis).appliedRules.activityDemand.activityId,activityRevision:(state.baseAnalysis||state.analysis).appliedRules.activityDemand.activityRevision}:{}),
      batchId: state.batchId, analysisMonth: elements.month.value, checkpoint: elements.checkpoint.value,
      parentBatchId: state.parentBatchId, workUnitIds: core.procurementWorkUnitIdsForReview(state.review.rows, analysisBaselineRows()),
      supplierSummary: [...new Set(state.review.rows.filter((row) => row.finalQty > 0).map((row) => row.supplier))],
      workflowType: state.workflowType,
      suggestedAmount: state.review.totals.suggestedAmount, manualAmount: state.review.totals.manualAmount, blockedAmount: state.review.totals.blockedAmount,
      approvedAmount: state.review.totals.approvedAmount, adjustmentAmount: state.review.totals.adjustmentAmount, budgetAmount: currentBudget().availableBudget,
      paymentCurrentMonth: currentMonthPayment, paymentFutureMonths: state.review.totals.approvedAmount - currentMonthPayment,
      paymentSchedule: state.review.payments.flatMap((row) => row.entries.map((entry) => ({ supplier: row.supplier, country: row.supplierCountry, ...entry }))),
      approvedItems: state.review.rows.filter((row) => row.finalQty > 0).map((row) => ({
        sku: row.sku, name: row.name || "", supplier: row.supplier || "", quantity: Number(row.finalQty || 0),
        unitCost: Number(row.unitCost || 0), amount: Number(row.finalQty || 0) * Number(row.unitCost || 0)
      })),
      ...(state.workflowType === 'new_product' ? {newProductAllocation:state.review.rows.filter(row=>row.finalQty>0).map(row=>{
        const baseline=analysisBaselineRows().find(r=>r.sku===row.sku);
        if(!baseline?.newProductAllocation) throw new Error(`${row.sku}缺少新品首配來源，請重新產生新品建議。`);
        return baseline.newProductAllocation;
      })} : {}),
      storeShortageNeeds: linkedNeeds,
      warningSummary: warningParts.join("；") || "無",
      idempotencyKey: `${state.batchId}:submit`
    };
  }
  async function postJson(url, payload, headers = {}, method = "POST", options = {}) {
    const response = await fetch(url, { method, headers: { "Content-Type": "application/json", "X-Procurement-Version": APP_VERSION, ...headers }, body: JSON.stringify(payload), ...(options.signal?{signal:options.signal}:{}) });
    const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
    if (!response.ok) {
      const error = new Error(result.error || `HTTP ${response.status}`);
      error.status = response.status;
      throw error;
    }
    return result;
  }
  function newBatchId() {
    const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
    const random = globalThis.crypto?.randomUUID ? crypto.randomUUID().slice(0, 8) : Math.random().toString(36).slice(2, 10);
    return `PP-${stamp}-${random}`;
  }
  function recoverCompleteParentSnapshot(child) {
    const fail=message=>{throw new Error(`原完整母批次暫時缺少，${message}；已停止送審。原回匯內容保留，請保留原Excel並核對來源，不需先重算或重做回匯。`);};
    if(!child?.activeWorkUnit||!['analysis','downloaded','first_reviewed','second_reviewed'].includes(child.stage)||child.batchId||child.analysis?.meta?.newProductOrigin||!['system_recommendation','store_shortage_replenishment'].includes(child.workflowType))fail('此子批次不適用來源恢復');
    const id=child.parentBatchId,a=child.analysis,c=child.controls,meta=a?.meta;
    if(!/^PLAN-\d{14}-[a-z0-9]+$/i.test(id||'')||!String(child.id||'').startsWith(id+'-')||typeof meta?.calculationStartedAt!=='string'||!Number.isFinite(Date.parse(meta.calculationStartedAt))||new Date(meta.calculationStartedAt).toISOString()!==meta.calculationStartedAt||meta.calculationStartedAt.replace(/[-:TZ.]/g,'').slice(0,14)!==id.slice(5,19)||Date.parse(meta.calculationStartedAt)>Date.now()+60000)fail('原母批次編號與計算時間無法核對');
    const day=v=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}$/.test(v)&&Number.isFinite(Date.parse(v+'T00:00:00Z'))&&new Date(v+'T00:00:00Z').toISOString().slice(0,10)===v;
    if(!c||meta.month!==c.month||meta.checkpoint!==c.checkpoint||!['month-start','mid-month'].includes(c.checkpoint)||!['inventoryDate','pendingDate','transferDate','salesDate'].every(k=>day(c[k])))fail('原月份、時點或來源截止日不完整');
    const proof=meta.masterSource,cat=a.manualAdditionCatalog;
    if(!proof?.id||!Number.isFinite(Date.parse(proof.modifiedTime))||!/^[a-f0-9]{64}$/i.test(proof.sha256||'')||cat?.version!==1||!Array.isArray(cat.rows)||!cat.rows.length||cat.itemCount!==cat.rows.length||cat.sourceHash!==proof.sha256||cat.dataAsOfDate!==c.inventoryDate||cat.rows.some(r=>typeof r.sourceInAnalysis!=='boolean'||!r.sku||!Number.isFinite(r.inventoryQty)||r.inventoryQty<0||!Number.isFinite(r.pendingQty)||r.pendingQty<0))fail('未保留完整商品目錄、庫存未交或主檔SHA依據');
    if(!Array.isArray(a.rows)||!a.rows.length||a.rows.length!==a.totals?.analyzedSkuCount||!Number.isInteger(a.appliedRules?.version)||a.appliedRules.version<1||!Number.isFinite(a.totals.suggestedPurchaseQty)||!Number.isFinite(a.totals.suggestedPurchaseAmount))fail('原完整分析或規則版本缺漏');
    const skus=new Set();for(const r of a.rows){if(!r.sku||skus.has(r.sku)||!Number.isFinite(r.suggestedPurchaseQty)||r.suggestedPurchaseQty<0||!Number.isFinite(r.suggestedPurchaseAmount)||r.suggestedPurchaseAmount<0)fail('原品號或建議數量金額無法核對');skus.add(r.sku);}
    if(Math.abs(a.rows.reduce((n,r)=>n+r.suggestedPurchaseQty,0)-a.totals.suggestedPurchaseQty)>0.0001||Math.abs(a.rows.reduce((n,r)=>n+r.suggestedPurchaseAmount,0)-a.totals.suggestedPurchaseAmount)>0.01)fail('原分析件數或金額不守恆');
    const parent={version:child.version,id,parentBatchId:id,stage:'analysis',updatedAt:meta.calculationStartedAt,sharedDraftId:'',sharedDraftRevision:0,activeWorkUnit:null,batchId:'',analysis:structuredClone(a),baseAnalysis:null,workflowType:child.workflowType,selectedSuppliers:[],returnScope:null,firstReview:null,review:null,purchaseStatusSummary:null,costSummary:null,controls:structuredClone(c)};
    const normalized=completeParentShareSnapshot(parent),scope=normalized.analysis.manualAdditionCatalog.rows.filter(r=>r.sourceInAnalysis).map(r=>r.sku);
    if(new Set(normalized.analysis.manualAdditionCatalog.rows.map(r=>r.sku)).size!==normalized.analysis.manualAdditionCatalog.rows.length||scope.length!==skus.size||scope.some(sku=>!skus.has(sku)))fail('子批次未保留原母批次全部分析範圍');
    if(!Array.isArray(a.suggestedRows)||a.suggestedRows.length!==a.rows.filter(r=>r.suggestedPurchaseQty>0).length||new Set(a.suggestedRows.map(r=>r.sku)).size!==a.suggestedRows.length||a.suggestedRows.some(r=>{const original=a.rows.find(x=>x.sku===r.sku);return !original||original.suggestedPurchaseQty!==r.suggestedPurchaseQty||original.suggestedPurchaseAmount!==r.suggestedPurchaseAmount;}))fail('原建議品項清單不完整');
    return parent;
  }
  async function submissionParentSnapshot(parentId,childId) {
    const records=await readWorkflowDrafts();
    const parent=records.find(d=>d.id===parentId&&isParentWorkflowDraft(d));
    if(parent)return parent;
    const child=records.find(d=>d.id===childId)||workflowSnapshot(state.draftStage);
    const recovered=recoverCompleteParentSnapshot(child);
    setWorkflowStatus('正在從原子批次保留的完整計算快照補存母批次；人工回匯內容保持，不重算…');
    state.workflowDrafts=await saveCompleteParentLocal(recovered);
    return recovered;
  }
  async function ensureSubmissionSharedSource() {
    // Legacy snapshots retain their existing continuation policy. Newly computed
    // complete parents must be confirmed before any formal pending-ledger write.
    if (!state.analysis?.meta?.calculationStartedAt) return;
    const parentId = state.parentBatchId, childId = state.draftId, review = state.review;
    if (!parentId || !childId || !state.activeWorkUnit) throw new Error("原母批次或子批次身分不完整，請接續原批次。");
    const assertCurrent = () => {
      if (state.parentBatchId !== parentId || state.draftId !== childId || state.review !== review) throw new Error("操作批次已變更，已停止送出；請確認原批次後重試。");
    };
    setWorkflowStatus("正在核對原母批次公司共用狀態；尚未寫入待核准台帳…");
    let remote;
    try { remote = await fetchSharedWorkflowDraft(parentId); }
    catch (error) {
      if (error.status !== 404) throw error;
      assertCurrent();
      const parent=await submissionParentSnapshot(parentId,childId);
      assertCurrent();
      if (!await autoPublishCompleteParent(parent)) {
        const reason=state.parentPublicationFeedback?.[parentId]?.message||state.parentPublishDraft?.autoShare?.message||'請查看原母批次卡片的未共用原因';
        throw new Error(`原母批次尚未確認共用成功，已停止送出：${reason}`);
      }
      assertCurrent();
      remote = await fetchSharedWorkflowDraft(parentId);
    }
    assertCurrent();
    const original = await decodeSharedSnapshot(remote);
    if (remote.id !== parentId || !isParentWorkflowDraft(original) || original.id !== parentId || original.parentBatchId !== parentId || original.stage !== 'analysis') throw new Error("公司原母批次身分無法核對，已停止送出；原資料保留。");
    if (!await loadLedger()) throw new Error("最新公司台帳核對失敗，已停止送出；請重新整理台帳後重試。");
    assertCurrent();
    setWorkflowStatus("正在同步本次回匯子批次；尚未寫入待核准台帳…");
    const snapshot = workflowSnapshot(state.draftStage);
    const shared = await saveSharedWorkflowDraft(snapshot, Number(snapshot.sharedDraftRevision || 0));
    assertCurrent();
    if (shared.id !== childId || shared.parentBatchId !== parentId) throw new Error("公司子批次回應身分不符，已停止送出。");
    await updateSharedMetadata(snapshot, shared);
    assertCurrent();
  }
  async function submitForApproval() {
    if (state.submissionBusy || !await workflowGate(false) || state.submissionBusy) return;
    if (!state.review || state.review.errors.length) return;
    state.submissionBusy = true; elements.submitApproval.disabled = true;
    try {
      await ensureSubmissionSharedSource();
      if (!await workflowGate(false)) return;
      state.batchId ||= newBatchId();
      setWorkflowStatus("正在寫入待核准台帳；此步驟不寄信…");
      await refreshCrossMonthBudget();
      await postJson("/api/procurement/batches", batchPayload()); elements.approve.disabled = !state.config.permissions?.canApprove; await loadLedger();
      await persistWorkflowDraft("pending_approval");
      setWorkflowStep(elements.workflowStepApproval, "active", state.config.permissions?.canApprove ? "已送待核准，可正式核准" : "已送待核准，等候核准者處理");
      setWorkflowStatus(state.config.permissions?.canApprove ? `批次${state.batchId}已送待核准；尚未寄信。` : `批次${state.batchId}已送待核准，請由採購核准者處理。`, "success");
    } catch (error) { elements.submitApproval.disabled = false; setWorkflowStatus(`送出待核准未完成：${error.message}；原回匯內容保留。`, "error"); }
    finally { state.submissionBusy = false; if (!state.batchId) elements.submitApproval.disabled = false; }
  }
  async function approveBatch() {
    if (!state.batchId || !state.config.permissions?.canApprove || state.summaryActionBusy) return;
    if (state.approved) return retryNotification();
    state.summaryActionBusy = true; elements.approve.disabled = true;
    const action = currentSummaryAction(approveBatch);
    try {
      if (!await checkRuntimeVersion() || !await checkSummaryAuthorization(action)) return;
      if (!action.isCurrent()) { setWorkflowStatus("批次或回匯內容已變更，請確認後重新核准。", "warning"); return; }
      const unverifiedSupply = (state.review?.rows || []).filter(row => row.finalQty > 0 && row.consignmentSupplyUnverified);
      if (unverifiedSupply.length && !globalThis.confirm(`本批有${unverifiedSupply.length}項寄庫資料未取得，尚未確認供貨：\n${unverifiedSupply.slice(0, 12).map(row => `${row.sku}：${row.finalQty}件`).join("\n")}\n${unverifiedSupply.length > 12 ? "另有其它品項，請核對覆核表。\n" : ""}數量依原建議及人工確認，不代表寄庫現貨。總部是否已確認供貨並繼續核准？`)) {
        setWorkflowStatus("已取消核准；請先確認寄庫供貨，原數量及待核准批次保留。", "warning");
        return;
      }
      if (!await workflowGate()) return;
      await refreshCrossMonthBudget();
      setWorkflowStatus("正在正式核准並建立通知工作…");
      await postJson(`/api/procurement/batches/${encodeURIComponent(state.batchId)}/approve`, { idempotencyKey: `${state.batchId}:approve` });
      state.approved = true; elements.erp.disabled = false;
      setWorkflowStep(elements.workflowStepApproval, "done", "正式核准完成，可下載ERP採購檔");
      // 核准後的其他工作失敗不得讓同仁重新核准，摘要失敗只接續寄送。
      const followUpWarnings = [];
      for (const operation of [() => loadLedger(), () => persistWorkflowDraft("approved"), () => saveCostSnapshot()]) {
        try { await operation(); } catch (error) { followUpWarnings.push(error.message); }
      }
      try {
        const noticeResult=await postJson(`/api/procurement/batches/${encodeURIComponent(state.batchId)}/notify`, {}, { "X-Google-Access-Token": googleSources.token() });
        const newProductNoticeText=noticeResult?.newProductNotifications?.total?`新品首配門市通知本次已寄${noticeResult.newProductNotifications.sent}封。`:"";
        elements.retryNotification.disabled = true; await loadLedger().catch(() => false);
        setWorkflowStatus(`正式核准完成，額度摘要郵件已寄送；${newProductNoticeText}現在可下載ERP採購檔。${followUpWarnings.length ? ` 附帶同步待處理：${followUpWarnings.join("；")}` : ""}`, followUpWarnings.length ? "warning" : "success");
      } catch (error) {
        elements.retryNotification.disabled = false;
        handleSummarySendFailure(error, currentSummaryAction(retryNotification));
        setWorkflowStatus(`正式核准與台帳已完成；郵件待重送：${error.message}。ERP檔仍可下載。`, "error");
      }
    } catch (error) { setWorkflowStatus(`核准失敗：${error.message}`, "error"); }
    finally { state.summaryActionBusy = false; elements.approve.disabled = state.approved; }
  }
  async function retryNotification() {
    if (!state.batchId || !state.config?.permissions?.canApprove || state.summaryActionBusy) return;
    state.summaryActionBusy = true; elements.retryNotification.disabled = true;
    let sent = false;
    const action = currentSummaryAction(retryNotification);
    try {
      if (!await checkRuntimeVersion() || !await checkSummaryAuthorization(action)) return;
      if (!action.isCurrent()) { setWorkflowStatus("批次或回匯內容已變更，請確認後重新選擇摘要。", "warning"); return; }
      setWorkflowStatus("正在重送核准摘要郵件…");
      const result = await postJson(`/api/procurement/batches/${encodeURIComponent(state.batchId)}/notify`, {}, { "X-Google-Access-Token": googleSources.token() });
      sent = true;
      await loadLedger().catch(() => false);
      setWorkflowStatus(result.status === "sent" ? "摘要郵件已重送完成。" : "此批次沒有待寄送的摘要。", "success");
    } catch (error) {
      handleSummarySendFailure(error, currentSummaryAction(retryNotification));
      setWorkflowStatus(`郵件仍待重送：${error.message}`, "error");
    } finally { state.summaryActionBusy = false; elements.retryNotification.disabled = sent; }
  }
  function downloadErp() {
    if (!state.review || !state.approved) return;
    try {
      const suppliers = [...new Set(state.review.rows.filter((row) => Number(row.finalQty || 0) > 0).map((row) => row.supplier))];
      if (suppliers.length > 1) {
        elements.activeLedgerRows?.closest(".active-ledger")?.scrollIntoView({ behavior: "smooth", block: "start" });
        setWorkflowStatus(`本批含${suppliers.length}家供應商。請在下方「已承諾批次與額度異動」逐家下載ERP檔並分別回填單號，避免瀏覽器擋住多檔下載。`, "success");
        return;
      }
      suppliers.forEach((supplier) => {
        const safeSupplier = String(supplier || "供應商").replace(/[\\/:*?"<>|]/g, "-").slice(0, 45);
        XLSX.writeFile(core.buildErpPurchaseWorkbook(state.review, XLSX, { approved: true, batchId: state.batchId, supplier }), `${state.batchId}_${safeSupplier}_ERP正式採購單.xlsx`, { compression: true });
      });
      state.erpDownloaded = true; setWorkflowStatus(`已下載${suppliers[0] || "本批"}ERP採購檔；匯入ERP後，請在下方同一供應商列填入ERP採購單號。`, "success");
    }
    catch (error) { setWorkflowStatus(error.message, "error"); }
  }
  elements.newProductFile.addEventListener("change",()=>{state.newProductFile=elements.newProductFile.files[0]||null;state.newProductMissing=false;get('#new-product-file-name').textContent=state.newProductFile?`已選擇：${state.newProductFile.name}`:'尚未選擇新品名單';newProductStatus(state.newProductFile?'已選好名單，可直接建立；會先核對最近母批次、日期與商品主檔。':'請選擇新品名單。');updateSpecialWorkflowReady();});
  get('#new-product-load-parent').addEventListener('click',loadNewProductParent);
  elements.manualDraftFiles.addEventListener("change", () => { state.manualDraftFiles = [...elements.manualDraftFiles.files]; updateSpecialWorkflowReady(); });
  elements.postedOrderFiles.addEventListener("change", () => {
    state.postedOrderFiles = [...elements.postedOrderFiles.files];
    updateSpecialWorkflowReady();
    if (!state.postedOrderFiles.length) return;
    if (!state.config?.permissions?.canApprove) {
      elements.specialWorkflowStatus.textContent = `已選${state.postedOrderFiles.length}份ERP採購單，但目前帳號沒有補登台帳權限。`;
      elements.specialWorkflowStatus.className = "main-status error";
      return;
    }
    elements.specialWorkflowStatus.textContent = `已選${state.postedOrderFiles.length}份ERP採購單：${state.postedOrderFiles.map((file) => file.name).join("、")}。可直接檢查並補登，不必先產生採購建議。`;
    elements.specialWorkflowStatus.className = "main-status success";
  });
  get('#retry-parent-publication').addEventListener('click',async()=>{if(state.parentPublishDraft)await autoPublishCompleteParent(state.parentPublishDraft);});
  get('#refresh-latest-parent').addEventListener('click',loadLatestSharedParent);
  window.addEventListener('focus',()=>{if(state.config&&!state.newCalculationBusy)void loadLatestSharedParent();});
  window.setInterval(()=>{if(state.config&&!document.hidden&&!state.newCalculationBusy)void loadLatestSharedParent();},60000);
  elements.masterRefresh.addEventListener("click", refreshPlanningMaster);
  elements.masterRecheck.addEventListener("click", recheckPlanningMaster);
  elements.newProductButton.addEventListener("click", buildNewProductFlow);
  elements.manualDraftButton.addEventListener("click", buildManualDraftFlow);
  elements.postedOrderButton.addEventListener("click", importPostedOrders);
  elements.reloadLatest.addEventListener("click", () => {
    const url = new URL(window.location.href);
    url.searchParams.set("deploy", state.latestRuntimeVersion || String(Date.now()));
    window.location.replace(url.toString());
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkRuntimeVersion(); });
  window.setInterval(checkRuntimeVersion, 5 * 60 * 1000);
  bindFileInput(elements.masterFile, "masterFile", elements.masterFileName, false, "masterWorkbook");
  bindFileInput(elements.inventoryFile, "inventoryFile", elements.inventoryFileName);
  bindFileInput(elements.pendingFiles, "pendingFiles", elements.pendingFilesName, true);
  bindFileInput(elements.transferFile, "transferFile", elements.transferFileName);
  bindFileInput(elements.consignmentFile, "consignmentFile", elements.consignmentFileName, false, "consignmentWorkbook");
  bindFileInput(elements.lirongConsignmentFile, "lirongConsignmentFile", elements.lirongConsignmentFileName, false, "lirongConsignmentWorkbook");
  bindFileInput(elements.salesFiles, "salesFiles", elements.salesFilesName, true);
  elements.modelFile.addEventListener("change", selectSeasonalModel);
  elements.modelRefresh.addEventListener("click", buildSeasonalModelDraft);
  elements.modelDownloadDraft.addEventListener("click", downloadModelDraft);
  elements.modelApprove.addEventListener("click", approveSeasonalModel);
  bindFileInput(elements.marketingFile, "marketingFile", elements.marketingFileName);
  elements.reviewFile.addEventListener("change", async () => {
    if (!await workflowGate(true)) return;
    state.reviewFile = elements.reviewFile.files[0] || null; state.firstReview = null; state.secondReviewFile = null; state.review = null; state.approved = false;
    resetReasonBatchPanel();
    state.reviewFile = elements.reviewFile.files[0] || null;
    state.batchId = "";
    elements.secondReviewFile.value = "";
    elements.workflowSummary.replaceChildren();
    elements.reviewButton.disabled = !state.reviewFile; setFileInputEnabled(elements.secondReviewFile, elements.secondReviewFileLabel, false); elements.confirmReview.disabled = true;
    elements.submitApproval.disabled = true; elements.submitApproval.textContent = "全部沿用並送出待核准"; elements.approve.disabled = true; elements.retryNotification.disabled = true; elements.erp.disabled = true;
    state.erpDownloaded = false;
    clearWorkflowErrors();
    setWorkflowStep(elements.workflowStepFirst, "active", state.reviewFile ? `已選擇${state.reviewFile.name}` : "請選擇第一次人工回匯檔");
    setWorkflowStep(elements.workflowStepSecond, "locked", "第一次覆核通過後開放");
    setWorkflowStep(elements.workflowStepApproval, "locked", "第一次覆核通過後開放");
    if (!state.reviewFile) return setWorkflowStatus("尚未選擇人工回匯檔。");
    setWorkflowStatus(`正在讀取${state.reviewFile.name}並整理需要填寫原因的品項…`);
    try {
      state.reviewWorkbook = await readWorkbook(state.reviewFile);
      const baselineRows = workUnitBaselineRows(state.activeWorkUnit);
      const exportedRows = state.analysis.suggestedRows.filter((row) => core.rowMatchesProcurementWorkUnit(row, state.activeWorkUnit));
      state.manualReasonCandidates = core.listManualReasonCandidates(state.reviewWorkbook, XLSX, {
        baselineBySku: new Map(baselineRows.map((row) => [row.sku, row])),
        exportedSkuSet: new Set(exportedRows.map((row) => row.sku)),
        workflowType: state.analysis?.meta?.workflowType || "general"
      });
      if (state.reviewWorkbook.SheetNames.includes("09_人工調整原因")) renderReasonBatchPanel();
      else elements.reasonBatchPanel.hidden = true;
      state.draftStage = "downloaded";
      setWorkflowStatus(state.reviewWorkbook.SheetNames.includes("09_人工調整原因")
        ? `已選擇${state.reviewFile.name}；可先批次套用人工原因，再開始第一次回匯檢查。`
        : `已選擇${state.reviewFile.name}；這是舊版報表，可沿用原有自由文字原因回匯，但沒有批次下拉功能。`, "success");
    } catch (error) {
      state.reviewWorkbook = null;
      state.manualReasonCandidates = [];
      elements.reviewButton.disabled = true;
      setWorkflowStatus(`第一次回匯檔讀取失敗：${error.message}`, "error");
    }
  });
  elements.secondReviewFile.addEventListener("change", () => {
    state.secondReviewFile = elements.secondReviewFile.files[0] || null; state.review = null;
    elements.confirmReview.disabled = !state.secondReviewFile; elements.submitApproval.disabled = true; elements.submitApproval.textContent = "送出異動後待核准";
    setWorkflowStep(elements.workflowStepSecond, "active", state.secondReviewFile ? `已選擇${state.secondReviewFile.name}` : "請選擇覆核與異動確認表");
    setWorkflowStatus(state.secondReviewFile ? `已選擇${state.secondReviewFile.name}；請檢查本次異動。` : "有變更時，請回匯已填寫異動量與原因的同一份確認表。");
  });
  elements.selectAllSuppliers.addEventListener("click", () => {
    state.selectedSuppliers = new Set(positiveSupplierNames(state.analysis));
    [elements.supplierFilterList, elements.otherSupplierFilterList].forEach((list) => list.querySelectorAll('input[type="checkbox"]').forEach((input) => { input.checked = state.selectedSuppliers.has(input.value); }));
    resetScopeForNewExport();
  });
  elements.clearSuppliers.addEventListener("click", () => {
    state.selectedSuppliers.clear();
    [elements.supplierFilterList, elements.otherSupplierFilterList].forEach((list) => list.querySelectorAll('input[type="checkbox"]').forEach((input) => { input.checked = false; }));
    resetScopeForNewExport();
  });
  [elements.checkpoint, elements.orderDate, elements.inventoryDate, elements.pendingDate, elements.transferDate, elements.consignmentDate, elements.salesDate].forEach((element) => element.addEventListener("change", () => {
    if (element === elements.checkpoint && elements.checkpoint.value === "month-end") { elements.checkpoint.value = state.lastPurchaseCheckpoint; closingController.open(); return; }
    if (element === elements.checkpoint) state.lastPurchaseCheckpoint = elements.checkpoint.value;
    if (state.analysis || state.monthEndWorkbook) invalidateAnalysis();
    if (element === elements.checkpoint) { if(elements.checkpoint.value === "month-end") { elements.checkpoint.value = "mid-month"; closingController.open(); } renderBudget(); loadHistory(); }
    updateReadyState();
  }));
  elements.month.addEventListener("change", () => {
    if(state.forecastSaving){elements.month.value=state.budgetEditingMonth||elements.month.value;elements.budgetPlanStatus.textContent='月份預估正在儲存，請等候結果再切換月份。';return;}
    if(state.budgetDirty&&state.budgetEditingMonth!==elements.month.value){preserveForecastInputs();if(!confirm(`${state.budgetEditingMonth}預估尚未儲存至公司。${state.forecastStorageError?'本機暫存失敗，切換可能遺失輸入，請先另行保留。':'已保留本機暫存，切回該月可恢復。'}確定切換月份？`)){elements.month.value=state.budgetEditingMonth;return;}}
    if (state.analysis || state.monthEndWorkbook) invalidateAnalysis();
    state.sharedCostSnapshot = null; renderCostSnapshotStatus(); renderModelStatus(); updateReadyState();
    applyHistoryMode();
    Promise.all([loadLedger(), loadMonthPlan(), loadSharedWorkflowDrafts(), loadHistory()]).then(loadCostSnapshot);
  });
  const activityControls = [elements.activityEnabled, elements.activityName, elements.activityStartDate, elements.activityEndDate, elements.activityScope];
  activityControls.forEach(element => element.addEventListener(element === elements.activityName ? "input" : "change", () => {
    state.legacyActivity = null;
    if (state.analysis) invalidateAnalysis();
    renderActivityControls();
    if (elements.activityEnabled.checked && element !== elements.activityName) loadActivityMonthTargets();
  }));
  elements.forecastRevenue.addEventListener("input", () => { updateAutomaticForecastCost(); markBudgetDirty(); });
  elements.releasedBudget.addEventListener("input", markBudgetDirty);
  elements.budgetSourceNote.addEventListener("input", markBudgetDirty);
  elements.purchasedToDate.addEventListener("input", renderBudget); elements.saveBudget.addEventListener("click", saveMonthPlan);
  get('#new-plan-forecast-goto').addEventListener('click',event=>{event.preventDefault();get('#budget-details').open=true;const target=get('#channel-forecast-title');target.tabIndex=-1;target.scrollIntoView({behavior:'smooth',block:'center'});target.focus({preventScroll:true});});
  get('#forecast-restore').addEventListener('click',restoreForecastDraft);
  get('#forecast-discard').addEventListener('click',()=>{const draft=state.forecastRecovery;if(!draft||state.forecastSaving||!state.config?.permissions?.canManageBudget||state.historyMode)return;if(!confirm('確定捨棄畫面所列的這一份本機暫存？不會刪除公司預估或其他分頁暫存。'))return;try{localForecastStore().clear(draft);renderForecastGuard();}catch(error){elements.budgetPlanStatus.textContent=`暫存未捨棄：${error.message}`;}});
  get('#forecast-reload').addEventListener('click',async()=>{if(state.forecastSaving||!await checkRuntimeVersion())return;if(state.budgetDirty){preserveForecastInputs();if(!confirm(`重新讀取會以公司已儲存內容替換本頁欄位。${state.forecastStorageError?'本機暫存失敗，請先另行保留！':'未儲存內容已保留本機，可再恢復比對。'}確定重新讀取？`))return;}await loadMonthPlan({force:true});});
  window.addEventListener('beforeunload',event=>{if(state.budgetDirty||state.forecastSaving){preserveForecastInputs();event.preventDefault();event.returnValue='';}});
  window.addEventListener('storage',event=>{if(event.key?.startsWith('siangstock-forecast-draft-v1:'))renderForecastGuard();});
  elements.addChannel.addEventListener("click", addRevenueChannel); elements.refreshQueue.addEventListener("click", loadLedger); elements.refreshSharedDrafts.addEventListener("click", loadSharedWorkflowDrafts);
  elements.googleConnect.addEventListener("click", connectGoogle); elements.summaryAuthConnect.addEventListener("click", connectGoogle); elements.autoSource.addEventListener("click", loadAutomaticSources);
  elements.storeShortageRows.addEventListener("click", decideStoreShortage);
  [get("#foreign-backorders"), get("#foreign-backorders-confirmed")].forEach(input => input.addEventListener("change", () => {
    if (state.analysis && !state.approved) invalidateAnalysis();
    get("#foreign-backorder-status").textContent = "欠單設定已變更；下次新採購計算採用，既有核准／ERP不回寫。";
  }));
  elements.storeShortageRows.addEventListener("change", (event) => {
    if (event.target.matches("[data-shortage-product-select]")) {
      elements.storeShortageRows.querySelectorAll("[data-shortage-select]").forEach(input => {
        if (input.dataset.sku === event.target.dataset.shortageProductSelect) input.checked = event.target.checked;
      });
      updateStoreShortageSelection();
    } else if (event.target.matches("[data-shortage-select]")) updateStoreShortageSelection();
  });
  elements.storeShortageSelectAll.addEventListener("change", () => {
    elements.storeShortageRows.querySelectorAll("[data-shortage-select]").forEach((input) => { input.checked = elements.storeShortageSelectAll.checked; });
    updateStoreShortageSelection();
  });
  get("#shortage-batch-retry").addEventListener("click", retryStoreShortageBatch);
  elements.storeShortageBatchBar.addEventListener("click", (event) => {
    const button = event.target.closest("[data-shortage-bulk-mode], [data-shortage-bulk-close]");
    if (button) batchDecideStoreShortages(button);
  });
  elements.runShortageOrder.addEventListener("click", async () => { state.shortageRunMode = "new_order"; try { await analyze(); } finally { state.shortageRunMode = "merge_next"; } });
  elements.analyze.addEventListener("click", analyze); elements.download.addEventListener("click", startSelectedWorkUnits);
  elements.monthEndDownload.addEventListener("click", downloadMonthEndReport); elements.monthEndConfirm.addEventListener("click", confirmMonthEnd); elements.monthEndRetryEmail.addEventListener("click", retryMonthEndEmail);
  elements.reviewButton.addEventListener("click", reviewReturn); elements.confirmReview.addEventListener("click", confirmSecondReview);
  elements.submitApproval.addEventListener("click", submitForApproval); elements.approve.addEventListener("click", approveBatch);
  elements.retryNotification.addEventListener("click", retryNotification); elements.erp.addEventListener("click", downloadErp);
  elements.reasonBatchCategory.append(reasonOptionNodes());
  elements.reasonSelectAll.addEventListener("click", () => selectReasonRows(() => true));
  elements.reasonSelectChanged.addEventListener("click", () => selectReasonRows((row) => row.type === "數量增加" || row.type === "數量降低"));
  elements.reasonSelectAdded.addEventListener("click", () => selectReasonRows((row) => row.type === "人工新增品項"));
  elements.reasonSelectS.addEventListener("click", () => selectReasonRows((row) => row.type === "S品人工例外"));
  elements.reasonClearSelection.addEventListener("click", () => selectReasonRows(() => false));
  elements.reasonApplySelected.addEventListener("click", applyReasonToSelected);
  elements.reasonBatchRows.addEventListener("change", (event) => {
    if (event.target.matches("[data-reason-select]")) return updateReasonBatchStatus();
    if (!event.target.matches("[data-reason-category]")) return;
    const candidate = state.manualReasonCandidates.find((row) => row.id === event.target.dataset.reasonCategory);
    if (!candidate) return;
    const tr = event.target.closest("tr");
    const detail = tr.querySelector("[data-reason-detail]").value.trim();
    syncManualReasonCandidate(candidate, event.target.value, detail);
    tr.dataset.reasonComplete = String(manualReasonComplete(candidate));
    updateReasonBatchStatus();
  });
  elements.reasonBatchRows.addEventListener("input", (event) => {
    if (!event.target.matches("[data-reason-detail]")) return;
    const candidate = state.manualReasonCandidates.find((row) => row.id === event.target.dataset.reasonDetail);
    if (!candidate) return;
    const tr = event.target.closest("tr");
    const category = tr.querySelector("[data-reason-category]").value;
    syncManualReasonCandidate(candidate, category, event.target.value.trim());
    tr.dataset.reasonComplete = String(manualReasonComplete(candidate));
    updateReasonBatchStatus();
  });
  elements.restoreReportFile.addEventListener("change", async () => {
    const file = elements.restoreReportFile.files[0];
    if (!file) return;
    try {
      const draft = extractWorkflowSnapshot(await readWorkbook(file));
      restoreWorkflowDraft(draft);
      await persistWorkflowDraft(draft.stage || "downloaded");
      setWorkflowStatus("已從先前下載的採購建議報表恢復批次。", "success");
    } catch (error) { setWorkflowStatus(`無法從報表恢復：${error.message}`, "error"); }
    finally { elements.restoreReportFile.value = ""; }
  });
  sharedActivity=globalThis.ProcurementActivityRegistry.create({version:checkRuntimeVersion,today:()=>new Date(Date.now()+8*3600000).toISOString().slice(0,10),read:activitySettings,
    apply(activity){if(state.analysis)invalidateAnalysis();elements.activityEnabled.checked=true;elements.activityName.value=activity.name||"";elements.activityStartDate.value=activity.startDate||"";elements.activityEndDate.value=activity.endDate||"";elements.activityScope.value=activity.scope||"all";state.activityTargets=Object.fromEntries(Object.entries(activity.monthlyTargets||{}).map(([m,t])=>[m,{...t,source:"本次活動草稿"}]));state.activityTargetSignature="";state.legacyActivity=null;renderActivityControls();},
    warning(){return "供貨交期可能趕不上活動，請及早用最新庫存、全部狀態採購及寄庫資料重新評估。";}
  });
  const puyoumaOrderExport = globalThis.PuyoumaOrderUI.createController({
    dialog: get("#puyouma-order-dialog"), api: globalThis.PuyoumaOrder, core, reader: XLSX, writer: outputXlsx,
    readWorkbook, getConfig: () => state.config, googleSources, ensureCurrent: checkRuntimeVersion,
    afterAuthorize: () => { state.googleAuthorized = Boolean(googleSources.token()); renderGoogleAuthorizationStatus(); }
  });
  const closingController = globalThis.ProcurementMonthEnd.createController({
    document,core,XLSX,writer:outputXlsx,readWorkbook,ensureCurrent:checkRuntimeVersion,getConfig:()=>state.config,googleSources,version:APP_VERSION,
    getLoaded:()=>({master:state.masterFile?[state.masterFile]:[],inventory:state.inventoryFile?[state.inventoryFile]:[],pending:state.pendingFiles,transfer:state.transferFile?[state.transferFile]:[],sales:state.salesFiles,consignment:state.consignmentFile?[state.consignmentFile]:[],dates:{inventory:elements.inventoryDate.value,pending:elements.pendingDate.value,transfer:elements.transferDate.value,sales:elements.salesDate.value}})
  });
  const decisionQuery = globalThis.ProcurementDecisionQuery.createController({
    document, ensureCurrent: checkRuntimeVersion, decode: decodeSharedSnapshot,
    getCurrent: () => state.analysis ? { analysis: state.analysis, controls: state.latestDraft?.analysis === state.analysis ? (state.latestDraft.controls || {}) : {}, id: state.parentBatchId || state.draftId, activeWorkUnit: state.activeWorkUnit } : null,
    getRulesVersion: () => state.procurementRulesVersion,
    getMasterHash: () => state.sourceMetadata?.master?.sha256 || ""
  });
  setInitialDates(); renderCalculationMaster(); renderChannels(); renderBudget(); renderModelStatus(); updateModelControls(); updateReadyState(); checkRuntimeVersion(); hydrateCachedModel(); hydrateWorkflowDrafts(); loadConfig();

  // Guide snapshots contain readiness only; no quantities, amounts or source contents.
  let guidanceContext = '';
  function guidanceSnapshot() {
    const registry=sharedActivity?.guidance?.() || {};
    let activityValid=false;try{globalThis.ProcurementActivityPlanning.normalize(activitySettings(),elements.salesDate.value || today());activityValid=true;}catch{}
    const forecastKeys=state.revenueChannels.map(row=>`${row.company}::${String(row.channel||'').trim().toLocaleLowerCase('zh-TW')}`);
    const forecastComplete=state.revenueChannels.length>0 && state.revenueChannels.every(row=>['寬承','寬沐'].includes(row.company)&&String(row.channel||'').trim()&&row.amount!=null&&row.amount!==''&&Number.isFinite(Number(row.amount))&&Number(row.amount)>=0) && new Set(forecastKeys).size===forecastKeys.length;
    return {parentPublishing:!!state.parentPublishing,parentPublishFailed:!!state.parentPublishDraft,newProductMissing:!!state.newProductMissing,newProductBusy:!!state.newProductBusy,newProductFile:!!state.newProductFile,newProductParent:!!state.newProductSource,newProductChild:!!state.analysis?.meta?.newProductOrigin,monthStart:elements.checkpoint.value==='month-start',forecastSaved:!!state.monthPlan && state.monthPlan.analysisMonth===elements.month.value && globalThis.ProcurementForecastPolicy.completeChannels(state.monthPlan.revenueChannels),forecastError:!!state.newPlanForecastError,forecastDirty:!!state.budgetDirty||!!state.newPlanForecastError,forecastComplete,canManageBudget:!!state.config?.permissions?.canManageBudget,historyMode:!!state.historyMode,workflowLoading:!!state.workflowLoading,crossMonthVerified:!!state.crossMonthVerified,restoredWorkflow:!!state.restoredWorkflow,context:guidanceContext,closing:closingController.guidance(),loggedIn:!!state.config,approved:!!state.approved,batch:!!state.batchId,review:!!state.review,firstReview:!!state.firstReview,returnScope:!!state.returnScope,reviewErrors:!!state.review?.errors?.length,analysis:!!state.analysis,monthEnd:!!state.monthEndWorkbook,summaryBusy:!!state.summaryActionBusy,canApprove:!!state.config?.permissions?.canApprove,
      activityEnabled:!!elements.activityEnabled.checked,activityBusy:!!registry.busy,activityAvailable:!!registry.available,activityDirty:!!registry.dirty,activitySelected:!!registry.selected,canManageActivities:!!registry.canWrite,activityReason:!!get('#activity-registry-reason')?.value.trim(),activityValid,
      transferBusy:!!state.transferActionBusy,transferSyncing:!!state.transferPeriodSyncing,transferError:!!state.transferPeriodError,transferAvailable:!!transferAnalysis()?.appliedRules?.activityDemand && transferAnalysis().appliedRules.activityDemand.enabled!==false && transferAnalysis().appliedRules.activityDemand.method==='monthly-target',transferDraft:!!state.transferDraft,transferDirty:!!state.transferDraftDirty,canSaveTransfer:!get('#save-transfer-activity-draft').disabled,canPublishTransfer:!get('#publish-transfer-activity').disabled,
      dates:!!(elements.month.value&&elements.orderDate.value),master:!!(state.masterFile||state.masterWorkbook),inventory:!!state.inventoryFile,pending:!!state.pendingFiles.length,transfer:!!state.transferFile,sales:!!state.salesFiles.length,analyzeReady:!elements.analyze.disabled,importProgress:state.importProgress,fileCount:[state.inventoryFile,state.pendingFiles.length>0,state.transferFile,state.salesFiles.length>0].filter(Boolean).length};
  }
  globalThis.CompanyGuidance?.register({
    context(target){const area=target.closest?.('#new-product-card,#closing-card,#decision-query-card,#activity-transfer-result,#activity-demand-card,#workflow-panel,#source-title,#source-panel,#manual-source-title,#analyze-button,#result-panel,#budget-panel');if(area){guidanceContext=area.id==='new-product-card'?'new-product':area.id==='closing-card'?'closing':area.id==='decision-query-card'?'decision-query':area.id==='activity-transfer-result'?'activity-handoff':area.id==='activity-demand-card'?'activity-settings':area.id==='workflow-panel'?'workflow':area.id==='result-panel'?'results':area.id==='budget-panel'?'budget':'sources';}return guidanceContext;},
    acceptStatus(status){if(guidanceContext==='new-product')return !!status.closest('#new-product-card');if(guidanceContext==='closing')return status.id==='closing-status';if(state.summaryActionBusy)return !!status.closest('#workflow-panel');if(guidanceContext==='decision-query')return status.id==='decision-status';if(guidanceContext==='activity-settings')return !!status.closest('#activity-demand-card');if(guidanceContext==='activity-handoff')return !!status.closest('#activity-transfer-result');if(guidanceContext==='budget')return ['budget-plan-status','cost-snapshot-status'].includes(status.id);if(guidanceContext==='workflow')return !!status.closest('#workflow-panel');if(guidanceContext==='sources')return ['parent-publication-status','master-guard-status','main-status','source-status','model-run-status','inventory-file-name','pending-files-name','transfer-file-name','sales-files-name'].includes(status.id);if(guidanceContext==='results')return ['main-status','month-end-status'].includes(status.id);return true;},
    progress(){return globalThis.ProcurementGuidance.progress(guidanceSnapshot());},
    statuses:'#recommendation-download-status,#parent-publication-status,#new-product-reuse-status,#closing-status,#cross-month-context,#decision-status,#master-guard-status,#main-status,#source-status,#workflow-status,#special-workflow-status,#model-run-status,#store-shortage-status,#budget-plan-status,#cost-snapshot-status,#month-end-status,#transfer-activity-status,#activity-registry-status,#inventory-file-name,#pending-files-name,#transfer-file-name,#sales-files-name',
    resolve(){return globalThis.ProcurementGuidance.resolve(guidanceSnapshot());}
  });
})();
