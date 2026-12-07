import { piecePropertiesUtils } from '@activepieces/pieces-framework'
import { describe, expect, it } from 'vitest'
import { sendEmail } from '../../../../../../pieces/core/smtp/src/lib/actions/send-email'
import { smtpAuth } from '../../../../../../pieces/core/smtp/src/lib/auth'

const schema = piecePropertiesUtils.buildSchema(sendEmail.props, smtpAuth, sendEmail.requireAuth)
const input = { auth: "{{connections['smtp']}}", from: 'sender@example.com', to: ['recipient@example.com'], subject: 'Report', body_type: 'plain_text', body: 'Ready' }

describe('SMTP optional fields', () => {
    it('accepts a message without attachments, CC or BCC', () => {
        expect(schema.safeParse(input).success).toBe(true)
    })
    it('requires a file in each supplied attachment', () => {
        expect(schema.safeParse({ ...input, attachments: [{}] }).success).toBe(false)
        expect(schema.safeParse({ ...input, attachments: [{ file: '{{step_2.file}}' }] }).success).toBe(true)
    })
})
