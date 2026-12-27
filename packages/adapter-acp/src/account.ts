import { execFile, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'

import type { AccountStatus, AgentEvent, LoginStart, RuntimeId } from '@harnessdesk/protocol'
import { managerEnvironment } from '@harnessdesk/protocol'

/**
 * Identity for ACP agents, from the agent's own CLI.
 *
 * ACP declares how to *authenticate* but never whether you already are — the
 * protocol has no account query. The CLIs behind the agents do: `claude auth
 * status` answers in JSON, `cursor-agent status` in a sentence, and both ship
 * `login`/`logout`. The registry entry names those commands and this class
 * turns them into the same account surface Codex uses, so the renderer keeps
 * zero vendor knowledge.
 *
 * Trust: `agents.json` already names the agent executable the host runs, so
 * these commands are not an escalation of what the registry can do. They are
 * executed with `execFile`/`spawn` — never a shell.
 *
 * A login command is expected to print a URL (its browser flow) and exit 0
 * once the flow completes; that maps exactly onto the `browser` LoginStart.
 * The exit settles the flow as an `account/loginCompleted` event, which is
 * how the shell hears about it — possibly long after the dialog closed.
 *
 * Some commands also offer a way back for a browser that cannot reach them:
 * the page shows a code, and the command waits on its input for it to be
 * pasted. A command run in the background has nobody at its input, so the
 * sign-in hung. A login spec that declares the prompt it prints
 * (`pasteCode`) gets a pipe for its input instead, and `submitCode` writes
 * the code the person pastes into the desk. The code is a secret: it is
 * never logged, and never repeated in anything this class reports.
 */

export interface AcpCommandSpec {
  readonly command: string
  readonly args?: readonly string[]
  readonly env?: Readonly<Record<string, string>>
}

/** A sign-in command, and what it prints when it wants a code pasted into it. */
export interface AcpLoginSpec extends AcpCommandSpec {
  /** Print a verification URL and a one-time code for the browser. */
  readonly deviceCode?: boolean
  /**
   * The words the command prints when it waits on its input for a code the
   * browser page shows — matched literally, as the command prints them
   * (`claude auth login`: "Paste code here if prompted"). Declared, the
   * command's input is a pipe the desk writes the code to; absent, it is
   * closed, as it always was.
   */
  readonly pasteCode?: string
  /**
   * The words the command prints when it refuses a pasted code and goes on
   * reading for another — matched literally, and only after a paste. A
   * command that says nothing of the sort and simply waits would leave the
   * person told to wait for an answer already given, so the desk hears it
   * and asks again (`account/loginAwaitsCode` with `refused`).
   */
  readonly pasteCodeRejected?: string
  /**
   * The printed page can be opened on another device and the command still
   * finishes, because it waits on its vendor rather than on a callback to its
   * own machine. Said by whoever declares the command, from the vendor's own
   * documentation; a command that takes a pasted code says it by that.
   */
  readonly anyDevice?: boolean
}

export interface AcpAccountCommands {
  /** Prints who is signed in: JSON (`loggedIn`, `email`) or `Logged in as …`. */
  readonly status?: AcpCommandSpec
  /** Alternate JSON account query when the first verb is unavailable or inconclusive. */
  readonly statusFallback?: AcpCommandSpec
  /** Starts the browser sign-in; prints its URL; exits 0 when signed in. */
  readonly login?: AcpLoginSpec
  readonly logout?: AcpCommandSpec
}

export const cliSignInMethods = (login: AcpLoginSpec | undefined): AccountStatus['signInMethods'] =>
  !login ? [] : login.deviceCode
    ? [{ id: 'cli-device', label: 'Sign in with a device code', flow: 'deviceCode' }]
    : [{ id: 'cli-browser', label: 'Sign in in your browser', flow: 'browser', ...(login.anyDevice || login.pasteCode?.trim() ? { anyDevice: true } : {}) }]

/** A machine-readable account query is allowed to answer "unknown". Never infer a plan from the provider. */
const jsonAccount = (output: string): AccountStatus['accounts'][number] | null | undefined => {
  let value: unknown
  try { value = JSON.parse(output) } catch { return undefined }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const record = value as Record<string, unknown>
  const signed = record['loggedIn'] ?? record['logged_in'] ?? record['authenticated'] ?? record['isAuthenticated']
  if (signed === false) return null
  // Grok Build's whoami and status both put the signed-in identity in userInfo.
  const identity = record['account'] ?? record['user'] ?? (record['isAuthenticated'] === true ? record['userInfo'] : undefined)
  const fields = identity && typeof identity === 'object' && !Array.isArray(identity)
    ? identity as Record<string, unknown> : record
  const email = fields['email']
  if (signed !== true && (typeof email !== 'string' || !email.trim())) return undefined
  return fromRecord({ ...record, ...fields, loggedIn: true })
}

const URL_PATTERN = /https?:\/\/[^\s"'<>]+/
/** How long the login command gets to print its URL before that is an answer. */
const URL_TIMEOUT_MS = 30_000
/** How long a URL at the very end of what a command has printed waits for more of itself. */
const URL_SETTLE_MS = 250
/** How long a sign-in command gets to leave after SIGTERM before it is killed outright. */
const KILL_GRACE_MS = 3_000
/** Longer than any sign-in code; a paste this long is something else on the clipboard. */
const CODE_LIMIT = 4_096
/** The shortest part of a pasted code struck out on its own when a command repeats it. */
const CODE_PART_MIN = 6
/** What a pasted code is replaced with, should a command repeat it in what it says. */
const CODE_REDACTED = '[code]'
/** Anything short of a whole single line: a line break would hand the command a second answer. */
const CONTROL = /[\u0000-\u001f\u007f]/

export class CliAccount {
  readonly #logins = new Map<string, ChildProcess>()
  /** How each flow still in flight is ended by `cancel()`, before its child is killed. */
  readonly #cancels = new Map<string, () => void>()
  /** Where a pasted code goes, for each flow in flight whose command declared it takes one. */
  readonly #codeSinks = new Map<string, (code: string) => Promise<void>>()

  constructor(
    /** The commands, or how to read them as they run now (the row's environment and chosen copy, #1761). */
    private readonly commandsNow: AcpAccountCommands | (() => AcpAccountCommands),
    private readonly runtime: RuntimeId,
    private readonly emit: (event: AgentEvent) => void,
    private readonly log?: (message: string, details?: unknown) => void,
    /**
     * @internal Seams for tests only. The ways a flow can end that a real CLI
     * cannot stage on demand — an `'error'` after its URL, two events in one
     * tick, a URL that never comes — are driven through a child the test
     * controls, with a timeout the test does not wait thirty seconds for.
     */
    private readonly seams: {
      readonly spawn?: typeof spawn
      readonly urlTimeoutMs?: number
      readonly urlSettleMs?: number
      readonly killGraceMs?: number
    } = {},
    private readonly baseEnv: () => NodeJS.ProcessEnv = () => managerEnvironment(process.env),
  ) {}

  get #commands(): AcpAccountCommands {
    return typeof this.commandsNow === 'function' ? this.commandsNow() : this.commandsNow
  }

  async status(): Promise<AccountStatus> {
    const commands = this.#commands
    const methods = cliSignInMethods(commands.login)
    // Some CLIs expose authentication only through their interactive prompt.
    // They can still drive login/logout, but probing status would start that
    // prompt and potentially block waiting for a browser flow.
    if (!commands.status) return { accounts: [], signInMethods: methods }
    if (commands.statusFallback) {
      let unnamed: AccountStatus['accounts'][number] | undefined
      for (const query of [commands.status, commands.statusFallback]) {
        try {
          const account = jsonAccount(await this.#run(query, out => jsonAccount(out) === null))
          if (account === null) return { accounts: [], signInMethods: methods }
          if (account?.email) return { accounts: [account], signInMethods: methods }
          unnamed ??= account
        } catch {
          // An older build can lack either verb. CLI output may contain credential details.
        }
      }
      if (unnamed) return { accounts: [unnamed], signInMethods: methods }
      return { accounts: [], signInMethods: methods, unchecked: true }
    }
    let said = ''
    // `claude auth status` exits 1 when nobody is signed in and prints a record
    // that says so; `cursor-agent status` exits 0 and prints `Not logged in`
    // (both measured with an empty HOME, review, round fifteen).
    try { said = await this.#run(commands.status, saysSignedOut) }
    catch (error) { this.log?.('account status probe failed', { error: String(error) }) }
    // A status probe that fails lists nobody, with the reason logged, and is
    // not a broken settings page. It is no proof that nobody is signed in.
    const account = parseStatus(said)
    return { accounts: account ? [account] : [], signInMethods: methods, ...(account || saysSignedOut(said) ? {} : { unasked: true }) }
  }

  async login(onStarted?: (loginId: string) => void, spec = this.#commands.login): Promise<LoginStart> {
    if (!spec) throw new Error('This agent declares no sign-in command.')
    const loginId = randomUUID()
    onStarted?.(loginId)
    const prompt = spec.pasteCode?.trim() ? spec.pasteCode : null
    const rejection = prompt !== null && spec.pasteCodeRejected?.trim() ? spec.pasteCodeRejected : null
    const child = (this.seams.spawn ?? spawn)(spec.command, [...(spec.args ?? [])], {
      // An input only where there is something to write to it: a command
      // that reads it and was never told to has always found it closed.
      stdio: [prompt ? 'pipe' : 'ignore', 'pipe', 'pipe'],
      env: { ...this.baseEnv(), ...spec.env },
    })
    this.#logins.set(loginId, child)
    /* A write to a command that has already left fails on the pipe, and an
       `'error'` with no listener takes the host down. How the command ended
       is its exit's to report. */
    child.stdin?.on('error', () => {})
    /* The codes handed to this flow, kept only to be struck out of whatever
       the command says afterwards — a command that repeats a rejected code
       in its error would otherwise put it in the error the desk shows and
       logs. They go with the flow. */
    const submitted = new Set<string>()
    const forget = (): void => {
      this.#logins.delete(loginId)
      this.#cancels.delete(loginId)
      this.#codeSinks.delete(loginId)
      submitted.clear()
      child.stdin?.destroy()
    }
    const clean = (text: string): string => {
      let out = text
      // Longest first, so a whole code is struck as one before its halves are.
      for (const code of [...submitted].sort((a, b) => b.length - a.length)) out = out.split(code).join(CODE_REDACTED)
      // A refusal it read on from was answered by asking again; it is not how the flow ended.
      if (rejection !== null) out = out.split(rejection).join('\n')
      // The prompt is what the command asks, not what went wrong.
      return prompt ? out.replace(new RegExp(`${escapeRegExp(prompt)}[\\s>:]*`, 'g'), '\n') : out
    }

    /* A command that cannot be started — not installed, not on PATH, not
       executable — is reported by `spawn` as an `'error'` event, not as an
       exit. With no listener Node throws it, and an unhandled `'error'` takes
       the whole host process down, and every conversation on the desk with
       it. A missing sign-in binary is the ordinary state of an agent that is
       not installed yet, so it has to be a sentence rather than a crash.
       Node may or may not emit `'exit'` after an error, so the race below
       learns about it from here rather than waiting out its timeout. */
    /* One ending per flow, whichever way it ends: an error, an exit, or no
       URL in time. Before the URL is handed out nobody holds the flow's id, so
       the ending is `login()`'s to report, by rejecting, and `ending` keeps it
       for the one case the race below cannot see. After, it is the completion
       event the caller is waiting for. Every handler claims `settled` *first*:
       an `'exit'` can be queued in the same tick behind an error, and its
       handler runs before `login()`'s race hands back control. */
    let handedOut = false
    let settled = false
    let ending: string | null = null
    /* `on`, not `once`: an error that comes after the first — a kill that
       fails, a pipe that breaks in teardown — finding no listener left is
       thrown, and takes the host down with it (review, round five). The
       promise settles on the first; the listener stays for the rest. */
    /* A cancel ends the flow itself, at once, rather than leaving it to the
       exit: a child that ignores SIGTERM would never report it (review,
       round seven). Before the hand-out nobody holds the id to cancel with. */
    this.#cancels.set(loginId, () => {
      if (settled) return
      settled = true
      forget()
      if (handedOut) {
        this.emit({ type: 'account/loginCompleted', runtime: this.runtime, loginId, success: false, error: 'Sign-in was cancelled.' })
      }
    })
    const failed = new Promise<Error>((resolve) => child.on('error', resolve))
    void failed.then((error) => {
      if (settled) return
      settled = true
      forget()
      const said = `The sign-in command stopped: ${error.message}`
      if (!handedOut) {
        ending = said
        return
      }
      this.emit({ type: 'account/loginCompleted', runtime: this.runtime, loginId, success: false, error: said })
    })

    let url: string | null = null
    let deviceText = ''
    let deviceCode: string | undefined
    let resolveUrl: ((url: string) => void) | null = null
    const sawUrl = new Promise<string>((resolve) => {
      resolveUrl = resolve
    })
    const tail: string[] = []
    /* The URL is read from what the command has printed so far, not from each
       read on its own: a pipe can split a URL between two reads, and the first
       half was handed out (#178). A URL is whole once something that cannot be
       part of one follows it. One at the very end of what has arrived waits a
       moment for the rest, and is taken if nothing comes: a command may print
       its URL with no line break and wait. */
    let heard = ''
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    /* Whether the command has asked for a code yet, read the way the URL is:
       from what it has printed so far, since a pipe can split the prompt
       between two reads. */
    let asked = false
    let listened = ''
    const listen = (text: string): void => {
      if (prompt === null || asked) return
      listened += text
      if (!listened.includes(prompt)) {
        // Only the end can still become the prompt.
        listened = listened.slice(listened.length - (prompt.length - 1))
        return
      }
      asked = true
      listened = ''
      // Before the hand-out the start says so itself; after it, this does.
      if (handedOut && !settled) this.emit({ type: 'account/loginAwaitsCode', runtime: this.runtime, loginId })
    }
    /* After a paste, whether the command refused it and went on reading.
       Only its own words for that count, and only once per paste: the flow
       is still pending, so a refusal is not an ending but a second ask. What
       it said is not passed on — the person is told in the desk's words,
       and the command's cannot carry the code if they are never sent. */
    let answering = false
    let judged = ''
    const judge = (text: string): void => {
      if (rejection === null || !answering) return
      judged += text
      if (!judged.includes(rejection)) {
        judged = judged.slice(judged.length - (rejection.length - 1))
        return
      }
      answering = false
      judged = ''
      if (!settled) this.emit({ type: 'account/loginAwaitsCode', runtime: this.runtime, loginId, refused: true })
    }
    if (prompt !== null) {
      this.#codeSinks.set(loginId, (code) => {
        if (settled) return Promise.reject(new Error(NOT_WAITING))
        if (!asked) return Promise.reject(new Error('The sign-in has not asked for a code.'))
        submitted.add(code)
        /* And each part a command may repeat on its own: one that splits the
           line (`code#state`) and names only a half would put that half in
           its error. Parts too short to be a secret stay, or striking them
           would strike ordinary words. */
        for (const part of code.split('#')) if (part.length >= CODE_PART_MIN) submitted.add(part)
        answering = true
        judged = ''
        return new Promise<void>((resolve, reject) => {
          child.stdin!.write(`${code}\n`, (error) => {
            if (error) reject(new Error('The sign-in command stopped reading before the code reached it.'))
            else resolve()
          })
        })
      })
    }
    const take = (found: string): void => {
      if (url !== null || settled || (spec.deviceCode && !deviceCode)) return
      url = found
      resolveUrl?.(url)
    }
    const scan = (chunk: Buffer): void => {
      const text = chunk.toString()
      listen(text)
      judge(text)
      tail.push(text)
      if (tail.length > 40) tail.shift()
      if (url !== null) return
      let codeEndsChunk = false
      if (spec.deviceCode) {
        deviceText = (deviceText + text).slice(-16_384)
        // Read both fields across pipe chunks, in either order. Do not publish a partial code.
        const code = /\bcode\s*[:=]\s*([a-z0-9]{3,8}-[a-z0-9]{3,8}|[a-z0-9]{6,12})(?=\s|$)|^\s*([a-z0-9]{3,8}-[a-z0-9]{3,8})(?=\s|$)/im.exec(deviceText)
        deviceCode = code?.[1] ?? code?.[2]
        codeEndsChunk = code !== null && code.index + code[0].length === deviceText.length
        heard = deviceText
      } else heard += text
      const match = URL_PATTERN.exec(heard)
      if (!match) {
        // Only the end can still become a URL, a scheme cut after `https:/`.
        heard = heard.slice(-8)
        return
      }
      clearTimeout(settleTimer)
      const found = match[0]
      if (!codeEndsChunk && match.index + found.length < heard.length) {
        take(found)
        return
      }
      settleTimer = setTimeout(() => take(found), this.seams.urlSettleMs ?? URL_SETTLE_MS)
      settleTimer.unref()
    }
    child.stdout!.on('data', scan)
    child.stderr!.on('data', scan)

    const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
      child.once('exit', (code, signal) => resolve({ code, signal })),
    )
    void exited.then(({ code, signal }) => {
      if (settled) {
        /* A flow that already ended, cancelled or failed, whose command went
           on to sign in: the account changed although nobody is waiting on
           the flow, and the desk should look again (review, round eleven). */
        if (code === 0) this.emit({ type: 'account/changed', runtime: this.runtime })
        return
      }
      settled = true
      /* Its last words, but not the prompt it printed its URL in: after the
         hand-out the tail always holds that line, and a flow killed by a
         signal reported "Open https://… to sign in" as its error (review,
         round seven). Everything up to the URL is the prompt: one over two
         lines left its first line as the error (round eleven). Read before
         the flow is forgotten, which forgets the codes they are cleaned of. */
      const said = code === 0 ? null : (!spec.deviceCode && lastWords(tail, url, clean)) || stoppedBy(code, signal)
      forget()
      if (handedOut) {
        this.emit({
          type: 'account/loginCompleted',
          runtime: this.runtime,
          loginId,
          success: code === 0,
          ...(said ? { error: said } : {}),
        })
      } else {
        /* An exit before the URL was handed out — "already signed in", or no
           URL printed — is `login()`'s to report. It used to be reported here
           as well, as a completion for an id nobody held: two endings for one
           flow. */
        ending = said ?? ((!spec.deviceCode && lastWords(tail, url, clean)) || 'The sign-in command finished before its URL could be opened.')
      }
      // Signed in or not, the account may have changed under the desk.
      if (code === 0) this.emit({ type: 'account/changed', runtime: this.runtime })
    })

    let urlTimer: ReturnType<typeof setTimeout> | undefined
    const outcome = await Promise.race([
      sawUrl.then((found) => ({ kind: 'url' as const, found })),
      exited.then(({ code, signal }) => ({ kind: 'exit' as const, code, signal })),
      failed.then((error) => ({ kind: 'error' as const, error })),
      new Promise<{ kind: 'timeout' }>((resolve) => {
        urlTimer = setTimeout(() => resolve({ kind: 'timeout' }), this.seams.urlTimeoutMs ?? URL_TIMEOUT_MS)
        urlTimer.unref()
      }),
    ])
    // Over, whichever way it went: a flow that has ended keeps no timer (review, round six).
    clearTimeout(urlTimer)
    clearTimeout(settleTimer)
    if (outcome.kind === 'url') {
      /* The URL won the race, but the flow can have ended in the same tick:
         an error or an exit emitted with it, whose handler ran before this
         line. Handing out its id would name a finished flow whose ending
         nobody will report, so the ending is reported here instead. A real
         child's events arrive in separate turns and cannot do this; a flow's
         state should not rest on that. Review asked. */
      if (settled) throw new Error(ending ?? 'The sign-in command stopped before its URL could be opened.')
      handedOut = true
      if (spec.deviceCode && deviceCode) return { type: 'deviceCode', loginId, url: outcome.found, code: deviceCode }
      return { type: 'browser', loginId, url: outcome.found, ...(asked ? { pasteCode: true } : {}) }
    }
    forget()
    if (outcome.kind === 'error') {
      // A command that is not there is the common case — the agent's CLI was
      // never installed, or lives outside the PATH agents are started with —
      // and `spawn devin ENOENT` says it only to someone who reads errno.
      if ((outcome.error as NodeJS.ErrnoException).code === 'ENOENT') {
        throw new Error(
          `The sign-in command "${spec.command}" was not found. Install it, or put it on the PATH HarnessDesk starts agents with.`,
        )
      }
      throw new Error(`The sign-in command "${spec.command}" could not start: ${outcome.error.message}`)
    }
    // The exit this causes finds the flow never handed out, and reports nothing.
    if (outcome.kind === 'timeout') this.#stop(child)
    /* A command that ended before printing a URL, having said nothing, says
       how it ended: an exit with code 1 is not "printed no URL" (review,
       round ten). That sentence is for the one ending it is true of, the
       timeout. */
    if (spec.deviceCode) throw new Error('The agent did not provide a verification URL and device code.')
    if (outcome.kind === 'exit') {
      throw new Error(
        outcome.code === 0
          ? lastWords(tail, null, clean) || 'Already signed in.'
          : lastWords(tail, null, clean) || stoppedBy(outcome.code, outcome.signal),
      )
    }
    throw new Error(lastWords(tail, null, clean) || 'The sign-in command printed no URL to open.')
  }

  /**
   * Writes the code a person pasted to the sign-in command that asked for it,
   * as one line. Resolves once it is written; whether it was right is the
   * command's to say, by how it exits. Every refusal is a sentence about the
   * code, never the code.
   */
  async submitCode(loginId: string, code: string): Promise<void> {
    const sink = this.#codeSinks.get(loginId)
    if (!sink) throw new Error(NOT_WAITING)
    const line = code.trim()
    if (line === '') throw new Error('Paste the code the browser page shows.')
    if (CONTROL.test(line)) throw new Error('A sign-in code is a single line of text.')
    if (line.length > CODE_LIMIT) throw new Error('That is too long to be a sign-in code.')
    await sink(line)
  }

  async cancel(loginId: string): Promise<void> {
    // Unknown ids are not an error — the flow may have settled already.
    const child = this.#logins.get(loginId)
    this.#cancels.get(loginId)?.()
    if (child) this.#stop(child)
    this.#logins.delete(loginId)
  }

  /**
   * SIGTERM, then SIGKILL when the child is still there after a grace. A cancel
   * ended the flow at once, but a child that ignores SIGTERM lingered until the
   * host exited (#178).
   */
  #stop(child: ChildProcess): void {
    child.kill('SIGTERM')
    const timer = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    }, this.seams.killGraceMs ?? KILL_GRACE_MS)
    timer.unref()
    child.once('exit', () => clearTimeout(timer))
  }

  async logout(spec = this.#commands.logout): Promise<void> {
    if (!spec) throw new Error('This agent declares no sign-out command.')
    await this.#run(spec)
    this.emit({ type: 'account/changed', runtime: this.runtime })
  }

  /** What the command printed. One that fails rejects, unless what it printed is an `answer` all the same. */
  #run(spec: AcpCommandSpec, answer?: (stdout: string) => boolean): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(
        spec.command,
        [...(spec.args ?? [])],
        { timeout: 20_000, env: { ...this.baseEnv(), ...spec.env } },
        (error, stdout, stderr) => {
          if (error && !answer?.(stdout)) {
            reject(new Error(stderr.trim().split('\n').slice(-2).join(' · ') || error.message))
          } else resolve(stdout)
        },
      )
    })
  }
}

/**
 * The first whole JSON object in `text`, from `from` — braces counted, and
 * ignored inside strings — or null when it never closes.
 *
 * `JSON.parse(text.slice(start))` needed the object to be the last thing a
 * CLI printed. One that answered `{"loggedIn":true,…}` and then `Session
 * active.` made the parse throw; the catch fell through to the sentence form,
 * the sentence form found nothing, and a signed-in account was reported as
 * signed out. Strings are tracked because an email or a plan name may contain
 * a brace, and counting that one would end the object in the wrong place.
 */
const firstBalanced = (text: string, from: number): string | null => {
  // An array is closed by its bracket as an object is by its brace (review, round twelve).
  const open = text[from] === '[' ? '[' : '{'
  const close = open === '[' ? ']' : '}'
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = from; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') inString = true
    else if (ch === open) depth += 1
    else if (ch === close) {
      depth -= 1
      if (depth === 0) return text.slice(from, i + 1)
    }
  }
  return null
}

/**
 * The first object in `text` that parses as JSON **and says something about
 * sign-in** — `loggedIn`, `logged_in` or `email`.
 *
 * Not simply the first brace. A CLI can print `info {cache}` before its
 * status, or log in NDJSON, and anchoring on the first `{` read that preface:
 * it failed to parse, or parsed and said nothing, and a signed-in account was
 * reported as signed out — the very outcome #39 was about, one line earlier
 * in the output. Found in review. Each opening brace is tried in turn; a run
 * that closes but is not JSON, or is JSON about something else, is passed
 * over rather than ending the search.
 */
/** A brace that opens a JSON record: the brace, then its first key. */
const RECORD_OPENING = /\{\s*"/y
/**
 * A bracket that opens data: an array whose first element is a whole string,
 * number, `true`, `false` or `null` followed by the next element or the end,
 * or a record or an array. A two-character peek let `[1, {…}` through as prose
 * and took `["--json" for machine output` for data (review, round fourteen);
 * `[1/3]` and `[INFO]` still open prose.
 *
 * A bracket that closes is data only when its first record or array is whole
 * and followed by the next element or the end: taken from its opening alone,
 * `[{…} current account]` was cut as data with the status inside it (review,
 * round fifteen). One that never closes is data from the opening, because an
 * array of records cut short, `[{"loggedIn":true,…}`, is exactly that (round
 * thirteen). Told from so little, it is a trade: a bracket in prose that
 * never closes and whose first element looks whole, `Tags: [1, 2`, holds
 * everything after it (round fifteen; the tests record the shapes).
 */
const SCALAR_FIRST =
  /\[\s*(?:"(?:[^"\\\r\n]|\\.)*"|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null)\s*[,\]]/y
const NESTED_FIRST = /\[\s*(?=\{\s*"|\[)/y
// After a whole element: the next one, with or without a comma as NDJSON has it, or the end.
const AFTER_ELEMENT = /\s*[,\]{[]/y
const opens = (pattern: RegExp, text: string, at: number): boolean => {
  pattern.lastIndex = at
  return pattern.test(text)
}
const opensArray = (text: string, at: number, closes: boolean): boolean => {
  if (opens(SCALAR_FIRST, text, at)) return true
  if (!opens(NESTED_FIRST, text, at)) return false
  if (!closes) return true
  const first = NESTED_FIRST.lastIndex
  const element = firstBalanced(text, first)
  return element !== null && opens(AFTER_ELEMENT, text, first + element.length)
}

const statusRecords = (
  text: string,
): { status: Record<string, unknown> | null; emailOnly: Record<string, unknown> | null; prose: string } => {
  let emailOnly: Record<string, unknown> | null = null
  // Where each object was, so that what is left is the prose a sentence is read from.
  const objects: (readonly [number, number])[] = []
  let end = text.length
  /* Objects at the top level only: after a whole object the search goes on
     from its end, not from the brace after its start, so no object nested in
     another is ever a candidate (round two). A JSON array is data and not a
     status: it is cut from the prose whole, and no object inside it is a
     candidate either, where one was taken for the status (review, round
     twelve). */
  const OPENING = /[{[]/g
  const next = (from: number): number => {
    OPENING.lastIndex = from
    return OPENING.exec(text)?.index ?? -1
  }
  /* A brace or bracket in prose is passed over and the scan goes on inside
     it, so each one is read to its end, or to the end of the text when it
     never closes: unclosed or nested, the output was read over and over, the
     square of its length (review, rounds twelve and thirteen). What the scan
     reads again is counted, and past 64 readings of the whole text the rest
     isn't read, as after data cut short: a sentence there can't be told from
     one inside a record the scan never reached, and read as prose, a log
     line's `"msg":"logged in as warmup"` named an account (review, round
     thirteen). The bound is on reading, not on openings: one that never
     closes costs what is left of the text after it. Where the output
     begins, 122 of them are read past and 123 are not; after 50 kB of prose
     a thousand are read past and two thousand are not (measured, review,
     rounds fourteen and fifteen). */
  const budget = 64 * text.length
  let reread = 0
  for (let at = next(0); at !== -1; ) {
    const start = at
    const candidate = firstBalanced(text, at)
    // A record's opening, a brace and then a key, or an array's.
    const data = opens(RECORD_OPENING, text, at) || opensArray(text, at, candidate !== null)
    if (candidate === null) {
      /* Data that never closes holds everything after it, so nothing after it
         is at the top level, and the scan stops. Resuming at the next brace
         walked into it: truncated output such as `{"wrap":{"loggedIn":true,…}`
         read as signed in (review, round four), and so did an array of records
         cut short, `[{"loggedIn":true,…}` (review, round thirteen). A brace in
         a line of prose is only a character: `[INFO] {cache-init` ahead of the
         status took the status down with it (review, round six). */
      if (data) {
        end = at
        break
      }
      reread += text.length - at
      if (reread > budget) {
        end = at
        break
      }
      at = next(at + 1)
      continue
    }
    if (text[start] === '[') {
      /* A JSON array is data, cut from the prose whole, and so is one that
         opens like data and doesn't parse: a trailing comma, or lines of NDJSON
         in brackets, put the records inside back on the list (review, round
         thirteen). A bracket in prose, `[INFO]` or `[1/3]`, is only
         characters, and the scan goes on inside it. */
      let array = data
      if (!array) {
        try {
          array = Array.isArray(JSON.parse(candidate))
        } catch {
          array = false
        }
      }
      if (array) {
        objects.push([start, start + candidate.length])
        at = next(start + candidate.length)
        continue
      }
      reread += candidate.length
      if (reread > budget) {
        end = at
        break
      }
      at = next(start + 1)
      continue
    }
    objects.push([at, at + candidate.length])
    at = next(at + candidate.length)
    let parsed: unknown
    try {
      parsed = JSON.parse(candidate)
    } catch {
      continue
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) continue
    const record = parsed as Record<string, unknown>
    /* A record that says, in a boolean, whether the account is signed in is
       the status. A log line's field that is there with nothing in it
       (`"loggedIn": null`) is not, and must not stand in for the status after
       it (review, round six). One that only names an email may be the status
       of a CLI that answers that way, or a log line that happens to carry one
       (round three), so it is kept as the answer of last resort. */
    if (typeof record['loggedIn'] === 'boolean' || typeof record['logged_in'] === 'boolean') {
      return { status: record, emailOnly, prose: '' }
    }
    if (emailOnly === null && typeof record['email'] === 'string' && record['email'] !== '') emailOnly = record
  }
  /* The text around the objects, and nothing after a record cut short. An
     object is cut out of the sentence it sits in, not made a break in it: a
     break ends a clause, and `Not {cache} logged in as …` read as signed in
     (review, round nine). */
  let prose = ''
  let from = 0
  for (const [start, stop] of objects) {
    prose += `${text.slice(from, start)} `
    from = stop
  }
  return { status: null, emailOnly, prose: prose + text.slice(from, end) }
}

/**
 * A sentence saying nobody is signed in: a negation anywhere in the clause
 * before the verb, or signed out. A negation is `not`, `no longer`, `never`,
 * or a contraction of one, `aren't` or `isn't`, in either apostrophe
 * (review, round eight). A clause ends at a full stop, `!`, `?`, `;`, `:`,
 * a comma, a parenthesis, an en or em dash, a hyphen with a space either
 * side, or a line break of either kind: "Not cached, logged in as …" is two
 * clauses, and a spinner's overwritten frame is a line of its own (review,
 * rounds nine to eleven). A sign-out said to be in the past ("last logged
 * out") or denied right before it ("not yet logged out") is not the state
 * now, where "you were logged out" still is, and so is "the token was not
 * accepted so you were logged out" (rounds nine, eleven, twelve and
 * thirteen). The two halves reach differently on purpose: a negation anywhere
 * in the clause denies a sign-in, which errs toward signed out, and only one
 * right before it denies a sign-out, which would err the other way.
 */
/** A negation: `not`, `no longer`, `never`, or a contraction of one, in either apostrophe. */
const NEGATION = String.raw`(?:\b(?:not|no longer|never)\b|n['’]t\b)`
/** The rest of a clause: anything short of what ends one. */
const IN_CLAUSE = String.raw`(?:(?!\s-\s)[^.!?;:,()–—\r\n])*?`
/**
 * A negation that denies the verb after it: the negation, then at most two of
 * the few words a denial puts between them, as in `not yet`, `haven't ever`
 * or `not been`. Not the whole clause, as for `logged in`: there a negation
 * that reaches too far errs toward signed out, and here it kept an account a
 * sentence said was signed out (review, round thirteen).
 */
// The gaps are spaces and tabs and nothing else: a line break ends a clause here as everywhere, and across one, "Last sync: never" denied the "Logged out." below it (review, round fourteen); a form feed or a vertical tab did the same (round fifteen).
const DENIED = String.raw`${NEGATION}(?:[ \t]+(?:yet|ever|currently|already|actually|really|be|been|being|get|got|gotten|getting)){0,2}[ \t]+`
// The past marker before a sign-out keeps to the same line too: across a break, "Updated last" kept an account the next line signed out (review, round fifteen).
/**
 * Advice rather than a status: a clause that opens with `if`, `unless` or
 * `whether` says what to do in a case, not which case this is. `If not logged
 * in, run login` beside `Logged in as …` read as signed out (#178). Not `when`,
 * which as often tells what happened: "you were logged out when it expired".
 */
const ADVICE = String.raw`(?<!\b(?:if|unless|whether)\b${IN_CLAUSE})`
const SIGNED_OUT = new RegExp(
  `${ADVICE}${NEGATION}${IN_CLAUSE}\\b(?:logged|signed) in\\b` +
    `|${ADVICE}(?<!\\b(?:last|previously|formerly)[ \\t]+)(?<!${DENIED})\\b(?:logged|signed) out\\b`,
  'i',
)

/**
 * The same, where it has to be proof: the negation is right before the verb,
 * or a word of time or `been` apart from it. "Could not determine whether you
 * are logged in" and "Could not get logged in user" deny the asking, not the
 * sign-in, and a phone's sign-in would replace what may be there.
 */
const SIGNED_OUT_PLAINLY = new RegExp(
  `${ADVICE}${NEGATION}(?:[ \\t]+(?:yet|ever|currently|already|actually|really|been)){0,2}[ \\t]+(?:logged|signed) in\\b` +
    `|${ADVICE}(?<!\\b(?:last|previously|formerly)[ \\t]+)(?<!${DENIED})\\b(?:logged|signed) out\\b`,
  'i',
)

/**
 * A sentence saying who is signed in now: not "last", "previously" or "was"
 * signed in. Here the marker may sit across a line break, where the
 * sign-out's may not: a wrapped "You were\nlogged in as …" is one sentence,
 * and missing a sign-in errs toward signed out, the safe way (review, round
 * fifteen).
 */
const SIGNED_IN = /(?<!\b(?:last|previously|formerly|was|were)\s+)\b(?:logged|signed) in as[: ]+(\S+)/i

/** Prose that names anybody, however it is spaced and whatever it says of them. */
const NAMES_SOMEBODY = /@|\b(?:logged|signed)\s+in\s+as\b/i

/** One account from whatever the status command printed, or null for signed out. */
export const parseStatus = (
  stdout: string,
): { kind: string; label: string; email?: string; planType?: string } | null => {
  const text = stdout.trim()
  const { status, emailOnly, prose } = statusRecords(text)
  if (status !== null) return fromRecord(status)
  /* Sentences are read from the prose alone: a JSON log line's text is not the
     CLI saying who is signed in, and `{"msg":"logged in as warmup"}` read as
     the account `warmup"}` (review, round six). A sentence that says who is
     signed in outranks a record that only names an email, which may be a log
     line's (review, round four); and "Not logged in as …" names someone to say
     the opposite (review, round six). */
  /* A sentence saying nobody is signed in is read first, and it wins, over a
     record that only names an email (review, round five) and over a sentence
     naming someone. A negation can sit anywhere before the verb ("not
     currently logged in"), and one line can hold both ("Not signed in. Last
     logged in as …"); guarded word by word, each read as signed in (review,
     round seven). Signed out is the safer mistake: it asks for a sign-in,
     where a wrong signed-in fails every request after it. */
  if (SIGNED_OUT.test(prose)) return null
  // The name without the quotes or punctuation around it: "…; you haven't logged out" named `user@example.com;` (review, round eleven).
  // And without the angle or square brackets round an address, `<user@example.com>` (review, round fourteen). Only the first word is read, so `Name <email>` names Name; neither CLI prints a name before the address (round fifteen).
  const identity = SIGNED_IN.exec(prose)?.[1]?.replace(/^["'`(<[]+|["'`.,;:!?)>\]]+$/g, '') ?? ''
  // One that names nobody is no answer: `Logged in as ""` was an account with no name (review, round seven).
  if (identity !== '') return { kind: 'cli', label: identity, ...(identity.includes('@') ? { email: identity } : {}) }
  return emailOnly !== null ? fromRecord(emailOnly) : null
}

/** Whether a status command said that nobody is signed in, and did not only leave out who is. */
const saysSignedOut = (stdout: string): boolean => {
  if (jsonAccount(stdout) === null) return true
  const { status, prose } = statusRecords(stdout.trim())
  // Prose that names anybody, if only to deny it, does not prove that nobody is signed in: it is the whole answer that has to be plain.
  return status !== null ? fromRecord(status) === null : SIGNED_OUT_PLAINLY.test(prose) && !NAMES_SOMEBODY.test(prose)
}

/** An account from a status record, or null when it says signed out or says nothing. */
const fromRecord = (record: Record<string, unknown>): { kind: string; label: string; email?: string; planType?: string } | null => {
  const loggedIn = record['loggedIn'] ?? record['logged_in']
  if (loggedIn === false) return null
  // An empty email names nobody: `"email": ""` was an account called nothing (review, round ten).
  const email = typeof record['email'] === 'string' ? record['email'].trim() || undefined : undefined
  const plan = record['planType'] ?? record['plan'] ?? record['subscriptionType']
  if (loggedIn === true || email) {
    return {
      kind: 'cli',
      label: email ?? 'Signed in',
      ...(email ? { email } : {}),
      ...(typeof plan === 'string' ? { planType: plan } : {}),
    }
  }
  return null
}

/** Why a code was not taken: the flow ended, or never took one. */
const NOT_WAITING = 'This sign-in is not waiting for a code.'

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** How a sign-in command ended, when it said nothing else: a signal is not a code. */
const stoppedBy = (code: number | null, signal: NodeJS.Signals | null): string =>
  code !== null ? `The sign-in command exited with code ${code}.` : `The sign-in command was stopped${signal ? ` (${signal})` : ''}.`

/**
 * What a sign-in command said last: its last two lines, after the prompt it
 * printed its URL in, when it printed one.
 */
const lastWords = (
  tail: readonly string[],
  url: string | null = null,
  clean: (text: string) => string = (text) => text,
): string => {
  const text = tail.join('')
  const at = url === null ? -1 : text.lastIndexOf(url)
  const after = clean(at === -1 ? text : text.slice(text.indexOf('\n', at) + 1 || text.length))
  return after
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .slice(-2)
    .join(' · ')
}
