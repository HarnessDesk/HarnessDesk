import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { stripVTControlCharacters } from 'node:util'
import type { Readable } from 'node:stream'

import { assertCheckCleanup, checkGroupAlive, recordCheckProcess, type CheckProcessOwner } from './check-processes.js'
import { TAIL_LIMIT } from './records.js'

export { TAIL_LIMIT }

/**
 * Runs one command the way a person would type it, and keeps the end of what
 * it printed.
 *
 * Through a shell, because a check is written as it is typed — `pnpm verify`,
 * `cargo test && cargo clippy`. Only ever called with a command a person has
 * seen, verbatim, on this machine, and approved (`check-runs.ts`).
 *
 * **What it runs with.** The person's own authority — their files, their
 * network, their tools — as it would in their terminal; the question that
 * approves a command says so. What it does not get is the desk's: it starts in
 * a small environment built from `ENVIRONMENT`, a list of names, so none of the
 * desk's own variables — its state paths, its port, its tokens, anything a
 * runtime or the shell app put into the desk's environment — reaches it.
 *
 * **What stopping it means.** It runs in its own process group, and a timeout
 * or a quit stops that group: the shell and every process that stays in it. A
 * process that leaves the group — a daemon, anything started in a session of
 * its own — is not stopped. Durable host launches are stopped on the next
 * startup after an abrupt exit. The guarantee is the group, and nothing wider.
 *
 * The flow engine's `runCheck` (`flows.ts`) keeps nothing of what a command
 * prints; a check a person runs from a card has to be able to say why it
 * failed. Phase 6 moves flows onto this one.
 */

/**
 * The only variables a check's environment is built from, taken from the
 * desk's own when it has them: where tools are found, whose account it is, the
 * locale and time zone, where temporary files go, and the person's own proxy.
 * Nothing else passes — not the desk's `HARNESSDESK_*`, not a token or key,
 * not an agent's variables. `TERM` is always `dumb`: nobody is watching a
 * terminal.
 */
export const ENVIRONMENT = [
  'PATH',
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'LANG',
  'LANGUAGE',
  'LC_ALL',
  'LC_CTYPE',
  'LC_MESSAGES',
  'TZ',
  'TMPDIR',
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'NO_PROXY',
  'http_proxy',
  'https_proxy',
  'no_proxy',
] as const

/** A check's environment, from the desk's: only the names in `ENVIRONMENT`. */
export const checkEnvironment = (from: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const env: NodeJS.ProcessEnv = { TERM: 'dumb' }
  for (const name of ENVIRONMENT) {
    const value = from[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

/** How long a check's own output may stay open after its shell has exited — a child holding the pipe. */
const AFTER_EXIT_MS = 1_000

export interface CommandRun {
  /** Its exit status; null when it did not exit by itself — it ran over its time, was stopped, or never started. */
  readonly exit: number | null
  readonly timedOut: boolean
  /** The last of what it printed, both streams in the order they arrived, or why it never started. */
  readonly tail: string
  /** Only the end of what it printed was kept, so its first line may be a fragment. */
  readonly cut?: true
}

/** Colour, cursor and terminal-string codes, and every control but line feeds and tabs. */
const plain = (text: string): string => {
  const sevenBit = text
    .replaceAll('\u0090', '\x1bP')
    .replaceAll('\u0098', '\x1bX')
    .replaceAll('\u009b', '\x1b[')
    .replaceAll('\u009c', '\x1b\\')
    .replaceAll('\u009d', '\x1b]')
    .replaceAll('\u009e', '\x1b^')
    .replaceAll('\u009f', '\x1b_')
  // Node strips CSI and the common VT forms. Strip terminal strings first so
  // an incomplete one at the retained tail's edge cannot leave its payload.
  const withoutStrings = sevenBit.replace(/\x1b(?:P|X|\^|_|\])[\s\S]*?(?:\x07|\x1b\\|$)/g, '')
  return stripVTControlCharacters(withoutStrings).replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '')
}

const stopGroup = (child: ChildProcess): void => {
  try {
    // A negative pid is the group: the shell and every process still in it.
    if (child.pid !== undefined) process.kill(-child.pid, 'SIGKILL')
  } catch {
    // Already gone.
  }
}

/** The most a flow's bounded check context may weigh, as UTF-8 JSON, before a check refuses to spawn at all. */
export const FLOW_CONTEXT_LIMIT = 64 * 1024

export const runCommand = (
  command: string,
  where: {
    readonly cwd: string
    readonly timeoutSec: number
    /** Stops it now, with its process group — the desk is closing. Already aborted, it never starts. */
    readonly signal?: AbortSignal
    /**
     * Bounded, host-derived JSON — a flow's subject/lane metadata, never an
     * arbitrary environment map — carried solely as `HARNESSDESK_FLOW_CONTEXT`.
     * Refused before anything spawns when it would exceed `FLOW_CONTEXT_LIMIT`.
     */
    readonly flowContext?: string
    /** Host-derived Flow launch mode: true for a Seat's advisory request, false for a Flow's check card. */
    readonly flowAdvisory?: boolean
    /** Host-owned durable launch journal; the child waits until its pgid is synced. */
    readonly processDir?: string
    /** Host-derived card identity, retained with the group so uncertain cleanup blocks this card. */
    readonly processOwner?: CheckProcessOwner
    readonly onStarted?: () => void
  },
): Promise<CommandRun> =>
  new Promise((resolve, reject) => {
    if (where.signal?.aborted) {
      resolve({ exit: null, timedOut: false, tail: 'It was stopped: the desk closed.' })
      return
    }
    if (where.flowContext !== undefined && Buffer.byteLength(where.flowContext, 'utf8') > FLOW_CONTEXT_LIMIT) {
      resolve({ exit: null, timedOut: false, tail: 'Its flow context is too large, so it was never started.' })
      return
    }
    if (where.processDir && where.processOwner) assertCheckCleanup(where.processDir, where.processOwner)
    let printed = ''
    // Set once the start of what it printed has been dropped, so what is held begins part-way through a line.
    let dropped = false
    let settled = false
    let timedOut = false
    let shellExit: number | null = null
    let stopped: string | null = null
    let afterExit: ReturnType<typeof setTimeout> | null = null
    let forget: (() => void) | undefined
    const gated = where.processDir !== undefined
    const env = {
      ...checkEnvironment(),
      ...(where.flowContext !== undefined ? { HARNESSDESK_FLOW_CONTEXT: where.flowContext } : {}),
      ...(where.flowAdvisory !== undefined ? { HARNESSDESK_FLOW_ADVISORY: where.flowAdvisory ? '1' : '0' } : {}),
    }
    // The supervisor retains its identity until the host kills the entire group,
    // even if the command finishes after the host dies. fd 3 reports the command's
    // exit without giving the command access to the supervisor's status pipe.
    const child = gated ? spawn('/bin/sh', ['-c', 'IFS= read -r ready || exit; /bin/sh -c "$1" 3>&- & command_pid=$!; wait "$command_pid"; status=$?; trap "" PIPE; printf "%s\\n" "$status" >&3; exec 1>&- 2>&- 3>&-; while :; do sleep 60 & wait $!; done', `hd-check-${randomUUID()}`, command], {
      cwd: where.cwd, detached: true, env,
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
    }) : spawn(command, {
      cwd: where.cwd,
      shell: true,
      detached: true,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const finish = (exit: number | null, said?: string, problem?: Error): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (afterExit) clearTimeout(afterExit)
      where.signal?.removeEventListener('abort', stop)
      if (problem) {
        // No result or evidence may claim completion, and startup still has
        // the exact recorded group to reconcile before any recovered retry.
        reject(problem)
        return
      }
      let text = plain(printed)
      // Colour codes can leave less than is kept, and then nothing later cuts it: its first line is a fragment, so it goes.
      if (dropped && text.length < TAIL_LIMIT) text = text.includes('\n') ? text.slice(text.indexOf('\n') + 1) : ''
      const joined = said ? `${text}${text === '' || text.endsWith('\n') ? '' : '\n'}${said}` : text
      try { forget?.() } catch { /* Keep the record: startup will reconcile a stale, already-dead group. */ }
      resolve({ exit, timedOut, tail: joined.slice(-TAIL_LIMIT), ...(dropped || joined.length > TAIL_LIMIT ? { cut: true as const } : {}) })
    }
    let waitingForGroup = false
    const finishWhenGroupIsGone = (): void => {
      if (settled || waitingForGroup) return
      waitingForGroup = true
      const look = (): void => {
        try {
          if (child.pid !== undefined && checkGroupAlive(child.pid)) {
            setTimeout(look, 10)
            return
          }
        } catch (error) {
          finish(null, undefined, new Error('The check process group could not be confirmed stopped. Resolve its cleanup before running another check.', { cause: error }))
          return
        }
        finish(stopped === null ? shellExit : null, stopped ?? undefined)
      }
      look()
    }
    const keep = (chunk: Buffer): void => {
      const all = printed + chunk.toString('utf8')
      dropped ||= all.length > TAIL_LIMIT * 4
      printed = all.slice(-TAIL_LIMIT * 4)
    }
    const timer = setTimeout(() => {
      timedOut = true
      stopped = `It ran past ${where.timeoutSec}s and was stopped.`
      stopGroup(child)
    }, where.timeoutSec * 1000)
    // A check left running cannot hold a quit open; the kill above is what ends it.
    timer.unref?.()
    const stop = (): void => {
      stopped = 'It was stopped: the desk closed.'
      stopGroup(child)
    }
    where.signal?.addEventListener('abort', stop, { once: true })
    child.stdin?.on('error', () => { /* A failed launch closes the handshake pipe. */ })
    child.once('spawn', () => {
      try {
        if (where.processDir) forget = recordCheckProcess(where.processDir, child.pid!, where.processOwner)
        if (where.signal?.aborted) { stop(); return }
        if (gated) child.stdin!.end('start\n')
        where.onStarted?.()
      } catch (error) {
        stopped = `It did not start: ${error instanceof Error ? error.message : String(error)}`
        stopGroup(child)
      }
    })
    child.stdout?.on('data', keep)
    child.stderr?.on('data', keep)
    let reported = false
    let ended = 0
    if (gated) {
      const endStream = (): void => { ended += 1; if (reported && ended === 2) stopGroup(child) }
      child.stdout?.on('end', endStream)
      child.stderr?.on('end', endStream)
      let status = ''
      const statusPipe = child.stdio[3] as Readable | null
      statusPipe?.on('data', (chunk: Buffer) => {
        status += chunk.toString('utf8')
        if (reported || !status.includes('\n')) return
        reported = true
        shellExit = Number(status.trim())
        if (ended === 2) stopGroup(child)
        else {
          afterExit = setTimeout(() => stopGroup(child), AFTER_EXIT_MS)
          afterExit.unref?.()
        }
      })
    }
    child.on('error', (error) => finish(null, `It did not start: ${error.message}`))
    child.on('exit', (code, killedBy) => {
      if (!reported) shellExit = killedBy ? null : code
      // The streams close after the shell exits; a child still holding them is
      // ended after the grace period, then the result waits until the group is gone.
      if (!gated && stopped === null) {
        afterExit = setTimeout(() => stopGroup(child), AFTER_EXIT_MS)
        afterExit.unref?.()
      }
    })
    child.on('close', finishWhenGroupIsGone)
  })
