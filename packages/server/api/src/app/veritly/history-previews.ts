import { PopulatedFlow } from '@activepieces/shared';
import { FastifyPluginAsyncZod } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { databaseConnection } from '../database/database-connection';
import { getVeritlyContext, resolveVeritlySession } from './veritly-auth';

/** Read authority is resolved afresh; archived definitions never carry access grants. */
export const previews: FastifyPluginAsyncZod = async (app) => {
  app.get(
    '/automations/:flowId/history',
    {
      schema: { params: z.object({ flowId: z.string().min(1) }) },
    },
    async (request, reply) => {
      const session = await resolveVeritlySession({ request, reply });
      if (!session.ok) return reply.send(session.body);
      const ctx = await getVeritlyContext({
        log: request.log,
        user: session.user,
        veritlyProjectId: session.user.projectId,
      });
      const rows: { id: string; created: Date }[] =
        await databaseConnection().query(
          'SELECT version id,created FROM veritly_history_preview WHERE project=$1 AND flow=$2 ORDER BY created,version',
          [ctx.project.id, request.params.flowId],
        );
      return { versions: rows };
    },
  );
  app.get(
    '/automations/:flowId/history/:version',
    {
      schema: {
        params: z.object({
          flowId: z.string().min(1),
          version: z.string().min(1),
        }),
      },
    },
    async (request, reply) => {
      const session = await resolveVeritlySession({ request, reply });
      if (!session.ok) return reply.send(session.body);
      const ctx = await getVeritlyContext({
        log: request.log,
        user: session.user,
        veritlyProjectId: session.user.projectId,
      });
      const rows: { value: unknown }[] = await databaseConnection().query(
        'SELECT value FROM veritly_history_preview WHERE project=$1 AND flow=$2 AND version=$3',
        [ctx.project.id, request.params.flowId, request.params.version],
      );
      if (!rows[0])
        return reply
          .status(404)
          .send({ error: 'This saved flow version is unavailable.' });
      return PopulatedFlow.parse(rows[0].value);
    },
  );
};
