import { createAction, Property } from '@activepieces/pieces-framework'
import { decodeRouteResponse } from '@veritly/contracts/client'

export const queryDoc = createAction({
    name: 'write_query_doc',
    displayName: 'Write Query Result to Doc',
    description: 'Add a titled table of a Query Model step’s result to the end of a Veritly Doc, with the flow owner’s permissions.',
    props: {
        query: Property.ShortText({ displayName: 'Query receipt', description: 'Map the Query Model step’s receipt ID. Its rows are read again here and never stored in the run.', required: true }),
        doc: Property.ShortText({ displayName: 'Doc', required: true }),
        title: Property.ShortText({ displayName: 'Section title', required: true, defaultValue: 'Query result' }),
    },
    async run(ctx) {
        const res = await fetch(new URL('v1/veritly/worker/docs', ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`), {
            method: 'POST', redirect: 'error', signal: AbortSignal.timeout(55000),
            headers: { authorization: `Bearer ${ctx.server.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({
                step: ctx.step.name, slot: ctx.run.slot, query: ctx.propsValue.query,
                target: { file: ctx.propsValue.doc, title: ctx.propsValue.title, revision: null },
            }),
        })
        const text = await res.text()
        if (!res.ok) throw Object.assign(new Error(message(res.status, text)), { response: { status: res.status } })
        return decodeRouteResponse('server', 'workflow_doc', res.status, text)
    },
})

function message(status: number, text: string) {
    if (status === 409 || status === 422) return JSON.parse(text).message
    return 'The Doc could not be updated. Check the Doc, the query receipt and the owner’s access, then retry.'
}
