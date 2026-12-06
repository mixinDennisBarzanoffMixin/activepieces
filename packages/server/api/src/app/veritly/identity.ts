import { ApEnvironment, apId, PlatformRole, User, UserIdentity, UserIdentityProvider } from '@activepieces/shared'
import { FastifyBaseLogger } from 'fastify'
import { nanoid } from 'nanoid'
import { userIdentityRepository } from '../authentication/user-identity/user-identity-service'
import { system } from '../helper/system/system'
import { AppSystemProp } from '../helper/system/system-props'
import { platformService } from '../platform/platform.service'
import { userService } from '../user/user-service'
import { WorkosAuthError } from './veritly-workos-auth'

export async function platform(log: FastifyBaseLogger) {
    const id = process.env.VERITLY_AP_PLATFORM_ID?.trim()
    const owner = process.env.VERITLY_AP_OWNER_ID?.trim()
    if (id || owner) {
        if (!id || !owner) throw new WorkosAuthError('Veritly Activepieces platform configuration is incomplete', 503)
        const row = await platformService(log).getOneOrThrow(id)
        if (row.ownerId !== owner) throw new WorkosAuthError('Veritly Activepieces platform owner is invalid', 503)
        return row
    }
    if (system.get(AppSystemProp.ENVIRONMENT) !== ApEnvironment.DEVELOPMENT) {
        throw new WorkosAuthError('Veritly Activepieces platform is not provisioned', 503)
    }
    const rows = await platformService(log).getAll()
    if (rows.length !== 1) throw new WorkosAuthError('Local Veritly Activepieces requires exactly one seeded platform', 503)
    return rows[0]!
}

export async function identity(person: { id: string }): Promise<UserIdentity> {
    const email = `veritly-${person.id}@users.veritly.local`
    const row = await userIdentityRepository().findOneBy({ email })
    if (row) return row
    return userIdentityRepository().save({
        id: apId(),
        created: new Date().toISOString(),
        updated: new Date().toISOString(),
        email,
        password: nanoid(),
        firstName: 'Veritly',
        lastName: 'User',
        trackEvents: false,
        newsLetter: false,
        verified: true,
        tokenVersion: nanoid(),
        provider: UserIdentityProvider.JWT,
        imageUrl: null,
        lastLoggedInPlatformId: null,
    })
}

export async function user(input: { log: FastifyBaseLogger, identity: UserIdentity, platformId: string }): Promise<User> {
    const row = await userService(input.log).getOneByIdentityAndPlatform({ identityId: input.identity.id, platformId: input.platformId })
    if (row) return row
    return userService(input.log).create({
        identityId: input.identity.id,
        platformId: input.platformId,
        platformRole: PlatformRole.MEMBER,
        externalId: `veritly:user:${input.identity.id}`,
    })
}
