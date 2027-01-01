import { describe, expect, it, vi } from 'vitest'

vi.mock('../../../../src/app/flows/flow-run/flow-run-service', () => ({ flowRunRepo: () => ({}) }))
vi.mock('../../../../src/app/project/project-repo', () => ({ projectRepo: () => ({}) }))

import { UserError } from '@veritly/report-export'
import { native } from '../../../../src/app/veritly/native'

describe('native.failure', () => {
    it('shows the sentence of a UserError via coded without leaking unexpected errors', () => {
        expect(native.failure(new UserError('Too many report filters. Remove some and try again.'))).toEqual({
            status: 422,
            code: 'visual_invalid',
            message: 'Too many report filters. Remove some and try again.',
        })
        expect(native.failure(new Error('internal postgres detail'))).toEqual({
            status: 503,
            code: 'unavailable',
            message: 'The native action could not complete. Check the saved resource, source query and report renderer.',
        })
    })
})
