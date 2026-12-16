import { useCallback, useRef, useState, type DragEvent, type ClipboardEvent, type RefObject } from 'react'
import type { FileMatch, UserContent } from '@harnessdesk/protocol'
import { Input } from '../design'
import { attachmentName, dragHasFiles, imageFilesOf, vetImageFiles } from '../lib/images'
import { useStore } from '../state/context'
import type { DraftAttachment } from '../state/drafts'

let attachmentCounter = 0
export const nextAttachmentId = (): string => `att-${++attachmentCounter}`

export const workspaceFileAttachment = (file: FileMatch): DraftAttachment => ({
  id: nextAttachmentId(),
  name: file.relativePath.split('/').pop() ?? file.relativePath,
  path: file.path,
  kind: 'file',
})

export const fileOrImageContent = ({ kind, name, path }: DraftAttachment): UserContent =>
  kind === 'image' ? { type: 'image', url: path, name } : { type: 'mention', name, path }

export const useImageAttachments = ({
  acceptsImages, agentName, update, onDropImages, onReading, emptyDropMessage,
}: {
  acceptsImages: boolean
  agentName: string
  update: (change: (current: DraftAttachment[]) => DraftAttachment[]) => void
  onDropImages?: () => void
  onReading?: (change: 1 | -1) => void
  emptyDropMessage: string
}) => {
  const store = useStore()
  const picker = useRef<HTMLInputElement>(null)
  const pastedImages = useRef(0)
  // The counter survives the enter/leave pairs fired for children of the drop target.
  const dragDepth = useRef(0)
  const [dragging, setDragging] = useState(false)

  const attach = useCallback(async (files: Iterable<File>, source: 'picker' | 'paste' | 'drop') => {
    const { accepted, rejected } = vetImageFiles(files)
    for (const { reason } of rejected) store.notice('warning', reason)
    if (!accepted.length) return
    if (!acceptsImages) {
      store.notice('warning', `${agentName} does not accept images.`)
      return
    }
    const pasted = source === 'paste'
    onReading?.(1)
    try {
      const images = await Promise.all(accepted.map(file => {
        const name = attachmentName(file, pastedImages.current, pasted)
        if (pasted) pastedImages.current += 1
        return new Promise<DraftAttachment | null>(resolve => {
          const reader = new FileReader()
          reader.onload = () => resolve({ id: nextAttachmentId(), name, path: String(reader.result), kind: 'image' })
          const unreadable = () => {
            store.notice('warning', `Could not read ${name}.`)
            resolve(null)
          }
          reader.onerror = unreadable
          reader.onabort = unreadable
          try { reader.readAsDataURL(file) } catch { unreadable() }
        })
      }))
      update(current => {
        const present = new Set(current.filter(entry => entry.kind === 'image').map(entry => entry.path))
        const fresh: DraftAttachment[] = []
        for (const image of images) {
          if (!image) continue
          if (present.has(image.path)) {
            store.notice('info', `${image.name} is already attached.`)
            continue
          }
          present.add(image.path)
          fresh.push(image)
        }
        return fresh.length ? [...current, ...fresh] : current
      })
    } finally {
      onReading?.(-1)
    }
  }, [acceptsImages, agentName, onReading, store, update])

  const onPaste = (event: ClipboardEvent<HTMLElement>): boolean => {
    const images = imageFilesOf(event.clipboardData)
    if (!images.length) return false
    event.preventDefault()
    void attach(images, 'paste')
    return true
  }

  const onDragEnter = (event: DragEvent<HTMLElement>) => {
    if (!dragHasFiles(event.dataTransfer)) return
    event.preventDefault()
    dragDepth.current += 1
    setDragging(true)
  }
  const onDragOver = (event: DragEvent<HTMLElement>) => {
    if (!dragHasFiles(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
  }
  const onDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!dragHasFiles(event.dataTransfer)) return
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDragging(false)
  }
  const onDrop = (event: DragEvent<HTMLElement>) => {
    if (!dragHasFiles(event.dataTransfer)) return
    event.preventDefault()
    dragDepth.current = 0
    setDragging(false)
    const images = imageFilesOf(event.dataTransfer)
    if (!images.length) {
      store.notice('warning', emptyDropMessage)
      return
    }
    void attach(images, 'drop')
    onDropImages?.()
  }

  return { picker, attach, dragging, onPaste, dragHandlers: { onDragEnter, onDragOver, onDragLeave, onDrop } }
}

export const ImageAttachmentPicker = ({ picker, attach }: {
  picker: RefObject<HTMLInputElement | null>
  attach: ReturnType<typeof useImageAttachments>['attach']
}) => (
  <Input
    ref={picker}
    type="file"
    accept="image/png,image/jpeg,image/gif,image/webp"
    multiple
    hidden
    onChange={event => {
      void attach(Array.from(event.target.files ?? []), 'picker')
      event.target.value = ''
    }}
  />
)
