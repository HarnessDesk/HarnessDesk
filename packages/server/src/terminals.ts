import { randomUUID } from 'node:crypto'

import { stripEscapes } from '@harnessdesk/protocol'

import { canonicalPath, pathWithin } from './path-identity.js'
import { readTerminalShells, type TerminalShell } from './terminal-shells.js'

import type {
  RuntimeId,
  RuntimeProcess,
  RuntimeProcesses,
  SessionId,
  TerminalSize,
  WireNotification,
} from '@harnessdesk/protocol'

/**
 * Terminals the host owns.
 *
 * A terminal is opened by a renderer but belongs to the host, because the
 * renderer reloads and the shell must not die with it. The host keeps each
 * terminal's recent output so a reloaded pane can redraw where it left off,
 * and relays live output as notifications. The process itself runs in the
 * runtime's sandbox — the host only holds a handle.
 *
 * Scrollback is capped by bytes, not lines: a process that prints a megabyte
 * of progress bars should cost a megabyte of memory at most, and the cap is
 * what makes "keep everything ever printed" a bounded promise.
 */

const SCROLLBACK_CAP = 512 * 1024
/** How much of a terminal's tail the "Last terminal output" chip carries. */
const LAST_OUTPUT_CHARS = 6_000
/**
 * What a shell needs to know about the terminal drawing it.
 *
 * The process inherits the runtime's environment, and the runtime was started
 * by a desktop app that has no terminal, so `TERM` arrived unset: `tput`,
 * `clear`, `less` and many test runners printed "TERM environment variable not
 * set." and dropped their colour. The pane is xterm.js, which is what
 * `xterm-256color` describes, and it draws 24-bit colour.
 */
export const TERMINAL_ENV: Readonly<Record<string, string>> = Object.freeze({
  TERM: 'xterm-256color',
  COLORTERM: 'truecolor',
})

interface TerminalRecord {
  readonly id: string
  readonly runtime: RuntimeId
  readonly cwd: string
  /** The conversation it was opened from. */
  readonly owner: string | null
  /** The command it runs instead of a shell. */
  readonly command: string | null
  readonly openedAt: number
  process: RuntimeProcess
  size: TerminalSize
  scrollback: Buffer[]
  scrollbackBytes: number
  exitCode: number | null
  /** When this terminal last printed; 0 until it has. */
  lastOutputAt: number
}

/** A conversation, as its terminals name it. */
export const terminalOwner = (runtime: RuntimeId, id: SessionId): string => JSON.stringify([runtime, id])

/** The terminals of a conversation that is over, and the sentence for what they still run. */
/** `apart`: the command set apart is at work in one of them; `running` says nothing of it. */
export interface TerminalActivity { readonly ids: readonly string[]; readonly running?: string; readonly apart?: boolean }

export class Terminals {
  readonly #records = new Map<string, TerminalRecord>()

  constructor(private readonly push: (notification: WireNotification) => void,
    private readonly shells: (shell: string) => Promise<readonly TerminalShell[] | null> = readTerminalShells) {}

  async open(options: {
    readonly runtime: RuntimeId
    readonly processes: RuntimeProcesses
    readonly cwd: string
    readonly size: TerminalSize
    readonly sessionId?: SessionId
    readonly outsideSandbox?: true
    readonly command?: string | readonly string[]
    readonly owner?: string
  }): Promise<string> {
    const id = randomUUID(), openedAt = Date.now()
    const process = await options.processes.spawn({
      cwd: options.cwd,
      command: typeof options.command === 'string' ? commandShell(options.command) : options.command ?? defaultShell(),
      tty: true,
      size: options.size,
      env: TERMINAL_ENV,
      ...(options.outsideSandbox ? { outsideSandbox: true } : options.sessionId ? { session: options.sessionId } : {}),
    })
    const record: TerminalRecord = {
      id,
      runtime: options.runtime,
      cwd: options.cwd,
      owner: options.owner ?? null,
      command: options.command === undefined ? null : typeof options.command === 'string' ? options.command : options.command.join(' '),
      openedAt,
      process,
      size: options.size,
      scrollback: [],
      scrollbackBytes: 0,
      exitCode: null,
      lastOutputAt: 0,
    }
    this.#records.set(id, record)
    process.onOutput((stream, data) => {
      this.#remember(record, data)
      this.push({
        method: 'terminal/output',
        params: { terminalId: id, stream, data: Buffer.from(data).toString('base64') },
      })
    })
    process.onExit((exitCode) => {
      record.exitCode = exitCode
      this.push({ method: 'terminal/exited', params: { terminalId: id, exitCode } })
    })
    return id
  }

  attach(id: string): { scrollback: string; exitCode: number | null; size: TerminalSize; cwd: string } {
    const record = this.#require(id)
    return {
      scrollback: Buffer.concat(record.scrollback).toString('base64'),
      exitCode: record.exitCode,
      size: record.size,
      cwd: record.cwd,
    }
  }

  async write(id: string, data: Uint8Array): Promise<void> {
    await this.#require(id).process.write(data)
  }

  async resize(id: string, size: TerminalSize): Promise<void> {
    const record = this.#require(id)
    record.size = size
    await record.process.resize(size)
  }

  /** Stop the provider-owned process, keeping its output available to attach. */
  async stop(id: string): Promise<void> {
    const record = this.#require(id)
    if (record.exitCode === null) await record.process.kill()
  }

  /** Kills the process if it is still running and forgets the terminal. */
  async close(id: string): Promise<void> {
    const record = this.#records.get(id)
    if (!record) return
    this.#records.delete(id)
    if (record.exitCode === null) {
      await record.process.kill().catch(() => {})
    }
  }

  #open(): TerminalRecord[] { return [...this.#records.values()].filter(record => record.exitCode === null) }

  /** Whether a terminal that has not ended was opened in this folder. */
  openedIn(folder: string): readonly ({ readonly runtime: RuntimeId; readonly sessionId: SessionId } | null)[] {
    return this.#open().filter(record => pathWithin(folder, canonicalPath(record.cwd))).map(({ owner }) => {
      if (owner === null) return null
      const [runtime, sessionId] = JSON.parse(owner) as [RuntimeId, SessionId]
      return { runtime, sessionId }
    })
  }

  /** The open terminals of a conversation and, when nobody else uses it, of its worktree. One at its prompt runs nothing. */
  async activity(owner: string | null, folder: string | null, apart?: string): Promise<TerminalActivity> {
    const open = this.#open()
    const mine = open.filter(record => owner !== null && record.owner === owner || folder !== null && pathWithin(folder, canonicalPath(record.cwd)))
    const ids = mine.map(record => record.id), names = new Set<string>()
    let untold = 0, busy = 0
    const isApart = apart !== undefined && mine.some(record => record.command === apart)
    for (const { command } of mine) if (command !== null && command !== apart) { busy++; names.add(command.length > 60 ? `${command.slice(0, 59)}…` : command) }
    const prompts = mine.filter(record => record.command === null)
    if (prompts.length) {
      const shells = await this.shells(defaultShell()[0]!)
      const allIdle = shells !== null && shells.length >= open.length && shells.every(shell => !shell.running.length)
      for (const record of allIdle ? [] : prompts) {
        // A terminal does not name its process. In one folder both lists are in the order they were opened.
        const cwd = canonicalPath(record.cwd)
        const records = open.filter(other => canonicalPath(other.cwd) === cwd).sort((a, b) => a.openedAt - b.openedAt)
        const there = (shells ?? []).filter(shell => shell.cwd === cwd).sort((a, b) => a.startedAt - b.startedAt)
        const running = there.length === records.length ? there[records.indexOf(record)]!.running : null
        if (running === null) untold++
        else if (running.length) { busy++; for (const name of running) names.add(name) }
      }
    }
    if (busy) {
      const said = [...names], last = said.length > 1 ? ` and ${said.pop()}` : ''
      return { ids, running: busy > 1 ? `Its terminals still run ${said.join(', ')}${last}.` : `Its terminal still runs ${said.join(', ')}${last}.`, ...(isApart ? { apart: true } : {}) }
    }
    return { ids, ...(untold ? { running: untold > 1 ? 'Its terminals are still open.' : 'Its terminal is still open.' } : {}), ...(isApart ? { apart: true } : {}) }
  }

  /** Every terminal on a runtime is dead once the runtime is; say so rather than hang. */
  detachAll(runtime: RuntimeId): void {
    for (const record of this.#records.values()) {
      if (record.runtime !== runtime || record.exitCode !== null) continue
      record.exitCode = -1
      /* Killed, not only marked. The exit code was set and nothing stopped the
         shell, and a terminal marked exited is one `close()` no longer kills,
         so every shell the agent had opened outlived it for good (#74). */
      void record.process.kill().catch(() => {})
      this.push({ method: 'terminal/exited', params: { terminalId: record.id, exitCode: -1 } })
    }
  }

  async dispose(): Promise<void> {
    await Promise.all([...this.#records.keys()].map((id) => this.close(id)))
  }

  /**
   * The tail of whichever terminal printed most recently, as plain text — the
   * "Last terminal output" chip. Null when no terminal has printed anything,
   * which the caller turns into a sentence rather than an empty block.
   */
  lastOutput(): { cwd: string; text: string; exitCode: number | null } | null {
    let latest: TerminalRecord | null = null
    for (const record of this.#records.values()) {
      if (record.lastOutputAt === 0) continue
      if (!latest || record.lastOutputAt > latest.lastOutputAt) latest = record
    }
    if (!latest) return null
    const text = plainTerminalText(Buffer.concat(latest.scrollback).toString('utf8')).slice(-LAST_OUTPUT_CHARS)
    return { cwd: latest.cwd, text, exitCode: latest.exitCode }
  }

  #remember(record: TerminalRecord, data: Uint8Array): void {
    record.lastOutputAt = Date.now()
    record.scrollback.push(Buffer.from(data))
    record.scrollbackBytes += data.byteLength
    while (record.scrollbackBytes > SCROLLBACK_CAP && record.scrollback.length > 1) {
      const dropped = record.scrollback.shift()!
      record.scrollbackBytes -= dropped.byteLength
    }
  }

  #require(id: string): TerminalRecord {
    const record = this.#records.get(id)
    // The id means nothing to the person reading this; what happened does.
    // A terminal the host no longer knows ended with the host — a restart —
    // or was closed. Either way the answer is a new shell, which the dock offers.
    if (!record) throw new Error('This terminal ended when HarnessDesk restarted, or was closed.')
    return record
  }
}

/**
 * The shell to open when the caller names none.
 *
 * `SHELL` and `/bin/sh -i` are both POSIX facts. Windows sets neither: there
 * is no `SHELL` in a standard environment, `/bin/sh` is not a path that
 * exists, and `-i` is not a flag `cmd.exe` or PowerShell has — so the
 * fallback spawned `ENOENT` and the dock's Open a shell did nothing but
 * throw. `COMSPEC` is the variable Windows does set, and it names the command
 * processor, which is interactive already.
 *
 * `platform` and `env` are parameters so the Windows branch can be exercised
 * from a machine that is not Windows. A rule that can only be checked on the
 * platform it is about is a rule nothing checks, which is how the POSIX
 * assumption survived in a file this long.
 */
export const defaultShell = (
  options: { readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform } = {},
): string[] => {
  const env = options.env ?? process.env
  if ((options.platform ?? process.platform) === 'win32') {
    const comspec = env['COMSPEC']
    return [comspec && comspec.length > 0 ? comspec : 'cmd.exe']
  }
  const shell = env['SHELL']
  return shell && shell.length > 0 ? [shell, '-i'] : ['/bin/sh', '-i']
}

/** Run saved shell text using the same host shell selection as an interactive terminal. */
export const commandShell = (
  command: string,
  options: { readonly env?: NodeJS.ProcessEnv; readonly platform?: NodeJS.Platform } = {},
): string[] => [
  defaultShell(options)[0]!,
  ...((options.platform ?? process.platform) === 'win32' ? ['/d', '/s', '/c'] : ['-c']),
  command,
]

/**
 * Raw TTY bytes as readable text: escape sequences out, and each line kept
 * as whatever a carriage return last overwrote it with — a progress bar that
 * redrew itself two hundred times reads as its final state, once.
 *
 * The escapes are `stripEscapes`, shared with the transcript and the test
 * plugin (#233). The clauses that used to stand here were this file's own
 * and knew nothing of the charset escape `tput sgr0` resets with, so a chip
 * showing a terminal that had run one carried a raw ESC and a stray `(B`.
 */
export const plainTerminalText = (raw: string): string =>
  stripEscapes(raw)
    // A PTY ends every line \r\n. Fold that first, or the overwrite rule
    // below reads each whole line as overwritten by nothing and eats it.
    .replace(/\r\n/g, '\n')
    .split('\n')
    /* A carriage return sends the cursor back to column 0, and what is typed
       after it overwrites what was there — so the last one on a line wins.
       A carriage return with *nothing* after it has overwritten nothing: the
       cursor moved and the line stayed. Taking the slice from it anyway
       returned the empty string, which deleted a whole line of real output —
       the commonest shape being a progress bar or a status message that
       returns to column 0 and is still waiting to be redrawn.
       The `\r\n` fold above shows the authors had this exact shape in mind
       and closed it for the pair only. */
    .map((line) => line.replace(/\r+$/, ''))
    .map((line) => line.slice(line.lastIndexOf('\r') + 1))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
