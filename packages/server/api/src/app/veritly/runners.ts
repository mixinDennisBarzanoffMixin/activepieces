import { FlowRun } from '@activepieces/shared'
import { In } from 'typeorm'
import { repoFactory } from '../core/db/repo-factory'
import { RunnerEntity, RunnerRow } from './runner-entity'

const repo = repoFactory(RunnerEntity)

export const runners = {
    // A resumed run is dispatched again, possibly under a newer runner: keep each identity once.
    async record(input: Omit<RunnerRow, 'created'>): Promise<void> {
        await repo().createQueryBuilder().insert().values(input).orIgnore().execute()
    },
    async attach<T extends FlowRun>(project: string, runs: T[]): Promise<T[]> {
        if (!runs.length) return runs
        const rows = await repo().find({ where: { projectId: project, runId: In(runs.map((run) => run.id)) }, order: { created: 'ASC' } })
        return runs.map((run) => ({ ...run, runners: rows.filter((row) => row.runId === run.id).map((row) => row.person) }))
    },
}
