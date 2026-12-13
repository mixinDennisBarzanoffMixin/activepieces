import { createAction, Property } from '@activepieces/pieces-framework';
import { tryCatch } from '@activepieces/shared';
import { Readable } from 'node:stream';
import { z } from 'zod';
import { amazonS3Auth } from '../auth';
import { createS3 } from '../common';

export const csv = createAction({
  auth: amazonS3Auth,
  name: 'import_csv',
  redact: true,
  displayName: 'Import S3 CSV into a table',
  description: 'Read a CSV up to 8 MiB from your bucket. The first run creates a table; later runs update the same table. Original files are stored. No signed file link is created.',
  props: {
    key: Property.ShortText({ displayName: 'File path in the bucket', required: true }),
    name: Property.ShortText({ displayName: 'Table name (optional)', required: false }),
    mode: Property.StaticDropdown({ displayName: 'Rows', required: true, defaultValue: 'replace', options: { options: [
      { label: 'Replace', value: 'replace' }, { label: 'Append (matching headers)', value: 'append' },
    ] } }),
    id: Property.ShortText({ displayName: 'Existing table (optional)', required: false }),
  },
  async run(ctx) {
    const result = await tryCatch(async () => {
      const key = ctx.propsValue.key;
      if (!key || key.includes('://') || /[?\u0000-\u001f]/.test(key)) throw new Error('Use an object key.');
      const s3 = createS3(ctx.auth.props);
      const bytes = await (async () => {
        const file = await s3.getObject({ Bucket: ctx.auth.props.bucket, Key: key }, { abortSignal: AbortSignal.timeout(5000) });
        if (!(file.Body instanceof Readable)) throw new Error('Missing CSV body.');
        const stream = file.Body;
        const timer = setTimeout(() => stream.destroy(new Error('CSV download timed out.')), 5000);
        try {
          if (file.ContentLength !== undefined && file.ContentLength > 8 * 1024 * 1024) throw new Error('CSV too large.');
          const chunks: Buffer[] = [];
          let size = 0;
          for await (const chunk of stream) {
            const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
            size += bytes.length;
            if (size > 8 * 1024 * 1024) throw new Error('CSV too large.');
            chunks.push(bytes);
          }
          if (!size) throw new Error('Empty CSV.');
          return Buffer.concat(chunks);
        } finally { clearTimeout(timer); stream.destroy(); }
      })().finally(() => s3.destroy());
      const response = await fetch(new URL('v1/veritly/worker/s3-csv-imports', ctx.server.apiUrl.endsWith('/') ? ctx.server.apiUrl : `${ctx.server.apiUrl}/`), {
        method: 'POST', redirect: 'error', signal: AbortSignal.timeout(20000),
        headers: { authorization: `Bearer ${ctx.server.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ step: ctx.step.name, slot: ctx.run.slot, csv: {
          data: bytes.toString('base64'), filename: key, mode: ctx.propsValue.mode,
          id: ctx.propsValue.id?.trim() || undefined, name: ctx.propsValue.name?.trim() || undefined,
        } }),
      });
      if (!response.ok) throw new Error('CSV import rejected.');
      return z.object({ id: z.string().regex(/^dataset_[A-Za-z0-9_-]+$/), revision: z.number().int().positive(),
        source: z.string().regex(/^[A-Za-z0-9_-]+$/), mode: z.enum(['append', 'replace']), status: z.literal('succeeded'), finished: z.iso.datetime(),
      }).parse(await response.json());
    });
    // Neither provider errors nor native response bodies may reach run history.
    if (result.error) throw new Error('S3 CSV import failed. Check bucket access, destination policy, file path and CSV size or format.');
    return result.data;
  },
});
