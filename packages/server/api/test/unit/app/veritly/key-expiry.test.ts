import { expect, it } from 'vitest'
import { active } from '../../../../src/app/veritly/ingress/expiry'

it('keeps the hydrated PostgreSQL key deadline precise to its final millisecond', () => {
    const expires = new Date('2030-01-01T00:00:00.395Z')
    expect(active(expires, Date.UTC(2030, 0, 1, 0, 0, 0, 394))).toBe(true)
    expect(active(expires, Date.UTC(2030, 0, 1, 0, 0, 0, 395))).toBe(false)
    expect(active(new Date(Number.NaN), 1)).toBe(false)
})
