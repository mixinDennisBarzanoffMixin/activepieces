import { createTrigger, Property, TriggerStrategy } from '@activepieces/pieces-framework'

export const webhook = createTrigger({
    name: 'webhook',
    displayName: 'Authenticated Webhook',
    description: 'Start a published flow using its owner-issued access key and a unique event ID.',
    props: { access: Property.MarkDown({ value: 'Use **Webhook access** above the builder to issue a key. Send a POST with `Authorization: Bearer KEY` and `{ "event": "unique-event-id" }`. Repeated event IDs reuse the same run for 30 days.' }) },
    type: TriggerStrategy.WEBHOOK,
    sampleData: { id: 'webhook-receipt', event: 'webhook:sample' },
    async onEnable() {},
    async onDisable() {},
    async test() { return [{ id: 'webhook-receipt', event: 'webhook:sample' }] },
    async run() { throw new Error('Send this event through the authenticated webhook URL.') },
})
