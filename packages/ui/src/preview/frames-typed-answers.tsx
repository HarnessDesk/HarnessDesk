import { useMemo } from 'react'
import { runtimeId, sessionKey, type Approval, type Session, type SessionId, type SessionKey } from '@harnessdesk/protocol'
import { Approvals } from '../components/Approvals'
import { Conversation } from '../components/Conversation'
import { PaneProvider, StoreProvider } from '../state/context'
import { useTheme } from '../state/theme'
import { ConversationFrame } from './ConversationFrame'
import { previewStore } from './harness'
import { Frame } from './main'
import { previewSession } from './sidebar-fixture'

/**
 * The question card when the agent takes a typed answer, on the real
 * conversation pane and the real card.
 *
 * `?typed-answers` draws a question with choices and a field for an
 * answer of the person's own under them (typing there clears the choice, as
 * it replaces it for a single answer), and a question that has no choices,
 * answered only by typing. Both let you attach images and workspace files.
 * A third question accepts a choice alone.
 */
const AGENT = runtimeId('codex')
export const TYPED_ANSWER_KEYS = {
  choices: sessionKey(AGENT, 'typed-answers-choices' as SessionId),
  text: sessionKey(AGENT, 'typed-answers-text' as SessionId),
  choiceOnly: sessionKey(AGENT, 'typed-answers-choice-only' as SessionId),
} as const

const asked = (key: SessionKey, questions: Extract<Approval, { type: 'userInput' }>['questions']): Approval => ({
  id: `${key.split('\u0000')[1]}-ask` as never,
  sessionId: key.split('\u0000')[1] as SessionId,
  requestedAt: 0,
  type: 'userInput',
  tool: 'question',
  questions,
})

const APPROVALS = [
  {
    key: TYPED_ANSWER_KEYS.choices,
    approval: asked(TYPED_ANSWER_KEYS.choices, [{
      id: 'quantity',
      question: 'What should minus do when the quantity is 1?',
      header: 'Quantity',
      multiSelect: false,
      text: true,
      options: [
        { id: '0', label: 'Stop at 1', description: 'Remove stays the only way to take the line out.' },
        { id: '1', label: 'Remove the line' },
      ],
    }]),
  },
  {
    key: TYPED_ANSWER_KEYS.text,
    approval: asked(TYPED_ANSWER_KEYS.text, [{
      id: 'branch',
      question: 'What should the release branch be called?',
      multiSelect: false,
      text: true,
      options: [],
    }]),
  },
  {
    key: TYPED_ANSWER_KEYS.choiceOnly,
    approval: asked(TYPED_ANSWER_KEYS.choiceOnly, [{
      id: 'scope',
      question: 'Which checks should run?',
      multiSelect: false,
      options: [
        { id: 'focused', label: 'Focused checks' },
        { id: 'all', label: 'All checks' },
      ],
    }]),
  },
]

const conversation = (base: Session, key: SessionKey): Session => {
  const id = key.split('\u0000')[1] as SessionId
  return {
    ...base, id, runtime: AGENT, title: 'Cart quantity', cwd: '/workspace/storefront', goal: null,
    status: { type: 'idle' },
    git: { ...base.git, branch: 'fix/cart-quantity' },
    settings: { ...base.settings, cwd: '/workspace/storefront' } as Session['settings'],
    turns: [], itemsLoaded: true,
  }
}

export const typedAnswersStore = (theme: 'light' | 'dark' = 'light') => {
  const base = previewSession as unknown as Session
  const fixture = previewStore().getSnapshot()
  const sessions = new Map(fixture.sessions)
  for (const key of Object.values(TYPED_ANSWER_KEYS)) sessions.set(key, conversation(base, key))
  const runtimes = fixture.runtimes.map(runtime => runtime.id === AGENT
    ? { ...runtime, capabilities: { ...runtime.capabilities, imageInput: true } }
    : runtime)
  const store = previewStore({ sessions, runtimes, approvals: APPROVALS, theme })
  const request = store.transport.request
  store.transport.request = ((method, params, options) => {
    if (method === 'workspace/files' && 'query' in params) {
      const files = ['cart-layout.png', 'cart-notes.md']
      return Promise.resolve(files.filter(file => file.includes(String(params.query).toLowerCase())).map(file => ({
        path: `/workspace/storefront/${file}`, relativePath: file, kind: 'file', score: 1,
      })))
    }
    return request(method, params, options)
  }) as typeof request
  return store
}

const QuestionPane = ({ id, title, sessionKey: key }: { id: string; title: string; sessionKey: SessionKey }) => (
  <Frame id={id} title={title}>
    <div className="relative flex h-[520px] min-h-0 flex-col">
      <PaneProvider scope={{ paneId: `${id}-pane` as never, view: { kind: 'conversation', session: key }, sessionKey: key }}>
        <ConversationFrame>
          <Conversation onChooseProject={() => {}} onSignIn={() => {}} onOpenUsage={() => {}} onOpenRuntimes={() => {}} />
          <Approvals />
        </ConversationFrame>
      </PaneProvider>
    </div>
  </Frame>
)

const TypedAnswerPanes = () => {
  useTheme()
  return <main className="grid gap-4 p-4">
    <QuestionPane id="typed-answers-choices" title="Question card — choices, your own answer, and attachments" sessionKey={TYPED_ANSWER_KEYS.choices} />
    <QuestionPane id="typed-answers-text" title="Question card — no choices, a typed answer only" sessionKey={TYPED_ANSWER_KEYS.text} />
    <QuestionPane id="typed-answers-choice-only" title="Question card — choices only" sessionKey={TYPED_ANSWER_KEYS.choiceOnly} />
  </main>
}

export const TypedAnswerFrames = () => {
  const store = useMemo(() => typedAnswersStore(new URLSearchParams(window.location.search).get('theme') === 'dark' ? 'dark' : 'light'), [])
  return <StoreProvider store={store}><TypedAnswerPanes /></StoreProvider>
}
