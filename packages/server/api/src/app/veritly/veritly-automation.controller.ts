import { AuthenticationResponse, FlowOperationRequest, FlowOperationType, FlowVersionState, PopulatedFlow } from '@activepieces/shared'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { StatusCodes } from 'http-status-codes'
import { z } from 'zod'
import { distributedLock } from '../database/redis-connections'
import { flowRepo } from '../flows/flow/flow.repo'
import { flowService } from '../flows/flow/flow.service'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { audit } from './audit'
import { denied } from './authority'
import { binding } from './binding'
import { remove } from './ownership'
import { previews } from './history-previews'
import { refusal, target } from './target'
import {
    getVeritlyContext,
    getVeritlySessionResponse,
    resolveVeritlySession,
} from './veritly-auth'
import { writer } from './veritly-writer'

const ErrorResponse = z.object({ error: z.string() })
const Automation = z.object({ path: z.string(), flowId: z.string(), displayName: z.string() })
const Automations = z.object({ automations: z.array(Automation.extend({ editable: z.boolean() })), withheld: z.boolean() })
async function listing(input: { project: string, log: Parameters<typeof flowService>[0], cursor?: string }): Promise<PopulatedFlow[]> {
    const page = await flowService(input.log).list({ projectIds: [input.project], versionState: FlowVersionState.DRAFT, includeTriggerSource: false, limit: 100, cursorRequest: input.cursor })
    return [...page.data, ...(page.next ? await listing({ ...input, cursor: page.next }) : [])]
}

export const veritlyAutomationController: FastifyPluginAsyncZod = async (app) => {
    await app.register(previews)
    app.post('/automations/:flowId/versions/:version/name', {
        schema: {
            params: z.object({ flowId: z.string().min(1), version: z.string().min(1) }),
            body: z.object({ name: z.string().trim().min(1).max(120).refine((value) => !/[\x00-\x1f\x7f]/.test(value)) }).strict(),
        },
    }, async (request, reply) => {
        const session = await writer({ request, reply })
        if (!session.ok) return reply.send(session.body)
        const ctx = await getVeritlyContext({ log: request.log, user: session.user, veritlyProjectId: session.user.projectId })
        return distributedLock(request.log).runExclusive({ key: `flow-edit-${request.params.flowId}`, timeoutInSeconds: 5, fn: async () => {
            const flow = await flowService(request.log).getOneOrThrow({ id: request.params.flowId, projectId: ctx.project.id })
            const version = await flowVersionService(request.log).getOneOrThrow(request.params.version)
            if (version.flowId !== flow.id || version.state !== FlowVersionState.LOCKED) return denied()
            const meta = z.object({ names: z.record(z.string(), z.string()).optional() }).passthrough().parse(flow.metadata?.veritly)
            await flowRepo().update({ id: flow.id, projectId: ctx.project.id }, { metadata: {
                ...flow.metadata, veritly: { ...meta, names: { ...meta.names, [version.id]: request.body.name } },
            } })
            return { ok: true }
        } })
    })
    app.get('/session', {
        schema: {
            response: {
                [StatusCodes.OK]: AuthenticationResponse,
                [StatusCodes.BAD_REQUEST]: ErrorResponse,
                [StatusCodes.UNAUTHORIZED]: ErrorResponse,
                [StatusCodes.SERVICE_UNAVAILABLE]: ErrorResponse,
            },
        },
    }, async (request, reply) => {
        const session = await getVeritlySessionResponse({ request, reply, log: request.log })
        if (!session.ok) return reply.send(session.body)
        return session.body
    })

    app.get('/automations', {
        schema: {
            response: {
                [StatusCodes.OK]: Automations,
                [StatusCodes.BAD_REQUEST]: ErrorResponse,
                [StatusCodes.UNAUTHORIZED]: ErrorResponse,
                [StatusCodes.SERVICE_UNAVAILABLE]: ErrorResponse,
            },
        },
    }, async (request, reply) => {
        const session = await resolveVeritlySession({ request, reply })
        if (!session.ok) {
            if (session.withheld) return reply.status(StatusCodes.OK).send({ automations: [], withheld: true })
            return reply.send(session.body)
        }

        const veritlyProjectId = session.user.projectId

        const ctx = await getVeritlyContext({
            log: request.log,
            user: session.user,
            veritlyProjectId,
        })
        const project = ctx.project
        const flows = await listing({ project: project.id, log: request.log })
        const automations = flows
            .map((flow) => {
                const path = flowPath(flow, veritlyProjectId)
                if (!path) return
                return {
                    path,
                    flowId: flow.id,
                    displayName: flow.version.displayName,
                    editable: ['owner', 'admin', 'editor'].includes(session.user.role),
                }
            })
            .filter((item): item is z.infer<typeof Automation> & { editable: boolean } => Boolean(item))

        return { automations, withheld: false }
    })

    app.post('/automations', {
        schema: {
            body: z.object({
                path: z.string().min(1),
                displayName: z.string().min(1),
                recipe: z.object({
                    id: z.string().min(1).max(120),
                    setup: z.array(z.object({
                        step: z.string().min(1).max(120),
                        piece: z.string().min(1).max(120),
                        action: z.string().min(1).max(120),
                        field: z.string().min(1).max(120),
                        label: z.string().min(1).max(120),
                    }).strict()).max(64),
                }).strict().optional(),
            }),
            response: {
                [StatusCodes.CREATED]: z.object({
                    path: z.string(),
                    flowId: z.string(),
                    displayName: z.string(),
                }),
                [StatusCodes.FORBIDDEN]: ErrorResponse,
                [StatusCodes.CONFLICT]: ErrorResponse,
                [StatusCodes.BAD_REQUEST]: ErrorResponse,
                [StatusCodes.UNAUTHORIZED]: ErrorResponse,
                [StatusCodes.SERVICE_UNAVAILABLE]: ErrorResponse,
            },
        },
    }, async (request, reply) => {
        const session = await writer({ request, reply })
        if (!session.ok) return reply.send(session.body)

        const veritlyProjectId = session.user.projectId

        const ctx = await getVeritlyContext({
            log: request.log,
            user: session.user,
            veritlyProjectId,
        })
        const project = ctx.project
        if (!target(request.body.path)) return reply.status(StatusCodes.BAD_REQUEST).send({ error: refusal })
        return distributedLock(request.log).runExclusive({ key: `flow-create-${project.id}`, timeoutInSeconds: 5, fn: async () => {
            const flows = await listing({ project: project.id, log: request.log })
            const existing = flows.find((item) => flowPath(item, veritlyProjectId) === request.body.path)
            if (existing) return reply.status(StatusCodes.CONFLICT).send({ error: 'A flow already uses this path. Choose another name.' })
            const externalId = flowExternalId(veritlyProjectId, request.body.path)
            const flow = await flowService(request.log).create({
                projectId: project.id,
                externalId,
                ownerId: ctx.user.id,
                request: {
                    projectId: project.id,
                    displayName: request.body.displayName,
                    metadata: {
                        veritly: {
                            path: request.body.path,
                            projectId: veritlyProjectId,
                            creatorUserId: session.user.id,
                            runnerUserId: session.user.id,
                            actors: {},
                            ...(request.body.recipe ? { recipe: request.body.recipe } : {}),
                        },
                    },
                },
            })

            await binding(request.log).consent(request, flow.id, project.id, session.user.id)
            return reply.status(StatusCodes.CREATED).send({
                path: request.body.path,
                flowId: flow.id,
                displayName: flow.version.displayName,
            })
        } })
    })

    app.patch('/automations/:flowId', {
        schema: {
            params: z.object({ flowId: z.string().min(1) }),
            body: z.object({ path: z.string().min(1), displayName: z.string().min(1) }),
            response: {
                [StatusCodes.OK]: Automation,
                [StatusCodes.FORBIDDEN]: ErrorResponse,
                [StatusCodes.BAD_REQUEST]: ErrorResponse,
                [StatusCodes.UNAUTHORIZED]: ErrorResponse,
                [StatusCodes.NOT_FOUND]: ErrorResponse,
            },
        },
    }, async (request, reply) => {
        const session = await writer({ request, reply })
        if (!session.ok) return reply.send(session.body)
        const scope = session.user.projectId
        const ctx = await getVeritlyContext({ log: request.log, user: session.user, veritlyProjectId: scope })
        const project = ctx.project
        const flow = await flowService(request.log).getOnePopulated({ id: request.params.flowId, projectId: project.id })
        if (!flow || !flowPath(flow, scope)) return reply.status(StatusCodes.NOT_FOUND).send({ error: 'automation not found' })
        if (!target(request.body.path)) return reply.status(StatusCodes.BAD_REQUEST).send({ error: refusal })
        const ops: FlowOperationRequest[] = [
            { type: FlowOperationType.CHANGE_NAME, request: { displayName: request.body.displayName } },
            {
                type: FlowOperationType.UPDATE_METADATA,
                request: {
                    metadata: {
                        ...flow.metadata,
                        veritly: {
                            ...z.record(z.string(), z.unknown()).parse(flow.metadata?.veritly),
                            path: request.body.path,
                            projectId: scope,
                            creatorUserId: creator(flow.metadata),
                        },
                    },
                },
            },
        ]
        for (const operation of ops) {
            await flowService(request.log).update({
                id: flow.id,
                projectId: project.id,
                userId: ctx.user.id,
                platformId: project.platformId,
                operation,
            })
        }
        await flowService(request.log).rekey({
            id: flow.id,
            projectId: project.id,
            externalId: flowExternalId(scope, request.body.path),
        })
        return { path: request.body.path, flowId: flow.id, displayName: request.body.displayName }
    })

    app.delete('/automations/:flowId', {
        schema: {
            params: z.object({ flowId: z.string().min(1) }),
            response: {
                [StatusCodes.OK]: z.object({ ok: z.literal(true) }),
                [StatusCodes.FORBIDDEN]: ErrorResponse,
                [StatusCodes.BAD_REQUEST]: ErrorResponse,
                [StatusCodes.UNAUTHORIZED]: ErrorResponse,
            },
        },
    }, async (request, reply) => {
        const session = await writer({ request, reply })
        if (!session.ok) return reply.send(session.body)
        const scope = session.user.projectId
        const ctx = await getVeritlyContext({ log: request.log, user: session.user, veritlyProjectId: scope })
        const project = ctx.project
        const flow = await flowService(request.log).getOnePopulated({ id: request.params.flowId, projectId: project.id })
        if (!flow || !flowPath(flow, scope)) return { ok: true as const }
        if (flow.ownerId !== ctx.user.id) return denied()
        await audit.flush(flow.id, request.log)
        await remove(request, flow.id, project.id, ctx.user.id)
        return { ok: true as const }
    })

    app.delete('/automations', {
        schema: {
            response: {
                [StatusCodes.OK]: z.object({ ok: z.literal(true) }),
                [StatusCodes.FORBIDDEN]: ErrorResponse,
                [StatusCodes.BAD_REQUEST]: ErrorResponse,
                [StatusCodes.UNAUTHORIZED]: ErrorResponse,
            },
        },
    }, async (request, reply) => {
        const session = await writer({ request, reply })
        if (!session.ok) return reply.send(session.body)
        const scope = session.user.projectId
        const ctx = await getVeritlyContext({ log: request.log, user: session.user, veritlyProjectId: scope })
        const project = ctx.project
        const page = await flowService(request.log).list({
            projectIds: [project.id],
            versionState: FlowVersionState.DRAFT,
            includeTriggerSource: false,
        })
        await Promise.all(
            page.data
                .filter((flow) => flow.ownerId === ctx.user.id && Boolean(flowPath(flow, scope)))
                .map(async (flow) => {
                    await audit.flush(flow.id, request.log)
                    await remove(request, flow.id, project.id, ctx.user.id)
                }),
        )
        return { ok: true as const }
    })

}

function flowExternalId(veritlyProjectId: string, path: string) {
    return `veritly:automation:${veritlyProjectId}:${path}`
}

function creator(meta: unknown) {
    if (!record(meta) || !record(meta.veritly) || typeof meta.veritly.creatorUserId !== 'string') {
        throw new Error('Flow has no originating owner')
    }
    return meta.veritly.creatorUserId
}

function flowPath(flow: { externalId?: string | null, metadata?: Record<string, unknown> | null }, scope: string) {
    const veritly = record(flow.metadata) ? flow.metadata.veritly : undefined
    const path = record(veritly) ? veritly.path : undefined
    if (typeof path === 'string' && path) return path
    const ext = flow.externalId
    const prefix = flowExternalId(scope, '')
    if (typeof ext !== 'string') return
    if (!ext.startsWith(prefix)) return
    return ext.slice(prefix.length)
}

function record(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
}
