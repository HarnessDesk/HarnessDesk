import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

/**
 * The ways a disk refuses what waits in a chat: the write itself, its commit (each statement was fine, and the end of
 * the transaction was not), and a write that ends the whole transaction with it, as SQLite does on a full disk.
 */
export const REFUSALS = ['the write', 'the commit', 'the whole transaction'] as const
export type Refusal = typeof REFUSALS[number]

/** The desk at `stateDir` cannot write what waits, in this way, until it is `let` again. */
export const refuseReplies = (stateDir: string, how: Refusal = 'the write'): { let: () => void } => {
  const database = new DatabaseSync(join(stateDir, 'sessions.sqlite'))
  const each = (sql: (event: string) => string): void => { for (const event of ['INSERT', 'UPDATE', 'DELETE']) database.exec(sql(event)) }
  if (how === 'the write') database.exec('ALTER TABLE paused_replies RENAME TO away')
  else {
    // A reference that is only looked at as the transaction ends, to a row that is not there.
    database.exec(`CREATE TABLE nowhere (id INTEGER PRIMARY KEY);
      CREATE TABLE refused (id INTEGER REFERENCES nowhere(id) DEFERRABLE INITIALLY DEFERRED)`)
    each(event => `CREATE TRIGGER refuse_${event} AFTER ${event} ON paused_replies BEGIN
      ${how === 'the commit' ? 'INSERT INTO refused VALUES (1)' : "SELECT RAISE(ROLLBACK, 'database or disk is full')"}; END`)
  }
  return { let: () => {
    if (how === 'the write') database.exec('ALTER TABLE away RENAME TO paused_replies')
    else { each(event => `DROP TRIGGER refuse_${event}`); database.exec('DROP TABLE refused; DROP TABLE nowhere') }
    database.close()
  } }
}
