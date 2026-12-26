import { describe, expect, it, vi } from 'vitest'
import {
    EngineResponseStatus,
    FlowActionType,
    FlowTriggerType,
    TriggerHookType,
} from '@activepieces/shared'
import type { ExecuteTriggerHookJobData } from '@activepieces/shared'

const step = (name: string, type: string, pieceName: string) => ({
    name,
    type,
    settings: { pieceName, pieceVersion: '1.0.0' },
})

vi.mock('../../../../src/lib/cache/flow/flow-cache', () => ({
    flowCache: () => ({
        getVersion: async () => ({
            id: 'fv-1',
            trigger: {
                ...step('trigger', FlowTriggerType.PIECE, '@activepieces/piece-schedule'),
                nextAction: step('step_1', FlowActionType.PIECE, '@activepieces/piece-delay'),
            },
        }),
    }),
}))

vi.mock('../../../../src/lib/cache/pieces/piece-cache', async (original) => ({
    ...await original<typeof import('../../../../src/lib/cache/pieces/piece-cache')>(),
    pieceCache: () => ({
        getPiece: async ({ pieceName }: { pieceName: string }) => {
            if (pieceName === '@activepieces/piece-delay') throw new Error('PIECE_LOAD_FAILED')
            return { pieceName }
        },
    }),
}))

vi.mock('../../../../src/lib/cache/provisioner', () => ({
    provisioner: () => ({ provision: async () => undefined }),
}))

vi.mock('../../../../src/lib/config/worker-settings', () => ({
    workerSettings: { getSettings: () => ({ TRIGGER_HOOKS_TIMEOUT_SECONDS: 60 }) },
}))

import { executeTriggerHookJob } from '../../../../src/lib/execute/jobs/execute-trigger-hook'
import type { JobContext } from '../../../../src/lib/execute/types'

const context = {
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    publicApiUrl: 'http://api/',
    sandboxManager: {
        acquire: () => ({
            start: async () => undefined,
            execute: async () => ({ status: EngineResponseStatus.OK }),
        }),
        release: async () => undefined,
        invalidate: async () => undefined,
    },
} as unknown as JobContext

const job = (hookType: TriggerHookType) => ({ hookType, flowVersionId: 'fv-1', flowId: 'flow-1', test: false }) as ExecuteTriggerHookJobData

describe('trigger hook of a flow whose action piece cannot load', () => {
    it('still switches the flow off, and does not switch it on', async () => {
        const off = await executeTriggerHookJob.execute(context, job(TriggerHookType.ON_DISABLE))

        expect(off.status).toBe(EngineResponseStatus.OK)
        await expect(executeTriggerHookJob.execute(context, job(TriggerHookType.ON_ENABLE))).rejects.toThrow('PIECE_LOAD_FAILED')
    })
})
