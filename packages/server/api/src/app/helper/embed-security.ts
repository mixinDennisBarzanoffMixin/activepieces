import { FastifyBaseLogger } from 'fastify'
import { platformService } from '../platform/platform.service'
import { system } from './system/system'
import { AppSystemProp } from './system/system-props'

export const embedSecurity = (log: FastifyBaseLogger) => ({
    async getFrameAncestorsHeader(_input: { hostname: string }): Promise<string> {
        const platform = await platformService(log).getOldestPlatform()
        const origins = [
            ...system.getList(AppSystemProp.ALLOWED_EMBED_ORIGINS),
            ...(platform ? platform.allowedEmbedOrigins : []),
        ].filter((value) => URL.canParse(value) && new URL(value).origin === value)
        return ['frame-ancestors \'self\'', ...new Set(origins)].join(' ')
    },
})
