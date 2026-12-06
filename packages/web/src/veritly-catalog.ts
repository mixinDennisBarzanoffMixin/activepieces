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
}) {
  const res = await fetch(props.url, {
    credentials: 'include',
    signal: props.signal,
    headers: { 'x-veritly-project-id': props.project },
  });
  if (!res.ok)
    throw new Error(
      'Could not load the project catalog. Check access and try again.',
    );
  return res.json();
}

export const catalog = {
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
  async files(props: { project: string; base: string; signal?: AbortSignal }) {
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
    return (await page(null)).filter((row) => row.kind === 'cell');
  },
};
