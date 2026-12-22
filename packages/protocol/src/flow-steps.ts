export type FlowScalar = string | number | boolean | null
export type FlowJson = FlowScalar | readonly FlowJson[] | { readonly [key: string]: FlowJson }
export type FlowConsentDetails = Readonly<Record<string, FlowScalar | { readonly $ref: string }>>

export interface FlowJobRole {
  readonly id: string
  readonly kind: 'job'
  readonly job: { readonly plugin: string; readonly kind: string; readonly input: FlowJson; readonly timeout: number }
}
export interface FlowConsentRole {
  readonly id: string
  readonly kind: 'consent'
  readonly consent: { readonly plugin: string; readonly action: string; readonly for: string; readonly details: FlowConsentDetails; readonly timeout: number }
}
export type FlowHostRole = FlowJobRole | FlowConsentRole
export const FLOW_STEP_TIMEOUT = { job: 3600, consent: 86400, max: 1209600 } as const
export type FlowJobOutcome = 'succeeded' | 'failed' | 'interrupted' | 'cancelled' | 'expired'
export type FlowConsentOutcome = 'yes' | 'no' | 'expired' | 'cancelled' | 'refused' | 'observed'
export interface FlowProviderPin {
  readonly sourceDigest?: string
  readonly pluginSource?: import('./authoring.js').PluginFlowSource
  readonly plugin: string
  readonly version: string
  readonly digest: string
}
export interface FlowStepIdentity {
  readonly run: string
  readonly operation: string
  readonly card: number
  readonly role: string
  readonly kind: 'job' | 'consent'
}
export type FlowArtifactFact = Pick<import('./plugin-jobs.js').ArtifactFacts, 'reference' | 'name' | 'kind' | 'size' | 'sha256'> & {
  /** Current availability is projected at read time, never frozen into history. */
  readonly available?: boolean
}
export interface FlowStepOutput extends FlowStepIdentity {
  readonly artifactFacts?: readonly FlowArtifactFact[]
  readonly outcome: FlowJobOutcome | FlowConsentOutcome
  readonly jobId?: string
  readonly consentId?: string
  /** Present only for a requested standing choice. False means allowed once. */
  readonly fromNowOn?: boolean
  readonly result?: FlowJson
  readonly artifacts: readonly string[]
  readonly reason?: string
  readonly endedAt: number
}
export type FlowConsentFact = Pick<import('./plugin-actions.js').PendingConsentView,
  'plugin' | 'action' | 'target' | 'job' | 'input' | 'sentence' | 'parts' | 'details' | 'undoable' | 'deadlineAt'>
export type FlowStepEvent = FlowStepIdentity & (
  | { readonly phase: 'prepared'; readonly provider: FlowProviderPin; readonly inputDigest: string; readonly deadline: number }
  | { readonly phase: 'started'; readonly jobId?: string; readonly consentId?: string; readonly consent?: FlowConsentFact }
  | { readonly phase: 'terminal'; readonly output: FlowStepOutput }
  | { readonly phase: 'consent-consumed'; readonly consentId: string; readonly targetOperation: string }
)
export interface FlowStepRecorder {
  append(event: FlowStepEvent): Promise<void>
}
export type FlowStepEnd = { readonly kind: 'job' | 'consent'; readonly card: number; readonly outcome: FlowStepOutput['outcome']; readonly reason?: string }

const safeKey = (key: string): boolean => key !== 'prototype' && !Object.hasOwn(Object.prototype, key)
export const flowReference = (value: unknown): string[] | null => {
  if (typeof value !== 'string') return null
  const parts = value.split('.')
  if (!parts.every(key => /^[A-Za-z0-9_-]{1,128}$/.test(key) && safeKey(key))) return null
  return (parts[0] === 'inputs' && parts.length === 2) ||
    (parts[0] === 'steps' && parts[2] === 'result' && parts.length >= 4 && parts.length <= 19) ? parts : null
}

/** Check a template before resolving it, or the resulting data without interpreting any further references. */
export const checkFlowJson = (value: unknown, path: string, details: boolean, error: (path: string, message: string) => void,
  reference?: (parts: string[], path: string) => void): value is FlowJson => {
  let valid = true
  const fail = (at: string, message: string): void => { valid = false; error(at, message) }
  const walk = (item: unknown, at: string, depth: number): void => {
    if (!valid) return
    if (depth > 16) return fail(at, 'Input nesting exceeds 16 levels.')
    if (details && depth === 0 && (!item || typeof item !== 'object' || Array.isArray(item))) return fail(at, 'Expected a map of details.')
    if (item === null || typeof item === 'string' || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) return
    if (typeof item !== 'object') return fail(at, 'Expected a JSON value.')
    if (!Array.isArray(item) && Object.getPrototypeOf(item) !== Object.prototype && Object.getPrototypeOf(item) !== null) {
      return fail(at, 'Expected a plain JSON object.')
    }
    if (reference && Object.hasOwn(item, '$ref')) {
      const parts = flowReference((item as Record<string, unknown>)['$ref'])
      if (!parts || Object.keys(item).length !== 1 || (details && depth === 0)) return fail(at, 'Expected a single input or step result reference.')
      reference(parts, at)
      return
    }
    if (details && depth > 0) return fail(at, 'Consent details must be scalar values.')
    for (const [key, child] of Object.entries(item)) {
      if (!safeKey(key)) return fail(at, 'Invalid property name.')
      walk(child, Array.isArray(item) ? `${at}[${key}]` : `${at}.${key}`, depth + 1)
    }
  }
  walk(value, path, 0)
  if (valid && new TextEncoder().encode(JSON.stringify(value)).length > 65536) fail(path, 'Input exceeds 64 KiB.')
  return valid
}

/** Shared by the authoring wire and the file reader. */
export const readFlowHostRole = (id: string, kind: FlowHostRole['kind'], record: Record<string, unknown>, at: string,
  error: (path: string, message: string) => void): FlowHostRole | null => {
  const path = `${at}.${kind}`
  const fields = record[kind]
  for (const key of Object.keys(record)) if (key !== 'kind' && key !== kind) error(`${at}.${key}`, 'Unexpected role field.')
  if (!fields || typeof fields !== 'object' || Array.isArray(fields)) {
    error(path, 'Expected a step declaration.')
    return null
  }
  const spec = fields as Record<string, unknown>
  const allowed = kind === 'job' ? ['plugin', 'kind', 'input', 'timeout'] : ['plugin', 'action', 'for', 'details', 'timeout']
  for (const key of Object.keys(spec)) if (!allowed.includes(key)) error(`${path}.${key}`, 'Unexpected step field.')
  const name = (key: string): string => {
    const value = spec[key]
    if (typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/.test(value) && safeKey(value)) return value
    error(`${path}.${key}`, 'Expected a valid identifier.')
    return ''
  }
  const plugin = name('plugin')
  const timeout = spec['timeout'] === undefined ? FLOW_STEP_TIMEOUT[kind] : spec['timeout']
  if (typeof timeout !== 'number' || !Number.isInteger(timeout) || timeout < 1 || timeout > FLOW_STEP_TIMEOUT.max) {
    error(`${path}.timeout`, 'Expected 1 to 1209600 whole seconds.')
    return null
  }
  const key = kind === 'job' ? 'input' : 'details'
  const value = kind === 'consent' && spec[key] === undefined ? {} : spec[key]
  if (!checkFlowJson(value, `${path}.${key}`, kind === 'consent', error, () => {})) return null
  return kind === 'job'
    ? { id, kind, job: { plugin, kind: name('kind'), input: value, timeout } }
    : { id, kind, consent: { plugin, action: name('action'), for: name('for'), details: value as FlowConsentDetails, timeout } }
}
