export const TINTS = ['blue', 'green', 'amber', 'violet', 'rose'] as const
export type Tint = (typeof TINTS)[number]
