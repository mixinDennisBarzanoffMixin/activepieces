import { expect, it } from 'vitest'
import { sign } from '../../../../src/app/veritly/office/removal'

it('binds the Office removal proof to the exact body and flow credential', () => {
    const body = '{"flow":"office-test","purge":true,"issued":100}'
    const proof = 'yWfSm83HgP3kk7WupCugISr1q47qniPKiY/WutCsKA4='
    expect(sign('fixture', body)).toBe(proof)
    expect(sign('fixture', body + ' ')).not.toBe(proof)
    expect(sign('another', body)).not.toBe(proof)
})
