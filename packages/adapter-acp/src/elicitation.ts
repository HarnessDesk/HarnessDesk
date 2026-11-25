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
 * becomes a question with those two answers. An optional free-text field
 * right after an optional field with choices, named as its "Other" (or after
 * choices that include one), is that question's typed answer, as both agents
 * mean it: for one answer the typed text replaces the choice, for several it
 * is added to them (the agent does the merging). Any other free-text field
 * is a question of its own, answered only by typing. An optional field the
 * card cannot fill (a number, a secret, several answers bounded tighter than
 * the card can keep) is left out; the agent receives no
 * value for it, as it would if the person left it blank. A required one
 * makes the whole form unanswerable here, and the caller withdraws it rather
 * than showing half a form.
 *
 * Pure: no connection, no session.
 *
 * @module
 */

import { TYPED_ANSWERS_MAX } from '@harnessdesk/protocol'
import type { AcpElicitationRequest, AcpElicitationResponse } from '@harnessdesk/transport-acp'

type Value = string | boolean

export interface ElicitedQuestion {
  /** The schema property this question answers; also the question's id on the card. */
  readonly key: string
  readonly multiSelect: boolean
  readonly required: boolean
  readonly question: string
  readonly header?: string
  /**
   * The question takes a typed answer. It goes into `textKey`, the free-text
   * field paired with this one, or, for a question that is only free text
   * (no options), into `key` itself.
   */
  readonly text: boolean
  readonly textKey?: string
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
 * A field whose value is a secret (a password, or one the schema marks as
 * write-only). The card's field would show what is typed, and the answer
 * would be written into the transcript, so the card never fills one.
 */
const isSecret = (field: Record<string, unknown>): boolean =>
  field['format'] === 'password' || field['writeOnly'] === true

/** A string field with nothing to choose from: free text. */
const isFreeText = (field: Record<string, unknown> | null | undefined): boolean =>
  field !== null && field !== undefined && field['type'] === 'string' && !isSecret(field) &&
  !Array.isArray(field['oneOf']) && !Array.isArray(field['anyOf']) && !Array.isArray(field['enum'])

/** Words that mark a field or a choice as "something else": the agent's own "Other". */
const OTHER_WORDS = new Set(['other', 'others', 'custom', 'own', 'specify', 'specified'])
const saysOther = (value: unknown): boolean =>
  typeof value === 'string' &&
  value.replace(/([a-z])([A-Z])/g, '$1 $2').toLowerCase().split(/[^a-z]+/).some((word) => OTHER_WORDS.has(word))

/**
 * Whether a free-text field is the "Other" of the choice field before it:
 * its key or title says so ("q0_other", "question_0_custom", "Please
 * specify"), or one of the choices is itself an "Other". Anything else (a
 * comment beside a severity, say) is a question of its own.
 */
const isOtherOf = (choices: readonly { readonly label: string; readonly value: Value }[], key: string, field: Record<string, unknown>): boolean =>
  saysOther(key) || saysOther(field['title']) || choices.some((choice) => saysOther(choice.label) || saysOther(choice.value))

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
  if (min !== undefined && min !== null && (typeof min !== 'number' || min > 1)) return null
  if (max !== undefined && max !== null && (typeof max !== 'number' || max < choices.length)) return null
  return [...choices]
}

/**
 * The questions a form asks, in its own field order, or `null` when the form
 * cannot be answered on the card: not a form, no question in it, a
 * required field that is neither choices nor text, or more questions taking
 * a typed answer than one decision carries (`TYPED_ANSWERS_MAX`).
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
  for (let index = 0; index < fields.length; index++) {
    const { key, field } = fields[index]!
    if (!field) return null
    // A secret is never asked on the card: required, the form cannot be answered here; optional, it is left out.
    if (isSecret(field)) {
      if (required.has(key)) return null
      continue
    }
    const type = field['type']
    const items = record(field['items'])
    const choices = type === 'boolean'
      ? [{ label: 'Yes', value: true as Value }, { label: 'No', value: false as Value }]
      : type === 'array' && items
        ? boundsFit(field, choicesOf(items))
        : type === 'string' || type === undefined
          ? choicesOf(field)
          : null
    // Free text on its own: a question answered only by typing.
    const typedOnly = choices === null && isFreeText(field)
    if (choices === null && !typedOnly) {
      if (required.has(key)) return null
      continue
    }
    /* Optional choices followed by an optional free-text field that reads as
       their "Other": one question with a typed answer beside its choices.
       Never a required choice field: a typed answer alone would leave its
       key out of the content and break the agent's own schema. A yes-or-no
       field is never followed by one, so what follows it stands alone. This
       is an assumption about how agents build forms, read from the ones
       they send; a text field that does not fit it is asked on its own. */
    const next = fields[index + 1]
    const paired = choices !== null && type !== 'boolean' && !required.has(key) && next !== undefined &&
      next.field !== null && !required.has(next.key) && isFreeText(next.field) && isOtherOf(choices, next.key, next.field)
    if (paired) index++
    parsed.push({
      key,
      multiSelect: type === 'array',
      required: required.has(key),
      text: typedOnly || paired,
      ...(paired ? { textKey: next.key } : {}),
      options: (choices ?? []).map((choice, at) => ({ ...choice, id: String(at) })),
    })
    const title = text(field['title'])
    const description = text(field['description'])
    labels.push({ ...(title ? { title } : {}), ...(description ? { description } : {}) })
  }
  if (parsed.length === 0) return null
  // More typed answers than one decision carries would be a card refused on
  // send after the person filled it in: the form cannot be answered here.
  if (parsed.filter((question) => question.text).length > TYPED_ANSWERS_MAX) return null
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
 * The person's answers, as the form's content: the chosen values under each
 * question's key, and a typed answer under its free-text field (`textKey`),
 * or under the question's own key when it is only text. Nothing chosen or
 * typed, or a required question left open, is a decline: the agent is told
 * the person did not answer, and goes on.
 */
export const elicitationResponse = (
  questions: readonly ElicitedQuestion[],
  answers: Readonly<Record<string, readonly string[]>>,
  typed: Readonly<Record<string, string>> = {},
): AcpElicitationResponse => {
  const content: Record<string, string | boolean | readonly string[]> = {}
  for (const question of questions) {
    const chosen = (answers[question.key] ?? [])
      .map((id) => question.options.find((option) => option.id === id))
      .filter((option): option is ElicitedQuestion['options'][number] => option !== undefined)
    const own = question.text ? text(typed[question.key]) : undefined
    if (chosen.length === 0 && own === undefined) {
      if (question.required) return { action: 'decline' }
      continue
    }
    if (chosen.length > 0) {
      content[question.key] = question.multiSelect
        ? chosen.map((option) => String(option.value))
        : chosen[0]!.value
    }
    if (own !== undefined) content[question.textKey ?? question.key] = own
  }
  return Object.keys(content).length === 0 ? { action: 'decline' } : { action: 'accept', content }
}
