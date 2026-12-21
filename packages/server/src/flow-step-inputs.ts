import { isDeepStrictEqual } from 'node:util'

import { actionPlaceholders, checkFlowJson, flowReference, type FlowHostRole, type FlowJson, type FlowStepOutput, type JsonSchema } from '@harnessdesk/protocol'

// A Flow may add context, but it cannot supply a second account of the job's arguments.
export function flowConsentValues(sentence: string, details: FlowJson, input: FlowJson, deferred?: ReadonlySet<FlowJson>) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    !details || typeof details !== 'object' || Array.isArray(details)) throw new Error('Expected job input and consent details.')
  const values: Record<string, FlowJson> = Object.fromEntries(Object.entries(details))
  const args = input as Record<string, FlowJson>
  // A consent detail resolves to a scalar, so a known object or array on either
  // side can never match a value that is still to come.
  const structured = (value: FlowJson) => value !== null && typeof value === 'object' && !deferred?.has(value)
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(args, key)) continue
    const arg = args[key]!
    const pending = deferred?.has(value) || deferred?.has(arg)
    if (pending ? structured(value) || structured(arg) : !isDeepStrictEqual(arg, value)) {
      throw new Error(`Consent detail “${key}” conflicts with the job input.`)
    }
  }
  for (const key of actionPlaceholders(sentence)) {
    const value = args[key]
    if (!Object.hasOwn(args, key) || value === undefined || (value !== null && typeof value === 'object' && !deferred?.has(value))) {
      throw new Error(`“${key}” must be a scalar field in the job input.`)
    }
    values[key] = value
  }
  return values
}

/** The caller supplies only this card's ancestors, in the same run. Never evaluate references in their data. */
export const resolveFlowStepInputs = (role: FlowHostRole, inputs: Readonly<Record<string, string>>,
  ancestors: readonly FlowStepOutput[]): FlowJson => {
  const template = role.kind === 'job' ? role.job.input : role.consent.details
  const fail = (at: string, message: string): never => { throw new Error(`${at}: ${message}`) }
  const details = role.kind === 'consent'
  checkFlowJson(template, role.id, details, fail, () => {})
  let remaining = 65536
  const resolve = (value: FlowJson): FlowJson => {
    if (value === null || typeof value !== 'object') return value
    if (Array.isArray(value)) return value.map(resolve)
    if (!Object.hasOwn(value, '$ref')) return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, resolve(child)]))
    const ref = (value as { $ref: string }).$ref
    const parts = flowReference(ref)!
    const name = parts[1]!
    let result: unknown
    if (parts[0] === 'inputs') {
      if (!Object.hasOwn(inputs, name)) return fail(ref, 'Missing input.')
      result = inputs[name]
    } else {
      const matches = ancestors.filter(step => step.kind === 'job' && step.role === name)
      if (matches.length !== 1 || matches[0]?.outcome !== 'succeeded') return fail(ref, 'Expected exactly one successful ancestor job.')
      result = matches[0]!.result
      for (const key of parts.slice(3)) {
        if (!result || typeof result !== 'object' || !Object.hasOwn(result, key)) return fail(ref, 'Missing result field.')
        result = (result as Record<string, unknown>)[key]
      }
    }
    if (!checkFlowJson(result, ref, false, fail)) return fail(ref, 'Invalid result.')
    remaining -= Buffer.byteLength(JSON.stringify(result))
    if (remaining < 0) return fail(ref, 'Resolved input exceeds 64 KiB.')
    return result
  }
  const resolved = resolve(template)
  checkFlowJson(resolved, role.id, details, fail)
  return resolved
}

const types = ['null', 'boolean', 'integer', 'number', 'string', 'object', 'array']
const metadata = ['title', 'description', 'default', 'examples', '$schema']
const counts = ['minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties']
const numbers = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum']
const record = (value: unknown): value is JsonSchema => !!value && typeof value === 'object' && !Array.isArray(value)

/** Inert JSON Schema subset. Check declarations even on absent properties and deferred values. */
export function checkFlowJobSchema(schema: JsonSchema, input: FlowJson, deferred = new Set<FlowJson>()): void {
  let budget = 8192
  const fail = (path: string, message: string): never => { throw new Error(`${path}: ${message}`) }
  const spend = (cost: number): void => {
    budget -= cost
    if (budget < 0) fail('schema', 'Job schema or input is too complex.')
  }
  // Bound all declaration data, including examples and choice values. Remember
  // subtree costs so a repeated comparison pays for both operands each time.
  const weights = new WeakMap<object, number>()
  const weight = (item: unknown): number => typeof item === 'string' ? 1 + Math.floor(item.length / 64)
    : item && typeof item === 'object' ? weights.get(item) ?? 1 : 1
  let bytes = 0
  const measure = (item: unknown, depth: number): void => {
    if (depth > 40) fail('schema', 'Job schema is too complex.')
    const before = budget
    if (item && typeof item === 'object') {
      spend(1)
      bytes += 2
      if (Array.isArray(item)) {
        bytes += Math.max(0, item.length - 1)
        for (const child of item) measure(child, depth + 1)
      } else {
        let first = true
        for (const key in item) if (Object.hasOwn(item, key)) {
          bytes += first ? 1 : 2
          first = false
          measure(key, depth + 1)
          measure((item as JsonSchema)[key], depth + 1)
        }
      }
      weights.set(item, before - budget)
    } else {
      if (typeof item === 'string' && item.length > 65536) fail('schema', 'Job schema exceeds 64 KiB.')
      spend(weight(item))
      bytes += Buffer.byteLength(JSON.stringify(item) ?? '')
    }
    if (bytes > 65536) fail('schema', 'Job schema or input exceeds 64 KiB.')
  }
  measure(schema, 0)
  bytes = 0
  measure(input, 0)
  const equal = (expected: unknown, value: FlowJson): boolean => {
    spend(weight(expected) + weight(value))
    return isDeepStrictEqual(expected, value)
  }
  const read = (node: unknown, depth: number): void => {
    if (--budget < 0 || depth > 20) fail('schema', 'Job schema is too complex.')
    if (typeof node === 'boolean') return
    if (!record(node)) return fail('schema', 'Expected a schema object.')
    for (const [key, value] of Object.entries(node)) {
      if (metadata.includes(key) || key === 'const') continue
      if (key === 'properties' && record(value)) {
        for (const child of Object.values(value)) read(child, depth + 1)
      } else if (key === 'items' || key === 'additionalProperties') read(value, depth + 1)
      else if (key === 'type' && [value].flat().length && [value].flat().every(one => typeof one === 'string' && types.includes(one))) continue
      else if (key === 'enum' && Array.isArray(value) && value.length) continue
      else if (key === 'required' && Array.isArray(value) && value.every(one => typeof one === 'string')) continue
      else if (counts.includes(key) && typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) continue
      else if (numbers.includes(key) && typeof value === 'number' && Number.isFinite(value)) continue
      else fail('schema', `Unsupported or invalid job schema keyword “${key}”.`)
    }
  }
  read(schema, 0)
  const check = (node: unknown, value: FlowJson, path: string): boolean => {
    if (--budget < 0) fail(path, 'Job input is too complex.')
    if (node === false) fail(path, 'This value is not allowed.')
    if (deferred.has(value)) return true
    // A true subschema still has to surface unresolved descendants to
    // enclosing enum and const checks.
    const spec = record(node) ? node : {}
    if (Array.isArray(spec['type'])) spend(weight(spec['type']))
    if (Array.isArray(spec['required'])) spend(weight(spec['required']))
    const type = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    const allowed = [spec['type']].flat()
    if (spec['type'] !== undefined && !allowed.includes(type) && !(Number.isInteger(value) && allowed.includes('integer'))) {
      fail(path, `Expected ${allowed.join(' or ')}.`)
    }
    const limit = (key: string, test: (bound: number) => boolean): void => {
      const bound = spec[key]
      if (typeof bound === 'number' && !test(bound)) fail(path, `Expected ${key} ${bound}.`)
    }
    const length = (kind: string, n: number): void => {
      limit('min' + kind, min => n >= min)
      limit('max' + kind, max => n <= max)
    }
    let pending = false
    if (typeof value === 'number') {
      limit('minimum', min => value >= min)
      limit('maximum', max => value <= max)
      limit('exclusiveMinimum', min => value > min)
      limit('exclusiveMaximum', max => value < max)
    } else if (typeof value === 'string') length('Length', [...value].length)
    else if (Array.isArray(value)) {
      length('Items', value.length)
      for (const [i, child] of value.entries()) pending = check(spec['items'] ?? {}, child, `${path}[${i}]`) || pending
    } else if (value !== null && typeof value === 'object') {
      length('Properties', Object.keys(value).length)
      for (const key of (spec['required'] ?? []) as string[]) if (!Object.hasOwn(value, key)) fail(path, `Missing “${key}”.`)
      const props = spec['properties'] as JsonSchema | undefined
      for (const [key, child] of Object.entries(value)) {
        const sub = props && Object.hasOwn(props, key) ? props[key] : spec['additionalProperties'] ?? {}
        pending = check(sub, child, `${path}.${key}`) || pending
      }
    }
    if (!pending && Object.hasOwn(spec, 'const') && !equal(spec['const'], value)) fail(path, 'Expected the declared constant.')
    if (!pending && Array.isArray(spec['enum']) && !spec['enum'].some(one => equal(one, value))) fail(path, 'Expected a declared choice.')
    return pending
  }
  check(schema, input, 'input')
}
