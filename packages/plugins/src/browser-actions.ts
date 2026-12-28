import type { HarnessContext, PointerTarget } from '@harnessdesk/cordis-host'
import type { ToolResultPart } from '@harnessdesk/protocol'

import { saveAs, savePictures } from './pictures.js'

type Shot = 'full' | 'small' | 'none'
type Target = { ref?: string; x?: number; y?: number }
type Step = Target & {
  saveAs?: string
  kind?: string
  action?: string
  toRef?: string
  toX?: number
  toY?: number
  deltaX?: number
  deltaY?: number
  key?: string
  keys?: string[]
  button?: 'left' | 'right' | 'middle'
  modifiers?: string[]
  count?: number
  holdMs?: number
  durationMs?: number
  scale?: number
  touch?: boolean
  intervalMs?: number
  frames?: number
  text?: string
  submit?: boolean
  ms?: number
  selector?: string
  gone?: string
  timeoutMs?: number
  expression?: string
  shot?: Shot
  fullPage?: boolean
}

export const shot = { type: 'string', enum: ['full', 'small', 'none'] }
const ref = { type: 'string', description: 'A ref from browser_read_page.' }
const number = { type: 'number' }
const integer = { type: 'integer' }
const string = { type: 'string' }
const boolean = { type: 'boolean' }
const targetFields = { ref, x: number, y: number }
const modifiers = { type: 'array', items: string, description: 'Alt, Ctrl, Meta or Shift.' }
const clickFields = { ...targetFields, button: { type: 'string', enum: ['left', 'right', 'middle'] }, count: number, modifiers }
const motion = { holdMs: integer, frames: integer, intervalMs: integer }
const keyFields = { key: string, keys: { type: 'array', items: string }, count: number, modifiers, ...motion }
const pointerFields = {
  action: { type: 'string', enum: ['hover', 'scroll', 'drag', 'press', 'pinch'] },
  ...targetFields, toRef: string, toX: number, toY: number, deltaX: number, deltaY: number,
  ...motion, touch: boolean, durationMs: integer, scale: number,
}
const typeFields = { text: string, ref, submit: boolean }
const screenshotFields = { saveAs, fullPage: boolean, ref, shot }
const instructions = 'Run up to 20 steps in 45 seconds. Use the matching tool fields, wait with ms or page conditions. Evaluate masks only saved sign-in secrets. One final picture by default.'
const stepFields = {
  kind: { type: 'string', enum: ['key', 'pointer', 'click', 'type', 'wait', 'evaluate', 'screenshot'] },
  ...clickFields, ...pointerFields, ...keyFields, ...typeFields, ...screenshotFields,
  ms: integer, selector: string, gone: string, timeoutMs: integer, expression: string,
}

export function shotMode(value: unknown): Shot {
  if (value === undefined) return 'full'
  if (value === 'full' || value === 'small' || value === 'none') return value
  throw new Error('Choose full, small or none for shot.')
}

const target = ({ ref, x, y }: Target): PointerTarget => {
  if (ref) return { ref }
  if (typeof x === 'number' && Number.isFinite(x) && typeof y === 'number' && Number.isFinite(y)) return { x, y }
  throw new Error('Give a ref from browser_read_page or x and y in full screenshot pixels.')
}

export const aimNote = (factor: number): string =>
  ` Scaled preview. Multiply x and y by ${Number(factor.toFixed(4))} for full screenshot coordinates.`

const image = (url: string): ToolResultPart => ({ type: 'image', url, mimeType: 'image/png' })
const line = (text: string): ToolResultPart => ({ type: 'text', text })
const oneLine = (text: string) => text.replace(/[\r\n]+/g, ' ')
export const screenshotUnavailable = 'The screenshot could not be taken.'

export function browserActions(ctx: HarnessContext) {
  const picture = async (mode: Shot, args: Step = {}) => {
    const options = { ...(args.fullPage ? { fullPage: true } : {}), ...(args.ref ? { ref: args.ref } : {}) }
    if (mode === 'none') return { note: '', parts: [] }
    if (mode === 'small') {
      const small = await ctx.browser.smallPicture(options)
      return { note: aimNote(small.factor), parts: [image(small.url)] }
    }
    return { note: '', parts: [image(await ctx.browser.screenshot(options))] }
  }

  const describePage = async (note: string, photo: Awaited<ReturnType<typeof picture>>): Promise<ToolResultPart[]> => {
    const page = await ctx.browser.page()
    return [line(`${note ? note + ' — ' : ''}${page.title || '(untitled)'} — ${page.url}${photo.note ? '\n' + photo.note.trim() : ''}`), ...photo.parts]
  }

  const look = async (mode: Shot, args?: Step) => describePage('', await picture(mode, args))
  const pictureAfterAction = (mode: Shot) => picture(mode).catch(() => null)
  const afterAction = async (note: string, mode: Shot): Promise<ToolResultPart[]> => {
    const photo = await pictureAfterAction(mode)
    return photo ? describePage(note, photo) : [line(`${note}\n${screenshotUnavailable}`)]
  }

  const wait = (args: Step) => ctx.browser.waitFor({
    ...(args.ms !== undefined ? { ms: args.ms } : {}),
    ...(args.selector ? { selector: args.selector } : {}),
    ...(args.text ? { text: args.text } : {}),
    ...(args.gone ? { gone: args.gone } : {}),
    ...(args.timeoutMs !== undefined ? { timeoutMs: args.timeoutMs } : {}),
  })
  const evaluate = async (args: Step) => {
    if (typeof args.expression !== 'string') throw new Error('Give an expression to evaluate.')
    return JSON.stringify(await ctx.browser.evaluate(args.expression)) ?? 'undefined'
  }

  const act = async (kind: string, args: Step, parts: ToolResultPart[], label = ''): Promise<string> => {
    const describe = (note: string, motion: Awaited<ReturnType<typeof ctx.browser.key>>) => {
      if (!motion?.requested) return note
      for (const frame of motion.frames) parts.push(line(`${label}+${frame.elapsedMs} ms.${aimNote(frame.factor)}`), image(frame.url))
      return motion.frames.length === motion.requested ? note
        : `${note}. Captured ${motion.frames.length} of ${motion.requested} frames. Capture was slow or the action ended early.`
    }
    switch (kind) {
      case 'key': {
        const single = args.keys === undefined && typeof args.key === 'string' && args.key.length > 0
        const chord = args.key === undefined && Array.isArray(args.keys) && args.keys.length > 0 &&
          args.keys.every(k => typeof k === 'string' && k.length > 0)
        if (!single && !chord) {
          throw new Error('Give either key or a nonempty keys list, never both.')
        }
        const keys = args.key ?? args.keys!
        const result = await ctx.browser.key(keys, args.count ?? 1, args.modifiers ?? [], args)
        return describe('Pressed ' + (args.modifiers ?? []).concat(keys).join('+'), result)
      }
      case 'pointer':
        switch (args.action) {
          case 'hover':
            await ctx.browser.hover(target(args))
            return 'Hovered'
          case 'scroll':
            await ctx.browser.scroll(args.deltaX ?? 0, args.deltaY ?? 400, args.ref || args.x !== undefined ? target(args) : undefined)
            return 'Scrolled'
          case 'press':
            return describe('Pressed', await ctx.browser.press(target(args), args))
          case 'drag': {
            const to = args.toRef ? { ref: args.toRef } : target({ x: args.toX!, y: args.toY! })
            return describe('Dragged', await ctx.browser.drag(target(args), to, args))
          }
          case 'pinch':
            return describe('Pinched', await ctx.browser.pinch(target(args), { ...args, scale: args.scale! }))
          default:
            throw new Error('Choose hover, scroll, press, drag or pinch.')
        }
      case 'click': {
        const where = target(args)
        const options = { ...(args.button ? { button: args.button } : {}), ...(args.count ? { count: args.count } : {}),
          ...(args.modifiers ? { modifiers: args.modifiers } : {}) }
        if ('ref' in where) await ctx.browser.clickRef(where.ref, options)
        else await ctx.browser.click(where.x, where.y, options)
        return `Clicked ${'ref' in where ? where.ref : `(${where.x}, ${where.y})`}`
      }
      case 'type':
        if (typeof args.text !== 'string') throw new Error('Give the text to type.')
        await ctx.browser.type(args.text, { ...(args.ref ? { ref: args.ref } : {}), ...(args.submit ? { submit: true } : {}) })
        return 'Typed'
      case 'wait':
        if (!await wait(args)) throw new Error('Timed out waiting for the page.')
        return args.ms !== undefined ? `Waited ${args.ms} ms` : args.gone ? 'Disappeared' : 'Appeared'
      case 'evaluate':
        return evaluate(args)
      case 'screenshot': {
        const mode = shotMode(args.shot)
        if (mode === 'none') {
          await ctx.browser.page()
          return 'Skipped screenshot'
        }
        const photo = await picture(mode, args)
        parts.push(...photo.parts)
        return 'Screenshot' + photo.note
      }
      default:
        throw new Error('Choose key, pointer, click, type, wait, evaluate or screenshot.')
    }
  }

  const interaction = (name: string, title: string, description: string, fields: object, required: string[] = []) =>
    ctx.tools.register({
      name: 'browser_' + name, title, description,
      inputSchema: { type: 'object', properties: { ...fields, shot }, required },
      execute: async (args: Step) => {
        const mode = shotMode(args.shot)
        const parts: ToolResultPart[] = []
        const note = await act(name, args, parts)
        const result = mode === 'none' ? [line(note)] : await afterAction(note, mode)
        return [result[0]!, ...parts, ...result.slice(1)]
      },
    })

  const register = () => {
    interaction('click', 'Click', 'Click a ref or x,y in full screenshot pixels. Use count 2 for a double click.', clickFields)
    interaction('pointer', 'Pointer', 'Hover, scroll by deltaX/Y, press, drag (toRef or toX/Y), or pinch by scale. Use touch for press or drag. Move for durationMs, then hold for holdMs.', pointerFields, ['action'])
    interaction('key', 'Press a key', 'Press key or hold keys together with holdMs. For each use Enter, Tab, Escape, Backspace, Delete, Home, End, PageUp, PageDown, ArrowLeft, ArrowUp, ArrowRight, ArrowDown, space, or a single character.', keyFields)
    interaction('type', 'Type', 'Type text, optionally focusing a ref first. Use submit to press Enter afterwards.', typeFields, ['text'])
    ctx.tools.register({
      name: 'browser_steps', title: 'Run browser steps', description: instructions,
      inputSchema: {
        type: 'object', required: ['steps'],
        properties: { shot, saveAs, steps: { type: 'array', items: { type: 'object', properties: stepFields, required: ['kind'] } } },
      },
      execute: async ({ steps, shot, saveAs }: { steps: Step[]; shot?: Shot; saveAs?: string }, scope) => {
        const mode = shotMode(shot)
        if (!Array.isArray(steps) || !steps.length || steps.length > 20) throw new Error('Give 1 to 20 browser steps.')
        if (steps.reduce((sum, step) => sum + Math.max(0, step?.frames ?? 0), 0) > 12) {
          throw new Error('Ask for at most 12 frames across all steps.')
        }
        return ctx.browser.sequence(async () => {
          const parts: ToolResultPart[] = []
          const lines: string[] = []
          let index = 0
          try {
            for (const step of steps) {
              index++
              const start = parts.length
              const screenshot = step?.kind === 'screenshot'
              const automatic = index === steps.length ? mode : 'none'
              const explicit = mode === 'none' ? 'full' : mode
              const selected = shotMode(step?.shot ?? (screenshot ? explicit : automatic))
              const args = screenshot ? { ...step, shot: selected } : step
              const note = await act(step?.kind ?? '', args, parts, `Step ${index} `)
              lines.push(`${index}. ${oneLine(note)}`)
              if (!screenshot && selected !== 'none') {
                const photo = await pictureAfterAction(selected)
                if (photo) {
                  lines[index - 1] += photo.note
                  parts.push(...photo.parts)
                } else {
                  lines[index - 1] += `\n${screenshotUnavailable}`
                }
              }
              if (step.saveAs !== undefined || saveAs !== undefined) {
                const name = step.saveAs ?? (steps.length === 1 ? saveAs : saveAs!.slice(0, 56) + '-' + index)
                const saved = await savePictures(ctx, scope, name, parts.slice(start))
                parts.splice(start, parts.length - start, ...saved)
              }
            }
          } catch (error) {
            const reason = oneLine(error instanceof Error ? error.message : String(error))
            const where = lines.length === index ? `Step ${index} screenshot` : `Step ${index}`
            lines.push(`${where} failed. ${reason}`)
            // A failed tool result has no image channel. Keep pictures already
            // requested alongside the failure and the completed steps.
            if (!parts.length) throw new Error(lines.join('\n'))
          }
          return [line(lines.join('\n')), ...parts]
        })
      },
    })
  }

  return { register, look, afterAction, wait, evaluate, screenshotFields }
}
