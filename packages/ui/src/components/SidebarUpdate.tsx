import { LeftColumnNavigation, LeftColumnRow } from '../design'
import { useAppUpdate } from '../lib/app-update'
import { desktop } from '../lib/desktop'
import { RefreshIcon } from './Icons'

/** Native advisory lifetime is independent of the current destination. */
export const SidebarUpdate = () => {
  const update = useAppUpdate()
  return update ? <LeftColumnNavigation><LeftColumnRow label={update.label} icon={<RefreshIcon size={16} />}
    disabled={!update.enabled} onClick={() => desktop()?.appUpdateAction?.()} /></LeftColumnNavigation> : null
}
