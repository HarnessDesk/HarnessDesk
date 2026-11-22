/**
 * ACP's `elicitation/create`, read as the question card.
 *
 * An agent that wants to ask the person something sends a form: a flat JSON
 * Schema object whose fields are the questions. OpenCode's question tool and
 * Claude Code's `AskUserQuestion` (through the Claude bridge) both send one
 * field per question, a titled `oneOf` for one answer or an array of titled
 * `anyOf` items for several, followed by an optional free-text "Other" field.
 * Without the client advertising form elicitation, OpenCode answers its own
 * questions and the Claude bridge disables the tool, so before this the
 * person was never asked.
 *
 * A field with choices becomes a question on the card. A yes-or-no field
 * becomes a question with those two answers. An optional field the card
 * cannot fill (free text, a number, several answers bounded tighter than the
 * card can keep) is left out; the agent receives no value
 * for it, as it would if the person left it blank. A required one makes the
 * whole form unanswerable here, and the caller withdraws it rather than
 * showing half a form.
 *
 * Pure: no connection, no session.
 *
 * @module
 */

import type { AcpElicitationRequest, AcpElicitationResponse } from '@harnessdesk/transport-acp'

type Value = string | boolean

export interface ElicitedQuestion {
  /** The schema property this question answers; also the question's id on the card. */
  readonly key: string
  readonly multiSelect: boolean
  readonly required: boolean
  readonly question: string
  readonly header?: string
  readonly options: readonly {
    readonly id: string
    readonly label: string
    readonly description?: string
    readonly value: Value
  }[]
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const text = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined

/** A titled `oneOf`/`anyOf` list, or a plain `enum` with its optional `enumNames`. */
const choicesOf = (schema: Record<string, unknown>): { label: string; description?: string; value: string }[] | null => {
  const titled = Array.isArray(schema['oneOf']) ? schema['oneOf'] : Array.isArray(schema['anyOf']) ? schema['anyOf'] : null
  if (titled) {
    const out: { label: string; description?: string; value: string }[] = []
    for (const entry of titled) {
      const option = record(entry)
      const value = option?.['const']
      if (typeof value !== 'string') return null
      const description = text(option?.['description'])
      out.push({ label: text(option?.['title']) ?? value, ...(description ? { description } : {}), value })
    }
    return out.length > 0 ? out : null
  }
  if (Array.isArray(schema['enum'])) {
    const values = schema['enum']
    if (!values.every((value): value is string => typeof value === 'string') || values.length === 0) return null
    const names = Array.isArray(schema['enumNames']) ? schema['enumNames'] : []
    return values.map((value, index) => ({ label: text(names[index]) ?? value, value }))
  }
  return null
}

/**
 * Several answers, as long as the card can keep the field's bounds. It lets
 * the person pick any number, and nothing for a field left open, so a
 * `minItems` of at most one (a required question already needs an answer)
 * and a `maxItems` no smaller than the choices fit; anything tighter the
 * card cannot keep, and the field is one it cannot fill.
 */
const boundsFit = <T>(field: Record<string, unknown>, choices: readonly T[] | null): T[] | null => {
  if (!choices) return null
  const min = field['minItems'], max = field['maxItems']
  if (min !== undefined && (typeof min !== 'number' || min > 1)) return null
  if (max !== undefined && (typeof max !== 'number' || max < choices.length)) return null
  return [...choices]
}

/**
 * The questions a form asks, in its own field order, or `null` when the form
 * cannot be answered on the card: not a form, no question in it, or a
 * required field that has no choices.
 */
export const elicitedQuestions = (request: AcpElicitationRequest): ElicitedQuestion[] | null => {
  if (request.mode !== undefined && request.mode !== 'form') return null
  const schema = record(request.requestedSchema)
  const properties = record(schema?.['properties'])
  if (!schema || !properties) return null
  const required = new Set(Array.isArray(schema['required']) ? schema['required'].filter((key): key is string => typeof key === 'string') : [])
  const message = text(request.message)
  const fields = Object.entries(properties).map(([key, raw]) => ({ key, field: record(raw) }))
  const parsed: Omit<ElicitedQuestion, 'question' | 'header'>[] = []
  const labels: { title?: string; description?: string }[] = []
  for (const { key, field } of fields) {
    if (!field) return null
    const type = field['type']
    const items = record(field['items'])
    const choices = type === 'boolean'
      ? [{ label: 'Yes', value: true as Value }, { label: 'No', value: false as Value }]
      : type === 'array' && items
        ? boundsFit(field, choicesOf(items))
        : type === 'string' || type === undefined
          ? choicesOf(field)
          : null
    if (!choices) {
      if (required.has(key)) return null
      continue
    }
    parsed.push({
      key,
      multiSelect: type === 'array',
      required: required.has(key),
      options: choices.map((choice, index) => ({ ...choice, id: String(index) })),
    })
    const title = text(field['title'])
    const description = text(field['description'])
    labels.push({ ...(title ? { title } : {}), ...(description ? { description } : {}) })
  }
  if (parsed.length === 0) return null
  return parsed.map((question, index) => {
    const { title, description } = labels[index] ?? {}
    // The question is the field's own sentence; a form of one question puts
    // it in `message` instead (the Claude bridge does), and a field with
    // neither has only its title or key left.
    const asked = description ?? (parsed.length === 1 ? message : undefined) ?? title ?? message ?? question.key
    return { ...question, question: asked, ...(title && title !== asked ? { header: title } : {}) }
  })
}

/**
 * The person's answers, as the form's content. Nothing chosen, or a required
 * question left open, is a decline: the agent is told the person did not
 * answer, and goes on.
 */
export const elicitationResponse = (
  questions: readonly ElicitedQuestion[],
  answers: Readonly<Record<string, readonly string[]>>,
): AcpElicitationResponse => {
  const content: Record<string, string | boolean | readonly string[]> = {}
  for (const question of questions) {
    const chosen = (answers[question.key] ?? [])
      .map((id) => question.options.find((option) => option.id === id))
      .filter((option): option is ElicitedQuestion['options'][number] => option !== undefined)
    if (chosen.length === 0) {
      if (question.required) return { action: 'decline' }
      continue
    }
    content[question.key] = question.multiSelect
      ? chosen.map((option) => String(option.value))
      : chosen[0]!.value
  }
  return Object.keys(content).length === 0 ? { action: 'decline' } : { action: 'accept', content }
}
