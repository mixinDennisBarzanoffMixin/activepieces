import { isFlowRunStateTerminal, UploadRunLogsRequest } from '@activepieces/shared'

export const testResult = {
    response(input: UploadRunLogsRequest) {
        if (input.stepResponse) return input.stepResponse
        if (
            !input.stepNameToTest ||
            !isFlowRunStateTerminal({
                status: input.status,
                ignoreInternalError: false,
            })
        )
            return undefined
        return {
            runId: input.runId,
            success: false,
            input: undefined,
            output: undefined,
            standardOutput: '',
            standardError: 'The step could not finish. Test it again. If it keeps failing, contact your administrator.',
        }
    },
}
