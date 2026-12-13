import { z } from 'zod'

export const secret = /^(?:(?:api|access|client)[_-]?key|key|token|(?:access|oauth)[_-]?token|auth|authorization|secret|password|passwd|sig|signature|client[_-]?secret|credential|x-amz-.+|x-goog-.+)$/i

export const link = z.url({ protocol: /^https$/ }).max(8192).refine((value) => {
    if (!URL.canParse(value)) return false
    const url = new URL(value)
    return !url.username && !url.password && !url.hash && ![...url.searchParams.keys()].some((key) => secret.test(key))
}, 'Use a public HTTPS link without credentials.')
