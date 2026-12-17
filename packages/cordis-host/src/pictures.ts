import { Service, type Context } from '@deepseek-ai/cordis'
import type { PlayInput, PlayReport, SavedPicture, ScopeQuery } from '@harnessdesk/protocol'
import { invocationScope } from './forge-invocation.js'
import type { HostRuntime } from './runtime.js'

export interface Comparison {
  pictures: string[]
  labels: string[]
  saveAs?: string
  markChanges?: boolean
}

export interface PictureEngine {
  save(url: string, name: string, scope: ScopeQuery): Promise<SavedPicture>
  compare(input: Comparison, scope: ScopeQuery): Promise<SavedPicture & { url: string }>
  report(input: PlayInput, errors: string[], scope: ScopeQuery): Promise<PlayReport>
}

export class PicturesService extends Service {
  static [Service.tracker] = { associate: 'pictures', property: 'ctx' }
  constructor(ctx: Context, private readonly runtime: HostRuntime, private readonly engine: () => PictureEngine) {
    super(ctx, 'pictures')
  }

  private caller(scope: ScopeQuery, grant: 'capture' | 'compare' | 'browser') {
    const owner = this.runtime.owner(this.ctx)
    if (grant !== 'browser' && owner.permissions.ios) owner.gate.assertIos()
    else if (grant === 'capture' && owner.permissions.android) owner.gate.assertAndroid()
    else owner.gate.assertBrowser()
    const trusted = invocationScope(String(owner.instanceId), scope)
    if (trusted.actor !== 'agent') throw new Error('Pictures need a live conversation.')
    return trusted.scope
  }

  save(url: string, name: string, scope: ScopeQuery) {
    return this.engine().save(url, name, this.caller(scope, 'capture'))
  }
  compare(input: Comparison, scope: ScopeQuery) {
    return this.engine().compare(structuredClone(input), this.caller(scope, 'compare'))
  }
  report(input: PlayInput, errors: string[], scope: ScopeQuery) {
    return this.engine().report(structuredClone(input), structuredClone(errors), this.caller(scope, 'browser'))
  }
}
