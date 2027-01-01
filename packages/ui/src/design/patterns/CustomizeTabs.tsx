import { BarViews } from './BarPlaces'

export type CustomizeSection = 'skill' | 'mcp' | 'plugins'
const SECTIONS = [{ value: 'skill', label: 'Skills' }, { value: 'mcp', label: 'MCP' }, { value: 'plugins', label: 'Plugins' }] as const

/** One section vocabulary for the shared capability destination, among the bar's views. */
export const CustomizeTabs = ({ value, onChange }: {
  readonly value: CustomizeSection
  readonly onChange: (section: CustomizeSection) => void
}) => <BarViews label="Customize sections" items={SECTIONS} value={value} onChange={next => onChange(next as CustomizeSection)} />
