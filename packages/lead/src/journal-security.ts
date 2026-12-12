import type { LeadAcceptanceContract } from '@harnessdesk/protocol'

/** Supplied by the host: broker secrets never become portable-core state. */
export interface LeadJournalSecurity {
  readonly canaries?: readonly string[]
  readonly brokerReference?: (value: string, variable: string) => string | null
  readonly digestContract?: (contract: LeadAcceptanceContract) => string
}
/** Neither configuration can silently replace the other's canaries or callbacks. */
export const mergeLeadJournalSecurity = (storage: LeadJournalSecurity, core: LeadJournalSecurity): LeadJournalSecurity => {
  for (const key of ['brokerReference', 'digestContract'] as const) {
    if (storage[key] && core[key] && storage[key] !== core[key]) throw new Error('lead-journal-security-conflict')
  }
  return { canaries: [...new Set([...(storage.canaries ?? []), ...(core.canaries ?? [])])],
    brokerReference: core.brokerReference ?? storage.brokerReference, digestContract: core.digestContract ?? storage.digestContract }
}
/** No accessor, inherited entry, custom prototype or live caller reference reaches
 * security processing. Shared plain objects are captured once; cycles are refused. */
const snapshotLeadData = (input: unknown): unknown => {
  const copies = new WeakMap<object, unknown>(), active = new WeakSet<object>()
  const capture = (value: unknown): unknown => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value !== 'object') throw new Error('lead-journal-plain-data')
    if (active.has(value)) throw new Error('lead-journal-cycle')
    if (copies.has(value)) return copies.get(value)
    const array = Array.isArray(value), prototype = Object.getPrototypeOf(value)
    if (prototype !== null && prototype !== (array ? Array.prototype : Object.prototype)) throw new Error('lead-journal-plain-data')
    const descriptors = Object.getOwnPropertyDescriptors(value) as Record<PropertyKey, PropertyDescriptor>
    const keys = Reflect.ownKeys(descriptors).filter(key => descriptors[key]!.enumerable)
    const length = array ? descriptors.length!.value as number : 0
    if (array && keys.length !== length) throw new Error('lead-journal-array-shape')
    const copy: Record<string, unknown> | unknown[] = array ? [] : Object.create(null) as Record<string, unknown>
    copies.set(value, copy); active.add(value)
    for (const key of keys) {
      const descriptor = descriptors[key]!
      if (typeof key !== 'string' || !Object.hasOwn(descriptor, 'value')) throw new Error('lead-journal-plain-data')
      if (array && (!Number.isInteger(Number(key)) || Number(key) < 0 || Number(key) >= length || String(Number(key)) !== key)) throw new Error('lead-journal-array-shape')
      // Match JSON's optional object fields; array entries still require a value.
      if (!array && descriptor.value === undefined) continue
      Object.defineProperty(copy, key, { value: capture(descriptor.value), enumerable: true, writable: true, configurable: true })
    }
    active.delete(value)
    return copy
  }
  return capture(input)
}
const prose = new Set(['goal', 'title', 'description', 'summary', 'reason', 'text'])
const tokenShape = /\b(?:gh[pousr]_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{60,}|sk-ant-[A-Za-z0-9_-]{20,}|oat02-[A-Za-z0-9_-]{20,}|sk_live_[A-Za-z0-9]{24,}|xox[abpr]-\d{10,13}-\d{10,13}-(?:\d{10,13}-)?[A-Za-z0-9]{20,}|AKIA[A-Z0-9]{16}|eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{16,})\b/
const tokens = new RegExp(tokenShape.source, 'g')
// A value that is only a placeholder is not a credential: `authorization: …` is a line the desk clipped, and
// `password=***` one already masked. Read as credentials, either refused every request whose history held it. The
// placeholder must be the whole value: it ends at a delimiter, the end, an encoded line break, or a quote that really
// closes an encoded string (followed by a delimiter or the end). Anything glued on, in any script, is a value.
const placeholder = String.raw`(?:…+|\.{3,}|\*+|•+|\[redacted\]|<redacted>)(?=[\s,;]|\\[nrt](?![A-Za-z0-9])|\\?"(?=[\s,;:\]}]|\\|$)|$)`
const headers = new RegExp(String.raw`\b(Cookie|Authorization|x-api-key):[ \t]*(?!(?:(?:Bearer|Basic|Token)[ \t]+)?${placeholder})(?:(?:Bearer|Basic|Token)[ \t]+)?[^\s,;]+`, 'gi')
const assignments = new RegExp(String.raw`\b(api[_-]?key|access[_-]?token|token|secret|password)\s*=\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|(?!${placeholder})[^\s,;]+)`, 'gi')
const secretName = /^(?:[a-z0-9]+[_-])*(?:api[_-]?key|access[_-]?token|token|secret|password|cookie|authorization|bearer)$/i
const paginationName = /^(?:page|next|continuation)_(?:token|cursor)$/i
const reference = /^broker:[A-Za-z0-9._:/-]{1,200}$/
const mask = (text: string) => text.replace(tokens, '[redacted]').replace(headers, '$1: [redacted]').replace(assignments, '$1=[redacted]')
/** Shared screening for public projections and outbound model content, including encoded tool results. */
export const leadDataContainsCredential = (value: unknown, canaries: readonly string[] = [], additionalTextCheck?: (text: string) => boolean): boolean => {
  if (typeof value === 'string') {
    if (additionalTextCheck?.(value) || canaries.some(key => key.length > 0 && value.includes(key)) || mask(value) !== value) return true
    try { const decoded: unknown = JSON.parse(value); return decoded !== value && leadDataContainsCredential(decoded, canaries, additionalTextCheck) }
    catch { return false }
  }
  return value !== null && typeof value === 'object' && Object.entries(value).some(([name, child]) =>
    secretName.test(name) && !paginationName.test(name) && typeof child === 'string' && child.length > 0 && !reference.test(child) ||
    leadDataContainsCredential(name, canaries, additionalTextCheck) || leadDataContainsCredential(child, canaries, additionalTextCheck))
}
export const prepareLeadJournalData = (value: unknown, security: LeadJournalSecurity = {}): unknown => {
  const snapshot = snapshotLeadData(value)
  const checkCanary = (text: string): void => {
    if (security.canaries?.some(canary => canary.length > 0 && text.includes(canary))) throw new Error('lead-journal-canary')
  }
  // Scan the entire raw record before masking or minting even one broker reference.
  const scan = (item: unknown): void => {
    if (typeof item === 'string') checkCanary(item)
    else if (item !== null && typeof item === 'object') for (const [key, raw] of Object.entries(item)) { checkCanary(key); scan(raw) }
  }
  scan(snapshot)
  const opaque = (text: string): string => {
    checkCanary(text)
    if (tokenShape.test(text)) throw new Error('lead-journal-credential-in-opaque-field')
    return text
  }
  const visit = (item: unknown, key = ''): unknown => {
    if (typeof item === 'string') return prose.has(key) ? mask(item) : opaque(item)
    if (Array.isArray(item)) return item.map(value => visit(value, key))
    if (item === null || typeof item !== 'object') return item
    const source = item as Record<string, unknown>
    const result = Object.create(null) as Record<string, unknown>
    for (const [name, content] of Object.entries(source)) {
      opaque(name)
      if (name === 'variables' && content !== null && typeof content === 'object' && !Array.isArray(content)) {
        result[name] = Object.fromEntries(Object.entries(content).map(([variable, raw]) => {
          opaque(variable)
          if (typeof raw !== 'string') return [variable, visit(raw)]
          const secret = (secretName.test(variable) && !paginationName.test(variable)) || mask(raw) !== raw
          if (!secret || reference.test(raw)) return [variable, opaque(raw)]
          const broker = security.brokerReference?.(raw, variable)
          if (!broker || !reference.test(broker)) throw new Error('lead-journal-broker-reference-required')
          return [variable, opaque(broker)]
        }))
      } else result[name] = visit(content, name)
    }
    if (source.type === 'plan' && JSON.stringify(source.contract) !== JSON.stringify(result.contract)) {
      if (!security.digestContract) throw new Error('lead-journal-contract-digest-required')
      const contract = result.contract as LeadAcceptanceContract
      const digest = opaque(security.digestContract(contract))
      result.contract = { ...contract, digest }; result.contractDigest = digest
    }
    return result
  }
  return visit(snapshot)
}
