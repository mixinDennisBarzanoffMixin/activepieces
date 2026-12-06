import { PrincipalType, UserPrincipal } from '@activepieces/shared'
import { describe, expect, it } from 'vitest'
import { authority } from '../../../../src/app/veritly/authority'

const principal = (): UserPrincipal => ({ id: 'person', type: PrincipalType.USER, platform: { id: 'platform' }, tokenVersion: 'version' })

describe('Veritly request authority', () => {
    it('does not trust copied JWT fields or membership cached for another workspace', () => {
        const owner = authority.bind(principal(), 'current', 'native-person')
        expect(() => authority.project(owner, 'current')).not.toThrow()
        expect(() => authority.project(owner, 'previous')).toThrow()
        expect(() => authority.project({ ...owner }, 'current')).toThrow()
        expect(() => authority.project(principal(), 'current')).toThrow()
    })

    it('restricts runner operations to the current saved runner', () => {
        const owner = authority.bind(principal(), 'current', 'native-person')
        expect(() => authority.owner(owner, { projectId: 'current', ownerId: owner.id })).not.toThrow()
        expect(() => authority.owner(owner, { projectId: 'current', ownerId: 'another-person' })).toThrow()
        expect(() => authority.owner(owner, { projectId: 'current', ownerId: null })).toThrow()
        expect(() => authority.owner(owner, { projectId: 'previous', ownerId: owner.id })).toThrow()
    })
})
