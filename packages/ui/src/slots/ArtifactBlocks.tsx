import { createContext, useContext, useEffect, useState } from 'react'

import type { ArtifactFacts, UiBlock } from '@harnessdesk/protocol'

import { AttachmentMedia, Button, Lightbox, Text } from '../design'
import { formatBytes } from '../lib/images'
import { sanitizeText } from '../lib/sanitize'
import { useStore } from '../state/context'

/**
 * `image` and `video` panel blocks: a plugin names an artifact it keeps
 * (`artifact:<id>`), and the window reads the bytes from the desk over its
 * own token-gated channel, assembles them here and shows them from a `blob:`
 * address only this window can open. A plugin never hands the window a URL,
 * so a panel cannot point the window at anything; and the desk answers a read
 * only for the plugin whose panel asks, so a reference to an artifact another
 * plugin made shows nothing.
 */

/** Which plugin's panel the blocks belong to: an artifact is read on its behalf. */
export const PanelOwner = createContext<string | null>(null)

/** One read's size. Small enough that a long video does not hold the channel for seconds at a time. */
const CHUNK_BYTES = 2 * 1024 * 1024
/** Shown without asking. A larger one waits for a click, so a panel full of renders does not load them all. */
const AUTO_LOAD_BYTES = 16 * 1024 * 1024
/** The most the window will hold for one block. */
const PREVIEW_LIMIT_BYTES = 512 * 1024 * 1024

const decode = (data: string): Uint8Array<ArrayBuffer> => {
  const binary = atob(data)
  const bytes = new Uint8Array(binary.length)
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

type Loaded =
  | { readonly state: 'reading' }
  | { readonly state: 'missing' }
  | { readonly state: 'facts'; readonly facts: ArtifactFacts }
  | { readonly state: 'loading'; readonly facts: ArtifactFacts; readonly done: number }
  | { readonly state: 'ready'; readonly facts: ArtifactFacts; readonly url: string }

type Facts = { readonly state: 'reading' } | { readonly state: 'missing' } | { readonly state: 'known'; readonly facts: ArtifactFacts }
type Bytes = { readonly state: 'idle' } | { readonly state: 'failed' } | { readonly state: 'loading'; readonly done: number } | { readonly state: 'ready'; readonly url: string }

/**
 * An artifact's facts at once, and its bytes as a `blob:` address when
 * asked for or small enough to load unasked. The address is revoked when
 * the block goes, or names another artifact.
 */
const useArtifact = (reference: string, kind: 'image' | 'video'): [Loaded, () => void] => {
  const store = useStore()
  const owner = useContext(PanelOwner)
  const [known, setKnown] = useState<Facts>({ state: 'reading' })
  const [bytes, setBytes] = useState<Bytes>({ state: 'idle' })
  const [asked, setAsked] = useState(false)

  useEffect(() => {
    setAsked(false)
    setBytes({ state: 'idle' })
    if (!owner) { setKnown({ state: 'missing' }); return }
    let live = true
    setKnown({ state: 'reading' })
    store.readArtifact(owner, reference, 0, 0).then(
      ({ facts }) => { if (live) setKnown(facts.kind === kind ? { state: 'known', facts } : { state: 'missing' }) },
      () => { if (live) setKnown({ state: 'missing' }) },
    )
    return () => { live = false }
  }, [owner, reference, kind, store])

  const facts = known.state === 'known' ? known.facts : null
  const wanted = facts !== null && facts.size <= PREVIEW_LIMIT_BYTES && (asked || facts.size <= AUTO_LOAD_BYTES)
  useEffect(() => {
    if (!facts || !wanted || !owner) return
    let live = true
    let url: string | null = null
    void (async () => {
      const parts: Uint8Array<ArrayBuffer>[] = []
      let offset = 0
      try {
        while (offset < facts.size) {
          const { data } = await store.readArtifact(owner, facts.reference, offset, CHUNK_BYTES)
          if (!live) return
          const piece = decode(data)
          if (piece.byteLength === 0) break
          parts.push(piece)
          offset += piece.byteLength
          setBytes({ state: 'loading', done: offset })
        }
      } catch {
        if (live) setBytes({ state: 'failed' })
        return
      }
      if (!live) return
      url = URL.createObjectURL(new Blob(parts, { type: facts.mimeType }))
      setBytes({ state: 'ready', url })
    })()
    return () => {
      live = false
      if (url) URL.revokeObjectURL(url)
    }
  }, [facts, wanted, owner, store])

  const loaded: Loaded = known.state !== 'known' ? known
    : bytes.state === 'failed' ? { state: 'missing' }
    : bytes.state === 'loading' ? { state: 'loading', facts: known.facts, done: bytes.done }
    : bytes.state === 'ready' ? { state: 'ready', facts: known.facts, url: bytes.url }
    : { state: 'facts', facts: known.facts }
  return [loaded, () => setAsked(true)]
}

const caption = (facts: ArtifactFacts, given: string | undefined): string =>
  given ? sanitizeText(given) : `${sanitizeText(facts.name)} · ${formatBytes(facts.size)}`

/** What stands where the picture will be, or where it cannot be. */
const Placeholder = ({ loaded, kind, onLoad }: { loaded: Exclude<Loaded, { state: 'ready' }>; kind: 'image' | 'video'; onLoad: () => void }) => {
  if (loaded.state === 'reading') return <Text role="meta">Reading…</Text>
  if (loaded.state === 'missing') return <Text role="meta">This {kind === 'image' ? 'picture' : 'video'} is not kept any more, or this plugin did not make it.</Text>
  const { facts } = loaded
  if (loaded.state === 'loading') return <Text role="meta" numeric>Loading {formatBytes(loaded.done)} of {formatBytes(facts.size)}…</Text>
  if (facts.size > PREVIEW_LIMIT_BYTES) return <Text role="meta">{sanitizeText(facts.name)} is {formatBytes(facts.size)}, too large to show here.</Text>
  return <Button type="button" variant="outline" size="sm" title={`Read ${formatBytes(facts.size)} from the desk and show it here`} onClick={onLoad}>{kind === 'image' ? 'Show the picture' : 'Show the video'}</Button>
}

export const ImageBlock = ({ block }: { block: Extract<UiBlock, { type: 'image' }> }) => {
  const [loaded, load] = useArtifact(block.artifact, 'image')
  const [open, setOpen] = useState(false)
  const name = 'facts' in loaded ? sanitizeText(loaded.facts.name) : ''
  return (
    <>
      <div data-artifact="image">
        {loaded.state === 'ready'
          ? <Button type="button" variant="quiet" size="content" title="Show it larger" aria-label={`Show ${name} larger`} onClick={() => setOpen(true)}>
              <AttachmentMedia variant="picture" src={loaded.url} alt={block.alt ? sanitizeText(block.alt) : name} draggable={false} />
            </Button>
          : <Placeholder loaded={loaded} kind="image" onLoad={load} />}
        {'facts' in loaded && <Text as="div" role="meta">{caption(loaded.facts, block.caption)}</Text>}
      </div>
      {open && loaded.state === 'ready' && <Lightbox images={[{ url: loaded.url, name }]} index={0} onClose={() => setOpen(false)} />}
    </>
  )
}

export const VideoBlock = ({ block }: { block: Extract<UiBlock, { type: 'video' }> }) => {
  const [loaded, load] = useArtifact(block.artifact, 'video')
  return (
    <>
      <div data-artifact="video">
        {loaded.state === 'ready'
          ? <AttachmentMedia variant="video" src={loaded.url} aria-label={sanitizeText(loaded.facts.name)} />
          : <Placeholder loaded={loaded} kind="video" onLoad={load} />}
        {'facts' in loaded && <Text as="div" role="meta">{caption(loaded.facts, block.caption)}</Text>}
      </div>
    </>
  )
}
