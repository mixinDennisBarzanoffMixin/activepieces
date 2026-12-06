import { useMutation } from '@tanstack/react-query';
import { strict } from '@veritly/contracts/zod';
import { useEffect, useRef } from 'react';
import { z } from 'zod';

const query = z.object({
  model: z.string().min(1),
  revision: z.number().int().positive(),
  measures: z.array(z.string().min(1)).min(1).max(20),
  dimensions: z.array(z.string().min(1)).max(20),
});

async function request(props: {
  project: string;
  url: string;
  signal: AbortSignal;
  body?: unknown;
}) {
  const res = await fetch(props.url, {
    credentials: 'include',
    signal: props.signal,
    method: props.body === undefined ? 'GET' : 'POST',
    headers: {
      'x-veritly-project-id': props.project,
      ...(props.body === undefined
        ? {}
        : { 'content-type': 'application/json' }),
    },
    ...(props.body === undefined ? {} : { body: JSON.stringify(props.body) }),
  });
  if (!res.ok)
    throw new Error(
      'The preview could not run. Check the published model, source and access, then try again.',
    );
  const reader = res.body?.getReader();
  if (!reader) throw new Error('The preview response is missing.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    size += chunk.value.byteLength;
    if (size > 2 * 1024 * 1024) {
      await reader.cancel();
      throw new Error(
        'This preview exceeds its size limit. Select fewer measures or groups.',
      );
    }
    chunks.push(chunk.value);
  }
  return JSON.parse(await new Blob(chunks).text());
}

export function VeritlyPreview(props: {
  project: string;
  base: string;
  input: Record<string, unknown>;
}) {
  const ctrl = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => ctrl.current?.abort(), []);
  const preview = useMutation({
    gcTime: 0,
    mutationFn: async () => {
      const input = query.parse(props.input);
      ctrl.current?.abort();
      const stop = new AbortController();
      ctrl.current = stop;
      const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
      const url = `${props.base.replace(
        /\/+$/,
        '',
      )}/projects/${encodeURIComponent(
        props.project,
      )}/semantic-models/${encodeURIComponent(input.model)}`;
      const model = strict.StoredSemanticModel.parse(
        await request({ ...props, url: `${url}/published`, signal }),
      );
      if (model.revision !== input.revision)
        throw new Error(
          'The published model changed. Select its current revision.',
        );
      const table = model.model.datasets.find(
        (table) => table.id === model.model.grain,
      );
      if (!table) throw new Error('Choose a model with a published grain.');
      const fields = input.dimensions.map((id) => {
        const field = model.fields.find((field) => field.id === id);
        if (!field)
          throw new Error('A selected grouping field is unavailable.');
        return field;
      });
      const run = crypto.randomUUID();
      const body = strict.RunSemanticQuery.parse({
        expected_model_revision: input.revision,
        execution: { run, report: null },
        query: {
          version: 1,
          dataset: table.definition,
          alias: 'flow',
          select: [
            ...fields.map((field) => ({
              kind: 'field',
              field: field.field,
              alias: field.id,
            })),
            ...input.measures.map((id) => ({
              kind: 'metric',
              metric: id,
              alias: null,
            })),
          ],
          joins: [],
          filter: null,
          group: fields.map((field) => field.field),
          having: null,
          order: [],
          limit: 50,
          offset: null,
        },
      });
      const cancel = () => {
        void fetch(
          `${props.base.replace(/\/+$/, '')}/projects/${encodeURIComponent(
            props.project,
          )}/query-runs/${run}/cancel`,
          {
            method: 'POST',
            credentials: 'include',
            signal: AbortSignal.timeout(2000),
            headers: { 'x-veritly-project-id': props.project },
          },
        ).catch(() => undefined);
      };
      signal.addEventListener('abort', cancel, { once: true });
      const result = strict.LiveSemanticResult.parse(
        await request({ ...props, url: `${url}/query`, signal, body }).finally(
          () => signal.removeEventListener('abort', cancel),
        ),
      );
      if (result.rows.length > 50)
        throw new Error('The preview exceeded its row limit.');
      return {
        rows: result.rows,
        columns: result.columns.map((id) => {
          const field = [...model.model.measures, ...model.fields].find(
            (field) => field.id === id,
          );
          if (!field)
            throw new Error('The preview returned an unknown column.');
          return { id, name: field.name };
        }),
      };
    },
  });
  return (
    <section className="flow-preview" aria-label="Query preview">
      <button
        type="button"
        disabled={!query.safeParse(props.input).success || preview.isPending}
        onClick={() => preview.mutate()}
      >
        {preview.isPending ? 'Running preview…' : 'Preview query'}
      </button>
      <small>
        Up to 50 rows. Transient preview; rows are never saved in the flow or
        its run logs.
      </small>
      {preview.isError && (
        <p role="alert">
          {preview.error instanceof Error
            ? preview.error.message
            : 'Preview unavailable.'}
        </p>
      )}
      {preview.data && (
        <>
          <p role="status">{preview.data.rows.length} preview rows</p>
          <table>
            <thead>
              <tr>
                {preview.data.columns.map((column) => (
                  <th key={column.id}>{column.name}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {preview.data.rows.map((row, index) => (
                <tr key={index}>
                  {row.map((cell, index) => (
                    <td key={index}>{cell === null ? '—' : cell}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </section>
  );
}
