import { platform, type SqlDatabase } from "../ports/index.js";

let db: SqlDatabase | undefined;
let depth = 0;

/** Open the ledger database once, creating the schema. */
export function ledgerDb(): SqlDatabase {
	if (db) return db;
	db = platform().openSql("ledger");
	db.exec("PRAGMA journal_mode = WAL");
	db.exec("PRAGMA foreign_keys = ON");
	db.exec("PRAGMA busy_timeout = 5000");
	migrate(db);
	return db;
}

/** Close the ledger database (shutdown and tests). */
export function closeLedger(): void {
	db?.close();
	db = undefined;
	depth = 0;
}

/** Run fn inside a transaction; nested calls run inline. fn must be synchronous. */
export function transaction<T>(fn: () => T): T {
	const database = ledgerDb();
	if (depth > 0) return fn();
	database.exec("BEGIN IMMEDIATE");
	depth++;
	try {
		const out = fn();
		database.exec("COMMIT");
		return out;
	} catch (error) {
		try { database.exec("ROLLBACK"); } catch { /* already rolled back */ }
		throw error;
	} finally {
		depth--;
	}
}

const MIGRATIONS: string[] = [
	`
CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS conversations (
	id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, project_id TEXT,
	kind TEXT NOT NULL CHECK (kind IN ('session','chat','task','project')),
	harness TEXT, native_key TEXT UNIQUE, owner_id TEXT,
	host TEXT NOT NULL DEFAULT 'local', created_at TEXT NOT NULL,
	head_seq INTEGER NOT NULL DEFAULT 0, head_hash TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS conversations_by_tenant ON conversations (tenant_id, kind);
CREATE INDEX IF NOT EXISTS conversations_by_project ON conversations (project_id);
CREATE TABLE IF NOT EXISTS events (
	conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	seq INTEGER NOT NULL, id TEXT NOT NULL UNIQUE, parent_id TEXT,
	origin TEXT NOT NULL, author TEXT NOT NULL, type TEXT NOT NULL, body TEXT NOT NULL,
	prev_hash TEXT NOT NULL, hash TEXT NOT NULL, sig TEXT, dedupe TEXT, created_at TEXT NOT NULL,
	PRIMARY KEY (conversation_id, seq)
);
CREATE INDEX IF NOT EXISTS events_by_type ON events (conversation_id, type, seq);
CREATE UNIQUE INDEX IF NOT EXISTS events_dedupe ON events (conversation_id, dedupe) WHERE dedupe IS NOT NULL;
CREATE TABLE IF NOT EXISTS blobs (
	sha256 TEXT PRIMARY KEY, size INTEGER NOT NULL, mime TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS cursors (
	conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
	principal TEXT NOT NULL, seq INTEGER NOT NULL,
	PRIMARY KEY (conversation_id, principal)
);
CREATE TABLE IF NOT EXISTS outbox (
	id INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT NOT NULL, conversation_id TEXT NOT NULL,
	seq INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL,
	last_error TEXT, UNIQUE (peer, conversation_id, seq)
);
CREATE TABLE IF NOT EXISTS inbox_seen (event_id TEXT PRIMARY KEY, received_at TEXT NOT NULL);
`,
	// v2: event signing
	`ALTER TABLE events ADD COLUMN kid TEXT;`,
	// v3: federation (P8)
	`
ALTER TABLE conversations ADD COLUMN federated INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS room_members (
	conversation_id TEXT NOT NULL, principal TEXT NOT NULL, server TEXT NOT NULL,
	access TEXT NOT NULL, visible_from_seq INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (conversation_id, principal)
);
CREATE TABLE IF NOT EXISTS blob_refs (
	conversation_id TEXT NOT NULL, seq INTEGER NOT NULL, sha256 TEXT NOT NULL,
	PRIMARY KEY (conversation_id, seq, sha256)
);
`,
	// v4: federation calls outbox (P11)
	`
CREATE TABLE IF NOT EXISTS fed_calls (
	id INTEGER PRIMARY KEY AUTOINCREMENT, peer TEXT NOT NULL, path TEXT NOT NULL, body TEXT NOT NULL,
	attempts INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL, last_error TEXT
);
CREATE TABLE IF NOT EXISTS memory_shared (
	project_conversation_id TEXT NOT NULL, slug TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0,
	PRIMARY KEY (project_conversation_id, slug)
);
`,
];

function migrate(database: SqlDatabase): void {
	transaction(() => {
		database.exec("CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)");
		let rows = database.prepare("SELECT COUNT(*) AS n FROM schema_version").get() as { n: number };
		if (!Number(rows.n)) database.exec("INSERT INTO schema_version VALUES (0)");
		let version = Number((database.prepare("SELECT version FROM schema_version").get() as { version: number }).version);
		for (let i = version; i < MIGRATIONS.length; i++) {
			database.exec(MIGRATIONS[i]);
			version = i + 1;
			database.prepare("UPDATE schema_version SET version = ?").run(version);
		}
	});
}
