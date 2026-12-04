import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
vi.mock('../worker/src/access', () => ({ verifyCompanyUser: vi.fn(async () => 'siang01@siangapato.com.tw'), verifyAdmin: vi.fn() }));
import { procurementRoute } from '../worker/src/procurement';
import { ACTIVITY_VERSION } from '../worker/src/procurement-activities';
import { verifyCompanyUser } from '../worker/src/access';
const ctx = {};
vm.createContext(ctx);
vm.runInContext(readFileSync('../procurement-planning/forecast-draft.js', 'utf8'), ctx);
const module = ctx.ProcurementForecastDraft;
function storage() { const data = new Map(); return { data, get length() { return data.size; }, key: i => [...data.keys()][i], getItem: k => data.get(k) ?? null, setItem: (k, v) => data.set(k, v), removeItem: k => data.delete(k) }; }
const input = { revenueChannels: [{ company: '寬承', channel: '官網', amount: 0 }, { company: '寬沐', channel: '未完成', amount: null }], forecastRevenue: '0', forecastCost: '0', targetEndingCost: '0', openingCost: '0', supplierReturns: '0', releasedBudget: '0', sourceNote: '', forecastCostRate: 0.4 };
describe('本機預估暫存不當成公司已儲存', () => {
    it('保留空白與0，依帳號／月份／分頁隔離且重載可讀', () => { const s = storage(), a = module.createStore({ storage: s, writerId: 'one' }), b = module.createStore({ storage: s, writerId: 'two' }); a.write('A@company.test', '2026-12', input, ''); b.write('a@company.test', '2026-12', { ...input, sourceNote: '第二分頁' }, ''); a.write('b@company.test', '2026-12', input, ''); a.write('a@company.test', '2027-01', input, ''); const restored = module.createStore({ storage: s, writerId: 'reload' }).list('a@company.test', '2026-12'); expect(restored.records).toHaveLength(2); expect(restored.records[0].values.revenueChannels[0].amount).toBe(0); expect(restored.records[0].values.revenueChannels[1].amount).toBeNull(); });
    it('儲存途中再輸入不能被舊回應清掉；只清同一個token', () => { const s = storage(), a = module.createStore({ storage: s, writerId: 'one' }), first = a.write('a@company.test', '2026-12', input, ''), later = a.write('a@company.test', '2026-12', { ...input, sourceNote: '新的輸入' }, ''); a.clear(first); expect(a.list('a@company.test', '2026-12').records[0].token).toBe(later.token); a.clear(later); expect(s.length).toBe(0); });
    it('相同輸入不偽造暫存進度、錯誤資料不自動刪除或採用', () => { const s = storage(), a = module.createStore({ storage: s, writerId: 'one' }), one = a.write('a@company.test', '2026-12', input, ''); expect(a.write('a@company.test', '2026-12', input, '').token).toBe(one.token); s.setItem(one.key, '{invalid'); expect(a.list('a@company.test', '2026-12').invalidCount).toBe(1); expect(s.length).toBe(1); });
    it('儲存配額或權限失敗明確回報，不宣稱暫存成功', () => { const s = storage(); s.setItem = () => { throw new Error('quota'); }; const a = module.createStore({ storage: s, writerId: 'one' }); expect(() => a.write('a@company.test', '2026-12', input, '')).toThrow('quota'); expect(() => module.values({ ...input, revenueChannels: [{ company: '寬承', channel: 'X', amount: '' }] })).toThrow(); expect(() => module.values({ ...input, releasedBudget: 'NaN' })).toThrow(); });
});
function database() {
    const db = new DatabaseSync(':memory:');
    db.exec(`CREATE TABLE procurement_settings(id INTEGER, notification_recipient TEXT,notification_retention_months INT,approver_emails TEXT,store_transfer_hq_emails TEXT,notification_events TEXT);CREATE TABLE procurement_month_plans(analysis_month TEXT PRIMARY KEY,scenario TEXT,forecast_revenue REAL,forecast_cost_outflow REAL,target_ending_inventory_cost REAL,opening_inventory_cost REAL,expected_supplier_returns REAL,budget_amount REAL,full_budget_amount REAL,revenue_channels TEXT,source_note TEXT,created_at TEXT,created_by TEXT,updated_at TEXT,updated_by TEXT);CREATE TABLE procurement_month_plan_history(id INTEGER PRIMARY KEY,analysis_month TEXT,checkpoint TEXT,snapshot TEXT,created_at TEXT,created_by TEXT);CREATE TABLE procurement_batches(id TEXT PRIMARY KEY,status TEXT,amount REAL);INSERT INTO procurement_batches VALUES('ERP-PROTECTED','erp_created',1234);`);
    let beforeBatch = null;
    const api = { prepare(sql) { const obj = { sql, args: [], bind(...args) { obj.args = args; return obj; }, async first() { return db.prepare(sql).get(...obj.args) || null; } }; return obj; }, async batch(items) { beforeBatch?.(); db.exec('BEGIN'); try {
            const results = items.map(x => ({ meta: { changes: db.prepare(x.sql).run(...x.args).changes } }));
            db.exec('COMMIT');
            return results;
        }
        catch (e) {
            db.exec('ROLLBACK');
            throw e;
        } } };
    return { db, env: { DB: api, ALLOWED_ORIGINS: 'https://siangstock.com' }, race(fn) { beforeBatch = fn; } };
}
const payload = { analysisMonth: '2026-12', checkpoint: 'month-start', expectedUpdatedAt: '', forecastRevenue: 1200, forecastCostOutflow: 400, targetEndingInventoryCost: 0, openingInventoryCost: 0, expectedSupplierReturns: 0, fullBudgetAmount: 400, releasedBudgetAmount: 200, revenueChannels: [{ company: '寬承', channel: '官網', amount: 1200 }, { company: '寬沐', channel: '門市', amount: 0 }], sourceNote: 'synthetic' };
function request(data = payload, version = ACTIVITY_VERSION) { return new Request('https://siangstock.com/api/procurement/month-plan', { method: 'PUT', headers: { Origin: 'https://siangstock.com', 'Content-Type': 'application/json', 'X-Procurement-Version': version }, body: JSON.stringify(data) }); }
afterEach(() => { vi.useRealTimers(); vi.mocked(verifyCompanyUser).mockResolvedValue('siang01@siangapato.com.tw'); });
describe('正式月份儲存端點＋真實SQLite版本衝突與歷史原子性', () => {
    it('成功回覆保存時間／帳號、0量及正確金額，ERP批次不變', async () => { const d = database(); const a = await (await procurementRoute(request(), d.env)).json(); expect(a.plan.updatedBy).toBe('siang01@siangapato.com.tw'); expect(a.plan.revenueChannels[1].amount).toBe(0); expect(a.plan.terminalForecastRevenue).toBe(1200); expect(d.db.prepare('SELECT count(*) n FROM procurement_month_plan_history').get().n).toBe(1); expect(d.db.prepare('SELECT * FROM procurement_batches').get()).toMatchObject({ status: 'erp_created', amount: 1234 }); d.db.close(); });
    it('同毫秒再存仍產生不同版本，舊版本及競態都停止且不增失敗歷史', async () => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-12-04T10:00:00Z')); const d = database(), a = await (await procurementRoute(request(), d.env)).json(), b = await (await procurementRoute(request({ ...payload, expectedUpdatedAt: a.plan.updatedAt }), d.env)).json(); expect(b.plan.updatedAt > a.plan.updatedAt).toBe(true); await expect(procurementRoute(request({ ...payload, expectedUpdatedAt: a.plan.updatedAt }), d.env)).rejects.toMatchObject({ status: 409 }); expect(d.db.prepare('SELECT count(*) n FROM procurement_month_plan_history').get().n).toBe(2); d.race(() => d.db.prepare("UPDATE procurement_month_plans SET updated_at='racing-version'").run()); await expect(procurementRoute(request({ ...payload, expectedUpdatedAt: b.plan.updatedAt }), d.env)).rejects.toMatchObject({ status: 409 }); expect(d.db.prepare('SELECT count(*) n FROM procurement_month_plan_history').get().n).toBe(2); d.db.close(); });
    it('新增版本在並行期間已被他人建立時，不覆蓋也不增加歷史', async () => { const d = database(); d.race(() => d.db.prepare('INSERT INTO procurement_month_plans(analysis_month,updated_at,forecast_revenue)VALUES(?,?,?)').run('2026-12', 'someone-else', 987)); await expect(procurementRoute(request(), d.env)).rejects.toMatchObject({ status: 409 }); expect(d.db.prepare('SELECT forecast_revenue n FROM procurement_month_plans').get().n).toBe(987); expect(d.db.prepare('SELECT count(*) n FROM procurement_month_plan_history').get().n).toBe(0); d.db.close(); });
    it('未確認版本、舊前台、無權限皆不能寫入', async () => { const d = database(); await expect(procurementRoute(request({ ...payload, expectedUpdatedAt: undefined }), d.env)).rejects.toMatchObject({ status: 409 }); await expect(procurementRoute(request(payload, 'old'), d.env)).rejects.toMatchObject({ status: 409 }); vi.mocked(verifyCompanyUser).mockResolvedValue('operator@company.test'); await expect(procurementRoute(request(), d.env)).rejects.toMatchObject({ status: 403 }); expect(d.db.prepare('SELECT count(*) n FROM procurement_month_plans').get().n).toBe(0); d.db.close(); });
});
