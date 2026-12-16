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
  { name: 'Codex', model: 'GPT-6.1 Sol', options: [
    { id: 'permissions', type: 'select', category: '_permissions', label: 'Permissions', currentValue: 'workspace',
      choices: [{ value: 'workspace', label: 'Workspace write' }, { value: 'full', label: 'Full access', risk: 'high' }] },
    { id: 'mode', type: 'select', category: 'mode', label: 'Mode', currentValue: 'default',
      choices: [{ value: 'default', label: 'Default' }, { value: 'plan', label: 'Plan' }] },
  ] as ConfigOption[] },
  { name: 'Claude Code', model: 'Opus 5.5', options: [permissionMode] },
  // An agent that declares no permission control of its own: the host holds
  // the approvals choice for it.
  { name: 'Cursor', model: 'Composer 2', options: [hostApprovalsOption('ask')] as ConfigOption[] },
]
