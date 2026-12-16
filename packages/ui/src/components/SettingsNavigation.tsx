import { lazy, Suspense, useState } from 'react'
import type { Section } from '../app/settings-destination'
import { LeftColumnHead, LeftColumnRow, LeftColumnSettings, Search, Text } from '../design'
import { ArrowLeftIcon } from './Icons'
import { moveSettingsNavigationFocus } from './settings-navigation-focus'

const SettingsNavigationRows = lazy(() => import('./Settings').then(({ SettingsNavigationRows }) => ({ default: SettingsNavigationRows })))

export const SettingsNavigation = ({ section, onSection, onBack }: {
  section: Section; onSection: (section: Section) => void; onBack: () => void
}) => {
  const [query, setQuery] = useState('')
  // Keep Back mounted and focused while the Settings chunk loads.
  return <LeftColumnSettings onKeyDown={moveSettingsNavigationFocus} header={<>
    <LeftColumnRow label="Back" icon={<ArrowLeftIcon size={16} />} onClick={onBack} />
    <LeftColumnHead search={<Search value={query} onChange={setQuery}
      label="Search settings" placeholder="Search settings…" onKeyDown={event => {
        if (event.nativeEvent.isComposing || (event.key !== 'ArrowDown' && event.key !== 'Enter')) return
        const first = event.currentTarget.closest('[data-left-settings]')
          ?.querySelector<HTMLButtonElement>('[data-left-group] [data-sidebar="menu-button"]:not(:disabled)')
        if (!first) return
        event.preventDefault()
        if (event.key === 'ArrowDown') first.focus()
        else if (!event.repeat) first.click()
      }} />} /></>}>
    <Suspense fallback={<Text as="p" role="meta"><span role="status">Loading settings sections…</span></Text>}>
      <SettingsNavigationRows section={section} onSection={onSection} query={query} />
    </Suspense>
  </LeftColumnSettings>
}
