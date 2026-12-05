import type { FastifyReply, FastifyRequest } from 'fastify'
import { resolveVeritlySession } from './veritly-auth'

/** Custom file routes do not pass through the builder's project permission gate. */
export async function writer(params: { request: FastifyRequest, reply: FastifyReply }) {
    const session = await resolveVeritlySession(params)
    if (!session.ok) return session
    const role = session.user.role
    if (role === 'owner' || role === 'admin' || role === 'editor') return session
    void params.reply.status(403)
    return { ok: false as const, body: { error: 'You need edit access to change flows.' } }
}
