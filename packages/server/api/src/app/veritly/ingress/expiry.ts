export function active(expires: Date, now = Date.now()) {
    return expires.getTime() > now
}
