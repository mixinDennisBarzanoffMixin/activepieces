import { DedupeStrategy, pollingHelper } from '@activepieces/pieces-common'
import { createTrigger, Property, TriggerStrategy, TriggerHookContext } from '@activepieces/pieces-framework'
import { decodeRouteResponse } from '@veritly/contracts/client'

const props = {
    model: Property.ShortText({ displayName: 'Model ID', required: true }),
    revision: Property.Number({ displayName: 'Published Revision', required: true }),
    measure: Property.ShortText({ displayName: 'Measure ID', required: true }),
    above: Property.StaticDropdown({ displayName: 'Condition', required: true, defaultValue: true, options: { options: [{ label: 'Above', value: true }, { label: 'Below', value: false }] } }),
    value: Property.Number({ displayName: 'Threshold', required: true }),
    minutes: Property.StaticDropdown({ displayName: 'Check Every', required: true, defaultValue: 5, options: { options: Array.from({ length: 59 }, (_, i) => ({ label: `${i+1} minutes`, value: i+1 })) } }),
    timezone: Property.StaticDropdown({ displayName: 'Time Zone', required: true, defaultValue: 'UTC', options: { options: ['UTC', ...Intl.supportedValuesOf('timeZone')].map((value) => ({ label: value, value })) } }),
}
type Context = TriggerHookContext<undefined, typeof props, TriggerStrategy.POLLING>

function polling(ctx: Pick<Context, 'server' | 'step' | 'propsValue' | 'testing'>) {
    return {
        strategy: DedupeStrategy.LAST_ITEM as const,
        items: async () => {
            const ctrl = new AbortController()
            const timer = setTimeout(() => ctrl.abort(), 55000)
            const res = await fetch(new URL('v1/veritly/worker/thresholds', ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`), {
                method: 'POST', redirect: 'error', signal: ctrl.signal,
                headers: { authorization: `Bearer ${ctx.server.token}`, 'content-type': 'application/json' },
                body: JSON.stringify({ step: ctx.step.name, testing: ctx.testing, query: { model: ctx.propsValue.model, revision: ctx.propsValue.revision, measures: [ctx.propsValue.measure], dimensions: [] }, above: ctx.propsValue.above, value: ctx.propsValue.value }),
            }).finally(() => clearTimeout(timer))
            if (!res.ok) throw new Error('Check the published measure, threshold and owner’s access, then try again.')
            const value = decodeRouteResponse('server', 'workflow_threshold', res.status, await res.text())
            if (value.id === null) return []
            return [{ id: value.id, data: value }]
        },
    }
}

export const threshold = createTrigger({
    name: 'threshold',
    displayName: 'Measure Crosses Threshold',
    description: 'Start a flow when a published aggregate crosses above or below a threshold. Only crossing metadata is retained.',
    props,
    type: TriggerStrategy.POLLING,
    sampleData: { id: 'crossing-receipt' },
    async onEnable(ctx) {
        await pollingHelper.onEnable(polling(ctx), ctx)
        ctx.setSchedule({ cronExpression: `*/${ctx.propsValue.minutes} * * * *`, timezone: ctx.propsValue.timezone })
    },
    async onDisable() {},
    async run(ctx) {
        return pollingHelper.poll(polling(ctx), ctx)
    },
    async test(ctx) {
        return pollingHelper.test(polling(ctx), ctx)
    },
})
