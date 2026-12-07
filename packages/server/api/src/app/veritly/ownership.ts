import { FlowOperationType, FlowVersion, Permission, Principal, PrincipalType } from '@activepieces/shared'
import { FastifyRequest } from 'fastify'
import { z } from 'zod'
import { flowService } from '../flows/flow/flow.service'
import { flowRunService } from '../flows/flow-run/flow-run-service'
import { authority, denied } from './authority'
import { binding } from './binding'
import { connections } from './connections'
import { membership } from './membership'

const params = z.object({ id: z.string().optional() })
const operation = z.object({ type: z.string() }).passthrough()
const selection = z.object({ flowId: z.array(z.string()).optional(), flowRunIds: z.array(z.string()).optional() }).passthrough()

export async function flowMutation(request: FastifyRequest) {
    if (request.method === 'GET') return
    if (!request.projectId) return denied()
    const id = params.parse(request.params).id
    if (!id) return
    const flow = await flowService(request.log).getOneOrThrow({ id, projectId: request.projectId })
    await membership(request.log).assert({ principal: request.principal, projectId: flow.projectId, permission: Permission.WRITE_FLOW })
    authority.project(request.principal, flow.projectId)
    if (request.method === 'DELETE') authority.owner(request.principal, flow)
    if (request.method === 'DELETE') await binding(request.log).revoke(request, flow.id, flow.projectId)
    if (request.method !== 'POST') return
    const body = operation.parse(request.body)
    if ([FlowOperationType.UPDATE_OWNER, FlowOperationType.UPDATE_METADATA].includes(body.type as FlowOperationType)) denied()
    if (body.type === FlowOperationType.CHANGE_STATUS) authority.owner(request.principal, flow)
}

// Called inside the flow edit lock, against the exact snapshot being saved.
export async function save(request: FastifyRequest, version: FlowVersion, consent?: () => Promise<void>) {
    if (!request.projectId || request.principal.type !== PrincipalType.USER) return denied()
    await membership(request.log).assert({ principal: request.principal, projectId: request.projectId, permission: Permission.WRITE_FLOW })
    await connections.assert({ version, project: request.projectId, platform: request.principal.platform.id, person: request.principal.id })
    if (consent) await consent()
    if (!consent) await binding(request.log).consent(request, version.flowId, request.projectId, authority.scope(request.principal).person, true)
    return authority.scope(request.principal).person
}

export async function runMutation(request: FastifyRequest) {
    if (request.method === 'GET') return
    if (!request.projectId) return denied()
    const id = params.parse(request.params).id
    if (id) return run(request, id)
    const body = selection.parse(request.body)
    if (body.flowId?.length) {
        const project = request.projectId
        await Promise.all(body.flowId.map(async (id) => authority.owner(request.principal, await flowService(request.log).getOneOrThrow({ id, projectId: project }))))
        return
    }
    if (!body.flowRunIds?.length) return denied()
    await Promise.all(body.flowRunIds.map((id) => run(request, id)))
}

async function run(request: FastifyRequest, id: string) {
    if (!request.projectId) return denied()
    const value = await flowRunService(request.log).getOneOrThrow({ id, projectId: request.projectId })
    authority.owner(request.principal, await flowService(request.log).getOneOrThrow({ id: value.flowId, projectId: request.projectId }))
}

export async function testOwner(request: { principal: Principal, project: string, version: string, flow?: string, log: FastifyRequest['log'] }) {
    const { flowVersionService } = await import('../flows/flow-version/flow-version.service')
    const version = await flowVersionService(request.log).getOneOrThrow(request.version)
    if (request.flow && request.flow !== version.flowId) return denied()
    const flow = await flowService(request.log).getOneOrThrow({ id: version.flowId, projectId: request.project })
    if (request.principal.type !== PrincipalType.USER) return denied()
    await membership(request.log).assert({ principal: request.principal, projectId: request.project, permission: Permission.WRITE_FLOW })
    authority.owner(request.principal, flow)
    await connections.assert({ version, project: request.project, platform: request.principal.platform.id, person: request.principal.id })
}

export async function owner(request: FastifyRequest, id: string) {
    if (!request.projectId) return denied()
    await membership(request.log).assert({ principal: request.principal, projectId: request.projectId, permission: Permission.WRITE_FLOW })
    authority.owner(request.principal, await flowService(request.log).getOneOrThrow({ id, projectId: request.projectId }))
}
