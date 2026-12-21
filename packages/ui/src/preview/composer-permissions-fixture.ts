import { hostApprovalsOption, type ConfigOption } from '@harnessdesk/protocol'

const permissionMode: ConfigOption = {
  id: 'mode', type: 'select', category: '_permissions', label: 'Mode', description: 'Session permission mode',
  currentValue: 'acceptEdits', collaboration: { planValue: 'plan', actValue: 'acceptEdits' },
  // The adapter's own note (claude-acp's MANUAL_MODE_NOTE): Manual does not ask about read-only commands.
  notes: ['Manual asks before edits and commands that change things. Commands that only read or wait, such as ls, cat or sleep, run without asking.'],
  choices: [
    { value: 'default', label: 'Manual', description: 'Always ask before making changes' },
    { value: 'acceptEdits', label: 'Accept edits', description: 'Edits files without asking; commands still ask.' },
    { value: 'plan', label: 'Plan', description: 'Plans without changing anything.' },
    { value: 'auto', label: 'Auto', description: 'Decides which actions need your approval.', risk: 'elevated' },
    { value: 'bypassPermissions', label: 'Bypass permissions', description: 'Runs everything without asking.', risk: 'high' },
  ],
}
export const permissionVariants = [
  // The adapter's own words (adapter-codex `BUILTIN_PROFILES`, `APPROVALS`,
  // `REVIEWERS`), so a frame of this menu is the menu a person opens.
  { name: 'Codex', model: 'GPT-6.1 Sol', options: [
    { id: 'permissions', type: 'select', category: '_permissions', label: 'Permissions', currentValue: 'workspace',
      choices: [
        { value: 'read-only', label: 'Read only', description: 'Can read the project but not change it.' },
        { value: 'workspace', label: 'Workspace write', description: 'Can edit files inside the project.' },
        { value: 'full', label: 'Full access', description: 'No sandbox. Use with care.', risk: 'high' },
        { value: 'ci', label: 'ci', group: 'Profiles', description: 'A profile from your configuration.' },
      ] },
    { id: 'approvals', type: 'select', category: '_permissions', label: 'Approvals', currentValue: 'untrusted',
      choices: [
        { value: 'untrusted', label: 'Ask for everything', description: 'Asks you before every command and edit, except known-safe reads such as ls or cat.' },
        { value: 'on-failure', label: 'Ask on failure', description: 'Runs each command in the sandbox first, and asks you only when one fails there and needs more access.' },
        { value: 'on-request', label: 'Agent decides', description: 'Works inside the sandbox, and asks you when it judges it needs more, such as the network or files outside the project.' },
        { value: 'never', label: 'Never ask', description: 'Never asks: what the sandbox refuses simply fails. Use with care.', risk: 'high' },
      ] },
    { id: 'approvalsReviewer', type: 'select', category: '_permissions', label: 'Reviewed by', currentValue: 'user',
      choices: [
        { value: 'user', label: 'You', description: 'Every approval request comes to you, in this window.' },
        { value: 'auto_review', label: 'Automatic review', description: 'A review step gathers context and decides by risk before asking you.', risk: 'elevated' },
      ] },
    { id: 'mode', type: 'select', category: 'mode', label: 'Mode', currentValue: 'default',
      choices: [{ value: 'default', label: 'Default' }, { value: 'plan', label: 'Plan' }] },
  ] as ConfigOption[] },
  { name: 'Claude Code', model: 'Opus 5.5', options: [permissionMode] },
  // An agent that declares no permission control of its own: the host holds
  // the approvals choice for it.
  { name: 'Cursor', model: 'Composer 2', options: [hostApprovalsOption('ask')] as ConfigOption[] },
]
