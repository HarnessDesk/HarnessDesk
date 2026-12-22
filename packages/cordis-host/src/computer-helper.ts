import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { release as osRelease } from 'node:os'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

export interface ComputerHelperTransport {
  request(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>>
  dispose?(): void
}
/**
 * The helper captures apps with ScreenCaptureKit's screenshot API, which
 * arrived in macOS 14 (Darwin 23), and is built for that floor. On an older
 * Mac it is never started, so computer use reports itself unavailable there
 * while the rest of the app keeps its own floor. Off macOS there is no
 * helper to bundle.
 */
export const COMPUTER_USE_UNSUPPORTED = 'Computer use needs macOS 14 or later.'
export const belowComputerUseFloor = (platform: string = process.platform, release: string = osRelease()): boolean =>
  platform === 'darwin' && !(Number.parseInt(release, 10) >= 23)
export const computerPlatformProblem = (platform: string = process.platform, release?: string): string | undefined =>
  platform !== 'darwin' || belowComputerUseFloor(platform, release) ? COMPUTER_USE_UNSUPPORTED : undefined
/**
 * Where the bundled `hd-mac-control` is: the path the shell gives (a packaged app's resources), or the one built
 * beside this package. Computer use and the phone screen's stream mode run the same executable.
 */
export const macControlExecutable = (executable?: string): string =>
  executable ?? fileURLToPath(new URL(`../native/darwin-${process.arch}/hd-mac-control`, import.meta.url))
export const computerHelperTimeoutMs=(operation:string):number=>['open','read','screenshot'].includes(operation)?30_000:15_000
interface Pending { operation:string; resolve(value: Record<string, unknown>): void; reject(error: Error): void; timer: ReturnType<typeof setTimeout> }
/** Bounded NDJSON v1; only this child receives cancellation. Diagnostics and input are never logged. */
export class ComputerHelper implements ComputerHelperTransport {
  #child: ChildProcessWithoutNullStreams | null = null
  #pending = new Map<string, Pending>()
  #nextId = 0
  #generation = 0
  #queue: Promise<unknown> = Promise.resolve()
  #disposed = false
  #needsReleaseInput = false
  #retiring:Promise<void> = Promise.resolve()
  constructor(private readonly options: { executable?: string; args?: readonly string[]; timeoutMs?: number; spawn?: typeof spawn; platform?: string; release?: string } = {}) {}
  #stop(child: ChildProcessWithoutNullStreams, error: Error): void {
    if (this.#child !== child) return
    if([...this.#pending.values()].some(pending=>pending.operation==='drag'))this.#needsReleaseInput=true
    this.#retiring=child.exitCode!==null || child.signalCode!==null ? Promise.resolve() : new Promise(resolve=>{
      const retired=()=>{child.removeListener('exit',retired);child.removeListener('close',retired);resolve()}
      child.once('exit',retired);child.once('close',retired)
    })
    this.#child = null; this.#generation++
    for (const pending of this.#pending.values()) { clearTimeout(pending.timer); pending.reject(error) }
    this.#pending.clear()
    child.stdin.destroy(); child.kill('SIGTERM')
    const kill = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL') }, 100)
    kill.unref()
  }
  #ensure(): ChildProcessWithoutNullStreams {
    if (this.#child) return this.#child
    const platform = this.options.platform ?? process.platform
    const platformProblem = computerPlatformProblem(platform, this.options.release)
    if (platformProblem && (platform === 'darwin' || !this.options.executable)) throw new Error(platformProblem)
    const executable = macControlExecutable(this.options.executable)
    if (!existsSync(executable)) throw new Error(platformProblem ?? 'Computer use is unavailable. This Mac needs the bundled native control helper.')
    const child = (this.options.spawn ?? spawn)(executable, [...(this.options.args ?? [])], { stdio: ['pipe','pipe','pipe'], windowsHide: true })
    this.#child = child; child.stderr.resume()
    child.stdin.on('error', () => this.#stop(child, new Error('The computer helper input connection closed.')))
    child.stdout.on('error', () => this.#stop(child, new Error('The computer helper output connection closed.')))
    child.once('error', () => this.#stop(child, new Error('The computer helper could not start.')))
    child.once('exit', () => this.#stop(child, new Error('The computer helper stopped.')))
    let buffered = 0
    child.stdout.on('data', (chunk: Buffer) => { buffered += chunk.length; if (buffered > 32 * 1024 * 1024) this.#stop(child, new Error('The computer helper reply exceeded its limit.')) })
    const lines = createInterface({ input: child.stdout })
    lines.on('error', () => this.#stop(child, new Error('The computer helper reply stream closed.')))
    lines.on('line', line => {
      if (this.#child !== child) return
      buffered = 0
      try {
        const reply = JSON.parse(line) as { protocolVersion?: unknown; id?: unknown; result?: unknown; error?: { message?: unknown } }
        if (reply.protocolVersion !== 1 || typeof reply.id !== 'string' || !this.#pending.has(reply.id) || (reply.result === undefined) === (reply.error === undefined)) throw new Error()
        if (reply.result !== undefined && (!reply.result || typeof reply.result !== 'object' || Array.isArray(reply.result))) throw new Error()
        const pending = this.#pending.get(reply.id)!
        this.#pending.delete(reply.id); clearTimeout(pending.timer)
        if (reply.error) pending.reject(new Error(typeof reply.error.message === 'string' ? reply.error.message : 'The computer helper refused the operation.'))
        else pending.resolve(reply.result as Record<string, unknown>)
      } catch { this.#stop(child, new Error('The computer helper reply is malformed or uses an incompatible protocol.')) }
    })
    return child
  }
  request(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    const generation = this.#generation
    const work = this.#queue.catch(() => {}).then(() => {
      if (generation !== this.#generation) throw new Error('The computer helper stopped; queued actions were cancelled.')
      return this.#requestNow(request, signal)
    })
    this.#queue = work.catch(() => {})
    return work
  }
  async #requestNow(request: Record<string, unknown>, signal?: AbortSignal): Promise<Record<string, unknown>> {
    if (this.#disposed) throw new Error('The computer helper was disposed.')
    if (signal?.aborted) throw new Error('Stopped by the person.')
    const generation=this.#generation
    const id=String(++this.#nextId)
    // Validate the exact outgoing UTF-8 line before starting a process. The
    // native framing limit excludes its newline, and JSON escapes count too.
    this.#line(request,id)
    await this.#waitForRetirement(signal)
    if(this.#disposed)throw new Error('The computer helper was disposed.')
    if(generation!==this.#generation)throw new Error('The computer helper stopped; queued actions were cancelled.')
    const child=this.#ensure()
    if(this.#needsReleaseInput){
      const recovered=await this.#dispatchNow(child,{operation:'releaseInput'},`${id}-recovery`,signal)
      if(recovered.released!==true){this.#stop(child,new Error('The computer helper could not safely release interrupted input.'));throw new Error('The computer helper could not safely release interrupted input.')}
      this.#needsReleaseInput=false
    }
    return this.#dispatchNow(child,request,id,signal)
  }
  async #waitForRetirement(signal?:AbortSignal):Promise<void>{
    if(signal?.aborted)throw new Error('Stopped by the person.')
    let timer:ReturnType<typeof setTimeout>|undefined
    let cancel=()=>{}
    try{
      await Promise.race([
        this.#retiring,
        new Promise<never>((_,reject)=>{timer=setTimeout(()=>reject(new Error('The previous computer helper has not stopped; retry after it exits.')),250)}),
        new Promise<never>((_,reject)=>{cancel=()=>reject(new Error('Stopped by the person.'));signal?.addEventListener('abort',cancel,{once:true})}),
      ])
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',cancel)}
  }
  #line(request:Record<string,unknown>,id:string):string{
    const payload=JSON.stringify({...request,protocolVersion:1,id})
    if(Buffer.byteLength(payload,'utf8')>100_000)throw new Error('The computer helper request line exceeds 100000 UTF-8 bytes.')
    return payload+'\n'
  }
  async #dispatchNow(child:ChildProcessWithoutNullStreams,request:Record<string,unknown>,id:string,signal?:AbortSignal):Promise<Record<string,unknown>>{
    if(signal?.aborted)throw new Error('Stopped by the person.')
    if(this.#child!==child)throw new Error('The computer helper stopped; queued actions were cancelled.')
    const line=this.#line(request,id)
    const cancel=()=>this.#stop(child,new Error('Stopped by the person.'))
    signal?.addEventListener('abort',cancel,{once:true})
    try{return await new Promise<Record<string,unknown>>((resolve,reject)=>{
      const operation=String(request.operation)
      const timer=setTimeout(()=>this.#stop(child,new Error('The computer helper timed out; it was killed and the action was stopped.')),this.options.timeoutMs??computerHelperTimeoutMs(operation))
      this.#pending.set(id,{operation,resolve,reject,timer})
      child.stdin.write(line,error=>{if(error)this.#stop(child,new Error('The computer helper connection closed.'))})
    })}finally{signal?.removeEventListener('abort',cancel)}
  }
  dispose(): void { this.#disposed = true; if (this.#child) this.#stop(this.#child, new Error('The computer helper was disposed.')) }
}
