/** `store.lead` as a page outside the Lead finds it on a desk that answers nothing about it. */
export const noLead = {
  subscribe: () => () => {},
  state: { agent: null },
  readAgent: async () => { throw Object.assign(new Error('Lead is unavailable'), { code: 'lead-unavailable' }) },
}
