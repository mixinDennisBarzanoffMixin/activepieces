import { createAction, Property } from '@activepieces/pieces-framework'
import { decodeRouteResponse } from '@veritly/contracts/client'

/** The whole write: the AI answer is read, the Office session opened, the cell staged and the workbook saved. */
export const WRITE_DEADLINE = 60_000

export const summary = createAction({
    name: 'write_summary',
    displayName: 'Write AI Result to Sheet',
    description: 'Write an AI task’s completed result as literal cell text, with the flow owner’s permissions.',
    props: {
        agent: Property.ShortText({ displayName: 'AI Task Receipt', required: true }),
        file: Property.ShortText({ displayName: 'Workbook ID', required: true }),
        sheet: Property.ShortText({ displayName: 'Worksheet', required: true }),
        cell: Property.ShortText({ displayName: 'Cell', required: true, defaultValue: 'A1' }),
        mode: Property.StaticDropdown({ displayName: 'Write mode', required: true, defaultValue: 'replace', options: { options: [
            { label: 'Replace cell text', value: 'replace' },
            { label: 'Append to cell text', value: 'append_text' },
        ] } }),
        revision: Property.Number({ displayName: 'Expected revision (optional)', required: false }),
    },
    async run(ctx) {
        const ctrl = new AbortController()
        const timer = setTimeout(() => ctrl.abort(), WRITE_DEADLINE)
        const res = await fetch(new URL('v1/veritly/worker/sheets', ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`), {
            method: 'POST', redirect: 'error', signal: ctrl.signal,
            headers: { authorization: `Bearer ${ctx.server.token}`, 'content-type': 'application/json' },
            body: JSON.stringify({
                step: ctx.step.name, slot: ctx.run.slot, agent: ctx.propsValue.agent,
                target: { file: ctx.propsValue.file, sheet: ctx.propsValue.sheet, cell: ctx.propsValue.cell, mode: ctx.propsValue.mode, revision: ctx.propsValue.revision === undefined ? null : ctx.propsValue.revision },
            }),
        }).finally(() => clearTimeout(timer))
        if (!res.ok) throw Object.assign(new Error('Check the workbook, worksheet and cell settings. Review the Sheet result before retrying an interrupted write.'), { response: { status: res.status } })
        return decodeRouteResponse('server', 'workflow_sheet', res.status, await res.text())
    },
})
