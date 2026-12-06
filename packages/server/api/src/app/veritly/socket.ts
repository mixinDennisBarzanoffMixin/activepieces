import { PrincipalType, UserPrincipal } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { Socket } from 'socket.io'
import { z } from 'zod'
import { projectRepo } from '../project/project-repo'
import { authority, denied } from './authority'
import { resolveVeritlyPrincipal } from './veritly-auth'

const schema = z.object({ veritly: z.object({ projectId: z.string() }) })

// Revalidate the edge's WorkOS identity on every user event. AP JWTs only identify the socket.
export async function socketPrincipal(socket: Socket, log: FastifyBaseLogger, expected: UserPrincipal) {
    const project = await projectRepo().findOneBy({ id: String(socket.handshake.auth.projectId) })
    if (!project) return denied()
    const metadata = schema.parse(project.metadata)
    const raw = socket.request.rawHeaders.flatMap((value, index, values) => {
        if (index % 2 !== 0 || value.toLowerCase() === 'x-veritly-project-id') return []
        return [value, values[index + 1]!]
    })
    const principal = await resolveVeritlyPrincipal({
        request: { raw: { rawHeaders: [...raw, 'x-veritly-project-id', metadata.veritly.projectId] } },
        log,
    })
    if (!principal || principal.type !== PrincipalType.USER || principal.id !== expected.id) return denied()
    authority.project(principal, project.id)
    return principal
}

export function socketLease(socket: Socket, verify: () => Promise<unknown>) {
    const state = { busy: false }
    const timer = setInterval(() => {
        if (state.busy) return
        state.busy = true
        void verify().catch(() => socket.disconnect(true)).finally(() => {
            state.busy = false 
        })
    }, 15_000)
    socket.once('disconnect', () => clearInterval(timer))
}
