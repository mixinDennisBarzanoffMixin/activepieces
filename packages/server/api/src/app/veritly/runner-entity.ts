import { EntitySchema } from 'typeorm'

export const RunnerEntity = new EntitySchema<RunnerRow>({
    name: 'veritly_run_runner',
    columns: {
        runId: { type: String, length: 21, primary: true },
        person: { type: String, primary: true },
        projectId: { type: String, length: 21 },
        flowId: { type: String, length: 21 },
        created: { type: 'timestamp with time zone', createDate: true },
    },
    indices: [{ name: 'idx_run_runner_flow', columns: ['flowId'] }],
})

export type RunnerRow = {
    runId: string
    person: string
    projectId: string
    flowId: string
    created: string
}
