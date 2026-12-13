import { afterEach, expect, test } from 'bun:test';
import { destination } from '../src/lib/destination';
import { createS3 } from '../src/lib/common';
import { Readable } from 'node:stream';

const mode = process.env['AP_NETWORK_MODE'];
const proxy = process.env['AP_EGRESS_PROXY_URL'];
afterEach(() => {
  if (mode === undefined) delete process.env['AP_NETWORK_MODE'];
  else process.env['AP_NETWORK_MODE'] = mode;
  if (proxy === undefined) delete process.env['AP_EGRESS_PROXY_URL'];
  else process.env['AP_EGRESS_PROXY_URL'] = proxy;
});

test('without an enforcing proxy, only fixed AWS endpoints are accepted (no network)', async () => {
  delete process.env['AP_NETWORK_MODE'];
  delete process.env['AP_EGRESS_PROXY_URL'];
  expect(destination({ region: 'us-east-1', endpoint: '' }).endpoint).toBe('https://s3.us-east-1.amazonaws.com/');
  expect(destination({ region: 'cn-north-1', endpoint: '' }).endpoint).toBe('https://s3.cn-north-1.amazonaws.com.cn/');
  for (const endpoint of ['http://127.0.0.1:9000', 'http://10.0.0.1', 'https://example.invalid', 'https://s3.us-east-1.amazonaws.com.example.invalid', 'http://s3.us-east-1.amazonaws.com']) {
    expect(() => destination({ region: 'us-east-1', endpoint })).toThrow('filtering proxy');
  }
  expect(() => destination({ region: 'bad/region', endpoint: '' })).toThrow('region');
  const client = createS3({ accessKeyId: 'synthetic', secretAccessKey: 'synthetic', region: 'us-east-1', endpoint: '' });
  expect(client.config.forcePathStyle).toBe(true);
  expect(client.config.followRegionRedirects).toBe(false);
  expect(await client.config.maxAttempts()).toBe(1);
  expect((await client.config.endpoint!()).hostname).toBe('s3.us-east-1.amazonaws.com');
  client.destroy();
});

test('custom destinations require strict loopback proxy configuration, not an unrestricted mode', () => {
  process.env['AP_NETWORK_MODE'] = 'STRICT';
  process.env['AP_EGRESS_PROXY_URL'] = 'http://127.0.0.1:12345';
  expect(destination({ region: 'us-east-1', endpoint: 'http://fixture.invalid:9000' })).toEqual({ endpoint: 'http://fixture.invalid:9000/', proxy: 'http://127.0.0.1:12345/' });
  process.env['AP_NETWORK_MODE'] = 'UNRESTRICTED';
  expect(() => destination({ region: 'us-east-1', endpoint: 'http://fixture.invalid:9000' })).toThrow('filtering proxy');
  process.env['AP_NETWORK_MODE'] = 'STRICT';
  process.env['AP_EGRESS_PROXY_URL'] = 'http://proxy.invalid:12345';
  expect(() => destination({ region: 'us-east-1', endpoint: '' })).toThrow('not configured');
});

test('credentials, bearer queries, fragments and paths are refused without echoing markers', () => {
  process.env['AP_NETWORK_MODE'] = 'STRICT';
  process.env['AP_EGRESS_PROXY_URL'] = 'http://127.0.0.1:12345';
  for (const endpoint of ['https://marker@example.invalid', 'https://example.invalid/?X-Amz-Signature=marker', 'https://example.invalid/#marker', 'https://example.invalid/marker', 'marker']) {
    const result = (() => { try { destination({ region: 'us-east-1', endpoint }); } catch (error) { return String(error); } })();
    expect(result).toBeDefined();
    expect(result).not.toContain('marker');
  }
});

test('SDK endpoint overrides cannot change the approved request destination (offline transport)', async () => {
  delete process.env['AP_NETWORK_MODE'];
  delete process.env['AP_EGRESS_PROXY_URL'];
  const saved = process.env['AWS_ENDPOINT_URL_S3'];
  process.env['AWS_ENDPOINT_URL_S3'] = 'http://unapproved.invalid';
  const client = createS3({ accessKeyId: 'synthetic', secretAccessKey: 'synthetic', region: 'us-east-1', endpoint: '' });
  const requests: string[] = [];
  client.config.requestHandler.handle = async (request) => {
    requests.push(request.hostname);
    return { response: { statusCode: 200, headers: {}, body: Readable.from([Buffer.from('a\n1')]) } };
  };
  try {
    const file = await client.getObject({ Bucket: 'synthetic-bucket', Key: 'reports/sales.csv' });
    expect(await file.Body!.transformToString()).toBe('a\n1');
    expect(requests).toEqual(['s3.us-east-1.amazonaws.com']);
    await expect(client.getObject({ Bucket: 'arn:aws:s3:us-east-1:123456789012:accesspoint/synthetic', Key: 'reports/sales.csv' })).rejects.toThrow();
    expect(requests).toHaveLength(1);
  } finally {
    client.destroy();
    if (saved === undefined) delete process.env['AWS_ENDPOINT_URL_S3'];
    else process.env['AWS_ENDPOINT_URL_S3'] = saved;
  }
});
