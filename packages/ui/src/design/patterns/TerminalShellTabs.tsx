import { CrossIcon, PlusIcon } from '../../components/Icons'
import { Button } from '../ui/button'
import { ToolPaneDocumentTab } from '../ui/tool-pane'
import { DockPanelBar } from './DockPanel'
import { DocumentTabStrip } from './DocumentTabStrip'
import { MenuItem } from './Menu'

export interface TerminalShellTab {
  readonly id: string
  readonly label: string
  readonly title: string
  readonly onClose: () => void
}

/** The shell tabs and panel actions share one row above the terminal screen. */
export const TerminalShellTabs = ({
  tabs,
  value,
  newShellTitle,
  onValueChange,
  onNewShell,
  onCloseTerminal,
}: {
  readonly tabs: readonly TerminalShellTab[]
  readonly value: string | null
  readonly newShellTitle: string
  readonly onValueChange: (id: string) => void
  readonly onNewShell: () => void
  readonly onCloseTerminal: () => void
}) => (
  <DockPanelBar data-terminal-shell-tabs="" title="Press Escape, then Tab within 1.5 seconds to focus the panel controls. A single Escape is sent to the shell immediately. ⌘J goes back to the message box.">
    <DocumentTabStrip tabs={tabs} value={value} onValueChange={onValueChange} aria-label="Terminal shells"
      menuActions={tabs.length > 1 && <MenuItem label="Close all shells" danger onSelect={onCloseTerminal} />}>
      {tabs.map(tab => {
        const selected = tab.id === value
        return <ToolPaneDocumentTab key={tab.id} className="group/tab hd-no-drag"
          role="tab" aria-selected={selected} aria-label={tab.label} tabIndex={selected ? 0 : -1}
          data-active={selected ? '' : undefined} title={tab.title}
          onClick={() => onValueChange(tab.id)}
          onKeyDown={event => {
            if (event.target !== event.currentTarget || (event.key !== 'Enter' && event.key !== ' ')) return
            event.preventDefault()
            onValueChange(tab.id)
          }}>
          <span className="truncate">{tab.label}</span>
          <Button type="button" variant="reveal" size="icon-xs" data-terminal-shell-close="" aria-label={`Close ${tab.label}`}
            title={`Close ${tab.label}`} onClick={event => { event.stopPropagation(); tab.onClose() }}>
            <CrossIcon size={11} />
          </Button>
        </ToolPaneDocumentTab>
      })}
    </DocumentTabStrip>
    <span data-terminal-shell-actions="" className="flex shrink-0 items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label="New shell"
        title={newShellTitle}
        onClick={onNewShell}
      ><PlusIcon size={12} /></Button>
    </span>
  </DockPanelBar>
)
