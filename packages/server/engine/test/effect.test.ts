import { describe, expect, it } from 'vitest'
import { effectHash } from '../src/lib/piece-context/effect'

describe('effect input identity', () => {
    it('matches optional connector properties to their JSON wire representation', () => {
        const input = { method: 'GET', timeout: undefined, headers: { authorization: undefined, accept: 'application/json' } }
        expect(effectHash(input)).toBe(effectHash(JSON.parse(JSON.stringify(input))))
        expect(effectHash(input)).not.toBe(effectHash({ ...input, timeout: 5 }))
    })

    it('preserves key order independence and rejects invalid values', () => {
        expect(effectHash({ a: 1, b: 2 })).toBe(effectHash({ b: 2, a: 1 }))
        for (const value of [undefined, Number.NaN, Number.POSITIVE_INFINITY, () => 1]) expect(() => effectHash(value)).toThrow()
    })
})
