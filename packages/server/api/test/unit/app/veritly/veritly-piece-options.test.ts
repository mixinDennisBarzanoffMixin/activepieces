import { PieceOptionRequest } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { describe, expect, it, vi } from 'vitest'
import { veritlyOptions } from '../../../../src/app/veritly/veritly-piece-options'

const list = vi.hoisted(() => vi.fn())
vi.mock('../../../../src/app/veritly/veritly-office.service', () => ({ files: list }))

const editor = { raw: { rawHeaders: [] }, person: 'user_1' }
const log = {} as FastifyBaseLogger
const req: PieceOptionRequest = {
    projectId: 'project',
    pieceName: '@activepieces/piece-veritly-office',
    pieceVersion: '0.1.0',
    actionOrTriggerName: 'get_rows',
    propertyName: 'sheet_id',
    flowId: 'flow',
    flowVersionId: 'version',
    input: {},
}

describe('veritlyOptions', () => {
    it('passes the signed-in editor to the file picker and shows only workbooks', async () => {
        list.mockResolvedValue({ kind: 'response', value: { items: [
            { kind: 'cell', path: 'Revenue.xlsx', id: 'book' }, { kind: 'word', path: 'Notes.docx', id: 'notes' },
        ] } })
        const result = await veritlyOptions(log, { ...req, propertyName: 'workbook_id' }, editor)
        expect(list).toHaveBeenCalledWith({ log, project: req.projectId, editor })
        expect(result?.options.options).toEqual([{ label: 'Revenue.xlsx', value: 'book' }])
    })

    it('leaves the plain sheet text property to the native form', async () => {
        expect(await veritlyOptions(log, req, editor)).toBeUndefined()
    })

    it('leaves other pieces on the generic worker path', async () => {
        expect(await veritlyOptions(log, { ...req, pieceName: '@activepieces/piece-slack' }, editor)).toBeUndefined()
    })

    it('leaves static Veritly Data properties on the generic worker path', async () => {
        expect(await veritlyOptions(log, {
            ...req,
            pieceName: '@activepieces/piece-veritly-data',
            propertyName: 'resource_id',
        }, editor)).toBeUndefined()
    })
})
