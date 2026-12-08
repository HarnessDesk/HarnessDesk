import { useState } from 'react'

import type { DashboardView } from '../components/Usage'
import { Tabs, TabsList, TabsTrigger, Text } from '../design'
import { DestinationBar } from './destination-page'
const labels: Record<DashboardView, string> = {
  overview: 'Overview', plans: 'Plans', spend: 'Spend', activity: 'Activity', projects: 'Projects',
}
/**
 * Plans' "1 low" goes away while a refresh leaves its readings unconfirmed and
 * comes back when they land. Once shown, its width stays reserved, so the tabs
 * after it never move under the pointer (blind test round 6, G12: a second
 * click meant for Spend landed on Activity).
 */
export const DashboardBar = ({ view, attention, changeView }: {
  readonly view: DashboardView; readonly attention: number; readonly changeView: (view: DashboardView) => void
}) => {
  const [reserved, setReserved] = useState(0)
  if (attention > 0 && attention !== reserved) setReserved(attention)
  const count = attention > 0
    ? <Text role="meta" tone="warning">{attention} low</Text>
    : reserved > 0 ? <Text role="meta" tone="warning" className="invisible" aria-hidden>{reserved} low</Text> : undefined
  return <>
    <DestinationBar place="Dashboard" />
    <Tabs scrollable value={view} onValueChange={value => changeView(value as DashboardView)}>
      <TabsList aria-label="Dashboard views" data-look="quiet">
        {(Object.keys(labels) as DashboardView[]).map(value => <TabsTrigger key={value} value={value}
          count={value === 'plans' ? count : undefined}>{labels[value]}</TabsTrigger>)}
      </TabsList>
    </Tabs>
  </>
}
