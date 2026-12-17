import type { HarnessContext } from '@harnessdesk/cordis-host'
import type { SavedPicture, ToolResultPart } from '@harnessdesk/protocol'
import { saveAs } from './pictures.js'

const bundleId = { type: 'string', description: 'The app bundle identifier.' }
const sizes = { small: 'Small iPhone', large: 'Large iPhone', tablet: 'iPad', foldable: 'Foldable' } as const

export function registerIosWork(ctx: HarnessContext, udid: { type: string; pattern: string }) {
  ctx.tools.register({
    name: 'ios_app_log', title: 'Read iOS app logs',
    description: 'Read recent simulator logs by app subsystem or process, newest last. Filter is literal text.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['bundleId'], properties: {
      udid, bundleId, process: { type: 'string', description: 'Optional app executable name.' },
      filter: { type: 'string', maxLength: 512 }, lines: { type: 'integer', minimum: 1, maximum: 1000, default: 100 },
      level: { type: 'string', enum: ['default','info','debug','error','fault'] },
      since: { type: 'string', pattern: '^[1-9][0-9]{0,2}[smh]$', default: '5m' },
    } },
    execute: async (args: Parameters<typeof ctx.ios.appLog>[0] & { udid?: string }) => {
      const { udid, ...query } = args
      return await ctx.ios.appLog(query, udid) || 'No matching app log lines.'
    },
  })
  ctx.tools.register({
    name: 'ios_crash_reports', title: 'Read iOS crash reports',
    description: 'List app crashes on this simulator, newest first, or give a report id for its full text.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['bundleId'], properties: {
      udid, bundleId, id: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    } },
    execute: async (args: { bundleId: string; id?: string; udid?: string }) => {
      const reports = await ctx.ios.crashReports(args.bundleId, args.id, args.udid)
      return typeof reports === 'string' ? reports : JSON.stringify(reports)
    },
  })
  ctx.tools.register({
    name: 'ios_build', title: 'Build an iOS app',
    description: 'Build a scheme in this checkout for the reserved simulator. Returns the result, diagnostics and app path. Times out after ten minutes.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['scheme'], properties: {
      udid, scheme: { type: 'string' }, destination: { type: 'string', description: 'platform=iOS Simulator,id=<udid> or generic/platform=iOS Simulator.' },
    } },
    execute: async (args: { scheme: string; destination?: string; udid?: string }) => {
      const { udid, ...query } = args
      const specified = /^platform=iOS Simulator,id=([a-f0-9-]{36})$/i.exec(query.destination ?? '')?.[1]
      return ctx.ios.build(query, udid ?? specified)
    },
  })
  ctx.tools.register({
    name: 'ios_screenshots_on', title: 'Compare iOS screen sizes',
    description: 'Install and launch the same app on reserved small and large phones, tablet and foldable. Optionally open the same deep link on each. Returns saved pictures, one labelled sheet and skipped sizes.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['path','bundleId'], properties: {
      path: { type: 'string', description: 'Built .app path.' }, bundleId, url: { type: 'string' }, saveAs,
      settleMs: { type: 'integer', minimum: 0, maximum: 10000, default: 1200 },
    } },
    execute: async (args: { path: string; bundleId: string; url?: string; saveAs?: string; settleMs?: number }, scope) => {
      const { path, bundleId, url, saveAs: name = 'screens', settleMs = 1200 } = args
      if (!Number.isInteger(settleMs) || settleMs < 0 || settleMs > 10000) throw new Error('Choose a wait of 0–10000 ms.')
      const saved: (SavedPicture & { label: string; device: string })[] = [], skipped: string[] = []
      for (const size of Object.keys(sizes) as (keyof typeof sizes)[]) {
        const label = sizes[size]
        try {
          const device = await ctx.ios.reserveSize(size)
          const id = device.udid
          await ctx.ios.install(path, id)
          await ctx.ios.launch(bundleId, id)
          if (url) await ctx.ios.openUrl(url, id)
          await new Promise(resolve => setTimeout(resolve, settleMs))
          const frame = await ctx.ios.frame(id)
          const picture = await ctx.pictures.save(frame.url, name.slice(0, 50) + '-' + size, scope)
          saved.push({ ...picture, label, device: device.name })
        } catch (error) { skipped.push(label + ' — ' + String(error).slice(0, 400)) }
      }
      const parts: ToolResultPart[] = [{ type: 'text', text: JSON.stringify({ saved, skipped }) }]
      if (saved.length < 2) return [...parts, { type: 'text', text: 'A comparison needs two captured sizes.' }]
      const sheet = await ctx.pictures.compare({ pictures: saved.map(p => p.id), labels: saved.map(p => p.label), saveAs: name }, scope)
      parts.push({ type: 'text', text: `Saved picture ${sheet.id} ${sheet.name} ${sheet.path}` },
        { type: 'image', url: sheet.url, mimeType: 'image/png' })
      return parts
    },
  })
}
