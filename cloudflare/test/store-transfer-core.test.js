import { beforeAll, describe, expect, it } from "vitest";

let core;

beforeAll(async () => {
  await import("../../store-transfer/core.js");
  core = globalThis.StoreTransferCore;
});

describe("門市週調撥日期規則", () => {
  it("門市公司歸屬符合寬承直營與寬沐加盟規則", () => {
    expect(core.STORE_COMPANY.R00).toBe("寬承");
    expect(core.STORE_COMPANY.R01).toBe("寬承");
    expect(core.STORE_COMPANY.R03).toBe("寬沐");
    expect(core.STORE_COMPANY.R10).toBe("寬沐");
  });
  it("星期五遇國定假日會提前到前一工作日", () => {
    expect(core.previousWorkingDay("2026-10-09", ["2026-10-09"])).toBe("2026-10-08");
  });

  it("星期一遇國定假日會順延到下一工作日", () => {
    expect(core.nextWorkingDay("2026-10-12", ["2026-10-12"])).toBe("2026-10-13");
  });

  it("9月13日補跑時會保護到下一輪實際到店日", () => {
    expect(core.storeSchedule("2026-09-13", "R00", {})).toMatchObject({ currentArrivalDate: "2026-09-16", nextArrivalDate: "2026-09-23", coverageDays: 10 });
    expect(core.storeSchedule("2026-09-13", "R06", {})).toMatchObject({ currentArrivalDate: "2026-09-17", nextArrivalDate: "2026-09-24", coverageDays: 11 });
  });

  it("以預定核准日後第2天作為所有門市本批預計到貨日", () => {
    expect(core.storeSchedule("2026-10-19", "R00", {}, "2026-10-20")).toMatchObject({
      currentArrivalDate: "2026-10-22", nextArrivalDate: "2026-10-29", coverageDays: 10, preArrivalDays: 3
    });
    expect(core.storeSchedule("2026-10-20", "R06", {}, "2026-10-21")).toMatchObject({
      currentArrivalDate: "2026-10-23", nextArrivalDate: "2026-10-30", coverageDays: 10, preArrivalDays: 3
    });
  });
});

describe("總倉不足分配", () => {
  it("整數分配後不會超過總倉可調量", () => {
    const weights = core.combinedAllocationWeights({ R00: 6, R01: 3, R03: 1 });
    const result = core.allocateQuantity(7, weights, core.STORE_ORDER);
    expect(Object.values(result).reduce((sum, value) => sum + value, 0)).toBe(7);
    expect(result.R00).toBeGreaterThan(result.R03);
  });

  it("B3只影響門市能力權重，不直接當作現場補貨消耗", () => {
    const master = { sku: "A001", name: "一般商品", size: "", style1: "寢具" };
    const result = core.buildSuggestions({
      storeCodes: ["R00", "R01"],
      master: { bySku: new Map([["A001", master]]) },
      inventory: { records: [
        { warehouseCode: "T00", sku: "A001", quantity: 1 },
        { warehouseCode: "R00", sku: "A001", quantity: 0 },
        { warehouseCode: "R01", sku: "A001", quantity: 0 }
      ] },
      transfer: { records: [] },
      sales: [{ maxDate: "2026-09-14", records: [
        { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "A001", date: "2026-09-14", quantity: 4, deductQuantity: 4, saleType: "銷貨" },
        { warehouseCode: "R01", shipWarehouseCode: "R01", sku: "A001", date: "2026-09-14", quantity: 4, deductQuantity: 4, saleType: "銷貨" },
        { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "A001", date: "2026-09-14", quantity: 0, deductQuantity: 0, saleType: "訂貨", sourceOrder: "SO-1" }
      ], takeRecords: [
        { warehouseCode: "R00", shipWarehouseCode: "T00", sku: "A001", date: "2026-09-14", quantity: 20, deductQuantity: 20, saleType: "取貨", sourceOrder: "SO-1", pickupOrder: "PU-1" }
      ] }]
    });
    expect(result.totals.quantity).toBe(1);
    expect(result.rows[0].storeCode).toBe("R00");
    expect(result.rows[0].rawNeed).toBe(1);
    expect(result.b3Audit).toMatchObject({ matchedCount: 1, pendingCount: 0 });
  });

  it("無法用來源單號與品號配對的總倉取貨不會靜默算入B3", () => {
    const result = core.buildSuggestions({
      storeCodes: ["R00"], master: { bySku: new Map() }, inventory: { records: [] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-14", records: [], takeRecords: [
        { warehouseCode: "R00", shipWarehouseCode: "T00", sku: "A001", date: "2026-09-14", quantity: 2, deductQuantity: 2, saleType: "取貨", sourceOrder: "SO-X", pickupOrder: "PU-X" }
      ] }]
    });
    expect(result.b3Audit).toMatchObject({ matchedCount: 0, pendingCount: 1 });
  });
});

describe("待發貨與A/B測試比對", () => {
  function transferModeInput(mode, storeInventory = 0) {
    return {
      calculationMode: mode,
      proposalDate: "2026-09-13",
      storeCodes: ["R00"],
      master: { bySku: new Map([["A102061", { sku: "A102061", name: "5尺床包 [水洗棉-淺灰](S)" }]]) },
      inventory: { records: [
        { warehouseCode: "T00", sku: "A102061", quantity: 20 },
        { warehouseCode: "R00", sku: "A102061", quantity: storeInventory }
      ] },
      transfer: { records: [{
        documentCode: "AT2609000123", status: "提交", sourceWarehouseCode: "T00", destinationWarehouseCode: "R00",
        sku: "A102061", name: "5尺床包 [水洗棉-淺灰](S)", quantity: 1, openedDate: "2026-09-20", shippedDate: ""
      }] },
      sales: [{ maxDate: "2026-09-13", records: [
        { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "A102061", date: "2026-09-13", quantity: 6, deductQuantity: 6, saleType: "銷貨" }
      ], takeRecords: [] }]
    };
  }

  it("正式模式把提交量獨立列示並只建議扣除後的新增缺口", () => {
    const result = core.buildSuggestions(transferModeInput("formal"));
    expect(result.regularRows[0]).toMatchObject({
      physicalInventory: 0, pendingSubmittedQuantity: 1, inTransitQuantity: 0,
      currentInventory: 1, suggestedQuantity: 2
    });
    expect(result.pendingTransferRows[0]).toMatchObject({ documentCode: "AT2609000123", status: "提交", quantity: 1, includedInCalculation: true });
  });

  it("正式模式由既有提交量涵蓋需求時不列主要建議，但保留唯讀明細", () => {
    const result = core.buildSuggestions(transferModeInput("formal", 2));
    expect(result.regularRows).toHaveLength(0);
    expect(result.pendingTransferRows).toHaveLength(1);
    expect(result.totals.pendingSubmittedQuantity).toBe(1);
  });

  it("即使沒有系統建議仍保存人工新增品項的批次可售至基準", () => {
    const input = transferModeInput("formal", 10);
    input.master.bySku.set("B00001", { sku: "B00001", name: "無庫存無近期銷售測試品" });
    const result = core.buildSuggestions(input);
    expect(result.regularRows).toHaveLength(0);
    const fact = result.manualItemFacts.find((row) => row.storeCode === "R00" && row.sku === "A102061");
    expect(fact).toMatchObject({
      productName: "5尺床包 [水洗棉-淺灰](S)", calculationDate: "2026-09-16", displayGap: 0,
      physicalInventory: 10, pendingSubmittedQuantity: 1, inTransitQuantity: 0, currentQuantity: 11,
      localSales42: 6, b3Sales42: 0, currentArrivalDate: "2026-09-16", nextArrivalDate: "2026-09-23"
    });
    expect(fact.baseQuantity).toBeGreaterThan(0);
    expect(fact.dailyUsage).toBeCloseTo(6 / 42);
    expect(core.projectedSellThroughDate(fact.calculationDate, fact.baseQuantity, 2, fact.dailyUsage)).toMatch(/^2026-/);
    expect(result.manualItemCatalog).toContainEqual(expect.objectContaining({ sku: "B00001", productName: "無庫存無近期銷售測試品", hqAvailable: 0, hqReleasable: 0 }));
  });

  it("A/B模式完整排除提交單對門市需求及總倉保留的影響", () => {
    const formal = core.buildSuggestions(transferModeInput("formal"));
    const comparison = core.buildSuggestions(transferModeInput("comparison"));
    expect(formal.regularRows[0].suggestedQuantity).toBe(2);
    expect(formal.regularRows[0].hqAvailable).toBe(19);
    expect(comparison.regularRows[0]).toMatchObject({ physicalInventory: 0, pendingSubmittedQuantity: 1, currentInventory: 0, suggestedQuantity: 3 });
    expect(comparison.regularRows[0].hqAvailable).toBe(20);
    expect(comparison.pendingTransferRows[0].includedInCalculation).toBe(false);
    expect(comparison.totals).toMatchObject({ excludedSubmittedDocumentCount: 1, excludedSubmittedQuantity: 1 });
  });

  it("A/B模式仍把發貨審核列為在途量", () => {
    const input = transferModeInput("comparison");
    input.transfer.records[0].status = "發貨審核";
    input.transfer.records[0].shippedDate = "2026-09-20";
    const result = core.buildSuggestions(input);
    expect(result.regularRows[0]).toMatchObject({ physicalInventory: 0, pendingSubmittedQuantity: 0, inTransitQuantity: 1, currentInventory: 1, suggestedQuantity: 2 });
    expect(result.pendingTransferRows[0].includedInCalculation).toBe(true);
    expect(result.totals).toMatchObject({ inTransitQuantity: 1, excludedSubmittedQuantity: 0 });
  });

  it("總部排除周調撥品號會同時阻擋正式與A/B建議，但保留既有調撥明細", () => {
    for (const mode of ["formal", "comparison"]) {
      const input = transferModeInput(mode);
      input.storeInventory = { transferExclusions: [{ sku: "A102061", productName: "5尺床包 [水洗棉-淺灰](S)", enabled: true }] };
      const result = core.buildSuggestions(input);
      expect(result.rows).toHaveLength(0);
      expect(result.shortageRows).toHaveLength(0);
      expect(result.comparisonFacts).toHaveLength(0);
      expect(result.pendingTransferRows).toHaveLength(1);
    }
  });

  it("客製品號內含SA、SB、OA或OB時固定排除自動周調撥，但保留人工新增入口與警示", () => {
    for (const sku of ["SA42002", "XSA42002", "XSB53001", "XOA41361", "XOB00001"]) {
      const input = transferModeInput("formal");
      const original = input.master.bySku.get("A102061");
      input.master.bySku = new Map([[sku, { ...original, sku, name: `客製測試 ${sku}` }]]);
      input.inventory.records = input.inventory.records.map((row) => ({ ...row, sku }));
      input.transfer.records = input.transfer.records.map((row) => ({ ...row, sku }));
      input.sales[0].records = input.sales[0].records.map((row) => ({ ...row, sku }));
      const result = core.buildSuggestions(input);
      expect(core.isCustomTransferSku(sku)).toBe(true);
      expect(result.rows).toHaveLength(0);
      expect(result.shortageRows).toHaveLength(0);
      expect(result.comparisonFacts).toHaveLength(0);
      expect(result.manualItemFacts[0]).toMatchObject({ autoExcluded: true, exclusionReason: expect.stringContaining("客製品號") });
      expect(result.manualItemCatalog[0].autoExclusions.R00).toContain("客製品號");
      expect(result.pendingTransferRows).toHaveLength(1);
    }
    expect(core.isCustomTransferSku("A102061")).toBe(false);
  });

  it("O與OC開頭組合號不產生自動建議，但可由人工申請並保留原因", () => {
    for (const sku of ["O10001", "OC20002"]) {
      const input = transferModeInput("formal");
      const original = input.master.bySku.get("A102061");
      input.master.bySku = new Map([[sku, { ...original, sku, name: `組合測試 ${sku}` }]]);
      input.inventory.records = input.inventory.records.map((row) => ({ ...row, sku }));
      input.transfer.records = input.transfer.records.map((row) => ({ ...row, sku }));
      input.sales[0].records = input.sales[0].records.map((row) => ({ ...row, sku }));
      const result = core.buildSuggestions(input);
      expect(core.isCombinationTransferSku(sku)).toBe(true);
      expect(result.rows).toHaveLength(0);
      expect(result.shortageRows).toHaveLength(0);
      expect(result.manualItemCatalog[0].autoExclusions.R00).toContain("組合號");
    }
    expect(core.isCombinationTransferSku("A102061")).toBe(false);
  });

  it("特殊規格清單與非標準尺寸同步排除正式及A/B，保留人工警示與原在途", () => {
    const cases = [
      ...["C41879", "C41888", "C41889", "C41891", "C41892", "C41894", "C41899", "C41904", "C41909", "C41910", "C41918", "C41921", "C41922"].map(sku => ({sku, name:"合成特殊床包組"})),
      {sku:"TEST-CUSTOM",name:"合成訂製床包"},
      {sku:"TEST-SIZE",name:"合成床包組 123×187×38cm",size:"其它尺寸"},
      {sku:"TEST-SIZE2",name:"合成薄被套 210×280cm",size:"非標準尺寸"}
    ];
    for (const mode of ["formal", "comparison"]) for (const product of cases) {
      const input=transferModeInput(mode),sku=product.sku;
      input.master.bySku=new Map([[sku,product]]);
      input.inventory.records=input.inventory.records.map(r=>({...r,sku}));
      input.transfer.records=input.transfer.records.map(r=>({...r,sku}));
      input.sales[0].records=input.sales[0].records.map(r=>({...r,sku}));
      input.storeDisplayExceptions=[{storeCode:"R00",sku,displayQuantity:5,enabled:true}];
      input.storeInventory={applicabilityRules:[{enabled:true,matchType:"sku",sku,action:"allow",scheduleMode:"always",priority:9999}]};
      const original=JSON.stringify(input.inventory),result=core.buildSuggestions(input);
      expect(result.rows).toHaveLength(0);expect(result.shortageRows).toHaveLength(0);expect(result.comparisonFacts).toHaveLength(0);
      expect(result.manualItemFacts[0].autoExcluded).toBe(true);
      expect(result.manualItemCatalog[0].autoExclusions.R00).toContain("不自動產生");
      expect(result.pendingTransferRows).toHaveLength(1);expect(JSON.stringify(input.inventory)).toBe(original);
    }
  });

  it("不把全C類、標準床包與正常三維枕頭當成特殊品", () => {
    for(const product of [{sku:"C00001",name:"合成5尺床包"},{sku:"C00002",name:"合成枕頭60×40×12cm",size:"其它尺寸"},{sku:"C00003",name:"合成床包152×188×35cm",size:"5尺"}]){
      const input=transferModeInput("formal"),sku=product.sku;input.master.bySku=new Map([[sku,product]]);
      input.inventory.records=input.inventory.records.map(r=>({...r,sku}));input.transfer.records=[];input.sales[0].records=input.sales[0].records.map(r=>({...r,sku}));
      const result=core.buildSuggestions(input);expect(result.regularRows.length+result.shortageRows.length).toBeGreaterThan(0);expect(result.manualItemCatalog[0].autoExclusions).toEqual({});
    }
  });

  it("周調撥適用規則不能重新納入客製品號", () => {
    const input = transferModeInput("formal");
    const sku = "XSA42002";
    const original = input.master.bySku.get("A102061");
    input.master.bySku = new Map([[sku, { ...original, sku, name: "客製床包" }]]);
    input.inventory.records = input.inventory.records.map((row) => ({ ...row, sku }));
    input.transfer.records = input.transfer.records.map((row) => ({ ...row, sku }));
    input.sales[0].records = input.sales[0].records.map((row) => ({ ...row, sku }));
    input.storeInventory = { applicabilityRules: [{ id: "allow-custom", name: "客製品允許", enabled: true, matchType: "sku", sku, action: "allow", storeScope: "all", stores: [], scheduleMode: "always", priority: 9999 }] };
    expect(core.buildSuggestions(input).rows).toHaveLength(0);
  });

  it("周調撥適用規則以精準品號優先於品名關鍵字，硬性排除仍為最高", () => {
    const input = transferModeInput("formal");
    input.storeInventory = {
      applicabilityRules: [
        { id: "rule-keyword-1", name: "床包關鍵字排除", enabled: true, matchType: "keyword", keywords: ["床包"], keywordMode: "any", action: "exclude", storeScope: "all", stores: [], scheduleMode: "always", priority: 90 },
        { id: "rule-exact-allow-1", name: "A102061精準允許", enabled: true, matchType: "sku", sku: "A102061", productName: "5尺床包", keywords: [], keywordMode: "any", action: "allow", storeScope: "all", stores: [], scheduleMode: "always", priority: 30 }
      ]
    };
    expect(core.buildSuggestions(input).regularRows).toHaveLength(1);
    input.storeInventory.transferExclusions = [{ sku: "A102061", productName: "5尺床包", enabled: true }];
    expect(core.buildSuggestions(input).rows).toHaveLength(0);
  });

  it("品號關鍵字只比對品號，英數任意位置與全形大小寫一致，支援任一／全部", () => {
    const match=(keywords,product,keywordMode="any")=>core.applicabilityRuleMatches({matchType:"sku_keyword",keywords,keywordMode},product,"R00");
    expect(match(["a10"],{sku:"XA102061-Z",name:"合成商品"})).toBe(true);
    expect(match(["２０６"],{sku:"A102061",name:"無關品名"})).toBe(true);
    expect(match(["A10"],{sku:"B009",name:"品名含A10"})).toBe(false);
    expect(match(["A10","99"],{sku:"A102061"},"any")).toBe(true);
    expect(match(["A10","99"],{sku:"A102061"},"all")).toBe(false);
    expect(match(["A10","206"],{sku:"A102061"},"all")).toBe(true);
    expect(match([],{sku:"A102061"})).toBe(false);
    expect(core.applicabilityRuleMatches({matchType:"keyword",keywords:["A10"]},{sku:"A102061",name:"合成商品"},"R00")).toBe(false);
  });

  it("品號關鍵字沿用門市／日期、優先權及硬性排除；未命中輸出完全相同", () => {
    const input=transferModeInput("formal"),baseline=core.buildSuggestions(input);
    const r={id:"sku-keyword-test",name:"合成品號規則",enabled:true,matchType:"sku_keyword",keywords:["206"],keywordMode:"any",action:"exclude",storeScope:"selected",stores:["R01"],scheduleMode:"always",priority:90};
    input.storeInventory={applicabilityRules:[r]}; expect(core.buildSuggestions(input)).toEqual(baseline);
    r.stores=["R00"];expect(core.buildSuggestions(input).rows).toHaveLength(0);
    r.scheduleMode="date_range";r.startDate="2027-01-01";r.endDate="2027-01-31";expect(core.buildSuggestions(input)).toEqual(baseline);
    r.scheduleMode="always";input.storeInventory.applicabilityRules.push({id:"exact-allow-rule",name:"精準優先",matchType:"sku",sku:"A102061",action:"allow",priority:1});
    expect(core.buildSuggestions(input)).toEqual(baseline);
    input.storeInventory.transferExclusions=[{sku:"A102061",enabled:true}];expect(core.buildSuggestions(input).rows).toHaveLength(0);
  });

  it("每年固定期間規則只在期間內納入周調撥", () => {
    const input = transferModeInput("formal");
    input.storeInventory = { applicabilityRules: [{ id: "rule-season-1", name: "床包季節限定", enabled: true, matchType: "keyword", keywords: ["床包"], keywordMode: "any", action: "include_period", storeScope: "all", stores: [], scheduleMode: "annual", startMonthDay: "10-01", endMonthDay: "03-31", priority: 60 }] };
    input.proposalDate = "2026-10-12";
    expect(core.buildSuggestions(input).regularRows).toHaveLength(1);
    input.proposalDate = "2026-07-12";
    expect(core.buildSuggestions(input).rows).toHaveLength(0);
  });

  it("A/B差異分析依單一門市彙總提交量，並保留僅B品項的實際庫存", () => {
    const input = transferModeInput("comparison");
    input.master.bySku.set("B001", { sku: "B001", name: "人工測試品" });
    input.inventory.records.push(
      { warehouseCode: "T00", sku: "B001", quantity: 8 },
      { warehouseCode: "R00", sku: "B001", quantity: 5 }
    );
    input.transfer.records.push({
      documentCode: "AT2609000456", status: "提交", sourceWarehouseCode: "T00", destinationWarehouseCode: "R00",
      sku: "B001", name: "人工測試品", quantity: 2, openedDate: "2026-09-20", shippedDate: ""
    });
    const result = core.buildSuggestions(input);
    const report = core.buildComparisonReport(result, "R00", "台北中山門市");
    expect(report.summary).toMatchObject({ both: 1, onlyA: 0, onlyB: 1, totalA: 3, totalB: 3 });
    expect(report.rows.find((row) => row.sku === "A102061")).toMatchObject({ section: "A、B都有", aQuantity: 3, bQuantity: 1 });
    expect(report.rows.find((row) => row.sku === "B001")).toMatchObject({ section: "僅B", physicalInventory: 5, hqInventory: 8, aQuantity: 0, bQuantity: 2, pendingQuantity: 0 });
  });
});

describe("S品、建議備貨與可售至", () => {
  it("S品總倉5件內會先依周轉保留，無可釋出時不反覆列出", () => {
    expect(core.sStockProtection(2, 1, 2, 2)).toMatchObject({ level: "高周轉", reserve: 2, releasable: 0 });
    expect(core.sStockProtection(5, 0, 0, 0)).toMatchObject({ level: "無周轉", reserve: 0, releasable: 5 });
  });

  it("人工調整量會改變預估可售至日期", () => {
    expect(core.projectedSellThroughDate("2026-09-14", 2, 5, 1)).toBe("2026-09-21");
    expect(core.projectedSellThroughDate("2026-09-14", 2, 5, 0)).toBe("近期無現場銷售");
  });

  it("一般品會依總部14／42／84天最高日速保留安全庫存", () => {
    expect(core.generalHqStockProtection(4, 26, 26, 26, 10)).toMatchObject({ reserve: 4, releasable: 0 });
  });

  it("人工新增品項保留實際日均銷售並說明安全庫存造成未供應", () => {
    const sku = "A101110";
    const hqSales = Array.from({ length: 6 }, (_, index) => ({
      warehouseCode: "T00", shipWarehouseCode: "T00", sku, date: `2026-10-${String(5 + index).padStart(2, "0")}`,
      quantity: 1, deductQuantity: 1, saleType: "銷貨", sourceOrder: `HQ-${index + 1}`
    }));
    const result = core.buildSuggestions({
      calculationMode: "formal", proposalDate: "2026-10-16", storeCodes: ["R01"],
      master: { bySku: new Map([[sku, { sku, name: "3.5尺床包 [雙層紗-森語]" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku, quantity: 6 }, { warehouseCode: "R01", sku, quantity: 0 }] },
      transfer: { records: [] },
      sales: [{ maxDate: "2026-10-12", records: [
        { warehouseCode: "R01", shipWarehouseCode: "R01", sku, date: "2026-09-06", quantity: 1, deductQuantity: 1, saleType: "銷貨", sourceOrder: "R01-1" },
        { warehouseCode: "R01", shipWarehouseCode: "R01", sku, date: "2026-10-07", quantity: 1, deductQuantity: 1, saleType: "銷貨", sourceOrder: "R01-2" },
        ...hqSales
      ], takeRecords: [] }]
    });
    expect(result.regularRows).toHaveLength(0);
    expect(result.shortageRows[0]).toMatchObject({ storeCode: "R01", sku, demandQuantity: 1, allocatedQuantity: 0, unfilledQuantity: 1 });
    expect(result.shortageRows[0].systemDecisionReason).toContain("總倉不足，未供應；總需求1件");
    expect(result.shortageRows[0].systemDecisionReason).toContain("總部安全庫存保留6件");
    const fact = result.manualItemFacts.find((row) => row.storeCode === "R01" && row.sku === sku);
    expect(fact.dailyUsage).toBeCloseTo(2 / 42);
    expect(fact.systemProjection).not.toBe("近期無現場銷售");
    expect(fact.systemReason).toContain("總倉可釋出0件");
  });

  it("總倉只能配出部分需求時明列總需求與部分供應", () => {
    const sku = "A-PARTIAL";
    const records = [
      ...Array.from({ length: 6 }, (_, index) => ({ warehouseCode: "R01", shipWarehouseCode: "R01", sku, date: `2026-10-${String(5 + index).padStart(2, "0")}`, quantity: 1, deductQuantity: 1, saleType: "銷貨", sourceOrder: `R-${index}` })),
      ...Array.from({ length: 6 }, (_, index) => ({ warehouseCode: "T00", shipWarehouseCode: "T00", sku, date: `2026-10-${String(5 + index).padStart(2, "0")}`, quantity: 1, deductQuantity: 1, saleType: "銷貨", sourceOrder: `H-${index}` }))
    ];
    const result = core.buildSuggestions({
      calculationMode: "formal", proposalDate: "2026-10-16", storeCodes: ["R01"],
      master: { bySku: new Map([[sku, { sku, name: "一般補貨測試品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku, quantity: 7 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-10-12", records, takeRecords: [] }]
    });
    expect(result.regularRows[0]).toMatchObject({ rawNeed: 2, suggestedQuantity: 1 });
    expect(result.regularRows[0].systemDecisionReason).toContain("總倉不足，部分供應1件／總需求2件");
  });

  it("單人被套各材質前2名可進入非必要建議區", () => {
    const products = ["A1", "A2", "A3"].map((sku) => [sku, { sku, name: `天絲單人薄被套${sku}`, style1: "被套" }]);
    const records = [3, 2, 1].map((quantity, index) => ({ warehouseCode: "R00", shipWarehouseCode: "R00", sku: `A${index + 1}`, date: "2026-09-14", quantity, deductQuantity: quantity, saleType: "銷貨" }));
    const result = core.buildSuggestions({
      storeCodes: ["R00"], master: { bySku: new Map(products) },
      inventory: { records: [{ warehouseCode: "T00", sku: "A1", quantity: 2 }, { warehouseCode: "T00", sku: "A2", quantity: 2 }] },
      transfer: { records: [] }, sales: [{ maxDate: "2026-09-14", records, takeRecords: [] }]
    });
    expect(result.specialStockRows.map((row) => row.sku)).toEqual(["A1", "A2"]);
    expect(result.specialStockRows.every((row) => row.itemType === "special_stock")).toBe(true);
  });
});

describe("ERP調撥輸出", () => {
  function fakeXlsx() {
    const sheets = {};
    return { utils: {
      book_new: () => ({ SheetNames: [], Sheets: sheets }),
      json_to_sheet: (rows) => ({ rows }),
      book_append_sheet: (workbook, sheet, name) => { workbook.SheetNames.push(name); workbook.Sheets[name] = sheet; }
    } };
  }

  it("以總部核准、門市確認、系統建議的順序輸出所有最終核准品項", () => {
    const workbook = core.buildErpWorkbook([
      { store_code: "R00", sku: "HQ", product_name: "總部改量", item_type: "regular", suggested_quantity: 1, store_confirmed_quantity: 2, hq_approved_quantity: 3 },
      { store_code: "R00", sku: "STORE", product_name: "門市改量但總部未另存", item_type: "regular", suggested_quantity: 1, store_confirmed_quantity: 2, hq_approved_quantity: null },
      { store_code: "R00", sku: "PASS", product_name: "未改量直接核准", item_type: "regular", suggested_quantity: 1, store_confirmed_quantity: null, hq_approved_quantity: null },
      { store_code: "R01", sku: "OTHER", product_name: "其它門市", item_type: "regular", suggested_quantity: 9, store_confirmed_quantity: 9, hq_approved_quantity: 9 }
    ], fakeXlsx(), "R00");
    expect(workbook.Sheets["通用貨品數量"].rows.map((row) => [row.貨號, row.數量])).toEqual([
      ["HQ", 3], ["STORE", 2], ["PASS", 1]
    ]);
  });

  it("保留人工新增與同品號合併，排除各階段明確改為0的品項", () => {
    const workbook = core.buildErpWorkbook([
      { store_code: "R00", sku: "A001", product_name: "總部已移除", item_type: "regular", suggested_quantity: 2, store_confirmed_quantity: 2, hq_approved_quantity: 0 },
      { store_code: "R00", sku: "A002", product_name: "門市已移除", item_type: "regular", suggested_quantity: 2, store_confirmed_quantity: 0, hq_approved_quantity: null },
      { store_code: "R00", sku: "M001", product_name: "人工新增品項", item_type: "regular", hq_approved_quantity: 2 },
      { store_code: "R00", sku: "M001", product_name: "人工新增品項", item_type: "activity_gift", suggested_quantity: 1, hq_approved_quantity: null },
      { store_code: "R01", sku: "B001", product_name: "其它門市品項", item_type: "regular", hq_approved_quantity: 3 }
    ], fakeXlsx(), "R00");
    expect(workbook.Sheets["通用貨品數量"].rows).toEqual([
      { 貨號: "M001", 品名: "人工新增品項", 顏色: "", 尺碼: "", 數量: 3, 價格: "", 備註: "一般補貨＋活動／贈品", 倉庫: "" }
    ]);
  });
});

describe("展示與最低庫存管理規則", () => {
  it("6×7尺天絲、華爾紗、純棉及精梳純棉薄被套採可售最低庫存1件", () => {
    for (const record of [
      { name: "6×7尺天絲薄被套 [夏夜]" },
      { name: "6×7尺薄被套華爾紗 [禾隅]" },
      { name: "6×7尺薄被套 [野花草] 純棉" },
      { name: "6×7尺薄被套 [橡實]", mainCategory: "寢具_精梳純棉" }
    ]) expect(core.stockRule(record)).toMatchObject({ role: "可售最低庫存", quantity: 1, scope: "近42天有該品號現場銷售的營運門市" });
  });

  it("6×7尺雙層紗或長絨棉薄被套仍為不可售展示1件", () => {
    expect(core.stockRule({ sku: "B103100-1", name: "6×7尺薄被套 [雙層紗-櫻染 A](S)", mainCategory: "寢具_長絨棉" })).toMatchObject({ role: "不可售展示", quantity: 1, scope: "R00、R06" });
  });

  it("新版薄被套規則仍沿用集中規則中的舊名稱設定", () => {
    const managed = { rules: [{ name: "6×7尺雙人薄被套天絲／華爾紗", enabled: true, scope: "R01", inventoryRole: "可售最低庫存", quantity: 2, priority: 110 }] };
    expect(core.stockRule({ name: "6×7尺薄被套 [橡實]", mainCategory: "寢具_精梳純棉" }, managed)).toMatchObject({ quantity: 2, scope: "R01" });
  });

  it("管理前台設定會取代程式預設量與適用門市", () => {
    const managed = { rules: [{ name: "獨立5尺商品", enabled: true, scope: "R01", inventoryRole: "不可售展示", quantity: 2, priority: 120 }] };
    expect(core.stockRule({ name: "天絲床包 獨立5尺" }, managed)).toMatchObject({ role: "不可售展示", quantity: 2, scope: "R01" });
  });

  it("前台新增的無尺寸配件規則可直接命中一般配件", () => {
    const managed = { rules: [
      { name: "枕頭／枕芯", enabled: true, scope: "R00、R06", inventoryRole: "不可售展示", quantity: 2, priority: 80 },
      { name: "無尺寸配件", enabled: true, scope: "全部有銷售資料的營運門市", matchText: "配件|無尺寸", inventoryRole: "不可售展示", quantity: 1, priority: 50 }
    ] };
    expect(core.stockRule({ name: "一般收納小配件", mainCategory: "配件", size: "" }, managed)).toMatchObject({ name: "無尺寸配件", quantity: 1 });
    expect(core.stockRule({ name: "人體工學枕芯 40×70cm", mainCategory: "配件", size: "40×70cm" }, managed)).toMatchObject({ name: "枕頭／枕芯", quantity: 2 });
  });

  it("新自訂規則依商品大類、尺寸屬性及任一品項關鍵字判斷", () => {
    const managed = { rules: [{ name: "坐墊展示", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", itemTypeKeywords: "坐墊｜椅墊", scope: "R01", inventoryRole: "不可售展示", quantity: 1, priority: 90 }] };
    expect(core.stockRule({ name: "舒適椅墊", mainCategory: "配件" }, managed)).toMatchObject({ name: "坐墊展示", scope: "R01" });
    expect(core.stockRule({ name: "浴巾", mainCategory: "配件" }, managed)).toBeNull();
  });

  it("總部通用規則可用ERP品號精準命中多個品項", () => {
    const managed = { rules: [{ name: "指定贈品不展示", enabled: true, conditionMode: "structured", exactSkus: "N00126,N00127", productCategory: "全部", sizeAttribute: "全部", itemTypeKeywords: "", scope: "R00、R06", inventoryRole: "排除規則", quantity: 0, priority: 151 }] };
    expect(core.stockRule({ sku: "N00126", name: "指定品項一" }, managed)).toMatchObject({ name: "指定贈品不展示", role: "排除規則" });
    expect(core.stockRule({ sku: "N00127", name: "指定品項二" }, managed)).toMatchObject({ name: "指定贈品不展示", role: "排除規則" });
    expect(core.stockRule({ sku: "N0012", name: "相似但不同品項" }, managed)).toBeNull();
  });

  it("4.5×6.5尺兩用被套即使品名含枕套也不誤列展示", () => {
    const managed = { rules: [{ name: "無尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", itemTypeKeywords: "", scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 60 }] };
    for (const record of [
      { sku: "B51326", name: "4.5X6.5尺兩用被套[綠霧森林] 60S(含枕套x1)(S)" },
      { sku: "B51341", name: "4.5X6.5尺兩用被套[鯨語 A] 60S(含枕套x1)" }
    ]) expect(core.stockRule(record, managed)).toBeNull();
  });

  it("門市單品展示例外會取代總部通用展示量", () => {
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R06"],
      master: { bySku: new Map([["G10009", { sku: "G10009", name: "灰鵝絨軟枕", mainCategory: "枕頭" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "G10009", quantity: 20 }] }, transfer: { records: [] },
      storeDisplayExceptions: [{ storeCode: "R06", sku: "G10009", displayQuantity: 6, enabled: true }],
      sales: [{ maxDate: "2026-09-13", records: [], takeRecords: [] }]
    });
    expect(result.regularRows[0]).toMatchObject({ storeCode: "R06", sku: "G10009", displayQuantity: 6, displayGap: 6, suggestedQuantity: 6 });
  });

  it("42天銷售為0時不補可售最低庫存，但仍補不可售展示", () => {
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R00"],
      master: { bySku: new Map([
        ["A44394", { sku: "A44394", name: "獨立7尺純棉床包" }],
        ["G10009", { sku: "G10009", name: "灰鵝絨軟枕", mainCategory: "枕頭" }]
      ]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "A44394", quantity: 10 }, { warehouseCode: "T00", sku: "G10009", quantity: 10 }] },
      transfer: { records: [] }, sales: [{ maxDate: "2026-09-13", records: [], takeRecords: [] }]
    });
    expect(result.regularRows.some((row) => row.sku === "A44394")).toBe(false);
    expect(result.regularRows.find((row) => row.sku === "G10009")).toMatchObject({ displayQuantity: 2, suggestedQuantity: 2 });
  });

  it("S品總倉扣除提交與周轉保留後無可釋出量時取消展示需求", () => {
    const result = core.buildSuggestions({
      calculationMode: "formal", proposalDate: "2026-09-13", storeCodes: ["R00"],
      master: { bySku: new Map([["B103100-1", { sku: "B103100-1", name: "6×7尺薄被套 [雙層紗-櫻染 A](S)", sellThroughStop: true }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "B103100-1", quantity: 1 }] },
      transfer: { records: [{ documentCode: "AT-1", status: "提交", sourceWarehouseCode: "T00", destinationWarehouseCode: "R00", sku: "B103100-1", quantity: 1 }] },
      sales: [{ maxDate: "2026-09-13", records: [], takeRecords: [] }]
    });
    expect(result.regularRows).toHaveLength(0);
    expect(result.shortageRows).toHaveLength(0);
    expect(result.comparisonFacts[0]).toMatchObject({ sku: "B103100-1", displayQuantity: 0 });
    expect(result.comparisonFacts[0].ruleSummary).toContain("S品總倉無可釋出量");
  });

  it("D101094總倉為0時不會產生S品展示調撥需求", () => {
    expect(core.stockRule({ sku: "D101094", name: "60支天絲枕套1入 [測試花色](S)", mainCategory: "枕套", sellThroughStop: true }))
      .toMatchObject({ name: "枕套1入／單入", role: "不可售展示", quantity: 2 });
    const result = core.buildSuggestions({
      calculationMode: "formal", proposalDate: "2026-09-29", storeCodes: ["R00"],
      master: { bySku: new Map([["D101094", { sku: "D101094", name: "60支天絲枕套1入 [測試花色](S)", mainCategory: "枕套", sellThroughStop: true }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "D101094", quantity: 0 }] },
      transfer: { records: [] }, sales: [{ maxDate: "2026-09-29", records: [], takeRecords: [] }]
    });
    expect(result.regularRows).toHaveLength(0);
    expect(result.shortageRows).toHaveLength(0);
  });

  it("毛巾、浴巾與手巾可穩定命中無尺寸配件規則", () => {
    const managed = { rules: [{ name: "無尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", itemTypeKeywords: "", scope: "R00", inventoryRole: "不可售展示", quantity: 1, priority: 50 }] };
    for (const name of ["純棉毛巾", "長絨棉浴巾", "隨身手巾"]) expect(core.stockRule({ name }, managed)).toMatchObject({ name: "無尺寸配件", quantity: 1 });
  });

  it("家飾配件可依實際尺寸差異命中有尺寸或無尺寸展示規則", () => {
    const managed = { rules: [
      { name: "有尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "有尺寸", itemTypeKeywords: "", scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 70 },
      { name: "無尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", itemTypeKeywords: "", scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 60 }
    ] };
    for (const record of [
      { sku: "L50037", name: "26ss 熊冷墊-單人 [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "L50038", name: "26ss 熊冷墊-雙人 [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "L50039", name: "26ss 熊冷墊-加大 [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "L50040", name: "26ss 熊冷墊-特大 [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "L50041", name: "26ss 熊冷墊-沙發70×70cm [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "L50042", name: "26ss 熊冷墊-沙發70×120cm [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "L50043", name: "26ss 熊冷墊-沙發70×180cm [Soft Beige]", mainCategory: "床墊", size: "均碼" },
      { sku: "F13053", name: "PINGU™ x 熊冷被(大) [Let’s Go Fishing]", mainCategory: "家飾品", size: "均碼" },
      { sku: "F13058", name: "26ss 熊冷被 [Soft Beige]", mainCategory: "家飾品", size: "均碼" },
      { sku: "F13059", name: "春浪 x 熊冷涼毯", mainCategory: "家飾品", size: "均碼" },
      { sku: "L67010", name: "四層紗四季蓋毯 [縱谷]", mainCategory: "家飾品", size: "均碼" },
      { sku: "S22094", name: "足底紓壓室內鞋 [米色M號]", mainCategory: "家飾品", size: "均碼" }
    ]) expect(core.stockRule(record, managed)).toMatchObject({ name: "有尺寸配件", quantity: 1 });

    for (const record of [
      { sku: "L64027", name: "沐浴擦澡球 [杏色]", mainCategory: "其他", size: "均碼" },
      { sku: "L64028", name: "沐浴擦澡球 [灰色]", mainCategory: "其他", size: "均碼" },
      { sku: "L67012", name: "中筒襪S", mainCategory: "鞋襪", size: "均碼" },
      { sku: "L67013", name: "中筒襪M", mainCategory: "鞋襪", size: "均碼" },
      { sku: "L67014", name: "中筒襪L", mainCategory: "鞋襪", size: "均碼" },
      { sku: "N00097", name: "造型髮帶", mainCategory: "", size: "均碼" },
      { sku: "N44031", name: "抗菌洗衣膠囊", mainCategory: "其他", size: "均碼" },
      { sku: "N44032", name: "香氛洗衣膠囊", mainCategory: "", size: "均碼" },
      { sku: "H20054", name: "抗菌純棉雙面兒童睡袋", mainCategory: "睡袋", size: "均碼" },
      { sku: "H20055", name: "抗菌純棉雙面兒童睡袋", mainCategory: "睡袋", size: "均碼" },
      { sku: "H20056", name: "抗菌純棉雙面兒童睡袋", mainCategory: "睡袋", size: "均碼" },
      { sku: "H20057", name: "抗菌純棉雙面兒童睡袋", mainCategory: "睡袋", size: "均碼" },
      { sku: "L63001-1", name: "聯名品牌眼罩 [夏日蔚藍]", mainCategory: "家飾品", size: "均碼" },
      { sku: "L63004", name: "聯名品牌束口袋 [夏日蔚藍]", mainCategory: "家飾品", size: "均碼" },
      { sku: "L67003", name: "可水洗鞋袋 [野花草]", mainCategory: "家飾品", size: "均碼" },
      { sku: "L66004", name: "伸縮票卡零錢包", mainCategory: "家飾品", size: "均碼" },
      { sku: "N43003", name: "香氛空氣噴霧 100ml", mainCategory: "家飾品", size: "均碼" }
    ]) expect(core.stockRule(record, managed)).toMatchObject({ name: "無尺寸配件", quantity: 1 });
  });

  it("D101087-N以枕套商品本身判斷，不因說明含被套而被排除", () => {
    const managed = { rules: [
      { name: "枕套2入組", enabled: true, scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 80 },
      { name: "無尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 50 }
    ] };
    expect(core.stockRule({ sku: "D101087-N", name: "枕套2入(刺繡同被套)", mainCategory: "枕套", size: "均碼" }, managed))
      .toMatchObject({ name: "枕套2入組", role: "不可售展示", quantity: 1 });
  });

  it("特殊展示與單店地墊不會被一般配件規則擴大套用", () => {
    const managed = { rules: [
      { name: "有尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "有尺寸", itemTypeKeywords: "", scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 70 },
      { name: "無尺寸配件", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", itemTypeKeywords: "", scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 60 }
    ] };
    expect(core.stockRule({ sku: "C41384", name: "拍照樣品 [熊冷枕頭套]", mainCategory: "家飾品" }, managed)).toBeNull();
    expect(core.stockRule({ sku: "SPL50037", name: "熊冷墊-單人 展示品", mainCategory: "家飾品" }, managed)).toBeNull();
    expect(core.stockRule({ sku: "T20003", name: "印度手工編織門口地墊 [黑色]", mainCategory: "家飾品", size: "均碼" }, managed)).toBeNull();
  });

  it("G10009軟枕及商品大類為枕頭的品項列不可售展示2件", () => {
    expect(core.stockRule({ sku: "G10009", name: "灰鵝絨軟枕", mainCategory: "枕頭" })).toMatchObject({ name: "枕頭／枕芯", role: "不可售展示", quantity: 2, scope: "R00、R06" });
    expect(core.stockRule({ sku: "G40025", name: "石墨烯機能寢具", mainCategory: "枕頭" })).toMatchObject({ name: "枕頭／枕芯", quantity: 2 });
  });

  it("棉被與被子只有6×7尺列不可售展示", () => {
    const managed = { rules: [{ name: "有尺寸配件", enabled: true, scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 70 }] };
    expect(core.stockRule({ name: "6×7尺法國灰鵝絨夏季被" }, managed)).toMatchObject({ name: "有尺寸配件", role: "不可售展示", quantity: 1 });
    expect(core.stockRule({ name: "4.5×6.5尺石墨烯機能被" }, managed)).toBeNull();
    expect(core.stockRule({ name: "8×7尺法國灰鵝絨夏季被" }, managed)).toBeNull();
  });

  it("不可售展示不會算入可售至，8×7尺被子不會多補展示", () => {
    const managed = { rules: [{ name: "有尺寸配件", enabled: true, scope: "R00、R06", inventoryRole: "不可售展示", quantity: 1, priority: 70 }] };
    const products = new Map([
      ["F13007", { sku: "F13007", name: "6×7尺法國灰鵝絨夏季被" }],
      ["F14007", { sku: "F14007", name: "8×7尺法國灰鵝絨夏季被" }]
    ]);
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R00"], master: { bySku: products },
      inventory: { records: [
        { warehouseCode: "T00", sku: "F13007", quantity: 2 }, { warehouseCode: "R00", sku: "F13007", quantity: 0 },
        { warehouseCode: "T00", sku: "F14007", quantity: 2 }, { warehouseCode: "R00", sku: "F14007", quantity: 0 }
      ] }, transfer: { records: [] }, storeInventory: managed,
      sales: [{ maxDate: "2026-09-13", records: [
        { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "F13007", date: "2026-09-13", quantity: 1, deductQuantity: 1, saleType: "銷貨" },
        { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "F14007", date: "2026-09-13", quantity: 1, deductQuantity: 1, saleType: "銷貨" }
      ], takeRecords: [] }]
    });
    const sixBySeven = result.regularRows.find((row) => row.sku === "F13007");
    const eightBySeven = result.regularRows.find((row) => row.sku === "F14007");
    expect(sixBySeven).toMatchObject({ displayGap: 1, sellableNeed: 1, suggestedQuantity: 2 });
    expect(eightBySeven).toMatchObject({ displayGap: 0, sellableNeed: 1, suggestedQuantity: 1 });
    expect(sixBySeven.systemSellThroughDate).toBe(eightBySeven.systemSellThroughDate);
  });

  it("不可售展示缺口與可售需求會分開相加", () => {
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R00"],
      master: { bySku: new Map([["D001", { sku: "D001", name: "5尺展示商品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "D001", quantity: 20 }, { warehouseCode: "R00", sku: "D001", quantity: 0 }] },
      transfer: { records: [] },
      sales: [{ maxDate: "2026-09-13", records: [{ warehouseCode: "R00", shipWarehouseCode: "R00", sku: "D001", date: "2026-09-13", quantity: 6, deductQuantity: 6, saleType: "銷貨" }], takeRecords: [] }]
    });
    expect(result.regularRows[0]).toMatchObject({ displayGap: 1, sellableNeed: 2, rawNeed: 3, suggestedQuantity: 3 });
  });

  it("前台設定排除規則後不會進入一般調撥建議", () => {
    const result = core.buildSuggestions({
      storeCodes: ["R00"],
      master: { bySku: new Map([["X001", { sku: "X001", name: "測試椅墊", mainCategory: "配件" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "X001", quantity: 10 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-14", records: [{ warehouseCode: "R00", shipWarehouseCode: "R00", sku: "X001", date: "2026-09-14", quantity: 4, deductQuantity: 4, saleType: "銷貨" }], takeRecords: [] }],
      storeInventory: { rules: [{ name: "排除測試椅墊", enabled: true, conditionMode: "structured", productCategory: "配件", sizeAttribute: "無尺寸", itemTypeKeywords: "椅墊", scope: "R00", inventoryRole: "排除規則", quantity: 0, priority: 200 }] }
    });
    expect(result.regularRows).toHaveLength(0);
  });
});

describe("提袋耗材模型", () => {
  it("累積4個可信週次後依門檻以100個為單位建議", () => {
    const history = ["2026-09-07", "2026-08-31", "2026-08-24", "2026-08-17"].map((snapshotDate) => ({ snapshot_date: snapshotDate, store_code: "R00", sku: "P11041", current_quantity: 10, weekly_consumption: 60, trusted: 1 }));
    const result = core.buildSuggestions({
      storeCodes: ["R00"], master: { bySku: new Map() },
      inventory: { records: [{ warehouseCode: "T00", sku: "P11041", quantity: 1000 }, { warehouseCode: "R00", sku: "P11041", quantity: 40 }] },
      transfer: { records: [] }, sales: [{ maxDate: "2026-09-14", records: [], takeRecords: [] }], consumableHistory: history
    });
    expect(result.consumableRows).toHaveLength(1);
    expect(result.consumableRows[0]).toMatchObject({ sku: "P11041", suggestedQuantity: 200, itemType: "consumable" });
    expect(result.consumableRows[0].suggestedQuantity % 100).toBe(0);
  });

  it("排除周調撥品號不建立耗材建議但仍保留週快照", () => {
    const history = ["2026-09-07", "2026-08-31", "2026-08-24", "2026-08-17"].map((snapshotDate) => ({ snapshot_date: snapshotDate, store_code: "R00", sku: "P11041", current_quantity: 10, weekly_consumption: 60, trusted: 1 }));
    const result = core.buildSuggestions({
      storeCodes: ["R00"], master: { bySku: new Map() },
      inventory: { records: [{ warehouseCode: "T00", sku: "P11041", quantity: 1000 }, { warehouseCode: "R00", sku: "P11041", quantity: 40 }] },
      transfer: { records: [] }, sales: [{ maxDate: "2026-09-14", records: [], takeRecords: [] }], consumableHistory: history,
      storeInventory: { transferExclusions: [{ sku: "P11041", productName: "大提袋", enabled: true }] }
    });
    expect(result.consumableRows).toHaveLength(0);
    expect(result.consumableSnapshots).toHaveLength(3);
  });

  it("歷史不足4週時只保存快照、不自動建議", () => {
    const result = core.buildSuggestions({
      storeCodes: ["R00"], master: { bySku: new Map() },
      inventory: { records: [{ warehouseCode: "T00", sku: "P11041", quantity: 1000 }, { warehouseCode: "R00", sku: "P11041", quantity: 0 }] },
      transfer: { records: [] }, sales: [{ maxDate: "2026-09-14", records: [], takeRecords: [] }], consumableHistory: []
    });
    expect(result.consumableRows).toHaveLength(0);
    expect(result.consumableSnapshots).toHaveLength(3);
  });
});

describe("整體行銷策略與活動贈品", () => {
  const fakeXlsx = { utils: { sheet_to_json: (sheet) => sheet.rows } };

  it("會辨識仍在進行中的贈品期間與貨號", () => {
    const workbook = {
      SheetNames: ["官網銷售波段"],
      Sheets: { "官網銷售波段": { rows: [["09/06 - Apple聯名天絲上市；購買四件組贈送隨身鏡\n贈品貨號：N00144"]] } }
    };
    const result = core.parseMarketingWorkbook(workbook, fakeXlsx, "2026-09-14");
    expect(result.giftActivities).toHaveLength(1);
    expect(result.giftActivities[0].giftSkus).toEqual(["N00144"]);
    expect(result.giftActivities[0].endDate).toBe("2026-09-30");
  });

  it("會解析滿額門檻與不累贈規則", () => {
    const workbook = {
      SheetNames: ["門市銷售波段"],
      Sheets: { "門市銷售波段": { rows: [["09/01-09/30 消費滿3,000元贈隨身鏡乙個（不累贈） 贈品貨號：N00144"]] } }
    };
    const activity = core.parseMarketingWorkbook(workbook, fakeXlsx, "2026-09-14").giftActivities[0];
    expect(activity.thresholdType).toBe("amount");
    expect(activity.thresholdValue).toBe(3000);
    expect(activity.cumulative).toBe(false);
  });

  it("會分辨指定類別小計與指定類別加全單門檻", () => {
    const workbook = {
      SheetNames: ["門市銷售波段"],
      Sheets: { "門市銷售波段": { rows: [["09/01-09/30 指定類別：天絲 消費滿3,000元贈品 贈品貨號：N00144\n09/01-09/30 購買長絨棉類別且全單滿3,500元贈品 贈品貨號：N00145"]] } }
    };
    const activities = core.parseMarketingWorkbook(workbook, fakeXlsx, "2026-09-14").giftActivities;
    expect(activities[0]).toMatchObject({ scopeType: "category", scopeTargets: ["天絲"], thresholdBasis: "scoped_subtotal" });
    expect(activities[1]).toMatchObject({ scopeType: "category", scopeTargets: ["長絨棉"], thresholdBasis: "order_total" });
  });

  it("會解析含門市前綴、時間與多層贈品條件，且不混入同格官網活動", () => {
    const workbook = {
      SheetNames: ['26"整體行銷策略_官網+平台'],
      Sheets: { '26"整體行銷策略_官網+平台': { rows: [[
        "門市：10/02 10:00 - 11/2 23:59\n官網：10/02 10:00 - 11/3 09:59\n\n*全館消費滿$3,000贈Second Morning髮帶1入(不挑款)｜贈品貨號：N00139\n*滿$4,500贈Second Morning萬年曆1入｜贈品貨號：N00157\n以上不累贈\n\n*Apple聯名天絲上市9折 / 購買Apple四件組贈聯名隨身鏡乙組(不累贈)｜贈品貨號：N00144"
      ]] } }
    };
    const activities = core.parseMarketingWorkbook(workbook, fakeXlsx, "2026-10-12").giftActivities;
    expect(activities.map((activity) => activity.giftSkus[0])).toEqual(["N00139", "N00157", "N00144"]);
    expect(activities[0]).toMatchObject({ startDate: "2026-10-02", endDate: "2026-11-02", thresholdType: "amount", thresholdValue: 3000, cumulative: false, scopeType: "all" });
    expect(activities[1]).toMatchObject({ thresholdType: "amount", thresholdValue: 4500, cumulative: false, scopeType: "all" });
    expect(activities[2]).toMatchObject({ cumulative: false, scopeType: "product", scopeTargets: ["Apple四件組"] });
  });

  it("同一儲存格的每個贈品會綁定各自最近的門檻", () => {
    const workbook = {
      SheetNames: ["門市銷售波段"],
      Sheets: { "門市銷售波段": { rows: [["10/01-10/31 滿3,000元贈品 贈品貨號：N00139\n滿4,500元贈品 贈品貨號：N00157"]] } }
    };
    const activities = core.parseMarketingWorkbook(workbook, fakeXlsx, "2026-10-12").giftActivities;
    expect(activities).toHaveLength(2);
    expect(activities.map((activity) => activity.thresholdValue)).toEqual([3000, 4500]);
  });

  it("活動贈品獨立估算，不會併入一般補貨", () => {
    const gift = { sku: "N00144", name: "聯名隨身鏡", size: "", style1: "贈品" };
    const result = core.buildSuggestions({
      storeCodes: ["R00"],
      master: { bySku: new Map([["N00144", gift]]) },
      inventory: { records: [
        { warehouseCode: "T00", sku: "N00144", quantity: 10 },
        { warehouseCode: "R00", sku: "N00144", quantity: 0 }
      ] },
      transfer: { records: [] },
      sales: [{ maxDate: "2026-09-14", records: [
        { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "N00144", date: "2026-09-10", quantity: 3, deductQuantity: 3, saleType: "銷貨" }
      ], takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-06", endDate: "2026-09-30", giftSkus: ["N00144"] }], warnings: [] }
    });
    expect(result.regularRows).toHaveLength(0);
    expect(result.activityRows).toHaveLength(1);
    expect(result.activityRows[0].itemType).toBe("activity_gift");
    expect(result.activityRows[0].suggestedQuantity).toBe(2);
  });

  it("排除周調撥品號不建立活動贈品建議", () => {
    const result = core.buildSuggestions({
      storeCodes: ["R00"], master: { bySku: new Map([["N00144", { sku: "N00144", name: "聯名隨身鏡", style1: "贈品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "N00144", quantity: 10 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-14", records: [], takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-06", endDate: "2026-09-30", giftSkus: ["N00144"] }], warnings: [] },
      storeInventory: { transferExclusions: [{ sku: "N00144", productName: "聯名隨身鏡", enabled: true }] }
    });
    expect(result.activityRows).toHaveLength(0);
    expect(result.rows).toHaveLength(0);
  });

  it("以門市POS平均客單與實際達標率預估贈品", () => {
    const sales = [4000, 3500, 2000, 1000].map((amount, index) => ({
      warehouseCode: "R00", shipWarehouseCode: "R00", sku: `P${index}`, date: `2026-09-${String(10 + index).padStart(2, "0")}`,
      transactionTimestamp: `2026-09-${String(10 + index).padStart(2, "0")}T10:00:00`, quantity: 1, deductQuantity: 1,
      actualAmount: amount, posOrder: `POS${index}`, saleType: "銷貨"
    }));
    const result = core.buildSuggestions({
      storeCodes: ["R00"],
      master: { bySku: new Map([["N00144", { sku: "N00144", name: "聯名隨身鏡", style1: "贈品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "N00144", quantity: 10 }] },
      transfer: { records: [] },
      sales: [{ maxDate: "2026-09-14", records: sales, takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-01", endDate: "2026-09-30", giftSkus: ["N00144"], thresholdType: "amount", thresholdValue: 3000, giftQuantity: 1, cumulative: false, thresholdText: "滿3,000元" }], warnings: [] }
    });
    expect(result.activityRows[0].averageTicket).toBe(2625);
    expect(result.activityRows[0].eligibleRate).toBe(.5);
    expect(result.activityRows[0].forecastOrders).toBe(2);
    expect(result.activityRows[0].suggestedQuantity).toBe(1);
  });

  it("本批到店日晚於活動結束日時保留稽核列但不建立調撥品項", () => {
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R00"],
      master: { bySku: new Map([["N00111", { sku: "N00111", name: "活動贈品", style1: "贈品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "N00111", quantity: 100 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-13", records: [{ warehouseCode: "R00", shipWarehouseCode: "R00", sku: "N00111", date: "2026-09-13", quantity: 14, deductQuantity: 14, saleType: "銷貨" }], takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-01", endDate: "2026-09-14", giftSkus: ["N00111"], scopeType: "all", scopeLabel: "全館", thresholdBasis: "order_total", thresholdBasisLabel: "整張訂單", thresholdType: "manual", thresholdText: "門檻需人工確認" }], warnings: [] }
    });
    expect(result.activityRows[0]).toMatchObject({ currentArrivalDate: "2026-09-16", effectiveDays: 0, suggestedQuantity: 0 });
    expect(result.rows.some((row) => row.itemType === "activity_gift")).toBe(false);
  });

  it("前一輪活動贈品只保障到活動結束日", () => {
    const result = core.buildSuggestions({
      proposalDate: "2026-09-04", storeCodes: ["R00"],
      master: { bySku: new Map([["N00111", { sku: "N00111", name: "活動贈品", style1: "贈品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "N00111", quantity: 100 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-04", records: [{ warehouseCode: "R00", shipWarehouseCode: "R00", sku: "N00111", date: "2026-09-04", quantity: 21, deductQuantity: 21, saleType: "銷貨" }], takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-01", endDate: "2026-09-14", giftSkus: ["N00111"], scopeType: "all", scopeLabel: "全館", thresholdBasis: "order_total", thresholdBasisLabel: "整張訂單", thresholdType: "manual", thresholdText: "門檻需人工確認" }], warnings: [] }
    });
    expect(result.activityRows[0]).toMatchObject({ currentArrivalDate: "2026-09-09", effectiveDays: 6 });
    expect(result.activityRows[0].ruleSummary).toContain("至2026-09-14");
  });

  it("指定類別活動只使用命中類別的訂單", () => {
    const sales = [
      { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "T001", date: "2026-09-13", quantity: 1, deductQuantity: 1, actualAmount: 4000, posOrder: "A", saleType: "銷貨" },
      { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "C001", date: "2026-09-13", quantity: 1, deductQuantity: 1, actualAmount: 9000, posOrder: "B", saleType: "銷貨" }
    ];
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R00"],
      master: { bySku: new Map([["T001", { sku: "T001", name: "天絲床包", mainCategory: "天絲" }], ["C001", { sku: "C001", name: "純棉床包", mainCategory: "純棉" }], ["N00111", { sku: "N00111", name: "贈品", style1: "贈品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "N00111", quantity: 100 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-13", records: sales, takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-01", endDate: "2026-09-30", giftSkus: ["N00111"], scopeType: "category", scopeLabel: "指定類別：天絲", scopeTargets: ["天絲"], thresholdBasis: "scoped_subtotal", thresholdBasisLabel: "只計指定範圍小計", thresholdType: "amount", thresholdValue: 3000, giftQuantity: 1, cumulative: false, thresholdText: "滿3,000元" }], warnings: [] }
    });
    expect(result.activityRows[0]).toMatchObject({ matchingOrderCount: 1, averageTicket: 4000, eligibleRate: 1, activityScope: "指定類別：天絲" });
  });

  it("指定類別且全單滿額時先命中類別再用整張訂單判斷", () => {
    const sales = [
      { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "T001", date: "2026-09-13", quantity: 1, deductQuantity: 1, actualAmount: 1000, posOrder: "A", saleType: "銷貨" },
      { warehouseCode: "R00", shipWarehouseCode: "R00", sku: "C001", date: "2026-09-13", quantity: 1, deductQuantity: 1, actualAmount: 2500, posOrder: "A", saleType: "銷貨" }
    ];
    const result = core.buildSuggestions({
      proposalDate: "2026-09-13", storeCodes: ["R00"],
      master: { bySku: new Map([["T001", { sku: "T001", name: "天絲床包", mainCategory: "天絲" }], ["C001", { sku: "C001", name: "純棉床包", mainCategory: "純棉" }], ["N00111", { sku: "N00111", name: "贈品", style1: "贈品" }]]) },
      inventory: { records: [{ warehouseCode: "T00", sku: "N00111", quantity: 100 }] }, transfer: { records: [] },
      sales: [{ maxDate: "2026-09-13", records: sales, takeRecords: [] }],
      marketing: { giftActivities: [{ startDate: "2026-09-01", endDate: "2026-09-30", giftSkus: ["N00111"], scopeType: "category", scopeLabel: "指定類別：天絲", scopeTargets: ["天絲"], thresholdBasis: "order_total", thresholdBasisLabel: "訂單含指定範圍後，以整張訂單計算", thresholdType: "amount", thresholdValue: 3000, giftQuantity: 1, cumulative: false, thresholdText: "滿3,000元" }], warnings: [] }
    });
    expect(result.activityRows[0]).toMatchObject({ matchingOrderCount: 1, averageTicket: 1000, eligibleRate: 1 });
  });
});
