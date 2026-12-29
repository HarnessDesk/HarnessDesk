import type { CodexAppServer, CodexProtocol } from '@harnessdesk/codex'
import {
  itemId as makeItemId,
  orderTasks,
  type BackgroundTask,
  type RuntimeTasks,
  type SessionId,
} from '@harnessdesk/protocol'

/**
 * Codex's background terminals as `RuntimeTasks`.
 *
 * Codex splits the answer across two places, and neither half is enough:
 *
 * - **`thread/backgroundTerminals/list`** knows what is *alive*. It reports
 *   the OS pid, the CPU share and the resident size, and it forgets a process
 *   the moment it dies — there is no finished list to read, and no start time
 *   on the ones that are running.
 * - **The item stream** knows the *history*. A shell session begins as a
 *   `commandExecution` item whose `source` is `unifiedExecStartup`, which
 *   carries the command, the working directory, the item id and — because we
 *   watched it arrive — the moment it started. It also says whether that
 *   startup succeeded.
 *
 * So this class watches the items for lifecycle and polls the list for
 * liveness: a remembered session that the list still names is running, one it
 * has dropped has ended, and one the list names that we never saw an item for
 * is a session inherited from before this process attached — a resumed
 * thread — which is shown with what little is known rather than hidden.
 *
 * `thread/backgroundTerminals/clean` is not called from here. Codex's
 * server answers it by terminating every live terminal of the thread, not by
 * reaping finished entries, so it cannot back a clearing of finished work.
 * Forgetting is done here, where it provably touches nothing; Stop uses clean
 * for a conversation's sub-agents, whose shells end with them.
 */

/** Past this, a command is shortened for its title; the plate keeps it whole. */
const LABEL_MAX = 48

/**
 * `raw` is the word as written; `value` is what the shell makes of it, unless
 * `expands` says the shell rewrites it first (a `$`, a glob or a brace).
 */
type Word = { kind: 'word'; raw: string; value: string; start: number; expands: boolean }
type Token = Word | { kind: 'op'; op: string; start: number }

/**
 * Splits a shell line into words and the operators between them, or gives up.
 * It reads quotes, backslashes, line continuations and `;` `&&` `||` `|` `&`
 * even where they touch a word, and returns null for whatever it would have to
 * guess at — an unterminated quote, a command substitution, a subshell, a
 * redirection — so a caller that cannot be sure keeps the line as it was. A
 * `#` comment runs to the end of its line, and the next line is read on.
 */
const shellTokens = (line: string): Token[] | null => {
  const tokens: Token[] = []
  const at: { word: Word | null } = { word: null }
  const open = (i: number) => (at.word ??= { kind: 'word', raw: '', value: '', start: i, expands: false })
  const close = () => { if (at.word) tokens.push(at.word); at.word = null }
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    // Only the shell's own blanks split words: a no-break space is part of one.
    if (ch === ' ' || ch === '\t' || ch === '\n') { close(); if (ch === '\n') tokens.push({ kind: 'op', op: '\n', start: i }); continue }
    if (ch === '\\') {
      if (i + 1 >= line.length) return null
      if (line[i + 1] === '\n') { i++; continue } // a line continuation joins, and is not part of the word
      const w = open(i); w.raw += ch + line[++i]; w.value += line[i]; continue
    }
    if (ch === "'") {
      const end = line.indexOf("'", i + 1)
      if (end < 0) return null
      const w = open(i); w.raw += line.slice(i, end + 1); w.value += line.slice(i + 1, end); i = end; continue
    }
    if (ch === '"') {
      // `raw` keeps the quotes and escapes as written, less any line continuation, which joins.
      const w = open(i); let j = i + 1, raw = '"'
      for (; j < line.length && line[j] !== '"'; j++) {
        const c = line[j]!
        if (c === '`' || (c === '$' && line[j + 1] === '(')) return null
        if (c === '\\' && line[j + 1] === '\n') { j++; continue }
        if (c === '\\' && /["\\$`]/.test(line[j + 1] ?? '')) { raw += c + line[j + 1]; w.value += line[++j]; continue }
        if (c === '$') w.expands = true
        w.value += c; raw += c
      }
      if (j >= line.length) return null
      w.raw += `${raw}"`; i = j; continue
    }
    // A redirection can stand anywhere, even before the program (`2>/dev/null pnpm dev`).
    if (ch === '`' || ch === '(' || ch === ')' || ch === '<' || ch === '>') return null
    if (ch === '$' && line[i + 1] === '(') return null
    if (ch === '#' && !at.word) {
      const eol = line.indexOf('\n', i)
      if (eol < 0) break
      i = eol - 1; continue
    }
    if (ch === ';' || ch === '|' || ch === '&') {
      close()
      const op = (ch === '|' || ch === '&') && line[i + 1] === ch ? ch + line[++i] : ch
      tokens.push({ kind: 'op', op, start: i + 1 - op.length }); continue
    }
    const w = open(i); w.raw += ch; w.value += ch
    if (/[$*?[{]/.test(ch)) w.expands = true
  }
  close()
  return tokens
}

const isWord = (token: Token | undefined, value?: string): token is Word =>
  token?.kind === 'word' && !token.expands && (value === undefined || token.value === value)

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** What a person counts as characters, so a joined emoji at the edge is never split. */
const characters = (text: string) => Array.from(graphemes.segment(text), part => part.segment)

/**
 * A character a title can show, which is to say one the screen gives a width
 * to. `\s` is every ordinary blank — spaces, tabs, the no-break space, the
 * Unicode separators — and the small set it misses is named here: NEL
 * (U+0085), one of the display breaks `oneLine` flattens, which JavaScript's
 * whitespace classes leave in place, so a run of it reads as text unless it is
 * named; and the zero-width marks and the soft hyphen, which draw nothing at
 * all. `⏎` is this app's mark for a break, and stands for text only when
 * something else in the line is text.
 */
const VISIBLE = /[^\s\u0085\u00ad\u200b-\u200d\u2060⏎]/
const hasVisible = (text: string) => VISIBLE.test(text)

/**
 * The same characters as `VISIBLE` refuses, at the ends of a title. A title is
 * text and nothing else, so it does not begin or end with a blank, a break or
 * a mark that draws nothing.
 */
const INVISIBLE_EDGE = /^[\s\u0085\u00ad\u200b-\u200d\u2060⏎]+|[\s\u0085\u00ad\u200b-\u200d\u2060⏎]+$/g
const trimEdges = (text: string) => text.replace(INVISIBLE_EDGE, '')

/** Shell line breaks show as ⏎; other display breaks become spaces after tokenization. */
const oneLine = (text: string) =>
  text
    .replace(/[ \t]*\r?\n[ \t]*/g, ' ⏎ ')
    .replace(/[\r\v\f\u0085\u2028\u2029]/g, ' ')
    // A `\r` the shell keeps inside a word ends that word just before a break,
    // and the space that makes of it would sit beside the one the break is
    // shown with, leaving two; the mark has one either side.
    .replace(/[ \t]*⏎[ \t]*/g, ' ⏎ ')

/**
 * What a task is called when its command shows nothing at all — blank, a run
 * of display breaks, a wrapper whose whole script is one of those. The panel's
 * noun for a `command` task is "Shell", so an unnamed one reads as a shell
 * rather than as an empty row or a bare ellipsis.
 */
const UNNAMED = 'Shell'

/**
 * The line as it came, on one line, its invisible edges taken off, and cut to
 * fit a title.
 *
 * A title is text and nothing else: the blanks at its edges are dropped,
 * because a blank or a mark that draws nothing at the edge of a word is not
 * something a person can see. And a line with nothing visible anywhere in it
 * has no title to give, so it gives `fallback`. Every exit that shows the raw
 * line comes through here — a line the tokenizer gave up on, a program word
 * with nothing in it, a tokenizer that returned nothing — which is what keeps
 * any input, however odd, from leaving a blank or bare-ellipsis title.
 */
const cut = (line: string, fallback = UNNAMED): string => {
  const flat = oneLine(line)
  const chars = characters(flat)
  // A short line is shown whole; a long one is cut to its first characters and
  // the "…" is added after the blankness is judged, so the mark itself is
  // never the only thing a title carries.
  if (chars.length <= LABEL_MAX) {
    const title = trimEdges(flat)
    return hasVisible(title) ? title : fallback
  }
  const shown = trimEdges(chars.slice(0, LABEL_MAX - 1).join(''))
  return hasVisible(shown) ? `${shown}…` : fallback
}

/** The flags that run the script they are given: `-c`, `-lc`, `-ic` and the like. `-n` only checks it. */
const RUNS_SCRIPT = /^-[eilux]*c$/

/**
 * The title a background task is listed under. Codex names a shell session
 * only by its command, and that command usually arrives wrapped —
 * `/bin/zsh -lc "rg -n … /a/long/path"` — so the wrapper was the first thing
 * read, and the plate under the title printed the same line again. The title
 * unwraps the shell, skips a leading `cd …`, and keeps a short command whole;
 * a long one is cut to its program and the first argument that is not a flag.
 *
 * Each step is taken only when the line was read for certain. Otherwise the
 * title is the line as far as it was read, cut to fit: a title may be less
 * helpful than it could be, but never names a command that is not running.
 */
export const taskLabel = (command: string): string => {
  let line = command.trim()
  if (!line) return cut(command)
  let tokens = shellTokens(line)
  if (!tokens) return cut(line)
  const [shell, flag, script] = tokens
  if (tokens.length === 3 && isWord(shell) && /^(ba|z|da|k|fi)?sh$/.test(shell.value.split('/').at(-1)!)
    && isWord(flag) && RUNS_SCRIPT.test(flag.value) && script?.kind === 'word') {
    line = script.value.trim()
    tokens = shellTokens(line)
    if (!line || !tokens) return cut(line || command.trim())
  }
  let from = 0
  for (;;) {
    // A line break before the command, as a comment line leaves; a written `;` there is a syntax error, and is kept.
    if (tokens[from]?.kind === 'op' && (tokens[from] as { op: string }).op === '\n') { from++; continue }
    const [cd, dir, after] = tokens.slice(from, from + 3)
    if (!isWord(cd, 'cd') || !isWord(dir) || dir.value.startsWith('-')) break
    if (after?.kind !== 'op' || !['&&', ';', '\n'].includes(after.op)) break
    // Blank and comment lines may stand between the separator and the command; another `;` may not.
    let next = from + 3
    while (tokens[next]?.kind === 'op' && (tokens[next] as { op: string }).op === '\n') next++
    if (tokens[next]?.kind !== 'word') break
    from = next
  }
  if (from && tokens[from]) line = line.slice(tokens[from]!.start).trim()
  // A short line is the title as the shell reads it: across a line break it is
  // put back together from its words, with each break that ends a command as ⏎.
  const whole = oneLine(line.includes('\n')
    ? tokens.slice(from).map(token => token.kind === 'word' ? token.raw : token.op === '\n' ? '⏎' : token.op).join(' ')
    : line)
  // A line with nothing visible in it (only comments and breaks) is shown as
  // it came, cut; a short one is shown whole, with no blank at its edges.
  if (hasVisible(whole) && characters(whole).length <= LABEL_MAX) return trimEdges(whole)
  const end = tokens.findIndex((token, i) => i >= from && token.kind === 'op')
  const segment = tokens.slice(from, end < 0 ? undefined : end)
  let at = 0
  while (segment[at]?.kind === 'word' && /^[A-Za-z_][A-Za-z0-9_]*=/.test((segment[at] as Word).raw)) at++
  const program = segment[at]
  // A program word that is only blank, or only a display break, names nothing.
  if (!isWord(program) || !hasVisible(program.value)) return cut(line)
  const name = program.value.split('/').at(-1) || program.value
  const argument = segment.slice(at + 1).find((token): token is Word => token.kind === 'word' && !token.value.startsWith('-'))
  const short = oneLine(argument ? `${name} ${argument.raw}` : name)
  // A program whose name is blank, or only a display break, must not come back
  // as a bare "…": the whole command, titled by `cut`, is what is left to show.
  const fallback = cut(oneLine(command).trim())
  if (!hasVisible(short)) return fallback
  return characters(short).length > LABEL_MAX ? cut(short, fallback) : `${trimEdges(short)}…`
}

/** How often the live list is re-read while something is running. */
const POLL_MS = 4_000

/** One shell session, as this adapter has pieced it together. */
interface Remembered {
  readonly processId: string
  label: string
  command: string
  cwd?: string
  itemId?: string
  /** The item the live list names for it, known even when no item was seen to start it. */
  listedItem?: string
  startedAt: number
  endedAt?: number
  /** Set when the item that started it ended badly, or when we killed it. */
  outcome?: 'failed' | 'stopped'
  /** What the startup item printed, as Codex aggregates stdout and stderr. */
  output?: string
  /** False once a poll has come back without it. */
  alive: boolean
  /** True until a poll has had the chance to contradict the item stream. */
  unpolled: boolean
  /**
   * True while the turn that started it is still going. Codex opens every
   * command it runs as a shell session — a `unifiedExecStartup` item with a
   * process id — so a one-line `rg` is one too, and ends a millisecond later.
   * Such a command lives and dies inside its turn and belongs to the
   * transcript; only one still running when its turn ends is a background
   * task. Listing them all made `rg`'s "no match" exit read as "Background
   * tasks — 1 failed" after a one-sentence question (blind test round 26).
   */
  inTurn: boolean
  /**
   * Set when the startup item ended but no poll since has said whether its
   * process is gone. Codex's own schema does not say which of two lifecycles
   * it follows — the item completing when the process exits, or completing
   * at start with the process left running — so an ended item proves nothing
   * until the live list agrees. Hidden from the list until a poll that began
   * after the item ended (`after`) settles it: still listed, it is a running
   * session and the item's exit was its startup's; gone, it finished, and is
   * kept only if it ended outside the turn that started it (`inTurn` false),
   * as failed when its item said so.
   */
  ending?: { after: number; inTurn: boolean; failed: boolean }
  /** The agent sent Ctrl-C to this shell session. */
  interrupted?: boolean
  /** How it exited, when Codex said. */
  exitCode?: number | null
  osPid?: number | null
  cpuPercent?: number | null
  rssKb?: number | null
}

export class CodexTasks implements RuntimeTasks {
  readonly #threads = new Map<string, Map<string, Remembered>>()
  /**
   * When each command item was first seen. A shell session's process id can
   * arrive on a later update than its start, and a task dated from that
   * update ran minutes longer than its row said, beside a transcript card
   * that had the true start.
   */
  readonly #firstSeen = new Map<string, number>()
  /** The last list published per thread, so an unchanged poll stays silent. */
  readonly #published = new Map<string, string>()
  /** The turn each thread is running, and when this process saw it start. */
  readonly #turns = new Map<string, { id: string; at: number }>()
  /** Per thread, the items of the commands a person's Stop ended with their turn. */
  readonly #stopped = new Map<string, Set<string>>()
  /** Counts polls begun, so a poll that started before an item ended cannot settle it. */
  #polls = 0
  #timer: ReturnType<typeof setInterval> | null = null

  constructor(
    private readonly server: CodexAppServer,
    /** Announces a changed list; the host turns it into `session/tasks`. */
    private readonly publish: (thread: SessionId, tasks: readonly BackgroundTask[]) => void,
  ) {}

  async list(session: SessionId): Promise<readonly BackgroundTask[]> {
    await this.#poll(session)
    return this.#view(session)
  }

  /** The names of what outlived its turn here and still runs, by the last look. */
  running(session: string): readonly string[] {
    return this.#view(session as SessionId).filter((task) => task.state === 'running').map((task) => task.label)
  }

  /** Whether anything on any thread, a sub-agent's too, outlived its turn and still runs. */
  get busy(): boolean {
    return [...this.#threads.keys()].some((thread) => this.running(thread).length > 0)
  }

  noteTerminalInput({ threadId, processId, stdin }: CodexProtocol.v2.TerminalInteractionNotification): void {
    const task = this.#threads.get(threadId)?.get(processId)
    if (task?.alive) task.interrupted = stdin === '\x03'
  }

  async stop(session: SessionId, taskId: string): Promise<boolean> {
    const known = this.#threads.get(session)?.get(taskId)
    // Codex answers `terminated: false` for a process it no longer has, which
    // is also what a second window pressing the same button looks like.
    const response = await this.server
      .request('thread/backgroundTerminals/terminate', { threadId: session, processId: taskId })
      .catch(() => ({ terminated: false }))
    if (known && response.terminated) {
      known.outcome = 'stopped'
      known.alive = false
      known.unpolled = false
      known.endedAt = Date.now()
      this.#announce(session)
    } else {
      void this.#poll(session).then(() => this.#announce(session))
    }
    return response.terminated
  }

  /**
   * Forgets what has finished. Running sessions are untouched — this is the
   * panel's "Clear", and Codex is not asked to do anything at all.
   */
  async clear(session: SessionId): Promise<void> {
    const thread = this.#threads.get(session)
    if (!thread) return
    for (const [id, entry] of thread) if (!entry.alive) thread.delete(id)
    this.#announce(session)
  }

  /**
   * A `commandExecution` item started or finished. Only the ones that open a
   * shell session are tasks; an ordinary command lives and dies inside its
   * turn and belongs to the transcript, not to a panel about what outlives it.
   */
  noteItem(thread: string, item: CodexProtocol.v2.ThreadItem, ended: boolean, turnId?: string): void {
    if (item.type !== 'commandExecution') return
    if (!this.#firstSeen.has(item.id)) this.#firstSeen.set(item.id, Date.now())
    const firstSeen = this.#firstSeen.get(item.id)!
    if (ended || item.processId) this.#firstSeen.delete(item.id)
    if (item.source !== 'unifiedExecStartup') return
    if (!item.processId) return
    const sessions = this.#ensure(thread)
    const existing = sessions.get(item.processId)
    if (ended && existing?.ending) return
    const ran = typeof item.durationMs === 'number' ? Date.now() - item.durationMs : Date.now()
    const entry: Remembered = existing ?? {
      processId: item.processId,
      label: taskLabel(item.command),
      command: item.command,
      startedAt: Math.min(firstSeen, ran),
      alive: true,
      unpolled: true,
      // Seen first ended, after a reconnect or resume that missed its start: it
      // belongs to this turn only if one is running and nothing says otherwise.
      inTurn: !ended || !this.#outsideTurn(thread, turnId, item.durationMs),
    }
    entry.label = taskLabel(item.command)
    entry.command = item.command
    entry.cwd = item.cwd
    entry.itemId = item.id
    // The one place Codex hands over what a shell session said: the startup
    // item's aggregated output, as far as it has streamed. Kept whenever it
    // is non-empty, so a later update without it cannot blank the row.
    if (typeof item.aggregatedOutput === 'string' && item.aggregatedOutput.length > 0) {
      entry.output = item.aggregatedOutput
    }
    if (typeof item.exitCode === 'number') entry.exitCode = item.exitCode
    if (ended && entry.alive) {
      // Whether the process is gone is the live list's to say (see `ending`).
      // A failure outside its own turn is listed as soon as that is known.
      entry.ending = { after: this.#polls, inTurn: entry.inTurn, failed: item.status === 'failed' }
      entry.unpolled = true
    }
    sessions.set(item.processId, entry)
    this.#announce(thread as SessionId)
    this.#ensureTimer()
    void this.#poll(thread as SessionId).then(() => this.#announce(thread as SessionId))
  }

  /** A turn began on this thread. */
  noteTurnStarted(thread: string, turnId: string): void {
    this.#turns.set(thread, { id: turnId, at: Date.now() })
  }

  /**
   * Whether an ended item first seen now happened outside the turn running:
   * none is running, Codex named another, or it ran longer than this one has.
   */
  #outsideTurn(thread: string, turnId: string | undefined, durationMs: number | null): boolean {
    const turn = this.#turns.get(thread)
    if (!turn) return true
    if (turnId !== undefined && turnId !== turn.id) return true
    return typeof durationMs === 'number' && Date.now() - durationMs < turn.at
  }

  /**
   * A turn ended. What it started and is still running has outlived it, and
   * is a background task from here on; what it started and is gone was a
   * command of the turn, and is forgotten. `stopped` are the items of the
   * commands still running when the person stopped this turn: Stop ends them.
   */
  noteTurnEnded(thread: string, stopped: readonly string[] = []): void {
    this.#turns.delete(thread)
    if (stopped.length) this.#stopped.set(thread, new Set([...this.#stopped.get(thread) ?? [], ...stopped]))
    const sessions = this.#threads.get(thread)
    if (!sessions) return
    for (const [id, entry] of sessions) {
      if (!entry.inTurn) continue
      // One whose item ended still waits for its poll, which knows it ended inside this turn.
      if (entry.ending || entry.alive || entry.unpolled) entry.inTurn = false
      else sessions.delete(id)
    }
    this.#announce(thread as SessionId)
    this.#ensureTimer()
  }

  /** A thread closed; its shell sessions went with it. */
  forget(thread: string): void {
    this.#threads.delete(thread)
    this.#turns.delete(thread)
    this.#stopped.delete(thread)
    this.#published.delete(thread)
    this.#ensureTimer()
  }

  /** The app-server is gone, and every shell session with it. */
  dispose(): void {
    this.#threads.clear()
    this.#turns.clear()
    this.#stopped.clear()
    this.#published.clear()
    if (this.#timer) clearInterval(this.#timer)
    this.#timer = null
  }

  // ------------------------------------------------------------------ private

  #ensure(thread: string): Map<string, Remembered> {
    const existing = this.#threads.get(thread)
    if (existing) return existing
    const fresh = new Map<string, Remembered>()
    this.#threads.set(thread, fresh)
    return fresh
  }

  /**
   * Re-reads the live set for one thread and folds it into what is
   * remembered. Pagination is followed to the end: a thread with more shell
   * sessions than one page would otherwise have the tail declared dead.
   */
  async #poll(thread: SessionId): Promise<void> {
    const seq = ++this.#polls
    let cursor: string | null | undefined
    const alive = new Map<string, CodexProtocol.v2.ThreadBackgroundTerminal>()
    try {
      do {
        const page = await this.server.request('thread/backgroundTerminals/list', {
          threadId: thread,
          ...(cursor ? { cursor } : {}),
        })
        for (const terminal of page.data) alive.set(terminal.processId, terminal)
        cursor = page.nextCursor
      } while (cursor)
    } catch {
      // A refused or failed poll leaves what is remembered alone: reporting
      // every task as finished because one request failed would be worse than
      // a list that is a few seconds stale.
      return
    }

    const sessions = this.#ensure(thread)
    for (const [processId, terminal] of alive) {
      const entry = sessions.get(processId) ?? {
        processId,
        label: taskLabel(terminal.command),
        command: terminal.command,
        startedAt: Date.now(),
        alive: true,
        unpolled: false,
        inTurn: false,
      }
      entry.alive = true
      entry.unpolled = false
      entry.endedAt = undefined
      // Alive with no turn running on its thread: the turn it was counted into
      // is over even if its end never arrived (a reconnect, a crash), so it is
      // a background task now rather than hidden for good.
      if (entry.inTurn && !this.#turns.has(thread)) entry.inTurn = false
      entry.listedItem = terminal.itemId
      entry.cwd ??= terminal.cwd
      entry.osPid = terminal.osPid
      entry.cpuPercent = terminal.cpuPercent
      entry.rssKb = terminal.rssKb === null || terminal.rssKb === undefined ? null : Number(terminal.rssKb)
      sessions.set(processId, entry)
    }
    for (const entry of sessions.values()) {
      if (alive.has(entry.processId) || !entry.alive) continue
      entry.alive = false
      entry.unpolled = false
      entry.endedAt ??= Date.now()
      entry.osPid = undefined
      entry.cpuPercent = undefined
      entry.rssKb = undefined
    }
    this.#settle(thread, sessions, seq)
    this.#ensureTimer()
  }

  /** Whether the person's Stop ended it. One that finished well as Stop came is finished. */
  #cutByStop(thread: string, entry: Remembered): boolean {
    const item = entry.itemId ?? entry.listedItem
    return item !== undefined && entry.exitCode !== 0 && this.#stopped.get(thread)?.has(item) === true
  }

  /** Decides the ended items a poll begun after them has now answered for. */
  #settle(thread: string, sessions: Map<string, Remembered>, seq: number): void {
    for (const [id, entry] of sessions) {
      const ending = entry.ending
      if (!ending || seq <= ending.after || entry.unpolled) continue
      entry.ending = undefined
      if (entry.alive) {
        // The item ended but the process runs on: what it reported was its
        // startup, not how the session will end.
        entry.exitCode = undefined
        entry.outcome = undefined
        continue
      }
      // Finished. Inside its own turn it was a command of that turn, and the
      // transcript keeps it; outside, it is listed as it ended.
      if (ending.inTurn) { sessions.delete(id); continue }
      if (entry.interrupted && (entry.exitCode === 130 || entry.exitCode === 0)) entry.outcome = 'stopped'
      else if (ending.failed && !this.#cutByStop(thread, entry)) entry.outcome = 'failed'
    }
  }

  #view(thread: SessionId): readonly BackgroundTask[] {
    const sessions = this.#threads.get(thread)
    if (!sessions) return []
    return orderTasks(
      [...sessions.values()].filter((entry) => !entry.inTurn && !entry.ending).map((entry) => {
        const running = entry.alive || entry.unpolled
        return {
          id: entry.processId,
          label: entry.label,
          kind: 'command' as const,
          state: running ? ('running' as const) : (entry.outcome ?? (this.#cutByStop(thread, entry) ? 'stopped' : 'completed')),
          command: entry.command,
          startedAt: entry.startedAt,
          stoppable: running,
          ...(entry.cwd ? { cwd: entry.cwd } : {}),
          ...(entry.itemId ? { itemId: makeItemId(entry.itemId) } : {}),
          ...(entry.endedAt !== undefined && !running ? { endedAt: entry.endedAt } : {}),
          ...(entry.osPid !== undefined ? { osPid: entry.osPid } : {}),
          ...(entry.cpuPercent !== undefined ? { cpuPercent: entry.cpuPercent } : {}),
          ...(entry.rssKb !== undefined ? { rssKb: entry.rssKb } : {}),
          ...(entry.output !== undefined ? { output: entry.output } : {}),
          ...(entry.exitCode !== undefined ? { exitCode: entry.exitCode } : {}),
        }
      }),
    )
  }

  /** Publishes, but only when the list a client would draw actually moved. */
  #announce(thread: SessionId): void {
    const tasks = this.#view(thread)
    // The live figures move on every poll and are not worth a redraw of their
    // own; what a person notices is a task appearing, ending, or being killed.
    const signature = JSON.stringify(
      tasks.map((task) => [task.id, task.state, task.label, task.endedAt ?? 0, task.output?.length ?? 0]),
    )
    if (this.#published.get(thread) === signature) return
    this.#published.set(thread, signature)
    this.publish(thread, tasks)
  }

  /**
   * The poll runs only while something is running, and stops when nothing is.
   * A timer that ticks over an idle app is a timer that shows up in a battery
   * report.
   */
  #ensureTimer(): void {
    const wanted = [...this.#threads.values()].some((sessions) =>
      [...sessions.values()].some((entry) => entry.alive || entry.unpolled),
    )
    if (wanted && !this.#timer) {
      this.#timer = setInterval(() => {
        for (const thread of [...this.#threads.keys()]) {
          void this.#poll(thread as SessionId).then(() => this.#announce(thread as SessionId))
        }
      }, POLL_MS)
      this.#timer.unref?.()
      return
    }
    if (!wanted && this.#timer) {
      clearInterval(this.#timer)
      this.#timer = null
    }
  }
}
