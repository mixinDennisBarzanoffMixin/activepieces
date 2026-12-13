import { createHash } from 'node:crypto'
import { EnginePrincipal, FlowActionType, flowStructureUtil, FlowTriggerType } from '@activepieces/shared'
import { strict } from '@veritly/contracts/zod'
import { FastifyRequest } from 'fastify'
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod'
import { z } from 'zod'
import { securityAccess } from '../core/security/authorization/fastify-security'
import { flowService } from '../flows/flow/flow.service'
import { flowVersionService } from '../flows/flow-version/flow-version.service'
import { denied } from './authority'
import { binding, DocError } from './binding'
import { native } from './native'

const body = z.object({
    step: z.string().min(1).max(128),
    slot: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    command: strict.WorkflowActivityCommand,
}).strict()
const agent = body.extend({ command: strict.WorkflowAgentCommand })
const sheet = body.omit({ command: true }).extend({ agent: z.string().min(1), target: strict.WorkflowSheet })
const doc = body.omit({ command: true }).extend({ query: z.string().uuid(), target: strict.WorkflowDoc })
const refusal = z.object({ code: z.enum(['conflict', 'invalid']), message: z.string() })
const data = '@activepieces/piece-veritly-data'
const refresh = body.omit({ command: true }).extend({ resource: native.resource })
const snapshot = body.omit({ command: true }).extend({ report: native.page })
const csv = body.omit({ command: true }).extend({ csv: native.csv })
const json = body.omit({ command: true }).extend({ json: native.json })
const email = body.omit({ command: true }).extend({ email: native.email })
const threshold = z.object({ step: z.string().min(1).max(128), testing: z.boolean(), query: strict.WorkflowQuery, above: z.boolean(), value: z.number().finite() }).strict()

export const activities: FastifyPluginAsyncZod = async (app) => {
    for (const entry of [
        { path: '/worker/csv-imports', piece: data, schema: csv },
        { path: '/worker/s3-csv-imports', piece: '@activepieces/piece-amazon-s3', schema: csv.extend({ csv: native.file }) },
    ]) app.post(entry.path, {
        bodyLimit: 12 * 1024 * 1024,
        config: { security: securityAccess.engine() }, schema: { body: entry.schema },
    }, async (request, reply) => {
        const ctx = await scope(request, request.body.step, 'import_csv', entry.piece)
        return native.create({ ...ctx, ...request.body, log: request.log }).then((client) => client.csv(request.body.csv)).catch((error: unknown) => {
            const failure = native.failure(error)
            return reply.status(failure.status).send({ code: failure.code, message: failure.message })
        })
    })
    app.post('/worker/json-imports', {
        attachValidation: true,
        config: { security: securityAccess.engine() }, schema: { body: json },
    }, async (request, reply) => {
        if (request.validationError) return reply.status(422).send({ code: 'invalid_input', message: 'Use a public HTTPS link without credentials. Check the table ID, list path and page parameter. Request up to 10 pages.' })
        const ctx = await scope(request, request.body.step, 'import_json', data)
        return native.create({ ...ctx, ...request.body, log: request.log }).then((client) => client.json(request.body.json)).catch((error: unknown) => {
            const failure = native.failure(error)
            return reply.status(failure.status).send({ code: failure.code, message: failure.message })
        })
    })
    app.post('/worker/refreshes', {
        config: { security: securityAccess.engine() }, schema: { body: refresh },
    }, async (request, reply) => {
        const ctx = await scope(request, request.body.step, 'refresh_data', data)
        return native.create({ ...ctx, ...request.body, log: request.log }).then((client) => client.refresh(request.body.resource)).catch((error: unknown) => {
            const failure = native.failure(error)
            return reply.status(failure.status).send({ code: failure.code, message: failure.message })
        })
    })
    app.post('/worker/report-exports', {
        config: { security: securityAccess.engine() }, schema: { body: snapshot },
    }, async (request, reply) => {
        const ctx = await scope(request, request.body.step, 'export_report', data)
        return native.create({ ...ctx, ...request.body, log: request.log }).then((client) => client.export(request.body.report)).catch((error: unknown) => {
            const failure = native.failure(error)
            return reply.status(failure.status).send({ code: failure.code, message: failure.message })
        })
    })
    app.post('/worker/emails', {
        bodyLimit: 13 * 1024 * 1024,
        config: { security: securityAccess.engine() }, schema: { body: email },
    }, async (request, reply) => {
        const ctx = await scope(request, request.body.step, 'email_report', data)
        return native.create({ ...ctx, ...request.body, log: request.log }).then((client) => client.email(request.body.email)).catch((error: unknown) => {
            const failure = native.failure(error)
            return reply.status(failure.status).send({ code: failure.code, message: failure.message })
        })
    })
    app.post('/worker/thresholds', {
        config: { security: securityAccess.engine() },
        schema: { body: threshold, response: { 200: strict.WorkflowThresholdReceipt } },
    }, async (request) => {
        return binding(request.log).threshold({ ...await scope(request, request.body.step, 'threshold', data, true), ...request.body })
    })
    app.post('/worker/activities', {
        config: { security: securityAccess.engine() },
        schema: { body, response: { 200: strict.WorkflowActivityReceipt } },
    }, async (request) => {
        return binding(request.log).activity({ ...await scope(request, request.body.step, 'query_model', data), ...request.body })
    })
    app.post('/worker/agents', {
        config: { security: securityAccess.engine() },
        schema: { body: agent, response: { 200: strict.WorkflowAgentStatus } },
    }, async (request) => {
        return binding(request.log).agent({ ...await scope(request, request.body.step, 'ai_agent', data), ...request.body })
    })
    app.post('/worker/sheets', {
        config: { security: securityAccess.engine() },
        schema: { body: sheet, response: { 200: strict.WorkflowSheetReceipt } },
    }, async (request) => {
        return binding(request.log).sheet({ ...await scope(request, request.body.step, 'write_summary', '@activepieces/piece-veritly-office'), ...request.body })
    })
    app.post('/worker/docs', {
        config: { security: securityAccess.engine() },
        schema: { body: doc, response: { 200: strict.WorkflowDocReceipt, 409: refusal, 422: refusal } },
    }, async (request, reply) => {
        const ctx = await scope(request, request.body.step, 'write_query_doc', '@activepieces/piece-veritly-office')
        return binding(request.log).doc({ ...ctx, ...request.body }).catch((error: unknown) => {
            if (!(error instanceof DocError)) throw error
            return reply.status(error.status).send({ code: error.status === 409 ? 'conflict' : 'invalid', message: error.message })
        })
    })
}

async function scope(request: FastifyRequest, name: string, action: string, piece: string, trigger = false) {
    const principal = Reflect.get(request, 'principal') as EnginePrincipal
    if (principal.scope.kind !== 'flow') return denied()
    const flow = await flowService(request.log).getOneOrThrow({ id: principal.scope.flowId, projectId: principal.projectId })
    const version = await flowVersionService(request.log).getOneOrThrow(principal.scope.flowVersionId)
    if (version.flowId !== flow.id) return denied()
    const step = flowStructureUtil.getStep(name, version.trigger)
    const valid = step?.type === FlowActionType.PIECE
        ? !trigger && step.settings.pieceName === piece && step.settings.actionName === action
        : step?.type === FlowTriggerType.PIECE && trigger && step.settings.pieceName === piece && step.settings.triggerName === action
    if (!valid) return denied()
    return {
        flow: flow.id, project: principal.projectId, version: version.id, claim: principal.claim,
        run: principal.scope.runId === undefined ? createHash('sha256').update(principal.id).digest('hex') : principal.scope.runId,
    }
}
