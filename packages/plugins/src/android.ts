import { phoneInput } from './phone-input.js'
import type { AndroidAction } from '@harnessdesk/cordis-host'
import { saveAs, savePictures } from './pictures.js'
import type { HarnessContext, HarnessPlugin } from '@harnessdesk/cordis-host'

/**
 * Android devices and emulators, as tools every agent can call.
 *
 * The engine is `ctx.android` (adb in the plugin host). Screencap pixels
 * ARE Android's input coordinate space, so the see-then-act contract is
 * exact: tap what the screenshot showed. A machine without adb gets a
 * sentence naming the install.
 *
 * Every tool that acts on a device takes an optional `serial` — the column
 * `android_devices` prints. With one device attached it is never needed and
 * adb picks it, as it always has; with several, adb refuses anything that
 * does not name one, and that refusal comes back listing the devices to
 * choose from. There was no way to name one before, so a second emulator
 * broke every tool here at once (#42).
 */

/** The device a tool call names, if it names one. */
const serialOf = (args: { readonly serial?: unknown }): string | undefined =>
  typeof args.serial === 'string' && args.serial.trim().length > 0 ? args.serial.trim() : undefined

const SERIAL = {
  type: 'string',
  description: 'Which device, by the serial android_devices prints. Needed only when more than one is connected.',
} as const

export const androidPlugin: HarnessPlugin = {
  manifest: {
    id: 'android',
    name: 'Android',
    description:
      'Install, launch, see, tap, and type on Android devices and emulators — so an agent can run and verify the app it just built.',
    permissions: { android: true },
  },
  plugin: {
    name: 'android',
    inject: ['tools', 'android', 'pictures'],
    apply(ctx: HarnessContext) {
      const look = async (note: string, serial: string | undefined) => {
        const shot = await ctx.android.frame(serial)
        return [
          { type: 'text' as const, text: `${note || 'Screen'} · ${shot.width} × ${shot.height} pixels · ${shot.frameId}` },
          { type: 'image' as const, url: shot.url, mimeType: 'image/png' },
        ]
      }

      ctx.tools.register({
        name: 'android_devices',
        title: 'List Android devices',
        description: 'List connected Android devices and running emulators, each with the serial the other Android tools take.',
        inputSchema: { type: 'object', properties: {} },
        execute: async () => {
          const devices = await ctx.android.devices()
          if (devices.length === 0) return 'No Android device or emulator is connected.'
          return devices.map((d) => `${d.serial} · ${d.state} · ${d.description}`).join('\n')
        },
      })

      ctx.tools.register({
        name: 'android_install',
        title: 'Install an Android app',
        description: 'Install an APK onto the connected device or emulator.',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string', description: 'Path to the .apk.' }, serial: SERIAL },
          required: ['path'],
        },
        execute: async (args: { path: string; serial?: string }) => {
          await ctx.android.install(String(args.path), serialOf(args))
          return `Installed ${String(args.path)}.`
        },
      })

      ctx.tools.register({
        name: 'android_launch',
        title: 'Launch an Android app',
        description:
          'Launch an app: a package name (com.example.app) or a full component (com.example.app/.MainActivity). Returns a screenshot.',
        inputSchema: {
          type: 'object',
          properties: { target: { type: 'string' }, serial: SERIAL },
          required: ['target'],
        },
        execute: async (args: { target: string; serial?: string }) => {
          await ctx.android.launch(String(args.target), serialOf(args))
          await new Promise((resolve) => setTimeout(resolve, 1_500))
          return look(`Launched ${String(args.target)}`, serialOf(args))
        },
      })

      ctx.tools.register({
        name: 'android_screenshot',
        title: 'Screenshot the Android device',
        description: 'Screenshot the device. Tap coordinates use these exact pixels.',
        inputSchema: { type: 'object', properties: { serial: SERIAL, saveAs } },
        execute: async (args: { serial?: string; saveAs?: string }, scope) => savePictures(ctx, scope, args.saveAs, await look('', serialOf(args))),
      })

      ctx.tools.register({
        name: 'android_tap',
        title: 'Tap the Android device',
        description:
          'Tap at coordinates in the pixels of the screenshots (origin top-left), then return a fresh screenshot.',
        inputSchema: {
          type: 'object',
          properties: {
            x: { type: 'number', description: 'Pixels from the left.' },
            y: { type: 'number', description: 'Pixels from the top.' },
            serial: SERIAL,
          },
          required: ['x', 'y'],
        },
        execute: async (args: { x: number; y: number; serial?: string }) => {
          await ctx.android.tap(Number(args.x), Number(args.y), serialOf(args))
          await new Promise((resolve) => setTimeout(resolve, 500))
          return look(`Tapped (${Number(args.x)}, ${Number(args.y)})`, serialOf(args))
        },
      })

      ctx.tools.register({
        name: 'android_key',
        title: 'Press an Android key',
        description: 'Press a key: ENTER, BACK, HOME, TAB, or any KEYCODE_* name. Returns a screenshot.',
        inputSchema: {
          type: 'object',
          properties: { key: { type: 'string' }, serial: SERIAL },
          required: ['key'],
        },
        execute: async (args: { key: string; serial?: string }) => {
          await ctx.android.key(String(args.key), serialOf(args))
          await new Promise((resolve) => setTimeout(resolve, 400))
          return look(`Pressed ${String(args.key)}`, serialOf(args))
        },
      })

      ctx.tools.register({
        name: 'android_text',
        title: 'Type on the Android device',
        description: 'Type text into the focused field, then return a screenshot.',
        inputSchema: {
          type: 'object',
          properties: { text: { type: 'string' }, serial: SERIAL },
          required: ['text'],
        },
        execute: async (args: { text: string; serial?: string }) => {
          await ctx.android.text(String(args.text), serialOf(args))
          await new Promise((resolve) => setTimeout(resolve, 400))
          return look('Typed', serialOf(args))
        },
      })

      const { defs, gestures } = phoneInput({ serial: SERIAL })
      for (const input of gestures) ctx.tools.register({
        name: 'android_' + input.name, title: input.title,
        description: input.title + '. Use original screenshot pixels. Returns a fresh frame.' +
          (input.kind === 'drag' ? ' Repeat the start point with a later tMs to hold before moving.' : ''),
        inputSchema: { type: 'object', $defs: defs, properties: { ...input.properties, saveAs }, required: [...input.required], additionalProperties: false },
        execute: async (args: Record<string, unknown>, scope) => {
          const { serial, saveAs: name, ...values } = args
          const action = { ...('defaults' in input ? input.defaults : {}), ...values, kind: input.kind } as AndroidAction
          const frame = await ctx.android.interact(action, serialOf({ serial }))
          return savePictures(ctx, scope, name as string | undefined, [
            { type: 'text', text: `${frame.width} × ${frame.height} pixels · ${frame.frameId}` },
            { type: 'image', url: frame.url, mimeType: 'image/png' },
          ])
        },
      })
      ctx.tools.register({
        name: 'android_open_url', title: 'Open a URL on Android', description: 'Open a web URL or deep link and return the screen.',
        inputSchema: { type: 'object', properties: { serial: SERIAL, url: { type: 'string' }, saveAs }, required: ['url'], additionalProperties: false },
        execute: async (args: { serial?: string; url: string; saveAs?: string }, scope) => {
          const serial = serialOf(args)
          await ctx.android.openUrl(args.url, serial)
          return savePictures(ctx, scope, args.saveAs, await look('Opened link', serial))
        },
      })
      ctx.tools.register({
        name: 'android_terminate', title: 'Stop an Android app', description: 'Force-stop an app by package name.',
        inputSchema: { type: 'object', properties: { serial: SERIAL, bundleId: { type: 'string', description: 'Android package name.' } }, required: ['bundleId'], additionalProperties: false },
        execute: async (args: { serial?: string; bundleId: string }) => {
          await ctx.android.terminate(args.bundleId, serialOf(args))
          return `Terminated ${args.bundleId}.`
        },
      })
      for (const setting of ['appearance', 'font_scale'] as const) {
        const mode = setting === 'appearance'
        const label = mode ? 'appearance' : 'font scale'
        ctx.tools.register({
          name: 'android_get_' + setting, title: 'Read Android ' + label, description: 'Read the current Android ' + label + '.',
          inputSchema: { type: 'object', properties: { serial: SERIAL }, additionalProperties: false },
          execute: async (args: { serial?: string }) => mode ? ctx.android.getAppearance(serialOf(args)) : String(await ctx.android.getFontScale(serialOf(args))),
        })
        ctx.tools.register({
          name: 'android_set_' + setting, title: 'Set Android ' + label, description: 'Set Android ' + label + ' and check the result.',
          inputSchema: { type: 'object', properties: { serial: SERIAL, ...(mode
            ? { appearance: { type: 'string', enum: ['light', 'dark'] } }
            : { scale: { type: 'number', minimum: 0.5, maximum: 2 } }) }, required: [mode ? 'appearance' : 'scale'], additionalProperties: false },
          execute: async (args: { serial?: string; appearance: 'light' | 'dark'; scale: number }) => {
            const requested = mode ? args.appearance : args.scale
            const observed = mode ? await ctx.android.setAppearance(args.appearance, serialOf(args)) : await ctx.android.setFontScale(args.scale, serialOf(args))
            return { requested, observed, applied: requested === observed }
          },
        })
      }

      ctx.tools.register({
        name: 'android_logcat',
        title: 'Read Android logs',
        description: 'The last lines of logcat, optionally filtered to one tag.',
        inputSchema: {
          type: 'object',
          properties: {
            lines: { type: 'number', description: 'How many lines (default 100, max 1000).' },
            tag: { type: 'string', description: 'Only this tag.' },
            serial: SERIAL,
          },
        },
        execute: async (args: { lines?: number; tag?: string; serial?: string }) =>
          ctx.android.logcat(Number(args.lines) || 100, args.tag ? String(args.tag) : undefined, serialOf(args)),
      })
    },
  },
}
