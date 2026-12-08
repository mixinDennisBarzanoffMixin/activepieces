import { render, type Sender } from '@veritly/email'
import { smtp } from '@veritly/email/smtp'
import { z } from 'zod'
import { authority } from './veritly-edge'

const schema = z.object({
    to: z.array(z.string().email().max(254)).min(1).max(20),
    numbers: z.array(z.object({ label: z.string().min(1).max(24), value: z.string().min(1).max(16) }).strict()).max(3),
    file: z.object({ name: z.string().min(1).max(140), data: z.string().min(1).max(12 * 1024 * 1024) }).strict().nullable(),
    report: z.object({ id: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/), revision: z.number().int().positive(), page: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict(),
}).strict()

// The one place a message leaves Veritly. Development points this at Mailpit; the real provider is not chosen yet.
function sender(): Sender {
    const url = process.env.VERITLY_MAIL_URL
    if (!url) throw new MailError('email_unconfigured', 'Email delivery is not set up on this site.')
    return smtp(url)
}

async function report(input: { to: string[], numbers: { label: string, value: string }[], file: { name: string, data: Buffer } | null, name: string, page: string, link: string, preview: Buffer }) {
    const from = process.env.VERITLY_MAIL_FROM
    if (!from) throw new MailError('email_unconfigured', 'Email delivery has no sender address on this site.')
    const site = `https://${authority()}`
    // The app has no page for notification settings or unsubscribing yet; both open the app.
    const mail = await render('report', {
        name: input.name, where: input.page,
        date: new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(new Date()),
        numbers: input.numbers, charts: [{ src: 'cid:preview', alt: `${input.name}, as it looks now` }],
        file: input.file === null ? null : input.file.name, link: `${site}${input.link}`,
    }, { site, settings: `${site}/`, unsubscribe: `${site}/` })
    await sender().send({
        ...mail, from, to: input.to, unsubscribe: `${site}/`,
        files: [
            { name: 'preview.png', type: 'image/png', data: input.preview, cid: 'preview' },
            ...(input.file === null ? [] : [{ name: input.file.name, type: 'application/pdf', data: input.file.data }]),
        ],
    }).catch(() => {
        // SMTP errors can quote addresses and server banners; the flow sees only that delivery failed.
        throw new MailError('email_failed', 'The email could not be handed to the mail server.')
    })
    return { subject: mail.subject, recipients: input.to.length, sent: new Date().toISOString() }
}

class MailError extends Error {
    constructor(readonly code: string, message: string) {
        super(message)
    }
}

export const mail = { schema, report, Error: MailError }
