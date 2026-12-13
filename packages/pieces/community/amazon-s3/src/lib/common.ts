import { S3 } from '@aws-sdk/client-s3';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { NodeHttpHandler } from '@smithy/node-http-handler';
import { HttpProxyAgent } from 'http-proxy-agent';
import { HttpsProxyAgent } from 'https-proxy-agent';
import { RequestFilteringHttpAgent, RequestFilteringHttpsAgent } from 'request-filtering-agent';

import { destination } from './destination';

export function createS3(auth: {
  accessKeyId: string;
  secretAccessKey: string;
  region: string | undefined;
  endpoint: string | undefined;
}) {
  const route = destination(auth);
  const s3 = new S3({
    credentials: {
      accessKeyId: auth.accessKeyId,
      secretAccessKey: auth.secretAccessKey,
    },
    forcePathStyle: true,
    region: auth.region,
    endpoint: route.endpoint,
    followRegionRedirects: false,
    maxAttempts: 1,
    requestHandler: new NodeHttpHandler({
      connectionTimeout: 3000,
      requestTimeout: 5000,
      httpAgent: route.proxy ? new HttpProxyAgent(route.proxy) : new RequestFilteringHttpAgent(),
      httpsAgent: route.proxy ? new HttpsProxyAgent(route.proxy) : new RequestFilteringHttpsAgent(),
    }),
  });
  s3.middlewareStack.add((next) => async (args) => {
    const request = args.request;
    const endpoint = new URL(route.endpoint);
    if (!request || typeof request !== 'object' || Reflect.get(request, 'hostname') !== endpoint.hostname ||
        Reflect.get(request, 'protocol') !== endpoint.protocol ||
        String(Reflect.get(request, 'port') || '') !== endpoint.port) {
      throw new Error('The S3 request destination does not match the connection.');
    }
    return next(args);
  }, { step: 'finalizeRequest', name: 's3Destination', priority: 'high' });
  return s3;
}

export function createSecretsManagerClient(auth: {
  accessKeyId: string;
  secretAccessKey: string;
  region: string | undefined;
}) {
  const client = new SecretsManagerClient({
    credentials: {
      accessKeyId: auth.accessKeyId,
      secretAccessKey: auth.secretAccessKey,
    },
    region: auth.region,
    endpoint: undefined,
  });
  return client;
}
