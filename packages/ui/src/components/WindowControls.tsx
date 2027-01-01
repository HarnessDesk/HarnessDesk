import { useSnapshot, useStore } from '../state/context'
import { sidebarPlacement } from '../state/workbench'
import { Button, MenuItem } from '../design'
import { useSidebarHistory } from '../lib/use-sidebar-history'
import { ArrowLeftIcon, ArrowRightIcon, SidebarIcon } from './Icons'
import styles from './WindowControls.module.css'

/** Whether the arrows stand in the bar now: not while the sidebar is a column with room for them, and never in Settings, which has a way back of its own. */
export const useHistoryInBar = (): boolean => {
  const snapshot = useSnapshot(), settings = snapshot.workbench.navigation.current.kind === 'settings'
  const placement = sidebarPlacement(snapshot), folded = useSidebarHistory(placement === 'column', settings)
  return !settings && (placement !== 'column' || folded)
}

/**
 * The controls that live on the title-bar row, beside the traffic lights:
 * toggle the sidebar, and step back and forward through what the middle has
 * shown — a conversation or a room, because those are the two things it can be
 * and losing either is losing your place. Rendered by the sidebar while it
 * stands as a column, and by the header of whatever the middle shows while it
 * does not — put away, or floating over a narrow window — so the controls
 * never leave the row the eye expects them on.
 *
 * When the standing sidebar's own history folds, main carries the arrows alone.
 *
 * Settings keeps its way out on this row too. Its Back lives at the top of
 * the category list, and when that column is put away — a raised text size
 * folds it — a labelled Back stands here, so leaving Settings never depends on
 * finding the list behind an unlabelled pane icon.
 */
export const WindowControls = ({ sidebarRow = false, history = true, menu = false, close }: { sidebarRow?: boolean; history?: boolean; menu?: boolean; close?: () => void } = {}) => {
  const store = useStore()
  const snapshot = useSnapshot()
  const settings = snapshot.workbench.navigation.current.kind === 'settings'
  const placement = sidebarPlacement(snapshot)
  const shown = placement !== 'away'
  const historyInMain = useSidebarHistory(placement === 'column', settings)
  if (!sidebarRow && placement === 'column' && !historyInMain) return null
  const historyOnly = !sidebarRow && placement === 'column'
  const navigation = history && !settings
  const leaveSettings = settings && !sidebarRow && placement !== 'column'
  if (menu) return navigation ? <>
    <MenuItem icon={<ArrowLeftIcon size={16} />} label="Back" disabled={!snapshot.navCanBack} onSelect={() => { void store.navigateBack(); close?.() }} />
    <MenuItem icon={<ArrowRightIcon size={16} />} label="Forward" disabled={!snapshot.navCanForward} onSelect={() => { void store.navigateForward(); close?.() }} />
  </> : null
  return (
    <span className={styles.group}>
      {!historyOnly && <Button
        variant="ghost" size="icon-sm" className="hd-no-drag"
        onClick={() => store.toggleSidebar()}
        title={shown ? 'Hide the sidebar' : 'Show the sidebar'}
        aria-label={shown ? 'Hide sidebar' : 'Show sidebar'}
      >
        <SidebarIcon />
      </Button>}
      {leaveSettings && <Button variant="ghost" size="sm" className="hd-no-drag"
        onClick={() => void store.leaveSettings()} title="Leave Settings">
        <ArrowLeftIcon size={13} />Back
      </Button>}
      {navigation && <span>
        <Button
          variant="ghost" size="icon-sm" className="hd-no-drag"
          disabled={!snapshot.navCanBack}
          onClick={() => void store.navigateBack()}
          title="Back"
          aria-label="Back"
        >
          <ArrowLeftIcon />
        </Button>
      </span>}
      {navigation && <span>
        <Button
          variant="ghost" size="icon-sm" className="hd-no-drag"
          disabled={!snapshot.navCanForward}
          onClick={() => void store.navigateForward()}
          title="Forward"
          aria-label="Forward"
        >
          <ArrowRightIcon />
        </Button>
      </span>}
    </span>
  )
}
