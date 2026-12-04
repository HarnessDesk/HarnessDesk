import { expect, it } from 'vitest'

import { AVATARS, SHIPPED_FACES, avatarOf, avatarSrc, isAvatarId } from './avatars'
import { leadFaceSrc } from './lead-faces'

const names = (files: Readonly<Record<string, unknown>>): readonly string[] =>
  Object.keys(files)
    .map((file) => file.slice(file.lastIndexOf('/') + 1, -'.png'.length))
    .sort()

const onDisk = names(import.meta.glob('../../../../assets/avatars/128/*.png'))
const marksOnDisk = names(import.meta.glob('../../../../assets/brand/faces/128/*.png'))

it('offers every portrait and brand colourway in the folders', () => {
  expect(onDisk).toContain('black')
  expect(
    AVATARS.map((entry) => entry.id).filter((id) => !id.startsWith('mark-')).sort(),
  ).toEqual(onDisk)
  expect(AVATARS.map((entry) => entry.id).filter((id) => id.startsWith('mark-')).sort()).toEqual(marksOnDisk)
})

it('reads brand colourways first and portraits after, which is the order the picker draws', () => {
  const ids = AVATARS.map((entry) => entry.id)
  expect(ids.slice(0, marksOnDisk.length).every((id) => id.startsWith('mark-'))).toBe(true)
  expect(ids.slice(marksOnDisk.length, marksOnDisk.length + 3)).toEqual(['blue', 'black', 'white'])
  expect(ids.slice(marksOnDisk.length).some((id) => id.startsWith('mark-'))).toBe(false)
})

it('can draw every face it offers', () => {
  for (const { id } of AVATARS) expect(avatarSrc(id), id).toMatch(new RegExp(`/${id}\\.png$`))
})

it('names each face once', () => {
  expect(new Set(AVATARS.map((entry) => entry.id)).size).toBe(AVATARS.length)
  expect(new Set(AVATARS.map((entry) => entry.label)).size).toBe(AVATARS.length)
  expect(avatarOf('dj')?.label).toBe('DJ')
})

it('recognises a stored id only when this build ships it', () => {
  expect(isAvatarId('wizard')).toBe(true)
  expect(isAvatarId('mark-steel')).toBe(true)
  expect(isAvatarId('mark-gold')).toBe(false)
  expect(isAvatarId('black')).toBe(true)
  expect(isAvatarId('Wizard')).toBe(false)
  expect(isAvatarId(42)).toBe(false)
})

it('ships exactly the faces it offers', () => {
  expect(SHIPPED_FACES).toEqual(AVATARS.map((entry) => entry.id).sort())
})

it('answers anything it does not ship with no picture', () => {
  for (const stored of ['pirate', { kind: 'image' }, 42, undefined, null]) expect(avatarSrc(stored)).toBeNull()
})

it('resolves every named Lead expression and its small neutral face', () => {
  for (const lead of ['dex', 'lex'] as const) {
    for (const mood of ['neutral', 'working', 'done', 'alert', 'sleeping'] as const) {
      expect(leadFaceSrc(lead, mood, true)).toContain(`/112/${lead}-${mood}.png`)
      expect(leadFaceSrc(lead, mood, false)).toContain(`/48/${lead}-neutral.png`)
    }
  }
})
