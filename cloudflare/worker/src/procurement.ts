import { sendNewProductNotices } from './new-product-notifications';
import {newProductSeedStatements,activateNewProductStatements,newProductProcurementSetup} from './new-products';
import { verifyAdmin, verifyCompanyUser, type AccessConfig } from "./access";
import { RequestValidationError } from "./schema";
import { activityRegistryRoute } from "./procurement-activities";
import { readPendingPurchaseSnapshot, validatePendingOrders } from "./pending-purchases";
import { ACTIVITY_VERSION } from "./procurement-activities";
import { FIXED_SOURCES } from "./fixed-sources";
import { completeParentPayload } from './procurement-parent';

type ProcurementEnv = AccessConfig & { DB: D1Database; ALLOWED_ORIGINS: string; GOOGLE_OAUTH_CLIENT_ID?: string; PROCUREMENT_ACCESS_AUD?: string };

const ADMIN_EMAIL = "siang01@siangapato.com.tw";
const MAX_SUMMARY_BYTES = 524288;
const MAX_COLLABORATION_DRAFT_BYTES = 7 * 1024 * 1024;
const SUPPLIERS = Object.freeze([
  ["家禾", "domestic", 40], ["上林", "domestic", 5], ["力榮", "domestic", 14],
  ["普優瑪寢具有限公司", "domestic", 5], ["歐必斯", "domestic", 10], ["昭元棉業", "domestic", 50],
  ["尚美", "domestic", 7], ["超越嗅覺", "domestic", 40], ["凱信達", "foreign", 70],
  ["寧波同一", "foreign", 70], ["潤泰羽絨", "foreign", 70], ["泰能脊康", "foreign", 70],
  ["逸寐", "foreign", 70], ["特娜鞋業", "foreign", 30], ["南通（小霞）包裝", "foreign", 30],
  ["禾鑫匠月", "foreign", 14]
].map(([name, country, leadDays]) => ({ name, country, leadDays })));

type ProcurementRole = "admin" | "approver" | "operator";

type ProcurementSettings = {
  notificationRecipient: string;
  retentionMonths: number;
  approverEmails: string[];
  storeTransferHqEmails: string[];
  notificationEvents: string[];
};

function procurementAccess(env: ProcurementEnv): AccessConfig {
  return { ...env, ACCESS_AUD: (env.PROCUREMENT_ACCESS_AUD || env.ACCESS_AUD || "").trim() };
}

function json(data: unknown, status = 200): Response {
  return Response.json(data, { status, headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } });
}

function requireSameOrigin(request: Request, env: ProcurementEnv): void {
  const allowed = new Set((env.ALLOWED_ORIGINS || "").split(",").map((item) => item.trim()).filter(Boolean));
  const origin = request.headers.get("Origin") || "";
  if (!origin || !allowed.has(origin)) throw new RequestValidationError("不允許的來源。", 403);
}

async function body(request: Request): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
    throw new RequestValidationError("Content-Type 必須是 application/json。", 415);
  }
  const text = await request.text();
  if (new TextEncoder().encode(text).byteLength > MAX_SUMMARY_BYTES) throw new RequestValidationError("摘要超過 16 KB 上限。", 413);
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new RequestValidationError("JSON 格式錯誤。");
  }
}

async function collaborationBody(request: Request): Promise<Record<string, unknown>> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("Content-Type") || "")) {
    throw new RequestValidationError("Content-Type 必須是 application/json。", 415);
  }
  const declared = Number(request.headers.get("Content-Length") || 0);
  if (declared > MAX_COLLABORATION_DRAFT_BYTES) throw new RequestValidationError("協作草稿超過 7 MB 上限；請重新產生較小的分批審核草稿。", 413);
  if (!request.body) throw new RequestValidationError("缺少協作草稿內容。");
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    totalBytes += value.byteLength;
    if (totalBytes > MAX_COLLABORATION_DRAFT_BYTES) {
      await reader.cancel();
      throw new RequestValidationError("協作草稿超過 7 MB 上限；請重新產生較小的分批審核草稿。", 413);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
  let text: string;
  try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { throw new RequestValidationError("協作草稿必須使用 UTF-8 編碼。"); }
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new RequestValidationError("協作草稿 JSON 格式錯誤。");
  }
}

function string(value: unknown, label: string, max = 500): string {
  if (typeof value !== "string" || !value.trim() || value.trim().length > max) throw new RequestValidationError(`${label}格式錯誤。`);
  return value.trim();
}

function money(value: unknown, label: string, allowNegative = false): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || (!allowNegative && parsed < 0) || Math.abs(parsed) > 1_000_000_000) throw new RequestValidationError(`${label}格式錯誤。`);
  return Math.round(parsed * 100) / 100;
}

function month(value: unknown): string {
  const parsed = string(value, "分析月份", 7);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(parsed)) throw new RequestValidationError("分析月份格式錯誤。");
  return parsed;
}

function isoDate(value: unknown, label: string): string {
  const parsed = string(value, label, 10);
  const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(parsed) ? Date.parse(`${parsed}T00:00:00Z`) : Number.NaN;
  if (Number.isNaN(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== parsed) throw new RequestValidationError(`${label}格式錯誤。`);
  return parsed;
}

function parseJsonText(value: string): unknown {
  try { return JSON.parse(value); } catch { return null; }
}

function canonicalSupplier(value: unknown): string {
  return String(value || "").normalize("NFKC").replace(/\s+/g, "").replace(/普悠碼/g, "普優瑪").toLocaleLowerCase("zh-Hant");
}

function supplierCountry(value: unknown): "domestic" | "foreign" {
  const target = canonicalSupplier(value);
  const matched = SUPPLIERS.find((supplier) => {
    const name = canonicalSupplier(supplier.name);
    return target === name || target.includes(name) || name.includes(target);
  });
  return matched?.country === "foreign" ? "foreign" : "domestic";
}

function paymentScheduleCountry(value: unknown, supplier: string): "domestic" | "foreign" {
  const parsed = typeof value === "string" ? parseJsonText(value) : value;
  const entries = Array.isArray(parsed) ? parsed : [];
  const match = entries.find((entry) => entry && typeof entry === "object" && canonicalSupplier((entry as Record<string, unknown>).supplier) === canonicalSupplier(supplier)) as Record<string, unknown> | undefined;
  if (match?.country === "國外") return "foreign";
  if (match?.country === "國內") return "domestic";
  return supplierCountry(supplier);
}

type PaymentScheduleEntry = { supplier: string; country: string; trigger: string; date: string; month: string; amount: number };

function normalizedPaymentSchedule(value: unknown): PaymentScheduleEntry[] {
  if (!Array.isArray(value)) throw new RequestValidationError("付款月份格式錯誤。");
  return value.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RequestValidationError("付款月份格式錯誤。");
    const entry = raw as Record<string, unknown>;
    const supplier = string(entry.supplier, "付款供應商", 120);
    const country = String(entry.country || "").trim();
    if (!['國內', '國外'].includes(country)) throw new RequestValidationError(`${supplier}供應商分類格式錯誤。`);
    const date = isoDate(entry.date, `${supplier}付款日期`);
    const scheduledMonth = month(entry.month);
    if (date.slice(0, 7) !== scheduledMonth) throw new RequestValidationError(`${supplier}付款月份與日期不一致。`);
    return { supplier, country, trigger: string(entry.trigger, "付款觸發", 80), date, month: scheduledMonth, amount: money(entry.amount, "付款金額") };
  });
}

function initialCommitmentAmounts(entries: PaymentScheduleEntry[], approvedAmount: number): { recognized: number; pending: number } {
  const recognized = Math.round(entries
    .filter((entry) => entry.country === "國內" || /訂金30%/.test(entry.trigger))
    .reduce((sum, entry) => sum + entry.amount, 0) * 100) / 100;
  if (recognized > approvedAmount + 0.05) throw new RequestValidationError("初始採購承諾認列超過核准總額。");
  return { recognized, pending: Math.max(0, Math.round((approvedAmount - recognized) * 100) / 100) };
}

function normalizedCompanyEmails(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 50) throw new RequestValidationError("帳號清單格式錯誤。");
  const emails = value.map((item) => String(item || "").trim().toLocaleLowerCase("en-US"));
  if (emails.some((email) => !/^[^@\s]+@siangapato\.com\.tw$/.test(email))) throw new RequestValidationError("帳號必須是 siangapato.com.tw 公司信箱。");
  return [...new Set(emails)];
}

async function readProcurementSettings(env: ProcurementEnv): Promise<ProcurementSettings> {
  const row = await env.DB.prepare("SELECT notification_recipient, notification_retention_months, approver_emails, store_transfer_hq_emails, notification_events FROM procurement_settings WHERE id = 1").first<Record<string, unknown>>();
  const approvers = parseJsonText(String(row?.approver_emails || "[]"));
  const storeTransferHq = parseJsonText(String(row?.store_transfer_hq_emails || "[]"));
  const events = parseJsonText(String(row?.notification_events || "[]"));
  return {
    notificationRecipient: String(row?.notification_recipient || ADMIN_EMAIL).toLocaleLowerCase("en-US"),
    retentionMonths: Math.max(1, Math.min(12, Number(row?.notification_retention_months || 12))),
    approverEmails: Array.isArray(approvers) ? approvers.map(String).map((email) => email.toLocaleLowerCase("en-US")) : [],
    storeTransferHqEmails: Array.isArray(storeTransferHq) ? storeTransferHq.map(String).map((email) => email.toLocaleLowerCase("en-US")) : [],
    notificationEvents: Array.isArray(events) ? events.map(String) : ["approved", "revoked", "corrected"]
  };
}

function roleFor(email: string, settings: ProcurementSettings): ProcurementRole {
  if (email === ADMIN_EMAIL) return "admin";
  if (settings.approverEmails.includes(email)) return "approver";
  return "operator";
}

async function verifyApprover(request: Request, env: ProcurementEnv): Promise<{ email: string; role: ProcurementRole; settings: ProcurementSettings }> {
  const email = await verifyCompanyUser(request, procurementAccess(env));
  const settings = await readProcurementSettings(env);
  const role = roleFor(email, settings);
  if (role === "operator") throw new RequestValidationError("此帳號沒有核准或規則管理權限。", 403);
  return { email, role, settings };
}

async function storeShortageNeeds(request: Request, env: ProcurementEnv): Promise<Response> {
  const email = await verifyCompanyUser(request, procurementAccess(env));
  const settings = await readProcurementSettings(env);
  const role = roleFor(email, settings);
  const rows = await env.DB.prepare("SELECT store_code, sku, product_name, source_batch_id, approved_demand_quantity, allocated_quantity, unfilled_quantity, covered_quantity, fulfilled_quantity, needed_by, reason, handling_mode, status, resolution_note, resolved_at, resolved_by, updated_at FROM store_transfer_procurement_needs WHERE unfilled_quantity > 0 AND status NOT IN ('resolved', 'cancelled') ORDER BY needed_by, store_code, sku").all();
  return json({ rows: rows.results, pendingSnapshot: await readPendingPurchaseSnapshot(env.DB), permissions: { canDecide: role !== "operator" } });
}

async function decideStoreShortageNeed(request: Request, env: ProcurementEnv, storeCode: string, sku: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const input = await body(request);
  const mode = String(input.handlingMode || "");
  if (!['merge_next', 'new_order'].includes(mode)) throw new RequestValidationError("處理方式只能是併入下一張採購單或建立門市不足補採新單。");
  const status = mode === 'merge_next' ? 'waiting_merge' : 'new_order';
  const now = new Date().toISOString();
  const source = await env.DB.prepare("SELECT source_batch_id FROM store_transfer_procurement_needs WHERE store_code = ? AND sku = ? AND unfilled_quantity > 0").bind(storeCode, sku).first<{ source_batch_id: string }>();
  if (!source) throw new RequestValidationError("找不到這筆待處理門市未配需求。", 404);
  const label = mode === 'merge_next' ? '等待併入下一張採購單' : '建立門市不足補採新單';
  await env.DB.batch([
    env.DB.prepare("UPDATE store_transfer_procurement_needs SET handling_mode = ?, status = ?, updated_at = ?, updated_by = ? WHERE store_code = ? AND sku = ? AND unfilled_quantity > 0").bind(mode, status, now, access.email, storeCode, sku),
    env.DB.prepare("UPDATE store_transfer_shortages SET follow_up_status = ?, updated_at = ? WHERE batch_id = ? AND store_code = ? AND sku = ?").bind(label, now, source.source_batch_id, storeCode, sku)
  ]);
  return json({ storeCode, sku, handlingMode: mode, status, updatedAt: now });
}

async function closeStoreShortageNeed(request: Request, env: ProcurementEnv, storeCode: string, sku: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const input = await body(request);
  const resolutionType = String(input.resolutionType || "");
  if (!["resolved", "cancelled"].includes(resolutionType)) throw new RequestValidationError("結案方式只能是已補配結案或取消需求。");
  const reason = string(input.reason, "結案原因", 500);
  const current = await env.DB.prepare("SELECT source_batch_id, status, unfilled_quantity, fulfilled_quantity FROM store_transfer_procurement_needs WHERE store_code = ? AND sku = ? AND status NOT IN ('resolved', 'cancelled')").bind(storeCode, sku).first<Record<string, unknown>>();
  if (!current) throw new RequestValidationError("找不到可結案的門市未配需求。", 404);
  const now = new Date().toISOString();
  const eventType = resolutionType === "resolved" ? "manual_resolved" : "manual_cancelled";
  const label = resolutionType === "resolved" ? "人工確認已補配結案" : "已取消或人工結案";
  await env.DB.batch([
    env.DB.prepare("INSERT INTO store_transfer_procurement_need_events (store_code, sku, source_batch_id, event_type, quantity, status_before, status_after, reason, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(storeCode, sku, String(current.source_batch_id), eventType, resolutionType === "resolved" ? Math.max(0, Number(current.unfilled_quantity || 0) - Number(current.fulfilled_quantity || 0)) : 0, String(current.status), resolutionType, reason, now, access.email),
    env.DB.prepare("UPDATE store_transfer_procurement_needs SET status = ?, fulfilled_quantity = CASE WHEN ? = 'resolved' THEN unfilled_quantity ELSE fulfilled_quantity END, covered_quantity = 0, resolution_note = ?, resolved_at = ?, resolved_by = ?, updated_at = ?, updated_by = ? WHERE store_code = ? AND sku = ? AND status NOT IN ('resolved', 'cancelled')").bind(resolutionType, resolutionType, reason, now, access.email, now, access.email, storeCode, sku),
    env.DB.prepare("UPDATE store_transfer_shortages SET follow_up_status = ?, updated_at = ? WHERE batch_id = ? AND store_code = ? AND sku = ?").bind(label, now, String(current.source_batch_id), storeCode, sku)
  ]);
  return json({ storeCode, sku, status: resolutionType, reason, resolvedAt: now, resolvedBy: access.email });
}

async function savePendingPurchaseSnapshot(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  if (request.headers.get("X-Procurement-Version") !== ACTIVITY_VERSION) throw new RequestValidationError("未交量判斷已有新版，請重新載入最新版。", 409);
  const email = await verifyCompanyUser(request, procurementAccess(env));
  const input = await body(request);
  if (!Array.isArray(input.rows) || input.rows.length > 5000) throw new RequestValidationError("未到貨摘要格式錯誤。");
  const sourceDate = string(input.sourceDate, "未到貨清單截止日", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(sourceDate)) throw new RequestValidationError("未到貨清單截止日格式錯誤。");
  const now = new Date().toISOString();
  const statements = [env.DB.prepare("DELETE FROM procurement_pending_purchase_snapshot")];
  const seen = new Set<string>();
  for (const raw of input.rows as unknown[]) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RequestValidationError("未到貨摘要格式錯誤。");
    const row = raw as Record<string, unknown>;
    const sku = string(row.sku, "ERP品號", 80);
    if (seen.has(sku)) throw new RequestValidationError(`${sku}未交摘要品號重複。`);
    seen.add(sku);
    const name = String(row.productName || "").normalize("NFKC").trim().slice(0, 300);
    if (typeof row.pendingQuantity !== "number" || !Number.isFinite(row.pendingQuantity)) throw new RequestValidationError(`${sku}未交量未提供或格式錯誤。`);
    const qty = money(row.pendingQuantity, "未到貨量");
    const expected = String(row.expectedDeliveryDate || "").trim();
    if (expected && !/^\d{4}-\d{2}-\d{2}$/.test(expected)) throw new RequestValidationError(`${sku}預計到貨日格式錯誤。`);
    const orders = validatePendingOrders(row.orders, qty, sku);
    statements.push(env.DB.prepare("INSERT INTO procurement_pending_purchase_snapshot (sku, product_name, pending_quantity, expected_delivery_date, source_date, updated_at, updated_by, order_details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(sku, name, qty, expected || null, sourceDate, now, email, orders == null ? null : JSON.stringify(orders)));
  }
  statements.push(
    env.DB.prepare("INSERT INTO procurement_pending_purchase_runs (id, source_date, updated_at, updated_by) VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET source_date = excluded.source_date, updated_at = excluded.updated_at, updated_by = excluded.updated_by").bind(sourceDate, now, email)
  );
  await env.DB.batch(statements);
  return json({ saved: input.rows.length, sourceDate, updatedAt: now });
}

function validateProcurementRules(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new RequestValidationError("採購規則必須是物件。");
  const rules = value as Record<string, unknown>;
  if (rules.springFestival == null) rules.springFestival = { enabled: true, closureStart: "2027-01-16", recoveryDate: "2027-02-28", extraDays: 53 };
  const allowed = ["suppliers", "featuredSuppliers", "consignment", "purchaseUnits", "storeInventory", "blacklist", "springFestival"];
  const extras = Object.keys(rules).filter((key) => !allowed.includes(key));
  if (extras.length) throw new RequestValidationError(`採購規則含未知欄位：${extras.join("、")}。`);
  if (!Array.isArray(rules.suppliers) || rules.suppliers.length > 100) throw new RequestValidationError("供應商規則格式錯誤。");
  if (!Array.isArray(rules.featuredSuppliers) || rules.featuredSuppliers.length > 20) throw new RequestValidationError("主要供應商顯示名單格式錯誤。");
  if (!Array.isArray(rules.purchaseUnits) || rules.purchaseUnits.length > 300) throw new RequestValidationError("採購單位規則格式錯誤。");
  if (!Array.isArray(rules.blacklist) || rules.blacklist.length > 1000) throw new RequestValidationError("黑名單格式錯誤。");
  if (!rules.consignment || typeof rules.consignment !== "object" || Array.isArray(rules.consignment)) throw new RequestValidationError("寄庫規則格式錯誤。");
  if (!rules.storeInventory || typeof rules.storeInventory !== "object" || Array.isArray(rules.storeInventory)) throw new RequestValidationError("門市庫存規則格式錯誤。");
  const storeInventory = rules.storeInventory as Record<string, unknown>;
  if (!Array.isArray(storeInventory.rules) || storeInventory.rules.length > 100) throw new RequestValidationError("門市庫存規則清單格式錯誤。");
  const transferExclusions = storeInventory.transferExclusions == null ? [] : storeInventory.transferExclusions;
  if (!Array.isArray(transferExclusions) || transferExclusions.length > 500) throw new RequestValidationError("排除周調撥品號清單格式錯誤或超過500筆。");
  const seenTransferExclusions = new Set<string>();
  storeInventory.transferExclusions = transferExclusions.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new RequestValidationError("排除周調撥品號格式錯誤。");
    const item = entry as Record<string, unknown>;
    const sku = String(item.sku || "").normalize("NFKC").trim().toUpperCase();
    const productName = String(item.productName || "").trim();
    if (!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(sku)) throw new RequestValidationError("排除周調撥品號格式錯誤。");
    if (!productName || productName.length > 300) throw new RequestValidationError(`排除周調撥品號 ${sku} 的品名不可空白或超過300字。`);
    if (seenTransferExclusions.has(sku)) throw new RequestValidationError(`排除周調撥品號 ${sku} 重複。`);
    seenTransferExclusions.add(sku);
    return { sku, productName, enabled: item.enabled !== false };
  });
  const applicabilityRules = storeInventory.applicabilityRules == null ? [] : storeInventory.applicabilityRules;
  if (!Array.isArray(applicabilityRules) || applicabilityRules.length > 300) throw new RequestValidationError("周調撥適用規則格式錯誤或超過300筆。");
  const allowedStores = new Set(["R00", "R01", "R03", "R10", "R07", "R06"]);
  const seenApplicabilityIds = new Set<string>();
  storeInventory.applicabilityRules = applicabilityRules.map((entry) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new RequestValidationError("周調撥適用規則格式錯誤。");
    const item = entry as Record<string, unknown>;
    const id = String(item.id || "").trim();
    const name = String(item.name || "").trim();
    const matchType = String(item.matchType || "");
    const sku = String(item.sku || "").normalize("NFKC").trim().toUpperCase();
    const productName = String(item.productName || "").trim();
    const keywords = (Array.isArray(item.keywords) ? item.keywords : []).map((keyword) => String(keyword || "").normalize("NFKC").trim()).filter(Boolean);
    const keywordMode = String(item.keywordMode || "any");
    const action = String(item.action || "");
    const storeScope = String(item.storeScope || "all");
    const stores = (Array.isArray(item.stores) ? item.stores : []).map(String);
    const scheduleMode = String(item.scheduleMode || "always");
    const startDate = String(item.startDate || "");
    const endDate = String(item.endDate || "");
    const startMonthDay = String(item.startMonthDay || "");
    const endMonthDay = String(item.endMonthDay || "");
    const campaignId = String(item.campaignId || "").trim();
    const campaignName = String(item.campaignName || "").trim();
    const priority = Number(item.priority || 0);
    const reasonType = String(item.reasonType || "").trim();
    const reasonNote = String(item.reasonNote || "").trim();
    if (!/^[A-Za-z0-9_-]{8,80}$/.test(id) || seenApplicabilityIds.has(id)) throw new RequestValidationError("周調撥適用規則編號格式錯誤或重複。");
    seenApplicabilityIds.add(id);
    if (!name || name.length > 100) throw new RequestValidationError("周調撥適用規則名稱不可空白或超過100字。");
    if (!["sku", "keyword", "sku_keyword"].includes(matchType)) throw new RequestValidationError(`規則「${name}」的命中方式錯誤。`);
    if (matchType === "sku" && (!/^[A-Z0-9][A-Z0-9._/-]{0,79}$/.test(sku) || !productName || productName.length > 300)) throw new RequestValidationError(`規則「${name}」須包含有效ERP品號與商品品名。`);
    if (matchType === "keyword" && (!keywords.length || keywords.length > 10 || keywords.some((keyword) => keyword.length > 50))) throw new RequestValidationError(`規則「${name}」須包含1至10個有效品名關鍵字。`);
    if (matchType === "sku_keyword" && (!keywords.length || keywords.length > 10 || keywords.some(keyword => keyword.length > 50 || !/^[A-Z0-9._/-]+$/i.test(keyword) || !/[A-Z0-9]/i.test(keyword)))) throw new RequestValidationError(`規則「${name}」須包含1至10個有效品號關鍵字；請輸入英文字母、數字或品號分隔符號，不支援萬用字元。`);
    if (!["any", "all"].includes(keywordMode) || !["exclude", "allow", "include_period"].includes(action)) throw new RequestValidationError(`規則「${name}」的比對或動作格式錯誤。`);
    if (!["all", "selected"].includes(storeScope) || stores.some((store) => !allowedStores.has(store)) || (storeScope === "selected" && !stores.length)) throw new RequestValidationError(`規則「${name}」的適用門市格式錯誤。`);
    if (!["always", "date_range", "annual", "campaign"].includes(scheduleMode)) throw new RequestValidationError(`規則「${name}」的生效方式錯誤。`);
    if (["date_range", "campaign"].includes(scheduleMode) && (!/^\d{4}-\d{2}-\d{2}$/.test(startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(endDate) || startDate > endDate)) throw new RequestValidationError(`規則「${name}」的生效日期錯誤。`);
    if (scheduleMode === "annual" && (!/^\d{2}-\d{2}$/.test(startMonthDay) || !/^\d{2}-\d{2}$/.test(endMonthDay))) throw new RequestValidationError(`規則「${name}」的每年固定期間格式錯誤。`);
    if (campaignId.length > 100 || campaignName.length > 200) throw new RequestValidationError(`規則「${name}」的活動資料過長。`);
    if (!Number.isInteger(priority) || priority < 0 || priority > 1000) throw new RequestValidationError(`規則「${name}」的優先序須為0至1000的整數。`);
    if (!reasonType || reasonType.length > 50 || reasonNote.length > 300) throw new RequestValidationError(`規則「${name}」的設定原因格式錯誤。`);
    return { id, name, enabled: item.enabled !== false, matchType, sku: matchType === "sku" ? sku : "", productName: matchType === "sku" ? productName : "", keywords: ["keyword", "sku_keyword"].includes(matchType) ? [...new Set(matchType === "sku_keyword" ? keywords.map(keyword => keyword.toUpperCase()) : keywords)] : [], keywordMode, action, storeScope, stores: storeScope === "selected" ? [...new Set(stores)] : [], scheduleMode, startDate, endDate, startMonthDay, endMonthDay, campaignId, campaignName, priority, reasonType, reasonNote };
  });
  const holidays = storeInventory.workdayHolidays == null ? [] : storeInventory.workdayHolidays;
  if (!Array.isArray(holidays) || holidays.length > 100 || holidays.some((date) => !/^\d{4}-\d{2}-\d{2}$/.test(String(date)) || Number.isNaN(Date.parse(`${date}T00:00:00Z`)))) throw new RequestValidationError("公司不作業日須為有效 YYYY-MM-DD 日期。");
  storeInventory.workdayHolidays = [...new Set(holidays.map(String))].sort();
  const arrivalWeekdays = storeInventory.arrivalWeekdayByStore == null ? {} : storeInventory.arrivalWeekdayByStore;
  if (!arrivalWeekdays || typeof arrivalWeekdays !== "object" || Array.isArray(arrivalWeekdays)) throw new RequestValidationError("門市到店日設定格式錯誤。");
  for (const [storeCode, weekday] of Object.entries(arrivalWeekdays as Record<string, unknown>)) {
    if (!allowedStores.has(storeCode) || ![3, 4].includes(Number(weekday))) throw new RequestValidationError("門市到店日只能設定為星期三或星期四。");
  }
  storeInventory.arrivalWeekdayByStore = Object.fromEntries(Object.entries(arrivalWeekdays as Record<string, unknown>).map(([storeCode, weekday]) => [storeCode, Number(weekday)]));
  for (const rule of storeInventory.rules as Record<string, unknown>[]) {
    if (!rule || typeof rule !== "object" || !String(rule.name || "").trim()) throw new RequestValidationError("門市庫存規則名稱不可空白。");
    if (!["不可售展示", "可售最低庫存", "可售特殊備貨", "排除規則"].includes(String(rule.inventoryRole))) throw new RequestValidationError("門市庫存角色格式錯誤。");
    if (!Number.isInteger(Number(rule.quantity)) || Number(rule.quantity) < 0 || Number(rule.quantity) > 100) throw new RequestValidationError("門市庫存規則數量須為0至100的整數。");
    if (!Number.isInteger(Number(rule.priority)) || Number(rule.priority) < 0 || Number(rule.priority) > 1000) throw new RequestValidationError("門市庫存規則優先序須為0至1000的整數。");
    if (rule.conditionMode != null) {
      if (rule.conditionMode !== "structured") throw new RequestValidationError("門市庫存規則的判斷模式錯誤。");
      const productCategory = String(rule.productCategory || "").trim();
      const sizeAttribute = String(rule.sizeAttribute || "").trim();
      const itemTypeKeywords = String(rule.itemTypeKeywords || "").trim();
      const exactSkus = String(rule.exactSkus || "").trim();
      if (productCategory.length > 50 || itemTypeKeywords.length > 200 || exactSkus.length > 500) throw new RequestValidationError("門市庫存規則的分類、ERP品號或品項關鍵字過長。");
      if (exactSkus && exactSkus.split(/[|｜、,，\s]+/).filter(Boolean).some((sku) => !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(sku))) throw new RequestValidationError("門市庫存規則的ERP品號格式錯誤；多個品號請以逗號或｜分隔。");
      if (sizeAttribute && !["全部", "有尺寸", "無尺寸"].includes(sizeAttribute)) throw new RequestValidationError("門市庫存規則的尺寸屬性錯誤。");
      if (rule.enabled !== false && (!productCategory || productCategory === "全部") && (!sizeAttribute || sizeAttribute === "全部") && !itemTypeKeywords && !exactSkus) throw new RequestValidationError("已啟用的自訂門市規則至少須設定一個商品判斷條件。");
    }
  }
  if (!rules.springFestival || typeof rules.springFestival !== "object" || Array.isArray(rules.springFestival)) throw new RequestValidationError("國外供應商春節備貨規則格式錯誤。");
  const springFestival = rules.springFestival as Record<string, unknown>;
  if (typeof springFestival.enabled !== "boolean") throw new RequestValidationError("春節備貨啟用狀態格式錯誤。");
  const validDate = (date: unknown) => {
    const text = String(date || "");
    const timestamp = /^\d{4}-\d{2}-\d{2}$/.test(text) ? Date.parse(`${text}T00:00:00Z`) : Number.NaN;
    return !Number.isNaN(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === text;
  };
  if (!validDate(springFestival.closureStart) || !validDate(springFestival.recoveryDate)) throw new RequestValidationError("春節停工與恢復出貨日須為有效日期。");
  if (String(springFestival.closureStart) > String(springFestival.recoveryDate)) throw new RequestValidationError("春節停工開始日不可晚於恢復出貨日。");
  if (springFestival.mode != null && !["legacy", "supply-window-v1"].includes(String(springFestival.mode))) throw new RequestValidationError("春節供應規則版本錯誤。");
  if (springFestival.mode === "supply-window-v1") {
    if (!validDate(springFestival.lastArrivalDate) || String(springFestival.closureStart) > String(springFestival.lastArrivalDate) || String(springFestival.lastArrivalDate) >= String(springFestival.recoveryDate)) throw new RequestValidationError("請確認工廠停工、年前最後到貨與復工日期順序。");
    if (Number(springFestival.extraDays) !== 0) throw new RequestValidationError("供應空窗規則不再固定增加備貨天數。");
  } else if (!Number.isInteger(Number(springFestival.extraDays)) || Number(springFestival.extraDays) < 45 || Number(springFestival.extraDays) > 60) throw new RequestValidationError("春節額外備貨天數須為45至60天的整數。");
  for (const supplier of rules.suppliers as Record<string, unknown>[]) {
    if (!supplier || typeof supplier !== "object" || !String(supplier.name || "").trim()) throw new RequestValidationError("供應商名稱不可空白。");
    if (!["國內", "國外"].includes(String(supplier.country))) throw new RequestValidationError("供應商國別只能是國內或國外。");
    if (!Number.isFinite(Number(supplier.leadDays)) || Number(supplier.leadDays) < 0 || Number(supplier.leadDays) > 365) throw new RequestValidationError("平均採購週期必須介於0至365天。");
    const reviewText = String(supplier.reviewDays ?? "").trim();
    const reviewRange = reviewText.match(/^(\d+(?:\.\d+)?)\s*[-～~]\s*(\d+(?:\.\d+)?)$/);
    const reviewValid = reviewRange
      ? Number(reviewRange[1]) >= 0 && Number(reviewRange[2]) >= Number(reviewRange[1]) && Number(reviewRange[2]) <= 365
      : Number.isFinite(Number(reviewText)) && Number(reviewText) >= 0 && Number(reviewText) <= 365;
    if (!reviewValid) throw new RequestValidationError("檢視期須為0至365天，或有效區間（例如90-120）。");
  }
  const supplierNames = new Set((rules.suppliers as Record<string, unknown>[]).map((supplier) => String(supplier.name || "").trim()));
  const featuredSuppliers = (rules.featuredSuppliers as unknown[]).map((supplier) => String(supplier || "").trim());
  if (featuredSuppliers.some((supplier) => !supplier || !supplierNames.has(supplier))) throw new RequestValidationError("主要供應商顯示名單只能選擇已建立的供應商。");
  if (new Set(featuredSuppliers).size !== featuredSuppliers.length) throw new RequestValidationError("主要供應商顯示名單不可重複。");
  rules.featuredSuppliers = featuredSuppliers;
  const purchaseUnitSizes: Record<string, string[]> = {
    "床包": ["3.5尺", "5尺", "6尺", "7尺", "其它尺寸"],
    "薄被套": ["4.5×6.5尺", "6×7尺", "其它尺寸"],
    "兩用被套": ["4.5×6.5尺", "6×7尺", "其它尺寸"],
    "枕套": ["無尺寸"],
    "抱枕套": ["無尺寸"],
    "枕頭／枕芯": ["無尺寸"],
    "其它配件": ["有尺寸", "無尺寸", "全部規格"],
    "其它品項": ["全部規格"]
  };
  const enabledPurchaseUnitKeys = new Set<string>();
  for (const unit of rules.purchaseUnits as Record<string, unknown>[]) {
    if (!String(unit.supplier || "").trim() || !String(unit.ruleName || "").trim()) throw new RequestValidationError("採購單位的供應商與規則名稱不可空白。");
    if (!supplierNames.has(String(unit.supplier || "").trim())) throw new RequestValidationError("採購單位只能選擇已建立的供應商。");
    if (unit.quantity !== null && unit.quantity !== "" && (!Number.isInteger(Number(unit.quantity)) || Number(unit.quantity) < 1 || Number(unit.quantity) > 10000)) throw new RequestValidationError("箱入／採購單位須留白或填1至10000的整數。");
    if (unit.conditionMode === "hierarchy-v1") {
      const supplier = (rules.suppliers as Record<string, unknown>[]).find(item => item.name === unit.supplier);
      unit.supplierAliases = Array.isArray(supplier?.aliases) ? supplier.aliases.map(String) : [];
      const text = (value: unknown) => String(value ?? "").normalize("NFKC").replace(/[\u200B-\u200D\uFEFF]/g, "").trim().replace(/\s+/g, " ");
      for (const key of ["productCategory", "seriesOption", "sizeOption", "exactSkus"]) {
        if (typeof unit[key] !== "string" || text(unit[key]).length > (key === "exactSkus" ? 500 : 100)) throw new RequestValidationError("分層採購規則欄位格式錯誤或過長。");
        unit[key] = text(unit[key]);
      }
      if (!unit.productCategory || !unit.sizeOption || unit.productCategory === "待確認") throw new RequestValidationError("請選擇有效主檔品類及規格。");
      if (unit.exactSkus && String(unit.exactSkus).split(/[|｜、,，\s]+/).filter(Boolean).some(sku => !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,79}$/.test(sku))) throw new RequestValidationError("採購單位ERP品號格式錯誤。");
      if (unit.enabled !== false) {
        if (!Number.isInteger(Number(unit.quantity)) || Number(unit.quantity) < 1) throw new RequestValidationError("已啟用的採購單位規則必須填寫正整數數量。");
        const skus = [...new Set(String(unit.exactSkus).toUpperCase().split(/[|｜、,，\s]+/).filter(Boolean))].sort();
        const key = JSON.stringify([String(unit.supplier).trim(), unit.productCategory, unit.seriesOption, unit.sizeOption, skus]);
        if (enabledPurchaseUnitKeys.has(key)) throw new RequestValidationError("分層採購單位規則重複，請保留一條。");
        enabledPurchaseUnitKeys.add(key);
      }
    } else if (unit.conditionMode != null) {
      if (unit.conditionMode !== "structured") throw new RequestValidationError("採購單位的判斷模式錯誤。");
      const productCategory = String(unit.productCategory || "").trim();
      const sizeOption = String(unit.sizeOption || "").trim();
      if (!purchaseUnitSizes[productCategory]) throw new RequestValidationError("採購單位的品類不在目前分類選項中。");
      if (!purchaseUnitSizes[productCategory].includes(sizeOption)) throw new RequestValidationError(`${productCategory}的尺寸／規格選項不正確。`);
      if (unit.enabled !== false) {
        if (!Number.isInteger(Number(unit.quantity)) || Number(unit.quantity) < 1) throw new RequestValidationError("已啟用的採購單位規則必須填寫正整數數量。");
        const key = `${String(unit.supplier).trim()}||${productCategory}||${sizeOption}`;
        if (enabledPurchaseUnitKeys.has(key)) throw new RequestValidationError(`採購單位規則重複：${String(unit.supplier).trim()}／${productCategory}／${sizeOption}。`);
        enabledPurchaseUnitKeys.add(key);
      }
    }
  }
  const layeredUnits = (rules.purchaseUnits as Record<string, unknown>[]).filter(unit => unit.conditionMode === "hierarchy-v1" && unit.enabled !== false);
  for (let i = 0; i < layeredUnits.length; i++) for (let j = i + 1; j < layeredUnits.length; j++) {
    const a = layeredUnits[i], b = layeredUnits[j];
    if (["supplier", "productCategory", "seriesOption", "sizeOption"].some(key => a[key] !== b[key])) continue;
    const skus = (unit: Record<string, unknown>) => String(unit.exactSkus).toUpperCase().split(/[|｜、,，\s]+/).filter(Boolean);
    const left = skus(a), right = skus(b);
    if (left.length && right.length && left.some(sku => right.includes(sku))) throw new RequestValidationError("指定品號採購規則重疊，請先修正同優先層條件。");
  }
  const encoded = JSON.stringify(rules);
  if (new TextEncoder().encode(encoded).byteLength > 60000) throw new RequestValidationError("採購規則超過60 KB上限。", 413);
  return JSON.parse(encoded) as Record<string, unknown>;
}

async function config(request: Request, env: ProcurementEnv): Promise<Response> {
  const email = await verifyCompanyUser(request, procurementAccess(env));
  const settings = await readProcurementSettings(env);
  const role = roleFor(email, settings);
  return json({
    email,
    role,
    googleOAuthClientId: env.GOOGLE_OAUTH_CLIENT_ID || "",
    fixedSources: FIXED_SOURCES,
    suppliers: SUPPLIERS,
    notification: role === "admin"
      ? { recipient: settings.notificationRecipient, retentionMonths: settings.retentionMonths, events: settings.notificationEvents }
      : { enabled: true, recipient: settings.notificationRecipient },
    permissions: { canApprove: role === "admin" || role === "approver", canManageRules: role === "admin" || role === "approver", canManageAccess: role === "admin", canManageBudget: role === "admin" || role === "approver", canManageActivities: role !== "operator", canManageCollaborationDrafts: role === "admin" || role === "approver" }
  });
}

async function procurementRules(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const row = await env.DB.prepare("SELECT version, payload, updated_at, updated_by FROM procurement_rules_current WHERE id = 1").first<Record<string, unknown>>();
  if (!row) throw new RequestValidationError("採購規則尚未初始化。", 503);
  return json({ version: Number(row.version), updatedAt: String(row.updated_at), updatedBy: String(row.updated_by), rules: validateProcurementRules(parseJsonText(String(row.payload))) });
}

async function saveProcurementRules(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  const { email } = await verifyApprover(request, env);
  if (request.headers.get("X-Procurement-Rules-Version") !== "20261214-transfer-occupied-documents-r1") throw new RequestValidationError("採購規則管理已有新版，請重新載入最新版。", 409);
  const input = await body(request);
  const expectedVersion = Number(input.expectedVersion);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) throw new RequestValidationError("規則版本格式錯誤。");
  const changeReason = string(input.changeReason, "修改原因", 500);
  const rules = validateProcurementRules(input.rules);
  const payload = JSON.stringify(rules);
  const now = new Date().toISOString();
  const result = await env.DB.prepare("UPDATE procurement_rules_current SET version = version + 1, payload = ?, updated_at = ?, updated_by = ? WHERE id = 1 AND version = ? RETURNING version").bind(payload, now, email, expectedVersion).first<{ version: number }>();
  if (!result) throw new RequestValidationError("規則已被其他同事更新，請重新載入最新版。", 409);
  await env.DB.prepare("INSERT INTO procurement_rules_history (version, payload, change_reason, changed_at, changed_by) VALUES (?, ?, ?, ?, ?)").bind(result.version, payload, changeReason, now, email).run();
  return json({ version: result.version, updatedAt: now, updatedBy: email, rules });
}

async function accessSettings(request: Request, env: ProcurementEnv): Promise<Response> {
  const actor = await verifyAdmin(request, { ...procurementAccess(env), ADMIN_EMAILS: ADMIN_EMAIL });
  const settings = await readProcurementSettings(env);
  return json({ ...settings, adminEmail: ADMIN_EMAIL, updatedBy: actor });
}

async function saveAccessSettings(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  const actor = await verifyAdmin(request, { ...procurementAccess(env), ADMIN_EMAILS: ADMIN_EMAIL });
  const input = await body(request);
  const approverEmails = normalizedCompanyEmails(input.approverEmails);
  const storeTransferHqEmails = normalizedCompanyEmails(input.storeTransferHqEmails);
  const recipient = normalizedCompanyEmails([input.notificationRecipient])[0];
  const retentionMonths = Number(input.retentionMonths);
  if (!Number.isInteger(retentionMonths) || retentionMonths < 1 || retentionMonths > 12) throw new RequestValidationError("通知紀錄保留月數須介於1至12個月。");
  const events = Array.isArray(input.notificationEvents) ? input.notificationEvents.map(String) : [];
  if (events.some((event) => !["approved", "revoked", "corrected"].includes(event))) throw new RequestValidationError("通知事件格式錯誤。");
  const now = new Date().toISOString();
  await env.DB.prepare("UPDATE procurement_settings SET notification_recipient = ?, notification_retention_months = ?, approver_emails = ?, store_transfer_hq_emails = ?, notification_events = ?, updated_at = ?, updated_by = ? WHERE id = 1").bind(recipient, retentionMonths, JSON.stringify(approverEmails), JSON.stringify(storeTransferHqEmails), JSON.stringify([...new Set(events)]), now, actor).run();
  return json({ notificationRecipient: recipient, retentionMonths, approverEmails, storeTransferHqEmails, notificationEvents: [...new Set(events)], adminEmail: ADMIN_EMAIL, updatedAt: now, updatedBy: actor });
}

async function ledger(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const requestedMonth = month(new URL(request.url).searchParams.get("month"));
  const rows = await env.DB.prepare(
    "SELECT b.id, b.analysis_month, b.checkpoint, b.parent_batch_id, b.work_unit_ids, b.workflow_type, b.erp_reference, b.supplier_summary, b.status, b.suggested_amount, b.manual_amount, b.blocked_amount, b.approved_amount, b.adjustment_amount, b.budget_amount, b.payment_current_month, b.payment_future_months, b.payment_schedule, b.recognized_commitment_amount, b.pending_commitment_amount, b.warning_summary, b.created_at, b.created_by, b.approved_at, b.approved_by, b.erp_created_at, b.erp_created_by, b.updated_at, b.revision, (SELECT n.status FROM procurement_notifications n WHERE n.batch_id = b.id ORDER BY n.id DESC LIMIT 1) notification_status, (SELECT n.recipient FROM procurement_notifications n WHERE n.batch_id = b.id ORDER BY n.id DESC LIMIT 1) notification_recipient, (SELECT n.retry_count FROM procurement_notifications n WHERE n.batch_id = b.id ORDER BY n.id DESC LIMIT 1) notification_retry_count, (SELECT n.last_attempt_at FROM procurement_notifications n WHERE n.batch_id = b.id ORDER BY n.id DESC LIMIT 1) notification_last_attempt_at, (SELECT n.sent_at FROM procurement_notifications n WHERE n.batch_id = b.id ORDER BY n.id DESC LIMIT 1) notification_sent_at, (SELECT n.error_summary FROM procurement_notifications n WHERE n.batch_id = b.id ORDER BY n.id DESC LIMIT 1) notification_error_summary FROM procurement_batches b WHERE b.analysis_month = ? ORDER BY b.updated_at DESC LIMIT 200"
  ).bind(requestedMonth).all<Record<string, unknown>>();
  const batchIds = rows.results.map((row) => String(row.id));
  const itemSummaryRows = batchIds.length
    ? await env.DB.prepare(`SELECT batch_id, COUNT(*) item_count, COALESCE(SUM(approved_quantity), 0) approved_quantity, COALESCE(SUM(erp_quantity), 0) erp_quantity, COALESCE(SUM(received_quantity), 0) received_quantity, COALESCE(SUM(remaining_quantity), 0) remaining_quantity FROM procurement_batch_items WHERE batch_id IN (${batchIds.map(() => "?").join(",")}) GROUP BY batch_id`).bind(...batchIds).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const approvedEventRows = batchIds.length
    ? await env.DB.prepare(`SELECT batch_id, amount_after, created_at FROM procurement_events WHERE event_type = 'approved' AND batch_id IN (${batchIds.map(() => "?").join(",")}) ORDER BY created_at ASC`).bind(...batchIds).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const erpDocumentRows = batchIds.length
    ? await env.DB.prepare(`SELECT batch_id, supplier, erp_reference, status, erp_created_at, erp_created_by FROM procurement_batch_erp_documents WHERE batch_id IN (${batchIds.map(() => "?").join(",")}) ORDER BY batch_id, supplier`).bind(...batchIds).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const erpDocumentsByBatch = new Map<string, Record<string, unknown>[]>();
  for (const document of erpDocumentRows.results) {
    const documents = erpDocumentsByBatch.get(String(document.batch_id)) || [];
    documents.push(document); erpDocumentsByBatch.set(String(document.batch_id), documents);
  }
  const itemSummaryByBatch = new Map(itemSummaryRows.results.map((row) => [String(row.batch_id), row]));
  const processedRows = batchIds.length
    ? await env.DB.prepare(`SELECT batch_id, sku, approved_quantity FROM procurement_batch_items WHERE batch_id IN (${batchIds.map(() => "?").join(",")}) ORDER BY batch_id, sku`).bind(...batchIds).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const originalApprovalByBatch = new Map<string, number>();
  for (const row of approvedEventRows.results) {
    const batchId = String(row.batch_id);
    if (!originalApprovalByBatch.has(batchId)) originalApprovalByBatch.set(batchId, Number(row.amount_after || 0));
  }
  const batches: Record<string, unknown>[] = rows.results.map((row): Record<string, unknown> => {
    const summary = itemSummaryByBatch.get(String(row.id));
    const currentCommittedAmount = Number(row.approved_amount || 0);
    const originalApprovedAmount = originalApprovalByBatch.get(String(row.id)) ?? currentCommittedAmount;
    const suppliers = parseJsonText(String(row.supplier_summary || "[]")) as string[] || [];
    const persistedDocuments = erpDocumentsByBatch.get(String(row.id)) || [];
    const documents = suppliers.map((supplier) => persistedDocuments.find((document) => String(document.supplier) === supplier) || {
      batch_id: row.id, supplier, erp_reference: suppliers.length === 1 ? row.erp_reference : null,
      status: row.status === "erp_created" || row.status === "received" ? "erp_created" : "pending",
      erp_created_at: row.erp_created_at, erp_created_by: row.erp_created_by
    });
    return {
      ...row,
      work_unit_ids: parseJsonText(String(row.work_unit_ids || "[]")) || [],
      processed_items: processedRows.results.filter(item => item.batch_id === row.id).map(item => ({ sku: item.sku, approved_quantity: item.approved_quantity })),
      supplier_summary: suppliers,
      erp_documents: documents,
      payment_schedule: parseJsonText(String(row.payment_schedule || "[]")),
      closure_summary: {
        hasItemBaseline: Boolean(summary),
        itemCount: Number(summary?.item_count || 0),
        originalApprovedAmount,
        currentCommittedAmount,
        amountDelta: Math.round((currentCommittedAmount - originalApprovedAmount) * 100) / 100,
        approvedQuantity: Number(summary?.approved_quantity || 0),
        erpOrderedQuantity: Number(summary?.erp_quantity || 0),
        receivedQuantity: Number(summary?.received_quantity || 0),
        remainingQuantity: Number(summary?.remaining_quantity || 0)
      }
    };
  });
  const approved = batches.filter((row) => ["approved", "erp_created", "received"].includes(String(row.status)));
  const statusAmount = (status: string) => batches.filter((row) => row.status === status).reduce((sum, row) => sum + Number(row.approved_amount || 0), 0);
  const reconciliationRows = await env.DB.prepare(
    "SELECT r.id, r.batch_id, r.erp_reference, r.status, r.source_status, r.amount_before, r.amount_after, r.amount_delta, r.difference_count, r.created_at, r.created_by, r.reason, b.supplier_summary FROM procurement_erp_reconciliations r JOIN procurement_batches b ON b.id = r.batch_id WHERE b.analysis_month = ? AND r.status = 'pending' ORDER BY r.created_at DESC LIMIT 100"
  ).bind(requestedMonth).all<Record<string, unknown>>();
  const reconciliationItems = reconciliationRows.results.length
    ? await env.DB.prepare(`SELECT reconciliation_id, sku, name, difference_type, approved_quantity, erp_quantity, unit_cost_before, unit_cost_after, amount_delta FROM procurement_erp_reconciliation_items WHERE difference_type != 'unchanged' AND reconciliation_id IN (${reconciliationRows.results.map(() => "?").join(",")}) ORDER BY reconciliation_id DESC, sku`).bind(...reconciliationRows.results.map((row) => row.id)).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const itemsByReconciliation = new Map<number, Record<string, unknown>[]>();
  for (const row of reconciliationItems.results) {
    const id = Number(row.reconciliation_id);
    const items = itemsByReconciliation.get(id) || [];
    items.push(row);
    itemsByReconciliation.set(id, items);
  }
  const commitmentMonth = await env.DB.prepare("SELECT COALESCE(SUM(amount), 0) amount FROM procurement_commitment_events WHERE recognition_month = ?").bind(requestedMonth).first<{ amount: number }>();
  const commitmentCumulative = await env.DB.prepare("SELECT COALESCE(SUM(amount), 0) amount FROM procurement_commitment_events WHERE recognition_month <= ?").bind(requestedMonth).first<{ amount: number }>();
  const paymentMonth = await env.DB.prepare("SELECT COALESCE(SUM(amount), 0) amount, COALESCE(SUM(CASE WHEN b.analysis_month < ? THEN amount ELSE 0 END), 0) prior_amount, COALESCE(SUM(CASE WHEN b.analysis_month = ? THEN amount ELSE 0 END), 0) current_origin_amount FROM procurement_payment_events p JOIN procurement_batches b ON b.id = p.batch_id WHERE p.payment_month = ? AND b.status IN ('approved', 'erp_created', 'received')").bind(requestedMonth, requestedMonth, requestedMonth).first<Record<string, unknown>>();
  const outstandingPayment = await env.DB.prepare("SELECT COALESCE(SUM(MAX(0, b.approved_amount - COALESCE((SELECT SUM(p.amount) FROM procurement_payment_events p WHERE p.batch_id = b.id AND p.payment_month <= ?), 0))), 0) amount FROM procurement_batches b WHERE b.status IN ('approved', 'erp_created', 'received') AND COALESCE(substr(b.approved_at, 1, 7), b.analysis_month) <= ?").bind(requestedMonth, requestedMonth).first<{ amount: number }>();
  const pendingCommitment = await env.DB.prepare("SELECT COALESCE(SUM(pending_commitment_amount), 0) amount FROM procurement_batches WHERE status IN ('approved', 'erp_created', 'received') AND COALESCE(substr(approved_at, 1, 7), analysis_month) <= ?").bind(requestedMonth).first<{ amount: number }>();
  const receiptRows = await env.DB.prepare("SELECT r.id, r.batch_id, r.erp_reference, r.sku, r.supplier, r.receipt_date, r.quantity_delta, r.unit_cost, r.receipt_amount, r.commitment_amount, r.payment_amount, r.cumulative_quantity, b.analysis_month FROM procurement_receipt_events r JOIN procurement_batches b ON b.id = r.batch_id WHERE r.receipt_month = ? ORDER BY r.receipt_date DESC, r.erp_reference, r.sku LIMIT 1000").bind(requestedMonth).all<Record<string, unknown>>();
  return json({
    month: requestedMonth,
    totals: {
      committedAmount: Number(commitmentMonth?.amount || 0),
      recognizedCommitmentCumulative: Number(commitmentCumulative?.amount || 0),
      totalApprovedOrderAmount: approved.reduce((sum, row) => sum + Number(row.approved_amount || 0), 0),
      pendingCommitmentAmount: Number(pendingCommitment?.amount || 0),
      currentMonthPayment: Number(paymentMonth?.amount || 0),
      priorMonthPurchasesPaidThisMonth: Number(paymentMonth?.prior_amount || 0),
      currentMonthPurchasesPaidThisMonth: Number(paymentMonth?.current_origin_amount || 0),
      futureMonthPayments: Number(outstandingPayment?.amount || 0),
      pendingAmount: statusAmount("pending_approval"),
      approvedNotErpAmount: statusAmount("approved"),
      erpNotReceivedAmount: statusAmount("erp_created"),
      receivedAmount: statusAmount("received"),
      revokedAmount: statusAmount("revoked"),
      activeAdjustmentAmount: approved.reduce((sum, row) => sum + Number(row.adjustment_amount || 0), 0)
    },
    batches,
    receiptEvents: receiptRows.results,
    reconciliations: reconciliationRows.results.map((row) => ({
      ...row,
      supplier_summary: parseJsonText(String(row.supplier_summary || "[]")),
      items: itemsByReconciliation.get(Number(row.id)) || []
    }))
  });
}

type ErpReconciliationItem = {
  sku: string;
  name: string;
  orderedQuantity: number;
  unitCost: number;
  orderedAmount: number;
  deliveredQuantity: number;
  remainingQuantity: number;
  lifecycleStatus: string;
  receiptDate: string;
};

function optionalText(value: unknown, max: number): string {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function normalizedErpOrders(input: Record<string, unknown>) {
  if (!Array.isArray(input.orders) || input.orders.length > 200) throw new RequestValidationError("完整採購檔的ERP單據格式錯誤。");
  return input.orders.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RequestValidationError("完整採購檔的ERP單據格式錯誤。");
    const order = raw as Record<string, unknown>;
    const erpReference = string(order.erpReference, "ERP採購單號", 120);
    if (!Array.isArray(order.items) || order.items.length < 1 || order.items.length > 5000) throw new RequestValidationError(`${erpReference}逐品項格式錯誤。`);
    const itemMap = new Map<string, ErpReconciliationItem>();
    for (const itemRaw of order.items) {
      if (!itemRaw || typeof itemRaw !== "object" || Array.isArray(itemRaw)) throw new RequestValidationError(`${erpReference}逐品項格式錯誤。`);
      const item = itemRaw as Record<string, unknown>;
      const sku = string(item.sku, "ERP品號", 80).toLocaleUpperCase("en-US");
      const orderedQuantity = money(item.orderedQuantity, `${sku}ERP訂購量`);
      const deliveredQuantity = money(item.deliveredQuantity || 0, `${sku}已到貨量`);
      const remainingQuantity = money(item.remainingQuantity == null ? Math.max(0, orderedQuantity - deliveredQuantity) : item.remainingQuantity, `${sku}未到貨量`);
      const orderedAmount = money(item.orderedAmount, `${sku}ERP未稅金額`);
      const unitCost = money(item.unitCost == null ? (orderedQuantity > 0 ? orderedAmount / orderedQuantity : 0) : item.unitCost, `${sku}ERP未稅採購價`);
      const receiptDate = item.receiptDate ? isoDate(item.receiptDate, `${sku}收貨日期`) : "";
      const normalized = { sku, name: optionalText(item.name, 300), orderedQuantity, unitCost, orderedAmount, deliveredQuantity, remainingQuantity, lifecycleStatus: optionalText(item.lifecycleStatus, 120), receiptDate };
      const existing = itemMap.get(sku);
      if (existing && Math.abs(existing.unitCost - normalized.unitCost) >= 0.01) throw new RequestValidationError(`${erpReference}的${sku}出現不同未稅採購價。`);
      if (existing) {
        existing.orderedQuantity = Math.round((existing.orderedQuantity + normalized.orderedQuantity) * 10000) / 10000;
        existing.orderedAmount = Math.round((existing.orderedAmount + normalized.orderedAmount) * 100) / 100;
        existing.deliveredQuantity = Math.round((existing.deliveredQuantity + normalized.deliveredQuantity) * 10000) / 10000;
        existing.remainingQuantity = Math.round((existing.remainingQuantity + normalized.remainingQuantity) * 10000) / 10000;
        if (normalized.receiptDate > existing.receiptDate) existing.receiptDate = normalized.receiptDate;
      } else itemMap.set(sku, normalized);
    }
    return {
      erpReference,
      sourceStatus: optionalText(order.sourceStatus, 120),
      documentClosed: Boolean(order.documentClosed),
      fullyReceived: Boolean(order.fullyReceived),
      items: [...itemMap.values()].sort((left, right) => left.sku.localeCompare(right.sku, "zh-Hant"))
    };
  });
}

async function fingerprintErpOrder(order: ReturnType<typeof normalizedErpOrders>[number]): Promise<string> {
  const canonical = JSON.stringify(order);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function fingerprintReceipt(erpReference: string, sku: string, receiptDate: string, cumulativeQuantity: number): Promise<string> {
  const canonical = `${erpReference}||${sku}||${receiptDate}||${cumulativeQuantity.toFixed(4)}`;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function erpReconciliationReferences(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  // Reconciliation follows ERP references across months; ledger display stays month-scoped.
  const rows = await env.DB.prepare(`SELECT erp_reference FROM procurement_batches
    WHERE status IN ('erp_created','received') AND erp_reference IS NOT NULL AND trim(erp_reference) != ''
    UNION SELECT d.erp_reference FROM procurement_batch_erp_documents d JOIN procurement_batches b ON b.id=d.batch_id
    WHERE b.status IN ('erp_created','received') AND trim(d.erp_reference) != ''`).all<{ erp_reference: string }>();
  return json({ references: [...new Set(rows.results.map(row => row.erp_reference.trim()))].sort() });
}

async function reconcileErpOrders(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  const actor = await verifyCompanyUser(request, procurementAccess(env));
  const orders = normalizedErpOrders(await body(request));
  const results: Record<string, unknown>[] = [];
  for (const order of orders) {
    const batch = await env.DB.prepare("SELECT b.id, b.status, b.approved_amount, b.payment_schedule FROM procurement_batches b LEFT JOIN procurement_batch_erp_documents d ON d.batch_id = b.id WHERE (d.erp_reference = ? OR b.erp_reference = ?) AND b.status IN ('erp_created', 'received') LIMIT 1").bind(order.erpReference, order.erpReference).first<Record<string, unknown>>();
    if (!batch) { results.push({ erpReference: order.erpReference, status: "unmatched" }); continue; }
    const baselineRows = await env.DB.prepare("SELECT sku, name, supplier, approved_quantity, unit_cost, approved_amount, received_quantity FROM procurement_batch_items WHERE batch_id = ? ORDER BY sku").bind(batch.id).all<Record<string, unknown>>();
    if (!baselineRows.results.length) { results.push({ erpReference: order.erpReference, batchId: batch.id, status: "missing_baseline" }); continue; }
    const baseline = new Map(baselineRows.results.map((row) => [String(row.sku), row]));
    const erp = new Map(order.items.map((row) => [row.sku, row]));
    const allSkus = [...new Set([...baseline.keys(), ...erp.keys()])].sort((left, right) => left.localeCompare(right, "zh-Hant"));
    const snapshots = allSkus.map((sku) => {
      const before = baseline.get(sku);
      const after = erp.get(sku);
      const approvedQuantity = Number(before?.approved_quantity || 0);
      const erpQuantity = Number(after?.orderedQuantity || 0);
      const unitCostBefore = Number(before?.unit_cost || 0);
      const unitCostAfter = Number(after?.unitCost || 0);
      let differenceType = "unchanged";
      if (!before && after) differenceType = "added";
      else if (before && !after) differenceType = "removed";
      else if (Math.abs(approvedQuantity - erpQuantity) >= 0.0001) differenceType = "quantity";
      else if (Math.abs(unitCostBefore - unitCostAfter) >= 0.01) differenceType = "price";
      return {
        sku,
        name: String(after?.name || before?.name || "").slice(0, 300),
        differenceType,
        approvedQuantity,
        erpQuantity,
        unitCostBefore,
        unitCostAfter,
        receivedQuantity: Number(after?.deliveredQuantity || 0),
        remainingQuantity: Number(after?.remainingQuantity || 0),
        receiptDate: String(after?.receiptDate || ""),
        lifecycleStatus: String(after?.lifecycleStatus || order.sourceStatus || "").slice(0, 120),
        amountDelta: Math.round(((after?.orderedAmount || 0) - Number(before?.approved_amount || 0)) * 100) / 100
      };
    });
    const differences = snapshots.filter((row) => row.differenceType !== "unchanged");
    const amountBefore = Number(batch.approved_amount || 0);
    const amountAfter = Math.round(order.items.reduce((sum, row) => sum + row.orderedAmount, 0) * 100) / 100;
    const fingerprint = await fingerprintErpOrder(order);
    const now = new Date().toISOString();
    if (differences.length) {
      const existing = await env.DB.prepare("SELECT id, status FROM procurement_erp_reconciliations WHERE batch_id = ? AND fingerprint = ?").bind(batch.id, fingerprint).first<Record<string, unknown>>();
      if (existing) { results.push({ erpReference: order.erpReference, batchId: batch.id, status: existing.status, reconciliationId: existing.id }); continue; }
      await env.DB.prepare("UPDATE procurement_erp_reconciliations SET status = 'superseded', reason = '較新的完整採購檔已取代此待確認差異' WHERE batch_id = ? AND status = 'pending'").bind(batch.id).run();
      const reconciliation = await env.DB.prepare("INSERT INTO procurement_erp_reconciliations (batch_id, erp_reference, fingerprint, status, source_status, amount_before, amount_after, amount_delta, difference_count, created_at, created_by) VALUES (?, ?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?) RETURNING id").bind(batch.id, order.erpReference, fingerprint, order.sourceStatus, amountBefore, amountAfter, amountAfter - amountBefore, differences.length, now, actor).first<{ id: number }>();
      if (!reconciliation) throw new RequestValidationError(`${order.erpReference}差異摘要建立失敗。`, 503);
      await env.DB.batch(snapshots.map((row) => env.DB.prepare("INSERT INTO procurement_erp_reconciliation_items (reconciliation_id, sku, name, difference_type, approved_quantity, erp_quantity, unit_cost_before, unit_cost_after, received_quantity, remaining_quantity, receipt_date, lifecycle_status, amount_delta) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(reconciliation.id, row.sku, row.name, row.differenceType, row.approvedQuantity, row.erpQuantity, row.unitCostBefore, row.unitCostAfter, row.receivedQuantity, row.remainingQuantity, row.receiptDate, row.lifecycleStatus, row.amountDelta)));
      results.push({ erpReference: order.erpReference, batchId: batch.id, status: "pending", reconciliationId: reconciliation.id, differenceCount: differences.length });
      continue;
    }
    const received = order.documentClosed || order.fullyReceived || order.items.every((row) => row.remainingQuantity <= 0);
    const receiptStatements: D1PreparedStatement[] = [];
    let commitmentIncrease = 0;
    let receiptEventCount = 0;
    const missingReceiptDates: string[] = [];
    for (const item of order.items) {
      const before = baseline.get(item.sku);
      const previousReceived = Number(before?.received_quantity || 0);
      const quantityDelta = Math.round((item.deliveredQuantity - previousReceived) * 10000) / 10000;
      if (!(quantityDelta > 0)) continue;
      if (!item.receiptDate) { missingReceiptDates.push(item.sku); continue; }
      const supplier = String(before?.supplier || "");
      const foreign = paymentScheduleCountry(batch.payment_schedule, supplier) === "foreign";
      const receiptAmount = Math.round(quantityDelta * item.unitCost * 100) / 100;
      const commitmentAmount = foreign ? Math.round(receiptAmount * 70) / 100 : 0;
      const paymentAmount = foreign ? commitmentAmount : receiptAmount;
      const receiptFingerprint = await fingerprintReceipt(order.erpReference, item.sku, item.receiptDate, item.deliveredQuantity);
      const existingReceipt = await env.DB.prepare("SELECT id FROM procurement_receipt_events WHERE batch_id = ? AND sku = ? AND source_fingerprint = ?").bind(batch.id, item.sku, receiptFingerprint).first();
      if (existingReceipt) continue;
      const sourceBase = `${batch.id}:${item.sku}:${receiptFingerprint}`;
      receiptStatements.push(
        env.DB.prepare("INSERT INTO procurement_receipt_events (batch_id, erp_reference, sku, supplier, receipt_date, receipt_month, quantity_delta, unit_cost, receipt_amount, commitment_amount, payment_amount, cumulative_quantity, source_fingerprint, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(batch.id, order.erpReference, item.sku, supplier, item.receiptDate, item.receiptDate.slice(0, 7), quantityDelta, item.unitCost, receiptAmount, commitmentAmount, paymentAmount, item.deliveredQuantity, receiptFingerprint, now, actor),
        env.DB.prepare("INSERT OR IGNORE INTO procurement_payment_events (batch_id, supplier, erp_reference, event_type, event_date, payment_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(batch.id, supplier, order.erpReference, foreign ? "foreign_receipt" : "domestic_receipt", item.receiptDate, item.receiptDate.slice(0, 7), paymentAmount, `${sourceBase}:payment`, now, actor)
      );
      if (commitmentAmount > 0) {
        receiptStatements.push(env.DB.prepare("INSERT OR IGNORE INTO procurement_commitment_events (batch_id, supplier, erp_reference, event_type, event_date, recognition_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'foreign_receipt', ?, ?, ?, ?, ?, ?)")
          .bind(batch.id, supplier, order.erpReference, item.receiptDate, item.receiptDate.slice(0, 7), commitmentAmount, `${sourceBase}:commitment`, now, actor));
      }
      commitmentIncrease += commitmentAmount;
      receiptEventCount += 1;
    }
    await env.DB.batch([
      ...order.items.map((row) => env.DB.prepare("UPDATE procurement_batch_items SET erp_quantity = ?, received_quantity = ?, remaining_quantity = ?, lifecycle_status = ?, updated_at = ? WHERE batch_id = ? AND sku = ?").bind(row.orderedQuantity, row.deliveredQuantity, row.remainingQuantity, row.lifecycleStatus || order.sourceStatus, now, batch.id, row.sku)),
      ...receiptStatements,
      env.DB.prepare("UPDATE procurement_batches SET status = CASE WHEN ? = 1 THEN 'received' ELSE status END, recognized_commitment_amount = MIN(approved_amount, recognized_commitment_amount + ?), pending_commitment_amount = MAX(0, pending_commitment_amount - ?), updated_at = ? WHERE id = ? AND status IN ('erp_created', 'received')").bind(received ? 1 : 0, commitmentIncrease, commitmentIncrease, now, batch.id),
      env.DB.prepare("INSERT OR IGNORE INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) SELECT id, 'received', approved_amount, 0, approved_amount, '完整採購檔確認全部到貨或已結案', ?, ?, ? FROM procurement_batches WHERE id = ? AND status = 'received'").bind(now, actor, `${batch.id}:received:${fingerprint}`, batch.id)
    ]);
    results.push({ erpReference: order.erpReference, batchId: batch.id, status: received ? "received" : "updated", differenceCount: 0, receiptEventCount, missingReceiptDates });
  }
  return json({ results });
}

function scaledPaymentSchedule(row: Record<string, unknown>, amountAfter: number) {
  const amountBefore = Number(row.approved_amount || 0);
  const parsed = parseJsonText(String(row.payment_schedule || "[]"));
  const schedule = Array.isArray(parsed) ? parsed.map((entry) => ({ ...(entry as Record<string, unknown>) })) : [];
  let allocated = 0;
  schedule.forEach((entry, index) => {
    const amount = index === schedule.length - 1 ? amountAfter - allocated : Math.round(Number(entry.amount || 0) / Math.max(amountBefore, 0.01) * amountAfter * 100) / 100;
    entry.amount = amount;
    allocated += amount;
  });
  const currentRatio = amountBefore > 0 ? Number(row.payment_current_month || 0) / amountBefore : 1;
  const current = schedule.length ? schedule.filter((entry) => entry.month === row.analysis_month).reduce((sum, entry) => sum + Number(entry.amount || 0), 0) : Math.round(amountAfter * currentRatio * 100) / 100;
  return { schedule, current, future: Math.round((amountAfter - current) * 100) / 100 };
}

async function confirmErpReconciliation(request: Request, env: ProcurementEnv, reconciliationId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const input = await body(request);
  const reason = string(input.reason, "差異原因", 500);
  const id = Number(reconciliationId);
  if (!Number.isSafeInteger(id) || id < 1) throw new RequestValidationError("ERP差異編號格式錯誤。");
  const row = await env.DB.prepare("SELECT r.*, b.analysis_month, b.status batch_status, b.approved_amount, b.suggested_amount, b.blocked_amount, b.payment_current_month, b.payment_future_months, b.payment_schedule, b.recognized_commitment_amount, b.pending_commitment_amount, b.supplier_summary, b.revision FROM procurement_erp_reconciliations r JOIN procurement_batches b ON b.id = r.batch_id WHERE r.id = ?").bind(id).first<Record<string, unknown>>();
  if (!row) throw new RequestValidationError("找不到ERP差異摘要。", 404);
  if (row.status === "confirmed") return json({ reconciliationId: id, batchId: row.batch_id, status: "confirmed", duplicate: true });
  if (row.status !== "pending" || !["erp_created", "received"].includes(String(row.batch_status))) throw new RequestValidationError("此差異已被取代或批次狀態已改變，請重新載入。", 409);
  const snapshots = await env.DB.prepare("SELECT * FROM procurement_erp_reconciliation_items WHERE reconciliation_id = ? ORDER BY sku").bind(id).all<Record<string, unknown>>();
  const previousItems = await env.DB.prepare("SELECT sku, supplier, received_quantity FROM procurement_batch_items WHERE batch_id = ?").bind(row.batch_id).all<Record<string, unknown>>();
  const previousBySku = new Map(previousItems.results.map((item) => [String(item.sku), item]));
  const amountAfter = Number(row.amount_after || 0);
  const amountBefore = Number(row.approved_amount || 0);
  const payment = scaledPaymentSchedule(row, amountAfter);
  const now = new Date().toISOString();
  const key = `erp-reconciliation:${id}`;
  const received = snapshots.results.length > 0 && snapshots.results.every((item) => Number(item.remaining_quantity || 0) <= 0);
  const defaultSupplier = ((parseJsonText(String(row.supplier_summary || "[]")) as string[] | null) || [])[0] || "";
  const foreign = paymentScheduleCountry(row.payment_schedule, defaultSupplier) === "foreign";
  const amountDelta = Math.round((amountAfter - amountBefore) * 100) / 100;
  const adjustmentRecognition = foreign ? Math.round(amountDelta * 30) / 100 : amountDelta;
  const adjustmentPending = foreign ? Math.round(amountDelta * 70) / 100 : 0;
  const receiptStatements: D1PreparedStatement[] = [];
  let receiptCommitmentIncrease = 0;
  for (const item of snapshots.results) {
    const before = previousBySku.get(String(item.sku));
    const quantityDelta = Math.round((Number(item.received_quantity || 0) - Number(before?.received_quantity || 0)) * 10000) / 10000;
    if (!(quantityDelta > 0)) continue;
    const receiptDate = String(item.receipt_date || "");
    if (!receiptDate) throw new RequestValidationError(`${item.sku}已有新增到貨量，但完整採購檔缺少實際收貨日期；請補齊後重新匯入。`, 409);
    const supplier = String(before?.supplier || defaultSupplier);
    const itemForeign = paymentScheduleCountry(row.payment_schedule, supplier) === "foreign";
    const receiptAmount = Math.round(quantityDelta * Number(item.unit_cost_after || 0) * 100) / 100;
    const commitmentAmount = itemForeign ? Math.round(receiptAmount * 70) / 100 : 0;
    const paymentAmount = itemForeign ? commitmentAmount : receiptAmount;
    const receiptFingerprint = await fingerprintReceipt(String(row.erp_reference), String(item.sku), receiptDate, Number(item.received_quantity || 0));
    const existingReceipt = await env.DB.prepare("SELECT id FROM procurement_receipt_events WHERE batch_id = ? AND sku = ? AND source_fingerprint = ?").bind(row.batch_id, item.sku, receiptFingerprint).first();
    if (existingReceipt) continue;
    const sourceBase = `${row.batch_id}:${item.sku}:${receiptFingerprint}`;
    receiptStatements.push(
      env.DB.prepare("INSERT INTO procurement_receipt_events (batch_id, erp_reference, sku, supplier, receipt_date, receipt_month, quantity_delta, unit_cost, receipt_amount, commitment_amount, payment_amount, cumulative_quantity, source_fingerprint, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(row.batch_id, row.erp_reference, item.sku, supplier, receiptDate, receiptDate.slice(0, 7), quantityDelta, item.unit_cost_after, receiptAmount, commitmentAmount, paymentAmount, item.received_quantity, receiptFingerprint, now, access.email),
      env.DB.prepare("INSERT OR IGNORE INTO procurement_payment_events (batch_id, supplier, erp_reference, event_type, event_date, payment_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(row.batch_id, supplier, row.erp_reference, itemForeign ? "foreign_receipt" : "domestic_receipt", receiptDate, receiptDate.slice(0, 7), paymentAmount, `${sourceBase}:payment`, now, access.email)
    );
    if (commitmentAmount > 0) receiptStatements.push(env.DB.prepare("INSERT OR IGNORE INTO procurement_commitment_events (batch_id, supplier, erp_reference, event_type, event_date, recognition_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'foreign_receipt', ?, ?, ?, ?, ?, ?)").bind(row.batch_id, supplier, row.erp_reference, receiptDate, receiptDate.slice(0, 7), commitmentAmount, `${sourceBase}:commitment`, now, access.email));
    receiptCommitmentIncrease += commitmentAmount;
  }
  if (Math.abs(adjustmentRecognition) >= 0.01) {
    receiptStatements.push(env.DB.prepare("INSERT OR IGNORE INTO procurement_commitment_events (batch_id, supplier, erp_reference, event_type, event_date, recognition_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, ?)").bind(row.batch_id, defaultSupplier, row.erp_reference, now.slice(0, 10), now.slice(0, 7), adjustmentRecognition, `${key}:commitment-adjustment`, now, access.email));
    if (foreign) receiptStatements.push(env.DB.prepare("INSERT OR IGNORE INTO procurement_payment_events (batch_id, supplier, erp_reference, event_type, event_date, payment_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'adjustment', ?, ?, ?, ?, ?, ?)").bind(row.batch_id, defaultSupplier, row.erp_reference, now.slice(0, 10), now.slice(0, 7), adjustmentRecognition, `${key}:payment-adjustment`, now, access.email));
  }
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE procurement_batches SET status = CASE WHEN ? = 1 THEN 'received' ELSE 'erp_created' END, manual_amount = ? + blocked_amount, approved_amount = ?, adjustment_amount = ? - suggested_amount, payment_current_month = ?, payment_future_months = ?, payment_schedule = ?, recognized_commitment_amount = MAX(0, MIN(?, recognized_commitment_amount + ? + ?)), pending_commitment_amount = MAX(0, pending_commitment_amount + ? - ?), updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND status IN ('erp_created', 'received')").bind(received ? 1 : 0, amountAfter, amountAfter, amountAfter, payment.current, payment.future, JSON.stringify(payment.schedule), amountAfter, adjustmentRecognition, receiptCommitmentIncrease, adjustmentPending, receiptCommitmentIncrease, now, row.batch_id, row.revision),
    env.DB.prepare("UPDATE procurement_erp_reconciliations SET status = 'confirmed', confirmed_at = ?, confirmed_by = ?, reason = ? WHERE id = ? AND status = 'pending'").bind(now, access.email, reason, id),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) VALUES (?, 'corrected', ?, ?, ?, ?, ?, ?, ?)").bind(row.batch_id, amountBefore, amountAfter - amountBefore, amountAfter, `ERP差異確認：${reason}`, now, access.email, key),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_notifications (batch_id, event_id, event_type, recipient, status, created_at) SELECT ?, id, 'corrected', ?, 'pending', ? FROM procurement_events WHERE idempotency_key = ?").bind(row.batch_id, access.settings.notificationRecipient, now, key),
    env.DB.prepare("DELETE FROM procurement_batch_items WHERE batch_id = ?").bind(row.batch_id),
    ...receiptStatements,
    ...snapshots.results.filter((item) => Number(item.erp_quantity || 0) > 0).map((item) => env.DB.prepare("INSERT INTO procurement_batch_items (batch_id, sku, name, supplier, approved_quantity, unit_cost, approved_amount, erp_quantity, received_quantity, remaining_quantity, lifecycle_status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(row.batch_id, item.sku, item.name, String(previousBySku.get(String(item.sku))?.supplier || defaultSupplier), item.erp_quantity, item.unit_cost_after, Number(item.erp_quantity || 0) * Number(item.unit_cost_after || 0), item.erp_quantity, item.received_quantity, item.remaining_quantity, item.lifecycle_status, now))
  ]);
  if (Number(result[0].meta.changes || 0) === 0) throw new RequestValidationError("批次已被其他操作更新，請重新載入。", 409);
  return json({ reconciliationId: id, batchId: row.batch_id, status: "confirmed", amountBefore, amountAfter, amountDelta: amountAfter - amountBefore, notification: "pending", duplicate: false });
}

async function markErpReconciliationSourceError(request: Request, env: ProcurementEnv, reconciliationId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const input = await body(request);
  const reason = string(input.reason, "ERP資料錯誤原因", 500);
  const id = Number(reconciliationId);
  if (!Number.isSafeInteger(id) || id < 1) throw new RequestValidationError("ERP差異編號格式錯誤。");
  const now = new Date().toISOString();
  const result = await env.DB.prepare("UPDATE procurement_erp_reconciliations SET status = 'source_error', confirmed_at = ?, confirmed_by = ?, reason = ? WHERE id = ? AND status = 'pending'").bind(now, access.email, reason, id).run();
  if (Number(result.meta.changes || 0) !== 1) throw new RequestValidationError("此ERP差異已由其他同事處理或被新版資料取代，請重新載入。", 409);
  return json({ reconciliationId: id, status: "source_error", reason, updatedAt: now, updatedBy: access.email });
}

const COLLABORATION_STAGES = new Set(["analysis", "downloaded", "first_reviewed", "second_reviewed", "pending_approval", "approved", "erp_created"]);
const COLLABORATION_ENCODINGS = new Set(["gzip-base64", "json"]);

function serializeCollaborationDraft(row: Record<string, unknown>, includePayload = false): Record<string, unknown> {
  const result: Record<string, unknown> = {
    id: String(row.id),
    analysisMonth: String(row.analysis_month),
    checkpoint: String(row.checkpoint),
    workflowType: String(row.workflow_type),
    batchId: String(row.batch_id || ""),
    stage: String(row.stage),
    workUnitLabel: String(row.work_unit_label || ""),
    parentBatchId: String(row.parent_batch_id || ""),
    workUnitIds: parseJsonText(String(row.work_unit_ids || "[]")) || [],
    supplierSummary: parseJsonText(String(row.supplier_summary || "[]")) || [],
    amount: Number(row.amount || 0),
    revision: Number(row.revision || 1),
    createdAt: String(row.created_at),
    createdBy: String(row.created_by),
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by)
  };
  if (includePayload) {
    result.payloadEncoding = String(row.payload_encoding);
    result.payload = String(row.payload);
    result.payloadSha256 = String(row.payload_sha256);
  }
  return result;
}

async function listCollaborationDrafts(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const url = new URL(request.url);
  const requestedMonth = month(url.searchParams.get("month"));
  const crossMonth = url.searchParams.get("scope") === "cross-month";
  const currentMonth = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 7);
  const rows = await env.DB.prepare(
    `SELECT id, analysis_month, checkpoint, workflow_type, batch_id, stage, work_unit_label, parent_batch_id, work_unit_ids, supplier_summary, amount, revision, created_at, created_by, updated_at, updated_by
     FROM procurement_collaboration_drafts d
     WHERE ${crossMonth ? "analysis_month < ?" : "analysis_month = ?"}
       AND stage != 'erp_created' AND removed_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM procurement_batches b WHERE b.id = d.batch_id AND b.status IN ('revoked','received','erp_created'))
     ORDER BY CASE WHEN stage = 'analysis' AND (work_unit_label = '' OR work_unit_label = '尚未選擇審核單位') THEN 0 ELSE 1 END, updated_at DESC LIMIT 200`
  ).bind(crossMonth ? currentMonth : requestedMonth).all<Record<string, unknown>>();
  return json({ month: requestedMonth, drafts: rows.results.map((row) => serializeCollaborationDraft(row)) });
}

// Read-only: reuse company permissions and original snapshot/hash; never restore or write a workflow.
async function latestDecisionSource(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const row = await env.DB.prepare(
    `SELECT id, analysis_month, checkpoint, workflow_type, batch_id, stage, work_unit_label, parent_batch_id, work_unit_ids, supplier_summary, amount, payload_encoding, payload, payload_sha256, revision, created_at, created_by, updated_at, updated_by
     FROM procurement_collaboration_drafts
     WHERE removed_at IS NULL AND stage = 'analysis'
       AND (work_unit_label = '' OR work_unit_label = '尚未選擇審核單位')
       AND (work_unit_ids IS NULL OR work_unit_ids = '[]')
     ORDER BY CASE WHEN COALESCE(NULLIF(parent_batch_id, ''), id) GLOB 'PLAN-[0-9]*-*'
       THEN substr(COALESCE(NULLIF(parent_batch_id, ''), id), 6, 14)
       ELSE replace(replace(replace(replace(substr(created_at, 1, 19), '-', ''), ':', ''), 'T', ''), ' ', '') END DESC,
       created_at DESC, id DESC LIMIT 1`
  ).first<Record<string, unknown>>();
  return json({ draft: row ? serializeCollaborationDraft(row, new URL(request.url).searchParams.get('metadata') !== '1') : null });
}

async function getCollaborationDraft(request: Request, env: ProcurementEnv, draftId: string): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const id = string(draftId, "協作草稿編號", 100);
  const row = await env.DB.prepare(
    "SELECT id, analysis_month, checkpoint, workflow_type, batch_id, stage, work_unit_label, parent_batch_id, work_unit_ids, supplier_summary, amount, payload_encoding, payload, payload_sha256, revision, created_at, created_by, updated_at, updated_by FROM procurement_collaboration_drafts WHERE id = ? AND removed_at IS NULL"
  ).bind(id).first<Record<string, unknown>>();
  if (!row) throw new RequestValidationError("找不到這筆公司共用協作草稿。", 404);
  return json({ draft: serializeCollaborationDraft(row, true) });
}

async function saveCollaborationDraft(request: Request, env: ProcurementEnv, draftId: string, autoParent = false): Promise<Response> {
  requireSameOrigin(request, env);
  const actor = await verifyCompanyUser(request, procurementAccess(env));
  if (autoParent && request.headers.get('X-Procurement-Version') !== ACTIVITY_VERSION) throw new RequestValidationError('母批次自動共用已有新版，請先保留內容並重新載入最新版。',409);
  const input = await collaborationBody(request);
  const id = string(draftId, "協作草稿編號", 100);
  const analysisMonth = month(input.analysisMonth);
  const checkpoint = string(input.checkpoint, "使用時點", 20);
  if (!["month-start", "mid-month", "month-end"].includes(checkpoint)) throw new RequestValidationError("使用時點格式錯誤。");
  const workflowType = string(input.workflowType, "採購流程", 40);
  const batchId = input.batchId ? string(input.batchId, "正式批次編號", 120) : "";
  const stage = string(input.stage, "草稿階段", 30);
  if (!COLLABORATION_STAGES.has(stage)) throw new RequestValidationError("草稿階段格式錯誤。");
  const workUnitLabel = String(input.workUnitLabel || "").normalize("NFKC").trim();
  if (workUnitLabel.length > 300) throw new RequestValidationError("審核單位名稱過長。");
  const parentBatchId = input.parentBatchId ? string(input.parentBatchId, "母批次編號", 120) : "";
  const workUnitIdsInput = input.workUnitIds == null ? [] : input.workUnitIds;
  if (!Array.isArray(workUnitIdsInput) || workUnitIdsInput.length > 100 || workUnitIdsInput.some((value) => typeof value !== "string" || !value.trim() || value.length > 300)) throw new RequestValidationError("審核單位範圍格式錯誤。");
  const workUnitIds = JSON.stringify([...new Set(workUnitIdsInput.map((value) => value.trim()))]);
  const suppliers = input.supplierSummary == null ? [] : input.supplierSummary;
  if (!Array.isArray(suppliers) || suppliers.length > 100 || suppliers.some((value) => typeof value !== "string" || !value.trim() || value.trim().length > 120)) {
    throw new RequestValidationError("供應商摘要格式錯誤。");
  }
  const amount = money(input.amount, "草稿採購金額");
  const payloadEncoding = string(input.payloadEncoding, "草稿壓縮格式", 20);
  if (!COLLABORATION_ENCODINGS.has(payloadEncoding)) throw new RequestValidationError("草稿壓縮格式錯誤。");
  const payload = string(input.payload, "協作草稿內容", 6 * 1024 * 1024);
  if (payloadEncoding === "gzip-base64" && !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) throw new RequestValidationError("協作草稿壓縮內容格式錯誤。");
  if (payloadEncoding === "json") {
    try { JSON.parse(payload); } catch { throw new RequestValidationError("協作草稿內容不是有效 JSON。"); }
  }
  const payloadSha256 = string(input.payloadSha256, "草稿雜湊", 64).toLocaleLowerCase("en-US");
  if (!/^[a-f0-9]{64}$/.test(payloadSha256)) throw new RequestValidationError("草稿雜湊格式錯誤。");
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(payload));
  const actualSha256 = [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
  if (actualSha256 !== payloadSha256) throw new RequestValidationError("協作草稿內容檢核失敗，請重新發布。");
  const parentProof = autoParent ? await completeParentPayload(payload,payloadEncoding,{id,month:analysisMonth,checkpoint,workflowType}) : null;
  if(autoParent && (stage!=='analysis' || batchId || parentBatchId!==id || workUnitIds!=='[]' || workUnitLabel!=='尚未選擇審核單位' || amount!==0)) throw new RequestValidationError('完整母批次外層身分不符，未發布。');
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isInteger(expectedRevision) || expectedRevision < 0) throw new RequestValidationError("協作草稿版本格式錯誤。");
  const supplierSummary = JSON.stringify([...new Set(suppliers.map((value) => value.trim()))]);
  const now = new Date().toISOString();
  const existing = await env.DB.prepare("SELECT revision, removed_at, payload_sha256, stage, batch_id, parent_batch_id, work_unit_ids, work_unit_label FROM procurement_collaboration_drafts WHERE id = ?").bind(id).first<{ revision: number; removed_at: string | null; payload_sha256:string;stage:string;batch_id:string|null;parent_batch_id:string|null;work_unit_ids:string|null;work_unit_label:string|null }>();
  if (existing?.removed_at) throw new RequestValidationError("這筆協作草稿已由管理者移出共用清單；如需重新發布，請建立新的分批審核草稿。", 409);
  if(autoParent && existing && (existing.payload_sha256!==payloadSha256 || existing.stage!=='analysis'||existing.batch_id||existing.parent_batch_id!==id||existing.work_unit_ids!=='[]'||existing.work_unit_label!=='尚未選擇審核單位')) throw new RequestValidationError('同編號共用批次已有其他內容或已處理，原資料保留，不自動覆蓋。',409);
  if (!existing) {
    if (expectedRevision !== 0) throw new RequestValidationError("協作草稿已不存在或版本已改變，請重新整理。", 409);
    await env.DB.prepare(
      "INSERT INTO procurement_collaboration_drafts (id, analysis_month, checkpoint, workflow_type, batch_id, stage, work_unit_label, parent_batch_id, work_unit_ids, supplier_summary, amount, payload_encoding, payload, payload_sha256, revision, created_at, created_by, updated_at, updated_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)" + (autoParent ? ' ON CONFLICT(id) DO NOTHING' : '')
    ).bind(id, analysisMonth, checkpoint, workflowType, batchId || null, stage, workUnitLabel, parentBatchId || null, workUnitIds, supplierSummary, amount, payloadEncoding, payload, payloadSha256, parentProof?.startedAt || now, actor, now, actor).run();
  } else if(!autoParent) {
    if (Number(existing.revision) !== expectedRevision) throw new RequestValidationError("這筆協作草稿已由其他同事更新，為避免覆蓋，請重新開啟公司共用最新版。", 409);
    const updated = await env.DB.prepare(
      "UPDATE procurement_collaboration_drafts SET analysis_month = ?, checkpoint = ?, workflow_type = ?, batch_id = ?, stage = ?, work_unit_label = ?, parent_batch_id = ?, work_unit_ids = ?, supplier_summary = ?, amount = ?, payload_encoding = ?, payload = ?, payload_sha256 = ?, revision = revision + 1, updated_at = ?, updated_by = ? WHERE id = ? AND revision = ?"
    ).bind(analysisMonth, checkpoint, workflowType, batchId || null, stage, workUnitLabel, parentBatchId || null, workUnitIds, supplierSummary, amount, payloadEncoding, payload, payloadSha256, now, actor, id, expectedRevision).run();
    if (Number(updated.meta.changes || 0) !== 1) throw new RequestValidationError("這筆協作草稿已由其他同事更新，為避免覆蓋，請重新開啟公司共用最新版。", 409);
  }
  if(autoParent){const check=await env.DB.prepare('SELECT payload_sha256, stage, removed_at FROM procurement_collaboration_drafts WHERE id = ?').bind(id).first<{payload_sha256:string;stage:string;removed_at:string|null}>();if(!check||check.payload_sha256!==payloadSha256||check.stage!=='analysis'||check.removed_at)throw new RequestValidationError('其他同事已建立不同內容的批次，原資料保留，請重新讀取共用來源。',409);}
  const saved = await env.DB.prepare(
    "SELECT id, analysis_month, checkpoint, workflow_type, batch_id, stage, work_unit_label, parent_batch_id, work_unit_ids, supplier_summary, amount, revision, created_at, created_by, updated_at, updated_by FROM procurement_collaboration_drafts WHERE id = ?"
  ).bind(id).first<Record<string, unknown>>();
  return json({ draft: serializeCollaborationDraft(saved || {}) }, existing ? 200 : 201);
}

async function removeCollaborationDraft(request: Request, env: ProcurementEnv, draftId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const id = string(draftId, "協作草稿編號", 100);
  const existing = await env.DB.prepare(
    "SELECT stage, work_unit_label, revision FROM procurement_collaboration_drafts WHERE id = ? AND removed_at IS NULL"
  ).bind(id).first<{ stage: string; work_unit_label: string; revision: number }>();
  if (!existing) throw new RequestValidationError("找不到這筆公司共用協作草稿，可能已被其他同事移出。", 404);
  if (existing.stage === "analysis" && (!existing.work_unit_label || existing.work_unit_label === "尚未選擇審核單位")) {
    throw new RequestValidationError("母批次固定置頂供後續分批使用，不能從協作區移除。", 409);
  }
  if (["pending_approval", "approved", "erp_created"].includes(existing.stage)) {
    throw new RequestValidationError("待核准、已核准或已建立ERP的批次不能從協作區移除。", 409);
  }
  const now = new Date().toISOString();
  const removed = await env.DB.prepare(
    "UPDATE procurement_collaboration_drafts SET removed_at = ?, removed_by = ?, updated_at = ?, updated_by = ?, revision = revision + 1 WHERE id = ? AND revision = ? AND removed_at IS NULL"
  ).bind(now, access.email, now, access.email, id, existing.revision).run();
  if (Number(removed.meta.changes || 0) !== 1) throw new RequestValidationError("這筆協作草稿已由其他同事更新，請重新整理後再試。", 409);
  return json({ id, removed: true, removedAt: now, removedBy: access.email });
}

function serializeCostSnapshot(row: Record<string, unknown>) {
  return {
    analysisMonth: String(row.analysis_month),
    checkpoint: String(row.checkpoint),
    dataAsOfDate: String(row.data_as_of_date),
    inventoryDate: String(row.inventory_date),
    pendingDate: String(row.pending_date),
    transferDate: String(row.transfer_date),
    salesDate: String(row.sales_date),
    forecastCost: Number(row.forecast_cost),
    managementCostToDate: Number(row.management_cost_to_date),
    actualReceiptCost: Number(row.actual_receipt_cost),
    directCost: Number(row.direct_cost),
    kuanmuBaseCost: Number(row.kuanmu_base_cost),
    kuanmuIntercompanyRevenue: Number(row.kuanmu_intercompany_revenue),
    currentInventoryCost: Number(row.current_inventory_cost),
    inventoryBridgeCost: row.inventory_bridge_cost == null ? null : Number(row.inventory_bridge_cost),
    source: String(row.source),
    maxSalesDate: row.max_sales_date == null ? "" : String(row.max_sales_date),
    transferReceivedCount: Number(row.transfer_received_count),
    b3MatchedCount: Number(row.b3_matched_count),
    warnings: parseJsonText(String(row.warnings || "[]")) || [],
    sourceHashes: parseJsonText(String(row.source_hashes || "{}")) || {},
    calculationVersion: String(row.calculation_version),
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by)
  };
}

const COST_SNAPSHOT_COLUMNS = "analysis_month, checkpoint, data_as_of_date, inventory_date, pending_date, transfer_date, sales_date, forecast_cost, management_cost_to_date, actual_receipt_cost, direct_cost, kuanmu_base_cost, kuanmu_intercompany_revenue, current_inventory_cost, inventory_bridge_cost, source, max_sales_date, transfer_received_count, b3_matched_count, warnings, source_hashes, calculation_version, updated_at, updated_by";

async function costSnapshot(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const requestedMonth = month(new URL(request.url).searchParams.get("month"));
  const row = await env.DB.prepare(`SELECT ${COST_SNAPSHOT_COLUMNS} FROM procurement_cost_snapshots WHERE analysis_month = ?`).bind(requestedMonth).first<Record<string, unknown>>();
  return json({ month: requestedMonth, snapshot: row ? serializeCostSnapshot(row) : null });
}

async function saveCostSnapshot(request: Request, env: ProcurementEnv, closing = false): Promise<Response> {
  requireSameOrigin(request, env);
  const { email: actor } = await verifyApprover(request, env);
  const input = await body(request);
  if (closing && request.headers.get("X-Procurement-Version") !== ACTIVITY_VERSION) throw new RequestValidationError("月底結算已有新版，請重新載入最新版。", 409);
  const analysisMonth = month(input.analysisMonth);
  const checkpoint = string(input.checkpoint, "使用時點", 20);
  if (!["month-start", "mid-month", "month-end"].includes(checkpoint)) throw new RequestValidationError("使用時點格式錯誤。");
  const inventoryDate = isoDate(input.inventoryDate, "庫存截止日");
  const pendingDate = isoDate(input.pendingDate, "採購單截止日");
  const transferDate = isoDate(input.transferDate, "調撥單截止日");
  const salesDate = isoDate(input.salesDate, "銷售截止日");
  const dataAsOfDate = isoDate(input.dataAsOfDate, "資料截止日");
  if (!closing && checkpoint === "month-end") throw new RequestValidationError("請由第6張月底結算卡片驗證與確認。", 409);
  const previous = await env.DB.prepare("SELECT checkpoint, updated_at, source_hashes FROM procurement_cost_snapshots WHERE analysis_month = ?").bind(analysisMonth).first<{checkpoint: string; updated_at: string; source_hashes: string}>();
  if (!closing && previous?.checkpoint === "month-end") throw new RequestValidationError("本月已有月底結算；一般採購不覆蓋，請到第6張卡片修訂。", 409);
  const closingToken = closing ? crypto.randomUUID() : "";
  let closingReason = "";
  if (closing) {
    closingReason = string(input.closingReason, "結算／修訂原因", 300);
    const [year, monthNumber] = analysisMonth.split("-").map(Number);
    const end = `${analysisMonth}-${new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()}`;
    const today = new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10);
    if (checkpoint !== "month-end" || end > today || [dataAsOfDate, inventoryDate, pendingDate, transferDate, salesDate].some(date => date !== end) || input.closingConfirmed !== true) throw new RequestValidationError("月底結算須確認整月完整來源及該月底快照，截止日須一致且月份已結束。", 400);
    if (typeof input.expectedUpdatedAt !== "string" || input.expectedUpdatedAt !== (previous?.updated_at || "") || String(input.expectedClosingToken || "") !== String((parseJsonText(previous?.source_hashes || "{}") as Record<string, unknown>)?.__closing || "")) throw new RequestValidationError("結算來源版本已更新，請重新驗證並核對差異；原版本保留。", 409);
  }
  const warnings = Array.isArray(input.warnings) ? input.warnings.map((item) => String(item || "").trim()).filter(Boolean) : [];
  if (warnings.length > 30 || warnings.some((item) => item.length > 300)) throw new RequestValidationError("成本摘要警示格式錯誤。");
  const sourceHashesInput = input.sourceHashes && typeof input.sourceHashes === "object" && !Array.isArray(input.sourceHashes) ? input.sourceHashes as Record<string, unknown> : {};
  const sourceHashes = Object.fromEntries(Object.entries(sourceHashesInput).map(([key, value]) => [String(key).slice(0, 40), String(value || "").slice(0, 128)]));
  if (closing) sourceHashes.__closing = closingToken;
  if (Object.keys(sourceHashes).length > 20) throw new RequestValidationError("來源摘要格式錯誤。");
  const values = {
    forecastCost: money(input.forecastCost, "預估整月成本耗用"),
    managementCostToDate: money(input.managementCostToDate, "本月至今成本耗用"),
    actualReceiptCost: money(input.actualReceiptCost, "實際收貨成本"),
    directCost: money(input.directCost, "寬承直接成本"),
    kuanmuBaseCost: money(input.kuanmuBaseCost, "寬沐供貨原始成本"),
    kuanmuIntercompanyRevenue: money(input.kuanmuIntercompanyRevenue, "寬承對寬沐計價參考"),
    currentInventoryCost: money(input.currentInventoryCost, "寬承體系庫存成本"),
    inventoryBridgeCost: input.inventoryBridgeCost == null ? null : money(input.inventoryBridgeCost, "庫存公式驗證", true),
    transferReceivedCount: Number(input.transferReceivedCount),
    b3MatchedCount: Number(input.b3MatchedCount)
  };
  if (![values.transferReceivedCount, values.b3MatchedCount].every((value) => Number.isSafeInteger(value) && value >= 0 && value <= 10_000_000)) throw new RequestValidationError("成本摘要筆數格式錯誤。");
  const source = string(input.source, "成本摘要來源", 40);
  const maxSalesDate = input.maxSalesDate ? isoDate(input.maxSalesDate, "銷售資料最新日期") : null;
  const calculationVersion = string(input.calculationVersion, "計算版本", 80);
  const now = new Date().toISOString();
  const snapshotJson = JSON.stringify({ analysisMonth, checkpoint, dataAsOfDate, inventoryDate, pendingDate, transferDate, salesDate, ...values, source, maxSalesDate, warnings, sourceHashes, calculationVersion, ...(closing ? { closingReason, confirmedAt: now, confirmedBy: actor, previousUpdatedAt: input.expectedUpdatedAt } : {}) });
  const canonical = env.DB.prepare(`INSERT INTO procurement_cost_snapshots (${COST_SNAPSHOT_COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(analysis_month) DO UPDATE SET checkpoint = excluded.checkpoint, data_as_of_date = excluded.data_as_of_date, inventory_date = excluded.inventory_date, pending_date = excluded.pending_date, transfer_date = excluded.transfer_date, sales_date = excluded.sales_date, forecast_cost = excluded.forecast_cost, management_cost_to_date = excluded.management_cost_to_date, actual_receipt_cost = excluded.actual_receipt_cost, direct_cost = excluded.direct_cost, kuanmu_base_cost = excluded.kuanmu_base_cost, kuanmu_intercompany_revenue = excluded.kuanmu_intercompany_revenue, current_inventory_cost = excluded.current_inventory_cost, inventory_bridge_cost = excluded.inventory_bridge_cost, source = excluded.source, max_sales_date = excluded.max_sales_date, transfer_received_count = excluded.transfer_received_count, b3_matched_count = excluded.b3_matched_count, warnings = excluded.warnings, source_hashes = excluded.source_hashes, calculation_version = excluded.calculation_version, updated_at = excluded.updated_at, updated_by = excluded.updated_by ${closing ? "WHERE procurement_cost_snapshots.updated_at = ? AND COALESCE(json_extract(procurement_cost_snapshots.source_hashes, '$.__closing'), '') = ?" : ""}`)
      .bind(analysisMonth, checkpoint, dataAsOfDate, inventoryDate, pendingDate, transferDate, salesDate, values.forecastCost, values.managementCostToDate, values.actualReceiptCost, values.directCost, values.kuanmuBaseCost, values.kuanmuIntercompanyRevenue, values.currentInventoryCost, values.inventoryBridgeCost, source, maxSalesDate, values.transferReceivedCount, values.b3MatchedCount, JSON.stringify(warnings), JSON.stringify(sourceHashes), calculationVersion, now, actor, ...(closing ? [String(input.expectedUpdatedAt), String(input.expectedClosingToken || "")] : []));
  const history = closing
    ? env.DB.prepare("INSERT INTO procurement_cost_snapshot_history (analysis_month, checkpoint, data_as_of_date, snapshot, created_at, created_by) SELECT ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM procurement_cost_snapshots WHERE analysis_month = ? AND json_extract(source_hashes, '$.__closing') = ?)").bind(analysisMonth, checkpoint, dataAsOfDate, snapshotJson, now, actor, analysisMonth, closingToken)
    : env.DB.prepare("INSERT INTO procurement_cost_snapshot_history (analysis_month, checkpoint, data_as_of_date, snapshot, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)").bind(analysisMonth, checkpoint, dataAsOfDate, snapshotJson, now, actor);
  const saved = await env.DB.batch([canonical, history]);
  if (closing && Number(saved[0].meta.changes || 0) !== 1) throw new RequestValidationError("結算版本已被其他人更新，未覆蓋；請重新驗證。", 409);
  const row = await env.DB.prepare(`SELECT ${COST_SNAPSHOT_COLUMNS} FROM procurement_cost_snapshots WHERE analysis_month = ?`).bind(analysisMonth).first<Record<string, unknown>>();
  if (!row) throw new RequestValidationError("公司共用成本快照儲存失敗。", 503);
  return json({ month: analysisMonth, snapshot: serializeCostSnapshot(row) });
}

function serializeMonthPlan(row: Record<string, unknown>) {
  const revenueChannels = parseJsonText(String(row.revenue_channels || "[]")) || [];
  const terminalForecastRevenue = Array.isArray(revenueChannels)
    ? revenueChannels.reduce((sum, item) => sum + Number(item && typeof item === "object" ? (item as Record<string, unknown>).amount || 0 : 0), 0)
    : 0;
  const fullBudgetAmount = Number(row.full_budget_amount);
  const storedReleasedBudgetAmount = Number(row.budget_amount);
  const releasedBudgetAmount = Math.min(fullBudgetAmount, storedReleasedBudgetAmount > 0
    ? storedReleasedBudgetAmount
    : Math.round(fullBudgetAmount * 0.5 * 100) / 100);
  return {
    analysisMonth: String(row.analysis_month),
    scenario: String(row.scenario),
    forecastRevenue: Number(row.forecast_revenue),
    forecastCostOutflow: Number(row.forecast_cost_outflow),
    targetEndingInventoryCost: Number(row.target_ending_inventory_cost),
    openingInventoryCost: Number(row.opening_inventory_cost),
    expectedSupplierReturns: Number(row.expected_supplier_returns),
    fullBudgetAmount,
    releasedBudgetAmount,
    budgetAmount: releasedBudgetAmount,
    terminalForecastRevenue: Math.round(terminalForecastRevenue * 100) / 100,
    revenueChannels,
    sourceNote: String(row.source_note),
    updatedAt: String(row.updated_at),
    updatedBy: String(row.updated_by)
  };
}

async function monthPlan(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const requestedMonth = month(new URL(request.url).searchParams.get("month"));
  const row = await env.DB.prepare(
    "SELECT analysis_month, scenario, forecast_revenue, forecast_cost_outflow, target_ending_inventory_cost, opening_inventory_cost, expected_supplier_returns, budget_amount, full_budget_amount, revenue_channels, source_note, updated_at, updated_by FROM procurement_month_plans WHERE analysis_month = ?"
  ).bind(requestedMonth).first<Record<string, unknown>>();
  return json({ month: requestedMonth, plan: row ? serializeMonthPlan(row) : null });
}

async function saveMonthPlan(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  const { email: actor } = await verifyApprover(request, env);
  if (request.headers.get("X-Procurement-Version") !== ACTIVITY_VERSION) throw new RequestValidationError("業績預估儲存已有新版，請先保留內容並重新載入最新版。", 409);
  const input = await body(request);
  const analysisMonth = month(input.analysisMonth);
  const previous = await env.DB.prepare("SELECT updated_at FROM procurement_month_plans WHERE analysis_month = ?").bind(analysisMonth).first<{updated_at:string}>();
  if (typeof input.expectedUpdatedAt !== "string" || input.expectedUpdatedAt !== (previous?.updated_at || "")) throw new RequestValidationError("公司預估已由其他操作更新；本頁內容未覆蓋，請先重新讀取並比對本機暫存。", 409);
  const checkpoint = string(input.checkpoint || "month-start", "使用時點", 20);
  if (!["month-start", "mid-month", "month-end"].includes(checkpoint)) throw new RequestValidationError("使用時點格式錯誤。");
  const revenueChannels = Array.isArray(input.revenueChannels) ? input.revenueChannels : [];
  if (revenueChannels.length > 100) throw new RequestValidationError("通路營收明細最多100列。");
  const normalizedChannels = revenueChannels.map((row) => {
    if (!row || typeof row !== "object" || Array.isArray(row)) throw new RequestValidationError("通路營收明細格式錯誤。");
    const item = row as Record<string, unknown>;
    const company = string(item.company, "公司", 20);
    if (!["寬承", "寬沐"].includes(company)) throw new RequestValidationError("公司只能選寬承或寬沐。");
    return { company, channel: string(item.channel, "通路名稱", 80), amount: money(item.amount, "通路預估營收") };
  });
  const forecastRevenue = money(input.forecastRevenue, "寬承預估認列營收");
  const forecastCostOutflow = money(input.forecastCostOutflow, "整月預估成本耗用");
  const targetEndingInventoryCost = money(input.targetEndingInventoryCost, "目標期末庫存成本");
  const openingInventoryCost = money(input.openingInventoryCost, "期初庫存成本");
  const expectedSupplierReturns = money(input.expectedSupplierReturns, "預計供應商退貨", true);
  const fullBudgetAmount = money(input.fullBudgetAmount, "整月預估可採購額度");
  const requestedReleasedBudgetAmount = money(input.releasedBudgetAmount, "目前已釋放可採購額度");
  const releasedBudgetAmount = Math.min(fullBudgetAmount, requestedReleasedBudgetAmount > 0
    ? requestedReleasedBudgetAmount
    : Math.round(fullBudgetAmount * 0.5 * 100) / 100);
  const sourceNote = string(input.sourceNote, "額度來源註記", 500);
  const now = new Date(Math.max(Date.now(), (Date.parse(previous?.updated_at || "") || 0) + 1)).toISOString();
  const snapshot = JSON.stringify({
    analysisMonth, checkpoint, scenario: "neutral", forecastRevenue, forecastCostOutflow,
    targetEndingInventoryCost, openingInventoryCost, expectedSupplierReturns,
    budgetAmount: releasedBudgetAmount, releasedBudgetAmount, fullBudgetAmount,
    revenueChannels: normalizedChannels, sourceNote, updatedAt: now, updatedBy: actor
  });
  const saved = await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO procurement_month_plans (analysis_month, scenario, forecast_revenue, forecast_cost_outflow, target_ending_inventory_cost, opening_inventory_cost, expected_supplier_returns, budget_amount, full_budget_amount, revenue_channels, source_note, created_at, created_by, updated_at, updated_by) SELECT ?, 'neutral', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE ? = '' OR EXISTS (SELECT 1 FROM procurement_month_plans WHERE analysis_month = ? AND updated_at = ?) ON CONFLICT(analysis_month) DO UPDATE SET forecast_revenue = excluded.forecast_revenue, forecast_cost_outflow = excluded.forecast_cost_outflow, target_ending_inventory_cost = excluded.target_ending_inventory_cost, opening_inventory_cost = excluded.opening_inventory_cost, expected_supplier_returns = excluded.expected_supplier_returns, budget_amount = excluded.budget_amount, full_budget_amount = excluded.full_budget_amount, revenue_channels = excluded.revenue_channels, source_note = excluded.source_note, updated_at = excluded.updated_at, updated_by = excluded.updated_by WHERE procurement_month_plans.updated_at = ?"
    ).bind(analysisMonth, forecastRevenue, forecastCostOutflow, targetEndingInventoryCost, openingInventoryCost, expectedSupplierReturns, releasedBudgetAmount, fullBudgetAmount, JSON.stringify(normalizedChannels), sourceNote, now, actor, now, actor, input.expectedUpdatedAt, analysisMonth, input.expectedUpdatedAt, input.expectedUpdatedAt),
    env.DB.prepare("INSERT INTO procurement_month_plan_history (analysis_month, checkpoint, snapshot, created_at, created_by) SELECT ?, ?, ?, ?, ? WHERE changes() = 1").bind(analysisMonth, checkpoint, snapshot, now, actor)
  ]);
  if (Number(saved[0].meta.changes || 0) !== 1 || Number(saved[1].meta.changes || 0) !== 1) throw new RequestValidationError("公司預估版本已更新，未覆蓋；請重新讀取並比對本機暫存。", 409);
  return json({ month: analysisMonth, plan: {...JSON.parse(snapshot),terminalForecastRevenue:Math.round(normalizedChannels.reduce((sum,row)=>sum+row.amount,0)*100)/100} });
}

async function procurementHistory(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const url = new URL(request.url);
  const requestedMonth = month(url.searchParams.get("month"));
  const checkpoint = string(url.searchParams.get("checkpoint") || "month-start", "使用時點", 20);
  if (!["month-start", "mid-month", "month-end"].includes(checkpoint)) throw new RequestValidationError("使用時點格式錯誤。");
  const now = new Date();
  const earliest = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 5, 1)).toISOString().slice(0, 7);
  if (requestedMonth < earliest) throw new RequestValidationError(`歷史查詢目前保留${earliest}起六個月；未結案採購單仍會持續追蹤。`, 400);

  const planRow = await env.DB.prepare("SELECT snapshot, created_at, created_by FROM procurement_month_plan_history WHERE analysis_month = ? AND checkpoint = ? ORDER BY created_at DESC, id DESC LIMIT 1").bind(requestedMonth, checkpoint).first<Record<string, unknown>>();
  const costRow = await env.DB.prepare("SELECT snapshot, created_at, created_by FROM procurement_cost_snapshot_history WHERE analysis_month = ? AND checkpoint = ? ORDER BY created_at DESC, id DESC LIMIT 1").bind(requestedMonth, checkpoint).first<Record<string, unknown>>();
  const batchRows = await env.DB.prepare("SELECT id, analysis_month, checkpoint, workflow_type, erp_reference, supplier_summary, status, approved_amount, recognized_commitment_amount, pending_commitment_amount, created_at, created_by, approved_at, approved_by, updated_at, revision FROM procurement_batches WHERE analysis_month = ? ORDER BY approved_at DESC, updated_at DESC LIMIT 200").bind(requestedMonth).all<Record<string, unknown>>();
  const midMonthBoundary = await env.DB.prepare("SELECT MIN(activated_at) activated_at FROM (SELECT created_at activated_at FROM procurement_collaboration_drafts WHERE analysis_month = ? AND checkpoint = 'mid-month' AND stage = 'analysis' AND (work_unit_label = '' OR work_unit_label = '尚未選擇審核單位') AND (parent_batch_id IS NULL OR parent_batch_id = '' OR id = parent_batch_id) UNION ALL SELECT COALESCE(approved_at, created_at) activated_at FROM procurement_batches WHERE analysis_month = ? AND checkpoint = 'mid-month')").bind(requestedMonth, requestedMonth).first<{ activated_at: string | null }>();
  const midMonthStartedAt = String(midMonthBoundary?.activated_at || "");
  const selectedPurchaseCheckpoint = checkpoint === "month-end" ? (midMonthStartedAt ? "mid-month" : "month-start") : checkpoint;
  const assignedBatchRows = batchRows.results.map((row): Record<string, unknown> & { assigned_checkpoint: string } => {
    const eventTime = String(row.approved_at || row.created_at || "");
    const assignedCheckpoint = midMonthStartedAt && eventTime >= midMonthStartedAt ? "mid-month" : "month-start";
    return { ...row, assigned_checkpoint: assignedCheckpoint };
  }).filter((row) => row.assigned_checkpoint === selectedPurchaseCheckpoint);
  const batchIds = assignedBatchRows.map((row) => String(row.id));
  const itemRows = batchIds.length
    ? await env.DB.prepare(`SELECT batch_id, sku, name, supplier, approved_quantity, unit_cost, approved_amount, erp_quantity, received_quantity, remaining_quantity, lifecycle_status, updated_at FROM procurement_batch_items WHERE batch_id IN (${batchIds.map(() => "?").join(",")}) ORDER BY batch_id, sku`).bind(...batchIds).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const itemsByBatch = new Map<string, Record<string, unknown>[]>();
  for (const item of itemRows.results) {
    const items = itemsByBatch.get(String(item.batch_id)) || [];
    items.push(item); itemsByBatch.set(String(item.batch_id), items);
  }
  const commitmentRows = await env.DB.prepare("SELECT batch_id, supplier, erp_reference, event_type, event_date, amount, created_at FROM procurement_commitment_events WHERE recognition_month = ? ORDER BY event_date, id").bind(requestedMonth).all<Record<string, unknown>>();
  const paymentRows = await env.DB.prepare("SELECT batch_id, supplier, erp_reference, event_type, event_date, amount, created_at FROM procurement_payment_events WHERE payment_month = ? ORDER BY event_date, id").bind(requestedMonth).all<Record<string, unknown>>();
  const receiptRows = await env.DB.prepare("SELECT batch_id, erp_reference, sku, supplier, receipt_date, quantity_delta, unit_cost, receipt_amount, commitment_amount, payment_amount, cumulative_quantity FROM procurement_receipt_events WHERE receipt_month = ? ORDER BY receipt_date, id").bind(requestedMonth).all<Record<string, unknown>>();
  const liveOpenRows = await env.DB.prepare("SELECT id, analysis_month, checkpoint, erp_reference, supplier_summary, status, approved_amount, recognized_commitment_amount, pending_commitment_amount, updated_at FROM procurement_batches WHERE status IN ('approved', 'erp_created') AND analysis_month <= ? ORDER BY analysis_month, updated_at DESC LIMIT 200").bind(requestedMonth).all<Record<string, unknown>>();
  const referenceBatchIds = [...new Set([...batchIds, ...liveOpenRows.results.map((row) => String(row.id))])];
  const documentRows = referenceBatchIds.length
    ? await env.DB.prepare(`SELECT batch_id, erp_reference FROM procurement_batch_erp_documents WHERE batch_id IN (${referenceBatchIds.map(() => "?").join(",")}) ORDER BY batch_id, erp_reference`).bind(...referenceBatchIds).all<Record<string, unknown>>()
    : { results: [] as Record<string, unknown>[] };
  const referencesByBatch = new Map<string, string[]>();
  for (const row of documentRows.results) {
    const id = String(row.batch_id);
    const references = referencesByBatch.get(id) || [];
    const reference = String(row.erp_reference || "").trim();
    if (reference && !references.includes(reference)) references.push(reference);
    referencesByBatch.set(id, references);
  }
  const withErpReferences = (row: Record<string, unknown>) => {
    const references = referencesByBatch.get(String(row.id)) || [];
    const primary = String(row.erp_reference || "").trim();
    if (primary && !references.includes(primary)) references.unshift(primary);
    return { ...row, erp_references: references };
  };
  const parseSnapshot = (row: Record<string, unknown> | null) => row ? parseJsonText(String(row.snapshot || "{}")) : null;
  const batches = assignedBatchRows.map((row) => ({ ...withErpReferences(row), supplier_summary: parseJsonText(String(row.supplier_summary || "[]")) || [], items: itemsByBatch.get(String(row.id)) || [] }));
  return json({
    month: requestedMonth, checkpoint, purchaseCheckpoint: selectedPurchaseCheckpoint, midMonthStartedAt: midMonthStartedAt || null, retentionStartMonth: earliest,
    snapshot: {
      monthPlan: parseSnapshot(planRow), monthPlanCreatedAt: planRow?.created_at || null, monthPlanCreatedBy: planRow?.created_by || null,
      cost: parseSnapshot(costRow), costCreatedAt: costRow?.created_at || null, costCreatedBy: costRow?.created_by || null,
      batches
    },
    recognized: { commitments: commitmentRows.results, payments: paymentRows.results, receipts: receiptRows.results },
    live: {
      openOrders: liveOpenRows.results.map((row) => ({ ...withErpReferences(row), supplier_summary: parseJsonText(String(row.supplier_summary || "[]")) || [] }))
    }
  });
}

function validatedApprovedItems(value: unknown, approvedAmount?: number) {
  const approvedItems = value == null ? [] : value;
  if (!Array.isArray(approvedItems) || approvedItems.length > 5000) throw new RequestValidationError("核准品項明細格式錯誤。");
  const itemMap = new Map<string, { sku: string; name: string; supplier: string; quantity: number; unitCost: number; amount: number }>();
  for (const raw of approvedItems) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RequestValidationError("核准品項明細格式錯誤。");
    const row = raw as Record<string, unknown>;
    const sku = string(row.sku, "ERP品號", 80).toLocaleUpperCase("en-US");
    const quantity = money(row.quantity, `${sku}核准數量`);
    const unitCost = money(row.unitCost, `${sku}未稅採購價`);
    if (!(quantity > 0)) throw new RequestValidationError(`${sku}核准數量必須大於0。`);
    const name = typeof row.name === "string" ? row.name.trim().slice(0, 300) : "";
    const supplier = typeof row.supplier === "string" ? row.supplier.trim().slice(0, 120) : "";
    const amount = money(row.amount == null ? quantity * unitCost : row.amount, `${sku}核准金額`);
    const existing = itemMap.get(sku);
    if (existing && Math.abs(existing.unitCost - unitCost) >= 0.01) throw new RequestValidationError(`${sku}同批次出現不同未稅採購價。`);
    if (existing) {
      existing.quantity = Math.round((existing.quantity + quantity) * 10000) / 10000;
      existing.amount = Math.round((existing.amount + amount) * 100) / 100;
    } else itemMap.set(sku, { sku, name, supplier, quantity, unitCost, amount });
  }
  const normalizedItems = [...itemMap.values()];
  if (normalizedItems.length && approvedAmount != null && Math.abs(normalizedItems.reduce((sum, row) => sum + row.amount, 0) - approvedAmount) >= 0.05) {
    throw new RequestValidationError("逐品項核准金額合計與批次核准金額不一致。");
  }
  return normalizedItems;
}

function validatedBatch(input: Record<string, unknown>, actor: string) {
  const suggested = money(input.suggestedAmount, "系統建議金額");
  const manual = money(input.manualAmount, "人工回匯金額");
  const blocked = money(input.blockedAmount, "規則阻擋金額");
  const approved = money(input.approvedAmount, "最終核准金額");
  const adjustment = money(input.adjustmentAmount, "人工調整金額", true);
  const currentPayment = money(input.paymentCurrentMonth, "本月預計付款");
  const futurePayments = money(input.paymentFutureMonths, "未來月份付款");
  if (Math.abs((manual - blocked) - approved) >= 0.01) throw new RequestValidationError("人工回匯－阻擋金額不等於最終核准金額。");
  if (Math.abs((suggested + adjustment) - approved) >= 0.01) throw new RequestValidationError("系統建議＋人工調整不等於最終核准金額。");
  if (Math.abs((currentPayment + futurePayments) - approved) >= 0.01) throw new RequestValidationError("付款月份合計不等於最終核准金額。");
  const supplierSummary = JSON.stringify(input.supplierSummary || []);
  const paymentEntries = normalizedPaymentSchedule(input.paymentSchedule || []);
  const paymentSchedule = JSON.stringify(paymentEntries);
  if (supplierSummary.length > 4096 || paymentSchedule.length > 8192) throw new RequestValidationError("供應商或付款摘要過長。");
  const now = new Date().toISOString();
  const workflowType = typeof input.workflowType === "string" ? input.workflowType.trim() : "system_recommendation";
  if (!["system_recommendation", "store_shortage_replenishment", "new_product", "manual_draft", "manual_posted", "customer_custom"].includes(workflowType)) throw new RequestValidationError("採購流程類型錯誤。");
  const storeNeeds = input.storeShortageNeeds == null ? [] : input.storeShortageNeeds;
  if (!Array.isArray(storeNeeds) || storeNeeds.length > 5000) throw new RequestValidationError("門市未配需求來源格式錯誤。");
  const normalizedStoreNeeds = storeNeeds.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new RequestValidationError("門市未配需求來源格式錯誤。");
    const row = raw as Record<string, unknown>;
    return { storeCode: string(row.storeCode, "門市代碼", 5), sku: string(row.sku, "ERP品號", 80), quantity: Math.round(money(row.quantity, "門市未配量")) };
  });
  const normalizedItems = validatedApprovedItems(input.approvedItems, approved);
  const checkpoint = input.checkpoint ? string(input.checkpoint, "使用時點", 20) : "";
  if (checkpoint && !["month-start", "mid-month", "month-end"].includes(checkpoint)) throw new RequestValidationError("使用時點格式錯誤。");
  const parentBatchId = input.parentBatchId ? string(input.parentBatchId, "母批次編號", 120) : "";
  const workUnitIdsInput = input.workUnitIds == null ? [] : input.workUnitIds;
  if (!Array.isArray(workUnitIdsInput) || workUnitIdsInput.length > 100 || workUnitIdsInput.some((value) => typeof value !== "string" || !value.trim() || value.length > 300)) throw new RequestValidationError("實際核准審核單位格式錯誤。");
  const workUnitIds = JSON.stringify([...new Set(workUnitIdsInput.map((value) => value.trim()))]);
  const initialCommitment = initialCommitmentAmounts(paymentEntries, approved);
  return {
    id: string(input.batchId, "批次編號", 80), analysisMonth: month(input.analysisMonth), checkpoint, parentBatchId, workUnitIds, supplierSummary,
    suggested, manual, blocked, approved, adjustment, budget: money(input.budgetAmount, "整月預估額度"),
    currentPayment, futurePayments, paymentSchedule, paymentEntries, initialCommitment, warning: typeof input.warningSummary === "string" ? input.warningSummary.trim().slice(0, 1024) : "",
    idempotencyKey: string(input.idempotencyKey, "冪等鍵", 120), workflowType, storeNeeds: normalizedStoreNeeds, approvedItems: normalizedItems, now, actor
  };
}

function initialRecognitionStatements(
  env: ProcurementEnv,
  batchId: string,
  entries: PaymentScheduleEntry[],
  actor: string,
  now: string,
  erpReference = ""
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = [];
  for (const entry of entries) {
    if (entry.country === "國內") {
      statements.push(env.DB.prepare("INSERT OR IGNORE INTO procurement_commitment_events (batch_id, supplier, erp_reference, event_type, event_date, recognition_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'domestic_approval', ?, ?, ?, ?, ?, ?)")
        .bind(batchId, entry.supplier, erpReference, new Date(Date.parse(now) + 8 * 3600000).toISOString().slice(0, 10), new Date(Date.parse(now) + 8 * 3600000).toISOString().slice(0, 7), entry.amount, `${batchId}:commitment:domestic:${entry.supplier}`, now, actor));
    } else if (/訂金30%/.test(entry.trigger)) {
      const eventDate = entry.date || now.slice(0, 10);
      statements.push(
        env.DB.prepare("INSERT OR IGNORE INTO procurement_commitment_events (batch_id, supplier, erp_reference, event_type, event_date, recognition_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'foreign_deposit', ?, ?, ?, ?, ?, ?)")
          .bind(batchId, entry.supplier, erpReference, eventDate, eventDate.slice(0, 7), entry.amount, `${batchId}:commitment:deposit:${entry.supplier}`, now, actor),
        env.DB.prepare("INSERT OR IGNORE INTO procurement_payment_events (batch_id, supplier, erp_reference, event_type, event_date, payment_month, amount, source_key, created_at, created_by) VALUES (?, ?, ?, 'foreign_deposit', ?, ?, ?, ?, ?, ?)")
          .bind(batchId, entry.supplier, erpReference, eventDate, eventDate.slice(0, 7), entry.amount, `${batchId}:payment:deposit:${entry.supplier}`, now, actor)
      );
    }
  }
  return statements;
}

async function submit(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  const actor = await verifyCompanyUser(request, procurementAccess(env));
  const input=await body(request),item = validatedBatch(input, actor);
  const activityMapping:D1PreparedStatement[]=[];
  if(input.activityId){
    if(!/^ACT-[a-f0-9-]{36}$/.test(String(input.activityId))||!Number.isSafeInteger(input.activityRevision)||Number(input.activityRevision)<1)throw new RequestValidationError("活動版本無效，請恢復原批次。");
    const version=await env.DB.prepare("SELECT revision FROM procurement_activity_history WHERE activity_id=? AND revision=?").bind(input.activityId,input.activityRevision).first();
    if(!version)throw new RequestValidationError("此批次活動版本不存在，已停止送出。",409);
    activityMapping.push(env.DB.prepare("INSERT INTO procurement_activity_batches(batch_id,activity_id,activity_revision) VALUES (?,?,?)").bind(item.id,input.activityId,input.activityRevision));
  }
  try {
    await env.DB.batch([
      // Keep the duplicate check inside this atomic batch. If it suppresses the
      // parent insert, the following foreign key fails and rolls back all rows.
      env.DB.prepare("INSERT INTO procurement_batches (id, analysis_month, checkpoint, parent_batch_id, work_unit_ids, workflow_type, supplier_summary, status, suggested_amount, manual_amount, blocked_amount, approved_amount, adjustment_amount, budget_amount, payment_current_month, payment_future_months, payment_schedule, warning_summary, created_at, created_by, updated_at, idempotency_key) SELECT ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? WHERE (? = '' OR NOT EXISTS (SELECT 1 FROM procurement_batch_items i JOIN procurement_batches b ON b.id = i.batch_id WHERE b.parent_batch_id = ? AND b.status != 'revoked' AND i.approved_quantity > 0 AND i.sku IN (SELECT value FROM json_each(?))))")
        .bind(item.id, item.analysisMonth, item.checkpoint, item.parentBatchId, item.workUnitIds, item.workflowType, item.supplierSummary, item.suggested, item.manual, item.blocked, item.approved, item.adjustment, item.budget, item.currentPayment, item.futurePayments, item.paymentSchedule, item.warning, item.now, actor, item.now, item.idempotencyKey, item.parentBatchId, item.parentBatchId, JSON.stringify(item.approvedItems.map(row => row.sku))),
      env.DB.prepare("INSERT INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) VALUES (?, 'submitted', 0, ?, ?, '第二次回匯完成，待正式核准', ?, ?, ?)")
        .bind(item.id, item.approved, item.approved, item.now, actor, `${item.idempotencyKey}:event`),
      ...activityMapping,
      ...item.storeNeeds.map((row) => env.DB.prepare("INSERT INTO procurement_batch_store_needs (batch_id, store_code, sku, covered_quantity, created_at) VALUES (?, ?, ?, ?, ?)").bind(item.id, row.storeCode, row.sku, row.quantity, item.now)),
      ...item.approvedItems.map((row) => env.DB.prepare("INSERT INTO procurement_batch_items (batch_id, sku, name, supplier, approved_quantity, unit_cost, approved_amount, remaining_quantity, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(item.id, row.sku, row.name, row.supplier, row.quantity, row.unitCost, row.amount, row.quantity, item.now)),
      ...(item.workflowType === "new_product" ? newProductSeedStatements(env,item.id,input.newProductAllocation,item.approvedItems,actor,item.now) : [])
    ]);
  } catch (error) {
    if (/UNIQUE constraint failed: new_product_plan_rows/.test(String(error))) throw new RequestValidationError("本品項已有新品首配來源，請接續原新品首配，不能重複建立。",409);
    const existing = await env.DB.prepare("SELECT id, status FROM procurement_batches WHERE idempotency_key = ?").bind(item.idempotencyKey).first();
    if (existing) return json({ batch: existing, duplicate: true }, 200);
    if (item.parentBatchId) {
      const conflict = await env.DB.prepare("SELECT i.sku, b.id FROM procurement_batch_items i JOIN procurement_batches b ON b.id = i.batch_id WHERE b.parent_batch_id = ? AND b.status != 'revoked' AND i.approved_quantity > 0 AND i.sku IN (SELECT value FROM json_each(?)) LIMIT 1").bind(item.parentBatchId, JSON.stringify(item.approvedItems.map(row => row.sku))).first<{ sku: string; id: string }>();
      if (conflict) throw new RequestValidationError(`${conflict.sku}已在同母批次的${conflict.id}處理，請更新批次狀態並排除此品號，不能重複送出。`, 409);
    }
    throw error;
  }
  return json({ batch: { id: item.id, status: "pending_approval" }, duplicate: false }, 201);
}

async function importManualOrder(request: Request, env: ProcurementEnv): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const input = await body(request);
  const item = validatedBatch(input, access.email);
  if (!["manual_posted", "customer_custom"].includes(item.workflowType)) throw new RequestValidationError("補登流程類型錯誤。");
  const erpReference = string(input.erpReference, "ERP採購單號", 120);
  const existing = await env.DB.prepare("SELECT id, status, workflow_type, erp_reference, approved_amount FROM procurement_batches WHERE erp_reference = ? OR idempotency_key = ?").bind(erpReference, item.idempotencyKey).first<Record<string, unknown>>();
  if (existing) {
    const existingReference = String(existing.erp_reference || "").trim();
    const existingWorkflow = String(existing.workflow_type || "").trim();
    const existingAmount = Number(existing.approved_amount || 0);
    const baseline = await env.DB.prepare("SELECT COUNT(*) AS item_count FROM procurement_batch_items WHERE batch_id = ?").bind(existing.id).first<{ item_count: number }>();
    const canBackfill = existingReference === erpReference
      && existingWorkflow === item.workflowType
      && Number(baseline?.item_count || 0) === 0
      && item.approvedItems.length > 0;
    if (canBackfill) {
      if (Math.abs(existingAmount - item.approved) >= 0.05) {
        throw new RequestValidationError(`ERP採購單${erpReference}既有台帳總額${existingAmount.toFixed(2)}元，與本次匯入${item.approved.toFixed(2)}元不一致；未補寫逐品項基準。`, 409);
      }
      await env.DB.batch(item.approvedItems.map((row) => env.DB.prepare("INSERT OR IGNORE INTO procurement_batch_items (batch_id, sku, name, supplier, approved_quantity, unit_cost, approved_amount, erp_quantity, remaining_quantity, lifecycle_status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ERP已開立・等待到貨', ?)").bind(existing.id, row.sku, row.name, row.supplier, row.quantity, row.unitCost, row.amount, row.quantity, row.quantity, item.now)));
      return json({ batch: existing, duplicate: true, baselineBackfilled: true, notification: "sent_or_not_required" });
    }
    return json({ batch: existing, duplicate: true, baselineBackfilled: false, notification: "sent_or_not_required" });
  }
  try {
    await env.DB.batch([
      env.DB.prepare("INSERT INTO procurement_batches (id, analysis_month, workflow_type, erp_reference, supplier_summary, status, suggested_amount, manual_amount, blocked_amount, approved_amount, adjustment_amount, budget_amount, payment_current_month, payment_future_months, payment_schedule, recognized_commitment_amount, pending_commitment_amount, warning_summary, created_at, created_by, approved_at, approved_by, erp_created_at, erp_created_by, updated_at, revision, idempotency_key) VALUES (?, ?, ?, ?, ?, 'erp_created', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 2, ?)")
        .bind(item.id, item.analysisMonth, item.workflowType, erpReference, item.supplierSummary, item.suggested, item.manual, item.blocked, item.approved, item.adjustment, item.budget, item.currentPayment, item.futurePayments, item.paymentSchedule, item.initialCommitment.recognized, item.initialCommitment.pending, item.warning, item.now, access.email, item.now, access.email, item.now, access.email, item.now, item.idempotencyKey),
      env.DB.prepare("INSERT INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) VALUES (?, 'approved', 0, ?, ?, ?, ?, ?, ?)")
        .bind(item.id, item.approved, item.approved, item.workflowType === "customer_custom" ? "未到貨清單自動辨識客製採購並補登" : "補登已建立ERP採購單", item.now, access.email, `${item.idempotencyKey}:approved`),
      env.DB.prepare("INSERT INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) VALUES (?, 'erp_created', ?, 0, ?, ?, ?, ?, ?)")
        .bind(item.id, item.approved, item.approved, `ERP確認：${erpReference}`, item.now, access.email, `${item.idempotencyKey}:erp`),
      env.DB.prepare("INSERT INTO procurement_notifications (batch_id, event_id, event_type, recipient, status, created_at) SELECT ?, id, 'approved', ?, 'pending', ? FROM procurement_events WHERE idempotency_key = ?")
        .bind(item.id, access.settings.notificationRecipient, item.now, `${item.idempotencyKey}:approved`),
      ...item.approvedItems.map((row) => env.DB.prepare("INSERT INTO procurement_batch_items (batch_id, sku, name, supplier, approved_quantity, unit_cost, approved_amount, erp_quantity, remaining_quantity, lifecycle_status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'ERP已開立・等待到貨', ?)").bind(item.id, row.sku, row.name, row.supplier, row.quantity, row.unitCost, row.amount, row.quantity, row.quantity, item.now)),
      ...initialRecognitionStatements(env, item.id, item.paymentEntries, access.email, item.now, erpReference)
    ]);
  } catch (error) {
    const duplicate = await env.DB.prepare("SELECT id, status, workflow_type, erp_reference FROM procurement_batches WHERE erp_reference = ? OR idempotency_key = ?").bind(erpReference, item.idempotencyKey).first<Record<string, unknown>>();
    if (duplicate) return json({ batch: duplicate, duplicate: true, notification: "sent_or_not_required" });
    throw error;
  }
  return json({ batch: { id: item.id, status: "erp_created", workflow_type: item.workflowType, erp_reference: erpReference }, duplicate: false, notification: "pending" }, 201);
}

async function approve(request: Request, env: ProcurementEnv, batchId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const actor = access.email;
  const input = await body(request);
  const key = string(input.idempotencyKey, "冪等鍵", 120);
  const now = new Date().toISOString();
  const before = await env.DB.prepare("SELECT id, status, workflow_type, approved_amount, payment_schedule FROM procurement_batches WHERE id = ?").bind(batchId).first<Record<string, unknown>>();
  if (!before) throw new RequestValidationError("找不到採購批次。", 404);
  const paymentEntries = normalizedPaymentSchedule(parseJsonText(String(before.payment_schedule || "[]")) || []);
  const commitment = initialCommitmentAmounts(paymentEntries, Number(before.approved_amount || 0));
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE procurement_batches SET status = 'approved', recognized_commitment_amount = ?, pending_commitment_amount = ?, approved_at = ?, approved_by = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND status = 'pending_approval'").bind(commitment.recognized, commitment.pending, now, actor, now, batchId),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) SELECT id, 'approved', 0, approved_amount, approved_amount, '正式核准', ?, ?, ? FROM procurement_batches WHERE id = ? AND status = 'approved' AND approved_at = ? AND approved_by = ?").bind(now, actor, key, batchId, now, actor),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_notifications (batch_id, event_id, event_type, recipient, status, created_at) SELECT ?, id, 'approved', ?, 'pending', ? FROM procurement_events WHERE idempotency_key = ?").bind(batchId, access.settings.notificationRecipient, now, key),
    ...initialRecognitionStatements(env, batchId, paymentEntries, actor, now),
    ...(before.workflow_type === "new_product" ? activateNewProductStatements(env,batchId,actor,now) : [])
  ]);
  if (Number(result[0].meta.changes || 0) === 0) {
    const existing = await env.DB.prepare("SELECT id, status, approved_at, approved_by FROM procurement_batches WHERE id = ?").bind(batchId).first();
    if (!existing) throw new RequestValidationError("找不到採購批次。", 404);
    if (existing.status === "approved") return json({ batch: existing, duplicate: true });
    throw new RequestValidationError("批次狀態已改變，請重新載入。", 409);
  }
  return json({ batch: { id: batchId, status: "approved", approved_at: now, approved_by: actor }, notification: "pending", duplicate: false });
}

function correctionAmounts(input: Record<string, unknown>) {
  const suggested = money(input.suggestedAmount, "系統建議金額");
  const manual = money(input.manualAmount, "人工回匯金額");
  const blocked = money(input.blockedAmount, "規則阻擋金額");
  const approved = money(input.approvedAmount, "更正後核准金額");
  const adjustment = money(input.adjustmentAmount, "人工調整金額", true);
  const currentPayment = money(input.paymentCurrentMonth, "本月預計付款");
  const futurePayments = money(input.paymentFutureMonths, "未來月份付款");
  if (Math.abs((manual - blocked) - approved) >= 0.01) throw new RequestValidationError("人工回匯－阻擋金額不等於更正後核准金額。");
  if (Math.abs((suggested + adjustment) - approved) >= 0.01) throw new RequestValidationError("系統建議＋人工調整不等於更正後核准金額。");
  if (Math.abs((currentPayment + futurePayments) - approved) >= 0.01) throw new RequestValidationError("付款月份合計不等於更正後核准金額。");
  const paymentSchedule = JSON.stringify(input.paymentSchedule || []);
  if (paymentSchedule.length > 8192) throw new RequestValidationError("付款摘要過長。");
  return { suggested, manual, blocked, approved, adjustment, currentPayment, futurePayments, paymentSchedule };
}

async function revoke(request: Request, env: ProcurementEnv, batchId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const actor = await verifyAdmin(request, { ...procurementAccess(env), ADMIN_EMAILS: ADMIN_EMAIL });
  const settings = await readProcurementSettings(env);
  const input = await body(request);
  const reason = string(input.reason, "撤銷原因", 500);
  const key = string(input.idempotencyKey, "冪等鍵", 120);
  const now = new Date().toISOString();
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE procurement_batches SET status = 'revoked', updated_at = ?, revision = revision + 1 WHERE id = ? AND status IN ('approved', 'erp_created')").bind(now, batchId),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) SELECT id, 'revoked', approved_amount, -approved_amount, 0, ?, ?, ?, ? FROM procurement_batches WHERE id = ? AND status = 'revoked' AND updated_at = ?").bind(reason, now, actor, key, batchId, now),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_notifications (batch_id, event_id, event_type, recipient, status, created_at) SELECT ?, id, 'revoked', ?, 'pending', ? FROM procurement_events WHERE idempotency_key = ?").bind(batchId, settings.notificationRecipient, now, key),
    env.DB.prepare("UPDATE store_transfer_procurement_needs SET covered_quantity = MAX(0, covered_quantity - (SELECT x.covered_quantity FROM procurement_batch_store_needs x WHERE x.batch_id = ? AND x.store_code = store_transfer_procurement_needs.store_code AND x.sku = store_transfer_procurement_needs.sku)), status = CASE handling_mode WHEN 'new_order' THEN 'new_order' ELSE 'waiting_merge' END, updated_at = ?, updated_by = ? WHERE EXISTS (SELECT 1 FROM procurement_batch_store_needs x WHERE x.batch_id = ? AND x.store_code = store_transfer_procurement_needs.store_code AND x.sku = store_transfer_procurement_needs.sku)").bind(batchId, now, actor, batchId)
  ]);
  if (Number(result[0].meta.changes || 0) === 0) {
    const duplicate = await env.DB.prepare("SELECT id FROM procurement_events WHERE idempotency_key = ? AND batch_id = ? AND event_type = 'revoked'").bind(key, batchId).first();
    if (duplicate) return json({ batch: { id: batchId, status: "revoked" }, notification: "pending", duplicate: true });
    const existing = await env.DB.prepare("SELECT id, status FROM procurement_batches WHERE id = ?").bind(batchId).first();
    if (!existing) throw new RequestValidationError("找不到採購批次。", 404);
    throw new RequestValidationError("只有已核准或已產生ERP的批次可以撤銷，請重新載入。", 409);
  }
  return json({ batch: { id: batchId, status: "revoked" }, notification: "pending", duplicate: false });
}

async function correct(request: Request, env: ProcurementEnv, batchId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const actor = await verifyAdmin(request, { ...procurementAccess(env), ADMIN_EMAILS: ADMIN_EMAIL });
  const settings = await readProcurementSettings(env);
  const input = await body(request);
  const reason = string(input.reason, "更正原因", 500);
  const key = string(input.idempotencyKey, "冪等鍵", 120);
  const expectedRevision = Number(input.expectedRevision);
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1) throw new RequestValidationError("更正版本格式錯誤。");
  const values = correctionAmounts(input);
  const now = new Date().toISOString();
  const before = await env.DB.prepare("SELECT approved_amount, status, revision FROM procurement_batches WHERE id = ?").bind(batchId).first<Record<string, unknown>>();
  if (!before) throw new RequestValidationError("找不到採購批次。", 404);
  const existingEvent = await env.DB.prepare("SELECT id FROM procurement_events WHERE idempotency_key = ? AND batch_id = ? AND event_type = 'corrected'").bind(key, batchId).first();
  if (existingEvent) return json({ batch: { id: batchId, status: before.status, revision: before.revision }, notification: "pending", duplicate: true });
  if (!["approved", "erp_created"].includes(String(before.status)) || Number(before.revision) !== expectedRevision) {
    throw new RequestValidationError("批次狀態或版本已改變，請重新載入後再更正。", 409);
  }
  const amountBefore = Number(before.approved_amount);
  const result = await env.DB.batch([
    env.DB.prepare("UPDATE procurement_batches SET suggested_amount = ?, manual_amount = ?, blocked_amount = ?, approved_amount = ?, adjustment_amount = ?, payment_current_month = ?, payment_future_months = ?, payment_schedule = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND status IN ('approved', 'erp_created') AND revision = ?").bind(values.suggested, values.manual, values.blocked, values.approved, values.adjustment, values.currentPayment, values.futurePayments, values.paymentSchedule, now, batchId, expectedRevision),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) SELECT id, 'corrected', ?, ?, ?, ?, ?, ?, ? FROM procurement_batches WHERE id = ? AND updated_at = ? AND revision = ?").bind(amountBefore, values.approved - amountBefore, values.approved, reason, now, actor, key, batchId, now, expectedRevision + 1),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_notifications (batch_id, event_id, event_type, recipient, status, created_at) SELECT ?, id, 'corrected', ?, 'pending', ? FROM procurement_events WHERE idempotency_key = ?").bind(batchId, settings.notificationRecipient, now, key)
  ]);
  if (Number(result[0].meta.changes || 0) === 0) throw new RequestValidationError("批次已被其他操作更動，請重新載入後再更正。", 409);
  return json({ batch: { id: batchId, status: before.status, revision: expectedRevision + 1, approvedAmount: values.approved }, notification: "pending", duplicate: false });
}

async function markErpCreated(request: Request, env: ProcurementEnv, batchId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const { email: actor } = await verifyApprover(request, env);
  const input = await body(request);
  const supplier = string(input.supplier, "供應商", 120);
  const erpReference = string(input.erpReference, "ERP採購單號／確認註記", 120);
  const duplicateReference = await env.DB.prepare("SELECT batch_id id, status FROM procurement_batch_erp_documents WHERE erp_reference = ? AND NOT (batch_id = ? AND supplier = ?) UNION ALL SELECT id, status FROM procurement_batches WHERE erp_reference = ? AND id != ? LIMIT 1").bind(erpReference, batchId, supplier, erpReference, batchId).first<Record<string, unknown>>();
  if (duplicateReference) throw new RequestValidationError(`ERP採購單號已由批次${String(duplicateReference.id)}登錄，禁止重複占額。`, 409);
  const key = string(input.idempotencyKey, "冪等鍵", 120);
  const now = new Date().toISOString();
  const before = await env.DB.prepare("SELECT id, status, approved_amount, supplier_summary FROM procurement_batches WHERE id = ?").bind(batchId).first<Record<string, unknown>>();
  if (!before) throw new RequestValidationError("找不到採購批次。", 404);
  if (String(before.status) !== "approved") {
    const duplicate = await env.DB.prepare("SELECT batch_id FROM procurement_batch_erp_documents WHERE batch_id = ? AND supplier = ? AND erp_reference = ?").bind(batchId, supplier, erpReference).first();
    if (duplicate) return json({ batch: { id: batchId, status: before.status }, supplier, duplicate: true });
    throw new RequestValidationError("只有已核准、尚未建立ERP的批次可以確認，請重新載入。", 409);
  }
  const suppliers = parseJsonText(String(before.supplier_summary || "[]")) as string[] || [];
  if (!suppliers.includes(supplier)) throw new RequestValidationError(`${supplier}不在本批核准供應商清單內。`);
  const suppliedItems = validatedApprovedItems(input.approvedItems).filter((row) => row.supplier === supplier);
  const storedItemRows = await env.DB.prepare("SELECT sku, name, supplier, approved_quantity, unit_cost, approved_amount FROM procurement_batch_items WHERE batch_id = ? AND supplier = ? ORDER BY sku").bind(batchId, supplier).all<Record<string, unknown>>();
  const storedItems = storedItemRows.results.map((row) => ({
    sku: String(row.sku), name: String(row.name || ""), supplier: String(row.supplier || supplier),
    quantity: Number(row.approved_quantity || 0), unitCost: Number(row.unit_cost || 0), amount: Number(row.approved_amount || 0)
  })).filter((row) => row.quantity > 0);
  const approvedItems = storedItems.length ? storedItems : suppliedItems;
  if (!approvedItems.length) throw new RequestValidationError(`${supplier}的集中台帳與協作批次都缺少核准逐品項明細；請重新開啟協作批次補回後再回填。`);
  const backfillItems = storedItems.length ? [] : approvedItems;
  const completed = await env.DB.prepare("SELECT supplier FROM procurement_batch_erp_documents WHERE batch_id = ? AND status = 'erp_created'").bind(batchId).all<{ supplier: string }>();
  const completeAfter = new Set([...completed.results.map((row) => row.supplier), supplier]).size === suppliers.length;
  if (completeAfter) {
    const existingAmount = await env.DB.prepare("SELECT COALESCE(SUM(approved_amount), 0) amount FROM procurement_batch_items WHERE batch_id = ? AND supplier != ?").bind(batchId, supplier).first<{ amount: number }>();
    const total = Number(existingAmount?.amount || 0) + approvedItems.reduce((sum, row) => sum + row.amount, 0);
    if (Math.abs(total - Number(before.approved_amount)) >= 0.05) throw new RequestValidationError("各供應商ERP逐品項金額合計與批次核准金額不一致，已停止結案。", 409);
  }
  const statements = [
    env.DB.prepare("INSERT INTO procurement_batch_erp_documents (batch_id, supplier, erp_reference, status, erp_created_at, erp_created_by, updated_at) VALUES (?, ?, ?, 'erp_created', ?, ?, ?) ON CONFLICT(batch_id, supplier) DO UPDATE SET erp_reference = excluded.erp_reference, status = 'erp_created', erp_created_at = excluded.erp_created_at, erp_created_by = excluded.erp_created_by, updated_at = excluded.updated_at").bind(batchId, supplier, erpReference, now, actor, now),
    env.DB.prepare("UPDATE procurement_batch_items SET lifecycle_status = 'ERP已開立・等待到貨', updated_at = ? WHERE batch_id = ? AND supplier = ?").bind(now, batchId, supplier),
    ...backfillItems.map((row) => env.DB.prepare("INSERT INTO procurement_batch_items (batch_id, sku, name, supplier, approved_quantity, unit_cost, approved_amount, remaining_quantity, lifecycle_status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ERP已開立・等待到貨', ?)").bind(batchId, row.sku, row.name, row.supplier, row.quantity, row.unitCost, row.amount, row.quantity, now))
  ];
  if (completeAfter) statements.push(
    env.DB.prepare("UPDATE procurement_batches SET status = 'erp_created', erp_reference = ?, erp_created_at = ?, erp_created_by = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND status = 'approved'").bind(suppliers.length === 1 ? erpReference : `${suppliers.length}張ERP採購單`, now, actor, now, batchId),
    env.DB.prepare("INSERT OR IGNORE INTO procurement_events (batch_id, event_type, amount_before, amount_delta, amount_after, reason, created_at, created_by, idempotency_key) SELECT id, 'erp_created', approved_amount, 0, approved_amount, ?, ?, ?, ? FROM procurement_batches WHERE id = ?").bind(`各供應商ERP皆已開立`, now, actor, key, batchId),
    env.DB.prepare("UPDATE procurement_collaboration_drafts SET stage = 'erp_created', updated_at = ?, updated_by = ?, revision = revision + 1 WHERE batch_id = ? AND removed_at IS NULL").bind(now, actor, batchId)
  );
  await env.DB.batch(statements);
  return json({ batch: { id: batchId, status: completeAfter ? "erp_created" : "approved" }, supplier, completed: completeAfter, duplicate: false });
}

function encodeBase64Url(value: string): string {
  const bytes = new TextEncoder().encode(value);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function notify(request:Request,env:ProcurementEnv,batchId:string):Promise<Response>{
 const summary=await notifySummary(request,env,batchId);
 const plan=await env.DB.prepare('SELECT id FROM new_product_plans WHERE procurement_batch_id=?').bind(batchId).first<{id:string}>();
 if(!plan)return summary;
 // Both summary and store notices are retried independently; approval is already committed.
 const access=await verifyApprover(request,env);
 try{
  const result=await sendNewProductNotices(request,env,plan.id,access.email);
  if(result.remaining)return json({error:`新品門市通知待處理：${result.errors?.join('；')||'仍有未寄送門市'}。核准與首配資料已保留。`,newProductNotifications:result},502);
  const data=await summary.json<Record<string,unknown>>();return json({...data,newProductNotifications:result},summary.status);
 }catch(error){return json({error:error instanceof Error?error.message:'新品門市通知暫時失敗；核准資料已保留。'},502);}
}

async function notifySummary(request: Request, env: ProcurementEnv, batchId: string): Promise<Response> {
  requireSameOrigin(request, env);
  const access = await verifyApprover(request, env);
  const row = await env.DB.prepare("SELECT n.id notification_id, n.event_type, n.retry_count, n.recipient notification_recipient, e.amount_before event_amount_before, e.amount_delta event_amount_delta, e.amount_after event_amount_after, e.reason event_reason, e.created_at event_created_at, e.created_by event_created_by, b.* FROM procurement_notifications n JOIN procurement_events e ON e.id = n.event_id JOIN procurement_batches b ON b.id = n.batch_id WHERE n.batch_id = ? AND n.status != 'sent' ORDER BY n.id DESC LIMIT 1").bind(batchId).first<Record<string, unknown>>();
  if (!row) return json({ status: "sent_or_not_required" });
  const fail = async (stage: string, message: string, status: number) => {
    const now = new Date().toISOString();
    const error = `${stage}：${message}`.slice(0, 500);
    await env.DB.prepare("UPDATE procurement_notifications SET status = 'failed', retry_count = retry_count + 1, last_attempt_at = ?, error_summary = ? WHERE id = ?").bind(now, error, row.notification_id).run();
    return json({ status: "failed", stage, error, lastAttemptAt: now }, status);
  };
  const token = request.headers.get("X-Google-Access-Token") || "";
  if (!token || token.length > 4096) return fail("Google授權檢查", "授權資料不存在或已失效，請重新完成公司 Google 授權。", 401);
  let identityResponse: Response;
  try {
    identityResponse = await fetch("https://openidconnect.googleapis.com/v1/userinfo", { headers: { Authorization: `Bearer ${token}` } });
  } catch (error) {
    return fail("Google授權檢查", `無法連線至Google帳號驗證服務（${error instanceof Error ? error.message : "連線失敗"}）。`, 502);
  }
  if (!identityResponse.ok) {
    return fail("Google授權檢查", identityResponse.status === 401
      ? "授權已過期，請重新完成公司 Google 授權。"
      : `Google帳號驗證失敗（HTTP ${identityResponse.status}）。`, identityResponse.status === 401 ? 401 : 502);
  }
  const identity: { email?: string } = await identityResponse.json<{ email?: string }>().catch(() => ({}));
  const sender = (identity.email || "").toLocaleLowerCase("en-US");
  if (sender !== access.email) return fail("Google授權檢查", "Google授權帳號必須與目前公司登入帳號相同。", 403);
  const eventLabels: Record<string, string> = { approved: "正式核准", revoked: "核准撤銷", corrected: "核准更正" };
  const eventLabel = eventLabels[String(row.event_type)] || "額度異動";
  const amountBefore = Number(row.event_amount_before || 0);
  const amountAfter = Number(row.event_amount_after || 0);
  const eventMonth = new Date(Date.parse(String(row.event_created_at)) + 8 * 3600000).toISOString().slice(0, 7);
  const summaryMonth = eventMonth > String(row.analysis_month) ? eventMonth : String(row.analysis_month);
  let summaryBudget = Number(row.budget_amount);
  let monthlyEventDelta = Number(row.event_amount_delta || 0);
  if (summaryMonth !== String(row.analysis_month)) {
    const plan = await env.DB.prepare("SELECT budget_amount FROM procurement_month_plans WHERE analysis_month = ?").bind(summaryMonth).first<{budget_amount:number}>();
    summaryBudget = Number(plan?.budget_amount || 0);
    const delta = await env.DB.prepare("SELECT COALESCE(SUM(amount),0) amount FROM procurement_commitment_events WHERE batch_id = ? AND recognition_month = ? AND created_at = ?").bind(batchId,summaryMonth,row.event_created_at).first<{amount:number}>();
    monthlyEventDelta = Number(delta?.amount || 0);
  }
  const monthTotals = await env.DB.prepare("SELECT (SELECT COALESCE(SUM(amount), 0) FROM procurement_commitment_events WHERE recognition_month = ?) committed_amount, (SELECT COALESCE(SUM(amount), 0) FROM procurement_payment_events WHERE payment_month = ?) current_payment, (SELECT COALESCE(SUM(pending_commitment_amount), 0) FROM procurement_batches WHERE status IN ('approved', 'erp_created', 'received')) future_payments").bind(summaryMonth, summaryMonth).first<Record<string, unknown>>();
  const eventDelta = Number(row.event_amount_delta || 0);
  const committedAfter = Number(monthTotals?.committed_amount || 0);
  const committedBefore = committedAfter - monthlyEventDelta;
  const remainingBefore = summaryBudget - committedBefore;
  const remainingAfter = summaryBudget - committedAfter;
  const currentPayment = Number(monthTotals?.current_payment || 0);
  const futurePayments = Number(monthTotals?.future_payments || 0);
  const usageRate = summaryBudget > 0 ? committedAfter / summaryBudget * 100 : 0;
  const subject = `[翔仔居家採購] ${eventLabel}｜${batchId}`;
  const message = [
    `From: ${sender}`, `To: ${String(row.notification_recipient || access.settings.notificationRecipient)}`, `Subject: =?UTF-8?B?${btoa(unescape(encodeURIComponent(subject)))}?=`,
    "Content-Type: text/plain; charset=UTF-8", "", `翔仔居家採購${eventLabel}摘要`, `批次編號：${batchId}`, `原分析月份：${row.analysis_month}；額度摘要月份：${summaryMonth}`,
    `供應商：${(parseJsonText(String(row.supplier_summary)) as string[] || []).join("、") || "未提供"}`,
    `核准人：${String(row.approved_by || "")}`, `核准時間：${String(row.approved_at || "")}`,
    `系統建議金額：${Number(row.suggested_amount).toFixed(2)}`, `人工回匯採購總額：${Number(row.manual_amount).toFixed(2)}`,
    `規則阻擋金額：${Number(row.blocked_amount).toFixed(2)}`, `異動前承諾金額：${amountBefore.toFixed(2)}`,
    `本次額度增減：${eventDelta.toFixed(2)}`, `異動後承諾金額：${amountAfter.toFixed(2)}`,
    `異動原因：${String(row.event_reason || "未提供")}`, `異動人：${String(row.event_created_by || "")}`, `異動時間：${String(row.event_created_at || "")}`,
    `本次在摘要月份認列增減：${monthlyEventDelta.toFixed(2)}`,
    `異動前尚可承諾：${remainingBefore.toFixed(2)}`, `異動後尚可承諾：${remainingAfter.toFixed(2)}`,
    `目前已釋放可採購額度：${summaryBudget.toFixed(2)}`,
    `本月累計已承諾採購金額：${committedAfter.toFixed(2)}`, `目前額度使用率：${usageRate.toFixed(2)}%`,
    `本月實際付款：${currentPayment.toFixed(2)}`, `尚待到貨認列／付款：${futurePayments.toFixed(2)}`,
    `警示：${String(row.warning_summary || "無")}`
  ].join("\r\n");
  let send: Response;
  try {
    send = await fetch("https://gmail.googleapis.com/gmail/v1/users/me/messages/send", {
      method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ raw: encodeBase64Url(message) })
    });
  } catch (error) {
    return fail("Gmail寄送", `無法連線至Gmail寄送服務（${error instanceof Error ? error.message : "連線失敗"}）。`, 502);
  }
  const response: { id?: string; error?: { message?: string } } = await send.json<{ id?: string; error?: { message?: string } }>().catch(() => ({}));
  const now = new Date().toISOString();
  if (send.ok && response.id) {
    await env.DB.prepare("UPDATE procurement_notifications SET status = 'sent', provider_message_id = ?, retry_count = retry_count + 1, last_attempt_at = ?, sent_at = ?, error_summary = NULL WHERE id = ?").bind(response.id, now, now, row.notification_id).run();
    return json({ status: "sent", sentAt: now });
  }
  return fail("Gmail寄送", String(response.error?.message || `Gmail HTTP ${send.status}`), 502);
}

// Read the current formal ledger in one database snapshot. Drafts never reserve stock.
async function consignmentReservations(request: Request, env: ProcurementEnv): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  const params = new URL(request.url).searchParams;
  const requestedSuppliers = params.getAll("supplier");
  const purpose = params.get("purpose");
  if (purpose && purpose !== "planning") throw new RequestValidationError("寄庫核對用途無效。");
  const planning = purpose === "planning";
  if (requestedSuppliers.length > 100 || requestedSuppliers.some((value) => !value || value.length > 120)) throw new RequestValidationError("寄庫核對供應商範圍無效。");
  const result = await env.DB.prepare(`SELECT b.id batch_id, b.supplier_summary, b.approved_amount batch_amount,
    b.revision, b.approved_at, i.sku, i.supplier, i.approved_quantity, i.approved_amount item_amount,
    i.remaining_quantity, d.status erp_status
    FROM procurement_batches b LEFT JOIN procurement_batch_items i ON i.batch_id = b.id
    LEFT JOIN procurement_batch_erp_documents d ON d.batch_id = i.batch_id AND d.supplier = i.supplier
    WHERE b.status = 'approved' ORDER BY b.id, i.sku`).all<Record<string, unknown>>();
  const batches = new Map<string, Record<string, unknown>[]>();
  for (const row of result.results) {
    const id = String(row.batch_id);
    if (!batches.has(id)) batches.set(id, []);
    batches.get(id)!.push(row);
  }
  const reservations: Record<string, unknown>[] = [];
  const issues: Record<string, unknown>[] = [];
  for (const [batchId, rows] of batches) {
    const suppliers = parseJsonText(String(rows[0].supplier_summary || "[]"));
    if (!Array.isArray(suppliers) || !suppliers.every((value) => typeof value === "string")) {
      throw new RequestValidationError(`批次${batchId}的供應商基準不完整，無法核對寄庫預留。`, 409);
    }
    const isConsignment = (supplier: unknown) => /普優[瑪碼]|力榮/.test(String(supplier || ""));
    if (!suppliers.some(isConsignment) && !rows.some((row) => isConsignment(row.supplier))) continue;
    if (requestedSuppliers.length && !suppliers.some((supplier) => requestedSuppliers.includes(supplier)) && !rows.some((row) => requestedSuppliers.includes(String(row.supplier)))) continue;
    const total = rows.reduce((sum, row) => sum + Number(row.item_amount || 0), 0);
    if (Math.abs(total - Number(rows[0].batch_amount)) >= 0.05
      || (Number(rows[0].batch_amount) > 0 && suppliers.filter(isConsignment).some((supplier) => !rows.some((row) => row.supplier === supplier && row.sku)))) {
      if (!planning) throw new RequestValidationError(`批次${batchId}缺少完整核准逐品項明細，已停止寄庫核對；請先補齊正式台帳。`, 409);
      const affectedSuppliers = [...new Set([...suppliers, ...rows.map(row => String(row.supplier || ""))])].filter(isConsignment);
      issues.push({ code: "incomplete_approved_detail", batchId, suppliers: affectedSuppliers,
        message: `批次${batchId}缺少完整核准逐品項明細；${affectedSuppliers.join("、")}寄庫預留未確認。採購需求可試算，寄庫可拉量須補齊台帳後確認。` });
      continue;
    }
    for (const row of rows) {
      if (!row.sku || !isConsignment(row.supplier) || row.erp_status === "erp_created" || (requestedSuppliers.length && !requestedSuppliers.includes(String(row.supplier)))) continue;
      const approved = Number(row.approved_quantity);
      const remaining = Number(row.remaining_quantity);
      if (!Number.isSafeInteger(approved) || approved < 0 || !Number.isSafeInteger(remaining) || remaining < 0 || remaining > approved) {
        throw new RequestValidationError(`批次${batchId}的${String(row.sku)}預留數量無效，已停止寄庫核對。`, 409);
      }
      if (remaining > 0) reservations.push({ batchId, sku: String(row.sku), supplier: String(row.supplier), quantity: remaining,
        revision: Number(row.revision), approvedAt: row.approved_at, status: "approved" });
    }
  }
  return json({ version: 1, source: "approved_not_erp", reservations, ...(planning ? { purpose: "planning", verified: issues.length === 0, issues } : {}) });
}

async function supplierOrder(request: Request, env: ProcurementEnv, batchId: string): Promise<Response> {
  await verifyCompanyUser(request, procurementAccess(env));
  // One read statement: header and item quantities come from the same DB snapshot.
  const result = await env.DB.prepare("SELECT b.id, b.status, b.revision, b.approved_amount AS batch_amount, b.analysis_month, i.sku, i.name, i.supplier, i.approved_quantity, i.erp_quantity, i.approved_amount FROM procurement_batches b LEFT JOIN procurement_batch_items i ON i.batch_id = b.id WHERE b.id = ? ORDER BY i.sku").bind(batchId).all<Record<string, unknown>>();
  const first = result.results[0];
  if (!first) throw new RequestValidationError("找不到這筆採購批次。", 404);
  if (!["approved", "erp_created", "received"].includes(String(first.status))) throw new RequestValidationError("只能匯出已確認且未撤銷的採購批次。", 409);
  return json({ batch: { id: first.id, status: first.status, revision: first.revision, approved_amount: first.batch_amount, analysis_month: first.analysis_month },
    items: result.results.filter(row => row.sku != null).map(row => ({ sku: row.sku, name: row.name, supplier: row.supplier, approved_quantity: row.approved_quantity, erp_quantity: row.erp_quantity, approved_amount: row.approved_amount })) });
}

export async function procurementRoute(request: Request, env: ProcurementEnv): Promise<Response | null> {
  if(new URL(request.url).pathname.startsWith("/api/procurement/activities"))return activityRegistryRoute(request,env,{read:()=>verifyCompanyUser(request,procurementAccess(env)),write:()=>verifyApprover(request,env),origin:()=>requireSameOrigin(request,env),body:()=>body(request)});
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/procurement")) return null;
  if((url.pathname==='/api/procurement/new-products/config'&&request.method==='GET')||(url.pathname==='/api/procurement/new-products/register'&&request.method==='POST')){
    if(request.method!=='GET')requireSameOrigin(request,env);
    return newProductProcurementSetup(request,env,await verifyCompanyUser(request,procurementAccess(env)));
  }
  const supplierOrderMatch = url.pathname.match(/^\/api\/procurement\/batches\/([^/]+)\/supplier-order$/);
  if (supplierOrderMatch && request.method === "GET") return supplierOrder(request, env, decodeURIComponent(supplierOrderMatch[1]));
  if (url.pathname === "/api/procurement/config" && request.method === "GET") return config(request, env);
  if (url.pathname === "/api/procurement/rules" && request.method === "GET") return procurementRules(request, env);
  if (url.pathname === "/api/procurement/rules" && request.method === "PUT") return saveProcurementRules(request, env);
  if (url.pathname === "/api/procurement/access-settings" && request.method === "GET") return accessSettings(request, env);
  if (url.pathname === "/api/procurement/access-settings" && request.method === "PUT") return saveAccessSettings(request, env);
  if (url.pathname === "/api/procurement/ledger" && request.method === "GET") return ledger(request, env);
  if (url.pathname === "/api/procurement/erp-reconciliation-references" && request.method === "GET") return erpReconciliationReferences(request, env);
  if (url.pathname === "/api/procurement/erp-reconciliations" && request.method === "POST") return reconcileErpOrders(request, env);
  const reconciliationConfirmMatch = url.pathname.match(/^\/api\/procurement\/erp-reconciliations\/([^/]+)\/confirm$/);
  if (reconciliationConfirmMatch && request.method === "POST") return confirmErpReconciliation(request, env, decodeURIComponent(reconciliationConfirmMatch[1]));
  const reconciliationSourceErrorMatch = url.pathname.match(/^\/api\/procurement\/erp-reconciliations\/([^/]+)\/source-error$/);
  if (reconciliationSourceErrorMatch && request.method === "POST") return markErpReconciliationSourceError(request, env, decodeURIComponent(reconciliationSourceErrorMatch[1]));
  if (url.pathname === "/api/procurement/decision-source" && request.method === "GET") return latestDecisionSource(request, env);
  if (url.pathname === "/api/procurement/collaboration-drafts" && request.method === "GET") return listCollaborationDrafts(request, env);
  const collaborationDraftMatch = url.pathname.match(/^\/api\/procurement\/collaboration-drafts\/([^/]+)$/);
  const autoParentMatch = url.pathname.match(/^\/api\/procurement\/auto-publish-parent\/([^/]+)$/);
  if(autoParentMatch && request.method==='PUT') return saveCollaborationDraft(request,env,decodeURIComponent(autoParentMatch[1]),true);
  if (collaborationDraftMatch && request.method === "GET") return getCollaborationDraft(request, env, decodeURIComponent(collaborationDraftMatch[1]));
  if (collaborationDraftMatch && request.method === "PUT") return saveCollaborationDraft(request, env, decodeURIComponent(collaborationDraftMatch[1]));
  if (collaborationDraftMatch && request.method === "DELETE") return removeCollaborationDraft(request, env, decodeURIComponent(collaborationDraftMatch[1]));
  if (url.pathname === "/api/procurement/store-shortages" && request.method === "GET") return storeShortageNeeds(request, env);
  if (url.pathname === "/api/procurement/pending-purchase-snapshot" && request.method === "PUT") return savePendingPurchaseSnapshot(request, env);
  const shortageDecisionMatch = url.pathname.match(/^\/api\/procurement\/store-shortages\/([^/]+)\/([^/]+)$/);
  if (shortageDecisionMatch && request.method === "PUT") return decideStoreShortageNeed(request, env, decodeURIComponent(shortageDecisionMatch[1]), decodeURIComponent(shortageDecisionMatch[2]));
  const shortageCloseMatch = url.pathname.match(/^\/api\/procurement\/store-shortages\/([^/]+)\/([^/]+)\/close$/);
  if (shortageCloseMatch && request.method === "POST") return closeStoreShortageNeed(request, env, decodeURIComponent(shortageCloseMatch[1]), decodeURIComponent(shortageCloseMatch[2]));
  if (url.pathname === "/api/procurement/month-plan" && request.method === "GET") return monthPlan(request, env);
  if (url.pathname === "/api/procurement/month-plan" && request.method === "PUT") return saveMonthPlan(request, env);
  if (url.pathname === "/api/procurement/consignment-reservations" && request.method === "GET") return consignmentReservations(request, env);
  if (url.pathname === "/api/procurement/history" && request.method === "GET") return procurementHistory(request, env);
  if (url.pathname === "/api/procurement/cost-snapshot" && request.method === "GET") return costSnapshot(request, env);
  if (url.pathname === "/api/procurement/month-end" && request.method === "PUT") return saveCostSnapshot(request, env, true);
  if (url.pathname === "/api/procurement/cost-snapshot" && request.method === "PUT") return saveCostSnapshot(request, env);
  if (url.pathname === "/api/procurement/batches" && request.method === "POST") return submit(request, env);
  if (url.pathname === "/api/procurement/manual-orders" && request.method === "POST") return importManualOrder(request, env);
  const approveMatch = url.pathname.match(/^\/api\/procurement\/batches\/([^/]+)\/approve$/);
  if (approveMatch && request.method === "POST") return approve(request, env, decodeURIComponent(approveMatch[1]));
  const revokeMatch = url.pathname.match(/^\/api\/procurement\/batches\/([^/]+)\/revoke$/);
  if (revokeMatch && request.method === "POST") return revoke(request, env, decodeURIComponent(revokeMatch[1]));
  const correctMatch = url.pathname.match(/^\/api\/procurement\/batches\/([^/]+)\/correct$/);
  if (correctMatch && request.method === "POST") return correct(request, env, decodeURIComponent(correctMatch[1]));
  const erpMatch = url.pathname.match(/^\/api\/procurement\/batches\/([^/]+)\/erp-created$/);
  if (erpMatch && request.method === "POST") return markErpCreated(request, env, decodeURIComponent(erpMatch[1]));
  const notifyMatch = url.pathname.match(/^\/api\/procurement\/batches\/([^/]+)\/notify$/);
  if (notifyMatch && request.method === "POST") return notify(request, env, decodeURIComponent(notifyMatch[1]));
  return json({ error: "不支援此方法或路徑。" }, 405);
}

export async function cleanupNotifications(env: ProcurementEnv): Promise<void> {
  const setting = await env.DB.prepare("SELECT notification_retention_months FROM procurement_settings WHERE id = 1").first<{ notification_retention_months: number }>();
  const months = Math.max(1, Math.min(12, Number(setting?.notification_retention_months || 12)));
  await env.DB.prepare("DELETE FROM procurement_notifications WHERE created_at < datetime('now', ?)").bind(`-${months} months`).run();
  await env.DB.prepare("DELETE FROM procurement_collaboration_drafts WHERE updated_at < datetime('now', '-12 months')").run();
  await env.DB.prepare("DELETE FROM procurement_erp_reconciliations WHERE created_at < datetime('now', '-12 months')").run();
}
