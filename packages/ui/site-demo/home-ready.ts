/**
 * When a home scene's own picture is in the page. The website shows a still of each scene and covers it with the
 * scene once the scene says it is ready, so a scene that speaks before it has drawn shows an empty window where a
 * picture was. Each scene is known by words only it draws; the ones that hold a page wait for that page too.
 */
import type { SceneName } from './scenes'

/**
 * Fired on the scene's own window at the moment it tells the page it is ready. A scene that plays a story holds its
 * opening picture until then and counts from then: on a slow machine the page can take longer to get ready than the
 * picture is held, and the scene would cover its still already somewhere else in the story.
 */
export const SCENE_READY = 'hd-scene-ready'

const says = (root: HTMLElement, ...words: string[]) => { const text = root.innerText ?? root.textContent ?? ''; return words.every(word => text.includes(word)) }
/** Every page inside the scene has loaded and has something in it. */
const pages = (root: HTMLElement, count: number) => {
  const frames = [...root.querySelectorAll('iframe')]
  return frames.length >= count && frames.every(frame => frame.contentDocument?.readyState === 'complete' && (frame.contentDocument.body?.childElementCount ?? 0) > 0)
}

const DRAWN: Readonly<Record<string, (root: HTMLElement) => boolean>> = {
  'home-team': root => says(root, 'A decision is waiting', 'Needs you', 'Merge'),
  'home-race': root => says(root, 'The judge picked') && pages(root, 1),
  'home-limits': root => says(root, 'What is left', '%'),
  // The camera moves once the earlier turn has been read; the picture is drawn when it has come to rest.
  'home-switch': root => says(root, 'Switched from Codex to Claude Code', 'Done.') && (root.querySelector('[data-home-tile] > div')?.scrollTop ?? 0) > 0,
  'home-point': root => pages(root, 1) && Boolean(root.querySelector('iframe')?.contentDocument?.querySelector<HTMLTextAreaElement>('[placeholder="Add a comment…"]')?.value),
  'home-walkthrough': root => says(root, 'Take the seat in one step', 'takeSeat'),
}

/** The test for a home scene or a phone-wide twin of it; nothing for the older scenes, which say they are ready as before. */
export const homeDrawn = (name: SceneName): ((root: HTMLElement) => boolean) | null => DRAWN[name.replace(/-narrow$/, '')] ?? null
