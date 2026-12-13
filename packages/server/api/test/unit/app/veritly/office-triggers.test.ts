import { createServer } from 'node:http';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { newRowAdded } from '../../../../../../pieces/community/veritly-office/src/lib/triggers/new-row-added';
import { rowChanged } from '../../../../../../pieces/community/veritly-office/src/lib/triggers/row-changed';

it.each([newRowAdded, rowChanged])('runs $name through enable, delivery and disable', async (trigger) => {
  const calls: { method: string | undefined; path: string | undefined; body: Record<string, unknown> }[] = [];
  const registration = {
    flowId: 'flow', flowVersionId: 'version', trigger: 'trigger',
    destinationId: 'd'.repeat(48), registrationId: 'r'.repeat(48), webhookId: 'w'.repeat(48),
  };
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    calls.push({ method: req.method, path: req.url, body: JSON.parse(Buffer.concat(chunks).toString()) });
    if (req.method === 'DELETE') return res.writeHead(204).end();
    const delivery = req.url?.endsWith('/webhook-events');
    res.writeHead(delivery ? 202 : 201, { 'content-type': 'application/json' });
    return res.end(JSON.stringify(delivery ? { runId: 'run' } : registration));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('Loopback listener missing');
    const store = new Map<string, unknown>();
    const event = 'office_event_12345678-1234-1234-1234-123456789abc';
    const ctx = {
      propsValue: { workbook_id: 'file', sheet_id: 'sheet' },
      webhookUrl: 'https://app.example/activepieces/api/v1/webhooks/flow',
      flows: { current: { id: 'flow', version: { id: 'version' } } },
      step: { name: 'trigger' },
      server: { apiUrl: `http://127.0.0.1:${addr.port}/`, token: 'fixture' },
      store: { put: store.set.bind(store), get: store.get.bind(store), delete: store.delete.bind(store) },
      payload: { rawBody: '{}', rawHeaders: [
        'idempotency-key', event, 'x-veritly-event-id', event,
        'x-veritly-webhook-signature', 'b'.repeat(43) + '=', 'x-veritly-webhook-timestamp', String(Date.now()),
      ] },
    };
    await trigger.onEnable(ctx as unknown as Parameters<typeof trigger.onEnable>[0]);
    expect([...store.values()]).toEqual([registration]);
    expect(await trigger.run(ctx as unknown as Parameters<typeof trigger.run>[0])).toEqual([]);
    await trigger.onDisable(ctx as unknown as Parameters<typeof trigger.onDisable>[0]);
    expect(store.size).toBe(0);
    expect(calls.map(call => call.method)).toEqual(['POST', 'POST', 'DELETE']);
    expect(calls[0].body).toMatchObject({ event: trigger.name, fileId: 'file', sheetId: 'sheet', endpoint: ctx.webhookUrl });
    expect(calls[1].body).toMatchObject({ ...registration, eventId: event, bodyBase64: 'e30=' });
    expect(calls[2].body).toEqual(registration);
  } finally {
    server.close();
  }
});
