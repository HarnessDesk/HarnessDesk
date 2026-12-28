import { Suspense, useEffect, useRef, useState } from 'react'
import type { RuntimeId } from '@harnessdesk/protocol'
import { DestinationBody, EmptyState, Button, FaultBoundary, Page, Text } from '../design'
import { DestinationPageScope } from '../panels/destination-page'
import { useSnapshot, useStore } from '../state/context'
import type { PageDestination } from '../state/destinations'
import { MAIN_PAGE_ENTRIES } from './main-page-entries'
export const MIGRATED_PAGE_KINDS = Object.keys(MAIN_PAGE_ENTRIES) as PageDestination['kind'][]
export const isMainPage = (kind: string, leadAvailable = false): boolean => (kind !== 'lead' || leadAvailable) && Object.hasOwn(MAIN_PAGE_ENTRIES, kind)
/** Which page of a destination is showing, for the ones that swap a list for one of its items in the same scroll area. */
const pageWithin = (page: PageDestination): string | undefined => {
  switch (page.kind) {
    case 'settings': return page.route.kind === 'section' && page.route.focus ? undefined : JSON.stringify(page.route)
    case 'agents': return JSON.stringify([page.id])
    case 'plugins': case 'library': return JSON.stringify([page.section, page.id ?? null])
    case 'flows': return JSON.stringify([page.root, page.id, page.origin])
    default: return undefined
  }
}
export const MainPages = ({onSignIn,onNewTeam,onChooseFolder=()=>{},libraryImportIntent,suspended=false}: {
  readonly onSignIn:(runtime:RuntimeId)=>void;readonly onNewTeam:(root?:string)=>void;readonly libraryImportIntent:number;readonly suspended?:boolean
  /** The app's one folder chooser, offered where a page needs a project and none is open. */
  readonly onChooseFolder?:()=>void
}) => {
  // Retained page callbacks need only these fields, not the full session map.
  const store=useStore(), snapshot=useSnapshot(), current=snapshot.workbench.navigation.current, leadAvailable=snapshot.leadAvailable
  const live=useRef({current,suspended,generation:0,mounted:true})
  if(live.current.current!==current || live.current.suspended!==suspended) live.current={current,suspended,generation:live.current.generation+1,mounted:live.current.mounted}
  useEffect(()=>{live.current.mounted=true;return()=>{live.current.mounted=false}},[])
  const [held,setHeld]=useState<Partial<Record<PageDestination['kind'],PageDestination>>>({})
  if (!leadAvailable && held.lead) { const {lead: _lead, ...remaining} = held; setHeld(remaining) }
  if(current.kind!=='work' && isMainPage(current.kind, leadAvailable) && held[current.kind]!==current) setHeld({...held,[current.kind]:current})
  return <>{Object.values(held).flatMap(page=>page && isMainPage(page.kind, leadAvailable)?[page]:[]).map(page=>{
    const active=!suspended && current.kind===page.kind
    const generation=live.current.generation
    const owns=():boolean=>active && live.current.mounted && !live.current.suspended && live.current.generation===generation && store.getSnapshot().workbench.navigation.current===page
    const visit=(target:PageDestination):void=>{if(owns())store.openDestination(target)}
    const replace=(target:PageDestination):void=>{if(owns())store.replaceDestination(target)}
    return <DestinationBody key={page.kind} id={page.kind} active={active} stableGutter={page.kind === 'settings' || page.kind === 'dashboard'}
      scrollKey={pageWithin(page)} scrollReturn={page.kind !== 'settings'}>
      <DestinationPageScope owner={`destination:${page.kind}`} active={active}>
        {/* A page keeps its own frame when it cannot be drawn: the bar over it holds the window's controls. */}
        <FaultBoundary part={page.kind} size="area" subject={JSON.stringify(page)} fallback={({ sentence, label, again }) =>
          <Page width="reading" fill><EmptyState data-slot="fault" role="status" fill title={sentence}><Button variant="outline" size="sm" onClick={again}>{label}</Button></EmptyState></Page>}>
        <Suspense fallback={active ? <Page width="reading"><Text as="p" role="meta"><span role="status">Loading page…</span></Text></Page> : null}>
          {MAIN_PAGE_ENTRIES[page.kind]?.({page,visit,replace,onSignIn,onNewTeam,onChooseFolder,libraryImportIntent})}
        </Suspense>
        </FaultBoundary>
      </DestinationPageScope>
    </DestinationBody>
  })}</>
}
