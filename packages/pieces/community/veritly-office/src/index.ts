import { createPiece, PieceAuth } from '@activepieces/pieces-framework';
import { PieceCategory } from '@activepieces/shared';
import { downloadDocument } from './lib/actions/download-document';
import { summary } from './lib/actions/write-summary';
import { queryDoc } from './lib/actions/write-query-doc';
import { newRowAdded } from './lib/triggers/new-row-added';
import { rowChanged } from './lib/triggers/row-changed';

export const veritlyOffice = createPiece({
  displayName: 'Veritly Sheets & Docs',
  description: 'Trigger flows from Veritly sheet changes, write query results to Docs and export refreshed live documents.',
  minimumSupportedRelease: '0.30.0',
  logoUrl: 'https://cdn.activepieces.com/pieces/google-sheets.png',
  authors: ['mixinDennisBarzanoffMixin'],
  categories: [PieceCategory.PRODUCTIVITY],
  auth: PieceAuth.None(),
  actions: [queryDoc, summary, downloadDocument],
  triggers: [newRowAdded, rowChanged],
});
