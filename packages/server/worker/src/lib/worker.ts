import { createServer, ServerResponse } from 'http'
import os from 'os'
import { apVersionUtil, systemUsage } from '@activepieces/server-utils'
import {
    ActivepiecesError,
    ConsumeJobRequest,
    createRpcClient,
    EngineResponseStatus,
    ExecutionMode,
    isNil,
    JobData,
    tryCatch,
    WebsocketServerEvent,
    WorkerJobType,
    WorkerMachineHealthcheckRequest,
    WorkerProps,
    WorkerSettingsResponse,
    WorkerToApiContract,
} from '@activepieces/shared'
import { trace } from '@opentelemetry/api'
import { nanoid } from 'nanoid'
import { io, Socket } from 'socket.io-client'
import { pieceInstaller } from './cache/pieces/piece-installer'
import { getApiUrl, system, WorkerSystemProp } from './config/configs'
import { logger } from './config/logger'
import { workerSettings } from './config/worker-settings'
import { EgressStack, startEgressStack } from './egress/lifecycle'
import { getHandler } from './execute/job-registry'
import { createSandboxManager, SandboxManager } from './execute/sandbox-manager'
import { JobContext, JobResult, JobResultKind } from './execute/types'


const tracer = trace.getTracer('worker')

const AP_VERSION = apVersionUtil.getCurrentRelease()

const VERSION_MISMATCH_POLL_PAUSE_MS = 10_000

let socket: Socket | null = null
let polling = false
let connectionGeneration = 0

const workerId = `worker-${nanoid()}`

const workerHostname = os.hostname()

let healthServerInstance: ReturnType<typeof createServer> | null = null

let egressStack: EgressStack | null = null

let sandboxManagers: SandboxManager[] = []

export const worker = {
    async start({ apiUrl, socketUrl, workerToken, withHealthServer = false }: WorkerStartParams): Promise<void> {
        const workerGroupId = system.get(WorkerSystemProp.WORKER_GROUP_ID)
        socket = io(socketUrl.url, {
            auth: { token: workerToken, workerId, workerGroupId },
            path: socketUrl.path,
            transports: ['websocket'],
            reconnection: true,
        })

        const apiClient = createRpcClient<WorkerToApiContract>(socket, 60_000)

        socket.on('connect', async () => {
            logger.info('Connected to API server via Socket.IO')
            await fetchAndStoreSettings(socket!)
            if (!egressStack) {
                const { data, error } = await tryCatch(() => startEgressStack({ log: logger, apiUrl }))
                if (error) {
                    // Kill switch: if SSRF hardening can't be applied, refuse to accept any job.
                    // Running without egress protection in a configured-hardened worker is
                    // more dangerous than crash-looping — the orchestrator will restart us.
                    logger.fatal({ err: error }, 'Egress stack failed to start; aborting worker to avoid running unprotected')
                    process.exit(1)
                }
                egressStack = data
            }
            void warmupPiecesOnStartup(apiClient)
            void startPollingWorkers(apiClient).catch((err) => {
                logger.error({ error: err }, 'Polling workers crashed unexpectedly')
            })
        })

        socket.on('disconnect', (reason) => {
            connectionGeneration++
            polling = false
            logger.warn({ reason }, 'Disconnected from API server')
            if (reason === 'io server disconnect') {
                socket?.connect()
            }
        })

        socket.on('connect_error', (error) => {
            logger.error({ error: error.message }, 'Socket.IO connection error')
        })

        if (withHealthServer) {
            healthServerInstance = startHealthServer()
        }
        logger.info({ apiUrl, socketUrl }, 'Worker started, polling for jobs...')
    },

    async stop(): Promise<void> {
        polling = false
        await Promise.all(sandboxManagers.map((sm) => sm.shutdown(logger)))
        sandboxManagers = []
        socket?.disconnect()
        socket = null
        healthServerInstance?.close()
        healthServerInstance = null
        if (egressStack) {
            await egressStack.shutdown()
            egressStack = null
        }
        logger.info('Worker stopped')
    },
}

async function startPollingWorkers(apiClient: WorkerToApiContract): Promise<void> {
    if (polling) return
    polling = true

    const generation = connectionGeneration

    if (sandboxManagers.length > 0) {
        logger.info({ count: sandboxManagers.length }, 'Shutting down old sandbox managers before creating new ones')
        await Promise.all(sandboxManagers.map((sm) => sm.shutdown(logger)))
        sandboxManagers = []
    }

    const rawConcurrency = Number(system.get(WorkerSystemProp.WORKER_CONCURRENCY) ?? '1')
    const concurrency = Number.isInteger(rawConcurrency) && rawConcurrency > 0 ? rawConcurrency : 1
    if (!Number.isInteger(rawConcurrency) || rawConcurrency < 1) {
        logger.warn({ rawConcurrency }, 'Invalid AP_WORKER_CONCURRENCY value, falling back to 1')
    }
    const proxyPort = egressStack?.proxyPort ?? null
    sandboxManagers = Array.from({ length: concurrency }, (_, i) => createSandboxManager({ boxId: i + 1, proxyPort }))

    logger.info({ concurrency }, 'Starting polling workers')

    const workers = sandboxManagers.map((sbManager, index) =>
        pollAndExecute(apiClient, sbManager, index, generation),
    )
    await Promise.all(workers)
}

async function pollAndExecute(apiClient: WorkerToApiContract, sbManager: SandboxManager, workerIndex: number, generation: number): Promise<void> {
    const workerLog = logger.child({ workerIndex })
    workerLog.info('Polling worker started')

    while (polling && connectionGeneration === generation) {
        const appVersion = workerSettings.getSettings().APP_VERSION
        if (appVersion !== AP_VERSION) {
            workerLog.warn({ appVersion, workerVersion: AP_VERSION }, 'Connected app version mismatch — pausing polling until reconnect to a compatible app')
            await sleep(VERSION_MISMATCH_POLL_PAUSE_MS)
            continue
        }

        const { data: machineInfo, error: machineError } = await tryCatch(buildMachineInfo)
        if (machineError) {
            workerLog.error({ error: machineError }, 'Failed to build machine info')
            await sleep(20000)
            continue
        }

        const { data: job, error: pollError } = await tryCatch(() => apiClient.poll(machineInfo))
        if (pollError) {
            workerLog.error({ error: pollError }, 'Poll failed')
            await sleep(25000)
            continue
        }

        if (!job) {
            workerLog.debug('Poll returned null, re-polling')
            continue
        }

        workerLog.debug({ jobId: job.jobId, jobType: job.jobData.jobType }, 'Job received from poll')

        const parsed = JobData.safeParse(job.jobData)
        let active = true
        const lockExtensionInterval = setInterval(() => {
            void tryCatch(() => apiClient.extendLock({ jobId: job.jobId, token: job.token, queueName: job.queueName })).then(({ error }) => {
                if (error && active) {
                    workerLog.warn({ error, jobId: job.jobId }, 'Failed to extend lock')
                    void sbManager.invalidate(workerLog).catch((err) => workerLog.error({ err }, 'Failed to stop sandbox after losing its job lock'))
                }
            })
        }, parsed.success && parsed.data.jobType === WorkerJobType.EXECUTE_FLOW && parsed.data.stepNameToTest ? 1000 : 30_000)

        const { data: result, error: execError } = await tryCatch(() =>
            executeJob(apiClient, job, sbManager),
        )
        active = false
        clearInterval(lockExtensionInterval)

        const { error: completeError } = await tryCatch(() =>
            apiClient.completeJob({
                jobId: job.jobId,
                token: job.token,
                queueName: job.queueName,
                status: execError
                    ? EngineResponseStatus.INTERNAL_ERROR
                    : result.status,
                errorMessage: buildErrorMessage(execError ?? undefined, result ?? undefined),
                logs: extractLogs(execError ?? undefined, result ?? undefined),
                response: result?.kind === JobResultKind.SYNCHRONOUS ? result.response : undefined,
            }),
        )

        if (completeError) {
            workerLog.error({ error: completeError, jobId: job.jobId }, 'Failed to complete job')
        }
    }
}

async function executeJob(apiClient: WorkerToApiContract, job: ConsumeJobRequest, sbManager: SandboxManager): Promise<JobResult> {
    const rawData = job.jobData
    const jobData = JobData.parse(rawData)
    return tracer.startActiveSpan('worker.executeJob', {
        attributes: {
            'worker.jobId': job.jobId,
            'worker.jobType': jobData.jobType,
        },
    }, async (span) => {
        const log = logger.child({ jobId: job.jobId, jobType: jobData.jobType })
        const apiUrl = getApiUrl()
        const { PUBLIC_URL: publicUrl } = await workerSettings.waitForSettings()
        log.debug({ apiUrl, publicUrl }, 'Worker settings resolved')
        const ctx: JobContext = {
            apiClient,
            sandboxManager: sbManager,
            jobId: job.jobId,
            claim: job.token,
            engineToken: job.engineToken,
            internalApiUrl: apiUrl,
            publicApiUrl: ensurePublicApiUrl(publicUrl),
            log,
        }
        try {
            const handler = getHandler(jobData.jobType)
            log.debug({ handlerType: handler.jobType }, 'Executing job with handler')
            const { data: result, error } = await tryCatch(() => handler.execute(ctx, jobData))
            if (error) {
                log.error({ err: error }, 'Job execution failed')
                span.recordException(error)
                throw error
            }
            log.debug('Job completed')
            return result
        }
        finally {
            span.end()
        }
    })
}

export function ensurePublicApiUrl(publicUrl: string): string {
    if (publicUrl.endsWith('/api/')) return publicUrl
    if (publicUrl.endsWith('/api')) return publicUrl + '/'
    if (publicUrl.endsWith('/')) return publicUrl + 'api/'
    return publicUrl + '/api/'
}

async function fetchAndStoreSettings(sock: Socket): Promise<void> {
    const { data: request, error } = await tryCatch(buildMachineInfo)
    if (error) {
        logger.error({ error }, 'Failed to build machine info for settings fetch')
        return
    }
    return new Promise<void>((resolve) => {
        sock.emit(WebsocketServerEvent.FETCH_WORKER_SETTINGS, request, (response: WorkerSettingsResponse) => {
            const localExecutionMode = system.get(WorkerSystemProp.EXECUTION_MODE)
            if (!isNil(localExecutionMode)) {
                response.EXECUTION_MODE = localExecutionMode
            }
            const workerGroupId = system.get(WorkerSystemProp.WORKER_GROUP_ID)
            if (!isNil(workerGroupId)) {
                const processSandboxedModes = [ExecutionMode.SANDBOX_PROCESS, ExecutionMode.SANDBOX_CODE_AND_PROCESS]
                if (!processSandboxedModes.includes(response.EXECUTION_MODE as ExecutionMode)) {
                    throw new Error(`Worker group "${workerGroupId}" requires AP_EXECUTION_MODE to be one of: ${processSandboxedModes.join(', ')}. Got: ${response.EXECUTION_MODE}`)
                }
                const reuseSandbox = system.get(WorkerSystemProp.REUSE_SANDBOX)
                if (isNil(reuseSandbox)) {
                    throw new Error(`Worker group "${workerGroupId}" requires AP_REUSE_SANDBOX to be set (true or false)`)
                }
            }
            workerSettings.set(response)
            logger.info({ environment: response.ENVIRONMENT, executionMode: response.EXECUTION_MODE }, 'Worker settings loaded')
            resolve()
        })
    })
}

function getWorkerProps(): WorkerProps {
    try {
        const settings = workerSettings.getSettings()
        return {
            EXECUTION_MODE: settings.EXECUTION_MODE,
            WORKER_CONCURRENCY: system.get(WorkerSystemProp.WORKER_CONCURRENCY)!,
            SANDBOX_MEMORY_LIMIT: settings.SANDBOX_MEMORY_LIMIT,
            REUSE_SANDBOX: system.get(WorkerSystemProp.REUSE_SANDBOX) ?? 'false',
            version: AP_VERSION,
        }
    }
    catch {
        return {}
    }
}

async function buildMachineInfo(): Promise<WorkerMachineHealthcheckRequest> {
    const memInfo = await systemUsage.getContainerMemoryUsage()
    const diskInfo = await systemUsage.getDiskInfo()
    const cpuCores = await systemUsage.getCpuCores()
    return {
        workerId,
        cpuUsagePercentage: systemUsage.getCpuUsage(),
        diskInfo,
        workerProps: getWorkerProps(),
        ramUsagePercentage: memInfo.ramUsage,
        totalAvailableRamInBytes: memInfo.totalRamInBytes,
        totalCpuCores: cpuCores,
        ip: workerHostname,
    }
}

async function warmupPiecesOnStartup(apiClient: WorkerToApiContract): Promise<void> {
    const { data: pieces, error } = await tryCatch(() => apiClient.getUsedPieces({}))
    if (error) {
        logger.error({ error }, 'Failed to fetch used pieces for warmup')
        return
    }
    if (!pieces || pieces.length === 0) {
        logger.info('No pieces to warm up')
        return
    }
    logger.info({ count: pieces.length }, 'Starting piece cache warmup')
    const { error: installError } = await tryCatch(() =>
        pieceInstaller(logger, apiClient).install({ pieces, includeFilters: false }),
    )
    if (installError) {
        logger.error({ error: installError }, 'Failed to install pieces during startup warmup')
    }
    else {
        void tryCatch(() => apiClient.markPieceAsUsed({ pieces }))
    }
    logger.info({ count: pieces.length }, 'Piece cache warmup complete')
}

function buildErrorMessage(execError: Error | undefined, result: JobResult | undefined): string | undefined {
    if (execError) {
        return execError.message
    }
    const isFailure = result?.kind === JobResultKind.SYNCHRONOUS && result.status !== EngineResponseStatus.OK
    if (!isFailure) {
        return undefined
    }
    return result.errorMessage
}

function extractLogs(execError: Error | undefined, result: JobResult | undefined): string | undefined {
    if (execError instanceof ActivepiecesError) {
        const params = execError.error.params as Record<string, unknown>
        const parts: string[] = []
        if (params?.['standardOutput']) parts.push(`stdout:\n${params['standardOutput']}`)
        if (params?.['standardError']) parts.push(`stderr:\n${params['standardError']}`)
        return parts.length > 0 ? parts.join('\n') : undefined
    }
    if (result && 'logs' in result) {
        return result.logs
    }
    return undefined
}

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms))
}


function startHealthServer(): ReturnType<typeof createServer> {
    const port = Number(process.env[WorkerSystemProp.PORT] ?? system.get(WorkerSystemProp.PORT))
    const readyPaths = new Set(['/readyz', '/worker/health', '/v1/health', '/api/v1/health'])
    const server = createServer((req, res) => {
        const url = req.url ? req.url.split('?')[0] : ''
        if (req.method === 'GET' && url === '/livez') {
            sendHealth(res, 200, {
                service: 'activepieces-worker',
                status: 'ok',
            })
            return
        }
        if (req.method === 'GET' && readyPaths.has(url)) {
            const ready = socket?.connected === true && polling
            sendHealth(res, ready ? 200 : 503, {
                service: 'activepieces-worker',
                status: ready ? 'ready' : 'not_ready',
                checks: {
                    apiSocket: socket?.connected === true,
                    polling,
                },
            })
            return
        }
        res.writeHead(404)
        res.end()
    })
    server.listen(port, () => {
        logger.info({ port }, 'Health server listening')
    })
    return server
}

function sendHealth(res: ServerResponse, code: number, body: unknown): void {
    res.writeHead(code, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
}

type WorkerStartParams = {
    apiUrl: string
    socketUrl: { url: string, path: string }
    workerToken: string
    withHealthServer?: boolean
}
