import { Service, type Context } from '@deepseek-ai/cordis'
import type { ComputerCapability } from '@harnessdesk/protocol'
import type { HostRuntime } from './runtime.js'
import { withComputerCaller } from './computer-invocation.js'
import { ComputerEngine } from './computer-engine.js'
/** A plugin receives a permission-gated capability, never a native helper. */
export class ComputerService extends Service {
  static [Service.tracker] = { associate: 'computer', property: 'ctx' }
  constructor(ctx: Context, private readonly runtime: HostRuntime, private readonly engine: ComputerCapability = new ComputerEngine()) {
    super(ctx, 'computer')
    ctx.effect(() => () => { if ('dispose' in engine && typeof engine.dispose === 'function') engine.dispose() }, 'computer-shutdown')
  }
  private check(): void { this.runtime.owner(this.ctx).gate.assertComputer() }
  async apps(...args: Parameters<ComputerCapability['apps']>): ReturnType<ComputerCapability['apps']> { this.check(); return withComputerCaller(String(this.runtime.owner(this.ctx).instanceId), () => this.engine.apps(...args)) }
  async open(...args: Parameters<ComputerCapability['open']>): ReturnType<ComputerCapability['open']> { this.check(); return withComputerCaller(String(this.runtime.owner(this.ctx).instanceId), () => this.engine.open(...args)) }
  async screenshot(...args: Parameters<ComputerCapability['screenshot']>): ReturnType<ComputerCapability['screenshot']> { this.check(); return withComputerCaller(String(this.runtime.owner(this.ctx).instanceId), () => this.engine.screenshot(...args)) }
  async read(...args: Parameters<ComputerCapability['read']>): ReturnType<ComputerCapability['read']> { this.check(); return withComputerCaller(String(this.runtime.owner(this.ctx).instanceId), () => this.engine.read(...args)) }
  async interact(...args: Parameters<ComputerCapability['interact']>): ReturnType<ComputerCapability['interact']> { this.check(); return withComputerCaller(String(this.runtime.owner(this.ctx).instanceId), () => this.engine.interact(...args)) }
}
