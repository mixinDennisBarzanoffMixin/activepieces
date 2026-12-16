import fs from 'node:fs/promises'
import path from 'node:path'
import { fileSystemUtils } from '@activepieces/server-utils'
import { FlowVersionState, SourceCode } from '@activepieces/shared'
import { Logger } from 'pino'

// Customer code compiled by esbuild runs as the worker's user next to its secrets, with no import
// restriction and no sandbox. Until a code step has a sandbox it is never compiled or run, whatever
// the image holds: the step fails with this message instead.
export const CODE_STEPS_UNAVAILABLE = 'Code steps are not available yet.'

const REFUSAL = `exports.code = async () => {\n  throw new Error(${JSON.stringify(CODE_STEPS_UNAVAILABLE)});\n};\n`

export const codeBuilder = (log: Logger) => ({
    getCodesFolder({
        codesFolderPath,
        flowVersionId,
    }: {
        codesFolderPath: string
        flowVersionId: string
    }): string {
        return path.join(codesFolderPath, flowVersionId)
    },

    async processCodeStep({
        artifact,
        codesFolderPath,
    }: ProcessCodeStepParams): Promise<void> {
        const codePath = path.join(codesFolderPath, artifact.flowVersionId, artifact.name)
        log.warn({ codePath }, 'Code steps are not available; writing a refusal in place of the build')
        await fileSystemUtils.threadSafeMkdir(codePath)
        await fs.writeFile(path.join(codePath, 'index.js'), REFUSAL, 'utf8')
    },
})

type ProcessCodeStepParams = {
    artifact: CodeArtifact
    codesFolderPath: string
}

export type CodeArtifact = {
    name: string
    sourceCode: SourceCode
    flowVersionId: string
    flowVersionState: FlowVersionState
}
