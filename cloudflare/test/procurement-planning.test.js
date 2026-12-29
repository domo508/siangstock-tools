import { existsSync, readFileSync } from "node:fs";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

function loadBrowserScript(path, context = {}) {
  const sandbox = { console, TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, Blob, URL, setTimeout, clearTimeout, ...context };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(path, "utf8"), sandbox, { filename: path });
  return sandbox;
}

const xlsxContext = loadBrowserScript("../procurement-planning/assets/xlsx-js-style.bundle.js");
const XLSX = xlsxContext.XLSX;
const jszipContext = loadBrowserScript("../cost-analysis/assets/jszip.min.js", { setImmediate, clearImmediate });
const JSZip = jszipContext.JSZip;
const core = loadBrowserScript("../procurement-planning/core.js", { XLSX }).ProcurementPlanningCore;
const googleSources = loadBrowserScript("../procurement-planning/google-sources.js").ProcurementGoogleSources;
const streamReader = loadBrowserScript("../procurement-planning/inventory-stream-reader.js", { Response, DecompressionStream, File }).ProcurementInventoryStreamReader;
const procurementVersion = JSON.parse(readFileSync("../procurement-planning/version.json", "utf8")).version;

describe("固定 Google 來源頁籤選擇", () => {
  it("力榮優先使用現行下單頁籤並相容舊名", () => {
    expect(googleSources.selectSpreadsheetSheetTitle(["工作表1", "下單"], ["下單", "工作表1"])).toBe("下單");
    expect(googleSources.selectSpreadsheetSheetTitle(["工作表1"], ["下單", "工作表1"])).toBe("工作表1");
  });

  it("頁籤再次改名時只取第一個頁籤，後續仍由欄位檢核把關", () => {
    expect(googleSources.selectSpreadsheetSheetTitle(["供應商新版", "備註"], ["下單", "工作表1"])).toBe("供應商新版");
    expect(() => googleSources.selectSpreadsheetSheetTitle([], ["下單", "工作表1"])).toThrow("沒有可讀取的頁籤");
  });

  it("Google 唯讀來源遇到503會自動重試", async () => {
    let client;
    let attempts = 0;
    const sandbox = loadBrowserScript("../procurement-planning/google-sources.js", {
      URLSearchParams,
      google: { accounts: { oauth2: { initTokenClient: () => {
        client = { callback: null, requestAccessToken: () => client.callback({ access_token: "test-token" }) };
        return client;
      } } } },
      fetch: async () => {
        attempts += 1;
        if (attempts === 1) return { ok: false, status: 503, json: async () => ({ error: { message: "The service is currently unavailable." } }) };
        return { ok: true, status: 200, json: async () => ({ files: [] }) };
      }
    });
    const sources = sandbox.ProcurementGoogleSources;
    sources.initialize("test-client");
    await sources.authorize();
    await expect(sources.listDriveExcelFiles("folder-id")).resolves.toEqual([]);
    expect(attempts).toBe(2);
  });
});

describe("大型庫存串流讀取", () => {
  it("不展開完整工作表也能保留必要庫存欄位", async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存", "實際庫存成本額", "不需欄位"],
      ["T00", "總倉", "A1", "測試床包", 3, 600, "大量說明"],
      ["R00", "台北中山門市", "A1", "測試床包", 1, 200, "大量說明"]
    ]), "工作表1");
    const bytes = XLSX.write(workbook, { type: "array", bookType: "xlsx", compression: true });
    const file = new File([bytes], "大型庫存.xlsx", { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
    const inventory = await streamReader.readInventory(file, core, XLSX);
    expect(inventory.diagnostics.readerMode).toBe("stream");
    expect(inventory.records).toHaveLength(2);
    expect(inventory.bySku.get("A1").quantity).toBe(4);
    expect(inventory.bySku.get("A1").inventoryCost).toBe(800);
  });
});

describe("採購商品分級", () => {
  it("C級但近期穩定成長的X品提高為穩定品", () => {
    expect(core.demandTier("C", "X", 12, 1.2, 4)).toBe("穩定");
    expect(core.demandTier("C", "X", 19, 1.31, 6)).toBe("穩定");
  });

  it("缺少任一持續銷售條件時仍維持低銷", () => {
    expect(core.demandTier("C", "X", 11, 1.2, 4)).toBe("低銷");
    expect(core.demandTier("C", "Y", 12, 1.2, 4)).toBe("低銷");
    expect(core.demandTier("C", "X", 12, 1.19, 4)).toBe("低銷");
    expect(core.demandTier("C", "X", 12, 1.2, 3)).toBe("低銷");
  });

  it("原本已達熱銷門檻的品項不被降級", () => {
    expect(core.demandTier("C", "X", 12, 1.35, 4)).toBe("熱銷");
  });
});

function makeMaster() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "已下架"],
    ["A1", "60天絲測試床包", "V-A1", "普優瑪", 500, 1, "尚可追加", "否"],
    ["A42359-A", "80天絲棉測試床包", "A068-TBA3-5062-00064", "普優瑪", 1035, 1, "尚可追加", "否"],
    ["A2", "60天絲停售床包 60S (S)", "V-A2", "普優瑪", 600, 1, "尚未生產", "否"],
    ["A3", "60天絲正常床包 60S", "V-A3", "普優瑪", 600, 1, "尚可追加", "否"],
    ["A4", "走走多功能收納盒S", "V-A4", "普優瑪", 200, 1, "尚可追加", "否"]
  ]), "工作表1");
  return core.parseProductMasterWorkbook(workbook, XLSX, { fileName: "商品主檔.xlsx" });
}

function makeInventory() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存", "實際庫存成本額"],
    ["T00", "寬承總倉", "A1", "60天絲測試床包", 6, 3000],
    ["R00", "台北門市", "A1", "60天絲測試床包", 2, 1000]
  ]), "乾淨商品");
  return core.parseInventoryWorkbook(workbook, XLSX, { fileName: "最新庫存.xlsx" });
}

describe("大型庫存檔預檢", () => {
  function parseRows(rows) {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存", "實際庫存成本額"],
      ...rows
    ]), "乾淨商品");
    return core.parseInventoryWorkbook(workbook, XLSX, { fileName: "大型庫存.xlsx" });
  }

  it("合併同店倉同品號的零庫存展開列，但保留不同門市", () => {
    const inventory = parseRows([
      ["R00", "台北中山門市", "A1", "測試品", 0, 0],
      ["R00", "台北中山門市", "A1", "測試品", 0, 0],
      ["R06", "文心秀泰門市", "A1", "測試品", 0, 0]
    ]);
    expect(inventory.records).toHaveLength(2);
    expect(inventory.diagnostics).toMatchObject({ sourceRowCount: 3, retainedRowCount: 2, collapsedZeroDuplicateRows: 1, duplicateGroupCount: 1 });
    expect(inventory.records.map((row) => row.warehouseCode)).toEqual(["R00", "R06"]);
  });

  it("同組只有一筆非零庫存時保留該筆並合併零庫存列", () => {
    const inventory = parseRows([
      ["T00", "寬承總倉", "A1", "測試品", 0, 0],
      ["T00", "寬承總倉", "A1", "測試品", 7, 700]
    ]);
    expect(inventory.records).toHaveLength(1);
    expect(inventory.records[0]).toMatchObject({ warehouseCode: "T00", sku: "A1", quantity: 7, inventoryCost: 700 });
    expect(inventory.bySku.get("A1").quantity).toBe(7);
  });

  it("同店倉同品號有多筆非零庫存時明確阻擋", () => {
    expect(() => parseRows([
      ["T00", "寬承總倉", "A1", "測試品", 2, 200],
      ["T00", "寬承總倉", "A1", "測試品", 3, 300]
    ])).toThrow(/庫存檔重複異常.*T00／A1.*第2列=2.*第3列=3/);
  });
});

function makePending() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["單據編碼:", "PR1", "採購日期:", "2026-08-24", "交貨日期:", "2026-08-28"],
    [],
    ["貨號", "品名", "採購價", "數量", "金額", "備註"],
    ["A1", "60天絲測試床包", 500, 5, 2500, "測試"]
  ]), "Sheet1");
  return core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: "未到貨採購單.xlsx" });
}

function makeTransfer() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["單據編碼", "狀態", "調出倉庫名", "調入倉庫名", "貨號", "品名", "數量", "開單日期", "發貨日期", "收貨日期"],
    ["AT1", "提交", "寬承總倉", "翔仔居家-台北中山門市", "A1", "60天絲測試床包", 2, "2026/8/27", "", ""],
    ["AT2", "發貨審核", "寬承總倉", "翔仔居家-台中北屯門市", "A1", "60天絲測試床包", 3, "2026/8/26", "2026/8/27", ""],
    ["AT3", "收貨審核", "寬承總倉", "翔仔居家-新竹東區門市", "A1", "60天絲測試床包", 4, "2026/8/25", "2026/8/26", "2026/8/28"]
  ]), "工作表1");
  return core.parseTransferWorkbook(workbook, XLSX, { fileName: "期間調撥單.xlsx" });
}

function makeConsignment() {
  const workbook = XLSX.utils.book_new();
  const sheet = XLSX.utils.aoa_to_sheet([
    ["普優瑪系統", "產品編號", "編號", "貼標名稱", "商品名稱", "規格", "布用量", "配布用量", "成品價", "最新\n庫存\n08/20", "6/5寄庫\n首批預計8月25出貨"],
    ["", "V-A1", "A1", "", "60天絲測試床包", "", "", "", 500, 2, 5],
    ["", "A068-TBA3-5063-00023", "A42359-A", "", "錯誤重複列", "", "", "", 940, 99, 99],
    ["", "A068-TBA3-5062-00064", "A42359-A", "", "80天絲棉測試床包", "", "", "", 1035, 7, 0],
    ["", "A068-TBA3-6062-00064", "A43359-A", "", "已放棄製作品號", "", "", "", 1035, 0, 20],
    ["", "OEM-1", "", "", "一次性代工品", "", "", "", 100, 0, 10]
  ]);
  sheet.K2.s = { fill: { fgColor: { rgb: "FFF4CCCC" } } };
  sheet.K3.s = { fill: { fgColor: { rgb: "FFF4CCCC" } } };
  sheet.K6.s = { fill: { fgColor: { rgb: "FFF4CCCC" } } };
  XLSX.utils.book_append_sheet(workbook, sheet, "庫存+下單");
  return core.parseConsignmentWorkbook(workbook, XLSX, { fileName: "寄倉.xlsx" });
}

function makeSales() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["銷別", "結帳時間", "貨號", "品名", "銷售量", "實收金額", "開單倉編號", "開單倉名稱"],
    ["銷貨", "2026-08-25 12:00:00", "A1", "60天絲測試床包", 38, 38000, "R00", "台北門市"],
    ["訂貨", "2026-08-18 12:00:00", "A1", "60天絲測試床包", 14, 14000, "R01", "台中門市"],
    ["退貨", "2026-08-12 12:00:00", "A1", "60天絲測試床包", -1, -1000, "R00", "台北門市"],
    ["取貨", "2026-08-20 12:00:00", "A1", "60天絲測試床包", 6, 0, "T00", "總倉"],
    ["銷貨", "2025-08-25 12:00:00", "A1", "60天絲測試床包", 10, 10000, "R00", "台北門市"]
  ]), "工作表1");
  return core.parseSalesWorkbook(workbook, XLSX, { fileName: "近年銷售.xlsx" });
}

function makeForecastModel() {
  const workbook = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["目前活躍SKU模型建議"],
    [],
    [],
    ["ERP品號", "品名", "SKU建議模型", "SKU最佳WAPE", "材質類別", "輔助類別名稱", "類別建議模型", "類別WAPE", "類別可信度"],
    ["A1", "60天絲測試床包", "近期6週", 0.4, "天絲", "天絲｜床包｜5尺床包", "近期70%＋同期30%", 0.25, "高"]
  ]), "SKU模型建議");
  XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
    ["類別需求池回測總覽"],
    [],
    [],
    ["範圍", "材質類別", "類別最佳模型", "類別WAPE", "可信度"],
    ["普優瑪", "天絲", "近期70%＋同期30%", 0.26, "高"]
  ]), "類別模型總覽");
  return core.parseForecastModelWorkbook(workbook, XLSX, { fileName: "季節模型.xlsx" });
}

describe("採購規劃核心鎖定公式", () => {
  it("完整採購檔同時有上次採購價與未稅採購價時採用本次未稅價格", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["單據編碼", "狀態", "貨號", "品名", "上次採購價", "未稅採購價", "採購數量", "交貨數量", "未交數量", "金額"],
      ["PR2026090017", "主管審核", "D32387", "追加抱枕套", 95, 105, 80, 0, 80, 8400]
    ]), "採購明細");
    const report = core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: "完整採購檔.xlsx" });
    expect(report.records[0]).toMatchObject({ documentCode: "PR2026090017", sku: "D32387", orderedQuantity: 80, unitCost: 105, orderedAmount: 8400 });
  });

  it("月初只釋放第一階段額度，月中與月底自動累計釋放整月額度", () => {
    expect(core.resolveReleasedBudgetAmount({ checkpoint: "month-start", fullBudgetAmount: 2659538.3, monthStartReleasedAmount: 1329769.15 })).toEqual({
      checkpoint: "month-start", monthStartReleasedAmount: 1329769.15, additionalReleasedAmount: 0, releasedBudgetAmount: 1329769.15
    });
    expect(core.resolveReleasedBudgetAmount({ checkpoint: "mid-month", fullBudgetAmount: 2659538.3, monthStartReleasedAmount: 1329769.15 })).toEqual({
      checkpoint: "mid-month", monthStartReleasedAmount: 1329769.15, additionalReleasedAmount: 1329769.15, releasedBudgetAmount: 2659538.3
    });
    expect(core.resolveReleasedBudgetAmount({ checkpoint: "month-end", fullBudgetAmount: 2659538.3, monthStartReleasedAmount: 1329769.15 }).releasedBudgetAmount).toBe(2659538.3);
    expect(core.resolveReleasedBudgetAmount({ checkpoint: "month-start", fullBudgetAmount: 2244326, monthStartReleasedAmount: 0 })).toEqual({
      checkpoint: "month-start", monthStartReleasedAmount: 1122163, additionalReleasedAmount: 0, releasedBudgetAmount: 1122163
    });
  });

  it("不完整或異常驟降的成本試算不得覆蓋公司共用快照", () => {
    const previous = { forecastCost: 2840127.71 };
    const incomplete = core.assessCostSnapshotPromotion({
      analysisMonth: "2026-09",
      previous,
      summary: { month: "2026-09", minSalesDate: "2026-09-18", maxSalesDate: "2026-09-24", currentMonthSalesRecordCount: 57, forecastCost: 720899.9 }
    });
    expect(incomplete.allowed).toBe(false);
    expect(incomplete.reasons.join("；")).toContain("未涵蓋月初");
    expect(incomplete.reasons.join("；")).toContain("25%");

    const complete = core.assessCostSnapshotPromotion({
      analysisMonth: "2026-09",
      previous,
      summary: { month: "2026-09", minSalesDate: "2026-09-01", maxSalesDate: "2026-09-24", currentMonthSalesRecordCount: 5000, forecastCost: 2900000 }
    });
    expect(complete).toMatchObject({ allowed: true, reasons: [] });
  });

  it("以明確客製備註辨識客訂，並排除一般未到貨淨需求", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["單據編碼:", "ERP-CUSTOM-1", "採購日期:", "2026-09-14", "廠商名稱:", "普優瑪", "備註:", "台北/新竹 客製"],
      [],
      ["貨號", "品名", "採購價", "數量", "金額", "備註"],
      ["A1", "客戶特殊尺寸", 500, 2, 1000, "台北"],
      ["A3", "拍照樣但非客製", 600, 1, 600, "新竹"]
    ]), "Sheet1");
    const report = core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: "客製單.xlsx" });
    expect(report.metadata).toMatchObject({ documentCode: "ERP-CUSTOM-1", supplier: "普優瑪", isCustomOrder: true });
    expect(report.records.every((row) => row.isCustomOrder)).toBe(true);
    expect(report.records[0].customChannel).toBe("台北");
    const pending = core.aggregatePendingReports([report]);
    expect(pending.bySku.size).toBe(0);
    expect(pending.customRecords).toHaveLength(2);
  });

  it("SA／OA／SB／OB品號固定排除一般需求，四筆SEMO另列組合品原因", () => {
    ["SA832", "OA568", "SB1005", "OB129"].forEach((sku) => expect(core.isCustomerCustomSku(sku)).toBe(true));
    expect(core.isCustomerCustomSku("OA41361")).toBe(false);
    expect(core.isAutomaticProcurementExcludedSku("OA41361")).toBe(true);
    expect(core.isCustomerCustomSku("A41361")).toBe(false);
    expect(core.customerCustomExclusionReason("OA41361")).toContain("組合品號");
    expect(core.customerCustomExclusionReason("OA568")).toContain("一次性客製");

    const pendingWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pendingWorkbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "採購價", "數量", "金額", "備註"],
      ["OA568", "客製床包", 500, 2, 1000, "台北"]
    ]), "工作表1");
    const pendingReport = core.parsePendingPurchaseWorkbook(pendingWorkbook, XLSX, { fileName: "客製前綴採購.xlsx" });
    expect(pendingReport.records[0]).toMatchObject({ sku: "OA568", isCustomOrder: true, customChannel: "" });
    expect(core.aggregatePendingReports([pendingReport]).bySku.size).toBe(0);

    const combinationWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(combinationWorkbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "採購價", "數量", "金額", "備註"],
      ["OA41361", "SEMO組合品", 600, 1, 600, ""]
    ]), "工作表1");
    const combinationReport = core.parsePendingPurchaseWorkbook(combinationWorkbook, XLSX, { fileName: "組合品.xlsx" });
    expect(combinationReport.records[0]).toMatchObject({ sku: "OA41361", isCustomOrder: false, automaticProcurementExcluded: true });
    expect(core.aggregatePendingReports([combinationReport]).bySku.size).toBe(0);
    expect(core.aggregatePendingReports([combinationReport]).customRecords).toHaveLength(0);

    const masterWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(masterWorkbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "已下架"],
      ["A1", "一般床包", "V-A1", "普優瑪", 500, 1, "尚可追加", "否"],
      ["OA568", "90X200X25客製床包", "V-OA568", "普優瑪", 500, 1, "尚可追加", "否"],
      ["OA41361", "SEMO組合品", "V-OA41361", "家禾", 600, 1, "尚未生產", "否"]
    ]), "工作表1");
    const salesWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(salesWorkbook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "實收金額", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026-08-25 12:00:00", "A1", "一般床包", 20, 20000, "R00", "台北門市"],
      ["銷貨", "2026-08-25 12:00:00", "OA568", "客製床包", 2, 2000, "R00", "台北門市"],
      ["銷貨", "2026-08-25 12:00:00", "OA41361", "SEMO組合品", 1, 1000, "R00", "台北門市"]
    ]), "工作表1");
    const recommendations = core.buildProcurementRecommendations({
      master: core.parseProductMasterWorkbook(masterWorkbook, XLSX), inventory: makeInventory(), pendingReports: [], consignment: makeConsignment(),
      salesReports: [core.parseSalesWorkbook(salesWorkbook, XLSX)], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    });
    expect(recommendations.rows.map((row) => row.sku)).toContain("A1");
    expect(recommendations.rows.some((row) => core.isCustomerCustomSku(row.sku))).toBe(false);
    expect(recommendations.productExclusions).toEqual(expect.arrayContaining([
      expect.objectContaining({ sku: "OA568", type: "一次性客製品號排除" }),
      expect.objectContaining({ sku: "OA41361", type: "組合品號排除" })
    ]));
    expect(() => core.buildSpecialProcurementAnalysis({
      baseAnalysis: recommendations, workflowType: "new_product", rows: [{ sku: "OA568", firstMonthQty: 2 }],
      master: core.parseProductMasterWorkbook(masterWorkbook, XLSX), inventory: makeInventory(), pendingReports: []
    })).toThrow(/客製採購流程/);
  });

  it("8×7尺商品視為一次性客製尺寸，不列一般採購與寄庫", () => {
    expect(core.isEightBySevenCustomItem("8x7尺羽絨被")).toBe(true);
    expect(core.isEightBySevenCustomItem("8X7呎兩用被套")).toBe(true);
    expect(core.isEightBySevenCustomItem("8×7 尺薄被套")).toBe(true);
    expect(core.isEightBySevenCustomItem("6x7尺兩用被套")).toBe(false);
    expect(core.isAutomaticProcurementExcludedItem("F14008", "8x7尺羽絨被")).toBe(true);
    expect(core.isCustomerCustomItem("F14008", "8×7尺羽絨被")).toBe(true);
    expect(core.customerCustomExclusionReason("F14008", "8×7尺羽絨被")).toContain("客製尺寸");

    const pendingWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pendingWorkbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "採購價", "數量", "金額", "備註"],
      ["F14008", "8x7尺羽絨被", 3000, 1, 3000, "台北"]
    ]), "工作表1");
    const pendingReport = core.parsePendingPurchaseWorkbook(pendingWorkbook, XLSX, { fileName: "8x7客製採購.xlsx" });
    expect(pendingReport.records[0]).toMatchObject({ automaticProcurementExcluded: true, isCustomOrder: true });
    expect(core.aggregatePendingReports([pendingReport]).bySku.size).toBe(0);
    expect(core.aggregatePendingReports([pendingReport]).customRecords).toHaveLength(1);

    const masterWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(masterWorkbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "已下架"],
      ["A1", "一般床包", "V-A1", "普優瑪", 500, 1, "尚可追加", "否"],
      ["F14008", "8×7尺羽絨被", "V-F14008", "潤泰羽絨", 3000, 1, "尚可追加", "否"]
    ]), "工作表1");
    const salesWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(salesWorkbook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "實收金額", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026-08-25 12:00:00", "A1", "一般床包", 20, 20000, "R00", "台北門市"],
      ["銷貨", "2026-08-25 12:00:00", "F14008", "8×7尺羽絨被", 3, 15000, "R00", "台北門市"]
    ]), "工作表1");
    const master = core.parseProductMasterWorkbook(masterWorkbook, XLSX);
    const recommendations = core.buildProcurementRecommendations({
      master, inventory: makeInventory(), pendingReports: [], consignment: makeConsignment(),
      salesReports: [core.parseSalesWorkbook(salesWorkbook, XLSX)], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    });
    expect(recommendations.rows.map((row) => row.sku)).not.toContain("F14008");
    expect(recommendations.productExclusions).toContainEqual(expect.objectContaining({ sku: "F14008", type: "8×7尺客製尺寸排除" }));
    expect(() => core.buildSpecialProcurementAnalysis({
      baseAnalysis: recommendations, workflowType: "new_product", rows: [{ sku: "F14008", firstMonthQty: 1 }],
      master, inventory: makeInventory(), pendingReports: []
    })).toThrow(/8×7尺客製尺寸/);
  });

  it("全部狀態採購單會排除新單與已結案未交量，並按實際交貨日計入收貨成本", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["採購單編碼", "狀態", "單據是否關閉", "收貨單開單日", "貨號", "品名", "採購數量", "交貨數量", "未交數量", "採購價"],
      ["PR-DRAFT", "新單", "否", "", "A1", "草稿", 2, 0, 2, 500],
      ["PR-OPEN", "主管審核", "否", "", "A1", "正式未到貨", 3, 0, 3, 500],
      ["PR-PARTIAL-CLOSED", "部分到貨", "是", "2026-09-11", "A2", "部分到貨已結案", 4, 3, 1, 600],
      ["PR-PARTIAL-OPEN", "部分到貨", "否", "2026-09-12", "A3", "部分到貨未結案", 5, 2, 3, 700],
      ["PR-FULL", "已全部到貨", "是", "2026-08-31", "A4", "前月收貨", 1, 1, 0, 800]
    ]), "工作表1");
    const report = core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: "全部狀態.xlsx" });
    const pending = core.aggregatePendingReports([report]);
    const summary = core.summarizePurchaseReports([report], "2026-09");
    expect(pending.bySku.get("A1").quantity).toBe(3);
    expect(pending.bySku.has("A2")).toBe(false);
    expect(pending.bySku.get("A3").quantity).toBe(3);
    expect(summary).toMatchObject({ actualReceiptCost: 3200, receiptDocumentCount: 2, pendingQuantity: 6, draftDocumentCount: 1, closedPartialDocumentCount: 1 });
  });

  it("臨時追加採購以原訂購量為準，不因新單狀態變成0", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["狀態", "ERP品號", "採購數量"],
      ["新單", "A1", 12]
    ]), "追加名單");
    const report = core.parsePendingPurchaseWorkbook(workbook, XLSX, { fileName: "臨時追加.xlsx" });
    expect(report.records[0]).toMatchObject({ sku: "A1", quantity: 0, orderedQuantity: 12 });
    expect(core.buildTemporaryAdditionalPurchaseRows([report])[0]).toMatchObject({ sku: "A1", quantity: 12 });
  });

  it("新品首批名單只需上市日與通路，首月需求改由系統估算", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "預計／實際上市日", "預計販售通路或門市", "相似類別", "備註"],
      ["A1", "2026-09-20", "官網、台北門市", "天絲", "首批由系統估算"]
    ]), "新品名單");
    const parsed = core.parseNewProductWorkbook(workbook, XLSX, { fileName: "新品.xlsx" });
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.records[0]).toMatchObject({ sku: "A1", listedDate: "2026-09-20", channels: "官網、台北門市", legacyFirstMonthQty: null, similarCategory: "天絲", remark: "首批由系統估算" });
  });

  it("下載版新品空白範本已移除首月預估量欄位", () => {
    const workbook = XLSX.read(readFileSync("../procurement-planning/assets/new-product-initial-purchase-template.xlsx"), { type: "buffer" });
    const headers = XLSX.utils.sheet_to_json(workbook.Sheets["新品首批名單"], { header: 1, range: 3, defval: "" })[0];
    expect(headers).toEqual(["ERP品號", "預計／實際上市日", "預計販售通路或門市", "相似類別", "備註"]);
    expect(headers).not.toContain("首月預估量");
  });

  it("新品首批名單仍相容舊版相似品號欄位", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "預計／實際上市日", "預計販售通路或門市", "首月預估量", "相似品號", "是否已納入行銷預估"],
      ["A2", "2026-09-21", "全部通路", 20, "A42359-A", "是"]
    ]), "舊版新品名單");
    const parsed = core.parseNewProductWorkbook(workbook, XLSX, { fileName: "舊版新品.xlsx" });
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.records[0]).toMatchObject({ sku: "A2", legacyFirstMonthQty: 20, similarSku: "A42359-A", marketingIncluded: "是" });
  });

  it("新品ERP品號若被Excel讀成日期，不會誤當INVALID DATE重複品號", () => {
    const workbook = { SheetNames: ["新品名單"], Sheets: { 新品名單: {} } };
    const invalidDate = new Date(Number.NaN);
    const fixtureXlsx = { utils: { sheet_to_json: () => [
      ["ERP品號", "預計／實際上市日", "預計販售通路或門市", "相似類別", "備註"],
      [invalidDate, "2026-11-03", "全部通路", "水洗棉", ""],
      [new Date(Number.NaN), "2026-11-03", "全部通路", "水洗棉", ""],
      ["A101112", "2026-11-03", "全部通路", "水洗棉", ""]
    ] } };
    const parsed = core.parseNewProductWorkbook(workbook, fixtureXlsx, { fileName: "日期格式錯置.xlsx" });
    expect(parsed.records).toHaveLength(1);
    expect(parsed.records[0]).toMatchObject({ sku: "A101112", listedDate: "2026-11-03" });
    expect(parsed.errors).toHaveLength(2);
    expect(parsed.errors.every((row) => row.message.includes("ERP品號欄被讀成日期格式"))).toBe(true);
    expect(parsed.errors.some((row) => row.message.includes("重複"))).toBe(false);
  });

  it("新品ERP品號全欄誤套日期格式時仍從原始文字完整還原", () => {
    const rows = [
      ["ERP品號", "預計／實際上市日", "預計販售通路或門市", "相似類別", "備註"],
      ...Array.from({ length: 36 }, (_, index) => [
        `NP-STYLE-${String(index + 1).padStart(3, "0")}`,
        "2026-11-03",
        "全部通路",
        "水洗棉",
        ""
      ])
    ];
    const sourceWorkbook = XLSX.utils.book_new();
    const sourceSheet = XLSX.utils.aoa_to_sheet(rows);
    for (let row = 2; row <= 37; row += 1) sourceSheet[`A${row}`].z = "yyyy-mm-dd";
    XLSX.utils.book_append_sheet(sourceWorkbook, sourceSheet, "新品首批名單");
    const sourceBytes = XLSX.write(sourceWorkbook, { type: "buffer", bookType: "xlsx", cellStyles: true });
    const browserBytes = sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength);
    const browserReadWorkbook = XLSX.read(browserBytes, core.NEW_PRODUCT_WORKBOOK_READ_OPTIONS);
    const parsed = core.parseNewProductWorkbook(browserReadWorkbook, XLSX, { fileName: "新品首批_格式污染驗收.xlsx" });
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.records).toHaveLength(36);
    expect(parsed.records[0].sku).toBe("NP-STYLE-001");
    expect(parsed.records[35].sku).toBe("NP-STYLE-036");
  });

  it("新品ERP欄真正填入日期時仍逐列阻擋，不影響其它正常品號", () => {
    const sourceWorkbook = XLSX.utils.book_new();
    const sourceSheet = XLSX.utils.aoa_to_sheet([
      ["ERP品號", "預計／實際上市日", "預計販售通路或門市", "相似類別", "備註"],
      [46329, "2026-11-03", "全部通路", "水洗棉", "錯填日期"],
      ["NP-VALID-001", "2026-11-03", "全部通路", "水洗棉", "正常品號"]
    ]);
    sourceSheet.A2.z = "yyyy-mm-dd";
    sourceSheet.A3.z = "yyyy-mm-dd";
    XLSX.utils.book_append_sheet(sourceWorkbook, sourceSheet, "新品首批名單");
    const sourceBytes = XLSX.write(sourceWorkbook, { type: "buffer", bookType: "xlsx", cellStyles: true });
    const browserBytes = sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength);
    const browserReadWorkbook = XLSX.read(browserBytes, core.NEW_PRODUCT_WORKBOOK_READ_OPTIONS);
    const parsed = core.parseNewProductWorkbook(browserReadWorkbook, XLSX, { fileName: "新品首批_日期誤填驗收.xlsx" });
    expect(parsed.records).toEqual([expect.objectContaining({ sku: "NP-VALID-001" })]);
    expect(parsed.errors).toEqual([expect.objectContaining({ sourceRow: 2, message: expect.stringContaining("ERP品號欄被讀成日期格式") })]);
  });

  it("新品首月需求由成熟同類系統估算，舊版首月預估量不再左右建議", () => {
    const peerRows = [0.8, 1, 1.2].map((daily, index) => ({
      sku: `PEER-${index + 1}`,
      name: "60天絲測試床包",
      materialCategory: "天絲",
      mainCategory: "床包",
      size: "無尺寸",
      forecastDailyQty: daily,
      hqDailyQty: daily,
      storeDailyByCode: {},
      discontinued: false,
      sellThroughStop: false,
      externalPurchaseBlocked: false
    }));
    const common = {
      baseAnalysis: { rows: peerRows, meta: {}, totals: {} },
      workflowType: "new_product",
      fileName: "新品.xlsx",
      master: makeMaster(),
      inventory: makeInventory(),
      pendingReports: [],
      supplierRules: core.SUPPLIER_RULES
    };
    const lowLegacy = core.buildSpecialProcurementAnalysis({ ...common, rows: [{ sku: "A1", listedDate: "2026-10-19", channels: "全部通路", similarCategory: "天絲", legacyFirstMonthQty: 1 }] });
    const highLegacy = core.buildSpecialProcurementAnalysis({ ...common, rows: [{ sku: "A1", listedDate: "2026-10-19", channels: "全部通路", similarCategory: "天絲", legacyFirstMonthQty: 999 }] });
    expect(lowLegacy.rows[0].newProductSystemReference).toMatchObject({ firstMonthDemandQty: 30, sampleCount: 3, reliability: "中" });
    expect(lowLegacy.rows[0].suggestedPurchaseQty).toBe(highLegacy.rows[0].suggestedPurchaseQty);
  });

  it("新品報表並列近12週與三年同季需求，但正式建議不重複加乘季節倍率", () => {
    const peerRows = [0.8, 1, 1.2].map((daily, index) => ({
      sku: `SEASON-PEER-${index + 1}`,
      name: "60天絲測試床包",
      materialCategory: "天絲",
      mainCategory: "床包",
      size: "無尺寸",
      recent12Qty: 42,
      forecastDailyQty: daily,
      hqDailyQty: daily,
      storeDailyByCode: {},
      seasonalProfileReliability: "高",
      discontinued: false,
      sellThroughStop: false,
      externalPurchaseBlocked: false
    }));
    const baseAnalysis = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-10-21", checkpoint: "month-start"
    });
    baseAnalysis.rows = peerRows;
    const special = core.buildSpecialProcurementAnalysis({
      baseAnalysis,
      workflowType: "new_product",
      rows: [{ sku: "A1", listedDate: "2026-10-21", channels: "全部通路", similarCategory: "天絲" }],
      fileName: "新品.xlsx",
      master: makeMaster(),
      inventory: makeInventory(),
      pendingReports: [],
      supplierRules: core.SUPPLIER_RULES
    });
    const row = special.rows[0];
    expect(row.newProductSystemReference).toMatchObject({
      recent12WeekFirstMonthDemandQty: 15,
      seasonalFirstMonthDemandQty: 30,
      adoptedFirstMonthDemandQty: 30,
      firstMonthDemandQty: 30,
      seasonalMultiplier: 2,
      seasonalReliability: "高"
    });
    expect(row.suggestedPurchaseQty).toBe(22);
    const output = core.buildRecommendationWorkbook(special, XLSX);
    const report = XLSX.utils.sheet_to_json(output.Sheets["05_新品採購建議"], { defval: "" })[0];
    expect(report).toMatchObject({
      "新品近12週首月需求": 15,
      "新品三年同季首月需求": 30,
      "新品季節倍率": 2,
      "新品季節可信度": "高",
      "新品系統首月需求": 30,
      "新品需求採用說明": "系統採用成熟同類既有季節調整結果；不重複加乘季節倍率",
      "建議採購量": 22
    });
  });

  it("水洗棉保留長絨棉父材質，並優先採同品類同尺寸成熟樣本", () => {
    expect(core.inferMaterialHierarchy({ name: "4.5x6.5尺薄被套 [水洗燕麥杏]", supplier: "普優瑪" })).toMatchObject({
      parentMaterialCategory: "長絨棉", subMaterialCategory: "水洗棉", purchaseTab: "長絨棉"
    });
    const master = makeMaster();
    master.bySku.set("NP-WASH-1", {
      ...master.bySku.get("A1"), sku: "NP-WASH-1", supplierSku: "V-NP-WASH-1", supplier: "普優瑪",
      name: "4.5x6.5尺薄被套 [水洗棉-岩棕]", mainCategory: "薄被套", size: "4.5x6.5尺", unitCost: 500, moq: 1
    });
    const peers = [0.2, 0.4].map((daily, index) => ({
      sku: `WASH-PEER-${index + 1}`, name: `4.5x6.5尺薄被套 [水洗${index ? "藍灰" : "燕麥杏"}]`,
      materialCategory: "水洗棉", purchaseTab: "長絨棉", mainCategory: "薄被套", size: "4.5x6.5尺",
      forecastDailyQty: daily, hqDailyQty: daily, storeDailyByCode: {}, discontinued: false, sellThroughStop: false, externalPurchaseBlocked: false
    }));
    peers.push({
      sku: "WASH-OTHER-SIZE", name: "6x7尺薄被套 [水洗可可咖]", materialCategory: "水洗棉", purchaseTab: "長絨棉",
      mainCategory: "薄被套", size: "6x7尺", forecastDailyQty: 3, hqDailyQty: 3, storeDailyByCode: {}, discontinued: false, sellThroughStop: false, externalPurchaseBlocked: false
    });
    const result = core.buildSpecialProcurementAnalysis({
      baseAnalysis: { rows: peers, meta: {}, totals: {} }, workflowType: "new_product",
      rows: [{ sku: "NP-WASH-1", listedDate: "2026-10-21", channels: "全部通路", similarCategory: "水洗棉" }],
      fileName: "新品.xlsx", master, inventory: makeInventory(), pendingReports: [], supplierRules: core.SUPPLIER_RULES
    });
    expect(result.rows[0].newProductSystemReference).toMatchObject({
      parentMaterialCategory: "長絨棉", subMaterialCategory: "水洗棉", productType: "薄被套", productSize: "4.5x6.5尺",
      firstMonthDemandQty: 10, sampleCount: 2, referenceScope: "同父材質／子材質／品類／尺寸", reliability: "低"
    });
  });

  it("同品類同尺寸多個新品共用首批需求池，不把完整需求複製到每個花色", () => {
    const master = makeMaster();
    for (const [sku, color] of [["NP-COLOR-1", "岩棕"], ["NP-COLOR-2", "微曦"]]) {
      master.bySku.set(sku, {
        ...master.bySku.get("A1"), sku, supplierSku: `V-${sku}`, supplier: "普優瑪", name: `5尺床包組 [水洗棉-${color}]`,
        mainCategory: "床包", size: "5尺", unitCost: 500, moq: 1
      });
    }
    const peers = [1, 1, 1].map((daily, index) => ({
      sku: `COLOR-PEER-${index + 1}`, name: `5尺床包組 [水洗棉-${index}]`, materialCategory: "水洗棉", purchaseTab: "長絨棉",
      mainCategory: "床包", size: "5尺", forecastDailyQty: daily, hqDailyQty: daily, storeDailyByCode: {},
      discontinued: false, sellThroughStop: false, externalPurchaseBlocked: false
    }));
    const result = core.buildSpecialProcurementAnalysis({
      baseAnalysis: { rows: peers, meta: {}, totals: {} }, workflowType: "new_product",
      rows: ["NP-COLOR-1", "NP-COLOR-2"].map((sku) => ({ sku, listedDate: "2026-10-21", channels: "全部通路", similarCategory: "水洗棉" })),
      fileName: "新品.xlsx", master, inventory: makeInventory(), pendingReports: [], supplierRules: core.SUPPLIER_RULES
    });
    expect(result.rows.map((row) => row.newProductSystemReference.firstMonthDemandQty)).toEqual([15, 15]);
    expect(result.rows.reduce((sum, row) => sum + row.newProductSystemReference.firstMonthDemandQty, 0)).toBe(30);
    expect(result.rows.every((row) => row.newProductSystemReference.categoryDemandPoolQty === 30)).toBe(true);
  });

  it("新品首批由匯入一路驗收到未修改核准、人工異動覆核與ERP守恆", () => {
    const sourceWorkbook = XLSX.utils.book_new();
    const sourceSheet = XLSX.utils.aoa_to_sheet([
      ["ERP品號", "預計／實際上市日", "預計販售通路或門市", "相似類別", "備註"],
      ["NP-E2E-1", "2026-11-03", "全部通路", "天絲", "端到端驗收樣本"]
    ]);
    sourceSheet.A2.z = "yyyy-mm-dd";
    XLSX.utils.book_append_sheet(sourceWorkbook, sourceSheet, "新品首批名單");
    const sourceBytes = XLSX.write(sourceWorkbook, { type: "buffer", bookType: "xlsx" });
    const browserBytes = sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength);
    const browserReadWorkbook = XLSX.read(browserBytes, core.NEW_PRODUCT_WORKBOOK_READ_OPTIONS);
    const parsed = core.parseNewProductWorkbook(browserReadWorkbook, XLSX, { fileName: "新品首批_端到端驗收.xlsx" });
    expect(parsed.errors).toHaveLength(0);
    expect(parsed.records).toEqual([expect.objectContaining({
      sku: "NP-E2E-1", listedDate: "2026-11-03", channels: "全部通路", similarCategory: "天絲"
    })]);

    const master = makeMaster();
    master.bySku.set("NP-E2E-1", {
      ...master.bySku.get("A3"),
      sku: "NP-E2E-1",
      supplierSku: "V-NP-E2E-1",
      name: "60天絲新品5尺床包",
      supplier: "上林",
      unitCost: 600,
      moq: 1,
      productStatus: "尚可追加"
    });
    const base = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-10-20", checkpoint: "month-start"
    });
    base.rows.push(...[0.8, 1, 1.2].map((daily, index) => ({
      sku: `NP-PEER-${index + 1}`,
      name: "60天絲5尺床包",
      materialCategory: "天絲",
      mainCategory: "床包",
      size: "5尺床包",
      forecastDailyQty: daily,
      hqDailyQty: daily,
      storeDailyByCode: {},
      discontinued: false,
      sellThroughStop: false,
      externalPurchaseBlocked: false
    })));
    const special = core.buildSpecialProcurementAnalysis({
      baseAnalysis: base,
      workflowType: "new_product",
      rows: parsed.records,
      fileName: "新品首批_端到端驗收.xlsx",
      master,
      inventory: makeInventory(),
      pendingReports: [makePending()],
      supplierRules: core.SUPPLIER_RULES
    });
    expect(special.rows).toHaveLength(1);
    expect(special.rows[0]).toMatchObject({
      sku: "NP-E2E-1",
      suggestedPurchaseQty: 30,
      suggestedPurchaseAmount: 18000,
      newProductSystemReference: expect.objectContaining({ firstMonthDemandQty: 30, sampleCount: 3 })
    });

    const baselineBySku = new Map(special.rows.map((row) => [row.sku, row]));
    const allowedSkuSet = new Set(special.rows.map((row) => row.sku));
    const unchangedWorkbook = core.buildRecommendationWorkbook(special, XLSX);
    expect(unchangedWorkbook.SheetNames).toContain("05_新品採購建議");
    expect(unchangedWorkbook.SheetNames).toContain("06_普優瑪新品寄庫");
    expect(unchangedWorkbook.SheetNames.some((name) => /^03(?:A|B\d|C|D)_/.test(name))).toBe(false);
    expect(unchangedWorkbook.SheetNames.some((name) => /^04[AB]_/.test(name))).toBe(false);
    const newProductHeaders = XLSX.utils.sheet_to_json(unchangedWorkbook.Sheets["05_新品採購建議"], { header: 1, defval: "" })[0];
    expect(newProductHeaders).not.toContain("寄倉現貨");
    expect(newProductHeaders).not.toContain("粉紅排程");
    expect(newProductHeaders).not.toContain("寄倉缺口");
    expect(newProductHeaders).not.toContain("目前實際可採購量");
    const unchangedReview = core.reviewReturnedWorkbook(unchangedWorkbook, XLSX, {
      asOfDate: "2026-10-20", orderDate: "2026-10-20", baselineBySku, allowedSkuSet
    });
    expect(unchangedReview.errors).toHaveLength(0);
    expect(unchangedReview.rows).toEqual([expect.objectContaining({
      sku: "NP-E2E-1", suggestedQty: 30, finalQty: 30, approvedAmount: 18000, reason: ""
    })]);
    const legacyNewProductWorkbook = core.buildRecommendationWorkbook(special, XLSX);
    legacyNewProductWorkbook.SheetNames.splice(1, 0, "03B1_普優瑪_天絲");
    legacyNewProductWorkbook.Sheets["03B1_普優瑪_天絲"] = legacyNewProductWorkbook.Sheets["05_新品採購建議"];
    const legacyNewProductReview = core.reviewReturnedWorkbook(legacyNewProductWorkbook, XLSX, {
      asOfDate: "2026-10-20", orderDate: "2026-10-20", baselineBySku, allowedSkuSet
    });
    expect(legacyNewProductReview.errors).toHaveLength(0);
    expect(legacyNewProductReview.rows).toHaveLength(1);
    expect(legacyNewProductReview.rows[0]).toMatchObject({ sku: "NP-E2E-1", finalQty: 30 });
    const unchangedErp = core.buildErpPurchaseWorkbook(unchangedReview, XLSX, { approved: true, batchId: "PP-E2E-UNCHANGED" });
    const unchangedErpRows = XLSX.utils.sheet_to_json(unchangedErp.Sheets["通用貨品數量"], { header: 1, defval: "" });
    expect(unchangedErpRows.slice(1)).toEqual([["NP-E2E-1", "60天絲新品5尺床包", "", "", 30, 600, "", "寬承總倉"]]);
    expect(unchangedErpRows.slice(1).reduce((sum, row) => sum + Number(row[4] || 0), 0)).toBe(unchangedReview.rows.reduce((sum, row) => sum + row.finalQty, 0));
    expect(unchangedErpRows.slice(1).reduce((sum, row) => sum + Number(row[4] || 0) * Number(row[5] || 0), 0)).toBe(unchangedReview.totals.approvedAmount);

    const adjustedWorkbook = core.buildRecommendationWorkbook(special, XLSX);
    const purchaseSheetName = "05_新品採購建議";
    const purchaseSheet = adjustedWorkbook.Sheets[purchaseSheetName];
    const purchaseHeaders = XLSX.utils.sheet_to_json(purchaseSheet, { header: 1, defval: "" })[0];
    const manualQtyColumn = purchaseHeaders.indexOf("人工確認採購量");
    const manualReasonColumn = purchaseHeaders.indexOf("人工調整原因類別");
    expect(manualQtyColumn).toBeGreaterThanOrEqual(0);
    expect(manualReasonColumn).toBeGreaterThanOrEqual(0);
    purchaseSheet[XLSX.utils.encode_cell({ r: 1, c: manualQtyColumn })] = { t: "n", v: 36 };
    purchaseSheet[XLSX.utils.encode_cell({ r: 1, c: manualReasonColumn })] = { t: "s", v: "需求增加，人工提高數量" };
    expect(XLSX.utils.sheet_to_json(purchaseSheet, { defval: "" })[0]).toMatchObject({
      "人工確認採購量": 36,
      "人工調整原因類別": "需求增加，人工提高數量"
    });
    const firstReview = core.reviewReturnedWorkbook(adjustedWorkbook, XLSX, {
      asOfDate: "2026-10-20", orderDate: "2026-10-20", baselineBySku, allowedSkuSet
    });
    expect(firstReview.errors).toHaveLength(0);
    expect(firstReview.rows[0]).toMatchObject({ suggestedQty: 30, confirmedQty: 36, finalQty: 36, approvedAmount: 21600 });
    const secondWorkbook = core.buildSecondReviewWorkbook(firstReview, XLSX, { batchId: "PP-E2E-ADJUSTED" });
    const finalReview = core.reviewSecondApprovalWorkbook(secondWorkbook, XLSX, {
      asOfDate: "2026-10-20", orderDate: "2026-10-20", baselineBySku: new Map(firstReview.rows.map((row) => [row.sku, row]))
    });
    expect(finalReview.errors).toHaveLength(0);
    expect(finalReview.rows[0]).toMatchObject({ sku: "NP-E2E-1", finalQty: 36, approvedAmount: 21600 });
    const adjustedErp = core.buildErpPurchaseWorkbook(finalReview, XLSX, { approved: true, batchId: "PP-E2E-ADJUSTED" });
    const adjustedErpRows = XLSX.utils.sheet_to_json(adjustedErp.Sheets["通用貨品數量"], { header: 1, defval: "" }).slice(1);
    expect(adjustedErpRows).toHaveLength(finalReview.rows.filter((row) => row.finalQty > 0).length);
    expect(adjustedErpRows.reduce((sum, row) => sum + Number(row[4] || 0), 0)).toBe(finalReview.rows.reduce((sum, row) => sum + row.finalQty, 0));
    expect(adjustedErpRows.reduce((sum, row) => sum + Number(row[4] || 0) * Number(row[5] || 0), 0)).toBe(finalReview.totals.approvedAmount);
  });

  it("枕頭本體固定歸四季枕芯，枕套不誤判", () => {
    expect(core.inferMaterialCategory({ mainCategory: "枕頭", style2: "羽絨", name: "PRIMARIO羽絨軟枕" })).toBe("枕芯");
    expect(core.inferMaterialCategory({ mainCategory: "枕芯", name: "機能記憶枕" })).toBe("枕芯");
    expect(core.inferMaterialCategory({ mainCategory: "枕套", style2: "天絲", name: "60天絲枕套2入" })).toBe("天絲");
    expect(core.inferMaterialCategory({ mainCategory: "床包", style2: "天絲", name: "床包組含枕頭套" })).toBe("天絲");
  });

  it("只把品名結尾的獨立括號(S)視為售完即停", () => {
    expect(core.isSellThroughStopName("60天絲床包 60S (S)")).toBe(true);
    expect(core.isSellThroughStopName("60天絲床包 60S（Ｓ）")).toBe(true);
    expect(core.isSellThroughStopName("60天絲床包 60S (S)   ")).toBe(true);
    expect(core.isSellThroughStopName("60天絲床包(S)追加說明")).toBe(false);
    expect(core.isSellThroughStopName("60天絲床包 60S")).toBe(false);
    expect(core.isSellThroughStopName("走走多功能收納盒S")).toBe(false);
    expect(core.isSellThroughStopName("WH-W36BS")).toBe(false);
    expect(core.LOCKED_RULES.sellThroughTransferRule).toContain("不足只顯示缺貨");
    expect(core.LOCKED_RULES.sellThroughTransferRule).toContain("不得轉成供應商採購");
  });

  it("淨採購需求只扣公司庫存與未到貨，絕不扣工廠寄倉", () => {
    const base = core.calculateNetProcurementDemand({
      forecastDemandQty: 20,
      safetyStockQty: 5,
      availableInventoryQty: 8,
      pendingPurchaseQty: 3,
      factoryConsignmentQty: 9999
    });
    const withoutConsignment = core.calculateNetProcurementDemand({
      forecastDemandQty: 20,
      safetyStockQty: 5,
      availableInventoryQty: 8,
      pendingPurchaseQty: 3,
      factoryConsignmentQty: 0
    });
    expect(base).toBe(14);
    expect(withoutConsignment).toBe(14);
  });

  it("小於1且加權分數低於0.5時不採購", () => {
    expect(core.roundSuggestedQuantity(0.8, 0.49)).toBe(0);
    expect(core.roundSuggestedQuantity(0.8, 0.5)).toBe(1);
    expect(core.roundSuggestedQuantity(1.2, 0.2)).toBe(2);
  });

  it("依供應商套用快速補貨、短交期與預設交期分級", () => {
    expect(core.resolveSupplyProfile("普優瑪寢具有限公司")).toMatchObject({
      key: "puyouma", leadDays: 5, safetyBufferDays: { "熱銷": 7, "穩定": 4, "低銷": 0 }
    });
    expect(core.resolveSupplyProfile("力榮興業")).toMatchObject({
      key: "shortLead", leadDays: 14, safetyBufferDays: { "熱銷": 7, "穩定": 0, "低銷": 0 }
    });
    expect(core.resolveSupplyProfile("尚未建檔供應商")).toMatchObject({ key: "default", leadDays: 14 });
  });

  it("依供應商檢視期分級，0天只保留人工判斷", () => {
    const rules = [
      { name: "潤泰羽絨", leadDays: 70, reviewPeriod: "90-120", paymentRule: "採購當月30%、到貨月份70%" },
      { name: "歐必斯", leadDays: 10, reviewPeriod: 0, paymentRule: "採購當月100%" }
    ];
    expect(core.resolveSupplyProfile("潤泰羽絨", rules, "熱銷")).toMatchObject({ reviewDays: 90, leadDays: 70, manualReview: false });
    expect(core.resolveSupplyProfile("潤泰羽絨", rules, "穩定")).toMatchObject({ reviewDays: 105, leadDays: 70, manualReview: false });
    expect(core.resolveSupplyProfile("潤泰羽絨", rules, "低銷")).toMatchObject({ reviewDays: 120, leadDays: 70, manualReview: false });
    expect(core.resolveSupplyProfile("歐必斯", rules, "熱銷")).toMatchObject({ reviewDays: 0, leadDays: 10, manualReview: true });
  });

  it("春節停工備貨只在國外供應商的補貨範圍跨入停工期時啟動", () => {
    const rule = { enabled: true, closureStart: "2027-01-16", recoveryDate: "2027-02-28", extraDays: 53 };
    expect(core.resolveSpringFestivalAdjustment({ asOfDate: "2026-09-14", supplierCountry: "國外", horizonDays: 175, rule })).toMatchObject({ active: true, extraDays: 53 });
    expect(core.resolveSpringFestivalAdjustment({ asOfDate: "2026-09-14", supplierCountry: "國內", horizonDays: 175, rule }).active).toBe(false);
    expect(core.resolveSpringFestivalAdjustment({ asOfDate: "2026-09-14", supplierCountry: "國外", horizonDays: 30, rule }).active).toBe(false);
    expect(core.resolveSpringFestivalAdjustment({ asOfDate: "2027-03-01", supplierCountry: "國外", horizonDays: 175, rule }).active).toBe(false);
  });

  it("預設供應商規則保留0903檢視期與後續確認的上林28天", () => {
    expect(core.resolveSupplyProfile("潤泰羽絨", [], "熱銷")).toMatchObject({ reviewDays: 90, leadDays: 70 });
    expect(core.resolveSupplyProfile("潤泰羽絨", [], "穩定")).toMatchObject({ reviewDays: 105, leadDays: 70 });
    expect(core.resolveSupplyProfile("尚美", [], "穩定")).toMatchObject({ reviewDays: 60, leadDays: 7 });
    expect(core.resolveSupplyProfile("昭元棉業", [], "熱銷")).toMatchObject({ reviewDays: 90, leadDays: 50 });
    expect(core.resolveSupplyProfile("上林", [], "穩定")).toMatchObject({ reviewDays: 28, leadDays: 5 });
    expect(core.resolveSupplyProfile("南通泰而逸纺织品有限公司", [], "熱銷")).toMatchObject({ reviewDays: 0, leadDays: 30, manualReview: true });
  });

  it("供應商選單保留五家主要供應商並把零建議與阻擋廠商列入其它", () => {
    const analysis = {
      suggestedRows: [{ supplier: "潤泰羽絨", suggestedPurchaseAmount: 6122 }],
      rows: [
        { supplier: "潤泰羽絨", externalPurchaseBlocked: false, manualSupplierReview: false },
        { supplier: "泰能脊康", externalPurchaseBlocked: true, manualSupplierReview: false },
        { supplier: "新供應商", externalPurchaseBlocked: false, manualSupplierReview: false }
      ],
      productExclusions: []
    };
    const catalog = core.supplierSelectionCatalog(analysis, core.SUPPLIER_RULES);
    expect(catalog.primary.map((item) => item.name)).toEqual(["普優瑪寢具有限公司", "力榮", "上林", "潤泰羽絨", "泰能脊康"]);
    expect(catalog.primary.find((item) => item.name === "泰能脊康")).toMatchObject({ suggestedCount: 0, reviewCount: 1 });
    expect(catalog.other.some((item) => item.name === "家禾")).toBe(true);
    expect(catalog.other.some((item) => item.name === "新供應商")).toBe(true);
    const managed = core.supplierSelectionCatalog(analysis, core.SUPPLIER_RULES, ["家禾"]);
    expect(managed.primary.map((item) => item.name)).toEqual(["家禾"]);
    expect(managed.other.some((item) => item.name === "潤泰羽絨")).toBe(true);
  });

  it("寄倉不足只產生寄庫缺口，不改向其他供應商", () => {
    expect(core.evaluateConsignmentSupply({ confirmedPurchaseQty: 10, currentConsignmentQty: 12, scheduledBeforeDueQty: 0 })).toEqual({
      currentGap: 0, gapAfterSchedule: 0, status: "現有寄倉可直接覆蓋"
    });
    expect(core.evaluateConsignmentSupply({ confirmedPurchaseQty: 10, currentConsignmentQty: 3, scheduledBeforeDueQty: 7 }).status).toBe("排程量可覆蓋；交期待確認");
    expect(core.evaluateConsignmentSupply({ confirmedPurchaseQty: 10, currentConsignmentQty: 3, scheduledBeforeDueQty: 2 })).toEqual({
      currentGap: 7, gapAfterSchedule: 5, status: "缺貨警示：需新增寄庫單"
    });
  });

  it("採購預算顯示預估可採購、已採購與尚可採購", () => {
    expect(core.calculatePurchaseBudget({
      forecastCostOutflow: 4000000,
      targetEndingInventoryCost: 11000000,
      openingInventoryCost: 10500000,
      expectedSupplierReturns: 50000,
      purchasedAmountToDate: 1200000
    })).toEqual({ availableBudget: 4550000, purchasedAmountToDate: 1200000, remainingBudget: 3350000 });
  });

  it("上林固定28天檢視，國外餘款改以實際到貨月份認列且金額守恆", () => {
    expect(core.resolveSupplyProfile("上林實業", [], "穩定")).toMatchObject({ reviewDays: 28, leadDays: 5 });
    const domestic = core.calculatePaymentSchedule({ supplier: "力榮", orderDate: "2026-09-20", amount: 123380, confirmedQty: 290, consignmentAvailableQty: 300, supplyMode: "consignment" });
    expect(domestic).toMatchObject({ status: "PASS", supplierCountry: "國內", expectedArrivalDate: "2026-09-25" });
    expect(domestic.entries).toEqual([{ trigger: "預計到貨100%", date: "2026-09-25", month: "2026-09", amount: 123380 }]);
    const foreign = core.calculatePaymentSchedule({ supplier: "凱信達", orderDate: "2026-09-20", amount: 100000 });
    expect(foreign).toMatchObject({ supplierCountry: "國外", expectedShipmentDate: "", expectedArrivalDate: "2026-11-29" });
    expect(foreign.entries[1].trigger).toBe("預計到貨70%（實際到貨後認列）");
    expect(foreign.entries.map((row) => row.amount)).toEqual([30000, 70000]);
    expect(foreign.entries.reduce((sum, row) => sum + row.amount, 0)).toBe(100000);
  });

  it("力榮依集中規則套用不同尺寸，特定規格優先於其它品項", () => {
    const rules = [
      { supplier: "力榮", conditionMode: "structured", productCategory: "床包", sizeOption: "5尺", ruleName: "床包5尺", matchText: "床包|5尺", quantity: 20, enabled: true },
      { supplier: "力榮", conditionMode: "structured", productCategory: "床包", sizeOption: "6尺", ruleName: "床包6尺", matchText: "床包|6尺", quantity: 20, enabled: true },
      { supplier: "力榮", conditionMode: "structured", productCategory: "其它品項", sizeOption: "全部規格", ruleName: "其它品項", matchText: "", quantity: 10, enabled: true }
    ];
    expect(core.purchaseUnitFromRules("力榮", { name: "5尺床包 [楷嶼 A]" }, "", rules)).toBe(20);
    expect(core.purchaseUnitFromRules("力榮", { name: "6尺床包 [楷嶼 A]" }, "", rules)).toBe(20);
    expect(core.purchaseUnitFromRules("力榮", { name: "3.5尺床包 [楷嶼 A]" }, "", rules)).toBe(10);
    expect(core.purchaseUnitFromRules("力榮", { name: "一般配件" }, "", rules)).toBe(10);
    expect(core.roundByPack(14, 10, 20, 14)).toMatchObject({ down: 10, up: 20, quantity: 10, direction: "向下" });
    expect(core.roundByPack(14, 10, 10, 14)).toMatchObject({ down: 10, up: 20, quantity: 20, direction: "向上" });
  });

  it("力榮寄庫逐品號讀取各自採購單位", () => {
    const rules = [
      { supplier: "力榮", conditionMode: "structured", productCategory: "床包", sizeOption: "5尺", ruleName: "床包5尺", matchText: "床包|5尺", quantity: 20, enabled: true },
      { supplier: "力榮", conditionMode: "structured", productCategory: "其它品項", sizeOption: "全部規格", ruleName: "其它品項", matchText: "", quantity: 10, enabled: true }
    ];
    const recommendations = { asOfDate: "2026-10-07", rows: [
      { sku: "A42346-A", supplier: "力榮", name: "5尺床包 [楷嶼 A]", tier: "穩定", forecastDailyQty: 0.2, unitCost: 100, externalPurchaseBlocked: false },
      { sku: "X1", supplier: "力榮", name: "一般配件", tier: "穩定", forecastDailyQty: 0.2, unitCost: 100, externalPurchaseBlocked: false }
    ] };
    const rows = core.buildLirongConsignmentRecommendations(recommendations, { bySku: new Map() }, { purchaseUnitRules: rules });
    expect(rows[0].upQty % 20).toBe(0);
    expect(rows[1].upQty % 10).toBe(0);
  });

  it("集中採購單位可覆寫普優瑪箱入數，未確認的其它品項回到單件", () => {
    const rules = [
      { supplier: "普優瑪寢具有限公司", ruleName: "床包5尺", matchText: "床包|5尺", quantity: 20, enabled: true },
      { supplier: "普優瑪寢具有限公司", ruleName: "其它品項", matchText: "特殊新品", quantity: null, enabled: true }
    ];
    expect(core.purchaseUnitFromRules("普優瑪", { name: "60天絲床包", size: "5尺" }, "", rules)).toBe(20);
    expect(core.purchaseUnitFromRules("普優瑪", { name: "特殊新品" }, "", rules)).toBe(1);
  });
});

describe("五來源匯入與品號串接", () => {
  it("解析商品主檔、清理後庫存與標準採購單", () => {
    const master = makeMaster();
    const inventory = makeInventory();
    const pending = makePending();
    expect(master.bySku.get("A1")).toMatchObject({ supplierSku: "V-A1", unitCost: 500 });
    expect(master.bySku.get("A2")).toMatchObject({ sellThroughStop: true, externalPurchaseBlocked: true, discontinued: false });
    expect(master.bySku.get("A3")).toMatchObject({ sellThroughStop: false, externalPurchaseBlocked: false, discontinued: false });
    expect(master.bySku.get("A4")).toMatchObject({ sellThroughStop: false, externalPurchaseBlocked: false, discontinued: false });
    expect(inventory.bySku.get("A1").quantity).toBe(8);
    expect(inventory.bySku.get("A1").inventoryCost).toBe(4000);
    expect(pending.records[0]).toMatchObject({ sku: "A1", quantity: 5, amount: 2500 });
    expect(pending.metadata).toMatchObject({ documentCode: "PR1", purchaseDate: "2026-08-24", deliveryDate: "2026-08-28" });
  });

  it("解析期間調撥單並依庫存截止日還原提交、發貨與收貨狀態", () => {
    const report = makeTransfer();
    expect(report.records).toHaveLength(3);
    expect(report.records[0]).toMatchObject({ sourceWarehouseCode: "T00", destinationWarehouseCode: "R00", quantity: 2 });
    const onAugust27 = core.aggregateTransferReports([report], { asOfDate: "2026-08-27" });
    expect(onAugust27).toMatchObject({ activeDocumentCount: 3, submittedQty: 2, shippedQty: 7 });
    expect(onAugust27.adjustmentBySkuWarehouse.get("A1\tT00")).toBe(-2);
    expect(onAugust27.adjustmentBySkuWarehouse.get("A1\tR00")).toBe(2);
    expect(onAugust27.adjustmentBySkuWarehouse.get("A1\tR01")).toBe(3);
    expect(onAugust27.adjustmentBySkuWarehouse.get("A1\tR03")).toBe(4);
    const onAugust28 = core.aggregateTransferReports([report], { asOfDate: "2026-08-28" });
    expect(onAugust28).toMatchObject({ activeDocumentCount: 2, submittedQty: 2, shippedQty: 3 });
    expect(onAugust28.adjustmentBySkuWarehouse.has("A1\tR03")).toBe(false);
  });

  it("期間調撥只要一端屬於管理倉即保留，兩端都無關則略過", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["單據編碼", "狀態", "調出倉庫名", "調入倉庫名", "貨號", "品名", "數量", "開單日期", "發貨日期", "收貨日期"],
      ["AT4", "發貨審核", "[快閃] 高雄漢神巨蛋", "寬承總倉", "A1", "60天絲測試床包", 5, "2026/9/12", "2026/9/13", ""],
      ["AT5", "收貨審核", "寬承總倉", "瑕疵倉", "A1", "60天絲測試床包", 2, "2026/9/10", "2026/9/11", "2026/9/12"],
      ["AT6", "收貨審核", "行銷-活動&商品拍攝", "瑕疵倉", "A1", "60天絲測試床包", 1, "2026/9/10", "2026/9/11", "2026/9/12"]
    ]), "工作表1");
    const report = core.parseTransferWorkbook(workbook, XLSX, { fileName: "含其它倉調撥.xlsx" });
    expect(report.records).toHaveLength(2);
    expect(report.ignoredRows).toHaveLength(1);
    expect(report.records[0]).toMatchObject({
      sourceWarehouseManaged: false,
      destinationWarehouseCode: "T00",
      destinationWarehouseManaged: true
    });
    expect(report.records[0].sourceWarehouseCode).toMatch(/^OTHER:/);
    expect(report.records[1]).toMatchObject({
      sourceWarehouseCode: "T00",
      sourceWarehouseManaged: true,
      destinationWarehouseManaged: false
    });
    const projected = core.aggregateTransferReports([report], { asOfDate: "2026-09-13" });
    expect(projected.adjustmentBySkuWarehouse.get("A1\tT00")).toBe(5);
  });

  it("辨識粉紅底未完成量、套用A42359-A正確列並固定排除A43359-A", () => {
    const consignment = makeConsignment();
    expect(consignment.styleAudit).toMatchObject({ pinkDetected: true, pinkCells: 2 });
    expect(consignment.records.find((row) => row.sku === "A1")).toMatchObject({ currentQty: 2, scheduledQty: 5 });
    expect(consignment.records.find((row) => row.sku === "A42359-A")).toMatchObject({ supplierSku: "A068-TBA3-5062-00064", currentQty: 7 });
    expect(consignment.records.some((row) => row.name === "錯誤重複列")).toBe(false);
    expect(consignment.records.some((row) => row.sku === "A43359-A")).toBe(false);
    expect(consignment.exceptions).toHaveLength(0);
    expect(consignment.confirmedExclusions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: "已確認重複品號", sourceRow: 3, sku: "A42359-A" }),
      expect.objectContaining({ type: "已確認放棄品號", sourceRow: 5, sku: "A43359-A" })
    ]));
  });

  it("依力榮線上表單現行欄名辨識日期庫存與新增完工排程", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["翔仔貨號", "翔仔品名", "成品價", "9/1庫存", "9/2新增\n預計9/16完工"],
      ["A42349-A", "5尺床包 [沐堇 A]", "", 40, 40],
      ["A43349-A", "6尺床包 [沐堇 A]", "", 0, 40]
    ]), "工作表1");
    const consignment = core.parseLirongConsignmentWorkbook(workbook, XLSX, { fileName: "翔仔 X 力榮寄庫" });
    expect(consignment.records).toEqual([
      expect.objectContaining({ sku: "A42349-A", name: "5尺床包 [沐堇 A]", currentQty: 40, scheduledQty: 40 }),
      expect.objectContaining({ sku: "A43349-A", name: "6尺床包 [沐堇 A]", currentQty: 0, scheduledQty: 40 })
    ]);
    expect(consignment.records[0].scheduleNotes).toEqual(["9/2新增\n預計9/16完工"]);
  });

  it("力榮表版面移位時只在同一資料區塊自動校正，並可採用剩餘庫存安全別名", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["說明", "供應商調整中"],
      ["翔仔貨號", "翔仔品名", "成品價", "暫停更新", "", "", "", "", "", "翔仔貨號", "翔仔品名", "成品價", "剩餘庫存"],
      ["A42335-A", "左側未完成資料", "", "", "", "", "", "", "", "A42335-A", "5尺床包 [綠町 A]", 400, 20]
    ]), "盤點備份");
    const consignment = core.parseLirongConsignmentWorkbook(workbook, XLSX);
    expect(consignment).toMatchObject({ sheetName: "盤點備份", headerRowIndex: 2, currentHeader: "剩餘庫存", dataAvailable: true });
    expect(consignment.records).toEqual([expect.objectContaining({ sku: "A42335-A", currentQty: 20 })]);
    expect(consignment.corrections).toEqual(expect.arrayContaining([
      "自動改讀頁籤「盤點備份」",
      "自動定位第2列欄名",
      "自動定位第10欄起的完整資料區塊",
      "自動將「剩餘庫存」辨識為寄庫現貨備援欄"
    ]));
  });

  it("力榮表核心數量語意不明時不猜測，也不產生寄庫建議", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["翔仔貨號", "翔仔品名", "待確認數字"],
      ["A42335-A", "5尺床包 [綠町 A]", 20]
    ]), "下單");
    expect(() => core.parseLirongConsignmentWorkbook(workbook, XLSX)).toThrow(/未猜測數量/);
    expect(core.buildLirongConsignmentRecommendations({ rows: [{ supplier: "力榮" }] }, { unavailable: true, dataAvailable: false, bySku: new Map() })).toEqual([]);
  });

  it("力榮採購頁使用力榮寄庫現貨與製作中數量，不再誤用普優瑪來源", () => {
    const masterWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(masterWorkbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "已下架"],
      ["A1", "5尺床包 [小日子 A]", "A1", "力榮", 400, 10, "尚可追加", "否"]
    ]), "工作表1");
    const lirongWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(lirongWorkbook, XLSX.utils.aoa_to_sheet([
      ["翔仔貨號", "翔仔品名", "成品價", "9/1庫存", "9/2新增\n預計9/16完工"],
      ["A1", "5尺床包 [小日子 A]", "", 40, 60]
    ]), "下單");
    const analysis = core.buildProcurementRecommendations({
      master: core.parseProductMasterWorkbook(masterWorkbook, XLSX),
      inventory: makeInventory(), pendingReports: [], consignment: makeConsignment(),
      lirongConsignment: core.parseLirongConsignmentWorkbook(lirongWorkbook, XLSX),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    });
    const row = analysis.rows.find((item) => item.sku === "A1");
    expect(row).toMatchObject({ supplier: "力榮", consignmentCurrentQty: 40, consignmentScheduledQty: 60, immediateConsignmentGap: 0 });
    const output = core.buildRecommendationWorkbook(analysis, XLSX, { selectedSuppliers: ["力榮"] });
    const purchaseRow = XLSX.utils.sheet_to_json(output.Sheets["03A_力榮採購"], { defval: "" })[0];
    expect(purchaseRow["寄倉現貨"]).toBe(40);
    expect(purchaseRow["粉紅排程"]).toBe(60);
    expect(purchaseRow["寄倉缺口"]).toBe(Math.max(row.suggestedPurchaseQty - 100, 0));
    expect(purchaseRow["目前實際可採購量"]).toBe(Math.min(row.suggestedPurchaseQty, 40));
  });

  it("人工黑名單優先排除一次性代工品", () => {
    const resolved = core.resolveConsignment(makeConsignment(), makeMaster(), ["一次性代工品"]);
    expect(resolved.excluded).toHaveLength(1);
    expect(resolved.excluded[0]).toMatchObject({ supplierSku: "OEM-1", reason: "人工黑名單" });
    expect(resolved.exceptions.some((row) => row.type === "缺ERP品號")).toBe(false);
  });

  it("產出可稽核四頁籤且保留日期不同警示", () => {
    const analysis = core.buildAnalysis({
      master: makeMaster(),
      inventory: makeInventory(),
      pendingReports: [makePending()],
      consignment: makeConsignment(),
      blacklist: ["一次性代工品"],
      dates: { inventory: "2026-06-30", pending: "2026-08-24", consignment: "2026-08-20" }
    });
    expect(analysis.dateCheck).toMatchObject({ status: "REVIEW", gapDays: 55 });
    expect(analysis.rows[0]).toMatchObject({ sku: "A1", inventoryQty: 8, consignmentCurrentQty: 2, consignmentScheduledQty: 5, gapAfterSchedule: 0 });
    expect(analysis.totals).toMatchObject({ skuCount: 1, pendingQty: 5, pendingAmount: 2500, consignmentMatched: 1, exceptionCount: 0, confirmedExclusionCount: 2, excludedCount: 1 });
    const output = core.buildOutputWorkbook(analysis, XLSX);
    expect(output.SheetNames).toEqual(["01_資料摘要", "02_品號串接", "03_例外清單", "04_核心規則"]);
    const rules = XLSX.utils.sheet_to_json(output.Sheets["04_核心規則"], { header: 1, defval: "" });
    expect(rules.some((row) => String(row[1]).includes("不得扣減淨採購需求"))).toBe(true);
    expect(rules.some((row) => row[0] === "A43359-A" && String(row[1]).includes("已放棄"))).toBe(true);
    const serialized = XLSX.write(output, { type: "array", bookType: "xlsx", compression: true });
    expect(serialized.byteLength).toBeGreaterThan(1000);
  });

  it("同時點相差14天內才通過日期檢核", () => {
    expect(core.validateSourceDates({ inventory: "2026-08-20", pending: "2026-08-24", consignment: "2026-08-21" })).toMatchObject({ status: "PASS", gapDays: 4 });
    expect(core.validateSourceDates({ inventory: "", pending: "2026-08-24", consignment: "" }).status).toBe("REVIEW");
    const analysis = core.buildAnalysis({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], transferReports: [makeTransfer()],
      consignment: makeConsignment(), blacklist: [],
      dates: { inventory: "2026-08-28", pending: "2026-08-28", transfer: "2026-08-25", consignment: "2026-08-28", sales: "2026-08-28" }
    });
    expect(analysis.dateCheck).toMatchObject({ status: "REVIEW", transferGapDays: 3 });
    expect(analysis.dateCheck.message).toContain("同日或相差1天內");
  });
});

describe("採購建議第二階段", () => {
  it("採購建議使用調撥後的總倉與逐店庫存，並揭露提交與發貨在途量", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], transferReports: [makeTransfer()],
      inventoryDate: "2026-08-28", consignment: makeConsignment(), salesReports: [makeSales()], model: makeForecastModel(),
      blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    });
    const row = recommendations.rows.find((item) => item.sku === "A1");
    expect(row).toMatchObject({ inventoryQty: 4, transferSubmittedQty: 2, transferInTransitQty: 3 });
    expect(row.storeInventoryByCode).toMatchObject({ R00: 4, R01: 3 });
    expect(recommendations.totals).toMatchObject({ activeTransferDocumentCount: 2, transferSubmittedQty: 2, transferInTransitQty: 3 });
  });

  it("臨時追加採購保留追加量並共用回匯欄位", () => {
    const base = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28"
    });
    const special = core.buildSpecialProcurementAnalysis({
      baseAnalysis: base, workflowType: "manual_draft", rows: [{ sku: "A1", quantity: 27 }], fileName: "臨時追加.xlsx",
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], supplierRules: core.SUPPLIER_RULES
    });
    expect(special.meta).toMatchObject({ workflowType: "manual_draft", workflowLabel: "臨時追加採購" });
    expect(special.rows[0]).toMatchObject({ initialManualQty: 27, initialManualReason: "臨時追加採購匯入" });
    const output = core.buildRecommendationWorkbook(special, XLSX);
    const row = XLSX.utils.sheet_to_json(output.Sheets["03B1_普優瑪_天絲"], { defval: "" })[0];
    expect(row["人工確認採購量"]).toBe(27);
    expect(row["人工調整原因類別"]).toBe("其他");
    expect(row["人工調整補充說明"]).toBe("臨時追加採購匯入");
  });

  it("品名結尾(S)保留需求資料，但不進對外採購或寄庫建議", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "實收金額", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026-08-25 12:00:00", "A2", "60天絲停售床包 60S (S)", 30, 30000, "R00", "台北門市"]
    ]), "工作表1");
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(),
      inventory: makeInventory(),
      pendingReports: [],
      consignment: makeConsignment(),
      salesReports: [core.parseSalesWorkbook(workbook, XLSX, { fileName: "停售品銷售.xlsx" })],
      model: null,
      blacklist: [],
      asOfDate: "2026-08-28",
      factoryTargetDays: 105
    });
    const stoppedRow = recommendations.rows.find((row) => row.sku === "A2");
    expect(stoppedRow).toMatchObject({
      sellThroughStop: true,
      externalPurchaseBlocked: true,
      suggestedPurchaseQty: 0,
      suggestedConsignmentQty: 0
    });
    expect(stoppedRow.recent6Qty).toBe(30);
    expect(stoppedRow.supplyStatus).toContain("可用總倉現貨銷售或調撥");
    expect(recommendations.suggestedRows.some((row) => row.sku === "A2")).toBe(false);
    expect(recommendations.consignmentRows.some((row) => row.sku === "A2")).toBe(false);
    expect(recommendations.totals.sellThroughStopExcludedCount).toBe(1);
    expect(recommendations.productExclusions[0]).toMatchObject({ sku: "A2", type: "品名結尾停採標記(S)" });
    const output = core.buildRecommendationWorkbook(recommendations, XLSX);
    const exclusions = XLSX.utils.sheet_to_json(output.Sheets["07_排除與例外"], { defval: "" });
    expect(exclusions.some((row) => row["ERP品號"] === "A2" && String(row["處理方式"]).includes("保留線上銷售"))).toBe(true);
  });

  it("銷售需求排除取貨，保留銷貨、訂貨與退貨", () => {
    const sales = makeSales();
    expect(sales.records).toHaveLength(4);
    expect(sales.takeRecords).toHaveLength(1);
    expect(sales.excluded["排除銷別：取貨"]).toBe(1);
    expect(sales.records.filter((row) => row.date.startsWith("2026")).reduce((sum, row) => sum + row.quantity, 0)).toBe(51);
  });

  it("公司協作草稿不含原始檔名時仍可匯出本批報表", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28"
    });
    const source = recommendations.rows.find((row) => row.sku === "A1");
    Object.assign(source, { suggestedPurchaseQty: 10, suggestedPurchaseAmount: 5000 });
    recommendations.suggestedRows = [source];
    recommendations.suggestedRows.forEach((row) => { delete row.sourceFiles; });
    const output = core.buildRecommendationWorkbook(recommendations, XLSX);
    const purchaseSheet = output.SheetNames.find((name) => /^03[ABCD]/.test(name)
      && XLSX.utils.sheet_to_json(output.Sheets[name], { header: 1, defval: "" }).flat().includes("A1"));
    expect(purchaseSheet).toBeTruthy();
    const rows = XLSX.utils.sheet_to_json(output.Sheets[purchaseSheet], { header: 1, defval: "" });
    expect(rows.flat()).toContain("公司協作草稿（不保存原始檔名）");
  });

  it("讀取SKU與類別模型並產生採購、寄庫與缺貨警示", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(),
      inventory: makeInventory(),
      pendingReports: [makePending()],
      consignment: makeConsignment(),
      salesReports: [makeSales()],
      model: makeForecastModel(),
      blacklist: ["一次性代工品"],
      asOfDate: "2026-08-28",
      checkpoint: "month-start",
      factoryTargetDays: 105
    });
    const row = recommendations.rows.find((item) => item.sku === "A1");
    expect(row).toMatchObject({
      recent6Qty: 51,
      lastYear6Qty: 10,
      abcClass: "A",
      purchaseTab: "天絲＋天絲棉",
      pendingQty: 5,
      inventoryQty: 6,
      supplyProfileKey: "puyouma",
      supplierLeadDays: 5,
      safetyBufferDays: 4,
      targetCoverageDays: 23,
      factoryTargetDays: 105
    });
    expect(row.storeInventoryByCode.R00).toBe(2);
    expect(row.tier).toBe("穩定");
    expect(row.releaseRate).toBe(0.5);
    expect(recommendations.appliedRules.releaseRates).toEqual({ "熱銷": 0.7, "穩定": 0.5, "低銷": 0 });
    expect(recommendations.checkpoint).toBe("month-start");
    expect(row.suggestedPurchaseQty).toBeGreaterThan(0);
    expect(row.suggestedConsignmentQty).toBeGreaterThan(0);
    expect(row.supplyStatus).toContain("缺貨警示");
    expect(recommendations.totals.suggestedPurchaseAmount).toBe(row.suggestedPurchaseQty * 500);
  });

  it("季節曲線依完整保護期加權，而非只看單一未來日期", () => {
    const baseModel = makeForecastModel();
    const indices = new Map(Array.from({ length: 26 }, (_unused, slot) => [slot, 1]));
    const slotOf = (date) => {
      const timestamp = Date.parse(`${date}T00:00:00Z`);
      return ((Math.floor((timestamp - Date.UTC(2024, 0, 1)) / 86400000 / 14) % 26) + 26) % 26;
    };
    const asOfMs = Date.parse("2026-08-28T00:00:00Z");
    for (let day = -41; day <= 0; day += 1) indices.set(slotOf(new Date(asOfMs + day * 86400000).toISOString().slice(0, 10)), 0.5);
    for (let day = 1; day <= 23; day += 1) indices.set(slotOf(new Date(asOfMs + day * 86400000).toISOString().slice(0, 10)), 2.5);
    const actualBySlot = new Map(Array.from({ length: 26 }, (_unused, slot) => [slot, 280]));
    const observationsBySlot = new Map(Array.from({ length: 26 }, (_unused, slot) => [slot, 2]));
    const winterMaster = makeMaster();
    winterMaster.records.find((record) => record.sku === "A1").name = "冬季羽絨被";
    const seasonalModel = {
      ...baseModel,
      bySku: new Map([["A1", { ...baseModel.bySku.get("A1"), name: "冬季羽絨被", materialCategory: "冬季保暖其他", season: "冬季" }]]),
      seasonalProfilesBySku: new Map([["A1", { level: "SKU", indices, actualBySlot, observationsBySlot, reliability: "高", seasonal: true, peakSlots: "18、19" }]]),
      seasonalProfilesByKey: new Map()
    };
    const source = {
      master: winterMaster, inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    };
    const withoutSeason = core.buildProcurementRecommendations({ ...source, model: baseModel }).rows.find((row) => row.sku === "A1");
    const withSeason = core.buildProcurementRecommendations({ ...source, model: seasonalModel }).rows.find((row) => row.sku === "A1");
    expect(withSeason.horizonSeasonFactor).toBeGreaterThan(1);
    expect(withSeason.seasonalDemandMode).toBe("強冬季");
    expect(withSeason.seasonalProfileSource).toBe("SKU：A1");
    expect(withSeason.seasonalHistoricalDailyQty).toBe(10);
    expect(withSeason.seasonalDemandBasis).toBe("SKU同季歷史絕對量");
    expect(withSeason.suggestedPurchaseQty).toBeGreaterThan(withoutSeason.suggestedPurchaseQty);
  });

  it("天絲寢具維持四季品，只採用40%季節變化且不套歷史絕對量下限", () => {
    const baseModel = makeForecastModel();
    const indices = new Map(Array.from({ length: 26 }, (_unused, slot) => [slot, 1]));
    const slotOf = (timestamp) => ((Math.floor((timestamp - Date.UTC(2024, 0, 1)) / 86400000 / 14) % 26) + 26) % 26;
    const asOfMs = Date.parse("2026-08-28T00:00:00Z");
    for (let day = -41; day <= 0; day += 1) indices.set(slotOf(asOfMs + day * 86400000), 0.5);
    for (let day = 1; day <= 23; day += 1) indices.set(slotOf(asOfMs + day * 86400000), 2.5);
    const seasonalModel = {
      ...baseModel,
      bySku: new Map([["A1", { ...baseModel.bySku.get("A1"), season: "夏季" }]]),
      seasonalProfilesBySku: new Map([["A1", {
        level: "SKU", indices,
        actualBySlot: new Map(Array.from({ length: 26 }, (_unused, slot) => [slot, 2800])),
        observationsBySlot: new Map(Array.from({ length: 26 }, (_unused, slot) => [slot, 2])),
        reliability: "高", seasonal: true, peakSlots: "18、19"
      }]]),
      seasonalProfilesByKey: new Map()
    };
    const row = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: seasonalModel, blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    }).rows.find((item) => item.sku === "A1");
    expect(row.seasonalDemandMode).toBe("四季－夏季偏旺");
    expect(row.horizonRawSeasonFactor).toBeGreaterThan(row.horizonSeasonFactor);
    expect(row.horizonSeasonFactor).toBeLessThanOrEqual(1.3);
    expect(row.seasonalHistoricalDailyQty).toBeNull();
    expect(row.seasonalDemandBasis).toBe("近期速度×溫和季節曲線");
  });

  it("月初依70／50／0分批釋放，月中則依最新缺口完整重算", () => {
    const source = {
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28"
    };
    const monthStart = core.buildProcurementRecommendations({ ...source, checkpoint: "month-start" }).rows.find((row) => row.sku === "A1");
    const midMonth = core.buildProcurementRecommendations({ ...source, checkpoint: "mid-month" }).rows.find((row) => row.sku === "A1");
    expect(monthStart.releaseRate).toBe(0.5);
    expect(midMonth.releaseRate).toBe(1);
    expect(midMonth.suggestedPurchaseQty).toBeGreaterThanOrEqual(monthStart.suggestedPurchaseQty);
  });

  it("門市核准未配需求以同店同品號最新版防重，並只抵扣需要日前可到貨的未交量", () => {
    const source = {
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month",
      storeTransferNeeds: [
        { storeCode: "R00", sku: "A1", productName: "60天絲測試床包", unfilledQuantity: 20, neededBy: "2026-08-27", handlingMode: "merge_next", sourceBatchId: "W1" },
        { storeCode: "R00", sku: "A1", productName: "60天絲測試床包", unfilledQuantity: 12, neededBy: "2026-08-27", handlingMode: "merge_next", sourceBatchId: "W2" }
      ]
    };
    const late = core.buildProcurementRecommendations(source).rows.find((row) => row.sku === "A1");
    expect(late.storeTransferNeedByCode.R00).toBe(12);
    expect(late.storeDemandByCode.R00).toBeGreaterThanOrEqual(12);
    expect(late.storeTransferNeedQty).toBe(12);
    expect(late.pendingQty).toBe(5);
    expect(late.effectivePendingQty).toBe(0);
    expect(late.originalDemandSource).toContain("門市核准未配");
    expect(late.earliestPendingDeliveryDate).toBe("2026-08-28");
    expect(late.pendingArrivalStatus).toBe("未到貨晚於需要日，不能抵扣");
    expect(late.pendingArrivalGap).toBe("晚1天");
    const timely = core.buildProcurementRecommendations({ ...source, storeTransferNeeds: [{ ...source.storeTransferNeeds[1], neededBy: "2026-08-29" }] }).rows.find((row) => row.sku === "A1");
    expect(timely.effectivePendingQty).toBe(5);
    expect(timely.pendingArrivalStatus).toBe("可於需要日前部分抵扣5件");
    expect(timely.pendingArrivalGap).toBe("提前1天");
    expect(late.rawPurchaseQty).toBeGreaterThanOrEqual(timely.rawPurchaseQty);
  });

  it("國外供應商跨春節停工期時完整加入53天需求，並在報表分開揭露額度影響", () => {
    const master = makeMaster();
    master.records.find((row) => row.sku === "A1").supplier = "潤泰羽絨";
    const source = {
      master, inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-09-14", checkpoint: "month-start",
      supplierRules: core.SUPPLIER_RULES
    };
    const disabled = core.buildProcurementRecommendations({ ...source, springFestivalRule: { enabled: false, closureStart: "2027-01-16", recoveryDate: "2027-02-28", extraDays: 53 } });
    const adjusted = core.buildProcurementRecommendations({ ...source, springFestivalRule: { enabled: true, closureStart: "2027-01-16", recoveryDate: "2027-02-28", extraDays: 53 } });
    const baseRow = disabled.rows.find((row) => row.sku === "A1");
    const row = adjusted.rows.find((item) => item.sku === "A1");
    expect(row.springFestivalApplied).toBe(true);
    expect(row.springFestivalExtraDays).toBe(53);
    expect(row.standardSuggestedPurchaseQty).toBe(baseRow.suggestedPurchaseQty);
    expect(row.springFestivalExtraSuggestedQty).toBe(row.suggestedPurchaseQty - row.standardSuggestedPurchaseQty);
    expect(row.springFestivalExtraSuggestedQty).toBeGreaterThan(0);
    expect(row.springFestivalExtraAmount).toBe(row.springFestivalExtraSuggestedQty * row.unitCost);
    expect(adjusted.totals).toMatchObject({ springFestivalSkuCount: 1, springFestivalExtraQty: row.springFestivalExtraSuggestedQty, springFestivalExtraAmount: row.springFestivalExtraAmount });

    const output = core.buildRecommendationWorkbook(adjusted, XLSX);
    const summary = XLSX.utils.sheet_to_json(output.Sheets["01_採購摘要"], { header: 1, defval: "" });
    expect(summary).toContainEqual(["春節額外採購金額", row.springFestivalExtraAmount, "已包含在建議採購金額與額度影響內"]);
    const report = XLSX.utils.sheet_to_json(output.Sheets["03D_其它供應商"], { defval: "" })[0];
    expect(report).toMatchObject({ "春節備貨規則": "是", "春節額外備貨天數": 53, "春節額外建議量": row.springFestivalExtraSuggestedQty, "調整前建議採購量": row.standardSuggestedPurchaseQty });
  });

  it("同一春節週期較早建立的正式未到貨量會抵扣春節缺口，重跑不重複加量", () => {
    const master = makeMaster();
    master.records.find((row) => row.sku === "A1").supplier = "潤泰羽絨";
    const inventoryWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(inventoryWorkbook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存", "實際庫存成本額"],
      ["T00", "寬承總倉", "A1", "60天絲測試床包", 100, 50000],
      ["R00", "台北門市", "A1", "60天絲測試床包", 49, 24500]
    ]), "乾淨商品");
    const pendingWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(pendingWorkbook, XLSX.utils.aoa_to_sheet([
      ["單據編碼:", "PR-SPRING", "採購日期:", "2026-09-14", "交貨日期:", "2026-10-31"],
      [],
      ["貨號", "品名", "採購價", "數量", "金額", "備註"],
      ["A1", "60天絲測試床包", 500, 350, 175000, "前次春節備貨"]
    ]), "Sheet1");
    const salesWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(salesWorkbook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "實收金額", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026-09-10 12:00:00", "A1", "60天絲測試床包", 104, 104000, "R00", "台北門市"]
    ]), "工作表1");
    const adjusted = core.buildProcurementRecommendations({
      master,
      inventory: core.parseInventoryWorkbook(inventoryWorkbook, XLSX),
      pendingReports: [core.parsePendingPurchaseWorkbook(pendingWorkbook, XLSX)],
      consignment: makeConsignment(),
      salesReports: [core.parseSalesWorkbook(salesWorkbook, XLSX)],
      model: makeForecastModel(),
      blacklist: [],
      asOfDate: "2026-09-17",
      checkpoint: "mid-month",
      supplierRules: core.SUPPLIER_RULES,
      springFestivalRule: { enabled: true, closureStart: "2027-01-16", recoveryDate: "2027-02-28", extraDays: 53 }
    });
    const row = adjusted.rows.find((item) => item.sku === "A1");
    expect(row.rawPurchaseQty).toBe(0);
    expect(row.springFestivalUncoveredRawQty).toBeGreaterThan(0);
    expect(row.priorSpringFestivalPendingQty).toBe(350);
    expect(row.springFestivalExtraSuggestedQty).toBe(0);
    expect(row.suggestedPurchaseQty).toBe(0);
    expect(row.supplyStatus).toContain("本次不重複加量");

    const output = core.buildRecommendationWorkbook({ ...adjusted, suggestedRows: [row] }, XLSX);
    const report = XLSX.utils.sheet_to_json(output.Sheets["03D_其它供應商"], { defval: "" })[0];
    expect(report["前次春節備貨未交量"]).toBe(350);
  });

  it("貨品狀態空白僅提示主檔待補，未改量或留白可回匯且不需原因", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "已下架"],
      ["A1", "60天絲測試床包", "V-A1", "普優瑪", 500, 1, "", "否"]
    ]), "工作表1");
    const master = core.parseProductMasterWorkbook(workbook, XLSX, { fileName: "商品主檔.xlsx" });
    const recommendations = core.buildProcurementRecommendations({
      master, inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "month-start"
    });
    const row = recommendations.rows.find((item) => item.sku === "A1");
    expect(row).toMatchObject({ productStatus: "", productStatusPendingReview: true, externalPurchaseBlocked: false });
    expect(row.suggestedPurchaseQty).toBeGreaterThan(0);
    expect(row.supplyStatus).toContain("已保留試算建議量");
    expect(recommendations.suggestedRows.some((item) => item.sku === "A1")).toBe(true);
    expect(recommendations.productExclusions).toEqual(expect.arrayContaining([
      expect.objectContaining({ sku: "A1", type: "貨品狀態空白待人工確認" })
    ]));

    const output = core.buildRecommendationWorkbook(recommendations, XLSX);
    const sheet = output.Sheets["03B1_普優瑪_天絲"];
    const firstRow = XLSX.utils.sheet_to_json(sheet, { defval: "" })[0];
    expect(firstRow).toMatchObject({ "貨品狀態": "空白（待人工確認）", "人工確認要求": "主檔貨品狀態待補；未改量不需原因" });
    const baselineBySku = new Map(recommendations.rows.map((item) => [item.sku, item]));
    const blockedReview = core.reviewReturnedWorkbook(output, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20", baselineBySku });
    expect(blockedReview.errors).toHaveLength(0);

    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" })[0];
    sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("人工確認採購量") })] = { t: "n", v: row.suggestedPurchaseQty };
    sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("人工調整原因類別") })] = { t: "s", v: "其他" };
    sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("人工調整補充說明") })] = { t: "s", v: "貨品狀態空白，採購人工確認仍可追加" };
    const confirmedReview = core.reviewReturnedWorkbook(output, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20", baselineBySku });
    expect(confirmedReview.errors).toHaveLength(0);
    expect(confirmedReview.rows[0]).toMatchObject({ productStatusPendingReview: true, finalQty: row.suggestedPurchaseQty });

    const special = core.buildSpecialProcurementAnalysis({
      baseAnalysis: recommendations, workflowType: "new_product", rows: [{ sku: "A1", channels: "官網", similarCategory: "精梳純棉" }],
      fileName: "新品.xlsx", master, inventory: makeInventory(), pendingReports: [makePending()], supplierRules: core.SUPPLIER_RULES
    });
    expect(special.rows[0]).toMatchObject({ productStatusPendingReview: true, similarCategory: "精梳純棉", categoryModel: expect.any(String), skuModel: "新品首批系統建議（30天）" });
    expect(special.rows[0].newProductSystemReference).toMatchObject({ materialCategory: "精梳純棉", reliability: expect.any(String) });
  });

  it("通路營收倍率參與逐店需求，寬沐45%只另列管理參考", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "month-start",
      revenueChannels: [
        { company: "寬沐", channel: "台北中山門市", amount: 100000 },
        { company: "寬承", channel: "台中北屯門市", amount: 0 }
      ]
    });
    const row = recommendations.rows.find((item) => item.sku === "A1");
    expect(row.storeDemandByCode.R00).toBeGreaterThan(0);
    expect(row.storeDailyByCode.R01).toBe(0);
    expect(recommendations.totals.kuanMuManagementTargetAmount).toBe(45000);
    expect(recommendations.appliedRules.kuanMuManagementTarget).toContain("不自動加進");
  });

  it("建議Excel依普優瑪三類分頁並保留人工確認空白欄", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(),
      inventory: makeInventory(),
      pendingReports: [makePending()],
      consignment: makeConsignment(),
      salesReports: [makeSales()],
      model: makeForecastModel(),
      blacklist: ["一次性代工品"],
      asOfDate: "2026-08-28",
      factoryTargetDays: 90
    });
    const output = core.buildRecommendationWorkbook(recommendations, XLSX);
    expect(output.SheetNames).toEqual([
      "01_採購摘要", "03A_力榮採購", "03B1_普優瑪_天絲",
      "03B2_普優瑪_長絨棉", "03B3_普優瑪_無尺寸", "03C_上林採購", "03D_其它供應商",
      "04A_普優瑪寄庫建議", "04B_力榮寄庫建議", "05_新品採購建議", "06_普優瑪新品寄庫",
      "07_排除與例外", "08_核心規則", "09_人工調整原因"
    ]);
    const rows = XLSX.utils.sheet_to_json(output.Sheets["03B1_普優瑪_天絲"], { defval: "" });
    expect(rows[0]["建議採購量"]).toBeGreaterThan(0);
    const recommendationRow = recommendations.rows.find((item) => item.sku === rows[0]["ERP品號"]);
    const expectedHqAvailableDays = Number(recommendationRow.forecastDailyQty) > 0
      ? Math.floor(Number(recommendationRow.inventoryQty || 0) / Number(recommendationRow.forecastDailyQty))
      : null;
    const expectedHqAvailableTo = expectedHqAvailableDays == null
      ? "需求為0"
      : new Date(Date.UTC(2026, 7, 28 + expectedHqAvailableDays)).toISOString().slice(0, 10);
    const expectedCompanyAvailableDays = Math.floor(
      (Number(rows[0]["可用公司庫存"] || 0) + Number(rows[0]["門市可售庫存"] || 0)) / Number(rows[0]["預估日需求"])
    );
    const expectedCompanyAvailableTo = new Date(Date.UTC(2026, 7, 28 + expectedCompanyAvailableDays)).toISOString().slice(0, 10);
    expect(rows[0]["總倉目前庫存可售至"]).toBe(expectedHqAvailableTo);
    expect(rows[0]["全公司合計庫存可售至"]).toBe(expectedCompanyAvailableTo);
    expect(rows[0]["全公司系統建議採購後可售至"]).toMatch(/^2026-/);
    expect(rows[0]["未進位缺口（本次釋放後）"]).toBe(recommendationRow.baseSuggestedPurchaseQty);
    expect(rows[0]["採購單位"]).toBe(recommendationRow.packSize);
    expect(rows[0]["因採購單位增加"]).toBe(Math.max(recommendationRow.suggestedPurchaseQty - recommendationRow.baseSuggestedPurchaseQty, 0));
    expect(rows[0]["人工確認採購量"]).toBe("");
    expect(rows[0]["全公司人工確認後可售至"]).toBe("");
    expect(rows[0]).not.toHaveProperty("總部需求（人工）");
    expect(rows[0]).not.toHaveProperty("門市需求（人工）");
    expect(rows[0]).toMatchObject({ "供應交期類型": "寄倉快速補貨", "到貨交期天數": 5, "目標覆蓋天數": 23 });
    expect(output.SheetNames.every((sheetName) => !output.Sheets[sheetName]["!protect"])).toBe(true);
    const editableHeaders = XLSX.utils.sheet_to_json(output.Sheets["03B1_普優瑪_天絲"], { header: 1, defval: "" })[0];
    expect(editableHeaders.indexOf("總倉目前庫存可售至") + 1).toBe(editableHeaders.indexOf("全公司合計庫存可售至"));
    expect(editableHeaders.indexOf("未進位缺口（本次釋放後）") + 1).toBe(editableHeaders.indexOf("採購單位"));
    expect(editableHeaders.indexOf("採購單位") + 1).toBe(editableHeaders.indexOf("因採購單位增加"));
    expect(editableHeaders.indexOf("因採購單位增加") + 1).toBe(editableHeaders.indexOf("建議採購量"));
    expect(editableHeaders.indexOf("全公司合計庫存可售至") + 1).toBe(editableHeaders.indexOf("全公司系統建議採購後可售至"));
    const totalCell = output.Sheets["03B1_普優瑪_天絲"][XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("加總需求（公式）") })];
    const hqCell = XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("總部需求（系統）") });
    const storeCell = XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("門市需求（系統）") });
    expect(totalCell.f).toBe(`${hqCell}+${storeCell}`);
    expect(totalCell.s?.protection).toBeUndefined();
    const manualCell = output.Sheets["03B1_普優瑪_天絲"][XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("人工確認採購量") })];
    const decisionCell = output.Sheets["03B1_普優瑪_天絲"][XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("全公司系統建議採購後可售至") })];
    const currentInventoryAvailableToCell = output.Sheets["03B1_普優瑪_天絲"][XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("總倉目前庫存可售至") })];
    expect(manualCell.s?.fill?.fgColor?.rgb).toBe("FFFFF2CC");
    expect(currentInventoryAvailableToCell.s?.fill?.fgColor?.rgb).toBe("FFE8F2F5");
    expect(decisionCell.s?.fill?.fgColor?.rgb).toBe("FFE8F2F5");

    const legacyRecommendation = { ...recommendations, rows: recommendations.rows.map((item) => {
      const { baseSuggestedPurchaseQty: _removed, ...legacyRow } = item;
      return legacyRow;
    }) };
    const legacyOutput = core.buildRecommendationWorkbook(legacyRecommendation, XLSX);
    const legacyRows = XLSX.utils.sheet_to_json(legacyOutput.Sheets["03B1_普優瑪_天絲"], { defval: "" });
    expect(legacyRows[0]["未進位缺口（本次釋放後）"]).not.toBe("");
    expect(legacyRows[0]["因採購單位增加"]).toBeGreaterThanOrEqual(0);
    expect(output.Sheets["03B1_普優瑪_天絲"]["!margins"]).toMatchObject({ left: 0.35, right: 0.35, top: 0.5, bottom: 0.5 });
    const styledRoundTrip = XLSX.read(XLSX.write(output, { type: "array", bookType: "xlsx", cellStyles: true }), { type: "array", cellStyles: true });
    const styledSheet = styledRoundTrip.Sheets["03B1_普優瑪_天絲"];
    expect(styledSheet[XLSX.utils.encode_cell({ r: 1, c: editableHeaders.indexOf("人工確認採購量") })].s?.fgColor?.rgb).toBe("FFF2CC");
    expect(styledSheet["!margins"]).toMatchObject({ left: 0.35, right: 0.35, top: 0.5, bottom: 0.5 });
    const rules = XLSX.utils.sheet_to_json(output.Sheets["08_核心規則"], { header: 1, defval: "" });
    expect(rules.some((row) => row[0] === "普優瑪採購與寄庫" && String(row[1]).includes("120／穩定105／低銷90天"))).toBe(true);
    expect(rules.some((row) => row[0] === "力榮採購與寄庫" && String(row[1]).includes("依規則管理的品類與尺寸套用採購單位"))).toBe(true);
    expect(rules.some((row) => row[0] === "上林檢視期" && String(row[1]).includes("固定28天"))).toBe(true);
    const summary = XLSX.utils.sheet_to_json(output.Sheets["01_採購摘要"], { header: 1, defval: "" });
    expect(summary.some((row) => row[0] === "五來源日期檢核" && row[1] === "未提供")).toBe(true);
    expect(summary.some((row) => row[0] === "使用限制" && String(row[1]).includes("不可直接下單"))).toBe(true);
  });

  it("採購建議移除重複供應商貨號，真實XLSX回匯與舊欄位相容且ERP守恆", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28"
    });
    for (const row of [...recommendations.rows, ...recommendations.suggestedRows]) {
      Object.assign(row, {consignmentCurrentQty:1000, consignmentDataAvailable:true, pendingQty:0, effectivePendingQty:0});
    }
    const baselineBySku = new Map(recommendations.rows.map(row => [row.sku, row]));
    const output = core.buildRecommendationWorkbook(recommendations, XLSX);
    const sheets = output.SheetNames.filter(name => /^03(?:A|B\d|C|D)_/.test(name));
    expect(sheets.length).toBeGreaterThan(0);
    for (const name of sheets) {
      const headers = XLSX.utils.sheet_to_json(output.Sheets[name], {header:1})[0];
      expect(headers).not.toContain("供應商貨號");
      if (headers.includes("ERP品號")) expect(headers[headers.indexOf("ERP品號") + 1]).toBe("商品品名");
    }
    const roundtrip = workbook => XLSX.read(XLSX.write(workbook, {type:"array", bookType:"xlsx"}), {type:"array", cellStyles:true, cellDates:true, nodim:true});
    const options = {asOfDate:"2026-08-28", orderDate:"2026-09-20", baselineBySku};
    const current = core.reviewReturnedWorkbook(roundtrip(output), XLSX, options);
    expect(current.errors).toEqual([]);
    expect(current.rows.length).toBeGreaterThan(0);
    for (const row of current.rows) expect(row.supplierSku).toBe(baselineBySku.get(row.sku).supplierSku || "");
    const legacy = roundtrip(output);
    for (const name of sheets) {
      const data = XLSX.utils.sheet_to_json(legacy.Sheets[name], {header:1, defval:""});
      const index = data[0].indexOf("ERP品號");
      if (index < 0) continue;
      data.forEach((row, r) => row.splice(index+1, 0, r === 0 ? "供應商貨號" : baselineBySku.get(row[index])?.supplierSku || ""));
      legacy.Sheets[name] = XLSX.utils.aoa_to_sheet(data);
    }
    const old = core.reviewReturnedWorkbook(roundtrip(legacy), XLSX, options);
    expect(old.errors).toEqual([]);
    const quantities = review => review.rows.map(({sku, finalQty, unitCost, supplierSku}) => ({sku, finalQty, unitCost, supplierSku}));
    expect(quantities(current)).toEqual(quantities(old));
    const erp = review => XLSX.utils.sheet_to_json(core.buildErpPurchaseWorkbook(review, XLSX, {approved:true,batchId:"SYNTH"}).Sheets["通用貨品數量"], {header:1,defval:""});
    expect(erp(current)).toEqual(erp(old));
  });

  it("普優瑪寄庫報表以花色為大類、品項為中類、尺寸為小類", () => {
    expect(core.puyoumaConsignmentGroup({ name: "5尺60天絲床包 [晨曦]", purchaseTab: "天絲＋天絲棉", mainCategory: "床包", size: "5尺床包" }))
      .toEqual({ materialCategory: "天絲／天絲棉", majorCategory: "晨曦", mediumCategory: "床包", smallCategory: "5尺床包", size: "5尺床包" });
    expect(core.puyoumaConsignmentGroup({ name: "60天絲枕套 [晨曦]", purchaseTab: "天絲＋天絲棉", mainCategory: "枕套", size: "48×75公分" }))
      .toEqual({ materialCategory: "天絲／天絲棉", majorCategory: "晨曦", mediumCategory: "枕套", smallCategory: "48×75公分", size: "48×75公分" });
    expect(core.puyoumaConsignmentGroup({ name: "走走多功能收納盒S", purchaseTab: "無尺寸品項", mainCategory: "收納" }))
      .toEqual({ materialCategory: "無尺寸", majorCategory: "走走多功能收納盒S", mediumCategory: "收納", smallCategory: "無尺寸", size: "無尺寸" });
    expect(core.puyoumaConsignmentGroup({ name: "天絲刺繡抱枕-綠霧森林", purchaseTab: "天絲＋天絲棉", mainCategory: "抱枕" }))
      .toEqual({ materialCategory: "天絲／天絲棉", majorCategory: "綠霧森林", mediumCategory: "抱枕", smallCategory: "無尺寸", size: "無尺寸" });

    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", factoryTargetDays: 90
    });
    const source = recommendations.rows.find((row) => row.sku === "A1");
    Object.assign(source, { name: "5尺60天絲床包 [晨曦]", size: "5尺床包", mainCategory: "床包", purchaseTab: "天絲＋天絲棉" });
    const baseConsignment = recommendations.consignmentRows.find((row) => row.sku === "A1");
    Object.assign(baseConsignment, { name: source.name, suggestedConsignmentQty: 12, immediateConsignmentGap: 4 });
    recommendations.rows.push({ ...source, sku: "A5", name: "60天絲枕套 [晨曦]", size: "48×75公分", mainCategory: "枕套" });
    recommendations.consignmentRows.push({ ...baseConsignment, sku: "A5", name: "60天絲枕套 [晨曦]", suggestedConsignmentQty: 8, immediateConsignmentGap: 2 });

    const output = core.buildRecommendationWorkbook(recommendations, XLSX);
    expect(output.SheetNames.filter((name) => name === "04A_普優瑪寄庫建議")).toHaveLength(1);
    const rows = XLSX.utils.sheet_to_json(output.Sheets["04A_普優瑪寄庫建議"], { header: 1, defval: "" });
    expect(rows[0][0]).toBe("普優瑪寄庫建議（依花色、品項與尺寸分類）");
    const headers = rows[3];
    expect(headers.slice(0, 7)).toEqual(["材質／分頁", "大類（花色／同品項）", "中類（品項）", "小類（尺寸）", "ERP品號", "供應商貨號", "商品品名"]);
    const materialSummary = rows.find((row) => row[0] === "材質區段：天絲／天絲棉");
    const majorSummary = rows.find((row) => row[1] === "大類小計：晨曦");
    expect(materialSummary[headers.indexOf("建議新增寄庫量")]).toBe(20);
    expect(majorSummary[headers.indexOf("寄倉現貨缺口")]).toBe(6);
    expect(majorSummary[headers.indexOf("建議新增寄庫量")]).toBe(20);
    const details = rows.filter((row) => row[0] === "天絲／天絲棉" && row[1] === "晨曦");
    expect(details.map((row) => row[2])).toEqual(["床包", "枕套"]);
    expect(details.map((row) => row[3])).toEqual(["5尺床包", "48×75公分"]);

    const purchaseRows = XLSX.utils.sheet_to_json(output.Sheets["03B1_普優瑪_天絲"], { defval: "" });
    expect(purchaseRows[0]).toMatchObject({
      "大類（花色／同品項）": "晨曦",
      "中類（品項）": "床包",
      "小類（尺寸）": "5尺床包"
    });
  });

  it("可只輸出勾選供應商，摘要金額與採購分頁同步縮小且保留稽核頁", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: ["一次性代工品"], asOfDate: "2026-08-28"
    });
    const puyoumaAmount = recommendations.suggestedRows.reduce((sum, row) => sum + row.suggestedPurchaseAmount, 0);
    const lirongRow = { ...recommendations.suggestedRows[0], sku: "L1", supplier: "力榮", suggestedPurchaseQty: 10, suggestedPurchaseAmount: 3000, unitCost: 300, purchaseTab: "其它" };
    recommendations.rows.push(lirongRow);
    recommendations.suggestedRows.push(lirongRow);
    const output = core.buildRecommendationWorkbook(recommendations, XLSX, { selectedSuppliers: ["普優瑪"] });
    expect(output.SheetNames).not.toContain("02_所選範圍採購建議");
    expect(output.SheetNames).toContain("03B1_普優瑪_天絲");
    expect(output.SheetNames).not.toContain("03A_力榮採購");
    expect(output.SheetNames).not.toContain("03C_上林採購");
    expect(output.SheetNames).not.toContain("03D_其它供應商");
    expect(output.SheetNames).toEqual(expect.arrayContaining(["07_排除與例外", "08_核心規則"]));
    const summary = XLSX.utils.sheet_to_json(output.Sheets["01_採購摘要"], { header: 1, defval: "" });
    expect(summary.find((row) => row[0] === "本次匯出範圍")?.[1]).toBe("普優瑪");
    expect(summary.find((row) => row[0] === "建議採購金額")?.[1]).toBe(puyoumaAmount);
    const selectedRows = ["03B1_普優瑪_天絲", "03B2_普優瑪_長絨棉", "03B3_普優瑪_無尺寸"]
      .flatMap((sheetName) => XLSX.utils.sheet_to_json(output.Sheets[sheetName], { defval: "" }));
    expect(new Set(selectedRows.map((row) => row["供應商"]))).toEqual(new Set(["普優瑪"]));

    recommendations.lirongConsignmentRows = [
      { sku: "L1", supplierSku: "LR-L1", sourceName: "力榮測試品", masterName: "力榮測試品", tier: "穩定", forecastDailyQty: 1, pullLeadDays: 5, productionDays: 14, earliestDeliveryDays: 19, targetLowDays: 60, targetHighDays: 90, targetDays: 60, currentQty: 0, scheduledQty: 0, approvedPullQty: 0, productionCompleteDate: "", expectedArrivalDate: "", rawQty: 20, downQty: 20, upQty: 20, suggestedQty: 20, availableDaysAfter: 20, beforePullRisk: true, beforeProductionRisk: true, beforeDeliveryRisk: true, status: "需製作", futureCost: 6000, scheduleNotes: [], sellThroughStop: false },
      { sku: "L-S", supplierSku: "LR-S", sourceName: "力榮S品", masterName: "力榮S品(S)", tier: "低銷", forecastDailyQty: 1, suggestedQty: 0, status: "S品－寄庫現貨已用罄", futureCost: 0, scheduleNotes: [], sellThroughStop: true }
    ];
    const lirongOutput = core.buildRecommendationWorkbook(recommendations, XLSX, { selectedSuppliers: ["力榮"] });
    expect(lirongOutput.SheetNames).toEqual(expect.arrayContaining(["03A_力榮採購", "04B_力榮寄庫建議"]));
    expect(lirongOutput.SheetNames).not.toContain("03B1_普優瑪_天絲");
    const lirongPurchase = XLSX.utils.sheet_to_json(lirongOutput.Sheets["03A_力榮採購"], { defval: "" });
    expect(lirongPurchase[0]).toEqual(expect.objectContaining({
      "大類（花色／同品項）": expect.any(String),
      "中類（品項）": expect.any(String),
      "小類（尺寸）": expect.any(String)
    }));
    const lirongConsignment = XLSX.utils.sheet_to_json(lirongOutput.Sheets["04B_力榮寄庫建議"], { defval: "" });
    expect(lirongConsignment.map((row) => row["ERP品號"])).toEqual(["L1"]);
    expect(lirongConsignment[0]).toEqual(expect.objectContaining({
      "大類（花色／同品項）": expect.any(String),
      "中類（品項）": expect.any(String),
      "小類（尺寸）": expect.any(String)
    }));
  });

  it("同一母批次依實際供應商拆單，普優瑪再拆成三個獨立審核單位", () => {
    const base = { supplier: "普優瑪", suggestedPurchaseQty: 2, suggestedPurchaseAmount: 1000, unitCost: 500, sourceFiles: [] };
    const rows = [
      { ...base, sku: "P-T", purchaseTab: "天絲＋天絲棉" },
      { ...base, sku: "P-C", purchaseTab: "長絨棉" },
      { ...base, sku: "P-N", purchaseTab: "無尺寸品項" },
      { ...base, sku: "O-1", supplier: "測試廠商甲", purchaseTab: "其它" },
      { ...base, sku: "O-2", supplier: "測試廠商乙", purchaseTab: "其它" }
    ];
    const recommendations = {
      rows, suggestedRows: rows, consignmentRows: [], lirongConsignmentRows: [], productExclusions: [],
      consignment: { confirmedExclusions: [], exceptions: [], excluded: [] }, totals: {}, validation: {}, meta: {}, asOfDate: "2026-09-18"
    };
    const units = core.listProcurementWorkUnits(recommendations);
    expect(units.map((unit) => unit.label)).toEqual(expect.arrayContaining([
      "普優瑪寢具有限公司－天絲／天絲棉", "普優瑪寢具有限公司－長絨棉", "普優瑪寢具有限公司－無尺寸", "測試廠商甲", "測試廠商乙"
    ]));
    expect(units).toHaveLength(5);
    const cotton = units.find((unit) => unit.purchaseTab === "長絨棉");
    const output = core.buildRecommendationWorkbook(recommendations, XLSX, { selectedSuppliers: ["普優瑪"], workUnit: cotton });
    expect(output.SheetNames).toContain("03B2_普優瑪_長絨棉");
    expect(output.SheetNames).not.toContain("03B1_普優瑪_天絲");
    expect(output.SheetNames).not.toContain("03B3_普優瑪_無尺寸");
    const exported = XLSX.utils.sheet_to_json(output.Sheets["03B2_普優瑪_長絨棉"], { defval: "" });
    expect(exported.map((row) => row["ERP品號"])).toEqual(["P-C"]);
    const groupedUnits = units.filter((unit) => ["測試廠商甲", "測試廠商乙"].includes(unit.supplier));
    const grouped = {
      id: `GROUP::${groupedUnits.map((unit) => unit.id).join("||")}`,
      memberIds: groupedUnits.map((unit) => unit.id),
      label: groupedUnits.map((unit) => unit.label).join("＋")
    };
    const groupedOutput = core.buildRecommendationWorkbook(recommendations, XLSX, { selectedSuppliers: ["測試廠商甲", "測試廠商乙"], workUnit: grouped });
    const groupedRows = XLSX.utils.sheet_to_json(groupedOutput.Sheets["03D_其它供應商"], { defval: "" });
    expect(groupedRows.map((row) => row["ERP品號"])).toEqual(["O-1", "O-2"]);

    expect(core.procurementWorkUnitIdsForReview([
      { sku: "P-T", finalQty: 20 },
      { sku: "P-C", finalQty: 0 },
      { sku: "P-N", finalQty: 0 }
    ], rows)).toEqual([units.find((unit) => unit.purchaseTab === "天絲＋天絲棉").id]);
  });

  it("人工回匯後產生可售至、AI判斷、付款月份與ERP核准門檻", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: ["一次性代工品"], asOfDate: "2026-08-28"
    });
    const workbook = core.buildRecommendationWorkbook(recommendations, XLSX);
    const sheet = workbook.Sheets["03B1_普優瑪_天絲"];
    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" })[0];
    const manualColumn = headers.indexOf("人工確認採購量");
    const reasonColumn = headers.indexOf("人工調整原因類別");
    sheet[XLSX.utils.encode_cell({ r: 1, c: manualColumn })] = { t: "n", v: 20 };
    sheet[XLSX.utils.encode_cell({ r: 1, c: reasonColumn })] = { t: "s", v: "需求增加，人工提高數量" };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20" });
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({ confirmedQty: 20, finalQty: 20, availableTo: expect.stringMatching(/^2026-/) });
    expect(["合理", "偏高", "偏低"]).toContain(review.rows[0].aiJudgment);
    expect(review.payments[0]).toMatchObject({ supplierCountry: "國內" });
    expect(() => core.buildErpPurchaseWorkbook(review, XLSX)).toThrow("尚未完成正式核准");
    const erp = core.buildErpPurchaseWorkbook(review, XLSX, { approved: true, batchId: "PP-TEST" });
    expect(erp.SheetNames).toEqual(["通用貨品數量"]);
    const erpRows = XLSX.utils.sheet_to_json(erp.Sheets["通用貨品數量"], { header: 1, defval: "" });
    expect(erpRows[0]).toEqual(["貨號", "品名", "顏色", "尺碼", "數量", "價格", "備註", "倉庫"]);
    expect(erpRows[1]).toEqual(["A1", "60天絲測試床包", "", "", 20, 500, "", "寬承總倉"]);
    expect(erpRows).toHaveLength(2);
    expect(erp.Sheets["通用貨品數量"]["A1"].s).toBeUndefined();
    const mixedReview = { ...review, rows: [...review.rows, { ...review.rows[0], sku: "B1", supplier: "另一供應商" }] };
    const supplierErp = core.buildErpPurchaseWorkbook(mixedReview, XLSX, { approved: true, supplier: review.rows[0].supplier });
    const supplierErpRows = XLSX.utils.sheet_to_json(supplierErp.Sheets["通用貨品數量"], { header: 1, defval: "" });
    expect(supplierErpRows).toHaveLength(2);
    expect(supplierErpRows[1][0]).toBe("A1");
  });

  it("第一次覆核與第二次異動使用同一份檔案，留白沿用且異動會重算最終核准金額", () => {
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: ["一次性代工品"], asOfDate: "2026-08-28"
    });
    const recommendation = core.buildRecommendationWorkbook(recommendations, XLSX);
    const firstSheet = recommendation.Sheets["03B1_普優瑪_天絲"];
    const firstHeaders = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: "" })[0];
    firstSheet[XLSX.utils.encode_cell({ r: 1, c: firstHeaders.indexOf("人工確認採購量") })] = { t: "n", v: 20 };
    firstSheet[XLSX.utils.encode_cell({ r: 1, c: firstHeaders.indexOf("人工調整原因類別") })] = { t: "s", v: "需求增加，人工提高數量" };
    const firstReview = core.reviewReturnedWorkbook(recommendation, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20" });
    const secondWorkbook = core.buildSecondReviewWorkbook(firstReview, XLSX);
    expect(secondWorkbook.SheetNames.every((sheetName) => !secondWorkbook.Sheets[sheetName]["!protect"])).toBe(true);
    expect(secondWorkbook.SheetNames).toContain("01_覆核摘要");
    expect(secondWorkbook.SheetNames).toContain("02_覆核與異動確認");
    const secondRows = XLSX.utils.sheet_to_json(secondWorkbook.Sheets["02_覆核與異動確認"], { defval: "" });
    expect(secondRows[0]["全公司人工確認後可售至"]).toMatch(/^2026-/);
    expect(secondRows[0]).not.toHaveProperty("人工填寫可售至");
    const secondStyleHeaders = XLSX.utils.sheet_to_json(secondWorkbook.Sheets["02_覆核與異動確認"], { header: 1, defval: "" })[0];
    expect(secondStyleHeaders.slice(5, 13)).toEqual(["原始採購建議量", "第一次人工回匯量", "第一次人工調整原因類別", "第一次人工調整補充說明", "第一次覆核可核准量", "第二次異動採購量", "第二次異動原因類別", "第二次異動補充說明"]);
    const secondManualCell = secondWorkbook.Sheets["02_覆核與異動確認"][XLSX.utils.encode_cell({ r: 1, c: secondStyleHeaders.indexOf("第二次異動採購量") })];
    expect(secondManualCell.s?.fill?.fgColor?.rgb).toBe("FFFFF2CC");
    const unchangedReview = core.reviewSecondApprovalWorkbook(secondWorkbook, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20", baselineBySku: new Map(firstReview.rows.map((row) => [row.sku, row])) });
    expect(unchangedReview.errors).toHaveLength(0);
    expect(unchangedReview.rows[0].finalQty).toBe(firstReview.rows[0].finalQty);
    const secondSheet = secondWorkbook.Sheets["02_覆核與異動確認"];
    const secondHeaders = XLSX.utils.sheet_to_json(secondSheet, { header: 1, defval: "" })[0];
    secondSheet[XLSX.utils.encode_cell({ r: 1, c: secondHeaders.indexOf("第二次異動採購量") })] = { t: "n", v: 22 };
    const missingReasonReview = core.reviewSecondApprovalWorkbook(secondWorkbook, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20", baselineBySku: new Map(firstReview.rows.map((row) => [row.sku, row])) });
    expect(missingReasonReview.errors.some((error) => error.message.includes("必須填寫第二次異動原因"))).toBe(true);
    secondSheet[XLSX.utils.encode_cell({ r: 1, c: secondHeaders.indexOf("第二次異動原因類別") })] = { t: "s", v: "需求增加，人工提高數量" };
    const finalReview = core.reviewSecondApprovalWorkbook(secondWorkbook, XLSX, { asOfDate: "2026-08-28", orderDate: "2026-09-20" });
    expect(finalReview.errors).toHaveLength(0);
    expect(finalReview.rows[0]).toMatchObject({ finalQty: 22, approvedAmount: 11000, aiJudgment: expect.any(String) });
    expect(finalReview.totals.approvedAmount).toBe(11000);
  });

  it("舊版二次覆核檔會顯示明確指引，不誤當第一次或現行二次回匯", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["ERP品號"], ["A1"]]), "03B_其它供應商回匯覆核");
    expect(() => core.reviewReturnedWorkbook(workbook, XLSX)).toThrow("舊版或已產生的二次覆核檔");
    expect(() => core.reviewSecondApprovalWorkbook(workbook, XLSX)).toThrow("舊版二次覆核格式");
  });

  it("商品主檔同時有上市日期與開賣日期時優先採用開賣日期", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "上市日期", "開賣日期"],
      ["NEW-1", "60天絲5尺床包", "普優瑪", 500, 20, "尚可追加", "2026/01/01", "2026/09/03"]
    ]), "工作表1");
    expect(core.parseProductMasterWorkbook(workbook, XLSX).bySku.get("NEW-1").listedDate).toBe("2026/09/03");
  });

  it("新品15至28天且實績明顯領先時採75比25混合，並排除公關品移動", () => {
    const masterBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(masterBook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "開賣日期", "主類別", "尺碼"],
      ["NEW-1", "60天絲5尺床包[新品]", "普優瑪", 500, 20, "尚可追加", "2026/09/03", "床包", "5尺"],
      ["OLD-1", "60天絲5尺床包[成熟1]", "普優瑪", 500, 20, "尚可追加", "2025/01/01", "床包", "5尺"],
      ["OLD-2", "60天絲5尺床包[成熟2]", "普優瑪", 500, 20, "尚可追加", "2025/01/01", "床包", "5尺"],
      ["OLD-3", "60天絲5尺床包[成熟3]", "普優瑪", 500, 20, "尚可追加", "2025/01/01", "床包", "5尺"]
    ]), "工作表1");
    const master = core.parseProductMasterWorkbook(masterBook, XLSX);
    const inventoryBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(inventoryBook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存"],
      ["T00", "寬承總倉", "NEW-1", "60天絲5尺床包[新品]", 0]
    ]), "乾淨商品");
    const salesBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(salesBook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026/09/05", "NEW-1", "60天絲5尺床包[新品]", 21, "R00", "台北門市"],
      ["銷貨", "2026/09/06", "NEW-1", "60天絲5尺床包[新品]", 4, "O06", "公關品"],
      ["銷貨", "2026/09/05", "OLD-1", "60天絲5尺床包[成熟1]", 6, "R00", "台北門市"],
      ["銷貨", "2026/09/05", "OLD-2", "60天絲5尺床包[成熟2]", 7, "R00", "台北門市"],
      ["銷貨", "2026/09/05", "OLD-3", "60天絲5尺床包[成熟3]", 8, "R00", "台北門市"]
    ]), "工作表1");
    const analysis = core.buildProcurementRecommendations({
      master,
      inventory: core.parseInventoryWorkbook(inventoryBook, XLSX),
      pendingReports: [],
      consignment: { records: [], exceptions: [], confirmedExclusions: [] },
      salesReports: [core.parseSalesWorkbook(salesBook, XLSX)],
      model: { bySku: new Map(), byMaterial: new Map(), seasonalIndexByMaterial: new Map() },
      blacklist: [], asOfDate: "2026-09-21", checkpoint: "mid-month"
    });
    const row = analysis.rows.find((item) => item.sku === "NEW-1");
    expect(row.newProductDemand).toMatchObject({ activeDays: 19, netQuantity: 21, actualWeight: 0.75, categoryWeight: 0.25, categorySampleCount: 3 });
    expect(row.skuModel).toContain("新品動態混合");
    expect(row.newProductDemand.blendedDaily).toBeGreaterThan(row.newProductDemand.categoryDaily);
  });

  it("第一次回匯允許只填ERP品號、人工量與原因並由同批次補回資料", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因"],
      ["A42396", 40, "新品銷售優於類別基準"]
    ]), "03B1_普優瑪_天絲");
    const baseline = {
      sku: "A42396", supplier: "普優瑪", name: "60天絲5尺床包[MissCrazy]", supplierSku: "P-A42396", unitCost: 750,
      suggestedPurchaseQty: 20, packSize: 20, forecastDailyQty: 1.7, inventoryQty: 9, storeInventoryByCode: { R00: 1 },
      hqDemandQty: 30, storeDemandQty: 10, pendingQty: 0, effectivePendingQty: 0, consignmentCurrentQty: 80, consignmentScheduledQty: 20,
      purchaseTab: "天絲＋天絲棉", productStatusPendingReview: false, externalPurchaseBlocked: false
    };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      asOfDate: "2026-09-21", orderDate: "2026-09-22",
      baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku]), exportedSkuSet: new Set()
    });
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({ supplier: "普優瑪", name: baseline.name, unitCost: 750, confirmedQty: 40, finalQty: 40, manuallyAdded: true, packSize: 20, consignmentCurrentQty: 80, consignmentScheduledQty: 20 });
    const second = core.buildSecondReviewWorkbook(review, XLSX);
    const secondRow = XLSX.utils.sheet_to_json(second.Sheets["02_覆核與異動確認"], { defval: "" })[0];
    expect(secondRow["本次人工新增"]).toContain("資料已由本次計算批次補回");
    expect(secondRow["需求摘要"]).toContain("總部需求30.00");
  });

  it("完整商品主檔會建立可人工新增目錄，無銷售品號B203088與F13060仍可由同批次補回", () => {
    const masterBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(masterBook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態", "已下架"],
      ["B203088", "6x7尺兩用被套 [長絨棉測試]", "P-B203088", "普優瑪", 680, 10, "尚未生產", "否"],
      ["F13060", "無尺寸測試配件", "P-F13060", "普優瑪", 120, 1, "尚未生產", "否"]
    ]), "工作表1");
    const master = core.parseProductMasterWorkbook(masterBook, XLSX);
    const catalog = core.buildManualAdditionCatalog({
      master,
      analysis: { rows: [] },
      inventory: { bySku: new Map() },
      pendingReports: [],
      consignment: { records: [], exceptions: [], confirmedExclusions: [] },
      lirongConsignment: { records: [], exceptions: [], confirmedExclusions: [] },
      dataAsOfDate: "2026-10-05",
      sourceHash: "master-hash"
    });
    expect(catalog).toMatchObject({ version: 1, itemCount: 2, sourceHash: "master-hash", dataAsOfDate: "2026-10-05" });
    expect(catalog.rows.find((row) => row.sku === "B203088")).toMatchObject({ supplier: "普優瑪", purchaseTab: "長絨棉", unitCost: 680, packSize: 10, sourceInAnalysis: false });
    expect(catalog.rows.find((row) => row.sku === "F13060")).toMatchObject({ supplier: "普優瑪", purchaseTab: "無尺寸品項", unitCost: 120, packSize: 1, sourceInAnalysis: false });

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因類別"],
      ["B203088", 10, "人工新增品項"]
    ]), "03B2_普優瑪_長絨棉");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因類別"],
      ["F13060", 2, "人工新增品項"]
    ]), "03B3_普優瑪_無尺寸");
    const baselineBySku = new Map(catalog.rows.map((row) => [row.sku, row]));
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku,
      allowedSkuSet: new Set(catalog.rows.map((row) => row.sku)),
      exportedSkuSet: new Set(),
      manualAdditionCatalogAvailable: true
    });
    expect(review.errors).toHaveLength(0);
    expect(review.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ sku: "B203088", supplier: "普優瑪", unitCost: 680, finalQty: 10, manuallyAdded: true }),
      expect.objectContaining({ sku: "F13060", supplier: "普優瑪", unitCost: 120, finalQty: 2, manuallyAdded: true })
    ]));
  });

  it("舊母批次沒有人工新增目錄時不使用現行主檔覆蓋歷史快照", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因類別"],
      ["F13060", 2, "人工新增品項"]
    ]), "03B3_普優瑪_無尺寸");
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map(),
      allowedSkuSet: new Set(),
      exportedSkuSet: new Set(),
      manualAdditionCatalogAvailable: false
    });
    expect(review.errors.some((error) => error.message.includes("請重新建立母批次"))).toBe(true);
  });

  it("人工新增列即使帶到Excel格式或舊欄位，仍依原始匯出品號判斷並補回系統資料", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "人工確認採購量", "人工調整原因", "進貨價"],
      ["B53336", "", "複製列殘留品名", 10, 20, "工廠尚有現貨，人工追加", ""]
    ]), "03A_力榮採購");
    const baseline = {
      sku: "B53336", supplier: "力榮", name: "6×7尺兩用被套[測試]", supplierSku: "L-B53336", unitCost: 680,
      suggestedPurchaseQty: 0, packSize: 10, forecastDailyQty: 0.2, inventoryQty: 0, storeInventoryByCode: {},
      hqDemandQty: 3, storeDemandQty: 2, pendingQty: 0, effectivePendingQty: 0, externalPurchaseBlocked: false
    };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku]), exportedSkuSet: new Set()
    });
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({
      sku: "B53336", supplier: "力榮", name: baseline.name, supplierSku: baseline.supplierSku,
      suggestedQty: 0, confirmedQty: 20, finalQty: 20, unitCost: 680, manuallyAdded: true
    });
  });

  it("人工新增品項缺少原因時會明確阻擋", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因"], ["B53336", 20, ""]
    ]), "03A_力榮採購");
    const baseline = { sku: "B53336", supplier: "力榮", name: "測試品", unitCost: 680, suggestedPurchaseQty: 0, packSize: 10 };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku]), exportedSkuSet: new Set()
    });
    expect(review.errors.some((error) => error.message === "人工新增品項必須填寫新增原因。")).toBe(true);
  });

  it("人工新增品號跨出目前供應商範圍時顯示明確原因", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工量", "原因"], ["OTHER-1", 10, "人工追加"]
    ]), "03B1_普優瑪_天絲");
    const baseline = { sku: "OTHER-1", supplier: "力榮", name: "測試品", unitCost: 100, suggestedPurchaseQty: 0, packSize: 10, forecastDailyQty: 1, inventoryQty: 0, storeInventoryByCode: {}, pendingQty: 0, purchaseTab: "其它" };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, { baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set() });
    expect(review.errors.some((error) => error.message.includes("不可加入目前的採購批次"))).toBe(true);
  });

  it("普優瑪採購單位可依尺寸辨識，不要求品名一定寫單人或雙人", () => {
    expect(core.puyoumaPackSize({ name: "60天絲4.5x6.5尺薄被套" })).toBe(10);
    expect(core.puyoumaPackSize({ name: "60天絲6×7尺薄被套" })).toBe(20);
    expect(core.puyoumaPackSize({ name: "60天絲6x7尺兩用被套" })).toBe(10);
    expect(core.puyoumaPackSize({ name: "60天絲3.5尺床包" })).toBe(10);
    expect(core.puyoumaPackSize({ name: "60天絲5尺床包" })).toBe(20);
  });

  it("所有供應商尾箱可留白沿用實際可採購量，填相同數量也不要求原因", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因類別"],
      ["A43398", "普優瑪寢具有限公司", "6尺床包組", 20, 20, 500, "", ""],
      ["A41396", "普優瑪寢具有限公司", "3.5尺床包組", 10, 10, 450, 6, "沿用系統建議"],
      ["A42399", "普優瑪寢具有限公司", "5尺床包組", 20, 20, 480, "", ""]
    ]), "03B1_普優瑪_天絲");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因"],
      ["L41031", "上林", "毛巾", 10, 10, 120, "", ""],
      ["A42347-A", "力榮", "5尺床包", 10, 10, 300, 7, ""]
    ]), "03A_其它供應商");
    const baselines = [
      { sku: "A43398", supplier: "普優瑪寢具有限公司", name: "6尺床包組", unitCost: 500, suggestedPurchaseQty: 20, packSize: 20, pendingQty: 0, consignmentCurrentQty: 14 },
      { sku: "A41396", supplier: "普優瑪寢具有限公司", name: "3.5尺床包組", unitCost: 450, suggestedPurchaseQty: 10, packSize: 10, pendingQty: 0, consignmentCurrentQty: 6 },
      { sku: "A42399", supplier: "普優瑪寢具有限公司", name: "5尺床包組", unitCost: 480, suggestedPurchaseQty: 20, packSize: 20, pendingQty: 0, consignmentCurrentQty: 40 },
      { sku: "L41031", supplier: "上林", name: "毛巾", unitCost: 120, suggestedPurchaseQty: 10, packSize: 10, pendingQty: 0, consignmentCurrentQty: 8 },
      { sku: "A42347-A", supplier: "力榮", name: "5尺床包", unitCost: 300, suggestedPurchaseQty: 10, packSize: 10, pendingQty: 0, consignmentCurrentQty: 7 }
    ];
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map(baselines.map((row) => [row.sku, row])),
      allowedSkuSet: new Set(baselines.map((row) => row.sku))
    });
    const reasonCandidates = core.listManualReasonCandidates(workbook, XLSX, {
      baselineBySku: new Map(baselines.map((row) => [row.sku, row])),
      exportedSkuSet: new Set(baselines.map((row) => row.sku))
    });
    expect(reasonCandidates).toHaveLength(0);
    expect(review.errors).toHaveLength(0);
    expect(review.rows.map((row) => ({ sku: row.sku, confirmedQty: row.confirmedQty, finalQty: row.finalQty, fullConsignmentReturn: row.fullConsignmentReturn }))).toEqual([
      { sku: "A43398", confirmedQty: 14, finalQty: 14, fullConsignmentReturn: true },
      { sku: "A41396", confirmedQty: 6, finalQty: 6, fullConsignmentReturn: true },
      { sku: "A42399", confirmedQty: 20, finalQty: 20, fullConsignmentReturn: false },
      { sku: "L41031", confirmedQty: 8, finalQty: 8, fullConsignmentReturn: true },
      { sku: "A42347-A", confirmedQty: 7, finalQty: 7, fullConsignmentReturn: true }
    ]);

    const second = core.buildSecondReviewWorkbook(review, XLSX);
    const confirmed = core.reviewSecondApprovalWorkbook(second, XLSX, { baselineBySku: new Map(review.rows.map((row) => [row.sku, row])) });
    expect(confirmed.errors).toHaveLength(0);
    expect(confirmed.rows.map((row) => row.finalQty)).toEqual([14, 6, 20, 8, 7]);
  });

  it("新品首批以建議採購量為回匯基準，不受寄庫現貨為0影響", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因類別"],
      ["NP-PUYO-1", "普優瑪寢具有限公司", "5尺新品床包組", 40, 20, 500, "", ""]
    ]), "05_新品採購建議");
    const baseline = {
      sku: "NP-PUYO-1", supplier: "普優瑪寢具有限公司", name: "5尺新品床包組", unitCost: 500,
      suggestedPurchaseQty: 40, packSize: 20, pendingQty: 0, consignmentCurrentQty: 0, isNewProduct: true
    };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      workflowType: "new_product", baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku])
    });
    expect(review.errors).toHaveLength(0);
    expect(review.warnings).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({ suggestedQty: 40, confirmedQty: 40, finalQty: 40, reason: "" });
    expect(core.listManualReasonCandidates(workbook, XLSX, {
      workflowType: "new_product", baselineBySku: new Map([[baseline.sku, baseline]]), exportedSkuSet: new Set([baseline.sku])
    })).toHaveLength(0);
  });

  it("普優瑪尾箱若改成非預設量，仍要求原因但採購單位改為確認提醒", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因"],
      ["A43398", "普優瑪寢具有限公司", "6尺床包組", 20, 20, 500, 13, ""]
    ]), "03B1_普優瑪_天絲");
    const baseline = { sku: "A43398", supplier: "普優瑪寢具有限公司", name: "6尺床包組", unitCost: 500, suggestedPurchaseQty: 20, packSize: 20, pendingQty: 0, consignmentCurrentQty: 14 };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku])
    });
    expect(review.errors.some((error) => error.message === "修改採購量時必須填人工調整原因。")).toBe(true);
    expect(review.errors.some((error) => error.message.includes("人工量必須填0或20的倍數"))).toBe(false);
    expect(review.warnings).toEqual([expect.objectContaining({
      type: "purchase_unit_exception", sku: "A43398", quantity: 13, packSize: 20
    })]);
  });

  it("箱數例外確認後若數量未變不重複提醒，再改成另一個尾數才重新提醒", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因類別"],
      ["PACK-1", "上林", "測試毛巾", 20, 10, 100, 13, "庫存／銷售風險，人工降低數量"]
    ]), "03C_上林採購");
    const baseline = { sku: "PACK-1", supplier: "上林", name: "測試毛巾", unitCost: 100, suggestedPurchaseQty: 20, packSize: 10 };
    const first = core.reviewReturnedWorkbook(workbook, XLSX, { baselineBySku: new Map([[baseline.sku, baseline]]) });
    expect(first.errors).toHaveLength(0);
    expect(first.warnings).toHaveLength(1);
    Object.assign(first.rows[0], {
      purchaseUnitExceptionConfirmed: true,
      purchaseUnitExceptionConfirmedBy: "buyer@example.com",
      purchaseUnitExceptionConfirmedAt: "2026-10-22T01:00:00.000Z"
    });
    const secondWorkbook = core.buildSecondReviewWorkbook(first, XLSX);
    const unchanged = core.reviewSecondApprovalWorkbook(secondWorkbook, XLSX, { baselineBySku: new Map([["PACK-1", first.rows[0]]]) });
    expect(unchanged.errors).toHaveLength(0);
    expect(unchanged.warnings).toHaveLength(0);
    expect(unchanged.rows[0]).toMatchObject({ purchaseUnitExceptionConfirmed: true, purchaseUnitExceptionConfirmedBy: "buyer@example.com" });

    const sheet = secondWorkbook.Sheets["02_覆核與異動確認"];
    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" })[0];
    sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("第二次異動採購量") })] = { t: "n", v: 11 };
    sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("第二次異動原因類別") })] = { t: "s", v: "庫存／銷售風險，人工降低數量" };
    const changed = core.reviewSecondApprovalWorkbook(secondWorkbook, XLSX, { baselineBySku: new Map([["PACK-1", first.rows[0]]]) });
    expect(changed.errors).toHaveLength(0);
    expect(changed.warnings).toEqual([expect.objectContaining({ sku: "PACK-1", quantity: 11, packSize: 10 })]);
  });

  it("普優瑪可用指定原因精確清回全部寄庫現貨，粉紅排程不計入且二次覆核沿用", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因"],
      ["A41385", 9, "全部寄庫現貨清回"],
      ["A42327", 22, "最後剩餘數量"]
    ]), "03B1_普優瑪_天絲");
    const baselines = [
      { sku: "A41385", supplier: "普優瑪寢具有限公司", name: "3.5尺床包60S天絲 [永夜]", unitCost: 450, suggestedPurchaseQty: 0, packSize: 10, forecastDailyQty: 0.3, inventoryQty: 0, storeInventoryByCode: {}, pendingQty: 0, consignmentCurrentQty: 9, consignmentScheduledQty: 20 },
      { sku: "A42327", supplier: "普優瑪寢具有限公司", name: "5尺天絲床包 [深灰雪松]", unitCost: 460, suggestedPurchaseQty: 20, packSize: 20, forecastDailyQty: 1.2, inventoryQty: 14, storeInventoryByCode: {}, pendingQty: 0, consignmentCurrentQty: 22, consignmentScheduledQty: 40 }
    ];
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map(baselines.map((row) => [row.sku, row])),
      allowedSkuSet: new Set(baselines.map((row) => row.sku))
    });
    expect(review.errors).toHaveLength(0);
    expect(review.rows.map((row) => ({ sku: row.sku, finalQty: row.finalQty, currentAvailableQty: row.currentAvailableQty, fullConsignmentReturn: row.fullConsignmentReturn }))).toEqual([
      { sku: "A41385", finalQty: 9, currentAvailableQty: 9, fullConsignmentReturn: true },
      { sku: "A42327", finalQty: 22, currentAvailableQty: 22, fullConsignmentReturn: true }
    ]);

    const second = core.buildSecondReviewWorkbook(review, XLSX);
    const secondSheet = second.Sheets["02_覆核與異動確認"];
    const secondRows = XLSX.utils.sheet_to_json(secondSheet, { header: 1, raw: true, defval: "" });
    const secondQtyColumn = secondRows[0].indexOf("第二次異動採購量");
    secondSheet[XLSX.utils.encode_cell({ r: 1, c: secondQtyColumn })] = { t: "n", v: 9 };
    secondSheet[XLSX.utils.encode_cell({ r: 2, c: secondQtyColumn })] = { t: "n", v: 22 };
    const confirmed = core.reviewSecondApprovalWorkbook(second, XLSX, { baselineBySku: new Map(review.rows.map((row) => [row.sku, row])) });
    expect(confirmed.errors).toHaveLength(0);
  });

  it("全部寄庫現貨清回會扣除正式未到貨與其他有效批次占用，數量不相符即阻擋", () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因"],
      ["A41385", 9, "全部寄庫現貨清回"]
    ]), "03B1_普優瑪_天絲");
    const baseline = { sku: "A41385", supplier: "普優瑪寢具有限公司", name: "3.5尺床包60S天絲 [永夜]", unitCost: 450, suggestedPurchaseQty: 0, packSize: 10, pendingQty: 2, consignmentCurrentQty: 12, consignmentScheduledQty: 20 };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku]),
      reservedConsignmentBySku: new Map([[baseline.sku, 3]])
    });
    expect(review.rows[0].currentAvailableQty).toBe(7);
    expect(review.errors.some((error) => error.message.includes("可清回量7件"))).toBe(true);
  });

  it("S品仍可在既有寄庫現貨範圍內拉回，但不得新增寄庫生產", () => {
    const masterBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(masterBook, XLSX.utils.aoa_to_sheet([
      ["貨號", "品名", "供應商貨號", "供應商簡稱", "進貨價", "最小配貨數", "貨品狀態"],
      ["B53355", "60天絲6×7尺兩用被套[測試](S)", "V-B53355", "普優瑪", 900, 10, "尚可追加"]
    ]), "工作表1");
    const inventoryBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(inventoryBook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存"], ["T00", "寬承總倉", "B53355", "60天絲6×7尺兩用被套[測試](S)", 0]
    ]), "乾淨商品");
    const salesBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(salesBook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026/09/20", "B53355", "60天絲6×7尺兩用被套[測試](S)", 20, "T00", "總倉"]
    ]), "工作表1");
    const consignmentBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(consignmentBook, XLSX.utils.aoa_to_sheet([
      ["產品編號", "編號", "商品名稱", "成品價", "最新庫存09/21"],
      ["V-B53355", "B53355", "60天絲6×7尺兩用被套[測試](S)", 900, 70]
    ]), "庫存+下單");
    const analysis = core.buildProcurementRecommendations({
      master: core.parseProductMasterWorkbook(masterBook, XLSX), inventory: core.parseInventoryWorkbook(inventoryBook, XLSX), pendingReports: [],
      consignment: core.parseConsignmentWorkbook(consignmentBook, XLSX), salesReports: [core.parseSalesWorkbook(salesBook, XLSX)],
      model: { bySku: new Map(), byMaterial: new Map(), seasonalIndexByMaterial: new Map() }, blacklist: [], asOfDate: "2026-09-21", checkpoint: "mid-month"
    });
    const row = analysis.rows.find((item) => item.sku === "B53355");
    expect(row).toMatchObject({ sellThroughStop: true, sellThroughConsignmentAllowed: true, sellThroughConsignmentAvailableQty: 70, externalPurchaseBlocked: false, suggestedConsignmentQty: 0, packSize: 10 });
    expect(row.suggestedPurchaseQty).toBeGreaterThan(0);
    expect(row.suggestedPurchaseQty).toBeLessThanOrEqual(70);

    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工量", "原因"], ["B53355", 20, "清回既有寄庫現貨"]
    ]), "03B1_普優瑪_天絲");
    const review = core.reviewReturnedWorkbook(workbook, XLSX, { baselineBySku: new Map([[row.sku, row]]), allowedSkuSet: new Set([row.sku]) });
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({ finalQty: 20, blockedReason: "", currentAvailableQty: 70 });

    const legacyRow = { ...row, suggestedPurchaseQty: 0, externalPurchaseBlocked: true, supplyStatus: "售完即停：不對外採購、不新增寄庫；可用總倉現貨銷售或調撥" };
    delete legacyRow.sellThroughConsignmentAllowed;
    delete legacyRow.sellThroughConsignmentAvailableQty;
    const legacyWorkbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(legacyWorkbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工量", "原因"], ["B53355", 10, "人工增加"]
    ]), "03B1_普優瑪_天絲");
    const legacyReview = core.reviewReturnedWorkbook(legacyWorkbook, XLSX, { baselineBySku: new Map([[legacyRow.sku, legacyRow]]), allowedSkuSet: new Set([legacyRow.sku]) });
    expect(legacyReview.errors).toHaveLength(0);
    expect(legacyReview.rows[0]).toMatchObject({ finalQty: 10, blockedReason: "", currentAvailableQty: 70, sellThroughConsignmentAllowed: true });

    const second = core.buildSecondReviewWorkbook(legacyReview, XLSX);
    const secondSheet = second.Sheets["02_覆核與異動確認"];
    const secondRows = XLSX.utils.sheet_to_json(secondSheet, { header: 1, raw: true, defval: "" });
    const secondQtyColumn = secondRows[0].indexOf("第二次異動採購量");
    secondSheet[XLSX.utils.encode_cell({ r: 1, c: secondQtyColumn })] = { t: "n", v: 10 };
    const legacyConfirmed = core.reviewSecondApprovalWorkbook(second, XLSX, { baselineBySku: new Map(legacyReview.rows.map((item) => [item.sku, item])) });
    expect(legacyConfirmed.errors).toHaveLength(0);
  });

  it("S品可用固定人工原因放寬單一批次，但仍遵守採購單位且二次覆核可沿用", () => {
    const baseline = {
      sku: "L-S", supplier: "力榮", name: "5尺床包 [測試](S)", unitCost: 300,
      suggestedPurchaseQty: 0, packSize: 10, sellThroughStop: true, externalPurchaseBlocked: true,
      supplyStatus: "S品－寄庫現貨已用罄，禁止一般採購、新增生產與新增寄庫",
      consignmentCurrentQty: 0, consignmentScheduledQty: 0, pendingQty: 0, inventoryQty: 0,
      storeInventoryByCode: {}, forecastDailyQty: 1
    };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因類別", "人工調整補充說明"],
      ["L-S", 20, "商品主檔已取消S／確認恢復採購，等待同步", "廠商通知可恢復生產"]
    ]), "03A_力榮採購");
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      baselineBySku: new Map([[baseline.sku, baseline]]), allowedSkuSet: new Set([baseline.sku])
    });
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({ finalQty: 20, blockedReason: "", sellThroughRestartException: true, aiJudgment: "S品人工例外" });

    const second = core.buildSecondReviewWorkbook(review, XLSX);
    expect(second.SheetNames).toContain("09_人工調整原因");
    const confirmed = core.reviewSecondApprovalWorkbook(second, XLSX, { baselineBySku: new Map(review.rows.map((row) => [row.sku, row])) });
    expect(confirmed.errors).toHaveLength(0);
    expect(confirmed.rows[0]).toMatchObject({ finalQty: 20, sellThroughRestartException: true, aiJudgment: "S品人工例外" });
  });

  it("新版人工原因只接受固定選項，選其他時必須補充說明", () => {
    const baseline = { sku: "A1", supplier: "普優瑪", name: "測試品", unitCost: 100, suggestedPurchaseQty: 10, packSize: 1 };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "人工確認採購量", "人工調整原因類別", "人工調整補充說明"],
      ["A1", 20, "其他", ""]
    ]), "03B1_普優瑪_天絲");
    const review = core.reviewReturnedWorkbook(workbook, XLSX, { baselineBySku: new Map([[baseline.sku, baseline]]) });
    expect(review.errors.some((error) => error.message.includes("必須填寫補充說明"))).toBe(true);
  });

  it("新下載的人工審核與異動確認表包含可點選的固定原因下拉選單", async () => {
    expect(core.MANUAL_REASON_OPTIONS).not.toContain("沿用系統建議");
    expect(core.MANUAL_REASON_OPTIONS).not.toContain("全部寄庫現貨清回");
    const recommendations = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [makePending()], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: ["一次性代工品"], asOfDate: "2026-08-28"
    });
    const workbook = core.buildRecommendationWorkbook(recommendations, XLSX);
    const bytes = await core.buildWorkbookBytesWithManualReasonValidation(workbook, XLSX, JSZip);
    const archive = await JSZip.loadAsync(bytes);
    const worksheetXml = await Promise.all(Object.keys(archive.files).filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/.test(path)).map((path) => archive.file(path).async("string")));
    expect(worksheetXml.some((xml) => xml.includes("<dataValidations") && xml.includes("'09_人工調整原因'!$A$2:$A$8"))).toBe(true);

    const firstSheet = workbook.Sheets["03B1_普優瑪_天絲"];
    const headers = XLSX.utils.sheet_to_json(firstSheet, { header: 1, defval: "" })[0];
    firstSheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("人工確認採購量") })] = { t: "n", v: 20 };
    firstSheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("人工調整原因類別") })] = { t: "s", v: "需求增加，人工提高數量" };
    const review = core.reviewReturnedWorkbook(workbook, XLSX, { baselineBySku: new Map(recommendations.rows.map((row) => [row.sku, row])) });
    const second = core.buildSecondReviewWorkbook(review, XLSX);
    const secondBytes = await core.buildWorkbookBytesWithManualReasonValidation(second, XLSX, JSZip);
    const secondArchive = await JSZip.loadAsync(secondBytes);
    const secondXml = await Promise.all(Object.keys(secondArchive.files).filter((path) => /^xl\/worksheets\/sheet\d+\.xml$/.test(path)).map((path) => secondArchive.file(path).async("string")));
    expect(secondXml.some((xml) => xml.includes("<dataValidations") && xml.includes("'09_人工調整原因'!$A$2:$A$8"))).toBe(true);
  });

  it("第一次回匯可找出需填原因品項並批次寫回原因與補充說明", () => {
    const baseline = { sku: "L-S", supplier: "力榮", name: "測試床包(S)", suggestedPurchaseQty: 0, productStatusPendingReview: false, sellThroughStop: true };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "商品品名", "建議採購量", "人工確認採購量", "人工調整原因類別", "人工調整補充說明"],
      ["L-S", "測試床包(S)", 0, 20, "", ""]
    ]), "03A_力榮採購");
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([["原因類別"], ...core.MANUAL_REASON_OPTIONS.map((reason) => [reason])]), "09_人工調整原因");
    const candidates = core.listManualReasonCandidates(workbook, XLSX, {
      baselineBySku: new Map([[baseline.sku, baseline]]), exportedSkuSet: new Set([baseline.sku])
    });
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({ sku: "L-S", type: "S品人工例外", manualQty: 20 });
    core.applyManualReasonUpdates(workbook, XLSX, [{ ...candidates[0], reasonCategory: "商品主檔已取消S／確認恢復採購，等待同步", reasonDetail: "廠商確認餘料可生產" }]);
    const row = XLSX.utils.sheet_to_json(workbook.Sheets["03A_力榮採購"], { defval: "" })[0];
    expect(row["人工調整原因類別"]).toBe("商品主檔已取消S／確認恢復採購，等待同步");
    expect(row["人工調整補充說明"]).toBe("廠商確認餘料可生產");
  });

  it("S品人工量未超過既有寄庫可採量時不要求移出S品原因", () => {
    const baseline = { sku: "S-AVAILABLE", supplier: "力榮", name: "測試床包(S)", unitCost: 300, suggestedPurchaseQty: 10, packSize: 10, pendingQty: 0, consignmentCurrentQty: 10, sellThroughStop: true, externalPurchaseBlocked: false };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因類別"],
      [baseline.sku, baseline.supplier, baseline.name, 10, 10, 300, 10, ""]
    ]), "03A_力榮採購");
    const options = { baselineBySku: new Map([[baseline.sku, baseline]]), exportedSkuSet: new Set([baseline.sku]) };
    expect(core.listManualReasonCandidates(workbook, XLSX, options)).toHaveLength(0);
    const review = core.reviewReturnedWorkbook(workbook, XLSX, options);
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({ confirmedQty: 10, finalQty: 10, sellThroughRestartException: false });
  });

  it("S品人工量超過既有寄庫可採量時仍須明確確認恢復採購", () => {
    const baseline = { sku: "S-EMPTY", supplier: "力榮", name: "測試床包(S)", unitCost: 300, suggestedPurchaseQty: 10, packSize: 10, pendingQty: 0, consignmentCurrentQty: 0, sellThroughStop: true, externalPurchaseBlocked: true, supplyStatus: "S品－寄庫現貨已用罄" };
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet([
      ["ERP品號", "供應商", "商品品名", "建議採購量", "採購單位", "進貨價", "人工確認採購量", "人工調整原因類別"],
      [baseline.sku, baseline.supplier, baseline.name, 10, 10, 300, 10, ""]
    ]), "03A_力榮採購");
    const options = { baselineBySku: new Map([[baseline.sku, baseline]]), exportedSkuSet: new Set([baseline.sku]) };
    expect(core.listManualReasonCandidates(workbook, XLSX, options)[0]).toMatchObject({ type: "S品人工例外" });
    const blocked = core.reviewReturnedWorkbook(workbook, XLSX, options);
    expect(blocked.errors.some((error) => error.message.includes("修改採購量時必須填人工調整原因"))).toBe(true);
  });

  it.each([
    { stock: 0 }, { stock: 1 }, { stock: 2 }, { stock: 3 }, { stock: 4 },
    ...[0, 1, 2, 3, 4].map((stock) => ({ stock, storeOnly: true })),
    { stock: 3, coveredByPending: true }, { stock: 1, storeOnly: true, coveredByPending: true },
    { stock: 1, storeOnly: true, tenPack: true }
  ])("蝦皮3件保護邊界、未交覆蓋及無總部需求：%j", ({ stock, coveredByPending = false, storeOnly = false, tenPack = false }) => {
    const inventoryBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(inventoryBook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存", "實際庫存成本額"],
      ["T00", "寬承總倉", "A1", "60天絲測試床包", stock, stock * 500],
      ["R00", "台北門市", "A1", "60天絲測試床包", 10, 5000]
    ]), "乾淨商品");
    const salesBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(salesBook, XLSX.utils.aoa_to_sheet([
      ["銷別", "結帳時間", "貨號", "品名", "銷售量", "實收金額", "開單倉編號", "開單倉名稱"],
      ["銷貨", "2026-08-27", "A1", "60天絲測試床包", 1, 1000, storeOnly ? "R00" : "T00", storeOnly ? "台北門市" : "寬承總倉"],
      ["銷貨", "2026-08-20", "A1", "60天絲測試床包", 1, 1000, storeOnly ? "R00" : "T00", storeOnly ? "台北門市" : "寬承總倉"]
    ]), "工作表1");
    const master = makeMaster();
    if (tenPack) master.bySku.get("A1").name = "合成聯名 4.5x6.5尺兩用被套 純棉";
    const analysis = core.buildProcurementRecommendations({
      master, inventory: core.parseInventoryWorkbook(inventoryBook, XLSX), pendingReports: coveredByPending ? [makePending()] : [], consignment: makeConsignment(),
      salesReports: [core.parseSalesWorkbook(salesBook, XLSX)], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "month-start"
    });
    const row = analysis.rows.find((item) => item.sku === "A1");
    if (stock >= 2 || storeOnly) expect(row.standardRawPurchaseQty).toBe(0);
    if (storeOnly) expect(row.hqDailyQty).toBe(0);
    if (stock > 3 || coveredByPending || (storeOnly && stock === 3)) {
      expect(row).toMatchObject({ shopeeProtectionApplied: false, shopeeProtectionRawQty: 0, suggestedPurchaseQty: 0 });
      expect(analysis.suggestedRows.some((item) => item.sku === "A1")).toBe(false);
      return;
    }
    expect(row.shopeeProtectionRawQty).toBeCloseTo(3 + row.hqDailyQty * row.effectiveSupplierLeadDays - stock, 10);
    expect(row).toMatchObject({ shopeeProtectionApplied: true, recommendationSource: "蝦皮3件保護" });
    expect(row.suggestedPurchaseQty).toBeGreaterThan(0);
    if (tenPack) expect(row).toMatchObject({ shopeeProtectionRawQty: 2, packSize: 10, suggestedPurchaseQty: 10 });
    const output = core.buildRecommendationWorkbook(analysis, XLSX, { selectedSuppliers: ["普優瑪"] });
    const bytes = XLSX.write(output, { type: "array", bookType: "xlsx", cellStyles: true });
    const reopened = XLSX.read(bytes, { type: "array", cellStyles: true, cellDates: true });
    const sheet = reopened.Sheets["03B1_普優瑪_天絲"];
    const headers = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: "" })[0];
    expect(sheet[XLSX.utils.encode_cell({ r: 1, c: headers.indexOf("ERP品號") })].s.fgColor.rgb).toBe("FFF2CC");
    const review = core.reviewReturnedWorkbook(reopened, XLSX, { baselineBySku: new Map([[row.sku, row]]), exportedSkuSet: new Set([row.sku]) });
    expect(review.errors).toHaveLength(0);
    const expectedFinalQty = Math.min(row.suggestedPurchaseQty, row.consignmentCurrentQty);
    expect(review.rows.find((item) => item.sku === row.sku).finalQty).toBe(expectedFinalQty);
    const baselineJson = JSON.stringify(row);
    const erp = core.buildErpPurchaseWorkbook(review, XLSX, { approved: true });
    const erpRows = XLSX.utils.sheet_to_json(erp.Sheets["通用貨品數量"]).filter((item) => item["貨號"] === row.sku);
    expect(erpRows.reduce((sum, item) => sum + Number(item["數量"]), 0)).toBe(expectedFinalQty);
    expect(erpRows.reduce((sum, item) => sum + Number(item["數量"]) * Number(item["價格"]), 0)).toBe(expectedFinalQty * row.unitCost);
    expect(JSON.stringify(row)).toBe(baselineJson);
  });

  it("連假只延後保障期限，不改變日需求", () => {
    const source = {
      master: makeMaster(), inventory: makeInventory(), pendingReports: [], consignment: makeConsignment(), salesReports: [makeSales()],
      model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month"
    };
    const ordinary = core.buildProcurementRecommendations(source).rows.find((row) => row.sku === "A1");
    const holiday = core.buildProcurementRecommendations({
      ...source,
      storeInventoryRules: { workdayHolidays: ["2026-09-02"], calendarSource: "測試行事曆" }
    }).rows.find((row) => row.sku === "A1");
    expect(holiday.forecastDailyQty).toBe(ordinary.forecastDailyQty);
    expect(holiday.effectiveSupplierLeadDays).toBeGreaterThan(holiday.supplierLeadDays);
    expect(holiday.holidayProtectionDays).toBeGreaterThan(0);
    expect(holiday.targetCoverageDays).toBeGreaterThanOrEqual(ordinary.targetCoverageDays);
    expect(holiday.holidayProtectionRawQty).toBeCloseTo(Math.max(holiday.rawPurchaseQty - holiday.standardRawPurchaseQty, 0), 8);
  });

  it("現有庫存可支撐連假後到貨日時不重複增加連假需求", () => {
    const inventoryBook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(inventoryBook, XLSX.utils.aoa_to_sheet([
      ["店倉編號", "店倉名稱", "貨號", "品名", "實際庫存", "實際庫存成本額"],
      ["T00", "寬承總倉", "A1", "60天絲測試床包", 100, 50000]
    ]), "乾淨商品");
    const holiday = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: core.parseInventoryWorkbook(inventoryBook, XLSX), pendingReports: [], consignment: makeConsignment(),
      salesReports: [makeSales()], model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", checkpoint: "mid-month",
      storeInventoryRules: { workdayHolidays: ["2026-09-02"], calendarSource: "測試行事曆" }
    }).rows.find((row) => row.sku === "A1");
    expect(holiday.holidayProtectionDays).toBeGreaterThan(0);
    expect(holiday.standardRawPurchaseQty).toBe(0);
    expect(holiday.rawPurchaseQty).toBe(0);
    expect(holiday.holidayProtectionRawQty).toBe(0);
    expect(holiday.holidayProtectionAdditionalQty).toBe(0);
    expect(holiday.suggestedPurchaseQty).toBe(0);
  });

  it("大活動可用直接倍率增加保障期間需求，且不永久改寫日需求", () => {
    const source = {
      master: makeMaster(), inventory: makeInventory(), pendingReports: [], consignment: makeConsignment(), salesReports: [makeSales()],
      model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", analysisMonth: "2026-08", checkpoint: "mid-month"
    };
    const ordinary = core.buildProcurementRecommendations(source).rows.find((row) => row.sku === "A1");
    const activity = core.buildProcurementRecommendations({
      ...source,
      activityDemand: { enabled: true, name: "檔期測試", startDate: "2026-08-29", endDate: "2026-08-31", scope: "all", method: "multiplier", multiplier: 2 }
    });
    const row = activity.rows.find((item) => item.sku === "A1");
    expect(row.forecastDailyQty).toBe(ordinary.forecastDailyQty);
    expect(row.activityDemandApplied).toBe(true);
    expect(row.activityDemandCoverageDays).toBe(3);
    expect(row.activityDemandMultiplier).toBe(2);
    expect(row.activityDemandAdditionalRawQty).toBeGreaterThan(0);
    expect(activity.appliedRules.activityDemand).toMatchObject({ enabled: true, method: "multiplier", methodLabel: "需求加乘倍數" });
  });

  it("大活動目標營業額會依本月通路營收換算倍率", () => {
    const analysis = core.buildProcurementRecommendations({
      master: makeMaster(), inventory: makeInventory(), pendingReports: [], consignment: makeConsignment(), salesReports: [makeSales()],
      model: makeForecastModel(), blacklist: [], asOfDate: "2026-08-28", analysisMonth: "2026-08", checkpoint: "mid-month",
      revenueChannels: [{ company: "寬承", name: "官網", amount: 310000 }],
      activityDemand: { enabled: true, name: "營收檔期", startDate: "2026-08-29", endDate: "2026-08-31", scope: "all", method: "revenue", targetRevenue: 60000 }
    });
    expect(analysis.appliedRules.activityDemand).toMatchObject({ enabled: true, method: "revenue", methodLabel: "活動營業額換算", baselineRevenue: 30000, multiplier: 2 });
    expect(analysis.totals.activityDemandAdditionalRawQty).toBeGreaterThan(0);
  });

  it("大活動需求卡片完整驗收到報表、回匯、ERP與輸出守恆", () => {
    const master = makeMaster();
    master.bySku.set("A1", { ...master.bySku.get("A1"), supplier: "上林", unitCost: 500, moq: 1 });
    const source = {
      master,
      inventory: makeInventory(),
      pendingReports: [],
      consignment: { records: [], exceptions: [], confirmedExclusions: [] },
      salesReports: [makeSales()],
      model: makeForecastModel(),
      blacklist: [],
      asOfDate: "2026-08-28",
      analysisMonth: "2026-08",
      checkpoint: "mid-month",
      supplierRules: core.SUPPLIER_RULES,
      revenueChannels: [{ company: "寬承", name: "官網", amount: 310000 }]
    };
    const ordinary = core.buildProcurementRecommendations(source);
    const disabled = core.buildProcurementRecommendations({
      ...source,
      activityDemand: { enabled: false, name: "不應套用", startDate: "2026-08-29", endDate: "2026-08-31", method: "multiplier", multiplier: 3 }
    });
    const ordinaryRow = ordinary.rows.find((row) => row.sku === "A1");
    const disabledRow = disabled.rows.find((row) => row.sku === "A1");
    expect(disabled.appliedRules.activityDemand).toEqual({ enabled: false });
    expect(disabledRow).toMatchObject({
      forecastDailyQty: ordinaryRow.forecastDailyQty,
      suggestedPurchaseQty: ordinaryRow.suggestedPurchaseQty,
      suggestedPurchaseAmount: ordinaryRow.suggestedPurchaseAmount,
      activityDemandApplied: false,
      activityDemandAdditionalSuggestedQty: 0
    });

    const multiplierAnalysis = core.buildProcurementRecommendations({
      ...source,
      activityDemand: {
        enabled: true, name: "雙11倍率驗收", startDate: "2026-08-29", endDate: "2026-08-31",
        scope: "supplier-shanglin", method: "multiplier", multiplier: 2
      }
    });
    const revenueAnalysis = core.buildProcurementRecommendations({
      ...source,
      activityDemand: {
        enabled: true, name: "雙11營收驗收", startDate: "2026-08-29", endDate: "2026-08-31",
        scope: "supplier-shanglin", method: "revenue", targetRevenue: 60000
      }
    });
    const multiplierRow = multiplierAnalysis.rows.find((row) => row.sku === "A1");
    const revenueRow = revenueAnalysis.rows.find((row) => row.sku === "A1");
    expect(multiplierAnalysis.appliedRules.activityDemand).toMatchObject({
      enabled: true, method: "multiplier", multiplier: 2, scope: "supplier-shanglin"
    });
    expect(revenueAnalysis.appliedRules.activityDemand).toMatchObject({
      enabled: true, method: "revenue", targetRevenue: 60000, baselineRevenue: 30000, multiplier: 2, scope: "supplier-shanglin"
    });
    expect(multiplierRow.forecastDailyQty).toBe(ordinaryRow.forecastDailyQty);
    expect(revenueRow.forecastDailyQty).toBe(ordinaryRow.forecastDailyQty);
    expect(multiplierRow).toMatchObject({
      activityDemandApplied: true,
      activityDemandCoverageDays: 3,
      activityDemandMultiplier: 2
    });
    expect(multiplierRow.activityDemandAdditionalRawQty).toBeGreaterThan(0);
    expect(ordinaryRow.suggestedPurchaseQty).toBe(29);
    expect(multiplierRow.activityDemandAdditionalSuggestedQty).toBe(3);
    expect(multiplierRow.suggestedPurchaseQty).toBe(32);
    expect(multiplierRow.suggestedPurchaseAmount).toBe(16000);
    expect(multiplierRow.suggestedPurchaseQty).toBe(revenueRow.suggestedPurchaseQty);
    expect(multiplierRow.activityDemandAdditionalSuggestedQty).toBe(revenueRow.activityDemandAdditionalSuggestedQty);
    expect(multiplierAnalysis.totals.activityDemandAdditionalAmount).toBe(
      multiplierAnalysis.totals.activityDemandAdditionalSuggestedQty * multiplierRow.unitCost
    );

    const outOfScope = core.buildProcurementRecommendations({
      ...source,
      activityDemand: {
        enabled: true, name: "僅力榮", startDate: "2026-08-29", endDate: "2026-08-31",
        scope: "supplier-lirong", method: "multiplier", multiplier: 2
      }
    }).rows.find((row) => row.sku === "A1");
    expect(outOfScope).toMatchObject({
      activityDemandApplied: false,
      activityDemandAdditionalSuggestedQty: 0,
      suggestedPurchaseQty: ordinaryRow.suggestedPurchaseQty
    });

    const belowOneMultiplier = core.buildProcurementRecommendations({
      ...source,
      activityDemand: {
        enabled: true, name: "倍率低於一", startDate: "2026-08-29", endDate: "2026-08-31",
        scope: "supplier-shanglin", method: "multiplier", multiplier: 0.8
      }
    });
    const belowOneRevenue = core.buildProcurementRecommendations({
      ...source,
      activityDemand: {
        enabled: true, name: "營收倍率低於一", startDate: "2026-08-29", endDate: "2026-08-31",
        scope: "supplier-shanglin", method: "revenue", targetRevenue: 15000
      }
    });
    expect(belowOneMultiplier.appliedRules.activityDemand).toMatchObject({ enabled: true, multiplier: 1 });
    expect(belowOneRevenue.appliedRules.activityDemand).toMatchObject({ enabled: true, baselineRevenue: 30000, multiplier: 1 });
    expect(belowOneMultiplier.rows.find((row) => row.sku === "A1")).toMatchObject({
      activityDemandApplied: false,
      activityDemandAdditionalSuggestedQty: 0,
      suggestedPurchaseQty: ordinaryRow.suggestedPurchaseQty
    });
    expect(belowOneRevenue.rows.find((row) => row.sku === "A1")).toMatchObject({
      activityDemandApplied: false,
      activityDemandAdditionalSuggestedQty: 0,
      suggestedPurchaseQty: ordinaryRow.suggestedPurchaseQty
    });

    expect(() => core.buildProcurementRecommendations({
      ...source,
      activityDemand: { enabled: true, name: "", startDate: "2026-08-29", endDate: "2026-08-31", method: "multiplier", multiplier: 2 }
    })).toThrow("尚未填寫活動名稱");
    expect(() => core.buildProcurementRecommendations({
      ...source,
      activityDemand: { enabled: true, name: "跨月", startDate: "2026-08-31", endDate: "2026-09-01", method: "multiplier", multiplier: 2 }
    })).toThrow("跨月活動請依月份分開設定");
    expect(() => core.buildProcurementRecommendations({
      ...source,
      activityDemand: { enabled: true, name: "倍率過高", startDate: "2026-08-29", endDate: "2026-08-31", method: "multiplier", multiplier: 3.1 }
    })).toThrow("須介於1.0至3.0倍");
    expect(() => core.buildProcurementRecommendations({
      ...source,
      revenueChannels: [],
      activityDemand: { enabled: true, name: "缺營收基準", startDate: "2026-08-29", endDate: "2026-08-31", method: "revenue", targetRevenue: 60000 }
    })).toThrow("本月通路營收尚未完整設定");

    const workbook = core.buildRecommendationWorkbook(multiplierAnalysis, XLSX, { selectedSuppliers: ["上林"] });
    const summaryRows = XLSX.utils.sheet_to_json(workbook.Sheets["01_採購摘要"], { header: 1, defval: "" });
    expect(summaryRows.some((row) => row[0] === "大活動需求設定" && row[1] === "雙11倍率驗收・需求加乘倍數・2倍")).toBe(true);
    expect(summaryRows.some((row) => row[0] === "大活動適用期間／範圍" && row[1] === "2026-08-29～2026-08-31・上林")).toBe(true);
    const purchaseRows = XLSX.utils.sheet_to_json(workbook.Sheets["03C_上林採購"], { defval: "" });
    expect(purchaseRows).toHaveLength(1);
    expect(purchaseRows[0]).toMatchObject({
      "ERP品號": "A1",
      "大活動名稱": "雙11倍率驗收",
      "大活動估算方式": "需求加乘倍數",
      "大活動需求倍率": 2,
      "大活動涵蓋天數": 3,
      "大活動增加建議量": multiplierRow.activityDemandAdditionalSuggestedQty,
      "建議採購量": multiplierRow.suggestedPurchaseQty
    });
    const review = core.reviewReturnedWorkbook(workbook, XLSX, {
      asOfDate: "2026-08-28",
      orderDate: "2026-08-28",
      supplierRules: core.SUPPLIER_RULES,
      baselineBySku: new Map([[multiplierRow.sku, multiplierRow]]),
      allowedSkuSet: new Set([multiplierRow.sku])
    });
    expect(review.errors).toHaveLength(0);
    expect(review.rows[0]).toMatchObject({
      sku: "A1",
      suggestedQty: multiplierRow.suggestedPurchaseQty,
      finalQty: multiplierRow.suggestedPurchaseQty,
      approvedAmount: multiplierRow.suggestedPurchaseQty * multiplierRow.unitCost
    });
    const erp = core.buildErpPurchaseWorkbook(review, XLSX, { approved: true, batchId: "PP-ACTIVITY-E2E" });
    const erpRows = XLSX.utils.sheet_to_json(erp.Sheets["通用貨品數量"], { header: 1, defval: "" }).slice(1);
    expect(erpRows).toHaveLength(review.rows.filter((row) => row.finalQty > 0).length);
    expect(erpRows.reduce((sum, row) => sum + Number(row[4] || 0), 0)).toBe(review.rows.reduce((sum, row) => sum + row.finalQty, 0));
    expect(erpRows.reduce((sum, row) => sum + Number(row[4] || 0) * Number(row[5] || 0), 0)).toBe(review.totals.approvedAmount);
  });
});

describe("採購規劃前台與入口", () => {
  it("首頁提供工具入口，工具頁保留麵包屑、返回與本機處理說明", () => {
    const homeHtml = readFileSync("../index.html", "utf8");
    const toolHtml = readFileSync("../procurement-planning/index.html", "utf8");
    const headers = readFileSync("../_headers", "utf8");
    const procurementVersion = JSON.parse(readFileSync("../procurement-planning/version.json", "utf8")).version;
    expect(homeHtml).toContain(`href="/procurement-planning/?deploy=${procurementVersion}"`);
    expect(homeHtml).toContain("庫存採購規劃");
    expect(toolHtml).toContain("公司工具首頁");
    expect(toolHtml).toContain("← 返回公司工具首頁");
    expect(toolHtml).toContain("原始Excel不上傳");
    expect(toolHtml).toContain("工廠寄倉可拉貨量不在這個扣除公式中");
    expect(toolHtml).toContain("目標覆蓋＝供應商檢視期＋到貨交期＋分級安全緩衝");
    const toolAppSource = readFileSync("../procurement-planning/app.js", "utf8");
    expect(toolAppSource).toContain("nodim: true");
    const styleScriptIndex = toolHtml.indexOf('src="assets/xlsx-js-style.bundle.js"');
    const styleRuntimeIndex = toolHtml.indexOf('src="xlsx-style-runtime.js');
    const readerScriptIndex = toolHtml.indexOf('src="../inventory/assets/xlsx.full.min.js"');
    expect(styleScriptIndex).toBeGreaterThan(-1);
    expect(styleRuntimeIndex).toBeGreaterThan(styleScriptIndex);
    expect(readerScriptIndex).toBeGreaterThan(styleRuntimeIndex);
    expect(toolAppSource).toContain("const outputXlsx = globalThis.ProcurementXlsxWriter || globalThis.XLSX");
    expect(toolAppSource).toContain("const workbook = core.buildRecommendationWorkbook(state.analysis, outputXlsx");
    expect(toolAppSource).toContain("appendWorkflowSnapshotSheet(workbook");
    expect(toolAppSource).toContain("XLSX.writeFile(core.buildErpPurchaseWorkbook(state.review, XLSX");
    expect(toolAppSource).toContain("if (state.firstReview.errors.length) renderWorkflowErrors");
    expect(toolHtml).toContain('id="workflow-errors"');
    expect(toolHtml).toContain("公司 Google 授權");
    expect(toolHtml).toContain("正式核准並寄送摘要");
    expect(toolHtml).toContain("回匯有異動的覆核表");
    expect(toolHtml).toContain("全部沿用並送出待核准");
    expect(toolHtml).toContain("重送摘要郵件");
    expect(toolHtml).toContain("儲存本月額度");
    expect(toolHtml).toContain("整月額度與已釋放額度分開呈現");
    expect(toolHtml).toContain("寬承預估認列營收");
    expect(toolHtml).toContain("寬承＋寬沐終端通路預估營收");
    expect(toolHtml).toContain('id="auto-source-progress"');
    expect(toolHtml.match(/data-source-progress=/g)).toHaveLength(4);
    expect(toolHtml).toContain("普優瑪寄庫表</h3><span class=\"source-badge recommended\">自動取得・可警示降級");
    expect(toolHtml).toContain("力榮寄庫表</h3><span class=\"source-badge recommended\">自動取得・可自動校正");
    expect(toolHtml).toContain('class="source-group automatic-source-group"');
    expect(toolHtml).toContain('class="source-group manual-source-group"');
    expect(toolHtml).toContain('id="automatic-source-title">自動取得資料');
    expect(toolHtml).toContain('id="manual-source-title">本次必要匯入');
    expect(toolHtml.indexOf('data-source="master"')).toBeLessThan(toolHtml.indexOf('data-source="marketing"'));
    expect(toolHtml.indexOf('data-source="marketing"')).toBeLessThan(toolHtml.indexOf('data-source="consignment"'));
    expect(toolHtml.indexOf('data-source="consignment"')).toBeLessThan(toolHtml.indexOf('data-source="lirong-consignment"'));
    expect(toolHtml.indexOf('data-source="lirong-consignment"')).toBeLessThan(toolHtml.indexOf('data-source="model"'));
    expect(toolHtml.indexOf('data-source="model"')).toBeLessThan(toolHtml.indexOf('data-source="inventory"'));
    expect(toolHtml.indexOf('data-source="inventory"')).toBeLessThan(toolHtml.indexOf('data-source="pending"'));
    expect(toolHtml.indexOf('data-source="pending"')).toBeLessThan(toolHtml.indexOf('data-source="sales"'));
    expect(toolHtml.match(/class="source-file-link"/g)).toHaveLength(5);
    expect(toolHtml.match(/target="_blank" rel="noopener noreferrer"/g)).toHaveLength(5);
    expect(toolHtml).toContain("開啟商品主檔資料夾");
    expect(toolHtml).toContain("開啟整體行銷策略");
    expect(toolHtml).toContain("查看普優瑪寄庫表");
    expect(toolHtml).toContain("查看力榮寄庫表");
    expect(toolHtml).toContain("查看正式季節模型資料夾");
    expect(toolHtml).toContain("drive.google.com/drive/folders/1wzVoxLUXb9CEJK-cWrH8AMPxO5NVpTeC");
    expect(toolHtml).toContain("docs.google.com/spreadsheets/d/1l-3gd0gmx-nX6Je5XeWBRxZ1bFzZeGY0");
    expect(toolHtml).toContain("docs.google.com/spreadsheets/d/1MPG0mSYQZ_ITp79eTHZ71z3ra9pq6pNhmHLlWDS0Ec4");
    expect(toolHtml).toContain("docs.google.com/spreadsheets/d/1uEc8DBg50lB4uqM8UrTYYEuZz8blPLJgP8JCm1IUzWI");
    expect(toolHtml).toContain("drive.google.com/drive/folders/1ZUG_f_wNSyOOhtECYzCYSXj6DLRiHyo3");
    expect(toolHtml).toContain("https://sheets.googleapis.com");
    expect(headers).toMatch(/\/procurement-planning\/index\.html[\s\S]*connect-src[^\n]*https:\/\/sheets\.googleapis\.com/);
    expect(headers).toMatch(/\/procurement-planning\/index\.html[\s\S]*connect-src[^\n]*https:\/\/gmail\.googleapis\.com/);
    expect(headers).toMatch(/\/procurement-planning\/index\.html[\s\S]*worker-src 'self'/);
    expect(headers).not.toMatch(/\/procurement-planning\/index\.html[\s\S]*worker-src 'none'/);
    expect(toolHtml).not.toContain('id="blacklist-input"');
    expect(toolHtml).not.toContain("人工控制");
    expect(toolHtml).toContain('id="model-badge"');
    expect(toolHtml).toContain("每6個月到期才重跑近三年歷史銷售");
    expect(toolHtml).toContain('id="model-refresh-button"');
    expect(toolHtml).toContain('id="model-approve-button"');
    expect(toolHtml).toContain('worker-src \'self\'');
    expect(toolHtml).toContain("規則管理");
    expect(toolHtml.indexOf('id="budget-title"')).toBeLessThan(toolHtml.indexOf('id="source-title"'));
    expect(toolHtml.indexOf('id="source-title"')).toBeLessThan(toolHtml.indexOf('id="workflow-title"'));
    expect(toolHtml).toContain('id="budget-details"');
    expect(toolHtml).toContain('id="supplier-filter-list"');
    expect(toolHtml).toContain('rules-admin/?deploy=20261214-transfer-occupied-documents-r1#supplier-display');
    expect(toolHtml).toContain("管理顯示供應商");
    expect(toolHtml).toContain("勾選後下載本批報表");
    expect(toolHtml).toContain("分批審核與開單");
    expect(toolHtml).toContain('id="work-unit-selection-status"');
    expect(toolHtml.indexOf('id="work-unit-list"')).toBeLessThan(toolHtml.indexOf('id="download-button"'));
    expect(toolHtml).toContain("春節加量");
    expect(toolHtml).toContain('id="workflow-step-download"');
    expect(toolHtml).toContain('id="review-file-label" class="file-button is-disabled"');
    expect(toolHtml).toContain('id="reason-batch-panel"');
    expect(toolHtml).toContain('id="reason-apply-selected"');
    expect(toolHtml).toContain('../cost-analysis/assets/jszip.min.js');
    expect(toolHtml).toContain(`style.css?v=${procurementVersion}`);
    expect(toolHtml).toContain(`core.js?v=${procurementVersion}`);
    expect(toolHtml).toContain(`google-sources.js?v=${procurementVersion}`);
    expect(toolHtml).toContain(`app.js?v=${procurementVersion}`);
    expect(toolHtml).toContain('id="version-warning"');
    expect(toolHtml).toContain('id="reload-latest-button"');
    expect(toolAppSource).toContain('version.json?check=');
    expect(toolAppSource).toContain('runtimeOutdated');
    expect(readFileSync("../procurement-planning/version.json", "utf8")).toContain(procurementVersion);
    expect(toolAppSource).toContain("未另填正數時，自動釋放整月額度50%");
    expect(toolHtml).toContain('id="google-auth-priority"');
    expect(toolHtml).toContain('id="google-auth-status"');
    expect(toolHtml.indexOf('id="google-connect-button"')).toBeLessThan(toolHtml.indexOf('id="source-title"'));
    expect(toolAppSource).toContain("renderGoogleAuthorizationStatus");
    expect(toolAppSource).toContain("notification_status");
    expect(toolAppSource).toContain("摘要重送失敗");
    expect(toolAppSource).toContain("clearAuthorization");
    expect(toolAppSource).toContain("notification_last_attempt_at");
    expect(headers).toMatch(/\/procurement-planning\/[\s\S]*Cache-Control: no-store, max-age=0/);
    expect(headers).toMatch(/\/procurement-planning\/version\.json[\s\S]*Cache-Control: no-store, max-age=0/);
    expect(readFileSync("../procurement-planning/inventory-reader-worker.js", "utf8")).toContain('dense: true');
    expect(readFileSync("../procurement-planning/inventory-reader-worker.js", "utf8")).toContain("STREAM_THRESHOLD_BYTES");
    expect(readFileSync("../procurement-planning/inventory-stream-reader.js", "utf8")).toContain('DecompressionStream("deflate-raw")');
    expect(toolHtml).toContain("新品首批採購");
    expect(toolHtml).toContain('id="new-product-template-download"');
    expect(toolHtml).toContain('download="新品首批採購_匯入空白範本.xlsx"');
    expect(existsSync("../procurement-planning/assets/new-product-initial-purchase-template.xlsx")).toBe(true);
    expect(toolHtml).toContain("臨時追加採購");
    expect(toolHtml).toContain('class="workflow-choice-card"');
    expect(toolHtml).toContain('class="workflow-choice-card workflow-choice-card-direct"');
    expect(toolHtml).toContain("可直接執行，不需重跑建議");
    expect(toolHtml).toContain('id="temporary-addition-template-download"');
    expect(toolHtml).toContain('download="臨時追加採購_匯入空白範本.xlsx"');
    expect(existsSync("../procurement-planning/assets/temporary-additional-purchase-template.xlsx")).toBe(true);
    const temporaryTemplate = XLSX.read(readFileSync("../procurement-planning/assets/temporary-additional-purchase-template.xlsx"), { type: "buffer" });
    const temporaryTemplateRows = XLSX.utils.sheet_to_json(temporaryTemplate.Sheets["臨時追加名單"], { header: 1, defval: "" });
    expect(temporaryTemplateRows[3]).toEqual(["ERP品號", "採購數量"]);
    expect(toolHtml).toContain("補登已採購單");
    expect(toolHtml).toContain("補登已建立ERP採購單可直接執行");
    expect(toolHtml).toContain('id="active-ledger-rows"');
    const toolApp = readFileSync("../procurement-planning/app.js", "utf8");
    const procurementWorker = readFileSync("worker/src/procurement.ts", "utf8");
    expect(procurementWorker).toContain("notification_sent_at");
    expect(procurementWorker).toContain("notification_error_summary");
    expect(procurementWorker).toContain('const fail = async (stage: string, message: string, status: number)');
    expect(procurementWorker).toContain('return fail("Google授權檢查"');
    expect(procurementWorker).toContain('return fail("Gmail寄送"');
    expect(procurementWorker).toContain("n.recipient notification_recipient");
    expect(toolApp).toContain("/api/procurement/month-plan");
    expect(toolApp).toContain("/api/procurement/cost-snapshot");
    expect(toolHtml).toContain('id="cost-snapshot-status"');
    expect(toolHtml).toContain("SA、OA、SB、OB開頭品號及品名標示8×7尺的商品排除一般採購與寄庫");
    expect(toolHtml).toContain("20260930-month-end-r1");
    expect(toolHtml).toContain('id="month-end-panel"');
    expect(toolApp).toContain("執行月底結算驗證");
    expect(toolApp).toContain("sendMonthEndReport");
    expect(toolApp).toContain("state.postedOrderFiles.length && state.config?.permissions?.canApprove");
    expect(toolApp).toContain("state.parsedSources?.master");
    expect(toolApp).toContain("可直接檢查並補登，不必先產生採購建議");
    expect(toolApp).toContain("操作環節：自動取得最新資料");
    expect(toolApp).toContain("失敗區塊：");
    expect(toolApp).toContain("失敗階段：");
    expect(toolApp).toContain("處理結果：");
    expect(toolApp).toContain("建議處理：");
    expect(toolHtml).toContain("採購批次續作與多人協作");
    expect(toolHtml).toContain('id="shared-draft-list"');
    expect(toolHtml).toContain("發布協作草稿");
    expect(toolApp).toContain("function renderResumeDrafts()");
    expect(toolApp).toContain("function renderSharedDrafts()");
    expect(toolApp).toContain("setFileInputEnabled(elements.reviewFile, elements.reviewFileLabel, true)");
    expect(toolApp).toContain("重新回匯會取代本批尚未送出的覆核結果");
    expect(toolApp).toContain("listManualReasonCandidates");
    expect(toolApp).toContain("applyReasonToSelected");
    expect(toolApp).toContain("/api/procurement/collaboration-drafts");
    expect(procurementWorker).toContain('/api/procurement/cost-snapshot');
    expect(procurementWorker).toContain('/api/procurement/collaboration-drafts');
    expect(toolApp).toContain("canManageCollaborationDrafts");
    expect(procurementWorker).toContain('canManageCollaborationDrafts: role === "admin" || role === "approver"');
    expect(procurementWorker).toContain('canManageBudget: role === "admin" || role === "approver"');
    expect(procurementWorker).toContain('async function saveMonthPlan(request: Request, env: ProcurementEnv): Promise<Response> {');
    expect(procurementWorker).toMatch(/async function saveMonthPlan[\s\S]*?const \{ email: actor \} = await verifyApprover\(request, env\);/);
    expect(toolApp).toContain("採購核准者或最高權限可儲存為公司共用月份快照");
    expect(toolApp).toContain("element.disabled = !canManageBudget");
    expect(toolHtml).toContain('id="forecast-revenue" type="number" min="0" step="1" value="0" disabled');
    expect(procurementWorker).not.toContain('只有最高權限可以移出公司共用協作草稿');
    expect(toolHtml).toContain("最新公司共用母批次");
    expect(toolApp).toContain("本月份保留母批次・接續／查閱");
    expect(toolApp).toContain("舊版母批次・已被新版取代");
    expect(toolApp).toContain("已改為開啟原批次，未重複建立");
    expect(toolApp).toContain("已停止建立：目前開啟的是舊版母批次");
    expect(toolApp).toContain("同月份另一個母批次已有");
    expect(toolApp).toContain("母批次尚未確認共用，其他同仁暫時讀不到");
    expect(toolApp).toContain("await ensureSubmissionSharedSource()");
    expect(toolApp).toContain("資料截止");
    expect(toolHtml).toContain(`app.js?v=${procurementVersion}`);
    expect(toolHtml).toContain('id="activity-demand-card"');
    expect(toolHtml).toContain("大活動備貨調整");
    expect(toolHtml).toContain("activity-monthly-targets");
    expect(toolHtml).not.toContain('id="activity-multiplier"');
    expect(toolHtml).not.toContain('name="activity-method"');
    expect(toolAppSource).toContain('method: "monthly-target"');
    expect(toolAppSource).toContain("loadActivityHistory");
    expect(toolApp).toContain("function detachChildSharedIdentity");
    expect(toolApp).toContain("state.sharedDraftId = \"\"; state.sharedDraftRevision = 0;");
    expect(toolApp).toContain("function repairOverwrittenParentDraft");
    expect(toolApp).toContain("已保留原子批次並恢復公司共用母批次");
    expect(toolApp).toContain("移出協作區");
    expect(toolApp).toContain('{ method: "DELETE"');
    expect(procurementWorker).toContain("removed_at IS NULL");
    expect(procurementWorker).toContain('request.method === "DELETE"');
    expect(toolHtml).toContain('id="store-shortage-select-all"');
    expect(toolHtml).toContain('data-shortage-bulk-mode="merge_next"');
    expect(toolHtml).toContain('data-shortage-bulk-close="cancelled"');
    expect(toolHtml.indexOf('id="special-workflows-title"')).toBeLessThan(toolHtml.indexOf('id="store-shortage-card"'));
    expect(toolApp).toContain("async function batchDecideStoreShortages(button)");
    const collaborationMigration = readFileSync("worker/migrations/0022_procurement_collaboration_drafts.sql", "utf8");
    expect(collaborationMigration).toContain("CREATE TABLE procurement_collaboration_drafts");
    expect(collaborationMigration).not.toMatch(/file_name|excel|raw_rows/i);
    const collaborationRemovalMigration = readFileSync("worker/migrations/0026_procurement_collaboration_draft_soft_remove.sql", "utf8");
    expect(collaborationRemovalMigration).toContain("ADD COLUMN removed_at");
    expect(collaborationRemovalMigration).toContain("ADD COLUMN removed_by");
    expect(collaborationRemovalMigration).not.toMatch(/DELETE FROM|DROP TABLE/i);
    const costSnapshotMigration = readFileSync("worker/migrations/0021_procurement_cost_snapshots.sql", "utf8");
    expect(costSnapshotMigration).toContain("CREATE TABLE procurement_cost_snapshots");
    expect(costSnapshotMigration).toContain("source_hashes");
    expect(costSnapshotMigration).not.toMatch(/file_name|excel|raw_rows/i);
    const historyMigration = readFileSync("worker/migrations/0038_procurement_history_receipts.sql", "utf8");
    expect(historyMigration).toContain("CREATE TABLE procurement_receipt_events");
    expect(historyMigration).toContain("CREATE TABLE procurement_commitment_events");
    expect(historyMigration).toContain("CREATE TABLE procurement_payment_events");
    expect(historyMigration).toContain("CREATE TABLE procurement_month_plan_history");
    expect(procurementWorker).toContain('/api/procurement/history');
    expect(procurementWorker).toContain('fingerprintReceipt');
    expect(toolHtml).toContain('id="history-mode-banner"');
    expect(toolHtml).toContain("該時點採購單");
    expect(toolHtml).toContain("其他時點仍未結案");
    expect(toolHtml).not.toContain('<details id="history-panel" class="history-panel" open>');
    expect(toolApp).toContain('function applyHistoryMode()');
    expect(toolApp).toContain('ERP：待填ERP');
    expect(toolApp).toContain('ERP：不適用（已撤銷）');
    expect(toolApp).toContain('!currentBatchIds.has(row.id)');
    expect(procurementWorker).toContain('assigned_checkpoint');
    expect(procurementWorker).toContain('procurement_batch_erp_documents');
    expect(procurementWorker).toContain("SELECT ?, 'neutral', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE");
    expect(procurementWorker).not.toContain("VALUES (?, 'neutral', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(analysis_month)");
    expect(toolApp).toContain('setAutomaticSourceBusy(true, "正在取得 4 項最新資料…")');
    expect(toolApp).toContain('completed ? "重新取得最新資料" : "重試取得最新資料"');
    expect(toolApp).toMatch(/async function downloadRecommendation\(\)[\s\S]*state\.selectedWorkUnitIds = new Set\(\);[\s\S]*persistWorkflowDraft\("downloaded"\)/);
    expect(toolApp).toContain("state.selectedWorkUnitIds = new Set();\n    const restoredSuppliers");
    expect(toolApp).toContain("forecastRevenue: Number(elements.forecastRevenue.value || 0)");
    expect(toolHtml).toContain("新增營收預估通路");
    expect(toolHtml).toContain("空白表示尚未填寫，沒有營收請明確填0");
    expect(toolApp).toContain("REVENUE_CHANNEL_OPTIONS");
    expect(toolApp).toContain('"其它－自行填寫"');
    expect(toolApp).toContain("previousMonthValue");
    expect(toolApp).toContain("本月預估營收金額均留白");
    expect(toolApp).toContain("amount: null");
    expect(toolApp).toContain('amount.placeholder = "待填寫"');
    expect(toolApp).toContain("formatIntegerAmount");
    expect(toolApp).toContain("沒有營收也要明確填0");
    expect(toolApp).toContain('refreshMonths: 6');
    expect(toolApp).toContain('indexedDB.open(MODEL_CACHE.database, 1)');
    expect(toolApp).toContain('elements.month.value >= refreshMonth');
    expect(toolApp).toContain("selectedSuppliers: new Set()");
    expect(toolApp).toContain("selectedPaymentSummary");
    expect(toolApp).toContain("下載後才會開放第一次人工回匯");
    expect(toolApp).toContain("大型檔案預檢未通過");
    expect(toolApp).toContain("/api/procurement/manual-orders");
    expect(toolApp).toContain("補回舊版逐品項基準");
    expect(toolApp).toContain("本次採購建議仍正常完成");
    expect(toolApp).not.toContain('if (missing.length) throw new Error(`ERP差異比對缺少原核准逐品項基準');
    expect(procurementWorker).toContain("baselineBackfilled: true");
    expect(procurementWorker).toContain("ERP採購單${erpReference}既有台帳總額");
    expect(procurementWorker).toContain("INSERT OR IGNORE INTO procurement_batch_items");
    const specialMigration = readFileSync("worker/migrations/0007_special_procurement_workflows.sql", "utf8");
    expect(specialMigration).toContain("workflow_type");
    expect(specialMigration).toContain("erp_reference");
    expect(specialMigration).toContain("UNIQUE INDEX");
    const toolCss = readFileSync("../procurement-planning/style.css", "utf8");
    expect(toolCss).toContain("@media (max-width: 620px)");
    expect(toolCss).toMatch(/\.procurement-period,[\s\S]*\.budget-grid,[\s\S]*\.procurement-summary,[\s\S]*\.budget-summary \{ grid-template-columns: 1fr; \}/);
    expect(toolCss).toMatch(/@media \(max-width: 620px\)[\s\S]*\.budget-grid \.budget-source-field \{ grid-column: auto; \}/);
    expect(toolCss).toContain(".workflow-grid .file-button.is-disabled");
    expect(toolCss).toContain(".supplier-filter-list");
    const rulesAdminHtml = readFileSync("../procurement-planning/rules-admin/index.html", "utf8");
    const rulesAdminApp = readFileSync("../procurement-planning/rules-admin/admin.js", "utf8");
    expect(rulesAdminHtml).toContain('id="blacklist-input"');
    expect(rulesAdminHtml).toContain("排除採購商品黑名單");
    expect(rulesAdminHtml).toContain('id="featured-supplier-list"');
    expect(rulesAdminHtml).toContain("未列入、新增後尚未列入或由資料臨時辨識到的供應商");
    expect(rulesAdminHtml).toContain('id="spring-festival-extra-days"');
    expect(rulesAdminHtml).toContain("新規則不固定加53天");
    expect(rulesAdminHtml).toContain('id="spring-festival-last-arrival"');
    expect(rulesAdminHtml).toContain("系列／款式及規格");
    expect(rulesAdminHtml).not.toContain("品名比對（以 | 分隔且皆須命中）");
    expect(rulesAdminApp).toContain("featuredSuppliers");
    expect(rulesAdminApp).toContain("springFestival");
    expect(rulesAdminApp).toContain("scopedUnitProducts");
    expect(rulesAdminApp).toContain("sizeOption");
    const supplierMigration = readFileSync("worker/migrations/0009_restore_supplier_review_periods.sql", "utf8");
    expect(supplierMigration).toContain("featuredSuppliers");
    expect(supplierMigration).toContain('["普優瑪寢具有限公司","力榮","上林","潤泰羽絨","泰能脊康"]');
    const springFestivalMigration = readFileSync("worker/migrations/0010_foreign_supplier_spring_festival.sql", "utf8");
    expect(springFestivalMigration).toContain('"extraDays":53');
    const structuredUnitsMigration = readFileSync("worker/migrations/0031_structured_purchase_unit_rules.sql", "utf8");
    expect(structuredUnitsMigration).toContain('"supplier":"力榮","conditionMode":"structured","productCategory":"床包","sizeOption":"5尺"');
    expect(structuredUnitsMigration).toContain('"supplier":"力榮","conditionMode":"structured","productCategory":"其它品項","sizeOption":"全部規格"');
  });

  it("9月歷史接續資料固定為可追溯月份快照且不補寄舊通知", () => {
    const migration = readFileSync("worker/migrations/0003_procurement_month_plan_and_history.sql", "utf8");
    expect(migration).toContain("5936068.44");
    expect(migration).toContain("2659538.30");
    expect(migration).toContain("1329769.15");
    expect(migration).toContain("166750.60");
    expect(migration).toContain("84040");
    expect(migration).toContain("259110");
    expect(migration).toContain("123380");
    expect(migration).toContain("歷史匯入不建立通知工作");
    expect(migration).not.toContain("INSERT INTO procurement_notifications");
    const scopeCorrection = readFileSync("worker/migrations/0005_correct_revenue_scope.sql", "utf8");
    expect(scopeCorrection).toContain("forecast_revenue = 5936068.44");
    expect(scopeCorrection).toContain("終端通路預估7,100,102元只作營運參考");
    const oneTimeExclusions = readFileSync("worker/migrations/0006_exclude_confirmed_one_time_oem.sql", "utf8");
    expect(oneTimeExclusions).toContain("A068-PPB2-4875-00090");
    expect(oneTimeExclusions).toContain("A068-PCC1-1016-00091");
    expect(oneTimeExclusions).toContain("A068-PPF1-3030-00091");
    expect(oneTimeExclusions).toContain("一次性代工");
    const serviceExclusions = readFileSync("worker/migrations/0008_exclude_shipping_service_skus.sql", "utf8");
    ["C41723", "Z00999", "ZS1000", "ZS1005", "ZZ900"].forEach((sku) => expect(serviceExclusions).toContain(sku));
    expect(serviceExclusions).toContain("運費／配送服務");
  });

  it("依門市歸屬拆分寬承成本、寬沐B3與公司間計價", () => {
    const summary = core.summarizeCompanyCostFlows({
      analysisMonth: "2026-09",
      master: { bySku: new Map([["A1", { unitCost: 100 }]]) },
      inventory: { records: [
        { warehouseCode: "T00", inventoryCost: 1000 },
        { warehouseCode: "R00", inventoryCost: 200 },
        { warehouseCode: "R03", inventoryCost: 300 }
      ] },
      salesReports: [{ records: [
        { date: "2026-09-10", warehouseCode: "R00", sku: "A1", purchaseCostAmount: 200 },
        { date: "2026-09-10", warehouseCode: "R03", sku: "A1", saleType: "訂貨", sourceOrder: "SO1", purchaseCostAmount: 100 }
      ], takeRecords: [
        { date: "2026-09-10", warehouseCode: "R03", shipWarehouseCode: "T00", sku: "A1", sourceOrder: "SO1", purchaseCostAmount: 100 }
      ] }],
      transferReports: [{ records: [
        { status: "收貨審核", sourceWarehouseCode: "T00", destinationWarehouseCode: "R06", receivedDate: "2026-09-08", sku: "A1", quantity: 2 }
      ] }],
      purchaseSummary: { actualReceiptCost: 500 }, openingInventoryCost: 2000
    });
    expect(summary.directCost).toBe(200);
    expect(summary.kuanmuBaseCost).toBe(300);
    expect(summary.kuanmuIntercompanyRevenue).toBeCloseTo(333);
    expect(summary.managementCostToDate).toBe(500);
    expect(summary.currentInventoryCost).toBe(1200);
    expect(summary.inventoryBridgeCost).toBe(1300);
  });

  it("重疊採購檔只計一次，並保留同一檔內的合法重複列", () => {
    const row = { documentCode: "PR1", supplier: "力榮", sku: "A1", name: "測試品", status: "主管審核", orderedQuantity: 10, deliveredQuantity: 0, remainingQuantity: 10, quantity: 10, unitCost: 100, orderedAmount: 1000, amount: 1000, purchaseDate: "2026-09-01", expectedDeliveryDate: "2026-09-15", receiptDate: "", documentClosed: false, fullyReceived: false, isCustomOrder: false, automaticProcurementExcluded: false };
    const summary = core.summarizePurchaseReports([{ records: [row, { ...row }] }, { records: [{ ...row }] }], "2026-09");
    expect(summary.pendingQuantity).toBe(20);
    expect(summary.pendingAmount).toBe(2000);
    expect(summary.duplicateRows).toBe(1);
  });

  it("月底驗證輸出七頁籤且不混入採購建議流程", () => {
    const workbook = core.buildMonthEndWorkbook({
      analysisMonth: "2026-09",
      dates: { inventory: "2026-09-30", pending: "2026-09-30", transfer: "2026-09-30", sales: "2026-09-30" },
      costSummary: { managementCostToDate: 2500000, forecastCost: 2500000, actualReceiptCost: 757723.68, directCost: 1800000, kuanmuBaseCost: 700000, kuanmuIntercompanyRevenue: 777000, currentInventoryCost: 5200000, openingInventoryCost: 6900000, supplierReturns: 0, inventoryBridgeCost: 2457723.68, maxSalesDate: "2026-09-30", warnings: [] },
      purchaseSummary: { draftDocumentCount: 0 },
      ledger: { totals: { committedAmount: 1841305.2, currentMonthPayment: 900000, futureMonthPayments: 941305.2 }, batches: [], reconciliations: [] },
      validation: { dateCheck: { status: "PASS", message: "來源日期相差0天，可進行同時點判斷。" }, rows: [] }
    }, XLSX);
    expect(workbook.SheetNames).toEqual([
      "01_月底結算摘要", "02_成本耗用明細", "03_採購額度與承諾", "04_庫存橋接驗證", "05_採購與ERP差異", "06_異常與待處理事項", "07_下月參考缺口"
    ]);
    const summaryRows = XLSX.utils.sheet_to_json(workbook.Sheets["01_月底結算摘要"], { header: 1 });
    expect(summaryRows.flat().join("｜")).toContain("不產生採購建議");
  });

  it("分供應商ERP結案保留各自單號並連動協作批次", () => {
    const migration = readFileSync("worker/migrations/0029_procurement_erp_supplier_documents.sql", "utf8");
    const procurementWorker = readFileSync("worker/src/procurement.ts", "utf8");
    const toolApp = readFileSync("../procurement-planning/app.js", "utf8");
    expect(migration).toContain("CREATE TABLE procurement_batch_erp_documents");
    expect(migration).toContain("ALTER TABLE procurement_collaboration_drafts ADD COLUMN batch_id");
    expect(procurementWorker).toContain("各供應商ERP皆已開立");
    expect(toolApp).toContain("下載此供應商ERP檔");
    expect(toolApp).toContain("全部供應商完成後，批次會自動結案");
    expect(procurementWorker).toContain("const approvedItems = storedItems.length ? storedItems : suppliedItems");
    expect(procurementWorker).toContain("UPDATE procurement_batch_items SET lifecycle_status = 'ERP已開立・等待到貨'");
    expect(procurementWorker).not.toContain('DELETE FROM procurement_batch_items WHERE batch_id = ? AND supplier = ?');
    expect(toolApp).toContain("!review && !item.closure_summary?.hasItemBaseline");
    expect(toolApp).not.toContain("documents.forEach((document)");
  });
});


describe("寄庫回匯：原報表基準與正式預留分開", () => {
  const supplier = "普優瑪寢具有限公司";
  function fixture(manuals = [9,20], sparse = false) {
    const book = XLSX.utils.book_new();
    const headers = ["ERP品號","商品品名","供應商","建議採購量","人工確認採購量","進貨價","人工調整原因類別","人工調整補充說明","寄倉現貨","已採購未到貨"];
    const values = [headers,["SYNTH01","合成商品一",supplier,10,manuals[0],275,"","",9,0],...(sparse?[[]]:[]),["SYNTH02","合成商品二",supplier,20,manuals[1],590,"","",29,0]];
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(values),"03B2_合成");
    const bytes = XLSX.write(book,{type:"array",bookType:"xlsx",cellStyles:true});
    const workbook = XLSX.read(bytes,{type:"array",cellDates:true,cellStyles:true,nodim:true});
    const baselineBySku = new Map([
      ["SYNTH01",{sku:"SYNTH01",name:"合成商品一",supplier,suggestedPurchaseQty:10,unitCost:275,consignmentCurrentQty:9,pendingQty:0,packSize:10}],
      ["SYNTH02",{sku:"SYNTH02",name:"合成商品二",supplier,suggestedPurchaseQty:20,unitCost:590,consignmentCurrentQty:29,pendingQty:0,packSize:20}]
    ]);
    const reservedConsignmentBySku = new Map([["SYNTH01",1],["SYNTH02",10]]);
    reservedConsignmentBySku.sourcesBySku = new Map([["SYNTH01",[{batchId:"FORMAL-SYNTH",quantity:1}]]]);
    return {workbook,options:{baselineBySku,reservedConsignmentBySku}};
  }
  it.each([[9,20],["",""]])("未改量及留白不因後續預留改量，不誤要求原因；覆核與ERP件數金額守恆 %j", (a,b) => {
    const {workbook,options} = fixture([a,b]);
    expect(core.listManualReasonCandidates(workbook,XLSX,options)).toHaveLength(0);
    const first = core.reviewReturnedWorkbook(workbook,XLSX,options);
    expect(first.errors).toEqual([]);
    expect(first.rows.map(row=>row.finalQty)).toEqual([9,20]);
    expect(first.totals.approvedAmount).toBe(14275);
    expect(first.warnings.filter(row=>row.type==="consignment_reservation_conflict")).toHaveLength(2);
    expect(first.warnings.find(row=>row.sku==="SYNTH01"&&row.type==="consignment_reservation_conflict").message).toContain("FORMAL-SYNTH");
    const secondBook = core.buildSecondReviewWorkbook(first,XLSX);
    const second = core.reviewSecondApprovalWorkbook(XLSX.read(XLSX.write(secondBook,{type:"array",bookType:"xlsx"}),{type:"array",cellDates:true,cellStyles:true,nodim:true}),XLSX,{baselineBySku:new Map(first.rows.map(row=>[row.sku,row]))});
    expect(second.errors).toEqual([]);
    expect(second.rows.map(row=>row.finalQty)).toEqual([9,20]);
    expect(second.totals.approvedAmount).toBe(first.totals.approvedAmount);
    const erp = core.buildErpPurchaseWorkbook(second,XLSX,{approved:true,batchId:"SYNTHETIC"});
    const erpRows=XLSX.utils.sheet_to_json(erp.Sheets["通用貨品數量"],{header:1,defval:""}).slice(1);
    expect(erpRows.reduce((sum,row)=>sum+Number(row[4]||0),0)).toBe(29);
    expect(erpRows.reduce((sum,row)=>sum+Number(row[4]||0)*Number(row[5]||0),0)).toBe(14275);
  });
  it.each([[8,20],[0,20],[10,20]])("真實異動仍需原因，包含明確歸零 %j",(a,b)=>{
    const {workbook,options}=fixture([a,b]);
    expect(core.listManualReasonCandidates(workbook,XLSX,options).map(row=>row.sku)).toEqual(["SYNTH01"]);
    expect(core.reviewReturnedWorkbook(workbook,XLSX,options).errors.some(row=>/修改採購量/.test(row.message))).toBe(true);
  });
  it("空白列前後原因寫回實際Excel列，重讀後可通過",()=>{
    const {workbook,options}=fixture([9,0],true);
    const candidates=core.listManualReasonCandidates(workbook,XLSX,options);
    expect(candidates).toHaveLength(1);expect(candidates[0].sourceRow).toBe(4);
    core.applyManualReasonUpdates(workbook,XLSX,candidates.map(row=>({...row,reasonCategory:"其他",reasonDetail:"合成調整"})));
    const reread=XLSX.read(XLSX.write(workbook,{type:"array",bookType:"xlsx"}),{type:"array",cellDates:true,cellStyles:true,nodim:true});
    const review=core.reviewReturnedWorkbook(reread,XLSX,options);
    expect(review.errors).toEqual([]);expect(review.rows[1]).toMatchObject({sourceRow:4,finalQty:0,reasonDetail:"合成調整"});
  });
});

describe("毛浴巾採購報表依系列、品項、花色及尺寸排列", () => {
  function fixture(names) {
    const result=core.buildProcurementRecommendations({master:makeMaster(),inventory:makeInventory(),pendingReports:[makePending()],consignment:makeConsignment(),salesReports:[makeSales()],model:makeForecastModel(),blacklist:[],asOfDate:"2026-08-28"});
    const base=result.rows[0];
    result.rows=names.map((name,i)=>({...base,sku:`SERIES${i}`,supplierSku:`V${i}`,supplier:"家禾",purchaseTab:"其它",mainCategory:"毛巾",name,masterName:name,size:"50×90公分",sizeGroup:"50×90公分",suggestedPurchaseQty:10+i*10,suggestedPurchaseAmount:(10+i*10)*base.unitCost,productStatusPendingReview:false,scheduleNotes:[],sourceFiles:[]}));
    result.suggestedRows=result.rows;result.consignmentRows=[];
    result.totals={...result.totals,suggestedSkuCount:result.rows.length,suggestedPurchaseQty:result.rows.reduce((s,r)=>s+r.suggestedPurchaseQty,0),suggestedPurchaseAmount:result.rows.reduce((s,r)=>s+r.suggestedPurchaseAmount,0)};
    return result;
  }
  function output(result) {
    const book=core.buildRecommendationWorkbook(result,XLSX);
    const bytes=XLSX.write(book,{type:"array",bookType:"xlsx"});
    const reread=XLSX.read(bytes,core.ACTIVITY_HISTORY_READ_OPTIONS);
    return {book:reread,rows:XLSX.utils.sheet_to_json(reread.Sheets["03D_其它供應商"],{defval:""})};
  }
  it("水立方、精紡紗各自集中，同系列同品項不被另一系列或花色打斷，並保留黃底與逐品項金額",()=>{
    const result=fixture(["FINESPUN精紡紗-浴巾[石榴-粉]","FINESPUN水立方-毛巾[松石-綠]","FINESPUN水立方-浴巾[石榴-粉]","FINESPUN精紡紗-毛巾[石榴-粉]","FINESPUN水立方-浴巾[松石-綠]"]);
    result.rows[2].recommendationSource="蝦皮3件保護";
    const before=JSON.stringify(result),{rows,book}=output(result);
    const names=rows.map(r=>r["商品品名"]),water=names.map((n,i)=>n.includes("水立方")?i:-1).filter(i=>i>=0);
    expect(water[2]-water[0]).toBe(2);
    const bath=names.map((n,i)=>n.includes("水立方-浴巾")?i:-1).filter(i=>i>=0);expect(bath[1]-bath[0]).toBe(1);
    expect(new Set(rows.map(r=>r["ERP品號"])).size).toBe(result.rows.length);
    for(const row of rows){const original=result.rows.find(r=>r.sku===row["ERP品號"]);expect(row["建議採購量"]).toBe(original.suggestedPurchaseQty);expect(row["建議採購金額"]).toBe(original.suggestedPurchaseAmount);}
    expect(JSON.stringify(result)).toBe(before);
    const sheet=book.Sheets["03D_其它供應商"],headers=XLSX.utils.sheet_to_json(sheet,{header:1})[0];
    const protectedIndex=rows.findIndex(r=>r["ERP品號"]==="SERIES2");
    expect(sheet[XLSX.utils.encode_cell({r:protectedIndex+1,c:headers.indexOf("商品品名")})].s?.fgColor?.rgb).toBe("FFF2CC");
    const review=core.reviewReturnedWorkbook(book,XLSX,{asOfDate:"2026-08-28",orderDate:"2026-09-20",baselineBySku:new Map(result.rows.map(r=>[r.sku,r]))});
    expect(review.errors).toEqual([]);
    expect(review.totals.approvedAmount).toBe(result.totals.suggestedPurchaseAmount);
    const reverse={...result,rows:[...result.rows].reverse(),suggestedRows:[...result.rows].reverse()};
    expect(output(reverse).rows.map(r=>r["ERP品號"])).toEqual(rows.map(r=>r["ERP品號"]));
  });
  it("品牌大小寫、全形括號及破折號相容；未知系列仍保留既有分類且不丟列",()=>{
    const result=fixture(["finespun水立方－浴巾［石榴-粉］","FINESPUN精紡紗—浴巾[石榴-粉]","舒眠護頸 記憶枕(門市販售)","衛浴門口地墊[抹綠]"]);
    const {rows}=output(result);expect(rows).toHaveLength(4);
    expect(rows.map(r=>r["ERP品號"]).sort()).toEqual(result.rows.map(r=>r.sku).sort());
    expect(rows.reduce((s,r)=>s+Number(r["建議採購量"]),0)).toBe(result.totals.suggestedPurchaseQty);
  });
});

describe('ERP未交量為唯一採購抵扣來源',()=>{
 it('同品號舊關聯量不減需求，ERP未交只抵一次、晚到或無日期不抵及時需求',()=>{
  const h=loadBrowserScript('../procurement-planning/shortage-batch.js').ProcurementShortageBatch;
  const request={store_code:'R00',sku:'A1',unfilled_quantity:50,fulfilled_quantity:2,covered_quantity:10};
  const input={master:makeMaster(),inventory:makeInventory(),consignment:makeConsignment(),salesReports:[makeSales()],model:makeForecastModel(),blacklist:[],asOfDate:'2026-08-28',checkpoint:'mid-month',storeTransferNeeds:[{storeCode:'R00',sku:'A1',unfilledQuantity:h.remainingNeed(request),neededBy:'2026-08-29',handlingMode:'merge_next'}]};
  const calc=pendingReports=>core.buildProcurementRecommendations({...input,pendingReports}).rows.find(r=>r.sku==='A1');
  const without=calc([]),timely=calc([makePending()]);
  expect(timely.storeTransferNeedQty).toBe(48);expect(timely.effectivePendingQty).toBe(5);expect(without.rawPurchaseQty-timely.rawPurchaseQty).toBe(5);
  const late=makePending();late.records[0].expectedDeliveryDate='2026-08-30';expect(calc([late]).rawPurchaseQty).toBe(without.rawPurchaseQty);
  late.records[0].expectedDeliveryDate=null;expect(calc([late]).rawPurchaseQty).toBe(without.rawPurchaseQty);
  request.covered_quantity=500;expect(h.remainingNeed(request)).toBe(48);
 });
});

it('最新力榮零庫存遵守S品保護，新分析不回寫既有結果',()=>{
 const master=makeMaster();const m=master.bySku.get('A1');m.supplier='力榮';m.name='合成床包(S)';m.sellThroughStop=true;
 const book=value=>{const w=XLSX.utils.book_new();XLSX.utils.book_append_sheet(w,XLSX.utils.aoa_to_sheet([['貨號','品名','8/20庫存','0828總庫存'],['A1','合成床包',40,value]]),'下單');return XLSX.read(XLSX.write(w,{type:'array',bookType:'xlsx'}),{type:'array',cellDates:true,cellStyles:true,nodim:true});};
 const input={master,inventory:makeInventory(),pendingReports:[],consignment:makeConsignment(),salesReports:[makeSales()],model:makeForecastModel(),blacklist:[],asOfDate:'2026-08-28',checkpoint:'mid-month'};
 const source=core.parseLirongConsignmentWorkbook(book(40),XLSX,{asOfDate:'2026-08-28'});
 const before=core.buildProcurementRecommendations({...input,lirongConsignment:source}),saved=JSON.stringify(before);
 const latest=core.parseLirongConsignmentWorkbook(book(0),XLSX,{asOfDate:'2026-08-28'});
 const after=core.buildProcurementRecommendations({...input,lirongConsignment:latest});
 expect(after.rows.find(r=>r.sku==='A1')).toMatchObject({consignmentCurrentQty:0,suggestedPurchaseQty:0,sellThroughStop:true});
 expect(JSON.stringify(before)).toBe(saved);
 after.meta={consignmentSources:{lirong:{header:latest.currentHeader,date:latest.currentStockDate}}};
 const w=core.buildRecommendationWorkbook(after,XLSX,{selectedSuppliers:['力榮']});
 expect(XLSX.utils.sheet_to_json(w.Sheets['01_採購摘要'],{header:1})).toContainEqual(['力榮採用庫存欄','0828總庫存','2026-08-28']);
});

it('分層採購倍數沿新計算至真實XLSX回匯與ERP；既有核准快照不重算',()=>{
  const master=makeMaster();Object.assign(master.bySku.get('A1'),{supplier:'上林',mainCategory:'毛巾',name:'快乾精紡紗–加大毛巾 50×90',size:'均碼'});
  const unit={supplier:'上林',conditionMode:'hierarchy-v1',productCategory:'毛巾',seriesOption:'快乾精紡紗',sizeOption:'全部規格',exactSkus:'',ruleName:'合成倍數12',quantity:12,enabled:true};
  const analysis=core.buildProcurementRecommendations({master,inventory:makeInventory(),pendingReports:[makePending()],salesReports:[makeSales()],model:makeForecastModel(),blacklist:[],asOfDate:'2026-08-28',checkpoint:'month-mid',purchaseUnitRules:[unit]});
  const row=analysis.rows.find(r=>r.sku==='A1');expect(row.packSize).toBe(12);expect(row.suggestedPurchaseQty).toBeGreaterThan(0);
  const snapshot=JSON.stringify(analysis);
  const wb=core.buildRecommendationWorkbook(analysis,XLSX,{selectedSuppliers:['上林']});
  const rt=wb=>XLSX.read(XLSX.write(wb,{type:'array',bookType:'xlsx'}),{type:'array',cellDates:true,cellStyles:true,nodim:true});
  const review=core.reviewReturnedWorkbook(rt(wb),XLSX,{baselineBySku:new Map([[row.sku,row]]),allowedSkuSet:new Set([row.sku])});
  expect(review.errors).toHaveLength(0);expect(review.rows[0].finalQty).toBe(row.suggestedPurchaseQty);
  const erp=rt(core.buildErpPurchaseWorkbook(review,XLSX,{approved:true}));const data=XLSX.utils.sheet_to_json(erp.Sheets['通用貨品數量']);expect(data.reduce((n,r)=>n+Number(r['數量']),0)).toBe(row.suggestedPurchaseQty);expect(data.reduce((n,r)=>n+Number(r['數量'])*Number(r['價格']),0)).toBe(row.suggestedPurchaseQty*row.unitCost);
  // A later rules edit has no effect on saved analysis/review/ERP serialization.
  unit.quantity=36;expect(JSON.stringify(analysis)).toBe(snapshot);expect(review.rows[0].finalQty).toBe(row.suggestedPurchaseQty);
  const second=core.reviewSecondApprovalWorkbook(rt(core.buildSecondReviewWorkbook(review,XLSX)),XLSX,{baselineBySku:new Map(review.rows.map(r=>[r.sku,r]))});expect(second.errors).toHaveLength(0);expect(second.rows[0].finalQty).toBe(row.suggestedPurchaseQty);
  const table=XLSX.utils.sheet_to_json(wb.Sheets['03C_上林採購'],{header:1,defval:''});const h=table[0];table[1][h.indexOf('人工確認採購量')]=row.suggestedPurchaseQty+12;table[1][h.indexOf('人工調整原因類別')]='需求增加，人工提高數量';wb.Sheets['03C_上林採購']=XLSX.utils.aoa_to_sheet(table);const adjusted=core.reviewReturnedWorkbook(rt(wb),XLSX,{baselineBySku:new Map([[row.sku,row]]),allowedSkuSet:new Set([row.sku])});expect(adjusted.errors).toHaveLength(0);expect(adjusted.rows[0].finalQty).toBe(row.suggestedPurchaseQty+12);const adjustedErp=rt(core.buildErpPurchaseWorkbook(adjusted,XLSX,{approved:true}));expect(XLSX.utils.sheet_to_json(adjustedErp.Sheets['通用貨品數量'])[0]['數量']).toBe(row.suggestedPurchaseQty+12);
  table[1][h.indexOf('人工確認採購量')]=0;table[1][h.indexOf('人工調整原因類別')]='本次不採購';wb.Sheets['03C_上林採購']=XLSX.utils.aoa_to_sheet(table);
  const cancelled=core.reviewReturnedWorkbook(rt(wb),XLSX,{baselineBySku:new Map([[row.sku,row]]),allowedSkuSet:new Set([row.sku])});expect(cancelled.errors).toHaveLength(0);expect(cancelled.rows[0].finalQty).toBe(0);expect(()=>core.buildErpPurchaseWorkbook(cancelled,XLSX,{approved:true})).toThrow('沒有核准數量');
});
