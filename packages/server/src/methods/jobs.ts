import type { MethodsUnder } from './context.js'

/**
 * Plugin jobs and artifacts, from the window (`plugin-jobs.ts`).
 *
 * The person's side of what plugins and agents reach through `ctx.jobs` and
 * the start tools: the desk's Jobs list, a panel's job button, Stop, and the
 * bytes of an artifact a panel shows. A conversation's own jobs are also its
 * background tasks, stopped and cleared through `tasks/*`.
 */
export const jobMethods = {
  'jobs/list': async (ctx) => ctx.jobs.list(),

  'jobs/start': async (ctx, params) => ctx.jobs.startByPerson(params),

  'jobs/stop': async (ctx, params) => {
    const stopped = ctx.jobs.stop(params.jobId)
    ctx.logger.info('a plugin job was stopped from the interface', { job: params.jobId, stopped })
    return { stopped }
  },

  'jobs/read': async (ctx, params) => ctx.jobs.read(params.jobId),

  'artifacts/read': async (ctx, params) => ctx.jobs.readArtifact(params),
} satisfies MethodsUnder<'jobs/' | 'artifacts/'>
