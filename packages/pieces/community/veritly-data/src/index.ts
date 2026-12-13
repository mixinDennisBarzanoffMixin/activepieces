import { createPiece, PieceAuth } from '@activepieces/pieces-framework';
import { PieceCategory } from '@activepieces/shared';
import { query } from './lib/query';
import { agent } from './lib/agent';
import { question } from './lib/question';
import { threshold } from './lib/threshold';
import { webhook } from './lib/webhook';
import { refresh } from './lib/refresh';
import { report } from './lib/export';
import { csv } from './lib/import';
import { json } from './lib/json';
import { email } from './lib/email';
import {
  getJob,
  listDatasets,
  etls,
} from './lib/actions';

export const veritlyData = createPiece({
  displayName: 'Veritly Data',
  description: 'Query models, run AI tasks and refresh tables.',
  minimumSupportedRelease: '0.30.0',
  logoUrl: 'https://cdn.activepieces.com/pieces/database.png',
  authors: ['mixinDennisBarzanoffMixin'],
  categories: [PieceCategory.PRODUCTIVITY],
  auth: PieceAuth.None(),
  actions: [query, refresh, csv, json, report, email, agent, question, etls, listDatasets, getJob],
  triggers: [threshold, webhook],
});
