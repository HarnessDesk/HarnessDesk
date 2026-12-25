/**
 * The home page's one story: a small studio's booking app, and one change to it.
 * "Add a waitlist for full classes" is written by Codex, tested, read by Claude Code,
 * sent back once, and then waits for a person to merge it. Every scene on the home
 * page reads its names, files and revisions from here, so the page tells one story.
 *
 * Everything in this file is invented for the picture. Identities are placeholders.
 */
export const STORY = {
  project: 'bookings',
  root: '/work/bookings',
  repo: 'acme/bookings',
  team: 'Add a waitlist for full classes',
  brief: 'When a class is full, let people join a waitlist. If a seat opens, the first person on the list gets it and an email. Keep the booking page as it is for classes with seats left.',
  flow: 'Write, test and review',
  test: 'pnpm test',
  /** The commit the first review read, and the one the repair made. */
  first: '4c1e9a07d2b35f8e6a10c94b7d3f5e2a8b6c0d19',
  repaired: '8c41f2e9a6b0d7354c1e8f2a9b3d5c7e6f0a1b24',
  finding: {
    title: 'Two people can take the last seat',
    body: 'seatsLeft is read before the booking is written, so two requests at once both see one seat. Take the seat and count it in one transaction.',
    file: 'src/classes/seats.ts',
  },
  /** What the reviewer wrote on each of its two reads. Short, so a phone-wide row shows each whole. */
  sentBack: 'Two can take the last seat.',
  approved: 'Taken in one step now.',
  files: ['src/classes/waitlist.ts', 'src/classes/seats.ts', 'app/class/[id]/page.tsx', 'test/waitlist.test.ts'],
  /** Other work in the same project, so the sidebar reads as a week of it. */
  others: ['Send class reminders in the right time zone', 'Show the price with tax on phones', 'Move the gift cards to the new checkout', 'Write the notes for 2.4'],
  account: 'dev@example.com',
} as const

export const short = (revision: string) => revision.slice(0, 7)
