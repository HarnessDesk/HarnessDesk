import type { Comparison, HarnessContext } from '@harnessdesk/cordis-host'
import type { PlayInput, SavedPicture, ScopeQuery, ToolResultPart } from '@harnessdesk/protocol'

export const saveAs = { type: 'string', maxLength: 64, description: 'Save the PNG in this conversation under a short name. Returns a picture id and path.' }
const receipt = ({ id, name, path }: SavedPicture): ToolResultPart => ({ type: 'text', text: `Saved picture ${id} ${name} ${path}` })

export async function savePictures(ctx: HarnessContext, scope: ScopeQuery, name: string | undefined, parts: ToolResultPart[]) {
  if (name === undefined) return parts
  const count = parts.filter(part => part.type === 'image').length
  let index = 0
  const result: ToolResultPart[] = []
  for (const part of parts) {
    if (part.type === 'image') {
      const label = count === 1 ? name : name.slice(0, 60) + '-' + ++index
      result.push(receipt(await ctx.pictures.save(part.url, label, scope)))
    }
    result.push(part)
  }
  return result
}

export function registerPictures(ctx: HarnessContext) {
  const strings = { type: 'array', items: { type: 'string' }, maxItems: 9 }
  const pictures = { ...strings, description: 'Saved picture ids or names in this conversation. Use an id if a name repeats.' }
  ctx.tools.register({
    name: 'picture_compare', title: 'Compare pictures',
    description: 'Make a labelled sheet from 2–9 picture ids or names in this conversation. With two equal-sized pictures, markChanges outlines changes on the second and reports boxes and changedShare.',
    inputSchema: { type: 'object', required: ['pictures', 'labels'], properties: {
      pictures: { ...pictures, minItems: 2 }, labels: { ...strings, minItems: 2, description: 'Short labels in order, using letters A–Z, numbers, spaces and simple punctuation.' },
      markChanges: { type: 'boolean' }, saveAs,
    } },
    execute: async (input: Comparison, scope) => {
      const { url, id, name, path, ...changes } = await ctx.pictures.compare(input, scope)
      return [receipt({ id, name, path }), ...(Object.keys(changes).length ? [{ type: 'text', text: JSON.stringify(changes) }] : []),
        { type: 'image', url, mimeType: 'image/png' }]
    },
  })
  ctx.tools.register({
    name: 'report_play_finding', title: 'Report a play finding',
    description: 'Report a problem you observed while testing. Give steps to reproduce, where it happened, and any saved picture ids or names. The desk records the tested commit and available console errors.',
    inputSchema: { type: 'object', required: ['title', 'steps', 'where', 'confidence'], additionalProperties: false,
      properties: { title: { type: 'string' }, steps: { type: 'string' }, where: { type: 'string' }, pictures,
        confidence: { type: 'string', enum: ['sure', 'unsure'] } } },
    execute: async (input: PlayInput, scope) => {
      const entries = await ctx.browser.console({ onlyErrors: true, capturedOnly: true }).catch(() => [])
      const errors = entries.filter(entry => entry.level === 'error').map(entry => entry.text + (entry.url ? ' (' + entry.url + ')' : ''))
      return ctx.pictures.report(input, errors, scope)
    },
  })
}
