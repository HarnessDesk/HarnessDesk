import { isWalkthroughPrompt, movedFrom, walkthroughChatText, carryOnMarkerLine, cutOffByStop, turnWasStopped, firstAsk, planOf, turnTimeMs, offlineSpans, connectionWaitWords, effectiveItemStatus, turnWorkCounts, stoppedTurnLine, sessionLabel, isLeadMessageSource, LEAD_MESSAGE_PREFIX, leadMessageKey, leadMessageWords, splitContextContent, wrapContext, type LeadChatControl, type PhoneSessionModel, type PhoneSessionPermission, titledAs } from '@harnessdesk/protocol'
import { AGENT_WORD_NOTICE, changeUnsaid, placeUseSaid, QUEUED_SEND_UNCONFIRMED, SERVER_PERMISSION_ENDED, stepWasStopped, transcriptToolTitle, unseenByNumber, withoutUnseen, turnNotes } from '@harnessdesk/protocol'
import { basename, isAbsolute, join, relative, posix, win32 } from 'node:path'
import { createHash } from 'node:crypto'
import type {
  AgentItem, Approval, ApprovalDecision, ApprovalOption, CommandItem, FileChange, PhoneApprovalState, PhoneDiffLine, PhoneDiffHunk, PhoneQueuedReply, PhoneSessionChanges, PhoneWorkFileChange, PhoneWorkQueue, PhoneWorkStep, PhoneWorkThread, PhoneWorkTurn, TurnNoteFacts,
  PhoneQuestionCard, PhoneTeamAsk, PlanStep, Session, SessionQueue, SplitText, ToolCallItem, Turn, UserContent,
} from '@harnessdesk/protocol'
import { JOB_NOTICE_KIND, JOB_NOTICE_SOURCE, jobNoticeDetails } from './job-notices.js'
import { codeLines, withoutLookups } from './phone-code.js'
import { BEFORE_PATH, commandForApproval, commandTitle, endAtBlock, phoneSecretName, powerShellScript, projectPath, scrub, scrubOutput, scrubProjectText, scrubStrict, scrubText, scrubTextStrict, TEXT_LIMIT, unwrapPhoneCommand } from './phone-redact.js'

/**
 * A conversation as a paired phone reads it. Like the rest of what the phone sees it is built field by field and
 * then redacted. Bounded, scrubbed command tails and diff hunks reach the paired phone; absolute paths are
 * rewritten to project paths. What it keeps is what a person would say about the work, which
 * is the point of reading it on a phone: what was asked, what the agent answered, what it did, and what it is
 * waiting to be allowed.
 */

/** Trusted in-process completeness information; never serialized on the phone wire. */
export interface ThreadProjection { readonly omittedSourceTurns: number; readonly truncated: boolean }
const projectionKey = Symbol('phone-thread-projection')
export const threadProjection = (thread: PhoneWorkThread): ThreadProjection | undefined =>
  (thread as PhoneWorkThread & { readonly [projectionKey]?: ThreadProjection })[projectionKey]

export type PhoneApprovalTurn = Extract<PhoneWorkTurn, { type: 'approval' }>
export const TOOL_APPROVAL_TITLE = 'Run this tool?'
// Both remote clients must be able to show the same complete tool request. The browser's `why` field takes 2,000 characters.
const TOOL_APPROVAL_LIMIT = 2_000
// Argument strings are quoted and can contain paths that the prose scrubber treats as URLs or relative text.
const TOOL_LOCAL_PATH = /(?:\bfile:|(?:^|[\s"'=`(])(?:\/|[A-Za-z]:\\|\\\\))/im

/** Domain-tagged UTF-16 preserves distinct code units; uniqueness relies on full SHA-256 collision resistance.
 * Hashing keeps provider IDs out of the phone projection; it is not encryption against guessing an input. */
const phoneRowId = (parts: readonly (string | number)[]): string =>
  `hd1:${createHash('sha256').update(Buffer.from(JSON.stringify(parts), 'utf16le')).digest('base64url')}`

/** Phone IDs are aliases only: the host matches them against its own pending approvals. */
/** A choice for telling it from the others: a word with anything hidden in it is only a hidden word, unless it is a link, whose host is shown. */
const toldApart = (option: string): string => scrubTextStrict(option, 400).replace(/\S*…\S*/g, word => /^https?:\/\//.test(word) ? word : '…')
// Bind a reply to the precise pending request, including choice order. Raw option ids stay on the desk.
export const questionCard = (ask: Approval, questionOptions = false, waitOver = false): PhoneQuestionCard | null => {
  if (ask.type !== 'userInput' || !ask.questions.length || ask.questions.length > 16 ||
      new Set(ask.questions.map(q => q.id)).size !== ask.questions.length) return null
  const questions = ask.questions.map(q => ({
    prompt: scrubText(q.question, 1000), multiple: q.multiSelect, typed: !!q.text,
    options: q.options.map(o => scrubText([o.label, o.description].filter(Boolean).join(' — '), 400)),
    ...(questionOptions && q.optional ? { optional: true as const } : {}),
  }))
  if (questions.some((q, i) => !q.prompt || (!q.options.length && !q.typed) || q.options.length > 32 ||
      q.options.some(o => !o) || new Set(q.options.map(toldApart)).size !== q.options.length ||
      new Set(ask.questions[i]!.options.map(o => o.id)).size !== q.options.length)) return null
  return { id: phoneRowId(['question', String(ask.id), ask.requestedAt, JSON.stringify(ask.questions)]), questions,
    ...(questionOptions && ask.canDecline && !waitOver ? { canDecline: true } : {}) }
}

/** A question the person was asked, once it was answered or put away: its words and theirs, already cleaned. */
export interface AnsweredQuestion {
  readonly turnId?: string
  /** The tool call it was asked through. One call can ask several, each under an id of its own (`<call>#q2`). */
  readonly itemId?: string
  readonly requestedAt: number
  readonly decidedAt: number
  /** Each question, and what the person chose, as a sentence. */
  readonly asked: readonly { readonly question: string; readonly answer: string }[]
}

const QUESTION_SHOWN = 300, ANSWER_SHOWN = 1_000
/** What a person may be asked to type that is a secret, in more words and languages than a command names one in. */
const TYPED_SECRET = /\b(?:pin|passcode|passkey|passwort|otp|2fa|mfa|one[- ]time|verification|seed phrase|mot de passe|contraseña|senha)\b|\b(?:api|private|access|signing|encryption|recovery|deploy|ssh|licen[cs]e) keys?\b|密[码碼钥鑰]|口令|令牌|[验驗][证證][码碼]|パスワード|비밀번호/i
/** A code somebody was sent or was given, told apart from a program's code by the words around it. */
const TYPED_CODE = new RegExp([
  String.raw`\b(?:enter|paste|input|type in|type the) (?:[\w'-]+ ){0,4}codes?\b`,
  String.raw`\bcodes?\b[^.?!\n]{0,40}\b(?:sent|send|receiv\w*|got|get|texted|e?-?mail\w*|sms|text message|phone|authenticator|expires?)\b`,
  String.raw`\b(?:sent|receiv\w*|texted|e?-?mailed|sms|authenticator|security|confirmation|access|activation|backup|recovery|pairing|device|invit\w*|unlock|door|gate|entry|gift|promo|voucher|sort|zip|postal|(?:\d+|four|six|eight)[- ]digit)\b[^.?!\n]{0,20}\bcodes?\b`,
  String.raw`^\W*(?:(?:what(?:'s|\u2019s| is)|your|the) )*code\W*$`,
  String.raw`(?:校[验驗]|[动動][态態]|激活|邀[请請]|安全)[码碼]|短信[码碼]|(?:認証|確認|暗証|招待)(?:コード|番号)|인증 ?(?:번호|코드)|\bc[oó]digo (?:que|de)\b|\bcode (?:reçu|envoyé|de)|(?:bestätigungs|sicherheits|zugangs)code`,
].join('|'), 'i')
/** Who somebody signs in as, and the numbers of their cards, accounts and papers. */
const TYPED_IDENTITY = new RegExp([
  String.raw`\b(?:user ?(?:name|id)|account (?:number|name|id)|e-?mail address|phone number)s?\b|\bnumbers? (?:of|on) (?:your|my|the|this|that) (?:[\w'-]+ ){0,2}(?:card|account|phone|passport|licen[cs]e)`,
  // Signing in is as often a page of the program: it is the person's own only beside a word for that.
  String.raw`\b(?:your|account)\b[^.?!\n]{0,40}\b(?:log[- ]?in|sign[- ]?in)\b|\b(?:log[- ]?in|sign[- ]?in)\b[^.?!\n]{0,40}\b(?:your|account)\b|[你您][的]?[^。？！?!\n]{0,10}登[录錄入]|登[录錄入](?:名|密)`,
  String.raw`\b(?:credit|debit|bank|payment|gift|id|insurance)[- ]?cards?\b|\bcard(?:holder| number| no\b| details| expiry)|\bcv[vc]2?\b|\biban\b|\brouting number|\bbank account|\bsocial security|\bssn\b|\bpassport|\btax (?:id|number)|\bdriv(?:er['\u2019]?s?|ing) licen[cs]e|\bdate of birth`,
  String.raw`[帐帳账賬][号號户戶]|用[户戶]名|使用者名|[银銀]行卡|信用卡|卡[号號]|身[份分][证證]|ログイン(?:名|ID)|ユーザー名|カード番号|口座番号|아이디|카드 ?번호|계좌 ?번호`,
  String.raw`\bidentifiant|\bnuméro de (?:carte|compte)|\bbenutzername|\bkartennummer|\bkontonummer|\bnúmero de (?:tarjeta|cuenta)|\bnombre de usuario|\bnúmero do cartão|\bnome de usuário`,
].join('|'), 'i')
/** Only a number, however it is grouped: from four digits on it can be a code whatever was asked. */
const ONLY_DIGITS = /^[\s()+-]*\p{Nd}[\p{Nd}\s()+-]*$/u

/** A question whose answer is a number of its own: a port, how many of something, an issue, a line. */
const NUMBER_ASKED = /\b(?:ports?|how (?:many|much|long|often|big|large)|numbers? of|count|limit|maximum|minimum|issues?|tickets?|pull requests?|prs?|lines?)\b|端口|[多几幾]少?[个個行条條次秒天页頁]|[数數]量|(?<![银銀])行[号號]|ポート|いくつ|何[行個件]|포트|몇/i
/** Longer than any such number: a card's or a phone's. */
const NUMBER_DIGITS = 9
const digitsMayBeCode = (typed: string, asked: string): boolean => {
  const digits = ONLY_DIGITS.test(typed) ? typed.match(/\p{Nd}/gu)!.length : 0
  return digits >= 4 && (digits > NUMBER_DIGITS || !NUMBER_ASKED.test(asked))
}

/**
 * What a question's step says of it. The choices are the agent's own words. What the person typed is theirs, and is
 * left out where the question asks for a secret or the words may hold one; an agent's secret field takes no words here
 * at all, and words given to a question that takes none were never handed over, so neither is an answer.
 */
export const answeredQuestion = (ask: Approval, decision: ApprovalDecision, decidedAt: number, hasSecret: (text: string) => boolean): AnsweredQuestion | null => {
  if (ask.type !== 'userInput' || ask.questions.length === 0) return null
  const asked = ask.questions.map(({ id, question, header, options, text }) => {
    const chosen = decision.type !== 'answers' ? [] : (decision.answers[id] ?? []).flatMap(one => options.find(option => option.id === one)?.label ?? [])
    const typed = decision.type === 'answers' && text ? decision.text?.[id]?.trim() : undefined
    const secret = !!typed && ([question, header ?? '', id].some(words => [CREDENTIAL_WORD, TYPED_SECRET, TYPED_CODE, TYPED_IDENTITY].some(one => one.test(words))) || digitsMayBeCode(typed, question) || hasSecret(typed))
    const words = [...chosen, ...typed && !secret ? [typed] : []]
    const answer = [words.length ? `You chose: ${scrubText(words.join(', '), ANSWER_SHOWN)}` : '', secret ? 'What you typed may hold a secret, so it is not shown.' : ''].filter(Boolean).join('\n')
    return { question: scrub(question, QUESTION_SHOWN) || 'A question', answer: answer || 'You gave no answer.' }
  })
  return { ...(ask.turnId !== undefined ? { turnId: String(ask.turnId) } : {}), ...(ask.itemId !== undefined ? { itemId: String(ask.itemId) } : {}), requestedAt: ask.requestedAt, decidedAt, asked }
}

export const phoneApprovalId = (raw: string, occurrence = 0): string => phoneRowId(['approval', raw, occurrence])

/** What a phone calls the turn that runs. It names one turn and says nothing of the agent's own id for it. */
export const phoneTurnId = (raw: string): string => phoneRowId(['running', raw])

/** The most turns of a conversation the phone is sent; the earlier ones stay on the desk. */
const RECENT_TURNS = 40
/** The most steps shown under one "worked for" fold. */
const FOLD_STEPS = 40
const FOLD_COMMAND_LIMIT = 600
const NO_SECRET = (): boolean => false
/** A step's whole command as an approval would show it, or null where it is not shown whole. */
type CommandShown = (command: string, cwd: string) => string | null
const CREDENTIAL_WORD = /pass(?:word|wd|phrase)?|secret|token|api[-_]?key|auth|bearer|credential|cookie|private[-_]?key/i

export interface ThreadContext {
  /** The person's home folder, said as `~` in a command; null where unknown. */
  readonly home: string | null
  /** The agent's presentation name. */
  readonly seat: string
  /** The agent itself: `seat` can be a name the person gave an account. */
  readonly agent?: string
  readonly brand?: string
  /** Whether a piece of text could hold a secret, which then is not shown. */
  readonly hasSecret?: (text: string) => boolean
}

// ------------------------------------------------------------------- approvals

/** What the desk decided a pending approval is, for the phone to show and for `decide` to act on. */
export interface Assessment {
  readonly turn: PhoneApprovalTurn
  /** The approval's own buttons the phone may press, by what each one does. */
  readonly options: { readonly once?: ApprovalOption; readonly session?: ApprovalOption; readonly deny?: ApprovalOption }
  /** False when a person could not read the whole request on a phone, so a phone cannot allow it. */
  readonly readable: boolean
  /**
   * True for a command that is low risk only as a project's own check (`pnpm test`, `cargo build`, `pytest`): it runs
   * the project's scripts rather than reading. The card offers it as before; a notification does not (`lowRiskCommandKind`).
   */
  readonly runsChecks: boolean
  /** Whether a notification, which has room for one line, says as much of it as this card: not where a folder or a new name stands beside. */
  readonly notice: boolean
}

/** Shell syntax that chains, redirects, substitutes or backgrounds: the command is then more than its first word says. */
const SHELL_SYNTAX = /[<>`$&|;\n\r(){}\\!]/
/**
 * Dot-names that hold a credential or run later, as a file or a folder at any depth. Matched whatever their case.
 */
const SENSITIVE_PATH = /(^|[/:=])(\.git|\.env[^/]*|\.ssh|\.aws|\.kube|\.docker|\.gnupg|\.config|\.github|\.husky|\.npmrc|\.netrc|\.pgpass|\.htpasswd)(\/|$)/i
/** Endings of key, certificate and state files. */
const SENSITIVE_ENDING = /\.(?:pem|key|p12|pfx|keystore|jks|tfstate|tfvars)$/i
/** Well-known names of files that hold a key, a password or a token. */
const SENSITIVE_NAME = /^(?:id_.*|kubeconfig|credentials.*|secrets?(?:[._-].*)?|tokens?(?:[._-].*)?|service-account.*\.json|env\..*)$/i
/** Endings of source and prose. A file with one is code or text about a subject, whatever its name starts with. */
const SOURCE_ENDING = /\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|swift|kt|java|c|h|cc|cpp|hpp|m|mm|rb|php|cs|css|scss|less|html|vue|svelte|md|mdx|sql)$/i
/** Whether a path names a file that usually holds a secret: by its ending anywhere, or by its own name. */
const namesSecret = (path: string): boolean => {
  const parts = path.split(/[/:=]/)
  if (parts.some(part => SENSITIVE_ENDING.test(part))) return true
  const name = parts.at(-1) ?? ''
  return SENSITIVE_NAME.test(name) && !SOURCE_ENDING.test(name)
}
/** Characters a shell or a tool expands into more names than the word says. */
const WILDCARD = /[*?[\]]/

/**
 * A command line as the plain commands it runs and each one's words, or null when it is anything the rule below
 * cannot read word for word. Commands may be joined by `;`, `&&`, `||` or one `|`; a word may be quoted. Everything
 * else the shell gives a meaning to (a redirect, a substitution, a variable, a group, a background `&`, an escape, a
 * line break) makes the whole line unreadable here, and so does an unclosed quote or an empty command. Inside single
 * quotes every character is itself; inside double quotes the ones the shell still reads are refused. The words come
 * back without their quotes, as the program receives them.
 */
const plainCommands = (text: string): string[][] | null => {
  const commands: string[][] = []
  let words: string[] = [], word: string | null = null
  const endWord = (): void => { if (word !== null) { words.push(word); word = null } }
  const endCommand = (): boolean => { endWord(); if (words.length === 0) return false; commands.push(words); words = []; return true }
  for (let at = 0; at < text.length; at++) {
    const char = text[at]!
    if (char === '\'' || char === '"') {
      const close = text.indexOf(char, at + 1)
      if (close === -1) return null
      const inside = text.slice(at + 1, close)
      if (/[\n\r]/.test(inside) || (char === '"' && /[$`\\!]/.test(inside))) return null
      word = (word ?? '') + inside
      at = close
    } else if (char === ' ' || char === '\t') endWord()
    else if (char === ';') { if (!endCommand()) return null }
    else if (char === '&' || char === '|') {
      // `&&`, `||` and a single `|` join two commands; a lone `&` backgrounds one.
      const double = text[at + 1] === char
      if (char === '&' && !double) return null
      if (!endCommand()) return null
      if (double) at++
    } else if (SHELL_SYNTAX.test(char)) return null
    else word = (word ?? '') + char
  }
  return endCommand() ? commands : null
}

/**
 * What one word of a command may be. Every word is first held to `staysPut` (inside the project, and nowhere that
 * holds a credential or runs later); the kind then says what else it may contain.
 *  - `path`: a file or folder, named whole: no wildcard, no `=`.
 *  - `names`: a pattern for a tool that only lists names, so a wildcard is allowed.
 *  - `text`: words searched for, which are not a place: anything.
 *  - `name`: a plain identifier (a test, a package, a file type).
 *  - `number`: digits.
 *  - `rev`: a git revision or a path.
 *  - `folder`: a path that is not the project's own top.
 *  - `shown`: a path with no dot-name in it, for a tool that passes over dot-names unless one is named to it.
 */
type Kind = 'path' | 'folder' | 'shown' | 'names' | 'text' | 'name' | 'number' | 'rev' | RegExp

const NAME = /^[A-Za-z0-9_][A-Za-z0-9_.:,@+-]*$/
const REVISION = /^[A-Za-z0-9_][A-Za-z0-9_./^@~:+-]*$|^--$/

/** A word that names nothing outside the project, and nothing that holds a credential or runs later. */
const staysPut = (word: string, cwd: string | null | undefined, place = true): boolean => {
  const bare = word.split('\\').join('/')
  if (SENSITIVE_PATH.test(bare)) return false
  // Words searched for or said are not a place: "token" as what to look for is a word.
  if (place && namesSecret(bare)) return false
  if (bare.startsWith('~') || bare.split('/').includes('..')) return false
  // A place after `name=` is still a place.
  const value = bare.includes('=') ? bare.slice(bare.indexOf('=') + 1) : ''
  if (value.startsWith('~') || (isAbsolute(value) && !insideProject(value, cwd))) return false
  return !isAbsolute(bare) || insideProject(bare, cwd)
}

const fits = (word: string, kind: Kind, cwd: string | null | undefined): boolean => {
  if (!staysPut(word, cwd, kind !== 'text')) return false
  if (kind instanceof RegExp) return kind.test(word)
  switch (kind) {
    case 'text': return true
    case 'names': return !word.includes('=')
    case 'path': return !WILDCARD.test(word) && !word.includes('=') && !word.startsWith('-')
    case 'folder': return fits(word, 'path', cwd) && word.split('/').some(part => part !== '' && part !== '.')
    case 'shown': return fits(word, 'path', cwd) && !word.split('/').some(part => part.startsWith('.') && part !== '.')
    case 'name': return NAME.test(word)
    case 'number': return /^\d+$/.test(word)
    case 'rev': return REVISION.test(word)
  }
}

/** The arguments one program may be given. A word that fits nothing here leaves the command for the closer look. */
interface Usage {
  /** Options that stand alone, by exact name. */
  readonly flags?: readonly string[]
  /** Options that stand alone, by shape: joined short letters, `-20`. */
  readonly shapes?: readonly RegExp[]
  /** Options that take the next word, and what that word may be. */
  readonly valued?: Readonly<Record<string, Kind>>
  /** `--name=value` options, and what the value may be. */
  readonly assigned?: Readonly<Record<string, Kind>>
  /** What a word that is no option may be, by its place among such words; null when none may be given. */
  readonly rest?: (index: number) => Kind | null
}

const follows = (words: readonly string[], usage: Usage, cwd: string | null | undefined): boolean => {
  let place = 0
  for (let at = 0; at < words.length; at++) {
    const word = words[at]!
    if (usage.flags?.includes(word) || usage.shapes?.some(shape => shape.test(word))) continue
    const valued = usage.valued && Object.hasOwn(usage.valued, word) ? usage.valued[word] : undefined
    if (valued !== undefined) {
      const value = words[++at]
      if (value === undefined || !fits(value, valued, cwd)) return false
      continue
    }
    const equals = word.indexOf('=')
    const assigned = equals > 0 && usage.assigned && Object.hasOwn(usage.assigned, word.slice(0, equals)) ? usage.assigned[word.slice(0, equals)] : undefined
    if (assigned !== undefined) {
      if (!fits(word.slice(equals + 1), assigned, cwd)) return false
      continue
    }
    const kind = word.startsWith('-') && word !== '--' ? null : usage.rest?.(place++) ?? null
    if (kind === null || !fits(word, kind, cwd)) return false
  }
  return true
}

const paths = (): Kind => 'path'
const COUNT: Usage = { shapes: [/^-\d+$/, /^-[nc]\d+$/, /^-[qv]+$/], valued: { '-n': 'number', '-c': 'number' }, rest: paths }
/** A search: the first word that is no option is what to look for, unless `-e` already said it; the rest are places. */
const search = (words: readonly string[], place: Kind = 'path'): ((index: number) => Kind) => {
  const said = words.includes('-e')
  return index => index === 0 && !said ? 'text' : place
}

/**
 * Which files a search of contents may be narrowed to: files left out (`!…`), or source and text files by their
 * ending, anywhere or under named folders. A pattern that names files to take in also takes in ones the search would
 * otherwise pass over, so nothing wider than a known ending is read here.
 */
const SOURCE_FILES = /^(?:!.+|(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/)*(?:\*\*\/)?\*\.(?:ts|tsx|mts|cts|js|jsx|mjs|cjs|py|go|rs|swift|kt|java|c|h|cc|cpp|hpp|m|mm|rb|php|cs|md|mdx|css|scss|html|vue|svelte|sql|sh|txt))$/

const RG_NAMES: Usage = {
    flags: ['--files', '--hidden', '--no-ignore', '--no-ignore-vcs', '-u', '-uu', '-uuu', '-.'],
    valued: { '-g': 'names', '--glob': 'names', '--iglob': 'names', '--max-depth': 'number', '--maxdepth': 'number', '-d': 'number', '--sort': 'name', '--sortr': 'name', '-t': 'name', '--type': 'name', '-T': 'name', '--type-not': 'name' },
    rest: paths,
}

/** Programs that only read, and how each may be asked to. */
const READERS: Readonly<Record<string, (words: readonly string[]) => Usage>> = {
  ls: () => ({ shapes: [/^-[1AaCcdFfGghiklnopqRrSsTtuUx]+$/], rest: paths }),
  pwd: () => ({ shapes: [/^-[LP]$/] }),
  cat: () => ({ shapes: [/^-[benstuv]+$/], rest: paths }),
  head: () => COUNT,
  tail: () => COUNT,
  wc: () => ({ shapes: [/^-[clmwL]+$/], rest: paths }),
  stat: () => ({ shapes: [/^-[Fnqrsx]+$/], rest: paths }),
  file: () => ({ shapes: [/^-[bhiI]+$/], rest: paths }),
  which: () => ({ shapes: [/^-[as]+$/], rest: () => 'name' }),
  // Ordering what a read printed: nothing that names a file to write, a folder or a program.
  sort: () => ({ shapes: [/^-[bdfghiMnRrsuV]+$/] }),
  tree: () => ({ shapes: [/^-[adfhipsugDFCNqrtv]+$/], flags: ['--dirsfirst', '--noreport', '--gitignore'], valued: { '-L': 'number', '-I': 'names', '-P': 'names' }, rest: paths }),
  // grep reads every file it is pointed at, dot-names included, so it is given its files by name: going through a
  // folder (`-r` and its other spellings) is left for the closer look.
  grep: words => ({
    shapes: [/^-[inHhclLvwxEFoqsI]+$/], flags: ['--color=never', '--color=auto', '--line-number', '--ignore-case', '--count', '--fixed-strings', '--extended-regexp'],
    valued: { '-e': 'text', '-m': 'number', '-A': 'number', '-B': 'number', '-C': 'number' }, rest: search(words),
  }),
  // Listing names (`--files`) may look everywhere in the project; a search of what files hold keeps to what the
  // project shows and tracks, so no place it is pointed at may be a dot-name.
  rg: (words): Usage => words.includes('--files') ? RG_NAMES : {
    shapes: [/^-[inwsSFlcHNoxv]+$/],
    flags: ['--line-number', '--no-line-number', '--heading', '--no-heading', '--ignore-case', '--smart-case', '--fixed-strings', '--count', '--files-with-matches', '--column', '--trim', '--color=never', '--color=auto'],
    valued: { '-e': 'text', '-m': 'number', '--max-count': 'number', '-A': 'number', '-B': 'number', '-C': 'number', '--max-depth': 'number', '--maxdepth': 'number', '-t': 'name', '--type': 'name', '-T': 'name', '--type-not': 'name', '-j': 'number',
      '-g': SOURCE_FILES, '--glob': SOURCE_FILES, '--iglob': SOURCE_FILES },
    rest: search(words, 'shown'),
  },
  // Names only: where to look, then tests on a name, a kind or a depth. Nothing that acts on what it finds.
  find: () => ({
    flags: ['-print', '-prune', '-o', '-a', '-not', '-empty'],
    valued: { '-name': 'names', '-iname': 'names', '-path': 'names', '-ipath': 'names', '-type': /^[fdl]$/, '-maxdepth': 'number', '-mindepth': 'number' },
    rest: paths,
  }),
}

const GIT_READS = new Set(['status', 'diff', 'log', 'show', 'rev-parse', 'ls-files', 'blame'])
/** What a git read may be given: how to print, how far back, which revisions and paths. Nothing that names a program,
 * a driver or a file to write. */
const GIT_READ: Usage = {
  flags: ['--short', '-s', '--branch', '-b', '--porcelain', '--porcelain=v1', '--porcelain=v2', '-z', '--ignored', '-uno', '-uall', '-unormal',
    '--untracked-files=no', '--untracked-files=all', '--untracked-files=normal', '--stat', '--shortstat', '--numstat', '--name-only', '--name-status',
    '--cached', '--staged', '--no-color', '--color=never', '-w', '--no-ext-diff', '--no-textconv', '--word-diff', '--oneline', '--graph', '--decorate',
    '--all', '--no-merges', '--merges', '--reverse', '--abbrev-commit', '--first-parent', '-p', '--patch', '--no-patch', '--follow', '--abbrev-ref',
    '--show-toplevel', '--git-dir', '--is-inside-work-tree', '--verify', '--others', '--modified', '--deleted', '--exclude-standard', '-m', '-o', '-d', '-c', '--'],
  shapes: [/^-\d+$/, /^-U\d+$/],
  valued: { '-n': 'number', '--max-count': 'number', '-L': /^\d+,\+?\d+$/ },
  assigned: { '--pretty': 'text', '--format': 'text', '--since': 'text', '--until': 'text', '--author': 'text', '--grep': 'text', '--date': 'name' },
  rest: () => 'rev',
}

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn', 'bun'])
const PROJECT_CHECKS = new Set(['test', 'lint', 'build', 'typecheck', 'check'])
/**
 * Programs that run a project's own checks, by subcommand. Each takes a short fixed list of options and plain names:
 * nothing that names another program, a configuration, a manifest or an output, and no word with a space or `=`.
 */
const RUNNERS: Readonly<Record<string, { readonly subs: readonly string[]; readonly usage: Usage }>> = {
  cargo: {
    subs: ['test', 'check', 'build', 'clippy'],
    usage: {
      flags: ['--release', '--all', '--workspace', '--all-targets', '--all-features', '--no-default-features', '--lib', '--bins', '--tests', '--quiet', '-q', '--verbose', '-v', '--locked', '--offline', '--frozen', '--no-run'],
      valued: { '-p': 'name', '--package': 'name', '--features': 'name', '-j': 'number' }, rest: () => 'name',
    },
  },
  go: {
    subs: ['test', 'build', 'vet'],
    usage: {
      flags: ['-v', '-race', '-short', '-cover', '-failfast', '-json'],
      valued: { '-run': 'name', '-count': 'number', '-p': 'number', '-timeout': /^\d+[smh]$/ },
      rest: () => /^\.(?:\/[A-Za-z0-9_][A-Za-z0-9_.-]*)*(?:\/\.\.\.)?$/,
    },
  },
}
const PYTEST: Usage = {
  flags: ['-q', '-qq', '-v', '-vv', '-x', '-s', '-l', '--lf', '--ff', '--co', '--collect-only'],
  valued: { '-k': 'name', '-m': 'name' }, rest: () => /^[A-Za-z0-9_][A-Za-z0-9_./-]*(?:::[A-Za-z0-9_-]+)*$/,
}
const TSC: Usage = { flags: ['--noEmit', '--pretty', '--skipLibCheck'], valued: { '-p': 'path', '--project': 'path' } }
/** After a project's script: quiet options, and words that are test names or paths in the project, never options. */
const SCRIPT: Usage = { flags: ['--silent', '-s', '--if-present', '--'], rest: () => /^[A-Za-z0-9_][A-Za-z0-9_./:@-]*$/ }
/** Which word asks each of these programs for its version and nothing else. */
const VERSION_QUERIES: Readonly<Record<string, readonly string[]>> = {
  node: ['-v', '--version'], npm: ['-v', '--version'], pnpm: ['-v', '--version'], yarn: ['-v', '--version'], bun: ['-v', '--version'], deno: ['-V', '--version'],
  git: ['--version'], python: ['-V', '--version'], python3: ['-V', '--version'], pip: ['-V', '--version'], pip3: ['-V', '--version'], uv: ['-V', '--version'],
  go: ['version'], cargo: ['-V', '--version'], rustc: ['-V', '--version'], tsc: ['-v', '--version'], ruby: ['-v', '--version'], java: ['-version', '--version'],
  swift: ['--version'], rg: ['-V', '--version'],
}
/** `sed` only as a way to print a range of lines: `-n`, one `N,Mp`, and the files. */
const SED_PRINT = /^\d+(?:,\d+)?p$/

/**
 * Whether a command is one a person can wave through from a phone. The desk keeps no notion of risk, so this is the
 * phone's own and it errs the other way from an allow list in a window: a command is high risk unless it is known to
 * be a read or a project's own check, run plain, and touching nothing outside the project or in a place that holds
 * credentials or runs code later. Known means accounted for word by word (`READERS`, `GIT_READ`, `RUNNERS`): a
 * program, an option or a word this file does not list makes the command high risk, whatever it would do. The script
 * inside a shell wrapper is read where the wrapper can be read exactly, and several commands joined in one line are
 * judged one by one (`plainCommands`). A high risk command can still be allowed from the phone, once, but only behind
 * the phone's Face ID, and never "until the session ends".
 */
export const isLowRiskCommand = (command: string, cwd: string | null | undefined): boolean => lowRiskCommandKind(command, cwd) !== null

/**
 * Why a command is low risk: `read` when every part of it only reads (`READERS`, `GIT_READ`, a version query, `cd`,
 * `echo`, `sed -n`), `run` when some part runs a project's own checks (`PROJECT_CHECKS`, `RUNNERS`, `pytest`, `tsc`),
 * which execute the project's code. Null when it is not low risk at all.
 */
export const lowRiskCommandKind = (command: string, cwd: string | null | undefined): 'read' | 'run' | null => {
  // On Windows the agent runs each command through PowerShell, whose own reads are judged by its own words.
  const powerShell = powerShellScript(command, true)
  if (powerShell !== undefined) return powerShell !== null && isPowerShellRead(powerShell, cwd) ? 'read' : null
  const script = unwrapPhoneCommand(command, true)
  const commands = script === null ? null : plainCommands(script.trim())
  if (commands === null) return null
  let kind: 'read' | 'run' = 'read'
  for (const words of commands) {
    const one = lowRiskPlainKind(words, cwd)
    if (one === null) return null
    if (one === 'run') kind = 'run'
  }
  return kind
}

/** Programs that delete, reach the network, change who may do what, or run whatever they are handed. */
const CAUTION_PROGRAMS = new Set([
  'rm', 'rmdir', 'unlink', 'shred', 'srm', 'trash', 'dd', 'mkfs', 'diskutil', 'truncate',
  'curl', 'wget', 'ssh', 'scp', 'sftp', 'rsync', 'nc', 'ncat', 'netcat', 'telnet', 'ftp',
  'sudo', 'su', 'doas', 'chmod', 'chown', 'chgrp', 'kill', 'killall', 'pkill', 'launchctl', 'defaults', 'security', 'osascript', 'open', 'crontab',
  'sh', 'bash', 'zsh', 'fish', 'eval', 'exec', 'source', '.', 'xargs', 'env', 'nohup',
  'docker', 'kubectl', 'gh', 'aws', 'gcloud', 'az', 'terraform', 'brew', 'npx', 'pipx',
])
/** What a version-control command does beyond reading: discards work, rewrites it, or talks to a remote. */
const CAUTION_GIT = new Set(['push', 'pull', 'fetch', 'clone', 'remote', 'submodule', 'clean', 'reset', 'restore', 'checkout', 'rebase', 'filter-branch', 'config', 'stash', 'gc'])
/** What a package tool does beyond running the project's own scripts: fetches code, or publishes it. */
const CAUTION_PACKAGES = new Set(['install', 'i', 'ci', 'add', 'remove', 'rm', 'uninstall', 'update', 'up', 'upgrade', 'publish', 'dlx', 'exec', 'create', 'link', 'login', 'get'])
const PACKAGE_TOOLS = new Set(['npm', 'pnpm', 'yarn', 'bun', 'pip', 'pip3', 'gem', 'cargo', 'go', 'uv', 'poetry'])
/** Git's own options that take the next word, given before what it is told to do. */
const GIT_TAKES = new Set(['-C', '-c', '--git-dir', '--work-tree', '--namespace', '--super-prefix', '--config-env', '--attr-source'])
/** Options that set how Git works for this one command, as `git config` does for all, the programs it starts included. */
const GIT_SETS = /^(?:-c|--config-env|--exec-path)(?:=|$)/
/** What `find` does with a file beyond naming it: deletes it, hands it to a program, or writes a list. */
const FIND_ACTS = /^-(?:delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/

/**
 * Whether a command earns the warning mark, which is narrower than "cannot be allowed with one tap". The one-tap
 * rule is an allow-list: `sleep 20` is not on it, and neither is the project's own build, yet neither is a reason
 * to warn anyone. A warning on every such card is a warning nobody reads. The mark is for what a person should look
 * at twice: a command the rule cannot read word for word (a redirect, a substitution, a variable, a background
 * job), one that deletes, reaches the network, changes permissions or processes, or runs whatever it is handed, and
 * any word that names a place outside the project or a file that usually holds a secret. It never loosens the
 * allow rule: a command without the mark is still allowed only once, behind the phone's own check.
 */
export const commandNeedsCaution = (command: string, cwd: string | null | undefined): boolean => {
  // PowerShell runs whatever it is handed, as a shell does: only its known reads go without the mark.
  const powerShell = powerShellScript(command, true)
  if (powerShell !== undefined) return powerShell === null || !isPowerShellRead(powerShell, cwd)
  const script = unwrapPhoneCommand(command, true)
  const commands = script === null ? null : plainCommands(script.trim())
  if (commands === null) return true
  return commands.some(([program = '', ...given]) => {
    const name = program.split('/').at(-1) ?? program
    if (program.includes('/') && !staysPut(program, cwd)) return true
    if (CAUTION_PROGRAMS.has(name)) return true
    // The project's own folder written whole is `.` said the long way.
    const said = given.map(word => cwd && isAbsolute(word) && relative(cwd, word) === '' ? '.' : word)
    if (name === 'git') {
      const told = given.findIndex((word, at) => !word.startsWith('-') && !GIT_TAKES.has(given[at - 1] ?? ''))
      const before = told < 0 ? said : said.slice(0, told)
      return CAUTION_GIT.has(given[told] ?? '') || before.some(word => GIT_SETS.test(word) || !staysPut(word, cwd))
    }
    if (name === 'find' && given.some(word => FIND_ACTS.test(word))) return true
    if (PACKAGE_TOOLS.has(name)) {
      // Which options take the next word differs from tool to tool: a word after one may be its value or the task itself.
      const end = given.findIndex((word, at) => word === '--' || (!word.startsWith('-') && !/^-[^=]*$/.test(given[at - 1] ?? '')))
      if (given.slice(0, end < 0 ? undefined : end + 1).some(word => CAUTION_PACKAGES.has(word))) return true
    }
    if (given.every(word => staysPut(word, cwd))) return false
    // A command that only reads in the project's own folder earns no mark.
    return !(program === 'cd' && said.join(' ') === '.') && lowRiskPlainKind([program, ...said], cwd) !== 'read'
  })
}

const lowRiskPlainKind = (words: readonly string[], cwd: string | null | undefined): 'read' | 'run' | null => {
  const read = isLowRiskRead(words, cwd)
  if (read) return 'read'
  return read === false ? null : isLowRiskRun(words, cwd) ? 'run' : null
}

/** A plain command that only reads: true or false when the program is a reader, undefined when it is not one. */
const isLowRiskRead = (words: readonly string[], cwd: string | null | undefined): boolean | undefined => {
  const [program = '', ...given] = words
  if (given.length === 1 && Object.hasOwn(VERSION_QUERIES, program) && VERSION_QUERIES[program]!.includes(given[0]!)) return true
  if (Object.hasOwn(READERS, program)) return follows(given, READERS[program]!(given), cwd)
  // Saying words: with no redirect to carry them anywhere (`plainCommands` refuses one), they only reach the answer.
  if (program === 'echo') return follows(given, { shapes: [/^-[neE]+$/], rest: () => 'text' }, cwd)
  // Into a folder of the project, named whole. What follows is judged as it stands: a path that climbs back out, or
  // names a place for secrets, is refused wherever the command runs.
  if (program === 'cd') return given.length === 1 && fits(given[0]!, 'folder', cwd)
  if (program === 'sed') return given[0] === '-n' && SED_PRINT.test(given[1] ?? '') && given.slice(2).every(word => fits(word, 'path', cwd))
  if (program === 'git') {
    // `--no-optional-locks` only keeps a read from taking the index lock; it changes nothing the subcommand may do.
    const after = given[0] === '--no-optional-locks' ? given.slice(1) : given
    // Bare, `branch` lists the branches; with anything after it, it changes them.
    if (after.length === 1 && after[0] === 'branch') return true
    return GIT_READS.has(after[0] ?? '') && follows(after.slice(1), GIT_READ, cwd)
  }
  return undefined
}

/** A plain command that runs a project's own checks, plainly. */
const isLowRiskRun = (words: readonly string[], cwd: string | null | undefined): boolean => {
  const [program = '', ...given] = words
  if (PACKAGE_MANAGERS.has(program)) {
    // pnpm's `-r` runs the same script in every package of the project.
    const each = program === 'pnpm' && (given[0] === '-r' || given[0] === '--recursive') ? given.slice(1) : given
    const after = each[0] === 'run' ? each.slice(1) : each
    return PROJECT_CHECKS.has(after[0] ?? '') && follows(after.slice(1), SCRIPT, cwd)
  }
  if (Object.hasOwn(RUNNERS, program)) {
    const runner = RUNNERS[program]!
    return runner.subs.includes(given[0] ?? '') && follows(given.slice(1), runner.usage, cwd)
  }
  if (program === 'pytest') return follows(given, PYTEST, cwd)
  if (program === 'tsc') return given.includes('--noEmit') && follows(given, TSC, cwd)
  return false
}

// ------------------------------------------------------------ PowerShell reads

/**
 * What one word given to a PowerShell read may be: a `path` inside the project named whole, `names` to list (a
 * wildcard allowed), `text` to look for or to print a date with, a `number`, or a shape.
 */
type PowerShellKind = 'path' | 'names' | 'text' | 'number' | RegExp

interface PowerShellUsage {
  /** Parameters that stand alone, by their whole name in lower case. */
  readonly switches?: readonly string[]
  /** Parameters that take the next word, and what that word may be. */
  readonly valued?: Readonly<Record<string, PowerShellKind>>
  /** What a word that is no parameter may be, by its place among such words; null when none may be given. */
  readonly rest?: (index: number, patternSaid: boolean) => PowerShellKind | null
}

const POWERSHELL_PATHS = { '-path': 'path', '-literalpath': 'path' } as const

/**
 * PowerShell's own reads, as the agent runs them on Windows (`Get-ChildItem`, `Get-Content`): each by its whole
 * name, with the parameters that only say where to look and how to print, and nothing that writes, runs or reaches
 * past the project. A name, a parameter or an abbreviation not listed here leaves the command for the closer look.
 */
const POWERSHELL_READERS: Readonly<Record<string, PowerShellUsage>> = {
  'get-childitem': {
    switches: ['-force', '-recurse', '-name', '-file', '-directory'],
    valued: { ...POWERSHELL_PATHS, '-filter': 'names', '-include': 'names', '-exclude': 'names', '-depth': 'number' },
    rest: index => index === 0 ? 'path' : index === 1 ? 'names' : null,
  },
  'get-content': {
    switches: ['-raw'],
    valued: { ...POWERSHELL_PATHS, '-totalcount': 'number', '-head': 'number', '-first': 'number', '-tail': 'number', '-last': 'number', '-encoding': /^[A-Za-z0-9-]+$/ },
    rest: () => 'path',
  },
  'get-location': {},
  'get-date': { valued: { '-format': 'text', '-uformat': 'text' } },
  'test-path': { valued: { ...POWERSHELL_PATHS, '-pathtype': /^(?:leaf|container|any)$/i }, rest: index => index === 0 ? 'path' : null },
  // A search of what files hold, given its files by name, as `grep` is.
  'select-string': {
    switches: ['-simplematch', '-casesensitive', '-list', '-notmatch', '-allmatches', '-quiet'],
    valued: { ...POWERSHELL_PATHS, '-pattern': 'text', '-context': 'number' },
    rest: (index, patternSaid) => index === 0 && !patternSaid ? 'text' : 'path',
  },
  'get-item': { switches: ['-force'], valued: POWERSHELL_PATHS, rest: () => 'path' },
  'resolve-path': { valued: POWERSHELL_PATHS, rest: () => 'path' },
}
/** The short names Windows PowerShell gives those reads. */
const POWERSHELL_ALIASES: Readonly<Record<string, string>> = {
  gci: 'get-childitem', ls: 'get-childitem', dir: 'get-childitem', gc: 'get-content', cat: 'get-content', type: 'get-content',
  gl: 'get-location', pwd: 'get-location', sls: 'select-string', gi: 'get-item', rvpa: 'resolve-path',
}

interface PowerShellWord { readonly text: string; readonly quoted: boolean }

/**
 * A PowerShell script as one command's words, or null when it is anything else. A bare word holds only letters,
 * digits and the marks of a path, a name or a wildcard; a quoted one stands alone, holds plain ASCII and no quote of
 * its own (PowerShell ends a string at a typographic quote too), and in double quotes no variable or escape. So no
 * pipe, `;`, `&`, `$`, sub-expression, splat, redirect or comment reaches the reading.
 */
const powerShellWords = (script: string): PowerShellWord[] | null => {
  const words: PowerShellWord[] = []
  for (let at = 0; at < script.length;) {
    const char = script[at]!
    if (char === ' ' || char === '\t') { at++; continue }
    if (char === '\'' || char === '"') {
      const close = script.indexOf(char, at + 1)
      if (close === -1) return null
      const text = script.slice(at + 1, close)
      if (/[^\t\x20-\x7e]/.test(text)) return null
      if (char === '"' && /[$`]/.test(text)) return null
      if (close + 1 < script.length && script[close + 1] !== ' ' && script[close + 1] !== '\t') return null
      words.push({ text, quoted: true })
      at = close + 1
      continue
    }
    let end = at
    while (end < script.length && script[end] !== ' ' && script[end] !== '\t') end++
    const text = script.slice(at, end)
    if (!/^[A-Za-z0-9_.\\/:*?-]+$/.test(text)) return null
    words.push({ text, quoted: false })
    at = end
  }
  return words.length > 0 ? words : null
}

/**
 * A place given to a PowerShell read, by Windows' rules whatever system reads it: inside the project and named
 * whole, never the home folder, a share, the top of a drive, another drive's folder, a provider (`Env:`, `HKLM:`)
 * or anything `..` climbs to, and never a place that holds a credential.
 *
 * Named whole, because Windows reaches one file by more than one spelling: PowerShell expands `[…]` as it does `*`
 * and `?`, so `'[.]env'` reads `.env`; Windows drops a name's trailing dots and spaces, so `.env.` does too; and a
 * short name (`ENV~1`) is another file's second name. Each is refused, so the name checked is the file read.
 */
const windowsPlace = (word: string, cwd: string | null | undefined, wildcards: boolean): boolean => {
  if (/[[\]~]/.test(word) || (!wildcards && WILDCARD.test(word))) return false
  if (/^[\\/]/.test(word)) return false
  const drive = /^[A-Za-z]:[\\/]/.test(word)
  if (word.slice(drive ? 2 : 0).includes(':')) return false
  let inside = word
  if (drive) {
    if (!cwd || !/^[A-Za-z]:[\\/]/.test(cwd)) return false
    inside = win32.relative(cwd, word)
    if (inside === '' || inside.startsWith('..') || win32.isAbsolute(inside)) return false
  }
  const parts = inside.split(/[\\/]/)
  if (parts.some(part => part === '..' || (part !== '.' && /[. ]$/.test(part)))) return false
  const bare = parts.join('/')
  return !SENSITIVE_PATH.test(bare) && !namesSecret(bare)
}

const powerShellFits = (word: PowerShellWord, kind: PowerShellKind, cwd: string | null | undefined): boolean => {
  if (kind instanceof RegExp) return kind.test(word.text)
  switch (kind) {
    case 'text': return true
    case 'number': return /^\d+$/.test(word.text)
    case 'path': return word.text !== '' && !word.text.startsWith('-') && windowsPlace(word.text, cwd, false)
    case 'names': return word.text !== '' && !word.text.startsWith('-') && windowsPlace(word.text, cwd, true)
  }
}

/** Whether a PowerShell script is one of PowerShell's own reads, given only what `POWERSHELL_READERS` lists. */
const isPowerShellRead = (script: string, cwd: string | null | undefined): boolean => {
  const words = powerShellWords(script)
  const [first, ...given] = words ?? []
  if (!first || first.quoted) return false
  const name = first.text.toLowerCase()
  const cmdlet = Object.hasOwn(POWERSHELL_ALIASES, name) ? POWERSHELL_ALIASES[name]! : name
  if (!Object.hasOwn(POWERSHELL_READERS, cmdlet)) return false
  const usage = POWERSHELL_READERS[cmdlet]!
  const patternSaid = given.some(word => !word.quoted && word.text.toLowerCase() === '-pattern')
  let place = 0
  for (let at = 0; at < given.length; at++) {
    const word = given[at]!
    if (!word.quoted && word.text.startsWith('-')) {
      const parameter = word.text.toLowerCase()
      if (usage.switches?.includes(parameter)) continue
      const kind = usage.valued && Object.hasOwn(usage.valued, parameter) ? usage.valued[parameter] : undefined
      const value = given[++at]
      if (kind === undefined || value === undefined || (!value.quoted && value.text.startsWith('-')) || !powerShellFits(value, kind, cwd)) return false
      continue
    }
    const kind = usage.rest?.(place++, patternSaid) ?? null
    if (kind === null || !powerShellFits(word, kind, cwd)) return false
  }
  return true
}

const insideProject = (path: string, cwd: string | null | undefined): boolean => {
  if (!cwd) return false
  if (isAbsolute(path)) {
    const inside = relative(cwd, path)
    return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)
  }
  return !path.split(/[\\/]/).includes('..')
}

/**
 * Where an agent keeps its own settings in a project: what it may do, what it runs by itself, which tools it reaches.
 * The checkouts and chats kept in such a folder are projects of their own.
 */
const AGENT_SETTINGS = /(?:^|\/)(?:\.(?:claude|codex|cursor|gemini|grok|opencode|agents?|harnessdesk|kimi|qwen|copilot|windsurf|continue|clinerules|cline|roo|kiro|amp|goose|junie|trae)(?:$|\/(?!(?:worktrees|chats)\/))|\.?mcp\.json$|\.claude\.json$|opencode\.jsonc?$|\.roomodes$|\.aider[^/]*$)/i
/** Tools whose settings are a program of their own, by the name in front of `.config`. */
const CONFIGURED_TOOL = 'astro|ava|babel|commitlint|craco|cypress|drizzle|electron|esbuild|eslint|farm|gatsby|jest|karma|lint-staged|metro|next|nuxt|playwright|postcss|prettier|prisma|react-router|release|remix|rolldown|rollup|rsbuild|rspack|semantic-release|size-limit|snowpack|stylelint|svelte|tailwind|tsdown|tsup|unocss|vite|vitest|vue|wdio|webpack'
/** The build files whose name is one word, told from a file of that name by their capitals. */
const BUILD_FILE = /(?:^|\/)(?:BUILD|WORKSPACE)$/
/**
 * Files that run later, or that an agent follows later, though nobody asks again then: an editor's and a build server's
 * settings, hooks, a shell's start-up, a build's and a package's own files, and the instructions an agent reads.
 */
const RUNS_LATER = new RegExp(`(?:^|/)(?:${[
  String.raw`\.(?:vscode|idea|zed|devcontainer|circleci|buildkite|gitlab|woodpecker|githooks|lefthook|yarn|cargo|mvn|gradle|bundle)/.*`,
  String.raw`\.gitlab-ci[^/]*|\.(?:travis|drone|appveyor)\.ya?ml|(?:azure|bitbucket)-pipelines[^/]*\.ya?ml|(?:appveyor|codemagic|cloudbuild|buildspec)\.ya?ml|jenkinsfile(?:\.[^/]+)?`,
  String.raw`\.?lefthook(?:-local)?\.(?:ya?ml|toml|jsonc?)|\.pre-commit-(?:config|hooks)\.yaml|\.huskyrc[^/]*|\.lintstagedrc[^/]*|\.git(?:attributes|modules|config)`,
  String.raw`(?:pre|post)-(?:commit|push|rebase|receive|merge|merge-commit|checkout|rewrite|update|applypatch|auto-gc)|(?:prepare-)?commit-msg|applypatch-msg`,
  String.raw`\.(?:ba|z|k|c|tc)?sh(?:rc|env)|\.(?:bash_|z)?(?:profile|login|logout)|\.bash_aliases|config\.fish|[^/]*profile\.ps1|\.(?:vim|input)rc|\.?mise\.toml|\.tool-versions`,
  String.raw`package\.json|(?:package-lock|npm-shrinkwrap)\.json|pnpm-(?:lock|workspace)\.yaml|\.pnpmfile\.c?js|yarn\.lock|\.yarnrc[^/]*|bunfig\.toml|bun\.lockb?|deno\.(?:jsonc?|lock)|(?:turbo|nx)\.json`,
  String.raw`(?:gnu)?makefile|[^/]+\.mk|\.?justfile|[^/]+\.just|taskfile\.ya?ml|(?:docker|container)file(?:\.[^/]+)?|[^/]+\.dockerfile|(?:docker-)?compose[^/]*\.ya?ml|procfile|vagrantfile|tiltfile`,
  String.raw`cargo\.(?:toml|lock)|build\.rs|go\.(?:mod|sum|work)|package\.swift|project\.pbxproj|mix\.exs|composer\.(?:json|lock)|flake\.(?:nix|lock)|(?:default|shell)\.nix`,
  String.raw`pyproject\.toml|setup\.(?:py|cfg)|(?:conftest|noxfile|sitecustomize)\.py|tox\.ini|requirements[^/]*\.txt|pipfile(?:\.lock)?|(?:uv|poetry)\.lock`,
  String.raw`[^/]+\.gradle(?:\.kts)?|gradle\.properties|gradlew(?:\.bat)?|mvnw(?:\.cmd)?|pom\.xml|build\.sbt|[^/]+\.(?:cs|fs|vb)proj|[^/]+\.(?:props|targets)`,
  String.raw`gemfile(?:\.lock)?|rakefile|[^/]+\.gemspec|podfile|fastfile|brewfile|cmakelists\.txt|[^/]+\.cmake|meson\.build|(?:build|workspace|module)\.bazel|[^/]+\.bzl`,
  String.raw`(?:${CONFIGURED_TOOL})(?:[.-][^/]+)?\.config\.[cm]?[jt]s|\.[^/]+rc\.[cm]?[jt]s|(?:gulp|grunt)file(?:\.[^/]+)?|(?:vercel|netlify|wrangler|fly)\.(?:jsonc?|toml)`,
  String.raw`agents(?:\.override)?\.md|claude(?:\.local)?\.md|gemini\.md|\.(?:cursor|windsurf)rules`,
].join('|')})$`, 'i')
const runsLater = (path: string): boolean => RUNS_LATER.test(path) || BUILD_FILE.test(path)

/** A changed file as its project names it, whatever way there its path was written. */
const plainPath = (path: string): string => posix.normalize(path.split('\\').join('/'))

const placesOf = (change: FileChange): readonly string[] =>
  [change.path, ...(change.kind.type === 'update' && change.kind.movePath ? [change.kind.movePath] : [])]

const changeIsLowRisk = (change: FileChange, cwd: string | null | undefined): boolean =>
  change.kind.type !== 'delete' && placesOf(change).every(path =>
    insideProject(path, cwd) && !SENSITIVE_PATH.test(path.split('\\').join('/')) && !AGENT_SETTINGS.test(plainPath(path)))

/** Words an agent names an edit with, and nothing else: its verbs, the names of the tools it edits with, and what joins them to a file. */
const EDIT_WORDS = /^(?:edit(?:ing)?|writ(?:e|ing)|creat(?:e|ing)|updat(?:e|ing)|chang(?:e|ing)|modify(?:ing)?|add(?:ing)?|insert(?:ing)?|replac(?:e|ing)|patch(?:ing)?|apply(?:ing)?|search|str|multi|based|hashline|tool|notebook|file|files|cell|to|in|and|the|a)$/i
/** The lines, or the cell of a notebook, an edit says it is about. */
const EDIT_PLACE = /\(?\blines? \d+(?:(?: ?[-\u2013] ?| to )\d+)?\b\)?|\bcell [\w-]{1,64}(?= in )/gi
/** An edit said by what it takes out and puts in, each cut short or not: `<file>: <before> => <after>`. */
const EDIT_LINES = /^\s*: (.*?)(?:\.{3})? => (.*?)(?:\.{3})?$/

/** Whether both sides of such a sentence are in the change itself, which the card shows. */
const saysItsLines = (rest: string, changes: readonly FileChange[]): boolean => {
  const [, before, after] = EDIT_LINES.exec(rest) ?? []
  if (before === undefined || after === undefined || changes.length !== 1) return false
  const lines = changes[0]!.diff.split('\n')
  const holds = (sign: string, text: string): boolean => lines.some(line => (line.startsWith(sign) || line.startsWith(' ')) && line.slice(1).startsWith(text))
  return holds('-', before) && holds('+', after)
}

/** Whether a request's sentence says only that these files are edited. Any other word may be more than the change shown, and one with a full stop in it may be another file. */
const saysOnlyTheEdit = (summary: string, changes: readonly FileChange[], cwd: string): boolean => {
  const names = changes.flatMap(({ path }) => [path, fileOf(path, cwd), basename(path)]).sort((a, b) => b.length - a.length)
  const rest = names.reduce((text, name) => text.replace(new RegExp(`(?<![\\w./-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w/-])`, 'g'), ' '), summary)
  return saysItsLines(rest, changes) || rest.replace(EDIT_PLACE, ' ').replace(/(?:\.|\.{3}|\u2026)\s*$/, '').split(/[\s_,:;?"'`“”‘’()]+/).every(word => word === '' || EDIT_WORDS.test(word))
}

/** Whether a request's fact only names one of the files it changes. */
const namesChangedFile = ({ label, value }: { readonly label: string; readonly value: string }, changes: readonly FileChange[]): boolean =>
  /^File(?: \d+)?$/.test(label) && changes.some(({ path }) => path === value)

/**
 * Whether an edit asked as a permission is what the same edit is when it is asked as a file change: every file is in
 * the project, holds no secret, runs nothing later and stays, every change is on the card, and the request asks for
 * nothing beside them.
 * It decides the warning mark alone, never what may be allowed.
 */
const isPlainEdit = (approval: Extract<Approval, { type: 'permission' }>, cwd: string | null | undefined): boolean => {
  const { changes = [], facts = [], reason, filesystem, network, networkAccess, browser, gateway, flowBoardTool, step, command } = approval
  if (!cwd || (approval.cwd !== undefined && approval.cwd !== cwd)) return false
  if ([reason, filesystem, network, networkAccess, browser, gateway, flowBoardTool, step, command].some(Boolean)) return false
  if (!facts.every(fact => namesChangedFile(fact, changes))) return false
  return changes.length <= PREVIEW_FILES && saysOnlyTheEdit(approval.summary, changes, cwd) && changes.every(change =>
    changeIsLowRisk(change, cwd) && !holdsCredentials(change.path) && !runsLater(plainPath(change.path)) &&
    // The card says no new name for a file that moves, and shows no line of a change it cannot read.
    !(change.kind.type === 'update' && change.kind.movePath) && changesWithHunks([change], cwd, () => {}).some(file => file.hunks.length > 0))
}

const plural = (count: number, one: string, many = `${one}s`): string => `${count} ${count === 1 ? one : many}`

/** The most lines a request's card names things in, and the longest sentence of a plugin's step. */
const NAMED_LINES = 12, STEP_SAID = 300
/** The longest reason said whole under what a tool is given. */
const REASON_SAID = 500

/** A line of a card, and whether it says all of what it is about. */
interface Said { readonly line: string; readonly whole: boolean }

/** A file as a card names it: from the project, or by where it is, since its name alone could be a file of the project. */
const namedFile = (path: string, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): Said => {
  if (!insideProject(path, cwd) && (cwd || isAbsolute(path))) {
    const outside = namedLine(path, cwd, home, hasSecret)
    return outside.whole ? outside : { line: projectPath(path, cwd), whole: false }
  }
  const own = (cwd ? fileOf(path, cwd) : path).split('\\').join('/')
  const line = withUnseen(own, bare => projectPath(bare, cwd))
  return { line, whole: own !== '' && line === own }
}

/** What a write does to each of its files, a new name included. Not whole while one of them is not named, or not wholly. */
const changedFileLines = (changes: readonly FileChange[], cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): Said => {
  const named = (path: string): Said => namedFile(path, cwd, home, hasSecret)
  const lines = changes.slice(0, NAMED_LINES).map((change): Said => {
    const { kind, path } = change, file = named(path)
    if (kind.type !== 'update' || !kind.movePath) return { line: `${kind.type === 'add' ? 'add' : kind.type === 'delete' ? 'delete' : 'edit'} ${file.line}`, whole: file.whole }
    const to = named(kind.movePath)
    return { line: HUNK.test(change.diff) ? `edit ${file.line} and move it to ${to.line}` : `move ${file.line} to ${to.line}`, whole: file.whole && to.whole }
  })
  return {
    line: [...lines.map(one => one.line), ...(changes.length > lines.length ? [`and ${changes.length - lines.length} more`] : [])].join('\n'),
    whole: changes.length > 0 && changes.length === lines.length && lines.every(one => one.whole),
  }
}

/** Where a command runs, where that is not the session's own folder: the same words do something else in another one. */
const runsIn = (given: string | undefined, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): Said & { /** Whether going there is a plain step inside the project. */ readonly plain: boolean } => {
  if (!given) return { line: 'The agent did not say in which folder. Review it on the desk.', whole: false, plain: false }
  // An agent can say it from the session's folder.
  const folder = cwd && !isAbsolute(given) && !win32.isAbsolute(given) && !given.startsWith('~') ? join(cwd, given) : given
  // A Mac keeps `/tmp` and `/var` under a second name.
  const at = (path: string): string => path.replace(/^\/private(?=\/(?:tmp|var)\/)/, '')
  if (cwd && relative(at(cwd), at(folder)) === '') return { line: '', whole: true, plain: true }
  return { ...namedLine(`Folder: ${folder}`, cwd, home, hasSecret), plain: lowRiskPlainKind(['cd', folder], cwd) === 'read' }
}

/** A command as a card shows it, or why it does not show all of it. */
const shownCommand = (view: ReturnType<typeof commandForApproval>): string => {
  if (view.whole) return view.text
  if (view.text) return `${view.text}\n${CUT_SHORT}`
  return view.tooLong ? 'This command is too long. Review it on the desk.' : 'Hidden: it may hold a secret. Review it on the desk.'
}

/** Said under a request that is not all on its card. */
const CUT_SHORT = '(cut short: review it on the desk)'
/** What can stand after a path in a sentence, so that a folder's name is never found inside a longer one. */
const AFTER_PATH = String.raw`(?=$|[/\\\s"'\`”’;|&()<>,:?!]|\.(?:\s|$))`
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const ellipses = (text: string): number => text.split('\u2026').length
/** Something was left out of it before it came here. */
const CAME_CUT = /\u2026|\.{3}(?=$|[/\\\s"'\`”’)])/
const placed = (text: string, cwd: string | null | undefined, home: string | null): string => ([[cwd, '.', 'g'], [home, '~', 'gi']] as const).reduce((said, [folder, to, flags]) => {
  const path = folder?.replace(/[\\/]+$/, '')
  return path ? said.replace(new RegExp(`${BEFORE_PATH}${path.split(/[\\/]/).map(escaped).join(String.raw`[/\\]`)}${AFTER_PATH}`, flags), to) : said
}, text)

/** The longest text shown with such numbers in it: a long run of them would push the rest off the card. */
const UNSEEN_SHOWN = 2_000
const withoutNumbers = (shown: string): string => shown.replace(/\u2039U\+[0-9A-F]{4,6}\u203a/g, '')

/**
 * A text with something in it that nobody sees, or that could make it read as two: shown with that by its number, but
 * read without it first, so that nothing `clean` takes out comes back in pieces.
 */
const withUnseen = (text: string, clean: (text: string) => string, place: (text: string) => string = said => said): string => {
  const bare = withoutUnseen(text), said = clean(bare), shown = place(unseenByNumber(text))
  return shown.length <= UNSEEN_SHOWN && withoutNumbers(shown) === said ? shown : said
}
/** Whether a path in it has the name of the person's own folder. */
const namesHome = (text: string, home: string | null): boolean => {
  const name = home?.split(/[\\/]/).filter(Boolean).at(-1)
  return !!name && new RegExp(String.raw`(?:[/\\~]|-(?:Users|home)-)${escaped(name)}(?![\w.])`, 'i').test(text)
}
const holdsUnseen = (text: string): boolean => withoutUnseen(text) !== text

/**
 * One line of what a request is about, with its files and addresses named as a command's card names them: from the
 * project (`./…`) or the home folder (`~/…`), and as they are elsewhere. A line that would be changed in any other way,
 * shortened or hidden is not `whole`, and neither is one that came cut, one that says nothing, one with something in it
 * that nobody sees, or one with the name of the person's own folder left in a path.
 */
const namedLine = (given: string, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): Said => {
  const text = given.trim()
  if (holdsUnseen(text)) return { line: withUnseen(text, bare => namedLine(bare, cwd, home, hasSecret).line, said => placed(said, cwd, home)), whole: false }
  const said = placed(text, cwd, home), view = commandForApproval(said, null, null, hasSecret)
  if (view.whole && !namesHome(view.text, home) && said !== '' && ellipses(view.text) === ellipses(said) && unwrapPhoneCommand(said) === said) return { line: view.text, whole: !CAME_CUT.test(said) }
  return { line: hasSecret(text) ? shownCommand({ text: '', whole: false }) : scrubStrict(said, 200), whole: false }
}

/** A text of several lines, with `change` made between its own line ends and tabs, which are read as they are. */
const betweenLines = (text: string, change: (part: string) => string): string =>
  text.replace(/\r\n/g, '\n').split(/([\n\t])/).map((part, at) => at % 2 ? part : change(part)).join('')

/**
 * A command to approve, whose own line ends and tabs are read as they are. With anything else in it that nobody sees, or
 * that makes a line read as another one, it is not whole: it is read without that first, as a sentence is, and shown
 * with it by its number.
 */
const commandToApprove = (command: string, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): ReturnType<typeof commandForApproval> => {
  if (keysIn(command).some(givesName)) return { text: '', whole: false }
  const bare = betweenLines(command, withoutUnseen)
  if (bare === betweenLines(command, part => part)) return commandForApproval(command, cwd, home, hasSecret)
  const view = commandForApproval(bare, cwd, home, hasSecret)
  if (!view.whole) return view
  const marked = commandForApproval(betweenLines(command, unseenByNumber), cwd, home, hasSecret), read = withoutNumbers(marked.text)
  // One in the shell's own name keeps the line from being read as a shell's: it is shown as it came, without a home folder in it.
  return { text: read === view.text || marked.whole && !namesHome(read, home) ? marked.text : view.text, whole: false }
}

/** Whether a sentence ends in this very path or address. Any other word of a fact is said with its label, since the sentence may mean something else by it. */
const saysAlready = (sentence: string, value: string): boolean =>
  /[/\\.:]/.test(value) && new RegExp(String.raw`(?:^|[\s"'\`“‘])${escaped(value)}["'\`”’]?\??$`).test(sentence.trim())

/** A label that says only what kind of place follows. Any other says what is done with it (`Write`, `Delete`), and stays. */
const ONLY_A_PLACE = /^(?:(?:(?:file|absolute|relative|target) )?(?:file|path)(?: \d+)?|address|url|network|)$/i

/** How far a value is read that the desk's card shows cut, so that a key across the cut is found before a part of it is shown. */
const CUT_READ = 2_000
/** What stands for an input with nothing in it. */
const NOTHING = /^\((?:none|empty)\)$/
/** The line that says how many inputs the desk's card has no room for. */
const isLeftOut = ({ label, value, full }: { readonly label: string; readonly value: string; readonly full?: string }): boolean =>
  label === 'Also' && full !== undefined && /^\d+ more\b[\w ]*$/.test(value)
/** Names an input gives a secret, beside those that say one in any text. */
const INPUT_SECRET = /(?:^|[^a-z])(?:pwd|passcode|pin|jwt|cookies?)(?:[^a-z]|$)/i
const givesName = (name: string): boolean => phoneSecretName(name) || INPUT_SECRET.test(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2'))
/** The names an object or a list gives its parts: as keys, or as `{"name":"API_KEY","value":"…"}`. */
const keysIn = (value: string): string[] => /^\s*[[{]/.test(value) ? [...value.matchAll(/"((?:[^"\\]|\\.)*)"\s*:(?!\s*(?:null|true|false|"")\s*[,}])/g), ...(/"value"\s*:/.test(value) ? value.matchAll(/"(?:name|key|header)"\s*:\s*"((?:[^"\\]|\\.)*)"/g) : [])].map(part => part[1]!) : []
/** What a line gives a name to, on it or on the next: `PIN: 481516`, `- cookie=…`. */
const LINE_NAME = /^[^\w\n]*(?:export )?([A-Za-z_][\w .-]{0,40}?)["'`*]*[^\S\n]*[:=](?![^\S\n]*(?:null|true|false|""|'')[^\S\n]*,?[^\S\n]*$)(?=\s*\S)/gm
/** Whether an input, a part of one or a line of several is given under a secret's name. */
const givesSecret = (label: string, value: string): boolean => {
  const lines = value.replace(/\\[nrt]/g, '\n')
  return [label, ...keysIn(value), ...(lines.includes('\n') ? [...lines.matchAll(LINE_NAME)].map(line => line[1]!) : [])].some(givesName)
}

/** A value of several lines, one with spaces around it, or one that could be read as quoted, as one JSON string: `"First\nSecond"`. JSON of one line and a path of Windows stay as they are. */
const onOneLine = (value: string): string =>
  !/[\n\t\\]|^["\s]|\s$/.test(value) || /^(?:[[{]|[a-z]:\\|\\\\)[^\n\t]*(?<!\s)$/i.test(value) || holdsUnseen(value.replace(/\r?\n|\t/g, '')) ? value : JSON.stringify(value)
/** One fact under its name. It is screened with its breaks as well, written out or not: a secret can begin a line, or stand on the one after its name. */
const factLine = (label: string, given: string, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): Said => {
  const value = placed(given, cwd, home), under = (text: string): string => [label, text].filter(Boolean).join(': '), one = namedLine(under(onOneLine(value)), cwd, home, hasSecret)
  const secret = [/\\[nrt]/g, /\s+|\\[nrt]/g].some((breaks, at) => !commandForApproval(under(value.replace(breaks, at ? ' ' : '\n')), null, null, hasSecret).whole)
  return givesSecret(label, value) || (secret && (one.whole || /[\n\t\\]/.test(value))) ? { line: under(shownCommand({ text: '', whole: false })), whole: false } : one
}

/**
 * What is screened of a fact, and how much of its line is shown. One the desk's card cuts is read past the cut, so a
 * secret that lies across it is found, and shown as far as there. In an object or a list a name can come after its value.
 */
const pastCut = ({ label, value, full }: { readonly label: string; readonly value: string; readonly full?: string }): { readonly value: string; readonly most: number } =>
  full && value.endsWith('…') ? { value: (label === 'Command' ? full.trimStart() : full).slice(0, /^\s*[[{]/.test(full) ? 2 * CUT_READ - 200 : CUT_READ), most: label === 'Command' ? value.length : `${label}: ${value}`.length } : { value, most: Infinity }
const upTo = (line: string, most: number): string => line.length > most ? `${line.slice(0, most - 1)}…` : line

/** What a tool is given, a line for each input as a phone reads it, for the Lead's card. Null where a part of it is cut, hidden or left out. */
export const inputsWhole = (facts: NonNullable<Extract<Approval, { type: 'permission' }>['facts']>, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): string | null => {
  const lines = facts.map(({ label, value, full }) => NOTHING.test(value) ? { line: `${label}: ${value}`, whole: true } : full === undefined && label !== 'Command' ? factLine(label, value, cwd, home, hasSecret) : null)
  return lines.every(one => one?.whole) ? lines.map(one => one!.line).join('\n') : null
}

/** Whether a request is to read, look for or fetch one thing, and reaches no further than that. */
const onlyReads = ({ summary, asks, filesystem, network, networkAccess, extraGrants, browser, gateway }: Extract<Approval, { type: 'permission' }>): boolean =>
  asks === undefined && !filesystem?.length && !network?.length && !networkAccess && !extraGrants?.length && !browser && !gateway &&
  /^(?:read|search|fetch|find|list|view|grep|glob|web ?(?:search|fetch))\b/i.test(summary.trim())

/** How long a yes goes on, where it is for more than the one step. */
const LASTS: Readonly<Record<NonNullable<ApprovalOption['lasts']>, string>> = { turn: 'Until this turn ends', conversation: 'For the whole conversation', project: 'For this project from now on' }

/**
 * Everything the desk's own card names of a request: its sentence, each fact, the folders, files and sites it reaches,
 * and the folder it is asked in when that is another one. What the sentence says already is not said twice.
 */
const namedRequest = (approval: Extract<Approval, { type: 'permission' }>, cwd: string | null | undefined, home: string | null, hasSecret: (text: string) => boolean): { readonly text: string; readonly whole: boolean } => {
  const { summary, facts = [], filesystem = [], network = [] } = approval
  const beside: { readonly label: string; readonly value: string; readonly cut: boolean; readonly most?: number }[] = [
    ...facts.filter(fact => fact.label !== 'Command' && !isLeftOut(fact)).map(fact => ({ label: fact.label, cut: fact.full !== undefined, ...pastCut(fact) })),
    // A place with no word of what may be done there is named, and decided on the desk.
    ...filesystem.map(value => ({ value, use: placeUseSaid(approval, value) })).map(({ value, use }) => ({ label: use ? `${use[0]!.toUpperCase()}${use.slice(1)}` : 'Filesystem', value, cut: !use })),
    ...network.map(value => ({ label: value === 'Network access' ? '' : 'Network', value, cut: false })),
    ...(approval.cwd !== undefined && cwd && approval.cwd !== cwd ? [{ label: 'Folder', value: approval.cwd, cut: false }] : []),
  ].filter(one => one.cut || !ONLY_A_PLACE.test(one.label) || !saysAlready(summary, one.value))
  const said = [namedLine(summary, cwd, home, hasSecret), ...beside.slice(0, NAMED_LINES).map(({ label, value, cut, most = Infinity }) => {
    // An empty one has no value to hide, whatever its name.
    const nothing = NOTHING.test(value), one = nothing ? namedLine(label, cwd, home, hasSecret) : factLine(label, value, cwd, home, hasSecret)
    if (nothing) return { line: `${one.line}: ${value}`, whole: one.whole && !cut }
    return { line: upTo(one.line, most), whole: one.whole && !cut && value.trim() !== '' }
  }), ...facts.filter(isLeftOut).map(({ label, value }) => ({ line: `${label}: ${value}`, whole: false }))]
  // A command among the facts is a command like any other: screened for secrets, and all of it on the card.
  const commands = facts.filter(fact => fact.label === 'Command').map(fact => {
    const { value, most } = pastCut(fact), view = commandToApprove(value, cwd, home, hasSecret)
    return { line: upTo(shownCommand(view), most), whole: view.whole && fact.full === undefined }
  })
  const lasts = approval.options.find(option => option.intent === 'approve' && option.lasts)?.lasts
  const all = [...said, ...commands, ...(lasts ? [{ line: LASTS[lasts], whole: true }] : [])]
  // One word is what kind of request it is ("Read"), and nothing of what.
  const says = approval.asks !== undefined || /\s/.test(summary.trim()) || facts.length + filesystem.length + network.length > 0
  const whole = says && beside.length <= NAMED_LINES && all.every(one => one.whole)
  const text = all.map(one => one.line).filter(Boolean).join('\n')
  return { text: whole || /[Rr]eview it on the desk/.test(text) ? text : [text, CUT_SHORT].filter(Boolean).join('\n'), whole }
}

/**
 * One pending approval as the phone draws it, and the buttons it may press. Null for an approval a phone cannot
 * answer at all (a structured question), which the thread says in a sentence instead.
 */
export const assessApproval = (approval: Approval, cwd: string | null | undefined, context: ThreadContext, state: PhoneApprovalState = 'pending'): Assessment | null => {
  if (approval.type === 'userInput' || approval.type === 'elicitation') return null
  const hasSecret = context.hasSecret ?? NO_SECRET
  const options = approval.options
  const once = options.find(option => option.intent === 'approve' && !option.grant)
  const sessions = options.filter(option => option.intent === 'approveAlways' && (option.grant === 'session-tool' || option.grant === 'session-server'))
  const session = sessions.find(option => option.grant === 'session-tool') ?? sessions[0]
  const deny = options.find(option => option.intent === 'deny') ?? options.find(option => option.intent === 'cancel')
  let why = scrub(approval.reason ?? '', 200)

  let title: string, command: string, highRisk: boolean, readable = true, runsChecks = false, plainEdit = false, elsewhere = false, notice = true
  let files: PhoneWorkFileChange[] | undefined
  const shell = ((approval.type === 'command' && approval.kind !== 'stdin') ||
    (approval.type === 'permission' && approval.asks === 'command')) ? approval : undefined
  if (shell) {
    title = 'Run a command'
    const place = runsIn(shell.cwd, cwd, context.home, hasSecret)
    const view = (shell.unsaid && shell.unsaid !== 'input') || !shell.command?.trim() ? null : commandToApprove(shell.command, shell.cwd, context.home, hasSecret)
    readable = view?.whole === true && place.whole
    command = [view ? shownCommand(view) : shell.command === undefined ? 'Review the command on the desk.' : NO_COMMAND,
      place.whole || /[Rr]eview it on the desk/.test(place.line) ? place.line : `${place.line}\n${CUT_SHORT}`].filter(Boolean).join('\n')
    // Read from where it runs, and only as far as the session's own project goes.
    const kind = readable && !shell.unsaid && place.plain && shell.command !== undefined ? lowRiskCommandKind(shell.command, shell.cwd) : null
    highRisk = kind === null
    runsChecks = kind === 'run'
    elsewhere = place.line !== '' && !place.plain
    notice = place.line === ''
  } else if (approval.type === 'command') {
    // Typing into a program that is already running: what is typed may be a password, and is never shown.
    title = 'Type into a running command'
    readable = false
    command = `${commandTitle(approval.command)} (what is typed is hidden)`
    highRisk = true
  } else if (approval.type === 'permission' && approval.asks === 'tool') {
    title = TOOL_APPROVAL_TITLE
    // Read without what nobody sees in it. With such a character it is shown by its number, and decided on the desk.
    const given = [...(approval.facts ?? []).flatMap(fact => [fact.label, fact.value]), approval.reason ?? '']
    const unseen = given.some(text => betweenLines(text, withoutUnseen) !== betweenLines(text, part => part))
    const as = (change: (part: string) => string) => {
      const clean = (text: string): string => unseen ? betweenLines(text, change) : text
      const facts = (approval.facts ?? []).map(fact => ({ ...fact, label: clean(fact.label), value: clean(fact.value) }))
      return { facts, details: facts.map(fact => `${fact.label}: ${fact.value}`).join('\n'), reason: clean(approval.reason ?? '') }
    }
    const { facts, details, reason } = as(withoutUnseen)
    const whole = [details, reason].filter(Boolean).join('\n')
    // As with a command, the same assessment is used to draw the card and to take its answer.
    const [server, tool, args] = facts
    const fits = facts.length === 3 && server?.label === 'Server' && tool?.label === 'Tool' && args?.label === 'Arguments' &&
      /^[\w.-]+$/.test(server.value) && /^[\w.-]+$/.test(tool.value) && !!args.value &&
      facts.every(fact => fact.full === undefined) && whole.length <= TOOL_APPROVAL_LIMIT &&
      !TOOL_LOCAL_PATH.test(whole) && !hasSecret(whole) && scrubTextStrict(whole, TOOL_APPROVAL_LIMIT) === whole
    readable = fits && !unseen
    const numbered = unseen ? as(unseenByNumber) : null
    const shown = numbered && numbered.details.length + numbered.reason.length <= UNSEEN_SHOWN ? numbered : { details, reason }
    command = readable ? details : fits ? `${shown.details}\n${CUT_SHORT}` : 'Review the tool details on the desk.'
    why = fits ? shown.reason : ''
    highRisk = true
  } else if (approval.type === 'fileChange') {
    title = approval.changes.length ? `Change ${plural(approval.changes.length, 'file')}` : 'Change files'
    const named = changedFileLines(approval.changes, cwd, context.home, hasSecret)
    const opens = approval.grantRoot ? namedLine(approval.grantRoot, cwd, context.home, hasSecret) : null
    // What would be written, before it is: each file's path, its counts and the first lines of its change.
    const secret = keptFromCard(approval.changes, hasSecret), preview = secret ? null : approvalPreview(approval.changes, cwd)
    files = preview?.files
    // As with a command: what is not all on the card is not allowed from it.
    readable = preview?.hidden === false && !preview.missing && named.whole && opens?.whole !== false
    command = [named.line, ...(opens ? [`and write anywhere in ${opens.line} for this session`] : []), ...(readable ? [] : [notWhole(approval.changes, secret, preview)])].filter(Boolean).join('\n')
    notice = !approval.changes.some(change => change.kind.type === 'update' && change.kind.movePath)
    highRisk = !!approval.grantRoot || approval.changes.length === 0 || !approval.changes.every(change => changeIsLowRisk(change, cwd))
  } else if (approval.changes?.length && !approval.asks) {
    // An edit asked as a permission is the same question: which files, and what is written in them.
    title = `Change ${plural(approval.changes.length, 'file')}`
    const hidden = keptFromCard(approval.changes, hasSecret)
    const preview = hidden ? null : approvalPreview(approval.changes, cwd)
    // What the agent said it would do leads, as on the desk's card: a command can change a file too. A project path in it
    // is said from the project; a sentence this card would shorten or hide is decided on the desk.
    const shown = (text: string): { readonly line: string; readonly whole: boolean } => {
      const said = withUnseen(text.trim(), bare => scrubProjectText(bare, cwd ?? '', 200))
      const secret = hasSecret(text) || hasSecret(withoutUnseen(text)), whole = !secret && !holdsUnseen(text.trim()) && said === (cwd ? text.split(`${cwd}/`).join('') : text).trim()
      return { whole, line: secret ? shownCommand({ text: '', whole: false }) : whole ? said : `${said}\n${CUT_SHORT}` }
    }
    const says = shown(approval.summary)
    // What it asks for beside the change is said under it: a command is screened as any command is.
    const beside = (approval.facts ?? []).filter(fact => !namesChangedFile(fact, approval.changes!)).map(fact => {
      if (fact.label !== 'Command') {
        const { value, most } = pastCut(fact), one = factLine(fact.label, value, cwd, context.home, hasSecret), whole = one.whole && fact.full === undefined
        const line = upTo(one.line, most)
        return { line: whole || /[Rr]eview it on the desk/.test(line) ? line : `${line}\n${CUT_SHORT}`, whole }
      }
      const view = commandToApprove(fact.full ?? fact.value, cwd, context.home, hasSecret)
      return { line: `Command: ${shownCommand(view)}`, whole: view.whole }
    })
    const named = changedFileLines(approval.changes, cwd, context.home, hasSecret), shows = preview?.hidden === false && !preview.missing && named.whole
    readable = says.whole && shows && beside.every(one => one.whole)
    command = [says.line, named.line, ...beside.map(one => one.line), ...(shows ? [] : [notWhole(approval.changes, hidden, preview)])].join('\n')
    files = preview?.files
    plainEdit = isPlainEdit(approval, cwd)
    highRisk = true
  } else {
    title = approval.asks === 'action' || onlyReads(approval) ? 'Approve a step' : 'Change what the agent may do'
    if (approval.asks === 'action') {
      // A plugin's step carries its facts — what is uploaded, where — under the sentence, as the desk's card shows them.
      // Every character of both is seen before it is allowed: one the desk's card cut short, or one this card would
      // shorten or hide, is decided on the desk, where the whole of it can be opened.
      const facts = approval.facts ?? [], lines = facts.map(fact => `${fact.label}: ${fact.value}`), said = approval.summary.trim()
      command = scrubTextStrict([withUnseen(said, bare => scrubStrict(bare, STEP_SAID)), ...lines.map(line => withUnseen(line, bare => scrubStrict(bare, 120)))].join('\n'), 600)
      readable = said !== '' && facts.every(fact => fact.full === undefined) && lines.every(line => !holdsUnseen(line) && scrubStrict(line, 120) === line) && !holdsUnseen(said) && command === [said, ...lines].join('\n')
      if (!readable) command = `${command}\n${CUT_SHORT}`
    } else {
      ({ text: command, whole: readable } = namedRequest(approval, cwd, context.home, hasSecret))
      // Some agents say in these words what a tool is given: they are all on the card, or it is decided on the desk.
      why = scrub(approval.reason ?? '', REASON_SAID)
      if (readable && (approval.reason?.trim().length ?? 0) > REASON_SAID) {
        readable = false
        command = `${command}\n${CUT_SHORT}`
      }
      // A permission request can put its reason in the opening sentence.
      if (command.split('\n', 1)[0] === why || (readable && approval.reason?.trim() === approval.summary.trim())) why = ''
    }
    highRisk = true
  }

  if (approval.extraGrants?.length) {
    readable = false
    highRisk = true
    why = 'Extra permissions need review on the desk.'
  }
  if (approval.unsaid && readable) {
    readable = false
    highRisk = true
    command = [command, approval.unsaid === 'command' ? NO_COMMAND : approval.unsaid === 'input' ? NO_INPUT : approval.type === 'permission' ? NO_FILES : NOT_SENT].filter(Boolean).join('\n')
  }
  // The warning mark: every request that is not a plain command keeps it whenever it needs the closer look (typed
  // input, a write outside the project or over a secret, a deletion, a change of what the agent may do). An edit asked
  // as a permission goes without it where the same edit asked as a file change does, and is read whole (`isPlainEdit`).
  // A command keeps it only for what `commandNeedsCaution` names.
  const caution = highRisk && !(plainEdit && readable) && (!shell || shell.command === undefined || !readable || elsewhere || !!approval.extraGrants?.length || commandNeedsCaution(shell.command, shell.cwd))

  return {
    readable,
    runsChecks,
    notice,
    options: { ...(once ? { once } : {}), ...(session ? { session } : {}), ...(deny ? { deny } : {}) },
    turn: {
      type: 'approval', id: String(approval.id), title, who: context.seat, command, why, highRisk, caution, state,
      ...(files?.length ? { files } : {}),
      ...(Number.isFinite(approval.requestedAt) ? { requestedAt: approval.requestedAt } : {}),
      // Offered only where it is safe and the desk has the option: never for a high risk request.
      ...(!highRisk && readable && session ? { sessionGrant: scrub(session.label, 80) || 'Allow for this session' } : {}),
      ...(!readable || (!once && (highRisk || !session)) ? { allowAtDesk: true as const } : {}),
      // Nothing that outlives the session is ever offered: an agent's lasting rule can reach wider than the request
      // shown (a prefix the agent picks, in its global rules), which a phone cannot show. decisions.md, 2026-12-08.
      // A refusal that ends the turn says so, as the desk's button does, rather than reading as a plain Deny.
      ...(deny?.intent === 'cancel' ? { denyLabel: scrub(deny.label, 40) || 'Cancel turn' } : {}),
      ...(approval.type === 'permission' && approval.asks === 'tool' && deny ? { denyLabel: 'Decline' } : {}),
    },
  }
}

const MAY_HOLD_SECRET = 'Hidden: it may hold a secret. Review it on the desk.'
const PART_HIDDEN = 'Part of this is hidden here. Review it on the desk.'
const NOT_SENT = 'The agent did not send every change to show here. Review it on the desk.'
const NO_COMMAND = 'The agent did not say which command. Review it on the desk.'
const NO_INPUT = 'The agent left out a part of what it asks. Review it on the desk.'
const NO_FILES = 'The agent did not say which files. Review it on the desk.'
/** Why a card of a write does not say all of it. */
const notWhole = (changes: readonly FileChange[], secret: boolean, preview: { readonly missing: boolean } | null): string =>
  changes.length === 0 ? NO_FILES
    : secret ? MAY_HOLD_SECRET : changes.some(changeUnsaid) ? NOT_SENT
      : preview?.missing ? 'The desk has this change but can’t show it here. Review it on the desk.' : PART_HIDDEN
/** Whether a card shows no line of these changes: one is of a file that holds credentials, or has a secret in it. */
const keptFromCard = (changes: readonly FileChange[], hasSecret: (text: string) => boolean): boolean =>
  changes.some(change => ofCredentials(change) || withoutSecrets(change, inCode(change.path, hasSecret)) !== change.diff)

/** Files a write approval names, and lines of each, at most: enough to see what is written, short enough for a card. */
const PREVIEW_FILES = 3
const PREVIEW_LINES = 8

/** The first pending request's preview and the ID its conversation card carries. */
export const teamAskWords = (approval: Approval, cwd: string, context: ThreadContext): Omit<PhoneTeamAsk, 'member' | 'session'> => {
  const turn = assessApproval(approval, cwd, context)?.turn
  const question = turn ? null : questionCard(approval)
  const words = turn ? turn.command || turn.why : question?.questions[0]?.prompt
  const detail = words && words.length > 200 ? `${words.slice(0, 199).trimEnd()}…` : words
  const request = turn ? phoneApprovalId(turn.id) : question && questionCardsFit([question]) ? question.id : undefined
  return { title: turn?.title ?? 'Question for you', ...(detail ? { detail } : {}), ...(request ? { request } : {}) }
}

/**
 * A write approval's files as the phone draws a change: path, counts, and the first lines of each, so a person sees
 * which file and what goes into it before Allow. Counts stay whole; a file's lines past the preview are left out.
 * `hidden` is about every line, also the ones the card has no room for: one of them is kept back, or too many to read.
 * `missing` is a change with no line that can be read, or with fewer than it counts.
 */
const approvalPreview = (changes: readonly FileChange[], cwd: string | null | undefined): { readonly files: PhoneWorkFileChange[]; readonly hidden: boolean; readonly missing: boolean } => {
  let unread = false
  const all = changesWithHunks(changes, cwd ?? '', () => {}, () => { unread = true })
  const missing = changes.some(change => changeUnsaid(change) || !isWholeText(change) && !HUNK.test(change.diff) && change.diff.replace(MOVED_TO, '').trim() !== '') ||
    all.some(file => (['added', 'removed'] as const).some(kind => file[kind] !== file.hunks.reduce((sum, hunk) => sum + hunk.lines.filter(line => line.kind === (kind === 'added' ? 'add' : 'remove')).length, 0)))
  return { hidden: unread || all.some(file => file.hidden), missing: missing && !unread, files: all.slice(0, PREVIEW_FILES).map(file => {
    let left = PREVIEW_LINES
    const hunks: PhoneDiffHunk[] = []
    for (const hunk of file.hunks) {
      if (left <= 0) break
      const lines = hunk.lines.slice(0, left)
      left -= lines.length
      hunks.push({ header: hunk.header, lines })
    }
    return { ...file, hunks }
  }) }
}

// --------------------------------------------------------------------- the work

const TEXT_STEP_TITLE = 100

const seconds = (item: { durationMs?: number }): number | undefined =>
  item.durationMs === undefined ? undefined : Math.max(0, Math.round(item.durationMs / 1000))

const isUnifiedDeletion = (diff: string): boolean => /^(?:(?:diff --git |deleted file mode |index |--- |\+\+\+ )[^\n]*\n)*@@ -\d+(?:,\d+)? \+0(?:,0)? @@(?: |\r?(?:\n|$))/.test(diff)
/** Whether a change carries a file's own text, all of it added or gone, rather than a patch. */
const isWholeText = ({ kind, diff }: FileChange): boolean => kind.type === 'add' || (kind.type === 'delete' && !isUnifiedDeletion(diff))
/** Where in the file a patch's lines stand: without one, none of its lines can be read. */
const HUNK = /^@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@/m
/** The new name of a file, said once more under its patch. */
const MOVED_TO = /^Moved to: .+$/m
const contentLines = (text: string): string[] => text.match(/[^\n]*\n|[^\n]+$/g)?.map(line => line.replace(/\r?\n$/, '').replace(/\r$/, '')) ?? []

const countLines = (diff: string, kind: FileChange['kind']): { added: number; removed: number } => {
  if (kind.type === 'add' || kind.type === 'delete' && !isUnifiedDeletion(diff)) {
    const lines = contentLines(diff).length
    return kind.type === 'add' ? { added: lines, removed: 0 } : { added: 0, removed: lines }
  }
  let added = 0, removed = 0, inHunk = false
  for (const line of diff.split('\n')) {
    if (line.startsWith('@@')) { inHunk = true; continue }
    if (line.startsWith('diff --git ')) { inHunk = false; continue }
    if (!inHunk && (line.startsWith('+++') || line.startsWith('---'))) continue
    if (line.startsWith('+')) added++
    else if (line.startsWith('-')) removed++
  }
  return { added, removed }
}

const step = (id: string, kind: PhoneWorkStep['kind'], title: string, rest: Partial<PhoneWorkStep> = {}): PhoneWorkStep => ({
  id, kind, title, files: [], failed: false, output: [], todos: [], ...rest,
})

const boundedLine = (text: string, cwd: string, noteTruncated: () => void): string =>
  scrubProjectText(text, cwd, 300, noteTruncated)

const outputTail = (output: string, cwd: string, noteTruncated: () => void): string[] => {
  if (!output) return []
  const lines = output.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  if (lines.length > 40) noteTruncated()
  const shown: string[] = []
  let bytes = 2 // JSON array brackets
  for (const line of lines.slice(-40).reverse()) {
    const text = scrubOutput(line, cwd, 300, noteTruncated)
    const size = Buffer.byteLength(JSON.stringify(text), 'utf8') + (shown.length ? 1 : 0)
    if (bytes + size > 8192) { noteTruncated(); break }
    bytes += size
    shown.push(text)
  }
  return shown.reverse()
}

// Transcript updates keep unchanged items by reference. Keep just the scrubbed tail with each finished item.
const finishedTails = new WeakMap<CommandItem, { cwd: string; output: string; tail: readonly string[]; truncated: boolean }>()
const commandOutputTail = (item: CommandItem, cwd: string, noteTruncated: () => void): readonly string[] => {
  const output = item.output ?? ''
  if (!output || item.status === 'inProgress') return outputTail(output, cwd, noteTruncated)
  const kept = finishedTails.get(item)
  if (kept?.cwd === cwd && kept.output === output) {
    if (kept.truncated) noteTruncated()
    return kept.tail
  }
  let truncated = false
  const tail = Object.freeze(outputTail(output, cwd, () => { truncated = true }))
  finishedTails.set(item, { cwd, output, tail, truncated })
  if (truncated) noteTruncated()
  return tail
}

/** The opening of a cut-off command's step, which the phone reads as a sentence rather than a command. */
const CUT_OFF_RUN = 'Stopped before '

const commandStep = (item: CommandItem, cwd: string, noteTruncated: () => void, shown: CommandShown, turn: Turn): PhoneWorkStep => {
  if (stepWasStopped(item, turn)) {
    if (turn.unstartedItems?.includes(item.id)) return step(String(item.id), 'run', 'Not run · HarnessDesk quit', { detail: commandTitle(item.command) })
    return step(String(item.id), 'run', `${CUT_OFF_RUN}${commandTitle(item.command)} finished`, { output: commandOutputTail(item, cwd, noteTruncated) })
  }
  // Declined at its approval: it never ran. Said as the desk's row says it, never "Ran …".
  if (item.status === 'declined') return step(String(item.id), 'run', `Declined to run ${commandTitle(item.command)}`)
  const action = item.actions[0]
  const failed = typeof item.exitCode === 'number' ? item.exitCode !== 0 : item.status === 'failed'
  const common: Partial<PhoneWorkStep> = {
    ...(failed && action && ['read', 'listFiles', 'search'].includes(action.type) ? { detail: commandTitle(item.command), output: commandOutputTail(item, cwd, noteTruncated) } : {}),
    failed, ...(typeof item.exitCode === 'number' ? { exitCode: item.exitCode } : {}), ...(seconds(item) !== undefined ? { seconds: seconds(item)! } : {}),
  }
  if (action?.type === 'read') return step(String(item.id), 'read', `Read ${scrub(action.name, 60) || 'a file'}`, { ...common, files: [projectPath(action.path, cwd)] })
  if (action?.type === 'listFiles') return step(String(item.id), 'read', 'Listed files', common)
  if (action?.type === 'search') {
    // A standalone search with exit 1 and no diagnostics found no matches. Pipelines may fail for other reasons.
    const empty = item.exitCode === 1 && !item.output?.trim() && /^(?:rg|grep|git grep)\s+[^;&|\x60$<>\n]+$/.test((unwrapPhoneCommand(item.command, true) ?? item.command).trim())
    return step(String(item.id), 'search', 'Searched the code', empty ? { ...common, failed: false, detail: 'No matches' } : common)
  }
  const command = shown(item.command, item.cwd)
  return step(String(item.id), 'run', commandTitle(item.command), { ...common, ...(command ? { command } : {}), output: commandOutputTail(item, cwd, noteTruncated) })
}

/** A cut-off write's step: no counts, like a proposal, but not one — nothing waits on it now. */
const CUT_OFF_EDIT = 'Stopped before editing '
/** A declined one's, in the desk's words: no counts either, and nothing waits on it. */
const DECLINED_EDIT = 'Declined to '

/** An adapter can put a whole command or path in this field. Only names reach a phone. */
const toolTitle = (item: ToolCallItem, hasSecret: (text: string) => boolean): string => {
  const safeName = (name: string) => /^[a-z][a-z0-9_-]{0,79}$/i.test(name) && scrub(name, 80) === name && !hasSecret(name)
  if (!safeName(item.tool) || (item.source.kind === 'mcp' && !safeName(item.source.server))) return 'Used a tool'
  return transcriptToolTitle(item)
}

/** A question's step: what was asked, and what the person chose where the desk knows it. */
const questionStep = (id: string, asked: readonly { readonly question: string; readonly answer?: string }[]): PhoneWorkStep => {
  const detail = asked.length === 1 ? asked[0]!.answer : asked.map(one => [one.question, one.answer].filter(Boolean).join(' ')).join('\n')
  return step(id, 'run', asked.length === 1 ? `Asked: ${asked[0]!.question}` : `Asked: ${plural(asked.length, 'question')}`, detail ? { detail } : {})
}

/** The questions an agent's own question tool was called with, for a call whose answer the desk did not keep; none for any other tool. */
const questionsIn = (item: ToolCallItem): { question: string }[] => {
  const questions = item.source.kind === 'builtin' ? (item.args as { questions?: unknown } | null | undefined)?.questions : undefined
  if (!Array.isArray(questions) || !questions.every(one => typeof one?.question === 'string' && Array.isArray(one.options))) return []
  return questions.map(one => ({ question: scrub(one.question, QUESTION_SHOWN) || 'A question' }))
}

const stepOf = (item: AgentItem, cwd: string, noteTruncated: () => void, waiting: ReadonlySet<string>, turn: Turn, shown: CommandShown, hasSecret: (text: string) => boolean, answers: readonly AnsweredQuestion[]): PhoneWorkStep | null => {
  const id = String(item.id)
  switch (item.type) {
    // A command still waiting on its approval has not run: the approval's own line ("Wants to run") and card say it, so
    // a step here would read "Ran" beside them.
    case 'command': return item.status === 'inProgress' && waiting.has(id) ? null : commandStep(item, cwd, noteTruncated, shown, turn)
    case 'fileChange': {
      const merged = mergeChanges(item.changes, cwd)
      const target = merged.length === 1 ? basename(merged[0]!.path) : plural(merged.length, 'file')
      const action = item.changes.length > 0 && item.changes.every(change => change.kind.type === 'add') ? 'create' : 'edit'
      // A write still waiting on its approval is a proposal, not a change, as the desk's row says (#2355): no counts yet.
      if (item.status === 'inProgress' && waiting.has(id)) {
        // Before the agent has named a file there is nothing to count: never "Wants to edit 0 files".
        if (merged.length === 0) return step(id, 'edit', 'Wants to make changes', { files: [] })
        return step(id, 'edit', `Wants to ${action} ${target}`, { files: merged.map(file => file.path) })
      }
      if (item.status === 'declined') return step(id, 'edit', `${DECLINED_EDIT}${merged.length === 0 ? 'edit files' : `${action} ${target}`}`, { files: merged.map(file => file.path) })
      // A write the stop cut off before it landed (its approval declined by Stop) never happened: no "Edited" and no
      // counts, the same rule the turn's change card keeps (blind test round 24).
      if (turn && cutOffByStop(item, turn)) return step(id, 'edit', `${CUT_OFF_EDIT}${target}`, { files: merged.map(file => file.path) })
      const added = merged.reduce((sum, file) => sum + file.added, 0), removed = merged.reduce((sum, file) => sum + file.removed, 0)
      return step(id, 'edit', `Edited ${target}`, {
        files: merged.map(file => file.path), added, removed, failed: item.status === 'failed', ...(seconds(item) !== undefined ? { seconds: seconds(item)! } : {}),
      })
    }
    case 'toolCall': {
      if (waiting.has(id)) return null
      const row = phoneRowId(['tool', id])
      if (answers.length) return questionStep(row, answers.flatMap(one => one.asked))
      const questions = questionsIn(item)
      if (questions.length) return questionStep(row, cutOffByStop(item, turn) ? questions.map(one => ({ ...one, answer: 'Stopped before an answer.' })) : questions)
      const title = toolTitle(item, hasSecret)
      if (stepWasStopped(item, turn)) return step(row, 'run', `Stopped · ${title}`)
      return step(row, 'run', title, {
        failed: effectiveItemStatus(item) !== 'declined' && (effectiveItemStatus(item) === 'failed' || !!item.error), ...(seconds(item) !== undefined ? { seconds: seconds(item)! } : {}),
      })
    }
    case 'subagent': {
      const title = { spawn: 'Started a helper agent', send: 'Messaged a helper agent', wait: 'Waited for a helper agent', cancel: 'Stopped a helper agent' }[item.action] ?? 'Worked with a helper agent'
      return step(id, 'agent', title, { failed: item.status === 'failed' })
    }
    case 'webSearch': return step(id, 'search', 'Searched the web', { detail: scrub(item.query, 100), failed: item.status === 'failed' })
    case 'plan': {
      const detail = scrubText(item.text, 8000, noteTruncated)
      return step(id, 'todo', 'Wrote a plan', { detail })
    }
    case 'image': return step(id, 'read', item.generated ? 'Made an image' : 'Looked at an image')
    case 'reasoning': return step(id, 'thought', scrub(item.summary[0] ?? '', TEXT_STEP_TITLE) || 'Thinking')
    case 'assistantMessage': return item.phase === 'commentary' ? step(id, 'thought', scrub(item.text, TEXT_STEP_TITLE) || 'Thinking') : null
    case 'publication': {
      const what = { pullRequest: 'a pull request', issue: 'an issue', review: 'a review', comment: 'a comment', branch: 'a branch' }[item.reference.kind]
      const verb = { opened: 'Opened', updated: 'Updated', posted: 'Posted', merged: 'Merged' }[item.reference.action ?? 'opened'] ?? 'Looked at'
      return step(id, 'run', item.reference.action ? `${verb} ${what}` : `Looked at ${what}`)
    }
    default: return null
  }
}

const mergeChanges = (changes: readonly FileChange[], cwd: string): { path: string; added: number; removed: number }[] =>
  [...changedFiles(changes, cwd).values()]

/** A change's own file, whether its agent named it by its full path or from the project. */
const fileOf = (path: string, cwd: string): string => cwd && isAbsolute(path) ? relative(cwd, path) : path

/** One entry a file, by the file itself: two that would be shown alike stay two. */
const changedFiles = (changes: readonly FileChange[], cwd: string): Map<string, { path: string; added: number; removed: number }> => {
  const files = new Map<string, { path: string; added: number; removed: number }>()
  const shown = new Set<string>()
  for (const change of changes) {
    const file = fileOf(change.path, cwd)
    const counted = countLines(change.diff, change.kind)
    const known = files.get(file)
    if (known) { known.added += counted.added; known.removed += counted.removed; continue }
    const name = projectPath(change.path, cwd)
    let path = name
    for (let at = 2; shown.has(path); at++) path = `${name} (${at})`
    shown.add(path)
    files.set(file, { path, ...counted })
  }
  return files
}

/**
 * Parse only unified hunks; binary notices and absent diffs have no readable lines. A line is the file's own, or it
 * carries a mark where something was taken out and its file is `hidden` (`phone-code.ts`).
 */
const changesWithHunks = (changes: readonly FileChange[], cwd: string, noteTruncated: () => void, noteUnread = noteTruncated): PhoneWorkFileChange[] => {
  const byFile = new Map([...changedFiles(changes, cwd)].map(([key, file]) => [key, { ...file, hunks: [] as { header: string; lines: PhoneDiffLine[] }[] }]))
  const counts = new Map<string, number>()
  let total = 0
  for (const change of changes) {
    const file = byFile.get(fileOf(change.path, cwd))!
    let hunk: { header: string; lines: PhoneDiffLine[] } | undefined
    let old = 0, next = 0, oldLeft = 0, nextLeft = 0
    if (change.diff.includes('\0') || /^(?:Binary files |GIT binary patch)/.test(change.diff)) continue
    // Whole-file additions and deletions carry raw content; unified payloads keep their own numbering.
    const content = change.diff !== '' && isWholeText(change) ? contentLines(change.diff) : undefined
    const removing = change.kind.type === 'delete'
    const diff = content ? `${removing ? `@@ -1,${content.length} +0,0 @@` : `@@ -0,0 +1,${content.length} @@`}\n${content.map(line => `${removing ? '-' : '+'}${line}`).join('\n')}` : change.diff
    const lines = diff.split('\n')
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!.replace(/\r$/, '')
      if (line === '' && index === lines.length - 1) break
      const header = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line)
      if (header) {
        old = Number(header[1]); next = Number(header[3])
        oldLeft = Number(header[2] ?? 1); nextLeft = Number(header[4] ?? 1)
        hunk = { header: line, lines: [] }
        continue
      }
      if (!hunk || (oldLeft === 0 && nextLeft === 0)) continue
      const kind = line[0] === '+' ? 'add' : line[0] === '-' ? 'remove' : line[0] === ' ' || line === '' ? 'context' : null
      if (!kind) continue
      if ((kind !== 'add' && oldLeft <= 0) || (kind !== 'remove' && nextLeft <= 0)) { hunk = undefined; continue }
      const number = kind === 'remove' ? old : next
      if (kind !== 'add') { old++; oldLeft-- }
      if (kind !== 'remove') { next++; nextLeft-- }
      if ((counts.get(file.path) ?? 0) >= 400 || total >= 1500) { noteUnread(); continue }
      if (hunk.lines.length === 0) file.hunks.push(hunk)
      hunk.lines.push({ kind, number, text: line.slice(1) })
      counts.set(file.path, (counts.get(file.path) ?? 0) + 1)
      total++
    }
  }
  return [...byFile].map(([key, file]) => {
    const shown = codeLines(key, cwd)
    let hidden = false
    const read = (lines: readonly string[], kinds?: readonly PhoneDiffLine['kind'][]): string[] => shown(lines, kinds).map(line => {
      if (line.hidden) hidden = true
      if (line.cut) noteTruncated()
      return line.text
    })
    const hunks = file.hunks.map(({ header, lines }) => {
      const texts = read(lines.map(line => line.text), lines.map(line => line.kind))
      return { header: read([header])[0]!, lines: lines.map((line, index) => ({ ...line, text: texts[index]! })) }
    })
    return { ...file, hunks, ...(hidden ? { hidden: true as const } : {}) }
  })
}

/**
 * The fold's one line after its time: what the work amounted to, counted off the turn's items by the desktop's own
 * function (`turnWorkCounts`), so the phone and the desk say the same thing about the same turn. A write still waiting
 * on its approval is not counted there (it has not happened); the phone, which shows the waiting turn folded, says it
 * is wanted.
 */
const summaryOf = (items: readonly AgentItem[], steps: readonly PhoneWorkStep[], planWithNoToolCall: boolean): string => {
  const proposals = steps.filter(one => one.kind === 'edit' && one.added === undefined && ![CUT_OFF_EDIT, DECLINED_EDIT].some(opening => one.title.startsWith(opening)))
  const proposed = new Set(proposals.flatMap(one => one.files)).size
  const parts = [
    ...turnWorkCounts(items, planWithNoToolCall),
    proposed > 0 ? `wants to change ${plural(proposed, 'file')}` : proposals.length > 0 ? 'wants to make changes' : '',
  ].filter(Boolean)
  const text = parts.join(', ')
  return text === '' ? NOTHING_COUNTED : `${text[0]!.toUpperCase()}${text.slice(1)}`
}

/** A fold's summary when nothing it did is counted. */
const NOTHING_COUNTED = 'Worked'

/** A plan-writing tool call, read the way the desktop's fold reads one. */
const isPlanCall = (item: AgentItem): boolean => item.type === 'toolCall' && planOf(item.args) !== null

const planStep = (turn: Turn): PhoneWorkStep | null => {
  const plan: readonly PlanStep[] = turn.plan ?? []
  return plan.length === 0 ? null : step(`${turn.id}:plan`, 'todo', 'Plan', {
    todos: plan.slice(0, 20).map(one => ({ text: scrub(one.step, 120), done: one.status === 'completed', active: one.status === 'inProgress' })),
  })
}

const youOf = (item: Extract<AgentItem, { type: 'userMessage' }>, split: SplitText, noteTruncated: () => void, sent: ReadonlySet<string>, chatId: string, project: ThreadInput['projectAnswer']): PhoneWorkTurn | null => {
  // An adapter that peels the desk's envelope off a runtime's history leaves the block in `context`.
  const verified = [...split.injections, ...(item.context ?? [])].filter(block => isLeadMessageSource(block.label) && sent.has(leadMessageKey(chatId, wrapContext(block.label, block.text))))
  const source = verified.length ? [
    ...verified.map(block => leadMessageWords(block.text)),
    split.text,
  ].filter(Boolean).join('\n') : split.text
  const words = project?.(source, item, true)
  const text = words?.markdown ?? scrubText(source, undefined, noteTruncated)
  if (words?.truncated) noteTruncated()
  const attachments = item.content.flatMap((part: UserContent) => {
    if (part.type === 'image') return [scrub(part.name ?? 'Image', 60) || 'Image']
    if (part.type === 'localImage') return [scrub(basename(part.path), 60) || 'Image']
    return []
  })
  return text === '' && attachments.length === 0 ? null : { type: 'you', id: String(item.id), text, attachments, ...(words?.truncated ? { cut: true } : {}), ...(verified.length === 1 && split.text === '' && attachments.length === 0 ? { lead: { name: scrub(verified[0]!.label.slice(LEAD_MESSAGE_PREFIX.length), 60) } } : {}) }
}

const noticeRow = (id: string, text: string, noteTruncated: () => void): PhoneWorkTurn => {
  const safe = scrubText(text, undefined, noteTruncated)
  // Older phones read the note as Markdown. Keep the words literal.
  return { type: 'agent', id, notice: true, markdown: safe.replace(/[\\`*_~[\]<>&]/g, '\\$&') }
}

/** A reset time as the desk says it: the time today, or the weekday and time. */
const resetTime = (at: number): string => {
  const date = new Date(at)
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  return new Date().toDateString() === date.toDateString() ? time : `${date.toLocaleDateString(undefined, { weekday: 'short' })} ${time}`
}

/** A time the agent waited for the person. */
interface Wait { readonly from: number; readonly to: number }

/** Waits in order, those that overlap as one: two requests open at once are waited for once. */
const mergedWaits = (waits: readonly Wait[]): Wait[] => {
  const merged: { from: number; to: number }[] = []
  for (const { from, to } of [...waits].sort((a, b) => a.from - b.from)) {
    const last = merged.at(-1)
    if (last && from <= last.to) last.to = Math.max(last.to, to)
    else if (to > from) merged.push({ from, to })
  }
  return merged
}
const waitedIn = (waits: readonly Wait[], from: number, to: number): number =>
  waits.reduce((sum, wait) => sum + Math.max(0, Math.min(to, wait.to) - Math.max(from, wait.from)), 0)
/** When something that ran this long ended: an agent's own figure for a command leaves out the wait before it ran. */
const endedAfter = (waits: readonly Wait[], from: number, ran: number): number =>
  waits.reduce((end, wait) => wait.from < end && wait.to > from ? end + wait.to - Math.max(from, wait.from) : end, from + ran)

/** What the person was asked in one turn, in order: the answered asks and questions to show in it, and every time it waited for them. */
interface TurnAsks {
  readonly rows: readonly { readonly row: PhoneWorkTurn; readonly when?: number; readonly itemId?: string }[]
  readonly questions: readonly AnsweredQuestion[]
  readonly waits: readonly Wait[]
}

/**
 * How many of a turn's items had begun when something was asked in it, the item it is about among them. Whatever comes
 * before the first item with a time counts: those are the person's own words. Null in a turn kept without times.
 */
const begunBy = (items: readonly AgentItem[], when: number | undefined, itemId?: string): number | null => {
  const timed = items.findIndex(item => item.startedAt !== undefined)
  if (timed < 0 || when === undefined) return null
  return 1 + Math.max(timed - 1, items.findLastIndex(item => item.startedAt !== undefined && item.startedAt <= when), items.findIndex(item => String(item.id) === itemId))
}

/**
 * The rows with each answered ask after the last thing that had begun when it was asked, so it stands above the words
 * that came after it. A row is never split for one: an ask made while an answer was being written follows the whole
 * answer. `held[n]` is how many rows the turn's first `n` items fill. A turn kept without times shows its asks after it.
 */
const withAsks = (rows: readonly PhoneWorkTurn[], items: readonly AgentItem[], held: readonly number[], asks: TurnAsks['rows']): PhoneWorkTurn[] => {
  if (asks.length === 0) return [...rows]
  const before = new Map<number, PhoneWorkTurn[]>()
  for (const { row, when, itemId } of asks) {
    const begun = begunBy(items, when, itemId)
    const at = begun === null ? rows.length : held[begun]!
    before.set(at, [...before.get(at) ?? [], row])
  }
  return [...rows.flatMap((row, at) => [...before.get(at) ?? [], row]), ...before.get(rows.length) ?? []]
}

interface Timed { readonly id: string; readonly startedAt?: number; readonly completedAt?: number; readonly durationMs?: number }

function phoneError(message: string): string {
  if (/authentication required|not logged in/i.test(message)) return 'Authentication required. Sign in on the computer or choose another agent.'
  if (/trains on request data|allow paid endpoints that train/i.test(message)) {
    return 'This model requires sharing request data for training. Your privacy settings block it. Choose a different model.'
  }
  return scrub(message.replace(/\s*\{\s*"service"\s*:[\s\S]*$/u, ''), 300) || 'The request failed. Check the session on the computer.'
}

/** A phone's screen is narrow but has no other list of these files, so a sentence names more of them than the window's. */
const NOTE_NAMES = 10

const notesFor = (found: TurnNoteFacts, cwd: string): { text: string; paths: string[] }[] => {
  const shown = (paths: readonly string[] | undefined): string[] => (paths ?? []).map(path => projectPath(path, cwd))
  return turnNotes({ commits: found.commits, uncommitted: shown(found.uncommitted), before: shown(found.before) }, NOTE_NAMES)
    .map(({ text, paths }) => ({ text, paths: [...paths] }))
}

const turnsOf = (turn: Turn, cwd: string, noteTruncated: () => void, sent: ReadonlySet<string>, chatId: string, rowId: (kind: string, position: number) => string, latest: boolean, waiting: ReadonlySet<string>, asks: TurnAsks, onMessage: ThreadInput['onMessage'], projectAnswer: ThreadInput['projectAnswer'], shown: CommandShown, hasSecret: (text: string) => boolean, committed?: TurnNoteFacts): PhoneWorkTurn[] => {
  const turns: PhoneWorkTurn[] = []
  // `silent` is whether the last step is reasoning with nothing to read, so a run of them shows as one Thinking row, as the desk folds them.
  let fold: { id: string; position: number; steps: PhoneWorkStep[]; items: AgentItem[]; from: number; to: number; spent: number; silent: boolean } | null = null
  const waits = mergedWaits(asks.waits)
  // The time that is not work: waiting for the person, and waiting for a connection. One stretch that is both counts once.
  const idle = mergedWaits([...asks.waits, ...offlineSpans(turn, Date.now())])
  // How many rows hold the items before each one, a fold still open counted as the row it will be.
  let held: number[] = []
  // The turn's plan sits at the end of its first fold of work, or on its own where it did none.
  let plan = planStep(turn)
  const close = (): void => {
    if (!fold) return
    const planned = plan !== null && !turn.items.some(isPlanCall)
    if (plan) { fold.steps.push(plan); plan = null }
    const shown = fold.steps.slice(-FOLD_STEPS)
    if (shown.length < fold.steps.length) noteTruncated()
    const wall = fold.to > fold.from ? Math.round((fold.to - fold.from - waitedIn(idle, fold.from, fold.to)) / 1000) : 0
    // The steps' own figures stand in only where the fold has no span of its own: under a span that was all wait
    // they would put the wait back.
    turns.push({ type: 'work', id: rowId('work', fold.position), seconds: fold.to > fold.from ? wall : fold.spent, summary: summaryOf(fold.items, fold.steps, planned), steps: shown })
    fold = null
  }
  // -1 names a standalone plan; real item positions are always nonnegative.
  const into = (item: Timed, one: PhoneWorkStep, silent = false, position = -1, raw?: AgentItem): void => {
    fold ??= { id: item.id, position, steps: [], items: [], from: Infinity, to: 0, spent: 0, silent: false }
    if (raw) fold.items.push(raw)
    if (!(silent && fold.silent)) fold.steps.push(one)
    fold.silent = silent
    if (item.startedAt !== undefined) fold.from = Math.min(fold.from, item.startedAt)
    const end = item.completedAt ?? (item.startedAt !== undefined && item.durationMs !== undefined ? endedAfter(waits, item.startedAt, item.durationMs) : undefined)
    if (end !== undefined) fold.to = Math.max(fold.to, end)
    fold.spent += Math.round((item.durationMs ?? 0) / 1000)
  }
  const stoppedTurn = turnWasStopped(turn)
  // An answered question belongs to the step it was asked through. One with no step of its own gets one, in the work
  // around the moment it was asked; in a turn kept without times that is its last work, never under the answer.
  const itemIds = new Set(turn.items.map(item => String(item.id)))
  const callOf = (one: AnsweredQuestion): string | undefined => one.itemId === undefined || itemIds.has(one.itemId) ? one.itemId : one.itemId.replace(/#q\d+$/, '')
  const lastWork = turn.items.findLastIndex(item => item.type !== 'userMessage' && item.type !== 'assistantMessage')
  const ownStep = asks.questions.filter(one => !itemIds.has(callOf(one) ?? '')).map(one => ({ one, at: begunBy(turn.items, one.requestedAt) ?? (lastWork < 0 ? 1 : lastWork + 1) }))
  const askedBefore = (position: number): void => {
    for (const { one, at } of ownStep) if (at === position) into({ id: '' }, questionStep(phoneRowId(['question', String(turn.id), one.requestedAt, position]), one.asked), false, position)
  }
  for (const [position, item] of turn.items.entries()) {
    held.push(turns.length + (fold ? 1 : 0))
    askedBefore(position)
    if (item.type === 'userMessage') {
      close()
      const split = splitContextContent(item.content)
      for (const [index, block] of [...split.injections, ...(item.context ?? [])].entries()) {
        if (block.label !== JOB_NOTICE_SOURCE) continue
        const jobs = jobNoticeDetails(block.text).map(({ title, outcome }) => {
          // Scrub the title before a label's punctuation can make a path look like a regex literal.
          const name = scrubText(title)
          return name ? `${name}, ${outcome}` : outcome
        })
        const text = jobs.length ? `${JOB_NOTICE_SOURCE}: ${jobs.join(' · ')}` : JOB_NOTICE_SOURCE
        turns.push(noticeRow(rowId(`job-context:${index}`, position), text, noteTruncated))
      }
      const you = youOf(item, split, noteTruncated, sent, chatId, projectAnswer)
      if (you) {
        const id = rowId('you', position)
        turns.push({ ...you, id })
        onMessage?.(id, item.content)
      }
      continue
    }
    if (item.type === 'notice' && item.kind === JOB_NOTICE_KIND) {
      close()
      turns.push(noticeRow(rowId('job-note', position), item.text, noteTruncated))
      continue
    }
    if (item.type === 'notice' && (item.kind === QUEUED_SEND_UNCONFIRMED || item.kind === SERVER_PERMISSION_ENDED)) {
      close()
      turns.push(noticeRow(rowId(item.kind === SERVER_PERMISSION_ENDED ? 'server-permission-ended' : 'queued-send-unconfirmed', position), item.text, noteTruncated))
      continue
    }
    if (item.type === 'notice' && item.kind === AGENT_WORD_NOTICE) {
      close()
      turns.push(noticeRow(rowId('agent-word', position), item.text, noteTruncated))
      continue
    }
    if (item.type === 'assistantMessage' && item.phase !== 'commentary') {
      close()
      // The walkthrough's data is Review's to draw; the conversation says the words before it, on the desk and here.
      const text = turn.items.some(isWalkthroughPrompt) ? walkthroughChatText(item.text) || 'The walkthrough is in Review on the computer.' : item.text
      const answer = projectAnswer?.(text, item)
      const markdown = answer?.markdown ?? scrubText(text, undefined, noteTruncated)
      if (answer?.truncated) noteTruncated()
      if (markdown !== '') turns.push({ type: 'agent', id: rowId('agent', position), markdown, ...(answer?.truncated ? { cut: true } : {}) })
      continue
    }
    if (item.type === 'error') { close(); turns.push({ type: 'agent', id: rowId('agent', position), markdown: `Something went wrong: ${phoneError(item.message)}` }); continue }
    // A change of account, agent or model is never folded into the work: it stands as its own plain line, as the desk's marker does.
    if (item.type === 'carryOn') { close(); turns.push({ type: 'agent', id: rowId('agent', position), markdown: scrub(carryOnMarkerLine(item, resetTime), 300) }); continue }
    const one = stepOf(item, cwd, noteTruncated, waiting, turn, shown, hasSecret, asks.questions.filter(one => callOf(one) === String(item.id)))
    // The same rule that names the step Thinking.
    const silent = item.type === 'reasoning' && scrub(item.summary[0] ?? '', TEXT_STEP_TITLE) === ''
    // A stopped command or tool call has no completed work to count.
    const stopped = (item.type === 'command' || item.type === 'toolCall') && stepWasStopped(item, turn)
    const counted = stopped ? undefined : item
    if (one) into({ id: String(item.id), startedAt: item.startedAt, completedAt: item.completedAt, durationMs: item.durationMs }, one, silent, position, counted)
  }
  held.push(turns.length + (fold ? 1 : 0))
  askedBefore(turn.items.length)
  close()
  if (plan) { into({ id: `${turn.id}:plan` }, plan); close() }
  // A finished turn that is one fold of work is timed as the desk times it: the turn's own duration, not its steps'.
  const folded = turns.flatMap((one, index) => one.type === 'work' ? [index] : [])
  // A turn still going is timed by the same rule, so far: its one fold counted only its finished steps, so it read
  // "Worked for 8s" beside Stop and jumped to the turn's 20s at the end. The fold a running turn is still adding to
  // (its only one, or the one nothing follows yet) says it is running, so a reader words it as work under way.
  const working = turn.status === 'inProgress'
  // A stop without a recorded end cannot be timed from the moment someone reads it.
  const elapsed = stoppedTurn && turn.completedAt == null && turn.durationMs == null ? null : turnTimeMs(turn, Date.now())
  const span = turn.startedAt && turn.completedAt ? turn.completedAt - turn.startedAt : 0
  const paused = waitedIn(idle, turn.startedAt ?? 0, turn.completedAt ?? Date.now())
  const duration = span >= 1000 ? Math.max(span, elapsed ?? 0) : elapsed
  const took = folded.length !== 1 || duration == null ? null : Math.max(0, duration - paused)
  if (took !== null) turns[folded[0]!] = { ...turns[folded[0]!] as Extract<PhoneWorkTurn, { type: 'work' }>, seconds: Math.round(took / 1000) }
  if (!working && turn.status === 'completed' && folded.length === 0 && (elapsed ?? span) > 0) {
    const reply = turns.findIndex(row => row.type === 'agent' && !row.notice)
    if (reply >= 0) {
      turns.splice(reply, 0, { type: 'work', id: rowId('work', 0),
        seconds: Math.max(1, Math.round((Math.max(span, elapsed ?? 0) - paused) / 1000)), summary: NOTHING_COUNTED, steps: [] })
      held = held.map(rows => rows < reply ? rows : rows + 1)
    }
  }
  const open = !working ? undefined : folded.length === 1 ? folded[0] : turns.at(-1)?.type === 'work' ? turns.length - 1 : undefined
  if (open !== undefined) turns[open] = { ...turns[open] as Extract<PhoneWorkTurn, { type: 'work' }>, running: true }
  // What the turn changed, once, at its end: the files by their project path and the size of each change.
  // A change still in flight in a running turn is not applied yet; the desk's card leaves it out by the same rule (turn-view).
  // A change still marked in flight once the turn was stopped never landed either (Stop declines its approval),
  // unless it carries a completion time: then it landed, whatever status the runtime left on it.
  const files = screenedChanges(turn.items.flatMap(item => item.type === 'fileChange' && item.status !== 'failed' && item.status !== 'declined'
    && !(item.status === 'inProgress' && turn.status === 'inProgress') && !cutOffByStop(item, turn) ? item.changes : []), cwd, path => inCode(path, hasSecret), noteTruncated)
  // A stopped turn's last fold says it stopped. With nothing counted it read "Worked for 18s · Worked" (blind test
  // round 17); the desk's own fold says "Stopped after 18s · nothing was written" for the same turn. "Nothing was
  // written" is a claim about the whole turn, not the last fold: the desk folds a turn once, but the phone starts a
  // fold after each reply, so an edit that landed before the agent spoke sat in an earlier fold while the last one
  // said nothing was written above the turn's "1 file changed" card (blind test round 24).
  const last = folded.at(-1)
  if (last !== undefined && stoppedTurn) {
    const work = turns[last] as Extract<PhoneWorkTurn, { type: 'work' }>
    const summary = work.summary !== NOTHING_COUNTED ? `${work.summary}, then stopped` : files.length > 0 ? 'Stopped' : 'Stopped, nothing was written'
    turns[last] = { ...work, summary }
  }
  // The seconds leave out the time without a connection; the turn's last fold says how long that was, as the desk's line does.
  const wait = connectionWaitWords(turn, Date.now())
  const timed = wait === null ? -1 : turns.findLastIndex(one => one.type === 'work')
  if (timed >= 0) {
    const work = turns[timed] as Extract<PhoneWorkTurn, { type: 'work' }>
    // The phone knows a stopped fold by where these words stand, "Stopped" first or ", then stopped" last, so the
    // wait goes between them and never outside.
    const said = work.summary
    const summary = said === NOTHING_COUNTED ? wait!
      : said === 'Stopped' ? `Stopped, ${wait}`
        : said.startsWith('Stopped, ') ? `Stopped, ${wait}, ${said.slice('Stopped, '.length)}`
          : `${wait} · ${said}`
    turns[timed] = { ...work, summary }
  }
  if (files.length > 0) {
    const notes = committed ? notesFor(committed, cwd) : []
    turns.push({ type: 'changes', id: rowId('changes', 0), files, ...(notes.length ? { notes } : {}) })
  }
  // A stopped turn ends where it was cut, often mid-word; the desk's marker says so, and so does the phone's thread. Only the latest says how to carry on.
  // One that went on in another chat has its marker for that, which says why and where: nothing is left that went wrong.
  const wentOn = turn.items.some(item => item.type === 'carryOn' && item.phase === 'left')
  if (turn.status === 'failed' && !stoppedTurn && !wentOn && !turn.items.some(item => item.type === 'error')) {
    const reason = turn.error?.code === 'auth' || /authentication required|not logged in/i.test(turn.error?.message ?? '')
      ? 'Authentication required. Sign in on the computer or choose another agent.'
      : turn.error?.message ? phoneError(turn.error.message) : 'The agent stopped without a reply. Check the session on the computer.'
    turns.push({ type: 'agent', id: rowId('failure', 0), markdown: 'Something went wrong: ' + reason })
  }
  const stopped = stoppedTurnLine(turn, latest)
  if (stopped) turns.push({ type: 'agent', id: rowId('stopped', 0), markdown: scrub(stopped, 300) })
  return withAsks(turns, turn.items, held, asks.rows)
}

/** Files that hold credentials wherever they are: a checkout has the person's own beside what an agent wrote. */
const CREDENTIAL_PATH = /(^|\/)([^/]*\.env|\.env[^/]*|\.ssh|\.aws|\.kube|\.docker|\.gnupg|\.npmrc|\.netrc|\.pgpass|\.htpasswd)(\/|$)/i
export const holdsCredentials = (path: string): boolean => CREDENTIAL_PATH.test(path) || namesSecret(path)
/** Longer than this, a hunk is left out rather than searched for a secret. */
const SCREENED_HUNK = 256 * 1024
/** A patch without the hunks that may hold a secret, judged on its heading and lines as written: scrubbed ones hide only what they know. */
export const withoutSecretHunks = (diff: string, hasSecret: (text: string) => boolean): string =>
  diff.split(/^(?=@@ )/m).filter(part => !part.startsWith('@@ ') ||
    (part.length <= SCREENED_HUNK && !hasSecret(part.split('\n').map((line, at) => at === 0 ? line.replace(/^@@.*?@@ ?/, '') : line.slice(1)).join('\n')))).join('')

/** Whether a change is of a file that holds credentials, was one before, or becomes one. */
const ofCredentials = ({ path, kind, diff }: FileChange): boolean =>
  [path, kind.type === 'update' ? kind.movePath : undefined, movedFrom(diff)].some(name => !!name && holdsCredentials(name))
/** The general screen for lines of a file: a program that looks a token up (`token = await getToken()`) has no secret in it. */
const inCode = (path: string, hasSecret: (text: string) => boolean) => (text: string): boolean =>
  hasSecret(text) && hasSecret(withoutLookups(path, text.split('\n')).join('\n'))
/** What of a change has no secret in it. A file's whole text has no hunks, so it goes or stays as one. */
const withoutSecrets = (change: FileChange, hasSecret: (text: string) => boolean): string =>
  !isWholeText(change) ? withoutSecretHunks(change.diff, hasSecret) : change.diff.length > SCREENED_HUNK || hasSecret(change.diff) ? '' : change.diff

/**
 * Changes as a device is sent them. Every file is listed with all its counts, but no line of one that holds
 * credentials, or of a hunk with a secret in it, is sent, and such a file says so. `inFile` judges a hunk by the file it
 * is of, where a kind of file is read more closely.
 */
const screenedChanges = (changes: readonly FileChange[], cwd: string, inFile: (path: string) => (text: string) => boolean, noteTruncated: () => void): PhoneWorkFileChange[] => {
  const files = [...changedFiles(changes, cwd)]
  const keptBack = new Set<string>()
  const kept = changes.map(change => {
    const diff = ofCredentials(change) ? '' : withoutSecrets(change, inFile(change.path))
    if (diff.length < change.diff.length) { noteTruncated(); keptBack.add(fileOf(change.path, cwd)) }
    return { ...change, diff }
  })
  return changesWithHunks(kept, cwd, noteTruncated).map((file, index) => {
    const [name, counts] = files[index]!
    return { ...file, ...counts, ...(keptBack.has(name) ? { hidden: true as const } : {}) }
  })
}

/** A session's change read from its checkout, drawn and bounded as a turn's own change is: this one has files no agent ever reported. */
export const checkoutChanges = (files: readonly { readonly path: string; readonly diff: string }[], cwd: string, hasSecret: (text: string) => boolean, budget = THREAD_BYTES,
  inFile: (path: string) => (text: string) => boolean = path => inCode(path, hasSecret)): PhoneSessionChanges => {
  let truncated = false
  // A file Git lists twice (one that became a link) is one entry, so each entry is screened by its own path.
  const byPath = new Map<string, string>()
  for (const { path, diff } of files) byPath.set(path, (byPath.get(path) ?? '') + diff)
  const all = screenedChanges([...byPath].map(([path, diff]) => ({ path, diff, kind: { type: 'update' } })), cwd, inFile, () => { truncated = true })
  const fitted = fitChanges({ type: 'changes', id: '', files: all }, budget)
  const shown = fitted?.type === 'changes' ? fitted.files : []
  const lines = (list: readonly PhoneWorkFileChange[]) => list.reduce((sum, file) => sum + file.hunks.reduce((count, hunk) => count + hunk.lines.length, 0), 0)
  return { files: shown, ...(truncated || shown.length < all.length || lines(shown) < lines(all) ? { truncated: true } : {}) }
}

/** Leave room below the relay's 1 MiB encrypted-frame ceiling, including wire framing. */
const THREAD_BYTES = 512 * 1024
const jsonBytes = (value: unknown): number => Buffer.byteLength(JSON.stringify(value), 'utf8')
const questionCardsFit = (cards: readonly PhoneQuestionCard[]): boolean => jsonBytes(cards) <= 32_000

const fitChanges = (turn: Extract<PhoneWorkTurn, { type: 'changes' }>, budget: number): PhoneWorkTurn | null => {
  const files = turn.files.map(file => ({ ...file, hunks: [] as PhoneDiffHunk[] }))
  let bytes = jsonBytes({ ...turn, files })
  if (bytes > budget) return null
  for (let i = 0; i < files.length; i++) {
    const file = files[i]!
    for (const hunk of turn.files[i]!.hunks) {
      const lines: PhoneDiffLine[] = []
      const headerBytes = jsonBytes({ header: hunk.header, lines }) + (file.hunks.length ? 1 : 0)
      for (const line of hunk.lines) {
        const cost = jsonBytes(line) + (lines.length ? 1 : headerBytes)
        if (bytes + cost > budget) return { ...turn, files }
        if (!lines.length) file.hunks.push({ header: hunk.header, lines })
        lines.push(line)
        bytes += cost
      }
    }
  }
  return { ...turn, files }
}

/** A long text as short as every text was before a conversation's were sent whole; anything else as it is. */
const shortened = (turn: PhoneWorkTurn): PhoneWorkTurn => {
  if (turn.type === 'you' && turn.text.length > TEXT_LIMIT) return { ...turn, text: endAtBlock(turn.text, TEXT_LIMIT), cut: true }
  if (turn.type === 'agent' && !turn.notice && turn.markdown.length > TEXT_LIMIT) return { ...turn, markdown: endAtBlock(turn.markdown, TEXT_LIMIT), cut: true }
  return turn
}

const boundThread = (thread: PhoneWorkThread, noteTruncated: () => void): PhoneWorkThread => {
  if (jsonBytes(thread) <= THREAD_BYTES) return thread
  noteTruncated()
  const shown: PhoneWorkTurn[] = []
  let budget = THREAD_BYTES - jsonBytes({ ...thread, turns: [] })
  let newest = true
  // Long texts give way before turns do: the newest is whole, the others are short so that more turns fit, and what room is left makes them whole again.
  const texts: { readonly at: number; readonly whole: PhoneWorkTurn; readonly more: number }[] = []
  for (const turn of [...thread.turns].reverse()) {
    const small = shortened(turn)
    const short = small !== turn && newest && jsonBytes(turn) + 1 <= budget ? turn : small
    if (small !== turn) newest = false
    const bytes = jsonBytes(short) + (shown.length ? 1 : 0)
    if (bytes <= budget) {
      if (short !== turn) texts.push({ at: shown.length, whole: turn, more: jsonBytes(turn) - jsonBytes(short) })
      shown.push(short); budget -= bytes
      continue
    }
    if (turn.type === 'changes') {
      const fitted = fitChanges(turn, budget - (shown.length ? 1 : 0))
      if (fitted) { shown.push(fitted); budget -= jsonBytes(fitted) + 1 }
    }
    break
  }
  for (const { at, whole, more } of texts) if (more <= budget) { shown[at] = whole; budget -= more }
  return { ...thread, turns: shown.reverse() }
}

/** How many waiting replies a thread lists, and how much of each one's words. */
const QUEUE_SHOWN = 20, QUEUE_TEXT = 600

/**
 * A session's waiting messages as a phone lists them: each one's own words with any context envelope taken out
 * (scrubbed like transcript text), or what it carries when it has none, and when it goes. Null while nothing waits.
 */
export const phoneQueue = (queue: SessionQueue, now: number, seat: boolean): PhoneWorkQueue | null => {
  if (queue.messages.length === 0 && !queue.unconfirmedSend) return null
  const replies = queue.messages.slice(0, QUEUE_SHOWN).map((message): PhoneQueuedReply => {
    const split = splitContextContent(message.input)
    const photos = message.input.filter(part => part.type === 'image' || part.type === 'localImage').length
    const named = message.input.flatMap(part => part.type === 'mention' || part.type === 'skill' ? [scrub(part.name, 60)] : []).filter(Boolean)
    const text = scrubText(split.text, QUEUE_TEXT) ||
      (photos > 0 ? (photos === 1 ? 'A photo' : `${photos} photos`) : '') ||
      named.join(', ') ||
      (split.injections.some(block => isLeadMessageSource(block.label)) ? 'A message from the Lead' : 'Context only')
    return {
      id: message.id, rev: String(message.rev ?? 0), text,
      ...(photos > 0 ? { photos } : {}),
      ...(message.sendAt !== undefined && message.sendAt > now ? { sendAt: message.sendAt } : {}),
      ...(message.state === 'sending' ? { sending: true as const } : {}),
      ...(seat && message.person && message.state === 'queued' ? { canDiscard: true as const } : {}),
    }
  })
  return {
    ...(queue.status === 'paused' ? { held: scrub(queue.reason ?? '', 200) || 'The turn did not finish.' } : {}),
    ...(queue.delivering ? { delivering: true as const } : {}),
    replies,
    ...(queue.messages.length > replies.length ? { more: queue.messages.length - replies.length } : {}),
  }
}

export interface ThreadInput {
  /** The session's waiting messages, already projected (`phoneQueue`). */
  readonly queue?: PhoneWorkQueue
  readonly onMessage?: (row: string, content: readonly UserContent[]) => void
  /** An agent's answer as this reader is sent it, or (`own`) what the person wrote; `item` is the message it is in. Without it both are short, as the Lead reads them. */
  readonly projectAnswer?: (text: string, item: AgentItem, own?: true) => { readonly markdown: string; readonly truncated: boolean }
  readonly leadControl?: LeadChatControl
  /** The session's permission controls (`phoneSessionPermissions`), already projected. */
  readonly permissions?: readonly PhoneSessionPermission[]
  /** The model the session is on, by the name its own list gives it (`phoneSessionModel`). */
  readonly model?: string
  /** What it can change to, where it can. */
  readonly changeModel?: PhoneSessionModel
  readonly id: string
  readonly session: Session
  readonly running: boolean
  /** The turn that runs, already named for a phone (`phoneTurnId`). */
  readonly turn?: string
  /** The turn that is over and whose sub-agents still work where Stop reaches them, named the same way. */
  readonly helpersOf?: string
  /** The project's folder name, as the sessions list says it. */
  readonly project: string | null
  /** The linked worktree of the project it works in (`worktreeFacts`), already projected. */
  readonly place?: Pick<PhoneWorkThread, 'worktree' | 'branch'>
  /** The title the sessions list shows, which the desk keeps; the agent's own read may not carry one. */
  readonly title?: string | null
  /** Whether somebody gave it that title (`SessionSummary.named`). */
  readonly named?: true
  /** The opening the sessions list keeps: the person's first words, held from the moment they were sent. */
  readonly opening?: string | null
  readonly pending: readonly Approval[]
  readonly questionOptions?: boolean
  readonly questionWaitOver?: (id: Approval['id']) => boolean
  /** Approvals answered lately, in the order they were, already projected: the last ones are shown, and none of them was work. */
  readonly decided: readonly DecidedAsk[]
  /** The questions the person answered in this conversation, as the desk kept them (`answeredQuestion`), oldest first. */
  readonly answers?: readonly AnsweredQuestion[]
  /** What the desk found beside the commits of a turn's work, by the agent's id for the turn. */
  readonly committed?: ReadonlyMap<string, TurnNoteFacts>
}

/** An answered approval, with the source turn it was asked in and the item it was about, when the agent named them. */
export interface DecidedAsk { readonly turn: PhoneApprovalTurn; readonly turnId?: string; readonly itemId?: string }

/** How many answered approvals a thread shows. */
const SHOW_DECISIONS = 20

/**
 * The turn something was asked in: the one the agent named, else the last that had started by then; -1 for neither. Of
 * several of one name it is the last that had started by then.
 */
const askedIn = (turns: readonly Turn[], turnId: string | undefined, when: number | undefined): number => {
  const begun = (turn: Turn): boolean => typeof turn.startedAt === 'number' && when !== undefined && turn.startedAt <= when
  const named = (turn: Turn): boolean => turnId !== undefined && String(turn.id) === turnId
  const both = turns.findLastIndex(turn => named(turn) && begun(turn))
  if (both >= 0) return both
  const byName = turns.findLastIndex(named)
  return byName >= 0 ? byName : turns.findLastIndex(begun)
}

/**
 * What was asked in each source turn. An answered ask whose turn is not known stays after the conversation; one of a
 * turn before the first shown is left out with that turn. A request still waiting is time waited, up to now.
 */
const placeAsks = (turns: readonly Turn[], first: number, decided: readonly DecidedAsk[], answers: readonly AnsweredQuestion[], pending: readonly Approval[]): { readonly at: (index: number) => TurnAsks; readonly rest: PhoneWorkTurn[] } => {
  const rows = new Map<number, TurnAsks['rows'][number][]>(), waits = new Map<number, Wait[]>(), questions = new Map<number, AnsweredQuestion[]>(), rest: PhoneWorkTurn[] = []
  const waited = (index: number, from: number | undefined, to: number | undefined): void => {
    if (index >= first && from !== undefined && to !== undefined) waits.set(index, [...waits.get(index) ?? [], { from, to }])
  }
  const asked = (ask: DecidedAsk): number => ask.turn.requestedAt ?? ask.turn.decidedAt ?? 0
  for (const ask of decided) waited(askedIn(turns, ask.turnId, ask.turn.requestedAt), ask.turn.requestedAt, ask.turn.decidedAt)
  // The call a question was asked through is in the agent's own history too, whatever that names the turn. It says which
  // turn only where one alone holds it: an agent can count its calls anew each turn, and then the turn it was asked in keeps it.
  const calls = new Map<string, Set<number>>()
  if (answers.length) for (const [index, turn] of turns.entries()) for (const item of turn.items) {
    if (item.type === 'toolCall') calls.set(String(item.id), (calls.get(String(item.id)) ?? new Set()).add(index))
  }
  for (const one of answers) {
    const holders = [...calls.get(one.itemId ?? '') ?? calls.get(one.itemId?.replace(/#q\d+$/, '') ?? '') ?? []]
    const known = one.turnId !== undefined && turns.some(turn => String(turn.id) === one.turnId)
    const index = holders.length === 1 && !known ? holders[0]! : askedIn(turns, one.turnId, one.requestedAt)
    questions.set(index, [...questions.get(index) ?? [], one])
    waited(index, one.requestedAt, one.decidedAt)
  }
  for (const one of pending) waited(askedIn(turns, one.turnId === undefined ? undefined : String(one.turnId), one.requestedAt), one.requestedAt, Date.now())
  for (const ask of decided.slice(-SHOW_DECISIONS).sort((a, b) => asked(a) - asked(b))) {
    const row = { ...ask.turn, id: phoneApprovalId(ask.turn.id) }
    const index = askedIn(turns, ask.turnId, ask.turn.requestedAt)
    if (index < 0) rest.push(row)
    else if (index >= first) rows.set(index, [...rows.get(index) ?? [], { row, when: ask.turn.requestedAt, itemId: ask.itemId }])
  }
  return { at: index => ({ rows: rows.get(index) ?? [], questions: questions.get(index) ?? [], waits: waits.get(index) ?? [] }), rest }
}

export const buildThread = (input: ThreadInput, context: ThreadContext): PhoneWorkThread => {
  const { session } = input
  const omittedSourceTurns = Math.max(0, session.turns.length - RECENT_TURNS)
  let truncated = omittedSourceTurns > 0
  const sent = new Set(input.leadControl?.sent ?? [])
  const occurrences = new Map<string, number>()
  const turns: PhoneWorkTurn[] = []
  // The items a pending approval belongs to, matched as the desk's rows match them.
  // An item whose own run waits on an approval. A stdin approval asks to type into a command that is already running,
  // so that command has run and keeps its step.
  const asked = placeAsks(session.turns, omittedSourceTurns, input.decided, input.answers ?? [], input.pending)
  // A step is a record of what ran, not a question someone must decide: unlike an approval it holds back any line
  // that names a credential or sets a variable, where a secret's value would sit in plain words.
  const shown: CommandShown = (command, cwd) => {
    if (CREDENTIAL_WORD.test(command) || /(?:^|\s)[A-Za-z_][A-Za-z0-9_]*=\S/.test(command)) return null
    const view = commandForApproval(command, cwd, context.home, context.hasSecret ?? NO_SECRET)
    return view.whole && view.text.length <= FOLD_COMMAND_LIMIT ? view.text : null
  }
  const waiting = new Set(input.pending.flatMap(approval =>
    approval.itemId !== undefined && !(approval.type === 'command' && approval.kind === 'stdin') ? [String(approval.itemId)] : []))
  for (const [index, turn] of session.turns.entries()) {
    const sourceId = String(turn.id)
    const occurrence = occurrences.get(sourceId) ?? 0
    occurrences.set(sourceId, occurrence + 1)
    if (index < omittedSourceTurns) continue
    // The source ID can be long; hash it once per selected turn, not once per projected row.
    const turnIdentity = phoneRowId(['turn', sourceId, occurrence])
    turns.push(...turnsOf(turn, session.cwd, () => { truncated = true }, sent, input.id,
      (kind, position) => phoneRowId(['source', turnIdentity, kind, position]), index === session.turns.length - 1, waiting, asked.at(index), input.onMessage, input.projectAnswer, shown, context.hasSecret ?? NO_SECRET, input.committed?.get(sourceId)))
  }
  if (session.status.type === 'error' && session.turns.at(-1)?.status !== 'failed' &&
      !session.turns.at(-1)?.items.some(item => item.type === 'error')) {
    const message = session.status.message ?? ''
    const reason = /authentication required|not logged in/i.test(message)
      ? 'Authentication required. Sign in on the computer or choose another agent.'
      : message ? phoneError(message) : 'The session failed. Check the computer for details.'
    turns.push({ type: 'agent', id: phoneRowId(['session-error']), markdown: 'Something went wrong: ' + reason })
  }
  const last = session.turns.at(-1)
  if (!input.running && !input.pending.length && session.status.type !== 'error' && last?.status === 'completed' &&
      last.items.length && last.items.every(item => item.type === 'userMessage') && !last.plan && !last.diff) {
    turns.push({ type: 'agent', id: phoneRowId(['missing-reply']), markdown: 'No reply was saved. No further details are available for this request.' })
  }
  // The sessions list's own project, so a row and its conversation never name two.
  const { project } = input
  const asks: PhoneWorkTurn[] = []
  const cards: PhoneQuestionCard[] = []
  let question = false
  const pendingCounts = new Map<string, number>()
  for (const approval of input.pending) {
    const raw = String(approval.id)
    const occurrence = pendingCounts.get(raw) ?? 0
    pendingCounts.set(raw, occurrence + 1)
    const assessed = assessApproval(approval, session.cwd, context)
    if (assessed) asks.push({ ...assessed.turn, id: phoneApprovalId(raw, occurrence) })
    else {
      const card = questionCard(approval, input.questionOptions, input.questionWaitOver?.(approval.id))
      if (card && cards.length < 4 && questionCardsFit([...cards, card])) cards.push(card)
      else question = true
    }
  }
  const usage = session.usage?.total
  const usedTokens = usage && Number.isFinite(usage.inputTokens) && Number.isFinite(usage.cachedInputTokens) && Number.isFinite(usage.outputTokens)
    ? Math.max(0, usage.inputTokens - usage.cachedInputTokens) + usage.outputTokens : undefined
  const result: PhoneWorkThread = {
    ...(cards.length ? { questions: cards } : {}),
    ...(usedTokens !== undefined ? { usedTokens } : {}),
    ...(session.usage?.contextWindow && typeof session.usage.contextUsed === 'number' ? { context: { used: session.usage.contextUsed, size: session.usage.contextWindow } } : {}),
    ...(session.historyPending ? { historyPending: true } : {}),
    ...(input.leadControl ? { leadChatHolder: input.leadControl.holder } : {}),
    id: input.id,
    title: scrub(sessionLabel(titledAs({ preview: session.preview || firstAsk(session) || input.opening }, input.title == null ? session : input), '')) || 'Untitled',
    ...(project ? { project } : {}),
    ...input.place,
    agent: { name: context.seat, ...(context.agent ? { agent: context.agent } : {}), ...(input.model ? { model: input.model } : {}), ...(context.brand ? { brand: context.brand } : {}) },
    status: input.pending.length > 0 ? 'asksYou' : input.running ? 'running' : 'done',
    ...(input.turn ? { turn: input.turn } : {}),
    ...(input.helpersOf ? { helpersOf: input.helpersOf } : {}),
    turns: [
      ...turns,
      ...asked.rest,
      // Unsupported or oversized requests stay on the computer.
      ...(question ? [{ type: 'agent', id: phoneRowId(['question']), markdown: 'The agent asked a question. Answer it on the desk.' } as const] : []),
      ...asks,
    ],
    ...(input.permissions?.length ? { permissions: input.permissions } : {}),
    ...(input.changeModel ? { model: input.changeModel } : {}),
    ...(input.queue ? { queue: input.queue } : {}),
  }
  const bounded = boundThread(result, () => { truncated = true })
  return Object.defineProperty(bounded, projectionKey, { value: { omittedSourceTurns, truncated } satisfies ThreadProjection })
}
