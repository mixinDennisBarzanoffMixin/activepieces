import { FlowTriggerType } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { describe, expect, it, vi } from 'vitest'

const source = vi.hoisted(() => ({ id: 'source', flowVersionId: 'version', pieceName: '@activepieces/piece-broken' }))
const repo = vi.hoisted(() => ({ findOneBy: vi.fn(async () => source), softDelete: vi.fn() }))
const removeRepeatingJob = vi.hoisted(() => vi.fn())
const deleteListeners = vi.hoisted(() => vi.fn())
const sideEffect = vi.hoisted(() => vi.fn())

vi.mock('../../../../src/app/core/db/repo-factory', () => ({ repoFactory: () => () => repo }))
vi.mock('../../../../src/app/flows/flow-version/flow-version.service', () => ({
    flowVersionService: () => ({
        getOneOrThrow: async () => ({
            trigger: {
                type: FlowTriggerType.PIECE,
                settings: { pieceName: source.pieceName, pieceVersion: '1.0.0', triggerName: 'every_day' },
            },
        }),
    }),
}))
// A piece that failed to load has no metadata.
vi.mock('../../../../src/app/pieces/metadata/piece-metadata-service', () => ({ pieceMetadataService: () => ({ get: async () => undefined }) }))
vi.mock('../../../../src/app/project/project-service', () => ({ projectService: () => ({ getPlatformId: async () => 'platform' }) }))
vi.mock('../../../../src/app/workers/job-queue/job-queue', () => ({ jobQueue: () => ({ removeRepeatingJob }) }))
vi.mock('../../../../src/app/trigger/app-event-routing/app-event-routing.service', () => ({ appEventRoutingService: { deleteListeners } }))
vi.mock('../../../../src/app/trigger/trigger-source/flow-trigger-side-effect', () => ({ flowTriggerSideEffect: () => ({ disable: sideEffect }) }))
vi.mock('../../../../src/app/template/template-telemetry/template-telemetry.service', () => ({ templateTelemetryService: () => ({}) }))

describe('switching off a flow whose trigger piece failed to load', () => {
    it('drops its schedule and event listeners without running a hook of the piece', async () => {
        const { triggerSourceService } = await import('../../../../src/app/trigger/trigger-source/trigger-source-service')

        await triggerSourceService({ info: vi.fn() } as unknown as FastifyBaseLogger).disable({
            projectId: 'project',
            flowId: 'flow',
            simulate: false,
            ignoreError: false,
        })

        expect(removeRepeatingJob).toHaveBeenCalledWith({ flowVersionId: 'version' })
        expect(deleteListeners).toHaveBeenCalledWith({ projectId: 'project', flowId: 'flow' })
        expect(repo.softDelete).toHaveBeenCalledWith({ id: 'source', projectId: 'project' })
        expect(sideEffect).not.toHaveBeenCalled()
    })
})
