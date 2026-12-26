import { execFile } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import { promisify } from 'node:util'

const exec = promisify(execFile)

/** `ps` writes this for a process with no terminal: `??` on macOS, `?` on Linux. */
const noTerminal = (tty: string): boolean => /^\?+$/.test(tty)

/**
 * Whether one of these agent processes started this one, directly or through
 * others. A process under a terminal of its own is left out: a terminal in the
 * window can run under the agent's process too, and what runs in it is the
 * person's.
 *
 * The caller states the pid, so this stops an agent that loads an assistant's
 * package by accident, never a program that lies about itself.
 */
export function startedByAgent(table: string, pid: number, agents: readonly number[]): boolean {
  const rows = new Map<number, { readonly parent: number; readonly tty: string }>()
  for (const line of table.split('\n')) {
    const match = /^\s*(\d+)\s+(\d+)\s+(\S+)/.exec(line)
    if (match) rows.set(Number(match[1]), { parent: Number(match[2]), tty: match[3]! })
  }
  const terminals = new Set<string>()
  const seen = new Set<number>()
  for (let at = pid; at > 1 && !seen.has(at);) {
    seen.add(at)
    const row = rows.get(at)
    if (!row) return false
    if (agents.includes(at)) return [...terminals].every(tty => tty === row.tty)
    if (!noTerminal(row.tty)) terminals.add(row.tty)
    at = row.parent
  }
  return false
}

/** Every process with its parent and its terminal: never a command line. */
export async function readProcessParents(): Promise<string> {
  const { stdout } = await exec('ps', ['-axo', 'pid=,ppid=,tty='], { timeout: 2_000, maxBuffer: 4 * 1024 * 1024 })
  return stdout
}

/** A process's parent, or 0 when it has ended or is not this user's to read. From /proc on Linux, since a small server may have no `ps`. */
const parentOf = async (pid: number): Promise<number> => {
  // The name comes second, in brackets, and can hold a bracket of its own.
  if (process.platform === 'linux') return Number(/\) \S (\d+) [^)]*$/.exec(await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => ''))?.[1] ?? 0)
  try { return Number((await exec('ps', ['-o', 'ppid=', '-p', String(pid)], { timeout: 10_000 })).stdout) }
  catch (error) {
    // 1 is its answer for a process that is gone. A `ps` that did not answer has said nothing, and none is no "no".
    if ((error as { readonly code?: unknown }).code === 1) return 0
    throw new Error('It could not be told which program opened this terminal. Try again.')
  }
}

/**
 * Whether `ancestor` started this process, directly or through others, a terminal of its own or not. The walk ends at
 * a parent that cannot be read: it is somebody else's, or gone.
 */
export async function startedBy(ancestor: number, pid = process.pid): Promise<boolean> {
  const seen = new Set<number>()
  for (let at = pid; at > 1 && !seen.has(at); at = await parentOf(at)) {
    if (at === ancestor) return true
    seen.add(at)
  }
  return false
}
