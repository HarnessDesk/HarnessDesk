import { lazy, useRef, type ReactNode } from 'react'
import type { RuntimeId } from '@harnessdesk/protocol'
import type { PageDestination } from '../state/destinations'
import { libraryBack } from '../state/destinations'
import { useStore } from '../state/context'
import { LibraryChanges } from '../components/LibraryChanges'
import { LibrarySection } from '../components/Library'
import { Page } from '../design'
import { PluginsSection } from '../components/PluginsSection'
import { AgentsWindow } from '../components/AgentsWindow'
import { TeamsWindow } from '../components/TeamsWindow'
import { ChangesReview } from '../components/ChangesReview'
import { LeadPage } from '../components/LeadPage'
import { AppPage } from '../components/AppPage'

const DashboardEntry = lazy(() => import('../components/Usage').then(({ DashboardEntry }) => ({ default: DashboardEntry })))
const Settings = lazy(() => import('../components/Settings').then(({ Settings }) => ({ default: Settings })))
const FlowsWindow = lazy(() => import('../components/FlowsWindow').then(({ FlowsWindow }) => ({ default: FlowsWindow })))
const FlowPage = lazy(() => import('../components/FlowPage').then(({ FlowPage }) => ({ default: FlowPage })))
export interface MainPageInput {
  readonly page: PageDestination
  readonly visit: (target: PageDestination) => void
  readonly replace: (target: PageDestination) => void
  readonly onSignIn: (runtime: RuntimeId) => void
  /** A New Team in `root` when given (the Teams board's project filter), else the open project. */
  readonly onNewTeam: (root?: string) => void
  /** The app's one folder chooser: a page that needs a project offers it where it says so. */
  readonly onChooseFolder?: () => void
  readonly libraryImportIntent: number
}
/**
 * The Library destination's own page.
 *
 * Back to Library is a step into the store's one history when a Library page
 * is behind the Changes page, and otherwise a visit to the section last used
 * (`state/destinations`, `libraryBack`). It is a component rather than a
 * branch of the registry so the store can be read where it is used.
 */
const LibraryPage = ({ page, visit, libraryImportIntent }: MainPageInput) => {
  const store = useStore()
  // Returning from Changes remounts the section with the same request.
  const lastHandledImport = useRef(0)
  if (page.kind !== 'library') return null
  const back = (): void => {
    const target = libraryBack(store.getSnapshot().workbench.navigation)
    if (target.step) { void store.navigateBack(); return }
    visit({ kind: 'library', section: target.section })
  }
  return <Page width="wide">{page.section === 'changes'
    ? <LibraryChanges onBack={back} />
    : <LibrarySection id={page.id} section={page.section} onSection={section => visit({ kind: 'library', section })}
        importIntent={libraryImportIntent} lastHandledImport={lastHandledImport} />}</Page>
}
export const MAIN_PAGE_ENTRIES: Partial<Record<PageDestination['kind'], (input: MainPageInput) => ReactNode>> = {
  lead: ({page}) => <LeadPage focus={page.kind === 'lead' ? page.focus : null} nonce={page.kind === 'lead' ? page.nonce : undefined} />,
  flows: ({page,visit,onChooseFolder}) => page.kind === 'flows'
    ? page.root === null
      ? <FlowsWindow onChooseFolder={onChooseFolder} onNew={root => visit({kind:'flows',root,id:null,origin:null})} onOpen={(root,id,origin,name) => visit({kind:'flows',root,id,origin,name})} />
      : <FlowPage key={JSON.stringify(page)} root={page.root} id={page.id} origin={page.origin ?? undefined} start={page.start} name={page.name} onBack={() => visit({kind:'flows',root:null,id:null,origin:null})} /> : null,
  dashboard: input => <DashboardEntry {...input} />,
  agents: ({ page, visit }) => page.kind === 'agents'
    ? <AgentsWindow focus={page.id} onFocus={id => visit({ kind: 'agents', id })} /> : null,
  library: input => <LibraryPage {...input} />,
  plugins: ({ page, visit }) => page.kind === 'plugins'
    ? <Page width={page.id === null ? 'wide' : 'reading'}><PluginsSection section={page.section} id={page.id}
        onSection={section => visit({ kind: 'plugins', section, id: null })}
        onPlugin={id => visit({ kind: 'plugins', section: 'installed', id })} /></Page> : null,
  app: ({ page }) => page.kind === 'app' ? <AppPage key={page.id} id={page.id} /> : null,
  'changes-review': ({ page }) => page.kind === 'changes-review'
    ? <ChangesReview root={page.root} returnTo={page.returnTo} member={page.member} whole={page.whole} commit={page.commit} /> : null,
  settings: ({page,visit,onSignIn}) => page.kind === 'settings'
    ? <Settings route={page.route} onRoute={route=>visit({kind:'settings',route})} onSignIn={onSignIn} /> : null,
  teams: ({page,replace,onNewTeam,onChooseFolder}) => page.kind === 'teams'
    ? <TeamsWindow filter={page.filter} onFilter={filter=>replace({kind:'teams',filter})} onNew={onNewTeam} onChooseFolder={onChooseFolder}/> : null,
}
