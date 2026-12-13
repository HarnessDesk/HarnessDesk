import { accountDisplayName, type AccountIdentity } from '@harnessdesk/protocol'
import { tintForRuntimeBrand } from '../design/identity'
import { brandForRuntime } from './brands'
import { planLabel } from './usage'

import type { Account, AccountStatus, RuntimeId, RuntimeInfo } from '@harnessdesk/protocol'

/**
 * The account is the unit, not the agent.
 *
 * Two Codex accounts are two rows everywhere — sidebar, composer, header
 * strip, menu bar — and what tells them apart is a nickname you set and a ring
 * colour, never the brand mark, which stays the agent's. The mark answers
 * "which runtime is this"; a user-chosen picture would destroy that answer at
 * 22px, which is why there is a ring rather than an avatar upload.
 */

export const TINTS = ['blue', 'green', 'amber', 'violet', 'rose'] as const
export type Tint = (typeof TINTS)[number]

export interface AccountPrefs {
  /** What you call it. Empty or absent falls back to the identity itself. */
  readonly nickname?: string
  readonly tint?: Tint
  /** The usage lane to promote in summaries for this account. */
  readonly pinLaneId?: string
}

/** Every account's preferences, keyed by `accountKey`. */
export type AccountPrefsMap = Readonly<Record<string, AccountPrefs>>

/** The account represented by one usage report, when its identity is known. */
export const accountForUsage = (
  runtime: RuntimeId,
  accountLabel: string | null | undefined,
  accounts: Readonly<Partial<Record<RuntimeId, AccountStatus>>>,
): Account | undefined => {
  const known = accounts[runtime]?.accounts ?? []
  const label = accountLabel?.trim() ?? ''
  return label
    ? known.find((entry) => entry.label?.trim() === label)
    : known.length === 1
      ? known[0]
      : undefined
}

/** Preferences for the account represented by one usage report. */
export const prefsForUsage = (
  runtime: RuntimeId,
  accountLabel: string | null | undefined,
  accounts: Readonly<Partial<Record<RuntimeId, AccountStatus>>>,
  prefs: AccountPrefsMap,
): AccountPrefs | undefined => {
  const account = accountForUsage(runtime, accountLabel, accounts)
  return account ? prefs[accountKey(runtime, account)] : undefined
}

/**
 * A stable name for one account.
 *
 * Built from the runtime plus the runtime's own two fields rather than from
 * an index: a list that reorders itself must not rename everybody's accounts.
 * Session ids are unique only per agent, so the runtime has to be in the key
 * — the same reasoning as session keys.
 */
export const accountKey = (runtime: RuntimeId, account: Account): string =>
  `${runtime}:${account.kind}:${account.label}`

/**
 * The ring an account gets before anyone picks one.
 *
 * Derived from the key so it is stable across restarts and so two accounts of
 * one agent almost never open in the same colour — which is the whole point of
 * the ring. A tiny string hash is enough; nothing here needs to be uniform.
 */
export const defaultTint = (key: string): Tint => {
  let hash = 0
  for (let index = 0; index < key.length; index += 1) {
    hash = (hash * 31 + key.charCodeAt(index)) | 0
  }
  return TINTS[Math.abs(hash) % TINTS.length] as Tint
}

export const tintOf = (key: string, prefs: AccountPrefsMap): Tint =>
  prefs[key]?.tint ?? defaultTint(key)

/**
 * What to call this account on screen.
 *
 * A nickname wins. Without one, an email is cut at the @ — "olivia@acme.dev"
 * is an identity, "olivia" is a name — and anything else is shown as the
 * runtime wrote it.
 */
export const accountName = (
  account: Account,
  prefs: AccountPrefs | undefined,
  /** The agent's own name, which stands in for a person the runtime cannot name. */
  agent?: string,
  /**
   * Settings › General › Hide account addresses. A nickname is shown as it
   * was typed, except that while addresses are hidden one typed as an address
   * is cut at the @ like the address itself.
   */
  hide = false,
): string => {
  const nickname = prefs?.nickname?.trim()
  if (nickname) return hide && nickname.includes('@') ? nickname.slice(0, nickname.indexOf('@')) || nickname : nickname
  if (account.anonymous && agent) return agent
  const label = account.label ?? ''
  const email = account.email ?? (label.includes('@') ? label : null)
  if (email) return email.slice(0, email.indexOf('@'))
  return label
}

/**
 * The HarnessDesk account's own name, under the same switch: a name that is
 * itself an address (some providers name you by your login) is cut at the @
 * while addresses are hidden, and the email is never the fallback then.
 */
export const shownDeskName = (account: AccountIdentity | null | undefined, hide: boolean): string | null =>
  accountDisplayName(account, hide)

/**
 * An account as a row writes it: as the runtime wrote it, or — while
 * Settings › General › Hide account addresses is on — by name only, its
 * nickname or the address cut at the @. Every surface that names an account
 * from a usage report or a sign-in goes through here, so the switch is one
 * rule rather than a promise each screen keeps on its own.
 */
export const shownAccountLabel = (
  runtime: RuntimeId,
  label: string,
  view: {
    readonly hideAccountAddresses?: boolean
    readonly accountsByRuntime: Readonly<Partial<Record<RuntimeId, AccountStatus>>>
    readonly accountPrefs: AccountPrefsMap
  },
): string => {
  if (!view.hideAccountAddresses) return label
  const account = accountForUsage(runtime, label, view.accountsByRuntime) ?? ({ kind: 'oauth', label } as unknown as Account)
  return accountName(account, prefsForUsage(runtime, label, view.accountsByRuntime, view.accountPrefs), undefined, true)
}

/**
 * The plan an account is on, by name: the adapter's label when it gave one,
 * otherwise the raw id made readable (`max` → "Max"). A key account's
 * `planType` is where the key is read from, a sentence, so it is left as is.
 */
export const accountPlan = (account: Account): string | null => {
  if (account.planLabel) return account.planLabel
  if (account.kind === 'apiKey' || account.kind === 'externalKey') return account.planType ?? null
  return planLabel(account.planType ?? null)
}

/** The line under the name: who it really is, and on what plan. */
export const accountIdentity = (account: Account): string =>
  [account.email ?? account.label, accountPlan(account)].filter(Boolean).join(' · ')

/**
 * Where this account's credential home is, shortened for display.
 *
 * Codex keeps one credential in `~/.codex/auth.json`, so two accounts cannot
 * share it: each extra one runs over a home of its own, which mirrors the real
 * home in symlinks so the sessions stay shared and only the credential is
 * apart. The host says where that is; this only shortens it.
 */
export const credentialHome = (info: RuntimeInfo): string | null => {
  const home = info.slot?.home ?? info.presentation.configLocation ?? null
  return home === null ? null : home.replace(/^\/Users\/[^/]+/, '~').replace(/^\/home\/[^/]+/, '~')
}

/** Brand faces keep their colour; account rings still use tintOf and preferences. */
export const runtimeTint = (runtime: Parameters<typeof brandForRuntime>[0] | undefined) =>
  tintForRuntimeBrand(runtime ? brandForRuntime(runtime) ?? runtime.presentation.name : '')

/**
 * What to call a runtime in a list that may hold several of one agent.
 *
 * With one account the agent's own name is the answer and nothing is appended
 * — "OpenAI Codex". With two, the name alone names neither, so the account
 * rides along: "OpenAI Codex · olivia". Derived here rather than sent by the
 * host, because the nickname that wins is a preference the host never sees.
 */
export const runtimeLabel = (
  info: RuntimeInfo,
  runtimes: readonly RuntimeInfo[],
  accounts: Readonly<Partial<Record<RuntimeId, { readonly accounts: readonly Account[] }>>>,
  prefs: AccountPrefsMap,
  hide = false,
): string => {
  const agent = info.slot?.agent
  if (!agent) return info.name
  const siblings = runtimes.filter((entry) => entry.slot?.agent === agent)
  if (siblings.length < 2) return info.name
  const account = accounts[info.id]?.accounts[0]
  if (!account) return `${info.name} \u00b7 not signed in`
  return `${info.name} \u00b7 ${accountName(account, prefs[accountKey(info.id, account)], undefined, hide)}`
}

/**
 * Which agent a runtime belongs to.
 *
 * Every account of one agent answers the same key, and an agent with one
 * account answers its own id — so this is safe to compare against anything
 * that stored a runtime id before accounts existed.
 */
export const agentKey = (info: RuntimeInfo): RuntimeId => info.slot?.agent ?? info.id

/** The same, for a runtime known only by id — a session summary's, say. */
export const agentKeyOf = (runtime: RuntimeId, runtimes: readonly RuntimeInfo[]): RuntimeId => {
  const info = runtimes.find((entry) => entry.id === runtime)
  return info ? agentKey(info) : runtime
}

/**
 * One entry per agent, however many accounts it holds, in the runtime list's
 * own order so nothing jumps. `info` is the agent's original account.
 */
export const agentGroups = (
  runtimes: readonly RuntimeInfo[],
): { info: RuntimeInfo; siblings: readonly RuntimeInfo[] }[] => {
  const groups: { info: RuntimeInfo; siblings: RuntimeInfo[] }[] = []
  for (const info of runtimes) {
    const key = agentKey(info)
    const existing = groups.find((group) => agentKey(group.info) === key)
    if (existing) existing.siblings.push(info)
    else groups.push({ info, siblings: [info] })
  }
  return groups
}

/**
 * One account's qualifier among signed-in siblings of the same runtime.
 * Single letters expand to two when they collide. Sorting stable account keys
 * makes the final fallback independent of catalogue order, including identical
 * nicknames. Size belongs to the face component, not to this identity reader.
 */
export const runtimeAccountBadge = (
  info: RuntimeInfo,
  runtimes: readonly RuntimeInfo[],
  accounts: Readonly<Partial<Record<RuntimeId, { readonly accounts: readonly Account[] }>>>,
  prefs: AccountPrefsMap,
  target = accounts[info.id]?.accounts[0],
): string | undefined => {
  const signedIn = runtimes.filter(one => agentKey(one) === agentKey(info)).flatMap(one =>
    (accounts[one.id]?.accounts ?? []).map(account => {
      const key = accountKey(one.id, account)
      const letters = Array.from(accountName(account, prefs[key], one.presentation.name).toUpperCase()).filter(letter => /[\p{L}\p{N}]/u.test(letter))
      return { key, account, letters: letters.length ? letters : ['?'] }
    }),
  ).sort((a, b) => a.key.localeCompare(b.key))
  if (signedIn.length < 2) return undefined
  const used = new Set<string>()
  const badges = new Map<string, string>()
  for (const one of signedIn) {
    const first = one.letters[0]!
    const collision = signedIn.filter(other => other.letters[0] === first).length > 1
    let badge = first
    if (collision) {
      const label = one.account.label ?? ''
      const candidates = [one.letters[1] ?? first, ...Array.from(label.split('@')[0]!.toUpperCase()).filter(letter => /[\p{L}]/u.test(letter)), ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ']
      badge = candidates.map(second => first + second).find(candidate => !used.has(candidate))
        ?? Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ').flatMap(a => Array.from('ABCDEFGHIJKLMNOPQRSTUVWXYZ', b => a + b)).find(candidate => !used.has(candidate))
        ?? first + first
    }
    used.add(badge)
    badges.set(one.key, badge)
  }
  return target ? badges.get(accountKey(info.id, target)) : undefined
}
