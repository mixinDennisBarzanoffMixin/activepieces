import { ActivepiecesError, AppConnectionScope, AppConnectionStatus, ErrorCode, flowStructureUtil, FlowVersion } from '@activepieces/shared'
import { ArrayContains, In } from 'typeorm'
import { AppConnectionEntity } from '../app-connection/app-connection.entity'
import { repoFactory } from '../core/db/repo-factory'

const repo = repoFactory(AppConnectionEntity)

export const connections = {
    async assert(input: { version: FlowVersion, project: string, platform: string, person: string }) {
        const dynamic = flowStructureUtil.getAllSteps(input.version.trigger).some((step) => {
            const auth = step.settings.input?.auth
            return typeof auth === 'string' && auth.includes('connections') && !/^\{\{connections\['[^']+'(?:\s*,\s*'[^']+')*\]\}\}$/.test(auth)
        })
        if (dynamic) throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message: 'Select a saved connection directly before saving this flow. Dynamic connection references cannot be authorized.' } })
        return check({ ...input, ids: flowStructureUtil.extractConnectionIds(input.version) })
    },
    use: check,
}

async function check(input: { ids: string[], project: string, platform: string, person: string }) {
    if (!input.ids.length) return
    const rows = await repo().findBy({ platformId: input.platform, projectIds: ArrayContains([input.project]), externalId: In(input.ids) })
    const blocked = input.ids.find((id) => !rows.some((row) => row.externalId === id && row.status === AppConnectionStatus.ACTIVE && (row.ownerId === input.person || row.scope === AppConnectionScope.PLATFORM)))
    if (blocked === undefined) return
    const row = rows.find((row) => row.externalId === blocked)
    throw new ActivepiecesError({ code: ErrorCode.FLOW_OPERATION_INVALID, params: { message: `You cannot use connection "${row ? row.displayName : blocked}". Select one of your connections or an explicitly shared connection before saving or running this flow.` } })
}
