/**
 * Where the two attempts' pages are served inside the built demo (public/home/), and the
 * loopback address each attempt's Browser shows for it. Kept apart from home-pick.tsx so
 * the entry can map them without loading the scene.
 */
export const HOME_PAGES = { a: 'home/a.html', b: 'home/b.html' } as const
export const HOME_PAGE_URLS: Readonly<Record<string, string>> = {
  'http://localhost:30000/class/wheel-saturday': HOME_PAGES.a,
  'http://localhost:30020/class/wheel-saturday': HOME_PAGES.b,
}
