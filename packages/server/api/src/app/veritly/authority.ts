import { ActivepiecesError, ErrorCode, Principal, PrincipalType, UserPrincipal } from '@activepieces/shared'

const scopes = new WeakMap<UserPrincipal, { project: string, person: string }>()

export const authority = {
    bind(principal: UserPrincipal, project: string, person: string) {
        scopes.set(principal, { project, person })
        return principal
    },
    scope(principal: Principal) {
        if (principal.type !== PrincipalType.USER) return denied()
        const scope = scopes.get(principal)
        if (!scope) return denied()
        return scope
    },
    project(principal: Principal, project: string) {
        if (this.scope(principal).project !== project) denied()
    },
    owner(principal: Principal, flow: { projectId: string, ownerId?: string | null }) {
        this.project(principal, flow.projectId)
        if (principal.id !== flow.ownerId) denied()
    },
}

export function denied(): never {
    throw new ActivepiecesError({ code: ErrorCode.AUTHORIZATION, params: { message: 'This action requires the current saved runner and workspace edit access. Save the flow to run it as yourself.' } })
}
