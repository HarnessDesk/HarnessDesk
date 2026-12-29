import type {
  HarnessDeskAccountStatus, HostMethodName, HostParams, HostResult, PhoneDeviceKind, PhoneDeviceView, PhoneLinkState, PhoneRelayState, PhoneStartsView, PhoneTier, WireNotification,
} from '@harnessdesk/protocol'
import { renderUnicodeCompact } from 'uqr'
import { WebSocket } from 'ws'

import { assistantsCommand } from './managed-assistants.js'
import { stepsCommand } from './managed-steps.js'
import { startedBy } from './own-agents.js'

/**
 * `harnessdesk-host phone …` and `harnessdesk-host account …`: what Settings › Mobile and the account page do, for a
 * machine with no window. Each runs beside the host, reaches it over loopback with the private token its status file
 * holds, and asks for the same wire methods the window does, so nothing here is a second authority.
 */

export const PHONE_USAGE = `  phone on|off              Let phones pair and connect, or stop (off until you turn it on)
  phone pair                Show a pairing code, then ask before the phone is let in
  phone list                Paired phones and phones waiting for an answer
  phone allow|deny <id>     Answer a waiting phone
  phone remove <id>         Forget a phone and end its connection
  phone sign-ins <id> on|off  Let a paired phone sign this machine's agents in
  phone flows on|off        Let paired phones start a saved Flow, or stop (off until you turn it on)
  phone repair              Turn Mobile and Lead off after a change that did not finish`
export const ACCOUNT_USAGE = `  account status            The HarnessDesk account of this host
  account sign-in           Show the page and code that sign this host in
  account cancel            End a sign-in that is waiting
  account sign-out          Sign this host out (--local-only when the account cannot be reached)
  account reachable on|off  Let your phone reach this host away from its network`

export interface CommandIo {
  readonly write: (text: string) => void
  /** Whether a person is at the other end: a QR is drawn and questions are asked only then. */
  readonly interactive: boolean
  readonly ask: (question: string) => Promise<string>
  /** How wide the terminal is, where it is known. */
  readonly columns?: number
  readonly now?: () => number
}

/** One connection to the running host, as a window has it. */
export class HostConnection {
  #id = 0
  #closed: Error | null = null
  readonly #waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>()
  readonly #listeners = new Set<(notification: WireNotification | null) => void>()

  private constructor(private readonly socket: WebSocket) {
    socket.on('message', data => {
      let message: { id?: unknown; ok?: unknown; result?: unknown; error?: { message?: unknown }; method?: unknown }
      try { message = JSON.parse(String(data)) as typeof message } catch { return }
      if (typeof message.id === 'number') {
        const waiting = this.#waiting.get(message.id)
        this.#waiting.delete(message.id)
        if (message.ok === true) waiting?.resolve(message.result)
        else waiting?.reject(new Error(typeof message.error?.message === 'string' ? message.error.message : 'The host refused the request.'))
      } else if (typeof message.method === 'string') this.#tell(message as unknown as WireNotification)
    })
    const gone = () => {
      if (this.#closed) return
      this.#closed = new Error('The host stopped before it answered.')
      for (const waiting of this.#waiting.values()) waiting.reject(this.#closed)
      this.#waiting.clear()
      this.#tell(null)
    }
    socket.on('close', gone)
    socket.on('error', gone)
  }

  static async open(host: { readonly port: number; readonly token: string }): Promise<HostConnection> {
    const socket = new WebSocket(`ws://127.0.0.1:${host.port}/ws?token=${host.token}`, { handshakeTimeout: 10_000 })
    // The first message, the host's snapshot, can arrive with the handshake, so the listeners are on before it ends.
    const connection = new HostConnection(socket)
    await new Promise<void>((resolve, reject) => {
      socket.once('open', resolve)
      socket.once('error', () => reject(new Error('The host did not answer. Check its status and try again.')))
    })
    return connection
  }

  #tell(notification: WireNotification | null): void {
    for (const listener of [...this.#listeners]) listener(notification)
  }

  call<M extends HostMethodName>(method: M, params: HostParams<M>): Promise<HostResult<M>> {
    if (this.#closed) return Promise.reject(this.#closed)
    const id = ++this.#id
    return new Promise((resolve, reject) => {
      this.#waiting.set(id, { resolve: value => resolve(value as HostResult<M>), reject })
      this.socket.send(JSON.stringify({ id, method, params }))
    })
  }

  /** Hears what the host announces, and null once when it goes away. */
  onNotification(listener: (notification: WireNotification | null) => void): () => void {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  close(): void { this.#closed ??= new Error('The connection is closed.'); this.socket.close() }
}

/** Names come from phones and from the account service, so nothing that moves a cursor or hides text reaches a terminal. */
export const printable = (text: string, max = 80): string =>
  [...text.normalize('NFC').replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, ' ').replace(/\s+/g, ' ').trim()].slice(0, max).join('')

const TIER_WORDS: Readonly<Record<PhoneTier, string>> = { read: 'read', run: 'run', answer: 'answer', screen: 'use apps', signIn: 'sign agents in' }
const RELAY_WORDS: Readonly<Record<PhoneRelayState, string>> = {
  off: 'off', connecting: 'connecting', connected: 'connected', unreachable: 'the relay cannot be reached',
  replaced: 'another copy of this host took over', refused: 'the account no longer lets this host in',
  unavailable: 'the account offers no connection right now',
}
/** A length, not a clock time: a server's clock is often set to another zone than the person's. */
const minutesLeft = (at: number) => { const n = Math.max(1, Math.round((at - Date.now()) / 60_000)); return `${n} minute${n === 1 ? '' : 's'}` }
const usageError = (usage: string): never => { throw new Error(`Usage: harnessdesk-host <command>\n\n${usage}`) }
const yes = (answer: string) => /^y(es)?$/i.test(answer.trim())

/** What a device is called when it gave no name of its own, and the head its kind is listed under. */
const KIND_WORDS: Readonly<Record<PhoneDeviceKind, { readonly one: string; readonly many: string }>> = {
  phone: { one: 'Phone', many: 'Paired phones' }, browser: { one: 'Browser', many: 'Browsers' }, assistant: { one: 'Assistant', many: 'Assistants' },
}
const kindOf = (device: { readonly kind?: PhoneDeviceKind }): PhoneDeviceKind => device.kind ?? 'phone'
const called = (device: { readonly name: string; readonly kind?: PhoneDeviceKind }): string => printable(device.name) || KIND_WORDS[kindOf(device)].one

/** What the phone's own screen shows while it waits, so the person can compare before they allow it. An assistant shows none. */
const shows = (one: { readonly deviceId: string; readonly kind?: PhoneDeviceKind }): string =>
  kindOf(one) === 'assistant' ? '' : ` Its screen shows ${printable(`${one.deviceId.slice(0, 4)} ${one.deviceId.slice(4, 8)}`)}.`

const startsLeft = (starts: PhoneStartsView): string => `${starts.remaining} of ${starts.dailyStarts} starts left today`

const phoneLine = (device: PhoneDeviceView): string =>
  `  ${device.id}\n    ${called(device)} (${device.tiers.map(tier => TIER_WORDS[tier]).join(', ') || 'nothing'}), ${
    device.route === 'nearby' ? 'connected on this network' : device.route === 'account' ? 'connected through your account'
      : device.lastSeenAt === null ? 'not seen yet' : `last seen ${new Date(device.lastSeenAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`}\n`

export const phoneSummary = (state: PhoneLinkState, starts?: PhoneStartsView): string => {
  if (!state.enabled) return 'Phone access is off. Turn it on with "harnessdesk-host phone on".\n'
  let text = `Phone access is on, port ${state.port ?? 'unknown'}. Away from this network: ${RELAY_WORDS[state.relay]}.\n`
  if (starts) text += `Starting a saved Flow from a phone: ${starts.mayStart ? `on, ${startsLeft(starts)}` : 'off'}.\n`
  // One that is gone asks nothing any more; the window's dialog is where that is read and closed.
  const waiting = state.pending.filter(one => one.left !== 'gone')
  if (waiting.length > 0) {
    text += 'Waiting for your answer:\n' + waiting.map(one => `  ${one.id}\n    ${called(one)}${kindOf(one) === 'phone' ? '' : ` (${KIND_WORDS[kindOf(one)].one.toLowerCase()})`}${one.left ? '. It is not connected now.' : shows(one) && `.${shows(one)}`}\n`).join('')
  }
  // Each kind under its own head: a browser or an assistant is not a phone, and holds less than one.
  const listed = (kind: PhoneDeviceKind) => state.devices.filter(device => kindOf(device) === kind)
  text += listed('phone').length > 0 ? '' : 'No phone is paired.\n'
  return text + (['phone', 'browser', 'assistant'] as const).filter(kind => listed(kind).length > 0)
    .map(kind => `${KIND_WORDS[kind].many}:\n${listed(kind).map(phoneLine).join('')}`).join('')
}

/** An id as listed, or its first characters when only one entry starts with them. */
const pick = <T extends { readonly id: string }>(entries: readonly T[], id: string | undefined, none: string): T => {
  if (!id) throw new Error('Name one by its id. "harnessdesk-host phone list" shows them.')
  const exact = entries.find(entry => entry.id === id)
  const found = exact ? [exact] : id.length >= 4 ? entries.filter(entry => entry.id.startsWith(id)) : []
  if (found.length > 1) throw new Error('More than one id starts with that. Give more of it.')
  if (!found[0]) throw new Error(none)
  return found[0]
}

/** How long a phone the person allowed has to be kept: it is one write away. */
const PAIRED_WITHIN_MS = 30_000
/** How long a used code may have no phone asking before this stops waiting for one. */
const ASKS_WITHIN_MS = 5_000
const DESK_FULL = 'This machine already has the most phones it allows. Remove one with "harnessdesk-host phone remove <id>", then make a new code.'
/** Why a yes let nobody in: the question still stands at the desk with its phone's link down, or it is over. */
const notLetIn = (still: PhoneLinkState['pending'][number] | undefined): string =>
  !still || still.left === 'gone' ? 'That phone stopped waiting. Make a new code and try again.'
    : still.left === 'full' ? DESK_FULL
      : `That phone is not connected now, so it was not allowed. Open HarnessDesk on it and try the same code again, then run "harnessdesk-host phone allow ${still.id}", or make a new code.`
const NOT_PAIRED = 'No paired phone has that id. "harnessdesk-host phone list" shows them.'
const withSignIn = (tiers: readonly PhoneTier[], on: boolean): PhoneTier[] => [...tiers.filter(tier => tier !== 'signIn'), ...(on ? ['signIn' as const] : [])]

/** The code as a picture, drawn light on dark whatever the terminal's own colours are, so a camera reads it. */
const qr = (url: string): string =>
  renderUnicodeCompact(url, { ecc: 'L', border: 2 }).split('\n').map(line => `\u001b[97;40m${line}\u001b[0m`).join('\n')

const pair = async (host: HostConnection, io: CommandIo): Promise<number> => {
  const now = io.now ?? Date.now
  let state = await host.call('phone/state', {})
  if (!state.enabled) throw new Error('Phone access is off. Turn it on with "harnessdesk-host phone on".')
  // Heard from before the code exists, so a phone that is quick with it is not missed.
  let wake = () => {}
  let gone = false
  const stop = host.onNotification(notification => {
    if (notification === null) gone = true
    else if (notification.method === 'phone/changed') state = notification.params
    else return
    wake()
  })
  try {
    const known = new Set(state.devices.map(device => device.id))
    const madeAt = now()
    const code = await host.call('phone/pairing', {})
    if (io.interactive) io.write(`${qr(code.url)}\n\n`)
    io.write(`${code.url}\n\nScan the code with the HarnessDesk app on your phone, or open the link there. It works once, for ${minutesLeft(code.expiresAt)}.\n`)
    const reach = code.addresses.map(address => `${address.host}:${address.port}`)
    io.write(reach.length > 0 ? `The phone has to reach ${reach.join(' or ')}${code.away ? ', or be signed in to the same HarnessDesk account' : ''}.\n`
      : code.away ? 'The phone has to be signed in to the same HarnessDesk account.\n' : 'This machine has no network address a phone could use.\n')
    if (!io.interactive) {
      io.write('Then answer the phone: "harnessdesk-host phone list", and "harnessdesk-host phone allow <id>".\n')
      return 0
    }
    const earlier = state.pending.filter(one => one.code !== code.id), others = earlier.filter(one => !one.left).length
    // It may be the very phone this code is for, so it is not called another one, nor said to be waiting.
    if (earlier.some(one => one.left && one.left !== 'gone')) io.write('\nA phone that showed an earlier code is not connected now. "harnessdesk-host phone list" shows it.\n')
    if (others > 0) io.write(`\n${others === 1 ? 'Another phone is' : `${others} other phones are`} waiting for an answer from an earlier code. "harnessdesk-host phone list" shows ${others === 1 ? 'it' : 'them'}.\n`)
    io.write('\nWaiting for the phone. Press Ctrl-C to stop waiting; the code stays valid.\n')
    const answered = new Set<string>()
    let allowed: { readonly id: string; readonly before: number | undefined; readonly at: number } | null = null
    let usedAt: number | null = null
    for (;;) {
      if (gone) throw new Error('The host stopped.')
      if (!state.enabled) throw new Error('Phone access was turned off.')
      // A phone that pairs again is in the list from last time until its new record is kept, with what it could do then.
      const paired = allowed === null ? undefined : state.devices.find(device => device.id === allowed?.id && device.createdAt !== allowed.before)
      if (paired) {
        io.write(`Paired "${printable(paired.name) || 'Phone'}".\n`)
        if (yes(await io.ask('Let it sign this machine\'s agents in too? [y/N] '))) {
          const kept = state.devices.find(device => device.id === paired.id)
          if (!kept) { io.write('That phone was removed meanwhile.\n'); return 1 }
          await host.call('phone/device/update', { device: kept.id, tiers: withSignIn(kept.tiers, true) })
          io.write('It can sign agents in. Take that back with "harnessdesk-host phone sign-ins <id> off".\n')
        }
        return 0
      }
      if (allowed !== null && now() - allowed.at > PAIRED_WITHIN_MS) throw new Error('The phone went away before it was paired. Make a new code and try again.')
      // Only the phone that showed this code: the person is looking at that one, and another may be waiting too.
      const asking: PhoneLinkState['pending'][number] | undefined = state.pending.find(one => one.code === code.id && one.left !== 'gone' && !answered.has(one.id))
      if (asking) {
        answered.add(asking.id)
        const again = known.has(asking.deviceId) ? ' again' : ''
        const agreed = yes(await io.ask(`Allow "${printable(asking.name) || 'Phone'}"${again}?${shows(asking)} It can read, run and answer what agents do here. [y/N] `))
        // The phone's own wait may have ended while the question stood, or its link: it cannot be let in then.
        const standing = () => state.pending.find(one => one.id === asking.id)
        const refused = () => { io.write(`${notLetIn(standing())}\n`); return 1 }
        if (!standing() || (agreed && standing()?.left)) return refused()
        const before = state.devices.find(device => device.id === asking.deviceId)?.createdAt
        state = await host.call(agreed ? 'phone/allow' : 'phone/deny', { id: asking.id })
        if (!agreed) { io.write('Not allowed.\n'); return 1 }
        // The link can drop as the yes is on its way: the desk then answers with the question still there.
        if (standing()) return refused()
        allowed = { id: asking.deviceId, before, at: now() }
        continue
      }
      const used = state.usedCodes.includes(code.id)
      if (state.replacedCodes.includes(code.id)) throw new Error('A newer pairing code replaced this one.')
      const left = code.expiresAt - now()
      if (!used && allowed === null && left <= 0) throw new Error('The code ended before a phone used it.')
      if (used && allowed === null) {
        if (state.refusals.some(one => one.reason === 'desk-full' && one.at >= madeAt)) throw new Error(DESK_FULL)
        usedAt ??= now()
        if (now() - usedAt > ASKS_WITHIN_MS) throw new Error('The phone that used this code is not waiting for an answer. "harnessdesk-host phone list" shows what is paired. Make a new code to try again.')
      }
      await new Promise<void>(resolve => {
        // The phone behind a used code asks at once, so a short look is enough.
        const timer = setTimeout(resolve, used || allowed !== null ? 1000 : Math.min(left, 60_000))
        wake = () => { clearTimeout(timer); resolve() }
      })
    }
  } finally { stop() }
}

export const phoneCommand = async (host: HostConnection, args: readonly string[], io: CommandIo): Promise<number> => {
  const [verb = 'list', id, value] = args
  const most = verb === 'sign-ins' ? 3 : ['allow', 'deny', 'remove', 'flows'].includes(verb) ? 2 : 1
  if (args.length > most) usageError(PHONE_USAGE)
  const state = () => host.call('phone/state', {})
  switch (verb) {
    case 'list': {
      const features = await host.call('app/features/read', {})
      if (features.problem) io.write(`${features.problem.message}\nRun "harnessdesk-host phone repair".\n`)
      io.write(phoneSummary(await state(), await host.call('phone/starts/get', {})))
      return 0
    }
    case 'on': case 'off': {
      await host.call('app/features/set', { feature: 'mobile', enabled: verb === 'on' })
      const now = await state()
      io.write(verb === 'off' ? 'Phone access is off. Paired phones stay paired and cannot connect.\n'
        : `Phone access is on, port ${now.port ?? 'unknown'}, and stays on when the host starts again.\nPair a phone with "harnessdesk-host phone pair".\n`)
      return 0
    }
    case 'repair':
      await host.call('app/features/repair', {})
      io.write('Mobile and Lead are off. Turn phone access on again with "harnessdesk-host phone on".\n')
      return 0
    case 'pair': return pair(host, io)
    case 'allow': case 'deny': {
      const waiting = pick((await state()).pending.filter(one => one.left !== 'gone'), id, 'No phone with that id is waiting. "harnessdesk-host phone list" shows them.')
      const after = await host.call(verb === 'allow' ? 'phone/allow' : 'phone/deny', { id: waiting.id })
      const still = after.pending.find(one => one.id === waiting.id)
      if (still) throw new Error(notLetIn(still))
      io.write(`${verb === 'allow' ? 'Allowed' : 'Not allowed'}: "${called(waiting)}".\n`)
      return 0
    }
    case 'remove': {
      const device = pick((await state()).devices, id, NOT_PAIRED)
      const after = await host.call('phone/revoke', { device: device.id })
      if (after.devices.some(one => one.id === device.id)) throw new Error('That phone could not be removed.')
      io.write(`Removed "${called(device)}". Its connection has ended.\n`)
      return 0
    }
    case 'sign-ins': {
      if (value !== 'on' && value !== 'off') return usageError(PHONE_USAGE)
      const device = pick((await state()).devices, id, NOT_PAIRED)
      if (kindOf(device) !== 'phone') throw new Error(`Only a phone can sign agents in. "${called(device)}" is ${kindOf(device) === 'browser' ? 'a browser' : 'an assistant'}.`)
      await host.call('phone/device/update', { device: device.id, tiers: withSignIn(device.tiers, value === 'on') })
      io.write(`"${printable(device.name) || 'Phone'}" ${value === 'on' ? 'can sign this machine\'s agents in' : 'can no longer sign agents in here'}.\n`)
      return 0
    }
    case 'flows': {
      if (id !== 'on' && id !== 'off') return usageError(PHONE_USAGE)
      const { revision } = await host.call('phone/starts/get', {})
      const now = await host.call('phone/starts/set', { revision, mayStart: id === 'on' })
      io.write(now.mayStart ? `A paired phone can start a saved Flow here, in a project that is open on this host. It runs as a new Team. ${startsLeft(now)}.\n`
        : 'A paired phone can no longer start a saved Flow here. What it started goes on.\n')
      return 0
    }
    default: return usageError(PHONE_USAGE)
  }
}

const accountSummary = (status: HarnessDeskAccountStatus): string => {
  const problem = status.error ? `${printable(status.error, 400)}\n` : ''
  if (status.status === 'pending' && status.pending) return `Waiting for you to approve this host. Open ${status.pending.verifyUrl}\nCheck that the page shows ${printable(status.pending.userCode)}.\n${problem}`
  if (status.status !== 'signedIn') return `This host is not signed in to a HarnessDesk account.\n${problem}`
  const name = status.account?.email ?? status.account?.name
  return `Signed in${name ? ` as ${printable(name)}` : ''}. This host is "${printable(status.desk.name)}".\nReachable from your phone away from this network: ${status.desk.reachable ? 'on' : 'off'}.\n${problem}`
}

const signIn = async (host: HostConnection, io: CommandIo): Promise<number> => {
  let status = await host.call('account/status', {})
  if (status.status === 'signedIn') { io.write(accountSummary(status)); return 0 }
  let wake = () => {}
  let gone = false
  const stop = host.onNotification(notification => {
    if (notification === null) gone = true
    else if (notification.method === 'account/changed') status = notification.params.status
    else return
    wake()
  })
  try {
    status = await host.call('account/signIn', {})
    if (status.status === 'pending' && status.pending) {
      io.write(`Open this page on any device and sign in:\n\n  ${status.pending.verifyUrl}\n\nCheck that it shows ${printable(status.pending.userCode)}, then approve. It works for ${minutesLeft(status.pending.expiresAt * 1000)}.\n`)
    }
    while (status.status === 'pending') {
      if (gone) throw new Error('The host stopped.')
      await new Promise<void>(resolve => { wake = resolve; if (gone || status.status !== 'pending') resolve() })
    }
    if (status.status !== 'signedIn') throw new Error(status.error ? printable(status.error, 400) : 'The sign-in ended before it was approved.')
    io.write(accountSummary(status))
    if (!status.desk.reachable) io.write('To reach it from your phone anywhere, run "harnessdesk-host account reachable on".\n')
    return 0
  } finally { stop() }
}

const accountCommand = async (host: HostConnection, args: readonly string[], io: CommandIo, localOnly: boolean): Promise<number> => {
  const [verb = 'status', value] = args
  if (args.length > (verb === 'reachable' ? 2 : 1) || (localOnly && verb !== 'sign-out')) usageError(ACCOUNT_USAGE)
  switch (verb) {
    case 'status': io.write(accountSummary(await host.call('account/status', {}))); return 0
    case 'sign-in': return signIn(host, io)
    case 'cancel': io.write(accountSummary(await host.call('account/cancel', {}))); return 0
    case 'sign-out': io.write(accountSummary(await host.call('account/signOut', localOnly ? { localOnly: true } : {}))); return 0
    case 'reachable': {
      if (value !== 'on' && value !== 'off') return usageError(ACCOUNT_USAGE)
      io.write(accountSummary(await host.call('account/setReachable', { reachable: value === 'on' })))
      if (value === 'on' && !(await host.call('phone/state', {})).enabled) io.write('Phone access itself is off. Turn it on with "harnessdesk-host phone on".\n')
      return 0
    }
    default: return usageError(ACCOUNT_USAGE)
  }
}

export const managedCommand = async (options: {
  readonly host: { readonly port: number; readonly token: string; readonly pid: number } | null
  readonly command: 'phone' | 'account' | 'assistants' | 'steps'
  readonly args: readonly string[]
  readonly localOnly?: boolean
  readonly io: CommandIo
}): Promise<number> => {
  const { host } = options
  if (!host) throw new Error('The host is not running. Start it with "harnessdesk-host start".')
  const connection = await HostConnection.open(host)
  try {
    return options.command === 'phone' ? await phoneCommand(connection, options.args, options.io)
      : options.command === 'steps' ? await stepsCommand({ host: connection, io: options.io, args: options.args, openedByHost: () => startedBy(host.pid) })
      : options.command === 'assistants' ? await assistantsCommand({ host: connection, io: options.io, args: options.args })
      : await accountCommand(connection, options.args, options.io, options.localOnly === true)
  } finally { connection.close() }
}
