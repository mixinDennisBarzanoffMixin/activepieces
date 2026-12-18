import { createHash } from 'node:crypto'
import { sign } from './office/removal'
import { safeHttp } from '@activepieces/server-utils'
import { FlowExpiries, WorkflowActivityCommand, WorkflowAgentCommand, WorkflowOperation, WorkflowDoc, WorkflowQuery, WorkflowSheet } from '@veritly/contracts'
import { decodeRouteResponse, routes } from '@veritly/contracts/client'
import { workflowDeadline } from '@veritly/contracts/workflow'
import { FastifyBaseLogger } from 'fastify'
import { z } from 'zod'
import { repoFactory } from '../core/db/repo-factory'
import { distributedLock } from '../database/redis-connections'
import { flowRepo } from '../flows/flow/flow.repo'
import { flowService } from '../flows/flow/flow.service'
import { flowRunRepo } from '../flows/flow-run/flow-run-service'
import { encryptUtils } from '../helper/encryption'
import { projectRepo } from '../project/project-repo'
import { beforeRotation } from './audit-delivery'
import { denied } from './authority'
import { BindingEntity } from './binding-entity'
import { failure, Payload } from './notice'
import { runners } from './runners'
import { authority, edge } from './veritly-edge'
import { HeaderRequest, headers } from './veritly-header'

const repo = repoFactory(BindingEntity)
const schema = z.object({ veritly: z.object({ projectId: z.string() }) })

export const binding = (log: FastifyBaseLogger) => ({
    async expiries(input: Omit<FlowExpiries, 'credential'>) {
        const row = await repo().findOneBy({ flowId: input.flow })
        if (!row) return
        const flow = await flowRepo().findOneByOrFail({ id: input.flow })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: flow.projectId })).metadata).veritly.projectId
        await call('flow_expiries', project, undefined, { ...input, credential: await encryptUtils.decryptString(row.credential) })
    },
    async deliver(flow: string, payload: Payload) {
        const row = await repo().findOneBy({ flowId: flow })
        if (!row) return
        const current = await flowRepo().findOneByOrFail({ id: flow })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: current.projectId })).metadata).veritly.projectId
        const { fault, ...notice } = payload
        if (notice.state === 'failed' && !fault) throw new Error('Failure metadata is missing')
        await call('flow_notification', project, undefined, {
            ...notice, failure: fault ? failure(fault) : null,
            credential: await encryptUtils.decryptString(row.credential),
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
    async doc(input: { flow: string, project: string, run: string, step: string, claim: string, slot: string, query: string, target: WorkflowDoc }) {
        const run = await flowRunRepo().findOneBy({ id: input.run, flowId: input.flow, projectId: input.project })
        if (!run) return denied()
        // A retry attempt continues the root run's write, so a Doc is never appended to twice.
        const root = run.attempt === 1 ? run.id : run.attemptRoot
        if (!root) return denied()
        const token = await binding(log).permit({ ...input, run: root, step: scope(input), operation: 'write' })
        const project = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_doc', project, undefined, { token, slot: input.slot, query: input.query, target: input.target })
        return decodeRouteResponse('server', 'workflow_doc', res.status, res.data)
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
    async consent(request: HeaderRequest, flow: string, project: string, person: string, replace = false) {
        await distributedLock(log).runExclusive({ key: `veritly:consent:${flow}`, timeoutInSeconds: 5, fn: async () => {
            if (!replace && await repo().existsBy({ flowId: flow })) return
            const values = headers(request, 'authorization')
            if (values.length !== 1 || !values[0]!.startsWith('Bearer ')) return denied()
            const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: project })).metadata).veritly.projectId
            await repo().manager.transaction(async (tx) => {
                if (replace) await beforeRotation({ tx, flow })
                const res = await call('workflow_binding', mapped, values[0]!.slice(7), { flow })
                const value = decodeRouteResponse('server', 'workflow_binding', res.status, res.data)
                await repo(tx).save({ flowId: flow, person, credential: await encryptUtils.encryptString(value.credential) })
            })
        } })
    },
    async removal(project: string, flow: string, body: string) {
        await flowRepo().findOneByOrFail({ id: flow, projectId: project })
        const row = await repo().findOneByOrFail({ flowId: flow })
        return sign(await encryptUtils.decryptString(row.credential), body)
    },
    async permit(input: Grant) {
        return (await binding(log).grant(input)).token
    },
    // Starting (or resuming) a run records the identity this admission was checked against.
    async admit(input: Omit<Grant, 'step' | 'operation'>) {
        const granted = await binding(log).grant({ ...input, step: 'dispatch', operation: 'dispatch' })
        await runners.record({ runId: input.run, flowId: input.flow, projectId: input.project, person: granted.person })
    },
    async grant(input: Grant) {
        // A worker can name a flow, but cannot supply or see its owner's consent credential.
        const flow = await flowService(log).getOneOrThrow({ id: input.flow, projectId: input.project })
        const row = await repo().findOneBy({ flowId: input.flow })
        if (!row) return denied()
        const meta = z.object({ veritly: z.object({ runnerUserId: z.string() }) }).parse(flow.metadata)
        if (row.person !== meta.veritly.runnerUserId) return denied()
        const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: input.project })).metadata).veritly.projectId
        const res = await call('workflow_permit', mapped, undefined, {
            flow: input.flow,
            run: input.run,
            step: input.step,
            claim: input.claim,
            operation: input.operation,
            credential: await encryptUtils.decryptString(row.credential),
        })
        return { token: decodeRouteResponse('server', 'workflow_permit', res.status, res.data).token, person: row.person }
    },
    async revoke(request: HeaderRequest, flow: string, project: string) {
        const values = headers(request, 'authorization')
        if (values.length !== 1 || !values[0]!.startsWith('Bearer ')) return denied()
        const mapped = schema.parse((await projectRepo().findOneByOrFail({ id: project })).metadata).veritly.projectId
        // Office verifies removal against the current binding before consent is retired.
        const { officeRegistrationCleanup } = await import('./office/office-registration-cleanup')
        await officeRegistrationCleanup.removeFlow({ log, project, flow })
        await call('workflow_revoke', mapped, values[0]!.slice(7), undefined, flow)
    },
})

type Grant = { flow: string, project: string, run: string, step: string, claim: string, operation: WorkflowOperation }

function scope(input: { step: string, slot: string }) {
    // Parallel loop iterations have separate grants; replacing one claim cannot
    // invalidate a sibling iteration's already admitted operation.
    return createHash('sha256').update(JSON.stringify([input.step, input.slot])).digest('hex')
}

async function call(route: 'flow_notification' | 'flow_expiries' | 'workflow_binding' | 'workflow_permit' | 'workflow_revoke' | 'workflow_activity' | 'workflow_agent' | 'workflow_sheet' | 'workflow_doc' | 'workflow_threshold', project: string, token: string | undefined, body: unknown, flow = '') {
    const res = await safeHttp.axios.request({
        url: new URL(routes[route].path.replace('{project}', encodeURIComponent(project)).replace('{flow}', encodeURIComponent(flow)), edge()).toString(),
        method: route === 'workflow_revoke' ? 'DELETE' : 'POST',
        data: body,
        headers: { host: authority(), ...(token === undefined ? {} : { authorization: `Bearer ${token}`, 'x-veritly-project-id': project }) },
        // The worker still needs time to authorize the call before reaching the Server.
        timeout: route === 'workflow_agent' || route === 'workflow_sheet'
            ? workflowDeadline(route, 'proxy')
            : routes[route].timeouts.response_total,
        maxRedirects: 0,
        maxBodyLength: route === 'flow_expiries' ? 64 * 1024 : route === 'workflow_agent' ? 32 * 1024 : 16 * 1024,
        maxContentLength: 32 * 1024,
        responseType: 'text',
        transformResponse: [(value: unknown) => value],
        validateStatus: () => true,
    }).catch(() => {
        throw new Error('Workflow authorization is unavailable. Try again.')
    })
    if ((route === 'flow_notification' || route === 'flow_expiries') && [403, 404].includes(res.status)) return { status: res.status, data: '' }
    if ([401, 403, 404].includes(res.status)) return denied()
    if (route === 'workflow_revoke' && res.status === 204) return { status: res.status, data: '' }
    if (route === 'workflow_doc' && res.status === 409) throw new DocError(409, 'The Doc changed after this step started. Run the flow again to write to its latest version.')
    if (route === 'workflow_doc' && [400, 422].includes(res.status)) throw new DocError(422, 'Choose a Doc and give the section a title, then try again.')
    if (res.status !== 200 || typeof res.data !== 'string') throw new Error('Workflow authorization is unavailable. Try again.')
    return { status: res.status, data: res.data }
}

export class DocError extends Error {
    constructor(readonly status: 409 | 422, message: string) {
        super(message)
    }
}
