import type { DashboardView } from '../components/Usage'
import { BarViews, Text } from '../design'
import { DestinationBar } from './destination-page'

const labels: Record<DashboardView, string> = {
  overview: 'Overview', plans: 'Plans', spend: 'Spend', activity: 'Activity', projects: 'Projects',
}

export const DashboardBar = ({ view, attention, changeView }: {
  readonly view: DashboardView; readonly attention: number
  readonly changeView: (view: DashboardView) => void
}) => <>
  <DestinationBar place="Dashboard" />
  <BarViews label="Dashboard views" value={view} onChange={value => changeView(value as DashboardView)}
    items={(Object.keys(labels) as DashboardView[]).map(value => ({ value, label: labels[value] }))}
    trailing={attention > 0 ? <output aria-label="Plans with little or no room">
      <Text role="meta" tone="warning">{attention} low</Text>
    </output> : undefined} />
</>
