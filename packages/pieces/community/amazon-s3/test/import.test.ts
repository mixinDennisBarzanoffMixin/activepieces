import { afterAll, afterEach, expect, spyOn, test } from 'bun:test';
import { createMockActionContext } from '@activepieces/pieces-framework';
import { S3 } from '@aws-sdk/client-s3';
import { Readable } from 'node:stream';
import { csv } from '../src/lib/actions/import-csv';
import { amazonS3Auth } from '../src/lib/auth';

const marker = 'SYNTHETIC_BEARER_DO_NOT_RETAIN';
const auth = { accessKeyId: 'synthetic', secretAccessKey: marker, region: 'us-east-1', endpoint: '', bucket: 'synthetic-bucket' };
const get = spyOn(S3.prototype, 'getObject');
const list = spyOn(S3.prototype, 'listObjectsV2');
const destroy = spyOn(S3.prototype, 'destroy');
afterEach(() => { get.mockReset(); list.mockReset(); destroy.mockReset(); });
afterAll(() => { get.mockRestore(); list.mockRestore(); destroy.mockRestore(); });

function context() {
  return { ...createMockActionContext({ propsValue: { key: 'reports/sales.csv', mode: 'replace', name: '', id: '' } }), auth: { props: auth } };
}

test('direct import sends bytes to its scoped route and returns only safe metadata', async () => {
  const requests: unknown[] = [];
  const server = Bun.serve({ port: 0, async fetch(request) {
    expect(new URL(request.url).pathname).toBe('/v1/veritly/worker/s3-csv-imports');
    requests.push(await request.json());
    return Response.json({ id: 'dataset_synthetic', revision: 1, source: 'source_synthetic', mode: 'replace', status: 'succeeded', finished: new Date().toISOString(), url: marker });
  } });
  const stream = Readable.from([Buffer.from('name,amount\nOne,3\n')]);
  get.mockImplementation(() => Promise.resolve({ Body: stream }));
  try {
    const ctx = context();
    ctx.server.apiUrl = server.url.toString();
    const result = await csv.run(ctx);
    expect(csv.redact).toBe(true);
    expect(result).toMatchObject({ id: 'dataset_synthetic', revision: 1 });
    expect(JSON.stringify(result)).not.toContain(marker);
    expect(requests[0]).toMatchObject({ csv: { data: Buffer.from('name,amount\nOne,3\n').toString('base64'), filename: 'reports/sales.csv', mode: 'replace' } });
    expect(JSON.stringify(requests)).not.toContain(marker);
    expect(JSON.stringify(requests)).not.toContain('"url"');
    expect(stream.destroyed).toBe(true);
    expect(destroy).toHaveBeenCalledTimes(1);
  } finally { server.stop(true); }
});

test('provider and native failures never expose bearer markers', async () => {
  get.mockImplementation(() => Promise.reject(new Error(`https://example.invalid/?X-Amz-Signature=${marker}`)));
  await expect(csv.run(context())).rejects.toThrow('S3 CSV import failed.');
  expect(destroy).toHaveBeenCalledTimes(1);
  const server = Bun.serve({ port: 0, fetch() { return Response.json({ message: marker }, { status: 422 }); } });
  get.mockImplementation(() => Promise.resolve({ Body: Readable.from([Buffer.from('a\n1')]) }));
  try {
    const ctx = context();
    ctx.server.apiUrl = server.url.toString();
    await csv.run(ctx).then(() => { throw new Error('Expected failure'); }, (error) => {
      expect(String(error)).not.toContain(marker);
      expect(String(error)).toContain('S3 CSV import failed.');
    });
  } finally { server.stop(true); }
});

test('empty and oversized streams fail and release the stream and client', async () => {
  for (const chunks of [[], [Buffer.alloc(8 * 1024 * 1024), Buffer.alloc(1)]]) {
    const stream = Readable.from(chunks);
    get.mockImplementation(() => Promise.resolve({ Body: stream }));
    await expect(csv.run(context())).rejects.toThrow('S3 CSV import failed.');
    expect(stream.destroyed).toBe(true);
  }
  expect(destroy).toHaveBeenCalledTimes(2);
});

test('connection validation uses the same policy and hides provider details', async () => {
  list.mockImplementation(() => Promise.reject(new Error(marker)));
  expect(await amazonS3Auth.validate!({ auth })).toEqual({ valid: false, error: 'Could not validate S3. Check bucket access, region and the platform destination policy.' });
  expect(destroy).toHaveBeenCalledTimes(1);
  const mode = process.env['AP_NETWORK_MODE'];
  delete process.env['AP_NETWORK_MODE'];
  try {
    expect((await amazonS3Auth.validate!({ auth: { ...auth, endpoint: 'http://fixture.invalid:9000' } })).valid).toBe(false);
    expect(list).toHaveBeenCalledTimes(1);
  } finally {
    if (mode !== undefined) process.env['AP_NETWORK_MODE'] = mode;
  }
});
