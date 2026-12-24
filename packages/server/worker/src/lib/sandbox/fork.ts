import { ApEnvironment } from '@activepieces/shared'
import { fork } from 'child_process'
import { SandboxProcessMaker } from './types'

export function simpleProcess(enginePath: string, codeDirectory: string): SandboxProcessMaker {
    const port = process.env['AP_ENVIRONMENT'] === ApEnvironment.DEVELOPMENT ? process.env['AP_ENGINE_INSPECTOR_PORT'] : undefined
    return {
        create: async (params) => {
            return fork(enginePath, [], {
                execArgv: [
                    // IMPORTANT DO NOT REMOVE THIS ARGUMENT: https://github.com/laverdet/isolated-vm/issues/424
                    '--no-node-snapshot',
                    '--expose-gc',
                    ...(port ? [`--inspect-port=127.0.0.1:${port}`] : []),
                    `--max-old-space-size=${params.resourceLimits.memoryLimitMb}`,
                ],
                env: {
                    ...params.env,
                    AP_BASE_CODE_DIRECTORY: codeDirectory,
                    SANDBOX_ID: params.sandboxId,
                },
            })
        },
    }
}
