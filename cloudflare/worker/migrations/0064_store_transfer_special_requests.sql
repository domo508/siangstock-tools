-- Independent non-SKU requests. Never add these rows to inventory or ERP tables.
CREATE TABLE store_transfer_special_requests (
 id TEXT PRIMARY KEY,
 batch_id TEXT NOT NULL REFERENCES store_transfer_batches(id) ON DELETE CASCADE,
 store_code TEXT NOT NULL,
 name TEXT NOT NULL CHECK(length(name) BETWEEN 1 AND 120),
 specification TEXT NOT NULL DEFAULT '' CHECK(length(specification)<=500),
 quantity INTEGER NOT NULL CHECK(quantity BETWEEN 1 AND 100000),
 unit TEXT NOT NULL CHECK(length(unit) BETWEEN 1 AND 20),
 needed_by TEXT NOT NULL DEFAULT '',
 reason TEXT NOT NULL CHECK(length(reason) BETWEEN 1 AND 500),
 status TEXT NOT NULL CHECK(status IN ('draft','submitted','approved','cancelled')),
 approved_quantity INTEGER CHECK(approved_quantity BETWEEN 1 AND 100000),
 hq_note TEXT NOT NULL DEFAULT '' CHECK(length(hq_note)<=500),
 revision INTEGER NOT NULL CHECK(revision>=1),
 created_at TEXT NOT NULL, created_by TEXT NOT NULL,
 updated_at TEXT NOT NULL, updated_by TEXT NOT NULL,
 approved_at TEXT, approved_by TEXT,
 CHECK((status='approved' AND approved_quantity IS NOT NULL AND approved_at IS NOT NULL AND approved_by IS NOT NULL) OR (status<>'approved' AND approved_quantity IS NULL AND approved_at IS NULL AND approved_by IS NULL))
);
CREATE INDEX store_transfer_special_requests_batch_store ON store_transfer_special_requests(batch_id,store_code,status);
CREATE TABLE store_transfer_special_request_events (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 request_id TEXT NOT NULL REFERENCES store_transfer_special_requests(id) ON DELETE CASCADE,
 revision INTEGER NOT NULL,
 action TEXT NOT NULL CHECK(action IN ('save','submit','withdraw','cancel','approve')),
 snapshot TEXT NOT NULL,
 created_at TEXT NOT NULL, created_by TEXT NOT NULL,
 UNIQUE(request_id,revision)
);

CREATE TRIGGER store_transfer_special_request_limit BEFORE INSERT ON store_transfer_special_requests
WHEN (SELECT COUNT(*) FROM store_transfer_special_requests WHERE batch_id=NEW.batch_id AND store_code=NEW.store_code)>=100
BEGIN SELECT RAISE(ABORT,'special_request_limit'); END;
