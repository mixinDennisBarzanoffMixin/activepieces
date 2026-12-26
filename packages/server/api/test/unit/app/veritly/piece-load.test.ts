import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { FastifyBaseLogger } from 'fastify'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const start = process.cwd()
let root: string

const piece = async (name: string, code: string) => {
    const folder = join(root, 'packages', 'pieces', 'community', name)
    const manifest = JSON.stringify({ name: `@activepieces/piece-${name}`, version: '1.0.0' })
    await mkdir(join(folder, 'dist', 'src'), { recursive: true })
    await writeFile(join(folder, 'package.json'), manifest)
    await writeFile(join(folder, 'dist', 'package.json'), manifest)
    await writeFile(join(folder, 'dist', 'src', 'index.js'), code)
}

beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'pieces-'))
    await piece('good', 'class Piece { metadata() { return { displayName: "Good" } } }\nexports.good = new Piece()')
    await piece('broken', 'this is not javascript {')
    // The pieces folder is resolved from the working directory when the loader is first imported.
    process.chdir(root)
})

afterAll(async () => {
    process.chdir(start)
    await rm(root, { recursive: true })
})

describe('installed pieces', () => {
    it('keeps the others when one fails to load, and reports it by name with its cause', async () => {
        const { exceptionHandler } = await import('../../../../src/app/helper/exception-handler')
        const { filePiecesUtils } = await import('../../../../src/app/pieces/metadata/utils/file-pieces-utils')
        const handle = vi.spyOn(exceptionHandler, 'handle').mockImplementation(() => undefined)

        const loaded = await filePiecesUtils({} as FastifyBaseLogger).loadDistPiecesMetadata(['good', 'broken'])

        expect(loaded.pieces.map((entry) => entry.name)).toEqual(['@activepieces/piece-good'])
        expect(loaded.failed).toEqual(['@activepieces/piece-broken'])
        expect(handle).toHaveBeenCalledTimes(1)
        expect(handle.mock.calls[0][0]).toMatchObject({
            message: 'Installed piece @activepieces/piece-broken failed to load',
            cause: { name: 'SyntaxError' },
        })
    })
})
