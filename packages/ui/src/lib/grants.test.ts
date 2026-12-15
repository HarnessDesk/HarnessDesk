import { describe, expect, it } from 'vitest'

import { NO_LIMITS, type GrantControl, type GrantView } from '@harnessdesk/protocol'

import { accessModel, limited, withFolder } from './grants'

const FOLDER_OFF = 'Turning this off removes this folder for this agent.'
const control: GrantControl = { settings: [], how: 'Held', includesCwd: true, folderOff: FOLDER_OFF }
const names = (id: string) => (id === 'b' ? 'Agent B' : id)
/** What the host says of a conversation it works in `/w` and `/lib` for: the folders a person may choose are the ones it holds. */
const view = (over: Partial<GrantView> = {}): GrantView => ({ grant: null, source: 'none', editable: true, folders: ['/w', '/lib'], pending: false, dims: {}, ...over })

describe('the Access fold model', () => {
  it('shows nothing for a conversation the host has said nothing about', () => {
    expect(accessModel(undefined, control, names)).toBeNull()
  })

  it('a chat with no limits offers to limit it, and lists no folders', () => {
    const model = accessModel(view(), control, names)
    expect(model).toMatchObject({ limited: false, editable: true, summary: 'No extra limits', folders: [] })
  })

  it('a write list shows one switch per folder the host offers, with the adapter\'s own consequence, and the hold in plain words', () => {
    const model = accessModel(view({
      grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person',
      dims: { write: { hold: 'held', how: 'Held', why: null, temporary: true } },
    }), control, names)
    expect(model?.folders).toEqual([
      { path: '/w', on: true, within: null, consequence: FOLDER_OFF },
      { path: '/lib', on: false, within: null, consequence: null },
    ])
    expect(model?.summary).toBe('Can change files in one folder')
    expect(model?.hold).toEqual({ label: 'Held', detail: 'Held' })
    expect(model?.facts).toContain('Temporary folders stay writable.')
  })

  it('an asked list says so and why, and never claims each command is approved', () => {
    const model = accessModel(view({
      grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person',
      dims: { write: { hold: 'asked', how: null, why: 'A permission profile is active.' } },
    }), control, names)
    expect(model?.hold).toEqual({ label: 'Asked, not held', detail: 'A permission profile is active.' })
    expect(JSON.stringify(model)).not.toMatch(/each command|every command/i)
  })

  it('a carried grant says where it came from and may be cleared; a Seat\'s may not be edited here', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, level: 'read' }, source: 'carried' }), control, names)?.from)
      .toBe('Kept from the conversation this was copied from. Clear the limits to lift them.')
    expect(accessModel(view({ grant: { ...NO_LIMITS, level: 'read' }, source: 'seat', editable: false, folders: undefined }), control, names)?.editable).toBe(false)
  })

  it('a helper not yet placed says so', () => {
    expect(accessModel(view({ pending: true, editable: false, folders: undefined }), control, names)?.summary).toBe('Waiting to be placed under the conversation that started it')
  })

  it('names the agents it may ask by their own names, and "nobody" for an empty list', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, delegate: ['b'] }, source: 'person' }), control, names)?.asks).toEqual(['Agent B'])
    expect(accessModel(view({ grant: { ...NO_LIMITS, delegate: [] }, source: 'person' }), control, names)?.asks).toEqual([])
  })

  it('switching a folder off narrows the list; switching the last one back reaches every folder shown, never "anywhere"', () => {
    expect(withFolder({ ...NO_LIMITS, write: ['/w', '/lib'] }, ['/w', '/lib'], '/lib', false).write).toEqual(['/w'])
    expect(withFolder({ ...NO_LIMITS, write: ['/w'] }, ['/w', '/lib'], '/lib', true).write).toEqual(['/w', '/lib'])
    expect(limited(true, ['/w', '/lib'])).toEqual({ ...NO_LIMITS, write: ['/w', '/lib'] })
    expect(limited(false, ['/w'])).toBeNull()
  })

  // The tests below are additions to the brief's list: each pins a guard the brief's own cases leave open.
  it('a folder the conversation does not have is never added to what it may change', () => {
    expect(withFolder({ ...NO_LIMITS, write: ['/w'] }, ['/w'], '/elsewhere', true).write).toEqual(['/w'])
    expect(withFolder(null, ['/w'], '/elsewhere', true).write).toEqual(['/w'])
  })

  it('a folder in the stored list is shown, and may be switched off, even when the host no longer offers it', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/gone'] }, source: 'person', folders: ['/w'] }), control, names)
    expect(model?.folders.map((folder) => [folder.path, folder.on])).toEqual([['/w', false], ['/gone', true]])
    expect(withFolder({ ...NO_LIMITS, write: ['/gone'] }, ['/w'], '/gone', false).write).toEqual([])
  })
})

describe('the folders are the host\'s', () => {
  it('lists the folders the host offers in its order, each once, and nothing else', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/lib'] }, source: 'person', folders: ['/w', '/lib', '/w', '/more'] }), control, names)
    expect(model?.folders.map((folder) => [folder.path, folder.on])).toEqual([['/w', false], ['/lib', true], ['/more', false]])
  })

  it('offers nothing to limit where the host names no folder to limit to, and where it does not say', () => {
    expect(accessModel(view({ folders: [] }), control, names)).toMatchObject({ limited: false, editable: false })
    expect(accessModel(view({ folders: undefined }), control, names)).toMatchObject({ limited: false, editable: false })
  })

  it('still lets limits that are held be changed when the host offers no folder of its own', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, level: 'read' }, source: 'person', folders: undefined }), control, names)?.editable).toBe(true)
  })

  it('a folder inside one that is on is on by it: it cannot be turned off alone, and says which folder it lies inside', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/p'] }, source: 'person', folders: ['/p', '/p/a', '/p/b', '/p-two', '/q'] }), control, names)
    expect(model?.folders).toEqual([
      { path: '/p', on: true, within: null, consequence: FOLDER_OFF },
      { path: '/p/a', on: true, within: '/p', consequence: null },
      { path: '/p/b', on: true, within: '/p', consequence: null },
      // A folder whose name only begins with another's is not inside it.
      { path: '/p-two', on: false, within: null, consequence: null },
      { path: '/q', on: false, within: null, consequence: null },
    ])
    expect(model?.summary).toBe('Can change files in 3 folders')
  })

  it('once the folder that included them is off, each is its own again', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: [] }, source: 'person', folders: ['/p', '/p/a'] }), control, names)
    expect(model?.folders).toEqual([
      { path: '/p', on: false, within: null, consequence: null },
      { path: '/p/a', on: false, within: null, consequence: null },
    ])
  })

  it('a folder inside a folder that is off is chosen on its own, and the folder it lies inside is not thereby on', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/p/a'] }, source: 'person', folders: ['/p', '/p/a'] }), control, names)
    expect(model?.folders.map((folder) => [folder.path, folder.on, folder.within])).toEqual([['/p', false, null], ['/p/a', true, null]])
  })

  it('says "no folder" for an empty list, not "0 folders"', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, write: [] }, source: 'person' }), control, names)?.summary).toBe('Can change files in no folder')
  })
})

describe('where nothing can be changed', () => {
  const reason = 'This desk did not open this conversation in a folder, so it has no folder to limit it to. Start a new conversation in a project folder to limit it.'

  it('says no consequence for switching a folder off, since none can be switched', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'seat', editable: false, folders: undefined }), control, names)
    expect(model?.folders).toEqual([{ path: '/w', on: true, within: null, consequence: null }])
  })

  it('gives the host\'s reason, when it has one, and never says the limits may be cleared', () => {
    const model = accessModel(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'carried', editable: false, folders: undefined, reason }), control, names)
    expect(model?.reason).toBe(reason)
    expect(model?.from).toBe('Kept from the conversation this was copied from.')
  })

  it('has no reason where a change is allowed, or where the host gave none', () => {
    expect(accessModel(view({ grant: { ...NO_LIMITS, write: ['/w'] }, source: 'person', reason }), control, names)?.reason).toBeNull()
    expect(accessModel(view({ grant: { ...NO_LIMITS, level: 'read' }, source: 'seat', editable: false, folders: undefined }), control, names)?.reason).toBeNull()
  })
})
