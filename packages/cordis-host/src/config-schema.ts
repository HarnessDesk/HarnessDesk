import type { JsonSchema } from '@harnessdesk/protocol'

/**
 * Holding a project's settings for a plugin to the plugin's `configSchema`.
 *
 * The same narrow subset of JSON Schema the settings form draws — objects of
 * strings, numbers, booleans, enums and string arrays — and the few keywords
 * that bound them: `required`, `enum`, `minimum`, `maximum`, `minLength`,
 * `maxLength`, `pattern`, and `additionalProperties: false`. A nested object
 * is checked by the same rules. A keyword outside the subset is not checked,
 * rather than refused: the schema is the plugin's, and a form that could not
 * draw it already says so.
 *
 * The answer is the first problem in words, naming the setting by its path
 * (`settings.channel must be one of "beta", "stable"`), or the settings with
 * every top-level `default` filled in.
 */

export type ConfigCheck =
  | { readonly ok: true; readonly value: Readonly<Record<string, unknown>> }
  | { readonly ok: false; readonly problem: string }

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const kindOf = (value: unknown): string =>
  value === null ? 'null' : Array.isArray(value) ? 'a list' : typeof value === 'object' ? 'an object' : `a ${typeof value}`

const show = (value: unknown): string => JSON.stringify(value)

/** The first problem with `value` against `schema`, or null; `at` names it. */
const problemOf = (schema: unknown, value: unknown, at: string): string | null => {
  if (!isRecord(schema)) return null
  if (Array.isArray(schema['enum'])) {
    const options = schema['enum'] as unknown[]
    if (!options.some((option) => option === value)) return `${at} must be one of ${options.map(show).join(', ')}`
    return null
  }
  switch (schema['type']) {
    case 'string': {
      if (typeof value !== 'string') return `${at} must be text, not ${kindOf(value)}`
      const min = schema['minLength'], max = schema['maxLength'], pattern = schema['pattern']
      if (typeof min === 'number' && value.length < min) return `${at} must be at least ${min} character${min === 1 ? '' : 's'}`
      if (typeof max === 'number' && value.length > max) return `${at} must be at most ${max} character${max === 1 ? '' : 's'}`
      if (typeof pattern === 'string') {
        let expression: RegExp
        try {
          expression = new RegExp(pattern, 'u')
        } catch {
          return `${at} cannot be checked: the plugin's schema has a pattern that does not read`
        }
        if (!expression.test(value)) return `${at} must match ${pattern}`
      }
      return null
    }
    case 'number':
    case 'integer': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return `${at} must be a number, not ${kindOf(value)}`
      if (schema['type'] === 'integer' && !Number.isInteger(value)) return `${at} must be a whole number`
      const min = schema['minimum'], max = schema['maximum']
      if (typeof min === 'number' && value < min) return `${at} must be at least ${min}`
      if (typeof max === 'number' && value > max) return `${at} must be at most ${max}`
      return null
    }
    case 'boolean':
      return typeof value === 'boolean' ? null : `${at} must be true or false, not ${kindOf(value)}`
    case 'array': {
      if (!Array.isArray(value)) return `${at} must be a list, not ${kindOf(value)}`
      for (const [index, item] of value.entries()) {
        const problem = problemOf(schema['items'], item, `${at}[${index}]`)
        if (problem) return problem
      }
      return null
    }
    case 'object':
      return objectProblem(schema, value, at)
  }
  return null
}

const objectProblem = (schema: Record<string, unknown>, value: unknown, at: string): string | null => {
  if (!isRecord(value)) return `${at} must be an object, not ${kindOf(value)}`
  const properties = isRecord(schema['properties']) ? schema['properties'] : {}
  const required = Array.isArray(schema['required']) ? schema['required'].filter((key): key is string => typeof key === 'string') : []
  for (const key of required) {
    if (!(key in value)) return `${at}.${key} is required`
  }
  for (const [key, entry] of Object.entries(value)) {
    if (key in properties) {
      const problem = problemOf(properties[key], entry, `${at}.${key}`)
      if (problem) return problem
    } else if (schema['additionalProperties'] === false) {
      return `${at}.${key} is not a setting this plugin has`
    }
  }
  return null
}

/**
 * Checks `settings` against `schema`, and fills in each top-level `default`
 * the settings leave out. A plugin with no schema takes any object as it is.
 * `at` is the name the messages give the settings, `settings` unless the
 * caller has a better one.
 */
export const checkConfig = (schema: JsonSchema | undefined, settings: unknown, at = 'settings'): ConfigCheck => {
  if (!isRecord(settings)) return { ok: false, problem: `${at} must be an object, not ${kindOf(settings)}` }
  if (!schema) return { ok: true, value: Object.freeze({ ...settings }) }
  const defaults: Record<string, unknown> = {}
  if (isRecord(schema['properties'])) {
    for (const [key, entry] of Object.entries(schema['properties'])) {
      if (isRecord(entry) && 'default' in entry && !(key in settings)) defaults[key] = entry['default']
    }
  }
  const value = { ...defaults, ...settings }
  const problem = objectProblem(schema, value, at)
  return problem ? { ok: false, problem } : { ok: true, value: Object.freeze(value) }
}
