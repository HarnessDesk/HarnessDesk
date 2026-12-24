import { execFile } from 'node:child_process'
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
