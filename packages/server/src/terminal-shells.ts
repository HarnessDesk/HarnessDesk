import { execFile } from 'node:child_process'
import { readlink } from 'node:fs/promises'
import { basename } from 'node:path'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** A terminal this desk's processes hold: the folder its shell is in, when it began, and what it runs. */
export interface TerminalShell {
  readonly cwd: string
  readonly startedAt: number
  /** Names, as a person would say them. Empty at the prompt. */
  readonly running: readonly string[]
}

interface Row { readonly pid: number; readonly parent: number; readonly group: number; readonly front: number; readonly tty: string; readonly startedAt: number; readonly name: string }

/** A prompt's own helper, which a shell keeps for as long as it lives. */
const HELPER = /^gitstatusd/

/** The terminals under `root` in a `ps` table, without their folders. `shell` is the shell a terminal opens with. */
export const terminalsIn = (table: string, root: number, shell: string): readonly (Omit<TerminalShell, 'cwd'> & { readonly pid: number })[] => {
  const rows = new Map<number, Row>()
  for (const line of table.split('\n')) {
    const at = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(-?\d+)\s+(\S+)\s+(\S+ +\S+ +\d+ +[\d:]+ +\d+)\s+(.+)$/.exec(line)
    if (at) rows.set(Number(at[1]), { pid: Number(at[1]), parent: Number(at[2]), group: Number(at[3]), front: Number(at[4]), tty: at[5]!,
      startedAt: Date.parse(at[6]!), name: basename(at[7]!.trim()).replace(/^-/, '') })
  }
  const under = (row: Row): boolean => {
    const seen = new Set<number>()
    for (let at: Row | undefined = row; at && !seen.has(at.pid); at = rows.get(at.parent)) { if (at.pid === root) return true; seen.add(at.pid) }
    return false
  }
  const terminals = new Map<string, Row[]>(), own = rows.get(root)?.tty
  for (const row of rows.values()) if (!/^\?+$|^-$/.test(row.tty) && row.tty !== own) terminals.set(row.tty, [...terminals.get(row.tty) ?? [], row])
  return [...terminals.values()].flatMap(members => {
    const here = new Set(members.map(row => row.pid)), first = members.find(row => !here.has(row.parent) && under(row))
    if (!first) return []
    // A sandbox may stand between the terminal and its shell. A command given instead of a shell may have taken its place.
    const lead = first.name === shell ? first : members.filter(row => row.name === shell).sort((a, b) => a.startedAt - b.startedAt || a.pid - b.pid)[0]
    if (!lead) return [{ pid: first.pid, startedAt: first.startedAt, running: [first.name] }]
    const above = new Set<number>()
    for (let at: Row | undefined = lead; at && here.has(at.pid) && !above.has(at.pid); at = rows.get(at.parent)) above.add(at.pid)
    const front = lead.front > 0 && lead.front !== lead.group
    const busy = members.filter(row => !above.has(row.pid) && !HELPER.test(row.name) && (row.name !== shell || front && row.group === lead.front))
    const names = busy.filter(row => !busy.some(other => other.pid === row.parent)).map(row => row.name)
    return [{ pid: lead.pid, startedAt: first.startedAt, running: [...new Set(names)] }]
  })
}

/** The folders these processes are in. */
const foldersOf = async (pids: readonly number[]): Promise<ReadonlyMap<number, string>> => {
  const folders = new Map<number, string>()
  if (process.platform === 'linux') {
    for (const pid of pids) { const cwd = await readlink(`/proc/${pid}/cwd`).catch(() => null); if (cwd) folders.set(pid, cwd) }
    return folders
  }
  const { stdout } = await exec('lsof', ['-a', '-d', 'cwd', '-Fn', '-p', pids.join(',')], { timeout: 5_000, maxBuffer: 4 * 1024 * 1024 })
  let pid = 0
  for (const line of stdout.split('\n')) {
    if (line[0] === 'p') pid = Number(line.slice(1))
    else if (line[0] === 'n') folders.set(pid, line.slice(1))
  }
  return folders
}

/** Every terminal this desk's processes hold, or null where the system does not say (Windows, a server without `ps`). */
export const readTerminalShells = async (shell: string): Promise<readonly TerminalShell[] | null> => {
  if (process.platform === 'win32') return null
  try {
    const { stdout } = await exec('ps', ['-axww', '-o', 'pid=,ppid=,pgid=,tpgid=,tty=,lstart=,comm='], { timeout: 5_000, maxBuffer: 8 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C' } })
    const terminals = terminalsIn(stdout, process.pid, basename(shell))
    if (!terminals.length) return []
    const folders = await foldersOf(terminals.map(one => one.pid))
    return terminals.map(({ pid, startedAt, running }) => ({ startedAt, running, cwd: folders.get(pid) ?? '' }))
  } catch { return null }
}
