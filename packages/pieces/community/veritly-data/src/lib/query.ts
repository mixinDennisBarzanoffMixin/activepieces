import { createAction, Property } from '@activepieces/pieces-framework'
import { decodeRouteResponse } from '@veritly/contracts/client'

export const query = createAction({
    name: 'query_model',
    displayName: 'Query Model',
    description: 'Run a published model query with the flow owner’s permissions. Returns a receipt; source rows stay transient.',
    props: {
        model: Property.ShortText({ displayName: 'Model ID', required: true }),
        revision: Property.Number({ displayName: 'Published Revision', required: true }),
        measures: Property.Array({ displayName: 'Measure IDs', required: true }),
        dimensions: Property.Array({ displayName: 'Dimension IDs', required: false }),
    },
    async run(ctx) {
        const ctrl = new AbortController()
        // Outlasts the data service's background query deadline, so its typed refusal arrives.
        const timer = setTimeout(() => ctrl.abort(), 55000)
        const res = await fetch(new URL('v1/veritly/worker/activities', ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`), {
            method: 'POST',
            redirect: 'error',
            headers: { authorization: `Bearer ${ctx.server.token}`, 'content-type': 'application/json' },
            signal: ctrl.signal,
            body: JSON.stringify({
                step: ctx.step.name,
                slot: ctx.run.slot,
                command: { action: 'query', query: { model: ctx.propsValue.model, revision: ctx.propsValue.revision, measures: ctx.propsValue.measures, dimensions: ctx.propsValue.dimensions === undefined ? [] : ctx.propsValue.dimensions } },
            }),
        }).finally(() => clearTimeout(timer))
        if (!res.ok) throw new Error('The model query failed. Check the published revision and the owner’s access, then retry.')
        return decodeRouteResponse('server', 'workflow_activity', res.status, await res.text())
    },
})
