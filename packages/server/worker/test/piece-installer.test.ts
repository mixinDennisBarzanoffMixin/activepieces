import { access, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PackageType, PieceType } from '@activepieces/shared'
import type { OfficialPiecePackage } from '@activepieces/shared'
import type { Logger } from 'pino'

// Module-level variable updated per test so the vi.mock factory can reference it
let testWorkspace = ''
const dev: string[] = []

const mockInstall = vi.fn()

vi.mock('../src/lib/cache/code/bun-runner', () => ({
    bunRunner: () => ({
        install: mockInstall,
    }),
}))

vi.mock('../src/lib/config/worker-settings', () => ({
    workerSettings: {
        getSettings: () => ({
            EXECUTION_MODE: 'UNSANDBOXED',
            DEV_PIECES: dev,
        }),
    },
}))

vi.mock('../src/lib/cache/cache-paths', () => ({
    getGlobalCacheCommonPath: () => testWorkspace,
    getGlobalCachePathLatestVersion: () => testWorkspace,
}))

// Import after mocks are registered
const { pieceInstaller } = await import('../src/lib/cache/pieces/piece-installer')

function makePiece(name: string, version = '1.0.0'): OfficialPiecePackage {
    return {
        packageType: PackageType.REGISTRY,
        pieceType: PieceType.OFFICIAL,
        pieceName: name,
        pieceVersion: version,
    }
}

function pieceDirPath(piece: OfficialPiecePackage): string {
    return join(testWorkspace, 'pieces', `${piece.pieceName}-${piece.pieceVersion}`)
}

function readyFilePath(piece: OfficialPiecePackage): string {
    return join(pieceDirPath(piece), 'ready')
}

async function pathExists(p: string): Promise<boolean> {
    return access(p).then(() => true, () => false)
}

const fakeLog = {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child: vi.fn().mockReturnThis(),
} as unknown as Logger

// REGISTRY pieces don't call apiClient.getPieceArchive so an empty object suffices
const fakeApiClient = {} as never

beforeEach(async () => {
    testWorkspace = join(tmpdir(), `piece-installer-test-${randomUUID()}`)
    await mkdir(testWorkspace, { recursive: true })
    vi.clearAllMocks()
    dev.length = 0
})

afterEach(async () => {
    const { rm } = await import('node:fs/promises')
    await rm(testWorkspace, { recursive: true, force: true })
})

describe('pieceInstaller', () => {
    it('installs nothing for the pieces shipped with Veritly', async () => {
        dev.push('veritly-data')
        const native = makePiece('@activepieces/piece-veritly-data', '0.3.0')
        await pieceInstaller(fakeLog, fakeApiClient).install({ pieces: [native], includeFilters: true })
        expect(mockInstall).not.toHaveBeenCalled()
        expect(await pathExists(pieceDirPath(native))).toBe(false)
    })

    it('refuses any piece that is not shipped, so it cannot be fetched or run even when bun is present', async () => {
        dev.push('veritly-data')
        const native = makePiece('@activepieces/piece-veritly-data', '0.3.0')
        const community = makePiece('@activepieces/piece-text-helper', '0.6.8')
        mockInstall.mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 })
        const error = await pieceInstaller(fakeLog, fakeApiClient)
            .install({ pieces: [native, community], includeFilters: true })
            .catch((caught: Error) => caught)
        expect(error).toBeInstanceOf(Error)
        expect((error as Error).message).toContain('not available yet')
        expect((error as Error).message).toContain('piece-text-helper')
        expect(mockInstall).not.toHaveBeenCalled()
        expect(await pathExists(readyFilePath(community))).toBe(false)
    })

    it('refuses an uploaded archive piece the same way', async () => {
        const archive = { packageType: PackageType.ARCHIVE, pieceType: PieceType.CUSTOM, pieceName: '@acme/piece-x', pieceVersion: '1.0.0', platformId: 'p', archiveId: 'a' } as never
        const error = await pieceInstaller(fakeLog, fakeApiClient)
            .install({ pieces: [archive], includeFilters: false })
            .catch((caught: Error) => caught)
        expect((error as Error).message).toContain('not available yet')
        expect(mockInstall).not.toHaveBeenCalled()
    })
})
