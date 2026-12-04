/* Browser-local, account/month/tab isolated forecast drafts. Never sends business requests. */
(function (root) {
    'use strict';
    const prefix = 'siangstock-forecast-draft-v1:';
    const fields = ['forecastRevenue', 'forecastCost', 'targetEndingCost', 'openingCost', 'supplierReturns', 'releasedBudget', 'sourceNote'];
    function values(raw) {
        if (!raw || typeof raw !== 'object' || !Array.isArray(raw.revenueChannels) || raw.revenueChannels.length > 100)
            throw new Error('本機預估暫存格式不完整，未採用。');
        const data = { revenueChannels: raw.revenueChannels.map(r => {
                if (!r || !['寬承', '寬沐'].includes(r.company) || typeof r.channel !== 'string' || r.channel.length > 80 || !(r.amount === null || (typeof r.amount === 'number' && Number.isFinite(r.amount) && r.amount >= 0)))
                    throw new Error('本機通路暫存格式錯誤，未採用。');
                return { company: r.company, channel: r.channel, amount: r.amount };
            }) };
        for (const field of fields) {
            if (typeof raw[field] !== 'string' || raw[field].length > 500 || (field !== 'sourceNote' && raw[field] !== '' && (!Number.isFinite(Number(raw[field])) || (field !== 'supplierReturns' && Number(raw[field]) < 0))))
                throw new Error('本機金額暫存格式錯誤，未採用。');
            data[field] = raw[field];
        }
        if (typeof raw.forecastCostRate !== 'number' || !Number.isFinite(raw.forecastCostRate) || raw.forecastCostRate < 0)
            throw new Error('本機成本比率暫存格式錯誤，未採用。');
        data.forecastCostRate = raw.forecastCostRate;
        return data;
    }
    function createStore({ storage, writerId, now = () => new Date().toISOString() }) {
        let sequence = 0;
        const scope = (email, month) => { if (typeof email !== 'string' || !email.includes('@') || !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
            throw new Error('登入帳號或月份未確認，未寫入本機暫存。'); return prefix + encodeURIComponent(email.toLowerCase()) + ':' + month + ':'; };
        function parse(key, raw, email, month) { const r = JSON.parse(raw); if (r.version !== 1 || r.email !== email.toLowerCase() || r.month !== month || typeof r.token !== 'string' || typeof r.baseUpdatedAt !== 'string' || r.baseUpdatedAt.length > 64 || !Number.isFinite(Date.parse(r.updatedAt)) || !key.startsWith(scope(email, month)))
            throw new Error('本機暫存版本或帳號不符。'); return { ...r, key, values: values(r.values) }; }
        function list(email, month) { const start = scope(email, month), records = []; let invalidCount = 0; for (let i = 0; i < storage.length; i++) {
            const key = storage.key(i);
            if (!key?.startsWith(start))
                continue;
            try {
                records.push(parse(key, storage.getItem(key), email, month));
            }
            catch {
                invalidCount++;
            }
        } return { records: records.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.token.localeCompare(a.token)), invalidCount }; }
        function write(email, month, data, baseUpdatedAt) {
            const key = scope(email, month) + writerId, clean = values(data), old = storage.getItem(key);
            if (old) {
                try {
                    const prior = parse(key, old, email, month);
                    if (JSON.stringify(prior.values) === JSON.stringify(clean) && prior.baseUpdatedAt === baseUpdatedAt)
                        return prior;
                }
                catch { }
            }
            const record = { version: 1, email: email.toLowerCase(), month, updatedAt: now(), token: writerId + ':' + (++sequence), baseUpdatedAt: String(baseUpdatedAt || ''), values: clean };
            storage.setItem(key, JSON.stringify(record));
            return { ...record, key };
        }
        function clear(record) { if (!record)
            return; const raw = storage.getItem(record.key); if (!raw)
            return; const current = parse(record.key, raw, record.email, record.month); if (current.token === record.token)
            storage.removeItem(record.key); }
        return Object.freeze({ list, write, clear });
    }
    root.ProcurementForecastDraft = Object.freeze({ createStore, values });
})(globalThis);
