import { z } from 'zod';

const field = z.object({ id: z.string(), name: z.string() });
const stored = z.object({
  model: z.object({
    id: z.string(),
    name: z.string(),
    measures: z.array(field),
  }),
  fields: z.array(field),
  revision: z.number(),
  published_revision: z.number().nullable(),
});
const modelpage = z.object({ models: z.array(z.object({ stored })) });
const officepage = z.object({
  items: z.array(
    z.object({
      id: z.string(),
      path: z.string(),
      kind: z.string(),
      revision: z.number(),
    }),
  ),
  nextCursor: z.string().nullable(),
});

async function read(props: {
  project: string;
  url: string;
  signal?: AbortSignal;
  method?: 'POST';
  body?: unknown;
}) {
  const res = await fetch(props.url, {
    credentials: 'include',
    signal: props.signal,
    method: props.method,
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
      'Could not load the project catalog. Check access and try again.',
    );
  return res.json();
}

async function all(props: {
  project: string;
  url: string;
  key: string;
  signal?: AbortSignal;
}): Promise<Record<string, unknown[]>> {
  const page = z
    .object({ next_cursor: z.string().nullable() })
    .passthrough()
    .parse(await read(props));
  const rows = z.array(z.unknown()).parse(page[props.key]);
  if (!page.next_cursor) return { [props.key]: rows };
  const url = new URL(props.url);
  url.searchParams.set('cursor', page.next_cursor);
  const next = await all({ ...props, url: url.toString() });
  return { [props.key]: [...rows, ...next[props.key]] };
}

export const catalog = {
  async datasets(props: {
    project: string;
    base: string;
    signal?: AbortSignal;
  }) {
    return z
      .object({
        datasets: z.array(
          z.object({
            spec: z.object({
              id: z.string(),
              name: z.string(),
              revision: z.number(),
            }),
          }),
        ),
      })
      .parse(
        await all({
          ...props,
          key: 'datasets',
          url: `${props.base.replace(/\/+$/, '')}/projects/${encodeURIComponent(
            props.project,
          )}/datasets?limit=100`,
        }),
      )
      .datasets.map((row) => row.spec);
  },
  async reports(props: {
    project: string;
    base: string;
    signal?: AbortSignal;
  }) {
    return z
      .object({
        reports: z.array(
          z
            .object({
              state: z.literal('ready'),
              report: z.object({
                id: z.string(),
                revision: z.number(),
                spec: z.object({
                  title: z.string(),
                  definition: z.object({
                    pages: z.array(
                      z.object({ id: z.string(), title: z.string() }),
                    ),
                  }),
                }),
              }),
            })
            .or(z.object({ state: z.literal('upgrade_required') })),
        ),
      })
      .parse(
        await all({
          ...props,
          key: 'reports',
          url: `${props.base.replace(/\/+$/, '')}/projects/${encodeURIComponent(
            props.project,
          )}/reports?limit=100`,
        }),
      )
      .reports.flatMap((row) => (row.state === 'ready' ? [row.report] : []));
  },
  async sheets(props: {
    project: string;
    base: string;
    file: string;
    revision: number;
    signal: AbortSignal;
  }) {
    const url = `${props.base.replace(/\/+$/, '')}/office-api/sheet-views`;
    const session = z.object({ id: z.string() }).parse(
      await read({
        ...props,
        url,
        method: 'POST',
        body: { file: props.file, revision: props.revision },
      }),
    );
    try {
      return z
        .object({
          result: z.object({
            sheets: z.array(z.object({ id: z.string(), name: z.string() })),
          }),
        })
        .parse(
          await read({
            ...props,
            url: `${url}/${encodeURIComponent(session.id)}/commands`,
            method: 'POST',
            body: { command: 'open' },
          }),
        ).result.sheets;
    } finally {
      await read({
        project: props.project,
        url: `${url}/${encodeURIComponent(session.id)}/close`,
        method: 'POST',
        signal: AbortSignal.timeout(3000),
      });
    }
  },
  async models(props: { project: string; base: string; signal?: AbortSignal }) {
    return modelpage
      .parse(
        await read({
          ...props,
          url: `${props.base.replace(/\/+$/, '')}/projects/${encodeURIComponent(
            props.project,
          )}/semantic-models`,
        }),
      )
      .models.map((row) => row.stored)
      .filter((row) => row.published_revision !== null);
  },
  async model(props: {
    project: string;
    base: string;
    id: string;
    signal?: AbortSignal;
  }) {
    return stored.parse(
      await read({
        ...props,
        url: `${props.base.replace(/\/+$/, '')}/projects/${encodeURIComponent(
          props.project,
        )}/semantic-models/${encodeURIComponent(props.id)}/published`,
      }),
    );
  },
  async files(props: {
    project: string;
    base: string;
    kind: 'cell' | 'word';
    signal?: AbortSignal;
  }) {
    const page = async (
      cursor: string | null,
    ): Promise<z.infer<typeof officepage>['items']> => {
      const value = officepage.parse(
        await read({
          ...props,
          url: `${props.base.replace(/\/+$/, '')}/office-api/files?limit=100${
            cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''
          }`,
        }),
      );
      return [
        ...value.items,
        ...(value.nextCursor ? await page(value.nextCursor) : []),
      ];
    };
    return (await page(null)).filter((row) => row.kind === props.kind);
  },
};
