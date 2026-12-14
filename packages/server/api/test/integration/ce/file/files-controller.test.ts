import { apId, FileType, PrincipalType } from '@activepieces/shared'
import { FastifyInstance } from 'fastify'
import { StatusCodes } from 'http-status-codes'
import { onTestFinished } from 'vitest'
import { engineLease } from '../../../../src/app/authentication/lib/engine-lease'
import { filesService } from '../../../../src/app/file/files-service'
import { generateMockToken } from '../../../helpers/auth'
import { mockAndSaveBasicSetup } from '../../../helpers/mocks'
import { setupTestEnvironment, teardownTestEnvironment } from '../../../helpers/test-setup'

let app: FastifyInstance | null = null

beforeAll(async () => {
    app = await setupTestEnvironment()
})

afterAll(async () => {
    await teardownTestEnvironment()
})

describe('Files Controller', () => {
    describe('PUT /v1/files/:fileId', () => {
        it('proxies the body, saves the file, and returns a readUrl + X-AP-File-Read-Url header', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const engineToken = await generateMockToken({
                type: PrincipalType.ENGINE,
                claim: 'test-claim-0000000000000000',
                scope: { kind: 'system' },
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
            })
            const fileId = apId()
            const body = Buffer.from('hello world from a step file')

            const response = await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${fileId}`,
                query: { token: engineToken },
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-ap-file-type': FileType.FLOW_STEP_FILE,
                    'x-ap-file-name': 'hello.txt',
                },
                payload: body,
            })

            expect(response?.statusCode).toBe(StatusCodes.OK)
            const json = response?.json()
            expect(json.fileId).toBe(fileId)
            expect(json.readUrl).toContain(`/v1/files/${fileId}?token=`)
            expect(response?.headers['x-ap-file-read-url']).toBe(json.readUrl)
        })

        it('rejects a request whose token is not an engine principal', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const userToken = await generateMockToken({
                type: PrincipalType.USER,
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
                tokenVersion: undefined,
            } as never)
            const fileId = apId()

            const response = await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${fileId}`,
                query: { token: userToken },
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-ap-file-type': FileType.FLOW_STEP_FILE,
                },
                payload: Buffer.from('x'),
            })

            expect(response?.statusCode).toBe(StatusCodes.UNAUTHORIZED)
        })

        it('rejects a request without X-AP-File-Type', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const engineToken = await generateMockToken({
                type: PrincipalType.ENGINE,
                claim: 'test-claim-0000000000000000',
                scope: { kind: 'system' },
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
            })

            const response = await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${apId()}`,
                query: { token: engineToken },
                headers: {
                    'content-type': 'application/octet-stream',
                },
                payload: Buffer.from('x'),
            })

            expect([
                StatusCodes.BAD_REQUEST,
                StatusCodes.CONFLICT,
                StatusCodes.INTERNAL_SERVER_ERROR,
            ]).toContain(response?.statusCode)
        })

        it('rejects an unsupported X-AP-File-Type', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const engineToken = await generateMockToken({
                type: PrincipalType.ENGINE,
                claim: 'test-claim-0000000000000000',
                scope: { kind: 'system' },
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
            })

            const response = await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${apId()}`,
                query: { token: engineToken },
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-ap-file-type': FileType.SAMPLE_DATA,
                },
                payload: Buffer.from('x'),
            })

            expect([
                StatusCodes.BAD_REQUEST,
                StatusCodes.CONFLICT,
                StatusCodes.INTERNAL_SERVER_ERROR,
            ]).toContain(response?.statusCode)
        })
    })

    it.each([FileType.FLOW_STEP_FILE, FileType.FLOW_RUN_LOG_SLICE, FileType.FLOW_RUN_LOG])('scopes authenticated downloads of %s to the owning project and allowed types', async (type) => {
        const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
        const token = (projectId: string) => generateMockToken({
            type: PrincipalType.ENGINE,
            claim: 'test-claim-0000000000000000',
            scope: { kind: 'system' },
            id: apId(),
            projectId,
            platform: { id: mockPlatform.id },
        })
        const id = apId()
        const url = `/api/v1/files/${id}`
        const put = await app!.inject({
            method: 'PUT',
            url,
            query: { token: await token(mockProject.id) },
            headers: {
                'content-type': 'application/octet-stream',
                'x-ap-file-type': type,
                'x-ap-file-name': 'test document.docx',
            },
            payload: Buffer.from('document'),
        })
        expect(put.statusCode).toBe(StatusCodes.OK)
        const get = async (project: string) => app!.inject({
            method: 'GET',
            url: `${url}/download`,
            headers: { authorization: `Bearer ${await token(project)}` },
        })
        expect((await app!.inject({ method: 'GET', url: `${url}/download` })).statusCode).toBeGreaterThanOrEqual(400)
        expect((await get(mockProject.id)).statusCode).toBe(StatusCodes.FORBIDDEN)
        // No worker owns a queue job in this fixture. Isolate the file checks from the job lease.
        const lease = vi.spyOn(engineLease, 'assert').mockResolvedValue(undefined)
        onTestFinished(() => lease.mockRestore())
        expect((await get(apId())).statusCode).toBe(StatusCodes.NOT_FOUND)
        const response = await get(mockProject.id)
        if (type === FileType.FLOW_RUN_LOG) {
            expect(response.statusCode).toBe(StatusCodes.NOT_FOUND)
            return
        }
        expect(response.statusCode).toBe(StatusCodes.OK)
        expect(response.body).toBe('document')
        expect(response.headers['content-disposition']).toContain('test%20document.docx')
    })

    describe('GET /v1/files/:fileId', () => {
        it('returns the bytes when called with the per-file FILE_READ token', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const engineToken = await generateMockToken({
                type: PrincipalType.ENGINE,
                claim: 'test-claim-0000000000000000',
                scope: { kind: 'system' },
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
            })
            const fileId = apId()
            const body = Buffer.from('downloadable content', 'utf-8')

            const putResponse = await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${fileId}`,
                query: { token: engineToken },
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-ap-file-type': FileType.FLOW_STEP_FILE,
                },
                payload: body,
            })
            expect(putResponse?.statusCode).toBe(StatusCodes.OK)
            const readUrl = putResponse!.json().readUrl as string
            const readToken = new URL(readUrl).searchParams.get('token') as string

            const getResponse = await app!.inject({
                method: 'GET',
                url: `/api/v1/files/${fileId}`,
                query: { token: readToken },
            })

            expect(getResponse?.statusCode).toBe(StatusCodes.OK)
            expect(getResponse?.rawPayload.toString('utf-8')).toBe('downloadable content')
        })

        it('returns the bytes when called with the engine principal token', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const engineToken = await generateMockToken({
                type: PrincipalType.ENGINE,
                claim: 'test-claim-0000000000000000',
                scope: { kind: 'system' },
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
            })
            const fileId = apId()
            const body = Buffer.from('engine read', 'utf-8')

            await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${fileId}`,
                query: { token: engineToken },
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-ap-file-type': FileType.FLOW_RUN_LOG_SLICE,
                },
                payload: body,
            })

            const getResponse = await app!.inject({
                method: 'GET',
                url: `/api/v1/files/${fileId}`,
                query: { token: engineToken },
            })

            expect(getResponse?.statusCode).toBe(StatusCodes.OK)
            expect(getResponse?.rawPayload.toString('utf-8')).toBe('engine read')
        })

        it('rejects a download with a read token bound to a different fileId', async () => {
            const otherFileReadUrl = await filesService.constructReadUrl({
                fileId: apId(),
                fileType: FileType.FLOW_STEP_FILE,
                platformId: null,
            })
            const otherFileToken = new URL(otherFileReadUrl).searchParams.get('token') as string

            const response = await app!.inject({
                method: 'GET',
                url: `/api/v1/files/${apId()}`,
                query: { token: otherFileToken },
            })

            expect(response?.statusCode).toBe(StatusCodes.UNAUTHORIZED)
        })
    })

    describe('GET /v1/step-files/signed (backward-compat alias)', () => {
        it('resolves an old-shape signed step-file URL', async () => {
            const { mockProject, mockPlatform } = await mockAndSaveBasicSetup()
            const engineToken = await generateMockToken({
                type: PrincipalType.ENGINE,
                claim: 'test-claim-0000000000000000',
                scope: { kind: 'system' },
                id: apId(),
                projectId: mockProject.id,
                platform: { id: mockPlatform.id },
            })
            const fileId = apId()

            await app!.inject({
                method: 'PUT',
                url: `/api/v1/files/${fileId}`,
                query: { token: engineToken },
                headers: {
                    'content-type': 'application/octet-stream',
                    'x-ap-file-type': FileType.FLOW_STEP_FILE,
                    'x-ap-file-name': 'attachment.bin',
                },
                payload: Buffer.from('legacy reader'),
            })

            const oldUrl = await filesService.constructReadUrl({
                fileId,
                fileType: FileType.FLOW_STEP_FILE,
                platformId: mockPlatform.id,
            })
            const readToken = new URL(oldUrl).searchParams.get('token') as string

            const response = await app!.inject({
                method: 'GET',
                url: '/api/v1/step-files/signed',
                query: { token: readToken },
            })

            // The alias either streams the bytes (DB storage) or redirects to S3.
            expect([StatusCodes.OK, StatusCodes.TEMPORARY_REDIRECT, StatusCodes.MOVED_TEMPORARILY]).toContain(response?.statusCode)
        })
    })
})
