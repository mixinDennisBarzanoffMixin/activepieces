import { createHash } from 'node:crypto'
import { safeHttp } from '@activepieces/server-utils'
import { FlowRunStatus, PauseType } from '@activepieces/shared'
import type { FlowRun } from '@activepieces/shared'
import { WorkflowActivityCommand, WorkflowAgentCommand, WorkflowOperation, WorkflowQuery, WorkflowSheet } from '@veritly/contracts'
import { decodeRouteResponse, routes } from '@veritly/contracts/client'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { repoFactory } from '../core/db/repo-factory'
import { distributedLock } from '../database/redis-connections'
import { flowService } from '../flows/flow/flow.service'
import { flowRunRepo } from '../flows/flow-run/flow-run-service'
import { waitpointService } from '../flows/flow-run/waitpoint/waitpoint-service'
import { encryptUtils } from '../helper/encryption'
import { projectRepo } from '../project/project-repo'
import { denied } from './authority'
import { BindingEntity } from './binding-entity'
import { authority, edge } from './veritly-edge'
import { HeaderRequest, headers } from './veritly-header'

const repo = repoFactory(BindingEntity)
const schema = z.object({ veritly: z.object({ projectId: z.string() }) })

export const binding = (log: FastifyBaseLogger) => ({
    async version(flow: string, project: string, version: string, state: 'saved' | 'restored') {
        const row = await repo().findOneBy({ flowId: flow })
        if (!row) return
        const current = await flowService(log).getOneOrThrow({ id: flow, projectId: project })
        const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: project })).metadata).veritly.projectId
        const path = target(current.metadata)
        await call('flow_notification', mapped, undefined, {
            flow, run: version, path, state,
            credential: await encryptUtils.decryptString(row.credential), updated: Date.now(),
        })
    },
    async notice(run: FlowRun) {
        const row = await repo().findOneBy({ flowId: run.flowId })
        if (!row) return
        const flow = await flowService(log).getOneOrThrow({ id: run.flowId, projectId: run.projectId })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: run.projectId })).metadata).veritly.projectId
        const path = target(flow.metadata)
        const failed = [FlowRunStatus.FAILED, FlowRunStatus.QUOTA_EXCEEDED, FlowRunStatus.INTERNAL_ERROR, FlowRunStatus.MEMORY_LIMIT_EXCEEDED, FlowRunStatus.TIMEOUT, FlowRunStatus.LOG_SIZE_EXCEEDED].includes(run.status)
        const waiting = run.status === FlowRunStatus.PAUSED && (await waitpointService(log).getByFlowRunId(run.id))?.type === PauseType.WEBHOOK
        if (!failed && !waiting && ![FlowRunStatus.SUCCEEDED, FlowRunStatus.RUNNING, FlowRunStatus.CANCELED].includes(run.status)) return
        await call('flow_notification', project, undefined, {
            flow: run.flowId, run: run.id, path,
            credential: await encryptUtils.decryptString(row.credential),
            state: failed ? 'failed' : waiting ? 'waiting' : run.status === FlowRunStatus.SUCCEEDED ? 'succeeded' : run.status === FlowRunStatus.CANCELED ? 'cancelled' : 'running',
            updated: Date.parse(run.updated),
        })
    },
    async threshold(input: { flow: string, project: string, version: string, testing: boolean, run: string, step: string, claim: string, query: WorkflowQuery, above: boolean, value: number }) {
        const token = await binding(log).permit({ ...input, operation: 'read' })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_threshold', project, undefined, { token, version: input.version, testing: input.testing, query: input.query, above: input.above, value: input.value })
        return decodeRouteResponse('server', 'workflow_threshold', res.status, res.data)
    },
    async sheet(input: { flow: string, project: string, run: string, step: string, claim: string, slot: string, agent: string, target: WorkflowSheet }) {
        const run = await flowRunRepo().findOneBy({ id: input.run, flowId: input.flow, projectId: input.project })
        if (!run) return denied()
        const root = run.attempt === 1 ? run.id : run.attemptRoot
        if (!root) return denied()
        const token = await binding(log).permit({ ...input, run: root, step: scope(input), operation: 'write' })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_sheet', project, undefined, { token, slot: input.slot, agent: input.agent, target: input.target })
        return decodeRouteResponse('server', 'workflow_sheet', res.status, res.data)
    },
    async agent(input: { flow: string, project: string, run: string, step: string, claim: string, slot: string, command: WorkflowAgentCommand }) {
        const token = await binding(log).permit({ ...input, step: scope(input), operation: 'ai' })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_agent', project, undefined, { token, slot: input.slot, command: input.command })
        return decodeRouteResponse('server', 'workflow_agent', res.status, res.data)
    },
    async activity(input: { flow: string, project: string, run: string, step: string, claim: string, slot: string, command: WorkflowActivityCommand }) {
        const token = await binding(log).permit({ ...input, step: scope(input), operation: 'read' })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_activity', project, undefined, { token, slot: input.slot, command: input.command })
        return decodeRouteResponse('server', 'workflow_activity', res.status, res.data)
    },
    async consent(request: HeaderRequest, flow: string, project: string) {
        await distributedLock(log).runExclusive({ key: `veritly:consent:${flow}`, timeoutInSeconds: 5, fn: async () => {
            if (await repo().existsBy({ flowId: flow })) return
            const values = headers(request, 'authorization')
            if (values.length !== 1 || !values[0]!.startsWith('Bearer ')) return denied()
            const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: project })).metadata).veritly.projectId
            const res = await call('workflow_binding', mapped, values[0]!.slice(7), { flow })
            const value = decodeRouteResponse('server', 'workflow_binding', res.status, res.data)
            await repo().save({ flowId: flow, credential: await encryptUtils.encryptString(value.credential) })
        } })
    },
    async permit(input: { flow: string, project: string, run: string, step: string, claim: string, operation: WorkflowOperation }) {
        // A worker can name a flow, but cannot supply or see its owner's consent credential.
        await flowService(log).getOneOrThrow({ id: input.flow, projectId: input.project })
        const row = await repo().findOneBy({ flowId: input.flow })
        if (!row) return denied()
        const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_permit', mapped, undefined, {
            flow: input.flow,
            run: input.run,
            step: input.step,
            claim: input.claim,
            operation: input.operation,
            credential: await encryptUtils.decryptString(row.credential),
        })
        return decodeRouteResponse('server', 'workflow_permit', res.status, res.data).token
    },
    async revoke(request: HeaderRequest, flow: string, project: string) {
        const values = headers(request, 'authorization')
        if (values.length !== 1 || !values[0]!.startsWith('Bearer ')) return denied()
        const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: project })).metadata).veritly.projectId
        await call('workflow_revoke', mapped, values[0]!.slice(7), undefined, flow)
    },
})

function scope(input: { step: string, slot: string }) {
    // Parallel loop iterations have separate grants; replacing one claim cannot
    // invalidate a sibling iteration's already admitted operation.
    return createHash('sha256').update(JSON.stringify([input.step, input.slot])).digest('hex')
}

function target(metadata: unknown) {
    const path = z.object({ veritly: z.object({ path: z.string().min(1).endsWith('.auto') }) }).parse(metadata).veritly.path
    return `/${path.replace(/^\/+/, '')}`
}

async function call(route: 'flow_notification' | 'workflow_binding' | 'workflow_permit' | 'workflow_revoke' | 'workflow_activity' | 'workflow_agent' | 'workflow_sheet' | 'workflow_threshold', project: string, token: string | undefined, body: unknown, flow = '') {
    const res = await safeHttp.axios.request({
        url: new URL(routes[route].path.replace('{project}', encodeURIComponent(project)).replace('{flow}', encodeURIComponent(flow)), edge()).toString(),
        method: route === 'workflow_revoke' ? 'DELETE' : 'POST',
        data: body,
        headers: { host: authority(), ...(token === undefined ? {} : { authorization: `Bearer ${token}`, 'x-veritly-project-id': project }) },
        timeout: 5000,
        maxRedirects: 0,
        maxBodyLength: route === 'workflow_agent' ? 32 * 1024 : 16 * 1024,
        maxContentLength: 32 * 1024,
        responseType: 'text',
        transformResponse: [(value: unknown) => value],
        validateStatus: () => true,
    }).catch(() => {
        throw new Error('Workflow authorization is unavailable. Try again.')
    })
    if (route === 'flow_notification' && [403, 404].includes(res.status)) return { status: res.status, data: '' }
    if ([401, 403, 404].includes(res.status)) return denied()
    if (route === 'workflow_revoke' && res.status === 204) return { status: res.status, data: '' }
    if (res.status !== 200 || typeof res.data !== 'string') throw new Error('Workflow authorization is unavailable. Try again.')
    return { status: res.status, data: res.data }
}
