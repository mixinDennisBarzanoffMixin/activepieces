import { PieceAuth, Property } from '@activepieces/pieces-framework'
import { tryCatch } from '@activepieces/shared'
import { smtpCommon } from './common'

export const smtpAuth = PieceAuth.CustomAuth({
    required: true,
    props: {
        host: Property.ShortText({ displayName: 'Host', required: true }),
        email: Property.ShortText({ displayName: 'Email', description: 'Leave blank if your mail relay does not require authentication.', required: false }),
        password: PieceAuth.SecretText({ displayName: 'Password', description: 'Leave blank if your mail relay does not require authentication.', required: false }),
        port: Property.StaticDropdown({ displayName: 'Port', required: true, options: { options: [25, 465, 587, 2525].map((port) => ({ label: String(port), value: port })) } }),
        TLS: Property.Checkbox({ displayName: 'Require TLS?', defaultValue: false, required: true }),
    },
    async validate({ auth }) {
        const result = await tryCatch(() => smtpCommon.createSMTPTransport(auth).verify())
        if (result.error) return { valid: false, error: 'The SMTP server could not be reached or rejected the connection.' }
        return { valid: true }
    },
})
