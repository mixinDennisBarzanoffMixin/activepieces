import { ActionContext, backwardCompatabilityContextUtils, ConstructToolParams, CreateWaitpointHook, CreateWaitpointParams, CreateWaitpointResult, EffectPolicy, IAction, InputPropertyMap, PieceAuthProperty, PiecePropertyMap, RespondHook, RespondHookParams, StaticPropsValue, StopHook, StopHookParams, TagsManager, WaitForWaitpointHook } from '@activepieces/pieces-framework'
import { AUTHENTICATION_PROPERTY_NAME, EngineGenericError, ExecutionType, FlowActionType, FlowRunStatus, GenericStepOutput, isNil, PausedFlowTimeoutError, PieceAction, RespondResponse, StepOutputStatus, tryParseFriendlyPieceError } from '@activepieces/shared'
import type { ToolSet } from 'ai'
import dayjs from 'dayjs'
import { continueIfFailureHandler, runWithExponentialBackoff } from '../helper/error-handling'
import { flowRunProgressReporter } from '../helper/flow-run-progress-reporter'
import { pieceLoader } from '../helper/piece-loader'
import { effectClient, EffectDecision, effectHash } from '../piece-context/effect'
import { createFileUploader } from '../piece-context/file-uploader'
import { createFlowsContext } from '../piece-context/flows'
import { createContextStore } from '../piece-context/store'
import { waitpointClient } from '../piece-context/waitpoint-client'
import { agentTools } from '../tools'
import { HookResponse, utils } from '../utils'
import { propsProcessor } from '../variables/props-processor'
import { workerSocket } from '../worker-socket'
import { ActionHandler, BaseExecutor } from './base-executor'
import { EngineConstants } from './context/engine-constants'

const AP_PAUSED_FLOW_TIMEOUT_DAYS = Number(process.env.AP_PAUSED_FLOW_TIMEOUT_DAYS)

export const pieceExecutor: BaseExecutor<PieceAction> = {
    async handle({
        action,
        executionState,
        constants,
    }) {
        if (executionState.isCompleted({ stepName: action.name })) {
            return executionState
        }
        const resultExecution = await runWithExponentialBackoff(executionState, action, constants, executeAction)
        return continueIfFailureHandler(resultExecution, action, constants)
    },
}

const executeAction: ActionHandler<PieceAction> = async ({ action, executionState, constants }) => {
    const stepStartTime = performance.now()
    const stepOutput = GenericStepOutput.create({
        input: {},
        type: FlowActionType.PIECE,
        status: StepOutputStatus.RUNNING,
    })

    const { data: executionStateResult, error: executionStateError } = await utils.tryCatchAndThrowOnEngineError((async () => {
        if (isNil(action.settings.actionName)) {
            throw new EngineGenericError('ActionNameNotSetError', 'Action name is not set')
        }

        const { pieceAction, piece } = await pieceLoader.getPieceAndActionOrThrow({
            pieceName: action.settings.pieceName,
            pieceVersion: action.settings.pieceVersion,
            actionName: action.settings.actionName,
            devPieces: constants.devPieces,
        })

        const { resolvedInput, censoredInput } = await constants.getPropsResolver(piece.getContextInfo?.().version).resolve<StaticPropsValue<PiecePropertyMap>>({
            unresolvedInput: action.settings.input,
            executionState,
        })

        stepOutput.input = pieceAction.redact ? {} : censoredInput

        const { processedInput, errors } = await propsProcessor.applyProcessorsAndValidators(resolvedInput, pieceAction.props, piece.auth, pieceAction.requireAuth, action.settings.propertySettings, constants)
        if (Object.keys(errors).length > 0) {
            throw new Error(JSON.stringify(errors, null, 2))
        }

        const inputHash = effectHash(processedInput)
        const path = executionState.currentPath.path
        const effect = await effectClient.attempt({
            apiUrl: constants.internalApiUrl,
            token: constants.engineToken,
            runId: constants.flowRunId,
            step: action.name,
            path,
            policy: pieceAction.effect,
            inputHash,
        })
        if (effect.kind === 'unknown') {
            throw new EngineGenericError('EffectOutcomeUnknown', `External effect outcome is unknown for operation ${effect.operationId}`)
        }
        if (effect.kind === 'completed') {
            const succeeded = stepOutput
                .setOutput(effect.output)
                .setStatus(StepOutputStatus.SUCCEEDED)
                .setDuration(performance.now() - stepStartTime)
            return (await executionState.upsertStep(action.name, succeeded))
                .incrementStepsExecuted()
                .setVerdict({ status: FlowRunStatus.RUNNING })
        }
        const operationId = effect.kind === 'untracked'
            ? `untracked_${effectHash({ runId: constants.flowRunId, step: action.name, path })}`
            : effect.operationId


        const params: {
            hookResponse: HookResponse
        } = {
            hookResponse: {
                type: 'none',
                tags: [],
            },
        }
        const outputContext = flowRunProgressReporter.createOutputContext({
            engineConstants: constants,
            flowExecutorContext: executionState,
            stepName: action.name,
            stepOutput,
        })

        const isPaused = executionState.isPaused({ stepName: action.name })
        if (!isPaused) {
            await flowRunProgressReporter.sendUpdate({
                engineConstants: constants,
                flowExecutorContext: await executionState.upsertStep(action.name, stepOutput),
                stepNameToUpdate: action.name,
            })
        }
        const context: ActionContext<PieceAuthProperty, InputPropertyMap> = {
            executionType: isPaused ? ExecutionType.RESUME : ExecutionType.BEGIN,
            resumePayload: constants.resumePayload!,
            store: createContextStore({
                apiUrl: constants.internalApiUrl,
                prefix: '',
                flowId: constants.flowId,
                engineToken: constants.engineToken,
            }),
            output: {
                update: async (params) => {
                    stepOutput.output = params.data
                    await outputContext.update(params)
                },
            },
            flows: createFlowsContext({
                engineToken: constants.engineToken,
                internalApiUrl: constants.internalApiUrl,
                flowId: constants.flowId,
                flowVersionId: constants.flowVersionId,
            }),
            step: {
                name: action.name,
            },
            auth: processedInput[AUTHENTICATION_PROPERTY_NAME],
            files: createFileUploader({
                apiUrl: constants.internalApiUrl,
                engineToken: constants.engineToken,
            }),
            server: {
                token: constants.engineToken,
                apiUrl: constants.internalApiUrl,
                publicUrl: constants.publicApiUrl,
            },
            agent: {
                tools: async (params: ConstructToolParams): Promise<ToolSet> => agentTools.tools({
                    engineConstants: constants,
                    tools: params.tools,
                    model: params.model,
                }),
            },
            propsValue: processedInput,
            tags: createTagsManager(params),
            connections: utils.createConnectionManager({
                apiUrl: constants.internalApiUrl,
                projectId: constants.projectId,
                engineToken: constants.engineToken,
                target: 'actions',
                hookResponse: params.hookResponse,
                contextVersion: piece.getContextInfo?.().version,
            }),
            run: {
                id: constants.flowRunId,
                operationId,
                slot: effectHash({ step: action.name, path }),
                stop: createStopHook(params),
                respond: createRespondHook(params),
                createWaitpoint: createWaitpointHook({ constants, stepName: action.name, hookParams: params }),
                waitForWaitpoint: createWaitForWaitpointHook({ hookParams: params }),
            },
            project: {
                id: constants.projectId,
                externalId: constants.externalProjectId,
            },
        }
        const backwardCompatibleContext = backwardCompatabilityContextUtils.makeActionContextBackwardCompatible({
            contextVersion: piece.getContextInfo?.().version,
            context,
        })
        const testSingleStepMode = !isNil(constants.stepNameToTest)
        const runMethodToExecute = (testSingleStepMode && !isNil(pieceAction.test)) ? pieceAction.test : pieceAction.run
        const output = await dispatch({
            action: pieceAction,
            context: backwardCompatibleContext,
            effect,
            constants,
            step: action.name,
            path,
            run: runMethodToExecute,
        })
        if (effect.kind !== 'untracked') {
            await effectClient.complete({
                apiUrl: constants.internalApiUrl,
                token: constants.engineToken,
                runId: constants.flowRunId,
                step: action.name,
                path,
                policy: policy(pieceAction.effect),
                operationId,
                inputHash,
                output: output === undefined ? null : output,
            })
        }
        const newExecutionContext = executionState.addTags(params.hookResponse.tags)

        const webhookResponse = getResponse(params.hookResponse)
        const isSamePiece = constants.triggerPieceName === action.settings.pieceName
        if (!isNil(webhookResponse) && !isNil(constants.workerHandlerId) && !isNil(constants.httpRequestId) && isSamePiece) {
            await workerSocket.getWorkerClient().sendFlowResponse({
                workerHandlerId: constants.workerHandlerId,
                httpRequestId: constants.httpRequestId,
                runResponse: {
                    status: webhookResponse.status ?? 200,
                    body: webhookResponse.body ?? {},
                    headers: webhookResponse.headers ?? {},
                },
            })
        }

        const stepEndTime = performance.now()
        if (params.hookResponse.type === 'stopped') {
            if (isNil(params.hookResponse.response)) {
                throw new EngineGenericError('StopResponseNotSetError', 'Stop response is not set')
            }
            const succeeded = stepOutput.setOutput(output).setStatus(StepOutputStatus.SUCCEEDED).setDuration(stepEndTime - stepStartTime)
            return (await newExecutionContext.upsertStep(action.name, succeeded)).incrementStepsExecuted().setVerdict({
                status: FlowRunStatus.SUCCEEDED,
                stopResponse: (params.hookResponse.response as StopHookParams).response,
            })
        }
        if (params.hookResponse.type === 'paused') {
            const paused = stepOutput.setOutput(output).setStatus(StepOutputStatus.PAUSED).setDuration(stepEndTime - stepStartTime)
            return (await newExecutionContext.upsertStep(action.name, paused))
                .incrementStepsExecuted()
                .setVerdict({ status: FlowRunStatus.PAUSED })
        }
        const succeeded = stepOutput.setOutput(output).setStatus(StepOutputStatus.SUCCEEDED).setDuration(stepEndTime - stepStartTime)
        return (await newExecutionContext.upsertStep(action.name, succeeded)).incrementStepsExecuted().setVerdict({ status: FlowRunStatus.RUNNING })

    }))

    if (executionStateError) {
        const error = utils.formatError(executionStateError)
        const failedStepOutput = stepOutput
            .setStatus(StepOutputStatus.FAILED)
            .setErrorMessage(error)
            .setDuration(performance.now() - stepStartTime)

        return (await executionState
            .upsertStep(action.name, failedStepOutput))
            .setVerdict({
                status: FlowRunStatus.FAILED, failedStep: {
                    name: action.name,
                    displayName: action.displayName,
                    message: error,
                    http: tryParseFriendlyPieceError(error)?.status,
                    code: reason(error),
                },
            })
    }

    return executionStateResult
}

function reason(error: string) {
    const code = tryParseFriendlyPieceError(error)?.code
    return typeof code === 'string' && /^[a-z][a-z0-9_]{0,47}$/.test(code) ? code : undefined
}

async function reconcile(input: ReconcileInput) {
    if (input.action.effect !== 'reconcilable' || !input.action.reconcile) {
        throw new EngineGenericError('EffectReconcileError', 'Reconcilable action has no reconciliation handler')
    }
    const result = await input.action.reconcile(input.context)
    if (result.status === 'complete') return result.output
    if (result.status === 'absent') return input.action.run(input.context)
    if (result.status === 'pending') {
        throw new EngineGenericError('EffectReconcilePending', `External effect ${input.effect.operationId} is still pending`)
    }
    await effectClient.unknown({
        apiUrl: input.constants.internalApiUrl,
        token: input.constants.engineToken,
        runId: input.constants.flowRunId,
        step: input.step,
        path: input.path,
        operationId: input.effect.operationId,
    })
    throw new EngineGenericError('EffectOutcomeUnknown', `External effect outcome is unknown for operation ${input.effect.operationId}`)
}

async function dispatch(input: DispatchInput) {
    try {
        if (input.effect.kind === 'reconcile') return await reconcile(input as ReconcileInput)
        return await input.run(input.context)
    }
    catch (error) {
        if (input.effect.kind === 'dispatch' && input.action.effect === 'non_idempotent') {
            await effectClient.unknown({
                apiUrl: input.constants.internalApiUrl,
                token: input.constants.engineToken,
                runId: input.constants.flowRunId,
                step: input.step,
                path: input.path,
                operationId: input.effect.operationId,
            })
        }
        throw error
    }
}

function policy(input: EffectPolicy | undefined): EffectPolicy {
    if (!input) throw new EngineGenericError('EffectPolicyError', 'Tracked action has no effect policy')
    return input
}

type ReconcileInput = {
    action: IAction<PieceAuthProperty, InputPropertyMap>
    context: ActionContext<PieceAuthProperty, InputPropertyMap>
    effect: Extract<EffectDecision, { kind: 'reconcile' }>
    constants: EngineConstants
    step: string
    path: readonly [string, number][]
}

type DispatchInput = Omit<ReconcileInput, 'effect'> & {
    effect: Exclude<EffectDecision, { kind: 'completed' | 'unknown' }>
    run: IAction<PieceAuthProperty, InputPropertyMap>['run']
}

function getResponse(hookResponse: HookResponse): RespondResponse | undefined {
    switch (hookResponse.type) {
        case 'stopped':
        case 'respond':
            return hookResponse.response.response
        case 'paused':
            return hookResponse.responseToSend
        case 'none':
            return undefined
    }
}

const createTagsManager = (hkParams: createTagsManagerParams): TagsManager => {
    return {
        add: async (params: addTagsParams): Promise<void> => {
            hkParams.hookResponse.tags.push(params.name)
        },

    }
}

type addTagsParams = {
    name: string
}

type createTagsManagerParams = {
    hookResponse: HookResponse
}


function createStopHook(params: CreateStopHookParams): StopHook {
    return (req?: StopHookParams) => {
        params.hookResponse = {
            ...params.hookResponse,
            type: 'stopped',
            response: req ?? { response: {} },
        }
    }
}
type CreateStopHookParams = {
    hookResponse: HookResponse
}

function createRespondHook(params: CreateRespondHookParams): RespondHook {
    return (req?: RespondHookParams) => {
        params.hookResponse = {
            ...params.hookResponse,
            type: 'respond',
            response: req ?? { response: {} },
        }
    }
}

type CreateRespondHookParams = {
    hookResponse: HookResponse
}

function createWaitpointHook({ constants, stepName, hookParams }: { constants: EngineConstants, stepName: string, hookParams: { hookResponse: HookResponse } }): CreateWaitpointHook {
    return async (req: CreateWaitpointParams): Promise<CreateWaitpointResult> => {
        assertDelayWithinTimeout(req.resumeDateTime)
        if (!isNil(req.responseToSend)) {
            hookParams.hookResponse = { ...hookParams.hookResponse, responseToSend: req.responseToSend }
        }
        const result = await waitpointClient.create({
            apiUrl: constants.internalApiUrl,
            engineToken: constants.engineToken,
            flowRunId: constants.flowRunId,
            projectId: constants.projectId,
            stepName,
            type: req.type,
            version: req.version ?? 'V1',
            resumeDateTime: req.resumeDateTime,
            responseToSend: req.responseToSend,
            workerHandlerId: constants.workerHandlerId ?? undefined,
            httpRequestId: constants.httpRequestId ?? undefined,
        })
        return {
            ...result,
            buildResumeUrl: (params: { queryParams: Record<string, string>, sync?: boolean }): string => {
                const url = new URL(`${result.resumeUrl}${params.sync ? '/sync' : ''}`)
                url.search = new URLSearchParams(params.queryParams).toString()
                return url.toString()
            },
        }
    }
}

function createWaitForWaitpointHook({ hookParams }: { hookParams: { hookResponse: HookResponse } }): WaitForWaitpointHook {
    return (_waitpointId: string) => {
        hookParams.hookResponse = {
            ...hookParams.hookResponse,
            type: 'paused',
        }
    }
}

function assertDelayWithinTimeout(resumeDateTime?: string): void {
    if (isNil(resumeDateTime)) {
        return
    }
    const diffInDays = dayjs(resumeDateTime).diff(dayjs(), 'days')
    if (diffInDays > AP_PAUSED_FLOW_TIMEOUT_DAYS) {
        throw new PausedFlowTimeoutError(undefined, AP_PAUSED_FLOW_TIMEOUT_DAYS)
    }
}
