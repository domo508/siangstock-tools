(function () {
  "use strict";

  const APP_VERSION = "20261214-transfer-occupied-documents-r1";
  const state = { config: null, version: 0, rules: null, dirty: false, googleTokenClient: null, googleAccessToken: "", masterBySku: null, runtimeOutdated: false, latestRuntimeVersion: "" };
  const GOOGLE_READ_SCOPE = "openid email https://www.googleapis.com/auth/drive.readonly";
  const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  const get = (selector) => document.querySelector(selector);
  const elements = {
    versionWarning: get("#version-warning"), reloadLatest: get("#reload-latest-button"),
    account: get("#account-badge"), pageStatus: get("#page-status"), suppliers: get("#supplier-rows"), units: get("#unit-rows"), stores: get("#store-rows"),
    addSupplier: get("#add-supplier"), featuredSupplierSelect: get("#featured-supplier-select"), addFeaturedSupplier: get("#add-featured-supplier"), featuredSupplierList: get("#featured-supplier-list"),
    addUnit: get("#add-unit"), addStore: get("#add-store-rule"), blacklist: get("#blacklist-input"), holidays: get("#workday-holidays"),
    accessPanel: get("#access-panel"), approvers: get("#approver-emails"), storeTransferHq: get("#store-transfer-hq-emails"), recipient: get("#notification-recipient"), retention: get("#retention-months"),
    saveAccess: get("#save-access"), accessStatus: get("#access-status"), reason: get("#change-reason"), save: get("#save-rules"), saveStatus: get("#save-status"),
    springFestivalEnabled: get("#spring-festival-enabled"), springFestivalStart: get("#spring-festival-start"), springFestivalRecovery: get("#spring-festival-recovery"), springFestivalExtraDays: get("#spring-festival-extra-days"), springFestivalLastArrival: get("#spring-festival-last-arrival"),
    puyoumaPull: get("#puyouma-pull"), puyoumaProduction: get("#puyouma-production"), puyoumaHot: get("#puyouma-hot"), puyoumaStable: get("#puyouma-stable"), puyoumaLow: get("#puyouma-low"),
    lirongPull: get("#lirong-pull"), lirongProduction: get("#lirong-production"), lirongDelivery: get("#lirong-delivery"), lirongHot: get("#lirong-hot"), lirongStable: get("#lirong-stable"), lirongLow: get("#lirong-low"),
    arrivals: Object.fromEntries(["R00", "R01", "R03", "R10", "R07", "R06"].map((code) => [code, get(`#arrival-${code}`)]))
  };

  async function checkRuntimeVersion() {
    if (!globalThis.CompanyGuidance || !(await globalThis.CompanyGuidance.ensureCurrent())) return false;
    if (state.runtimeOutdated) return false;
    try {
      const response = await fetch(`version.json?check=${Date.now()}`, { cache: "no-store", credentials: "same-origin" });
      if (!response.ok) return true;
      const manifest = await response.json();
      const latestVersion = String(manifest?.version || "").trim();
      if (!latestVersion || latestVersion === APP_VERSION) return true;
      state.runtimeOutdated = true;
      state.latestRuntimeVersion = latestVersion;
      elements.versionWarning.hidden = false;
      document.body.classList.add("runtime-outdated");
      elements.pageStatus.textContent = "已有新版規則管理頁，本分頁已停止操作；請按上方「重新載入最新版」。";
      elements.pageStatus.classList.add("error");
      return false;
    } catch (_) {
      return true;
    }
  }

  function configureReturnPath() {
    if (new URLSearchParams(location.search).get("from") !== "store-transfer") return;
    const target = "../../store-transfer/?deploy=20261214-transfer-occupied-documents-r1";
    const source = get("#source-tool-link"); const back = get("#source-back-link"); const brand = get("#tool-brand-link");
    source.href = target; source.textContent = "門市週補貨與調撥";
    back.href = target; back.textContent = "← 返回週調撥工具";
    brand.href = target;
  }

  async function request(url, options = {}) {
    const response = await fetch(url, { cache: "no-store", headers: { Accept: "application/json", "X-Procurement-Rules-Version": APP_VERSION, ...(options.body ? { "Content-Type": "application/json" } : {}) }, ...options });
    const result = await response.json().catch(() => ({ error: `HTTP ${response.status}` }));
    if (!response.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
  }
  function normalizedSku(value) { return String(value || "").normalize("NFKC").trim().toUpperCase(); }
  function waitForGoogleIdentity() {
    if (globalThis.google?.accounts?.oauth2) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const startedAt = Date.now();
      const timer = setInterval(() => {
        if (globalThis.google?.accounts?.oauth2) { clearInterval(timer); resolve(); }
        else if (Date.now() - startedAt > 10000) { clearInterval(timer); reject(new Error("Google登入程式尚未載入，請重新整理後再試。")); }
      }, 100);
    });
  }
  async function authorizeProductMaster() {
    await waitForGoogleIdentity();
    if (!state.config?.googleOAuthClientId) throw new Error("正式環境尚未設定Google OAuth用戶端。");
    if (!state.googleTokenClient) state.googleTokenClient = google.accounts.oauth2.initTokenClient({ client_id: state.config.googleOAuthClientId, scope: GOOGLE_READ_SCOPE, callback: () => {} });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Google授權逾時，請重試。")), 120000);
      state.googleTokenClient.callback = (response) => {
        clearTimeout(timer);
        if (response.error || !response.access_token) return reject(new Error(response.error_description || response.error || "Google授權失敗。"));
        state.googleAccessToken = response.access_token;
        resolve(response.access_token);
      };
      state.googleTokenClient.requestAccessToken({ prompt: state.googleAccessToken ? "" : "consent", hd: "siangapato.com.tw" });
    });
  }
  async function googleFetch(url) {
    if (!state.googleAccessToken) await authorizeProductMaster();
    let response = await fetch(url, { headers: { Authorization: `Bearer ${state.googleAccessToken}` } });
    if (response.status === 401) {
      state.googleAccessToken = "";
      await authorizeProductMaster();
      response = await fetch(url, { headers: { Authorization: `Bearer ${state.googleAccessToken}` } });
    }
    if (!response.ok) {
      let message = `Google API ${response.status}`;
      try { message = (await response.json()).error?.message || message; } catch (_error) { /* response is not JSON */ }
      throw new Error(message);
    }
    return response;
  }
  async function loadLatestProductMaster(force = false) {
    if (!force && state.masterBySku) return state.masterBySku;
    await authorizeProductMaster();
    const identity = await (await googleFetch("https://openidconnect.googleapis.com/v1/userinfo")).json();
    const identityEmail = String(identity.email || "").toLowerCase();
    if (!identityEmail.endsWith("@siangapato.com.tw") || identityEmail !== String(state.config.email || "").toLowerCase()) {
      state.googleAccessToken = "";
      throw new Error(`請使用目前工具帳號 ${state.config.email} 完成Google登入。`);
    }
    const folderId = String(state.config.fixedSources?.productMasterFolderId || "");
    if (!folderId) throw new Error("尚未設定商品主檔資料夾。");
    const query = `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`;
    const params = new URLSearchParams({ q: query, fields: "nextPageToken,files(id,name,mimeType,modifiedTime,parents)", orderBy: "modifiedTime desc", pageSize: "100", supportsAllDrives: "true", includeItemsFromAllDrives: "true" });
    const listing = await (await googleFetch(`https://www.googleapis.com/drive/v3/files?${params}`)).json();
    if (listing.nextPageToken) throw new Error("主檔資料夾檔案超過查核範圍，請先確認唯一最新版。");
    const files = listing.files || [];
    const candidates = files.filter((file) => file.mimeType === XLSX_MIME && file.parents?.length === 1 && file.parents[0] === folderId)
      .sort((left, right) => String(right.modifiedTime).localeCompare(String(left.modifiedTime)) || String(right.name).localeCompare(String(left.name), "zh-Hant"));
    if (!candidates.length) throw new Error("商品主檔資料夾中找不到Excel檔案。");
    const selected = candidates[0];
    if (candidates[1]?.modifiedTime === selected.modifiedTime) throw new Error("主檔資料夾有多份同時更新檔案，請先確認唯一最新版。");
    const buffer = await (await googleFetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(selected.id)}?alt=media&supportsAllDrives=true`)).arrayBuffer();
    const workbook = XLSX.read(buffer, { type: "array", cellDates: true, dense: true, nodim: true });
    state.masterBySku = ProcurementPlanningCore.parseProductMasterWorkbook(workbook, XLSX, { fileName: selected.name }).bySku;
    return state.masterBySku;
  }
  function markDirty() { state.dirty = true; elements.save.disabled = false; elements.saveStatus.textContent = "有尚未儲存的規則變更。"; }
  function cell(control) { const td = document.createElement("td"); td.appendChild(control); return td; }
  function input(type, value, onChange, attributes = {}) {
    const control = document.createElement("input"); control.type = type; if (type === "checkbox") control.checked = Boolean(value); else control.value = value ?? "";
    Object.entries(attributes).forEach(([key, item]) => control.setAttribute(key, String(item)));
    control.addEventListener(type === "checkbox" ? "change" : "input", () => { onChange(type === "checkbox" ? control.checked : control.value); markDirty(); }); return control;
  }
  function select(value, choices, onChange) {
    const control = document.createElement("select"); choices.forEach((choice) => { const option = document.createElement("option"); option.value = choice; option.textContent = choice; control.appendChild(option); }); control.value = value;
    control.addEventListener("change", () => { onChange(control.value); markDirty(); }); return control;
  }
  function removeButton(callback) { const button = document.createElement("button"); button.type = "button"; button.className = "table-action"; button.textContent = "刪除"; button.addEventListener("click", () => { callback(); markDirty(); render(); }); return button; }
  function ensureFeaturedSuppliers() {
    if (!Array.isArray(state.rules.featuredSuppliers)) {
      const defaults = ["普優瑪寢具有限公司", "力榮", "上林", "潤泰羽絨", "泰能脊康"];
      const supplierNames = new Set(state.rules.suppliers.map((item) => String(item.name || "").trim()));
      state.rules.featuredSuppliers = defaults.filter((name) => supplierNames.has(name));
    }
    return state.rules.featuredSuppliers;
  }
  function ensureSpringFestivalRule() {
    if (!state.rules.springFestival || typeof state.rules.springFestival !== "object") {
      state.rules.springFestival = { enabled: true, closureStart: "2027-01-16", recoveryDate: "2027-02-28", extraDays: 53 };
    }
    return state.rules.springFestival;
  }
  function renameSupplier(item, value) {
    const previousName = String(item.name || "").trim();
    item.name = value;
    const featured = ensureFeaturedSuppliers();
    const featuredIndex = featured.indexOf(previousName);
    if (featuredIndex >= 0) featured[featuredIndex] = value;
  }
  function removeSupplier(index) {
    const removedName = String(state.rules.suppliers[index]?.name || "").trim();
    state.rules.suppliers.splice(index, 1);
    state.rules.featuredSuppliers = ensureFeaturedSuppliers().filter((name) => name !== removedName);
  }
  function renderFeaturedSuppliers() {
    const supplierNames = state.rules.suppliers.map((item) => String(item.name || "").trim()).filter(Boolean);
    const validNames = new Set(supplierNames);
    const featured = [...new Set(ensureFeaturedSuppliers().map((name) => String(name || "").trim()).filter((name) => validNames.has(name)))];
    state.rules.featuredSuppliers = featured;
    const available = supplierNames.filter((name) => !featured.includes(name));
    const options = document.createDocumentFragment();
    available.forEach((name) => { const option = document.createElement("option"); option.value = name; option.textContent = name; options.appendChild(option); });
    elements.featuredSupplierSelect.replaceChildren(options);
    elements.featuredSupplierSelect.disabled = !available.length;
    elements.addFeaturedSupplier.disabled = !available.length;
    const list = document.createDocumentFragment();
    featured.forEach((name) => {
      const item = document.createElement("span"); item.className = "featured-supplier-item";
      const label = document.createElement("strong"); label.textContent = name;
      const button = document.createElement("button"); button.type = "button"; button.className = "featured-supplier-remove"; button.textContent = "移至其它"; button.setAttribute("aria-label", `將${name}移至其它供應商`);
      button.addEventListener("click", () => { state.rules.featuredSuppliers = featured.filter((supplier) => supplier !== name); markDirty(); renderFeaturedSuppliers(); });
      item.append(label, button); list.appendChild(item);
    });
    if (!featured.length) { const empty = document.createElement("p"); empty.className = "featured-supplier-empty"; empty.textContent = "目前沒有主要供應商，所有廠商都會歸入其它。"; list.appendChild(empty); }
    elements.featuredSupplierList.replaceChildren(list);
  }

  function renderSuppliers() {
    const fragment = document.createDocumentFragment();
    state.rules.suppliers.forEach((item, index) => {
      const row = document.createElement("tr");
      row.append(cell(input("text", item.name, (value) => renameSupplier(item, value))), cell(input("text", (item.aliases || []).join("、"), (value) => item.aliases = value.split(/[、,，]/).map((part) => part.trim()).filter(Boolean))),
        cell(select(item.country, ["國內", "國外"], (value) => item.country = value)), cell(input("number", item.leadDays, (value) => item.leadDays = Number(value), { min: 0, max: 365 })),
        cell(input("text", item.reviewDays ?? "", (value) => item.reviewDays = /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : value, { placeholder: "0、28或90-120" })),
        cell(input("checkbox", item.automaticPurchase !== false, (value) => item.automaticPurchase = value)), cell(input("text", item.exclusionReason || "", (value) => item.exclusionReason = value)), cell(removeButton(() => removeSupplier(index))));
      fragment.appendChild(row);
    }); elements.suppliers.replaceChildren(fragment);
  }
  const unitCore = globalThis.ProcurementPlanningCore;
  let unitPreviews = new WeakMap();
  let unitBaseline = new WeakMap();
  function rememberUnitBaseline() { unitBaseline = new WeakMap(); state.rules.purchaseUnits.forEach(item => unitBaseline.set(item, unitSignature(item))); }
  let unitMasterBusy = false;
  function unitRecords() { return state.masterBySku ? [...state.masterBySku.values()] : []; }
  function scopedUnitProducts(item) {
    return unitRecords().filter(record => unitCore.purchaseUnitSupplierMatches(record.supplier, item.supplier, state.rules.suppliers)).map(unitCore.purchaseUnitProduct);
  }
  function unitChoices(values, current, all = "") { return [...new Set([all, ...values.filter(Boolean).sort((a,b) => a.localeCompare(b,"zh-Hant")), current].filter(value => value != null))]; }
  function unitField(label, control) {
    const node = document.createElement("label"); node.className = "unit-field";
    const title = document.createElement("span"); title.textContent = label; node.append(title, control); return node;
  }
  function unitAction(text, action) { const button = document.createElement("button"); button.type = "button"; button.className = "secondary-button"; button.textContent = text; button.addEventListener("click", action); return button; }
  function unitSignature(item) { return JSON.stringify(item); }
  function verifyUnitPreview(item) {
    const matched = unitCore.previewPurchaseUnitRule(item, unitRecords(), state.rules.suppliers);
    if (!matched.length) throw new Error("此規則沒有命中主檔商品，請核對供應商及條件。");
    const expected = String(item.exactSkus || "").normalize("NFKC").toUpperCase().split(/[|｜、,，\s]+/).filter(Boolean);
    if (expected.some(sku => !matched.some(product => product.sku === sku))) throw new Error("指定品號有未命中主檔或不符合條件的項目，請先核對。");
    // Catch equal-priority overlaps, including intersecting ERP exception lists.
    for (const product of matched) {
      const record = state.masterBySku.get(product.sku);
      const conflicts = state.rules.purchaseUnits.filter(other => other !== item && other.enabled !== false && other.conditionMode === "hierarchy-v1"
        && other.supplier === item.supplier && unitCore.hierarchyUnitPriority(other) === unitCore.hierarchyUnitPriority(item)
        && unitCore.hierarchyUnitMatches(other, record));
      if (conflicts.length) throw new Error("品號 " + product.sku + " 同時命中同優先層規則，請先調整條件。");
    }
    unitPreviews.set(item, unitSignature(item)); return matched;
  }
  async function readUnitMaster() {
    if (unitMasterBusy || !(await checkRuntimeVersion())) return;
    unitMasterBusy = true; const status = get("#unit-master-status"); const button = get("#unit-load-master"); button.disabled = true;
    status.textContent = "正在讀取最新商品主檔…";
    try {
      await loadLatestProductMaster(true);
      unitPreviews = new WeakMap();
      status.textContent = "已讀取 " + state.masterBySku.size + " 個品號；選單已更新，既有規則與倍數未變更。";
      renderUnits();
    } catch (error) { status.textContent = "讀取失敗：" + error.message + "；既有設定與未保存內容保留。"; }
    finally { unitMasterBusy = false; button.disabled = false; }
  }
  function renderUnits() {
    const fragment = document.createDocumentFragment();
    state.rules.purchaseUnits.forEach((item, index) => {
      // Rendering must not upgrade legacy matchText, names, conditions or quantities.
      const layered = item.conditionMode === "hierarchy-v1";
      const card = document.createElement("article"); card.className = "unit-rule-card";
      const title = document.createElement("h3"); title.textContent = "規則 " + (index + 1) + (layered ? " · 分層設定" : " · 沿用既有條件"); card.append(title);
      const fields = document.createElement("div"); fields.className = "unit-rule-fields";
      const enabled = input("checkbox", item.enabled !== false, value => {
        if (value && layered) {
          try { if (!Number.isInteger(item.quantity) || item.quantity < 1) throw new Error("請先填寫正整數採購倍數。"); verifyUnitPreview(item); }
          catch(error) { item.enabled = false; enabled.checked = false; get("#unit-master-status").textContent = error.message; return; }
        }
        item.enabled = value; if(layered && value) unitPreviews.set(item, unitSignature(item));
      });
      fields.append(unitField("啟用", enabled));
      const supplierChoices = [...new Set([...(state.rules.suppliers || []).map(s => s.name), item.supplier])];
      fields.append(unitField("供應商", select(item.supplier, supplierChoices, value => { item.supplier = value; if(layered) { item.enabled=false; item.productCategory=""; item.seriesOption=""; item.sizeOption="全部規格"; } renderUnits(); })));
      if (!layered) {
        const text = document.createElement("p"); text.className = "unit-legacy-conditions";
        text.textContent = (item.ruleName || "既有規則") + "｜" + (item.productCategory || "原關鍵字條件") + "｜" + (item.sizeOption || item.matchText || "全部規格") + "；條件保持原樣。";
        fields.append(text);
      } else {
        const products = scopedUnitProducts(item);
        const update = (key,value) => { item[key]=value; item.enabled=false; if(key === "productCategory") { item.seriesOption=""; item.sizeOption="全部規格"; } if(key === "seriesOption") item.sizeOption="全部規格"; item.ruleName=[item.productCategory,item.seriesOption,item.sizeOption].filter(Boolean).join("／") || "新分層規則"; renderUnits(); };
        const category = select(item.productCategory,unitChoices(products.map(p=>p.category),item.productCategory),value=>update("productCategory",value));
        category.options[0].textContent="請選擇品類";
        const selectedCategory = products.filter(p=>p.category===item.productCategory);
        const series = select(item.seriesOption,unitChoices(selectedCategory.map(p=>p.series),item.seriesOption),value=>update("seriesOption",value)); series.options[0].textContent="全部系列／款式";
        const sizes = selectedCategory.filter(p=>!item.seriesOption || p.series===item.seriesOption).map(p=>p.size);
        const size = select(item.sizeOption,unitChoices(sizes,item.sizeOption,"全部規格"),value=>update("sizeOption",value));
        for (const control of [category,series,size]) control.disabled=!state.masterBySku;
        fields.append(unitField("品類",category),unitField("系列／款式（選填）",series),unitField("尺寸／包裝規格",size));
        fields.append(unitField("指定ERP品號（選填）",input("text",item.exactSkus,value=>{item.exactSkus=value;item.enabled=false;enabled.checked=false;},{placeholder:"多筆以逗號分隔"})));
      }
      fields.append(unitField("數量／採購倍數",input("number",item.quantity??"",value=>{item.quantity=value===""?null:Number(value);},{min:1,max:10000,step:1,placeholder:"停用時可留白"})));
      card.append(fields);
      const actions=document.createElement("div");actions.className="unit-rule-actions";
      const preview=document.createElement("details"); const summary=document.createElement("summary"); summary.textContent="命中商品預覽"; const content=document.createElement("div");content.className="unit-preview";preview.append(summary,content);
      actions.append(unitAction("核對命中商品",()=>{
        try {
          if(!state.masterBySku)throw new Error("請先讀取商品主檔；讀取不會修改既有規則。");
          const matched=verifyUnitPreview(item); content.replaceChildren();
          const total=document.createElement("p");total.textContent="共命中 "+matched.length+" 個品號（含停採／歷史品，原採購狀態不變）；條件、倍數或主檔更新後須重新核對。";content.append(total);
          for(const product of matched){const line=document.createElement("p");line.textContent=product.sku+"｜"+product.name+"｜"+(product.series||"系列待確認")+"｜"+(product.size||"規格待確認")+(product.corrected?"｜依確認更正歸為毛巾（不修改主檔）":"");content.append(line);}
          preview.open=true;get("#unit-master-status").textContent="命中核對完成，請確認商品範圍及採購倍數。";
        }catch(error){get("#unit-master-status").textContent=error.message;}
      }), removeButton(()=>state.rules.purchaseUnits.splice(index,1)));
      card.append(actions,preview);fragment.append(card);
    });elements.units.replaceChildren(fragment);
  }

  function renderStores() {
    const fragment = document.createDocumentFragment(); const rules = state.rules.storeInventory.rules || [];
    rules.forEach((item, index) => {
      const legacy = `${item.name || ""}${item.matchText || ""}`;
      const inferredCategory = item.productCategory || (/配件/.test(legacy) ? "配件" : "全部");
      const inferredSize = item.sizeAttribute || (/無尺寸/.test(legacy) ? "無尺寸" : /有尺寸/.test(legacy) ? "有尺寸" : "全部");
      const setCondition = (key, value) => { item.conditionMode = "structured"; item[key] = value; };
      const row = document.createElement("tr");
      row.append(cell(input("checkbox", item.enabled !== false, (value) => item.enabled = value)), cell(input("text", item.name, (value) => item.name = value)),
        cell(input("text", item.scope || "", (value) => item.scope = value)), cell(input("text", item.exactSkus || "", (value) => setCondition("exactSkus", value), { placeholder: "N00126,N00127" })), cell(input("text", inferredCategory, (value) => setCondition("productCategory", value), { placeholder: "全部或主檔值" })),
        cell(select(inferredSize, ["全部", "有尺寸", "無尺寸"], (value) => setCondition("sizeAttribute", value))),
        cell(input("text", item.itemTypeKeywords || "", (value) => setCondition("itemTypeKeywords", value), { placeholder: "留白或枕頭｜枕芯" })),
        cell(select(item.inventoryRole, ["不可售展示", "可售最低庫存", "可售特殊備貨", "排除規則"], (value) => item.inventoryRole = value)),
        cell(input("number", item.quantity, (value) => item.quantity = Number(value), { min: 0, step: 1 })), cell(input("number", item.priority, (value) => item.priority = Number(value), { min: 0, step: 1 })),
        cell(removeButton(() => rules.splice(index, 1)))); fragment.appendChild(row);
    }); elements.stores.replaceChildren(fragment);
  }
  function setConsignmentFields() {
    const p = state.rules.consignment.puyouma; const l = state.rules.consignment.lirong;
    const values = [[elements.puyoumaPull, p, "pullLeadDays"], [elements.puyoumaProduction, p, "productionDays"], [elements.puyoumaHot, p.targetDays, "熱銷"], [elements.puyoumaStable, p.targetDays, "穩定"], [elements.puyoumaLow, p.targetDays, "低銷"],
      [elements.lirongPull, l, "pullLeadDays"], [elements.lirongProduction, l, "productionDays"], [elements.lirongDelivery, l, "deliveryAfterProductionDays"], [elements.lirongHot, l.targetDays, "熱銷"], [elements.lirongStable, l.targetDays, "穩定"], [elements.lirongLow, l.targetDays, "低銷"]];
    values.forEach(([control, object, key]) => { control.value = String(object[key]); control.oninput = () => { object[key] = Number(control.value || 0); markDirty(); }; });
  }
  function setSpringFestivalFields() {
    const rule = ensureSpringFestivalRule();
    elements.springFestivalEnabled.checked = rule.enabled !== false;
    elements.springFestivalStart.value = rule.closureStart || "";
    elements.springFestivalRecovery.value = rule.recoveryDate || "";
    elements.springFestivalExtraDays.value = String(rule.mode === "supply-window-v1" ? 0 : (rule.extraDays ?? 53));
    elements.springFestivalLastArrival.value = rule.lastArrivalDate || "";
    elements.springFestivalExtraDays.closest("label").hidden = rule.mode === "supply-window-v1";
  }
  function render() {
    renderSuppliers(); renderFeaturedSuppliers(); renderUnits(); renderStores(); setConsignmentFields(); setSpringFestivalFields();
    elements.blacklist.value = (state.rules.blacklist || []).join("\n"); elements.holidays.value = (state.rules.storeInventory.workdayHolidays || []).join("\n");
    const defaults = { R00: 3, R01: 4, R03: 4, R10: 3, R07: 3, R06: 4 };
    state.rules.storeInventory.arrivalWeekdayByStore ||= {};
    Object.entries(elements.arrivals).forEach(([code, control]) => { control.value = String(state.rules.storeInventory.arrivalWeekdayByStore[code] ?? defaults[code]); });
  }

  async function loadAccessSettings() {
    const settings = await request("/api/procurement/access-settings");
    elements.approvers.value = settings.approverEmails.join("\n"); elements.storeTransferHq.value = settings.storeTransferHqEmails.join("\n"); elements.recipient.value = settings.notificationRecipient; elements.retention.value = String(settings.retentionMonths);
  }
  async function saveAccessSettings() {
    if (!(await checkRuntimeVersion())) return;
    elements.saveAccess.disabled = true; elements.accessStatus.textContent = "正在儲存…";
    try {
      await request("/api/procurement/access-settings", { method: "PUT", body: JSON.stringify({ approverEmails: elements.approvers.value.split(/\n/).map((item) => item.trim()).filter(Boolean), storeTransferHqEmails: elements.storeTransferHq.value.split(/\n/).map((item) => item.trim()).filter(Boolean), notificationRecipient: elements.recipient.value.trim(), retentionMonths: Number(elements.retention.value), notificationEvents: ["approved", "revoked", "corrected"] }) });
      elements.accessStatus.textContent = "權限與通知已儲存。";
    } catch (error) { elements.accessStatus.textContent = `儲存失敗：${error.message}`; } finally { elements.saveAccess.disabled = false; }
  }
  async function saveRules() {
    if (!(await checkRuntimeVersion())) return;
    const reason = elements.reason.value.trim(); if (!reason) { elements.saveStatus.textContent = "請填寫本次修改原因。"; elements.reason.focus(); return; }
    for (const unit of state.rules.purchaseUnits) {
      if (unit.conditionMode === "hierarchy-v1" && unit.enabled !== false) {
        if (unitBaseline.get(unit) === unitSignature(unit)) continue;
        if (unitPreviews.get(unit) !== unitSignature(unit)) { elements.saveStatus.textContent = "分層規則已變更，請重新核對命中商品後再儲存。"; get("#unit-title").focus(); return; }
        try { verifyUnitPreview(unit); } catch(error) { elements.saveStatus.textContent=error.message; return; }
      }
    }
    state.rules.blacklist = elements.blacklist.value.split(/\n/).map((item) => item.trim()).filter(Boolean);
    state.rules.storeInventory.workdayHolidays = elements.holidays.value.split(/\n/).map((item) => item.trim()).filter(Boolean);
    state.rules.storeInventory.arrivalWeekdayByStore = Object.fromEntries(Object.entries(elements.arrivals).map(([code, control]) => [code, Number(control.value)]));
    state.rules.storeInventory.rules.sort((left, right) => Number(right.priority || 0) - Number(left.priority || 0) || String(left.name || "").localeCompare(String(right.name || ""), "zh-Hant"));
    elements.save.disabled = true; elements.saveStatus.textContent = "正在儲存新版本…";
    try {
      const result = await request("/api/procurement/rules", { method: "PUT", body: JSON.stringify({ expectedVersion: state.version, changeReason: reason, rules: state.rules }) });
      state.version = result.version; state.rules = result.rules; rememberUnitBaseline(); state.dirty = false; elements.reason.value = ""; render();
      elements.pageStatus.textContent = `公司共用採購規則v${result.version}・更新者${result.updatedBy}`; elements.saveStatus.textContent = "全部採購規則已儲存。";
    } catch (error) { elements.save.disabled = false; elements.saveStatus.textContent = `儲存失敗：${error.message}`; }
  }
  async function init() {
    try {
      if (!(await checkRuntimeVersion())) return;
      const [config, payload] = await Promise.all([request("/api/procurement/config"), request("/api/procurement/rules")]); state.config = config; state.version = payload.version; state.rules = payload.rules; rememberUnitBaseline();
      const roleLabel = { admin: "最高權限", approver: "採購核准者", operator: "採購操作" }[config.role]; elements.account.textContent = `${config.email}・${roleLabel}`;
      if (!config.permissions?.canManageRules) throw new Error("此帳號只有採購操作權，不能管理規則。");
      elements.pageStatus.textContent = `公司共用採購規則v${payload.version}・更新${String(payload.updatedAt).replace("T", " ").slice(0, 19)}・${payload.updatedBy}`; render();
      if (config.permissions.canManageAccess) { elements.accessPanel.hidden = false; await loadAccessSettings(); }
    } catch (error) { elements.pageStatus.textContent = `無法載入：${error.message}`; elements.pageStatus.classList.add("error"); }
  }

  elements.addSupplier.addEventListener("click", () => { state.rules.suppliers.push({ name: "新供應商", aliases: [], country: "國內", leadDays: 14, reviewDays: 14, automaticPurchase: true, exclusionReason: "" }); markDirty(); render(); });
  elements.addFeaturedSupplier.addEventListener("click", () => { const name = elements.featuredSupplierSelect.value; if (!name) return; ensureFeaturedSuppliers().push(name); markDirty(); renderFeaturedSuppliers(); });
  elements.addUnit.addEventListener("click", () => { state.rules.purchaseUnits.push({ supplier: state.rules.suppliers?.[0]?.name || "普優瑪寢具有限公司", conditionMode: "hierarchy-v1", productCategory: "", seriesOption: "", sizeOption: "全部規格", exactSkus: "", ruleName: "新分層規則", quantity: null, enabled: false }); markDirty(); renderUnits(); });
  get("#unit-load-master").addEventListener("click", readUnitMaster);
  elements.addStore.addEventListener("click", () => { state.rules.storeInventory.rules.push({ name: "新門市規則", enabled: false, scope: "R00、R06", conditionMode: "structured", exactSkus: "", productCategory: "全部", sizeAttribute: "全部", itemTypeKeywords: "", matchText: "", inventoryRole: "可售最低庫存", quantity: 1, priority: 50 }); markDirty(); render(); });
  elements.springFestivalEnabled.addEventListener("change", () => { ensureSpringFestivalRule().enabled = elements.springFestivalEnabled.checked; markDirty(); });
  elements.springFestivalStart.addEventListener("input", () => { ensureSpringFestivalRule().closureStart = elements.springFestivalStart.value; markDirty(); });
  elements.springFestivalRecovery.addEventListener("input", () => { ensureSpringFestivalRule().recoveryDate = elements.springFestivalRecovery.value; markDirty(); });
  elements.springFestivalLastArrival.addEventListener("input", () => { ensureSpringFestivalRule().lastArrivalDate = elements.springFestivalLastArrival.value; markDirty(); });
  elements.springFestivalExtraDays.addEventListener("input", () => { ensureSpringFestivalRule().extraDays = Number(elements.springFestivalExtraDays.value || 0); markDirty(); });
  configureReturnPath();
  elements.reloadLatest.addEventListener("click", () => {
    const url = new URL(window.location.href);
    url.searchParams.set("deploy", state.latestRuntimeVersion || String(Date.now()));
    window.location.replace(url.toString());
  });
  document.addEventListener("visibilitychange", () => { if (!document.hidden) checkRuntimeVersion(); });
  window.addEventListener("focus", checkRuntimeVersion);
  window.setInterval(checkRuntimeVersion, 5 * 60 * 1000);
  elements.blacklist.addEventListener("input", markDirty); elements.holidays.addEventListener("input", markDirty); elements.save.addEventListener("click", saveRules); elements.saveAccess.addEventListener("click", saveAccessSettings); init();
  Object.values(elements.arrivals).forEach((control) => control.addEventListener("change", markDirty));

  // Read-only readiness for the shared guide; no calculation or write is performed here.
  globalThis.CompanyGuidance?.register({ statuses: '#page-status,#save-status,#access-status,#unit-master-status', resolve() {
    const S=globalThis.CompanyGuidance.step;
    if (state.config && !state.config.permissions?.canManageRules) return S('目前帳號無規則管理權限', '請查看權限訊息；需要修改時由有權限的同仁處理。', '#page-status');
    if (!state.config || !state.rules) return S('先確認規則與權限', '請查看公司規則載入訊息；載入失敗不使用舊規則。', '#page-status');
    if (unitMasterBusy) return S('正在讀取商品主檔', '請查看採購單位區的讀取進度；原規則不變。', '#unit-master-status');
    if (state.rules.purchaseUnits.some(unit => unit.conditionMode === 'hierarchy-v1' && unit.enabled !== false && unitBaseline.get(unit) !== unitSignature(unit) && unitPreviews.get(unit) !== unitSignature(unit))) return S('先核對分層規則命中商品', '條件或倍數已變更；請回採購單位區核對命中商品，再填原因儲存。', '#unit-title');
    if (state.dirty) return S('核對修改並填寫原因', '確認供應商、採購或庫存規則後，填原因再自行儲存；指引不會變更權限。', '#change-reason');
    return S('查看採購規則', '沒有尚未儲存的規則變更；請依需要選擇功能區，權限與通知只供最高權限使用。', '#supplier-title');
  }});
})();
