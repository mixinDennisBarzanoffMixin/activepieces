import { createPiece, PieceAuth } from '@activepieces/pieces-framework';
import { PieceCategory } from '@activepieces/shared';
import { query } from './lib/query';
import { agent } from './lib/agent';
import {
  getJob,
  listDatasets,
  etls,
} from './lib/actions';

export const veritlyData = createPiece({
  displayName: 'Veritly Data',
  description: 'Inspect canonical project datasets, preparations, and durable data jobs.',
  minimumSupportedRelease: '0.30.0',
  logoUrl: 'https://cdn.activepieces.com/pieces/database.png',
  authors: ['mixinDennisBarzanoffMixin'],
  categories: [PieceCategory.PRODUCTIVITY],
  auth: PieceAuth.None(),
  actions: [query, agent, etls, listDatasets, getJob],
  triggers: [],
});
