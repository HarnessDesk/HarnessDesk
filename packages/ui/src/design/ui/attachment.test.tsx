import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'

import { Attachment, AttachmentMedia } from './attachment'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

it('offers the image-only tile used by a composer preview', () => {
  act(() => root.render(
    <Attachment orientation="tile">
      <AttachmentMedia variant="image"><img src="data:image/png;base64,AA" alt="Draft" /></AttachmentMedia>
    </Attachment>,
  ))
  const attachment = container.querySelector('[data-slot="attachment"]')
  const media = container.querySelector('[data-slot="attachment-media"]')
  expect(attachment?.getAttribute('data-orientation')).toBe('tile')
  expect(attachment?.className).toContain('size-20')
  expect(media?.className).toContain('group-data-[orientation=tile]/attachment:size-full')
})

it('fills the available width at natural aspect and caps the viewport for tall evidence', () => {
  act(() => root.render(<AttachmentMedia variant="picture" fill="width" src="data:image/png;base64,AA" alt="After" />))
  const frame = container.querySelector('[data-slot="attachment-viewport"]')
  expect(frame?.className).toContain('max-h-(--hd-image-max-height)')
  expect(frame?.className).toContain('overflow-y-auto')
  const image = frame?.querySelector('img')
  expect(image?.className).toContain('w-full')
  expect(image?.className).toContain('h-auto')
  expect(image?.className).not.toContain('max-h-')
})

it('draws a picture as the img itself: a lone one contained under the image token, one in a tile covering it, every image prop passed through', () => {
  act(() => root.render(
    <>
      <AttachmentMedia variant="picture" src="data:image/png;base64,AA" alt="Lone" loading="lazy" draggable={false} aria-describedby="note" data-case="lone" />
      <AttachmentMedia variant="picture" fill src="data:image/png;base64,AA" alt="Tile" data-case="tile" />
    </>,
  ))
  const lone = container.querySelector<HTMLImageElement>('[data-case="lone"]')
  const tile = container.querySelector<HTMLImageElement>('[data-case="tile"]')
  expect(lone?.tagName).toBe('IMG')
  expect(lone?.className).toContain('max-h-(--hd-image-max-height)')
  expect(lone?.className).toContain('object-contain')
  expect(lone?.getAttribute('alt')).toBe('Lone')
  expect(lone?.getAttribute('loading')).toBe('lazy')
  expect(lone?.getAttribute('draggable')).toBe('false')
  expect(lone?.getAttribute('aria-describedby')).toBe('note')
  expect(tile?.className).toContain('size-full')
  expect(tile?.className).toContain('object-cover')
  expect(tile?.className).not.toContain('max-h-(--hd-image-max-height)')
  expect(tile?.hasAttribute('data-fill')).toBe(true)
})

it('draws a video as the video itself: the platform’s controls, nothing loaded past its metadata, under the same ceiling as a lone picture', () => {
  act(() => root.render(<AttachmentMedia variant="video" src="blob:clip" aria-label="Launch film" data-case="video" />))
  const video = container.querySelector<HTMLVideoElement>('[data-case="video"]')
  expect(video?.tagName).toBe('VIDEO')
  expect(video?.hasAttribute('controls')).toBe(true)
  expect(video?.getAttribute('preload')).toBe('metadata')
  expect(video?.getAttribute('aria-label')).toBe('Launch film')
  expect(video?.className).toContain('max-h-(--hd-image-max-height)')
  expect(video?.className).toContain('max-w-full')
})
