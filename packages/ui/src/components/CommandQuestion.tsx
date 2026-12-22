import type { PhoneCardAsk } from '@harnessdesk/protocol'
import { ConfirmDialog } from '../design'

export const CommandQuestion = ({ ask, label, panel, answer }: {
  readonly ask: PhoneCardAsk
  readonly label: string
  readonly panel?: boolean
  readonly answer: (yes: boolean) => void
}) => (
  <ConfirmDialog
    title={`${ask.sentence}?`}
    confirmLabel={label}
    cancelLabel="Don't"
    onConfirm={() => answer(true)}
    onCancel={() => answer(false)}
  >
    {`Asked by ${ask.name}${panel ? ', from its panel' : ''}. ${ask.undoable ? 'It can be undone.' : 'It cannot be undone.'}`}
  </ConfirmDialog>
)
