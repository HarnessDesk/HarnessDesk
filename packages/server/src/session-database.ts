import { mkdirSync, renameSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { splitContext } from '@harnessdesk/protocol'

import { setFileAside } from './home-file.js'

const SCHEMA_VERSION = 18
const newerSchemaError = () => Object.assign(new Error('Session index is from a newer schema'), { code: 'SESSION_INDEX_TOO_NEW' })

/** The index and transcript bodies share this schema and one database file. */
export const transaction = <T>(db: DatabaseSync, write: () => T): T => {
  db.exec('BEGIN IMMEDIATE')
  try { const result = write(); db.exec('COMMIT'); return result }
  catch (error) { db.exec('ROLLBACK'); throw error }
}

/**
 * A database that is there with nothing in it lost what it held: SQLite would take it for a new one and say nothing. It
 * is put aside as any damaged file is, with what goes with it, before SQLite deletes that.
 */
const setEmptyAside = (file: string): void => {
  if (statSync(file, { throwIfNoEntry: false })?.size !== 0) return
  const kept = setFileAside(file)
  for (const part of kept === undefined ? [] : ['-wal', '-shm']) {
    try { renameSync(`${file}${part}`, `${kept}${part}`) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
}

export function openSessionDatabase(file: string): DatabaseSync {
  if (file !== ':memory:') {
    mkdirSync(dirname(file), { recursive: true })
    setEmptyAside(file)
  }
  const db = new DatabaseSync(file)
  try {
    // A reader can briefly hold the cold file while WAL is enabled.
    // Wait for bounded contention instead of treating it as a broken store.
    db.exec('PRAGMA busy_timeout = 5000')
    db.exec('PRAGMA journal_mode = WAL')
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
    if (version > SCHEMA_VERSION) throw newerSchemaError()
    const migrate = (to: number, apply: () => void): void => transaction(db, () => {
      // Another opener may have migrated while this connection waited for the
      // write lock. Decide from the version protected by that lock.
      const current = Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0)
      if (current > SCHEMA_VERSION) throw newerSchemaError()
      if (current < to) apply()
    })
    if (version === 0) migrate(1, () => {
      db.exec(`CREATE TABLE sessions (
        runtime TEXT NOT NULL, id TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('desk','imported')),
        title TEXT, preview TEXT, cwd TEXT NOT NULL, repo_root TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0, removed_at REAL, team_id TEXT,
        status TEXT NOT NULL DEFAULT '{"type":"notLoaded"}', git TEXT, PRIMARY KEY(runtime,id)
      );
      CREATE INDEX sessions_sidebar ON sessions(origin,removed_at,team_id,updated_at DESC);
      CREATE INDEX sessions_page ON sessions(origin,removed_at,team_id,archived,updated_at DESC,runtime,id);
      CREATE INDEX sessions_repo ON sessions(repo_root,updated_at DESC);
      CREATE INDEX sessions_cwd ON sessions(cwd);
      CREATE TABLE repos (cwd TEXT PRIMARY KEY, repo_root TEXT, origin_url TEXT, worktree INTEGER NOT NULL DEFAULT 0,
        "exists" INTEGER NOT NULL, checked_at REAL NOT NULL);
      CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      PRAGMA user_version = 1;`)
    })
    if (version < 2) migrate(2, () => {
      // v1 stored archive as NOT NULL; preserve all rows, including tombstones.
      db.exec(`ALTER TABLE sessions RENAME TO sessions_v1;
        DROP INDEX sessions_sidebar; DROP INDEX sessions_page; DROP INDEX sessions_repo; DROP INDEX sessions_cwd;
        CREATE TABLE sessions (
          runtime TEXT NOT NULL, id TEXT NOT NULL, origin TEXT NOT NULL CHECK(origin IN ('desk','imported')),
          title TEXT, preview TEXT, cwd TEXT NOT NULL, repo_root TEXT, created_at REAL NOT NULL, updated_at REAL NOT NULL,
          archived INTEGER DEFAULT 0, removed_at REAL, team_id TEXT,
          status TEXT NOT NULL DEFAULT '{"type":"notLoaded"}', git TEXT, PRIMARY KEY(runtime,id)
        );
        INSERT INTO sessions SELECT * FROM sessions_v1;
        DROP TABLE sessions_v1;
        CREATE INDEX sessions_sidebar ON sessions(origin,removed_at,team_id,updated_at DESC);
        CREATE INDEX sessions_page ON sessions(origin,removed_at,team_id,archived,updated_at DESC,runtime,id);
        CREATE INDEX sessions_repo ON sessions(repo_root,updated_at DESC);
        CREATE INDEX sessions_cwd ON sessions(cwd);
        ALTER TABLE repos ADD COLUMN identity TEXT;
        PRAGMA user_version = 2;`)
    })
    if (version < 3) migrate(3, () => {
      db.exec(`ALTER TABLE sessions ADD COLUMN body TEXT NOT NULL DEFAULT 'none';
        ALTER TABLE sessions ADD COLUMN saved_at REAL;
        ALTER TABLE sessions ADD COLUMN usage TEXT;
        CREATE TABLE bodies(runtime TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(runtime,id));
        CREATE TABLE turns(runtime TEXT NOT NULL, id TEXT NOT NULL, turn_id TEXT NOT NULL, seq INTEGER NOT NULL,
          payload TEXT NOT NULL, insight TEXT, fingerprint TEXT NOT NULL, PRIMARY KEY(runtime,id,turn_id));
        CREATE TABLE items(runtime TEXT NOT NULL, id TEXT NOT NULL, seq INTEGER NOT NULL, turn_id TEXT NOT NULL,
          item_id TEXT NOT NULL, position INTEGER NOT NULL, kind TEXT NOT NULL, role TEXT, text TEXT NOT NULL,
          message_text TEXT NOT NULL, tool_text TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(runtime,id,seq));
        CREATE INDEX items_occurrence ON items(runtime,id,turn_id,item_id,seq);
        CREATE VIRTUAL TABLE items_fts USING fts5(message_text,tool_text,content='items',content_rowid='rowid',tokenize='trigram');
        CREATE TRIGGER items_insert AFTER INSERT ON items BEGIN
          INSERT INTO items_fts(rowid,message_text,tool_text) VALUES(new.rowid,new.message_text,new.tool_text); END;
        CREATE TRIGGER items_delete AFTER DELETE ON items BEGIN
          INSERT INTO items_fts(items_fts,rowid,message_text,tool_text) VALUES('delete',old.rowid,old.message_text,old.tool_text); END;
        CREATE TRIGGER items_update AFTER UPDATE ON items BEGIN
          INSERT INTO items_fts(items_fts,rowid,message_text,tool_text) VALUES('delete',old.rowid,old.message_text,old.tool_text);
          INSERT INTO items_fts(rowid,message_text,tool_text) VALUES(new.rowid,new.message_text,new.tool_text); END;
        PRAGMA user_version = 3;`)
    })
    if (version < 4) migrate(4, () => {
      db.exec(`ALTER TABLE sessions ADD COLUMN source_path TEXT;
        ALTER TABLE sessions ADD COLUMN source_mtime REAL;
        ALTER TABLE sessions ADD COLUMN source_size INTEGER;
        PRAGMA user_version = 4;`)
    })
    if (version < 5) migrate(5, () => {
      db.exec(`ALTER TABLE sessions ADD COLUMN last_opened_at REAL;
        ALTER TABLE sessions ADD COLUMN body_bytes INTEGER NOT NULL DEFAULT 0;
        CREATE TABLE imports(runtime TEXT PRIMARY KEY, imported_at REAL, count INTEGER NOT NULL DEFAULT 0,
          last_scan_at REAL NOT NULL, state TEXT NOT NULL, error TEXT);
        CREATE INDEX sessions_history ON sessions(origin,updated_at DESC,runtime,id);
        CREATE INDEX sessions_cached ON sessions(body,last_opened_at,runtime,id);`)
      // Count existing payloads once on migration; subsequent writes maintain
      // the estimate incrementally, including UTF-8 and Insight payloads.
      for (const table of ['bodies', 'turns', 'items']) {
        const bytes = table === 'turns' ? "length(CAST(payload AS BLOB))+COALESCE(length(CAST(insight AS BLOB)),0)" : 'length(CAST(payload AS BLOB))'
        db.exec(`UPDATE sessions SET body_bytes=body_bytes+COALESCE((SELECT SUM(${bytes}) FROM ${table}
          WHERE ${table}.runtime=sessions.runtime AND ${table}.id=sessions.id),0);`)
        const of = (prefix: string) => bytes.replaceAll('payload', `${prefix}.payload`).replaceAll('insight', `${prefix}.insight`)
        db.exec(`CREATE TRIGGER ${table}_bytes_insert AFTER INSERT ON ${table} BEGIN
            UPDATE sessions SET body_bytes=body_bytes+${of('new')} WHERE runtime=new.runtime AND id=new.id; END;
          CREATE TRIGGER ${table}_bytes_delete AFTER DELETE ON ${table} BEGIN
            UPDATE sessions SET body_bytes=body_bytes-${of('old')} WHERE runtime=old.runtime AND id=old.id; END;
          CREATE TRIGGER ${table}_bytes_update AFTER UPDATE ON ${table} BEGIN
            UPDATE sessions SET body_bytes=body_bytes-${of('old')}+${of('new')} WHERE runtime=new.runtime AND id=new.id; END;`)
      }
      db.exec('PRAGMA user_version = 5')
    })
    if (version < 6) migrate(6, () => {
      db.exec(`ALTER TABLE sessions ADD COLUMN worktree_path TEXT;
        ALTER TABLE sessions ADD COLUMN worktree_branch TEXT;
        ALTER TABLE sessions ADD COLUMN worktree_state TEXT CHECK(worktree_state IN ('present','removed','kept'));
        CREATE TABLE session_worktrees(runtime TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,branch TEXT,
          root TEXT NOT NULL,state TEXT NOT NULL,PRIMARY KEY(runtime,id));
        CREATE INDEX session_worktrees_path ON session_worktrees(path);
        PRAGMA user_version = 6;`)
    })
    if (version < 7) migrate(7, () => {
      db.exec(`ALTER TABLE session_worktrees ADD COLUMN title TEXT;
        ALTER TABLE session_worktrees ADD COLUMN updated_at REAL;
        UPDATE session_worktrees SET title=(SELECT title FROM sessions s WHERE s.runtime=session_worktrees.runtime AND s.id=session_worktrees.id),
          updated_at=(SELECT updated_at FROM sessions s WHERE s.runtime=session_worktrees.runtime AND s.id=session_worktrees.id);
        CREATE TRIGGER worktree_facts_update AFTER UPDATE OF title,updated_at ON sessions BEGIN
          UPDATE session_worktrees SET title=new.title,updated_at=new.updated_at WHERE runtime=new.runtime AND id=new.id; END;
        CREATE TRIGGER worktree_facts_delete BEFORE DELETE ON sessions BEGIN
          UPDATE session_worktrees SET title=old.title,updated_at=old.updated_at WHERE runtime=old.runtime AND id=old.id; END;
        PRAGMA user_version = 7;`)
    })
    if (version < 8) migrate(8, () => {
      db.exec(`CREATE TABLE session_pins(runtime TEXT NOT NULL,id TEXT NOT NULL,position INTEGER NOT NULL,
        PRIMARY KEY(runtime,id)); PRAGMA user_version = 8;`)
    })
    if (version < 9) migrate(9, () => {
      db.exec('ALTER TABLE sessions ADD COLUMN last_completed_at REAL; ALTER TABLE sessions ADD COLUMN last_completed_turn TEXT; PRAGMA user_version = 9;')
    })
    if (version < 10) migrate(10, () => {
      db.exec('ALTER TABLE repos ADD COLUMN available_project_folder TEXT; PRAGMA user_version = 10;')
    })
    if (version < 11) migrate(11, () => {
      db.exec(`CREATE TABLE session_folders(runtime TEXT NOT NULL,id TEXT NOT NULL,cwd TEXT NOT NULL,
          path TEXT NOT NULL,identity TEXT,PRIMARY KEY(runtime,id));
        CREATE INDEX session_folders_path ON session_folders(path);
        CREATE TRIGGER forget_session_folder AFTER DELETE ON sessions BEGIN
          DELETE FROM session_folders WHERE runtime=old.runtime AND id=old.id; END;
        ALTER TABLE repos ADD COLUMN physical_path TEXT;
        ALTER TABLE repos ADD COLUMN folder_identity TEXT;
        PRAGMA user_version = 11;`)
    })
    if (version < 12) migrate(12, () => {
      db.exec(`CREATE TABLE conversation_segments (
          runtime TEXT NOT NULL, id TEXT NOT NULL, conversation_id TEXT NOT NULL,
          position INTEGER NOT NULL, attempt_id TEXT UNIQUE, packet TEXT, scope TEXT, sending INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY(runtime,id), UNIQUE(conversation_id,position));
        CREATE TABLE conversation_restrictions (runtime TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(runtime,id));
        CREATE TABLE conversation_switches (
          attempt_id TEXT PRIMARY KEY, runtime TEXT NOT NULL, id TEXT NOT NULL, target TEXT NOT NULL, allocated_id TEXT);
        PRAGMA user_version = 12;`)
    })
    if (version < 13) migrate(13, () => {
      db.exec(`ALTER TABLE conversation_segments ADD COLUMN handoff_state TEXT;
        ALTER TABLE conversation_segments ADD COLUMN characters INTEGER;
        ALTER TABLE conversation_segments ADD COLUMN recent_turns INTEGER;`)
      // A v12 packet still on disk is pending or in flight. Cleared packets have no receipt.
      const update = db.prepare('UPDATE conversation_segments SET handoff_state=?,characters=? WHERE runtime=? AND id=?')
      for (const row of db.prepare('SELECT runtime,id,packet,sending FROM conversation_segments WHERE packet IS NOT NULL').iterate()) {
        const body = splitContext(String(row.packet)).injections[0]?.text
        if (body !== undefined) update.run(row.sending ? 'unconfirmed' : 'ready', [...body].length, row.runtime!, row.id!)
      }
      db.exec('PRAGMA user_version = 13')
    })
    if (version < 14) migrate(14, () => {
      db.exec(`ALTER TABLE conversation_switches ADD COLUMN abandoned INTEGER NOT NULL DEFAULT 0;
        PRAGMA user_version = 14`)
    })
    if (version < 15) migrate(15, () => {
      // Whether a caller asked for a conversation's folders is a fact of its own: a restriction is also written for a route, a
      // ceiling, attachments, runtime servers, an environment and an ephemeral run, none of which says whose the folders are.
      // A restriction saved before this table cannot say which of those wrote it, so each is carried over as a caller's ask:
      // a conversation is then held to the folders it holds, fewer and never more, until a caller names them again.
      db.exec(`CREATE TABLE conversation_asked_folders (runtime TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(runtime,id));
        INSERT INTO conversation_asked_folders(runtime,id) SELECT runtime,id FROM conversation_restrictions;
        PRAGMA user_version = 15`)
    })
    if (version < 16) migrate(16, () => {
      // A grant is HarnessDesk's own limit on one conversation; no row is no limit. A parent edge says whose helper a
      // conversation is, so a restart keeps a helper under the limits of the conversation that started it. An older
      // build refuses this file (`newer schema`): the release notes say there is no downgrade past this build.
      db.exec(`CREATE TABLE conversation_grants (runtime TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL,
          source TEXT NOT NULL CHECK(source IN ('person','carried')), set_at REAL NOT NULL, PRIMARY KEY(runtime,id));
        CREATE TABLE conversation_parents (runtime TEXT NOT NULL, id TEXT NOT NULL, parent_runtime TEXT NOT NULL,
          parent_id TEXT NOT NULL, PRIMARY KEY(runtime,id));
        PRAGMA user_version = 16`)
    })
    if (version < 17) migrate(17, () => {
      // Cleanup needs the pin after the session row is deleted. It retires the pin last.
      db.exec(`CREATE TABLE session_tests(runtime TEXT NOT NULL, id TEXT NOT NULL, hash TEXT NOT NULL,
        subject TEXT NOT NULL, source TEXT NOT NULL, path TEXT NOT NULL, identity TEXT NOT NULL,
        PRIMARY KEY(runtime,id));
        PRAGMA user_version = 17`)
    })
    if (version < 18) migrate(18, () => {
      db.exec(`CREATE TABLE brief_runs (run TEXT PRIMARY KEY, runtime TEXT NOT NULL, id TEXT NOT NULL,
        mode TEXT NOT NULL CHECK(mode IN ('read','write','full')), turn TEXT);
        CREATE INDEX brief_session ON brief_runs(runtime,id);
        PRAGMA user_version = 18`)
    })
    // Indexes only make reading faster. A new version for them would stop the release before this one opening the same desk.
    const searchIndexes = "SELECT count(*) AS n FROM sqlite_master WHERE type='index' AND name IN ('sessions_search_order','turns_search_order','items_search_order')"
    if (db.prepare(searchIndexes).get()?.n !== 3) transaction(db, () => {
      if (Number(db.prepare('PRAGMA user_version').get()?.user_version ?? 0) > SCHEMA_VERSION) throw newerSchemaError()
      db.exec(`CREATE INDEX IF NOT EXISTS sessions_search_order ON sessions(saved_at DESC,runtime,id)
          WHERE origin='desk' AND removed_at IS NULL;
        CREATE INDEX IF NOT EXISTS turns_search_order ON turns(runtime,id,seq);
        CREATE INDEX IF NOT EXISTS items_search_order ON items(runtime,id,turn_id,position,seq)`)
    })
    return db
  } catch (error) { db.close(); throw error }
}

/** The key the questions a person answered in a conversation are kept under. */
export const answersKey = (runtime: string, id: string): string => `answers:${JSON.stringify([runtime, id])}`

/** The key under which it is noted which state of an agent's file a saved copy has in it. */
export const notedSourceKey = (runtime: string, id: string): string => `source:${JSON.stringify([runtime, id])}`

/** Caller holds the transaction; FTS triggers delete the search rows too. */
export function dropSessionBody(db: DatabaseSync, runtime: string, id: string): void {
  db.prepare('DELETE FROM meta WHERE key=?').run(notedSourceKey(runtime, id))
  for (const table of ['items', 'turns', 'bodies']) db.prepare(`DELETE FROM ${table} WHERE runtime=? AND id=?`).run(runtime, id)
  db.prepare("UPDATE sessions SET body='none',body_bytes=0,saved_at=NULL,usage=NULL,source_path=NULL,source_mtime=NULL,source_size=NULL WHERE runtime=? AND id=?").run(runtime, id)
}
