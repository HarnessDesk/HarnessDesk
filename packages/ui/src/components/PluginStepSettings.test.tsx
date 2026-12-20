import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, expect, it } from 'vitest'
import { createLeadFixtureStore } from '../preview/frames-lead'
import { StoreProvider } from '../state/context'
import { PluginStepSettings, pluginStepProjects } from './PluginStepSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const clean: (() => void)[] = []
afterEach(() => clean.splice(0).forEach(fn => fn()))
const settle = () => act(async () => { await new Promise(resolve => setTimeout(resolve, 0)) })
const mount = async (scene: Parameters<typeof createLeadFixtureStore>[0] = 'settings-plugin-steps', hostProject?: string) => {
  const store = createLeadFixtureStore(scene), box = document.createElement('div'); document.body.append(box)
  const calls: { method: string; params: any }[] = []
  const request = store.transport.request.bind(store.transport)
  store.transport.request = (async (method: string, params: unknown) => {
    calls.push({ method, params })
    const answer: any = await request(method as never, params as never)
    // The host names a table by the repository its folder belongs to, which need not be the folder asked about.
    return hostProject && method.startsWith('consent/policy/') ? { ...answer, project: hostProject } : answer
  }) as typeof store.transport.request
  await store.lead.readSettings()
  const root = createRoot(box)
  await act(async () => root.render(<StoreProvider store={store}><PluginStepSettings /></StoreProvider>))
  await settle()
  clean.push(() => { act(() => root.unmount()); box.remove() })
  return { box, calls }
}
const select = (box: HTMLElement, label: string) => box.querySelector<HTMLSelectElement>(`select[aria-label="${label}"]`)!
const choose = async (element: HTMLSelectElement, value: string) => {
  await act(async () => { element.value = value; element.dispatchEvent(new Event('change', { bubbles: true })) })
  await settle()
}

it('lists every step installed plugins declare for the project, each with its mode and the plugin’s default marked', async () => {
  const { box, calls } = await mount()
  expect(calls.find(call => call.method === 'consent/policy/read')?.params).toEqual({ project: '/workspace/storefront' })
  const rows = [...box.querySelectorAll('[data-lead-settings-focus^="steps:"]')].map(row => row.getAttribute('data-lead-settings-focus'))
  expect(rows).toEqual(['steps:poster.post', 'steps:shipper.archive', 'steps:shipper.release', 'steps:shipper.submit-review', 'steps:shipper.upload-testing'])
  expect(select(box, 'Publish post in public (Poster)').value).toBe('off')
  expect(select(box, 'Archive build (Shipper)').value).toBe('act')
  const archive = [...select(box, 'Archive build (Shipper)').options].map(option => option.textContent)
  expect(archive).toEqual(['Off', 'Observe', 'Ask', 'Act (default)'])
  expect(box.textContent).toContain('Cannot be undone')
})

it('offers no Act for a step that is public and cannot be undone, nor where the plugin does not allow it', async () => {
  const { box } = await mount()
  const act = (label: string) => [...select(box, label).options].find(option => option.value === 'act')!
  expect(act('Release build to everyone (Shipper)').disabled).toBe(true)
  expect(act('Publish post in public (Poster)').disabled).toBe(true)
  expect(act('Upload build to testing (Shipper)').disabled).toBe(false)
  expect(box.textContent).toContain('never for a public step that cannot be undone')
})

it('offers no Observe for a step that cannot be undone, and says why on the choice and under the table', async () => {
  const { box } = await mount()
  const observe = (label: string) => [...select(box, label).options].find(option => option.value === 'observe')!
  for (const label of ['Release build to everyone (Shipper)', 'Publish post in public (Poster)']) {
    expect(observe(label).disabled).toBe(true)
    expect(observe(label).title).toMatch(/cannot be undone, and a dry run is left to the plugin/)
  }
  expect(observe('Upload build to testing (Shipper)').disabled).toBe(false)
  expect(observe('Upload build to testing (Shipper)').title).toBe('The plugin does a dry run and reports what it would have done.')
  expect(box.textContent).toContain('Observe is not offered for a step that cannot be undone')
})

it('a choice is saved through the host for this project and shown', async () => {
  const { box, calls } = await mount()
  await choose(select(box, 'Release build to everyone (Shipper)'), 'off')
  expect(calls.filter(call => call.method === 'consent/policy/set').map(call => call.params)).toEqual([{ project: '/workspace/storefront', plugin: 'shipper', action: 'release', mode: 'off' }])
  expect(select(box, 'Release build to everyone (Shipper)').value).toBe('off')
})

it('shows the Lead’s proposal on its row; Apply sets it, No clears it, and neither touches another row', async () => {
  const { box, calls } = await mount()
  expect(box.textContent).toContain('Dex proposes Act.')
  const button = (text: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find(one => one.textContent === text)
  await act(async () => { button('Apply')!.click() })
  await settle()
  expect(calls.filter(call => call.method === 'consent/policy/set').map(call => call.params)).toEqual([{ project: '/workspace/storefront', plugin: 'shipper', action: 'upload-testing', mode: 'act' }])
  expect(select(box, 'Upload build to testing (Shipper)').value).toBe('act')
  expect(box.textContent).not.toContain('proposes')
  expect(button('No')).toBeUndefined()
})

it('a second project has its own table, read when it is picked', async () => {
  const { box, calls } = await mount()
  await choose(select(box, 'Project'), '/workspace/docs')
  expect(calls.filter(call => call.method === 'consent/policy/read').map(call => call.params.project)).toEqual(['/workspace/storefront', '/workspace/docs'])
})

it('shows the table the host answers with when it names the project by its repository', async () => {
  const { box, calls } = await mount('settings-plugin-steps', '/workspace/storefront-repo')
  expect(select(box, 'Archive build (Shipper)').value).toBe('act')
  await choose(select(box, 'Archive build (Shipper)'), 'ask')
  expect(calls.filter(call => call.method === 'consent/policy/set').map(call => call.params.project)).toEqual(['/workspace/storefront'])
  expect(select(box, 'Archive build (Shipper)').value).toBe('ask')
})

it('draws nothing where no installed plugin declares a step', async () => {
  const { box } = await mount('settings-configured')
  expect(box.textContent).toBe('')
})

it('names each project once, by the repository a worktree belongs to', () => {
  expect(pluginStepProjects([
    { path: '/work/app', name: 'app', lastOpenedAt: 3 },
    { path: '/work/app-wt', name: 'app-wt', lastOpenedAt: 2, repo: { root: '/work/app', worktree: true } },
    { path: '/work/docs', name: 'docs', lastOpenedAt: 1 },
  ] as never).map(one => one.path)).toEqual(['/work/app', '/work/docs'])
})
