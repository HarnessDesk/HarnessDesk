import { useSyncExternalStore } from 'react'
import { currentTurn, isBusy, type Approval, type SessionKey } from '@harnessdesk/protocol'
import { sanitizeText } from '../lib/sanitize'
import type { DraftAttachment } from '../state/drafts'
import type { PendingApproval } from '../state/snapshot'
import type { AppStore } from '../state/store'
import { fileOrImageContent } from './ImageAttachments'

type QuestionApproval = Extract<Approval, { type: 'userInput' }>

type QuestionDraft = {
  answers: Record<string, string[]>
  typed: Record<string, string>
  attachments: DraftAttachment[]
  reading: number
  submitting: boolean
}

let nextPickerKey = 0

class AnswerDraft {
  // A replacement request must get a different native input, even if its approval ID is reused.
  readonly pickerKey = ++nextPickerKey
  #value: QuestionDraft = { answers: {}, typed: {}, attachments: [], reading: 0, submitting: false }
  #listeners = new Set<() => void>()

  getSnapshot = () => this.#value

  subscribe = (listener: () => void) => {
    this.#listeners.add(listener)
    return () => { this.#listeners.delete(listener) }
  }

  update(change: Partial<QuestionDraft>): void {
    this.#value = { ...this.#value, ...change }
    for (const listener of this.#listeners) listener()
  }

  updateAttachments = (change: (current: DraftAttachment[]) => DraftAttachment[]) => {
    if (!this.#value.submitting) this.update({ attachments: change(this.#value.attachments) })
  }

  changeReading = (delta: 1 | -1) => this.update({ reading: this.#value.reading + delta })
}

// Use the actual request entry. A pane switch or a refused response can
// redraw that entry, and a later request can reuse its approval ID.
const drafts = new WeakMap<PendingApproval, AnswerDraft>()
const empty = new AnswerDraft()

export const useAnswerDraft = (request?: PendingApproval) => {
  let draft = empty
  if (request?.approval.type === 'userInput') {
    draft = drafts.get(request) ?? new AnswerDraft()
    drafts.set(request, draft)
  }
  return [draft, useSyncExternalStore(draft.subscribe, draft.getSnapshot)] as const
}

/** Whether a question has an answer: a choice, or words where it takes them. */
export const questionAnswered = (question: QuestionApproval['questions'][number], { answers, typed }: Pick<QuestionDraft, 'answers' | 'typed'>): boolean =>
  Boolean(answers[question.id]?.length) || question.text === true && Boolean(typed[question.id]?.trim())

/** Only typed answers the question accepts, with blank fields left out. */
const typedToSend = (approval: QuestionApproval, typed: QuestionDraft['typed']) => {
  const out: Record<string, string> = {}
  for (const question of approval.questions) {
    const text = typed[question.id]?.trim()
    if (question.text && text) out[question.id] = text
  }
  return Object.keys(out).length ? out : null
}

export const answerSendBlocked = (approval: QuestionApproval, draft: QuestionDraft, imageInput: boolean): boolean => {
  if (draft.submitting || draft.reading > 0) return true
  if (!imageInput && draft.attachments.some(entry => entry.kind === 'image')) return true
  // A question card needs an answer. A card with several prompts can still
  // send a partial answer, as the runtime's normal answer format allows.
  return !approval.questions.some(question => questionAnswered(question, draft))
}

const followUpText = (approval: QuestionApproval): string => {
  const question = approval.questions[0]
  const oneLine = (value: string) => sanitizeText(value).replace(/\s+/g, ' ').trim()
  const label = oneLine(question?.header ?? '') || oneLine(question?.question ?? '')
  const points = Array.from(label)
  const subject = points.length > 100 ? `${points.slice(0, 99).join('').trimEnd()}…` : label
  return subject ? `Attached to my answer: ${subject}` : 'Attached to my answer'
}

export const submitQuestionAnswer = async (
  store: AppStore, key: SessionKey, request: PendingApproval, approval: QuestionApproval,
  draft: AnswerDraft, { cancel, imageInput, steer }: { cancel: boolean; imageInput: boolean; steer: boolean },
): Promise<void> => {
  const pending = draft.getSnapshot()
  if (pending.submitting || (!cancel && answerSendBlocked(approval, pending, imageInput))) return
  const snapshot = store.getSnapshot()
  if (!snapshot.approvals.includes(request)) return
  const askingSession = snapshot.sessions.get(key)
  const askingTurn = askingSession && currentTurn(askingSession)?.id
  draft.update({ submitting: true })
  const { answers, typed, attachments } = pending
  const text = typedToSend(approval, typed)
  const result = await store.respondToApproval(key, approval.id, cancel
    ? approval.canDecline ? { type: 'answers', answers: {} } : { type: 'cancel' }
    : { type: 'answers', answers, ...(text ? { text } : {}) })
  if (result?.ok !== true) {
    draft.update({ submitting: false })
    return
  }
  if (cancel || attachments.length === 0) return
  const followUp = followUpText(approval)
  const input = [{ type: 'text' as const, text: followUp }, ...attachments.map(fileOrImageContent)]
  const session = store.getSnapshot().sessions.get(key)
  let canQueue = true
  if (steer && (!session || (isBusy(session) && currentTurn(session)?.id === askingTurn))) {
    if (await store.steer(input, key, (_message, refused) => { canQueue = refused }, askingTurn)) return
  }
  if (canQueue && await store.queue(input, key)) return
  store.addRecoverableDraft(key, {
    text: followUp,
    attachments,
    detail: canQueue ? 'Restore the attachments from your answer to the composer.'
      : 'Check whether your attachments arrived before sending them again.',
    reason: 'refused',
  })
  store.notice('warning', canQueue
    ? 'Your answer was sent. Its attachments are available in the composer’s recoverable drafts.'
    : 'Your answer was sent. Check whether its attachments arrived before restoring them from the composer.')
}
