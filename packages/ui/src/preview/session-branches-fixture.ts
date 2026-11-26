import type { SessionBranches } from '@harnessdesk/protocol'

/** Branches conversations worked on whose worktrees are gone, from placeholder data: two merged into main, one not. */
export const sessionBranchesFixture = (root: string): SessionBranches => ({
  root,
  base: 'main',
  branches: [
    { name: 'harnessdesk/cart-badge', tip: 'b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1', merged: true, conversation: 'Show the cart count on the badge' },
    { name: 'harnessdesk/checkout-retry', tip: 'a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0', merged: true, conversation: 'Retry the checkout call' },
    { name: 'harnessdesk/search-spike', tip: 'c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2', merged: false, conversation: 'Try a faster search' },
  ],
})
