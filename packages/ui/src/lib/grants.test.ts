import { describe, expect, it } from 'vitest'

import { NO_LIMITS, type GrantControl, type GrantView } from '@harnessdesk/protocol'

import { accessModel, limited, withFolder } from './grants'

const control: GrantControl = { settings: [], how: 'Held', includesCwd: true, folderOff: 'Turning this off removes this folder for this agent.' }
const names = (id: string) => (id === 'b' ? 'Agent B' : id)
const view = (over: Partial<GrantView> = {}): GrantView => ({ grant: null, source: 'none', editable: true, pending: false, dims: {}, ...over })

describe('the Access fold model', () => {
  it('shows nothing for a conversation the host has said nothing about', () => {
    expect(accessModel(undefined, ['/w'], control, names)).toBeNull()
  })

  it('a chat with no limits offers to limit it, and lists no folders', () => {
    const model = accessModel(view(), ['/w', '/lib'], control, names)
    expect(model).toMatchObject({ limited: false, editable: true, summary: 'No limits', folders: [] })
  })

  it('a write list shows one switch per folder, with the adapter\'s own consequence, and the hold in plain words', () => {
    const model = accessModel(view({
      grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person',
      dims: { write: { hold: 'held', how: 'Held', why: null, temporary: true } },
    }), ['/w', '/lib'], control, names)
    expect(model?.folders).toEqual([
      { path: '/w', on: true, consequence: 'Turning this off removes this folder for this agent.' },
      { path: '/lib', on: false, consequence: null },
    ])
    expect(model?.hold).toEqual({ label: 'Held', detail: 'Held' })
    expect(model?.facts).toContain('Temporary folders stay writable.')
  })

  it('an asked list says so and why, and never claims each command is approved', () => {
    const model = accessModel(view({
      grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person',
      dims: { write: { hold: 'asked', how: null, why: 'A permission profile is active.' } },
    }), ['/w'], control, names)
    expect(model?.hold).toEqual({ label: 'Asked, not held', detail: 'A permission profile is active.' })
    expect(JSON.stringify(model)).not.toMatch(/each command|every command/i)
  })

  it('a carried grant says where it came from and may be cleared; a Seat\'s may not be edited here', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, level: 'read' }, source: 'carried' }), ['/w'], control, names)?.from)
      .toBe('Kept from the conversation this was copied from. Clear the limits to lift them.')
    expect(accessModel(view({ grant: { ...NO_LIMITS, level: 'read' }, source: 'seat', editable: false }), ['/w'], control, names)?.editable).toBe(false)
  })

  it('a helper not yet placed says so', () => {
    expect(accessModel(view({ pending: true, editable: false }), ['/w'], control, names)?.summary).toBe('Waiting to be placed under the conversation that started it')
  })

  it('names the agents it may ask by their own names, and "nobody" for an empty list', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, delegate: ['b'] }, source: 'person' }), ['/w'], control, names)?.asks).toEqual(['Agent B'])
    expect(accessModel(view({ grant: { ...NO_LIMITS, delegate: [] }, source: 'person' }), ['/w'], control, names)?.asks).toEqual([])
  })

  it('switching a folder off narrows the list; switching the last one back reaches every folder shown, never "anywhere"', () => {
    expect(withFolder({ ...NO_LIMITS, write: ['/w', '/lib'] }, ['/w', '/lib'], '/lib', false).write).toEqual(['/w'])
    expect(withFolder({ ...NO_LIMITS, write: ['/w'] }, ['/w', '/lib'], '/lib', true).write).toEqual(['/w', '/lib'])
    expect(limited(true, ['/w', '/lib'])).toEqual({ ...NO_LIMITS, write: ['/w', '/lib'] })
    expect(limited(false, ['/w'])).toBeNull()
  })

  // The two tests below are additions to the brief's list: each pins a guard the brief's own cases leave open.
  it('a folder the conversation does not have is never added to what it may change', () => {
    expect(withFolder({ ...NO_LIMITS, write: ['/w'] }, ['/w'], '/elsewhere', true).write).toEqual(['/w'])
    expect(withFolder(null, ['/w'], '/elsewhere', true).write).toEqual(['/w'])
  })

  it('a folder in the stored list is shown, and may be switched off, even when the conversation no longer names it', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/gone'] }, source: 'person' }), ['/w'], control, names)
    expect(model?.folders.map((folder) => [folder.path, folder.on])).toEqual([['/w', false], ['/gone', true]])
    expect(withFolder({ ...NO_LIMITS, write: ['/gone'] }, ['/w'], '/gone', false).write).toEqual([])
  })
})
