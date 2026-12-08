/** The file path of a flow. The same rule the server applies to notices and expiries, which receive it with one leading slash. */
export function target(path: string): boolean {
    const full = `/${path.replace(/^\/+/, '')}`
    return full.endsWith('.auto') && Buffer.byteLength(full) <= 1024 && !/\p{Cc}/u.test(full)
}

export const refusal = 'A flow path must end in .auto, be at most 1023 bytes and have no control characters.'
