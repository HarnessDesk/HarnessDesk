import { useState } from 'react'

import type { DashboardView } from '../components/Usage'
import { Tabs, TabsList, TabsTrigger, Text } from '../design'
import { DestinationBar } from './destination-page'
const labels: Record<DashboardView, string> = {
  overview: 'Overview', plans: 'Plans', spend: 'Spend', activity: 'Activity', projects: 'Projects',
}
/**
 * Plans' "1 low" goes away while a refresh leaves its readings unconfirmed and
 * comes back when they land. While that refresh is in flight (`pending`) its
 * width stays reserved, so the tabs after it never move under the pointer
 * (blind test round 6, G12: a second click meant for Spend landed on
 * Activity). A 0 read once nothing is pending is a real 0 and gives the gap back.
 */
export const DashboardBar = ({ view, attention, pending = false, changeView }: {
  readonly view: DashboardView; readonly attention: number; readonly pending?: boolean
  readonly changeView: (view: DashboardView) => void
}) => {
  const [reserved, setReserved] = useState(0)
  if (attention > 0 && attention !== reserved) setReserved(attention)
  else if (attention === 0 && !pending && reserved !== 0) setReserved(0)
  const count = attention > 0
    ? <Text role="meta" tone="warning">{attention} low</Text>
    : pending && reserved > 0 ? <Text role="meta" tone="warning" className="invisible" aria-hidden>{reserved} low</Text> : undefined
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
