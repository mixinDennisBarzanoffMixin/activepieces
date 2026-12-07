import path from 'node:path'
import pino from 'pino'
import { describe, expect, it } from 'vitest'
import { filePiecesUtils } from '../../../../src/app/pieces/metadata/utils/file-pieces-utils'

describe('local piece discovery', () => {
    it('finds installed packages across the core and community buckets', async () => {
        const files = filePiecesUtils(pino())
        expect(await files.findSourcePiecePathByPieceName('smtp')).toBe(path.resolve('packages/pieces/core/smtp'))
        expect(await files.findSourcePiecePathByPieceName('veritly-data')).toBe(path.resolve('packages/pieces/community/veritly-data'))
        expect(await files.findSourcePiecePathByPieceName('a-package-that-does-not-exist')).toBeNull()
    }, 5000)
})
