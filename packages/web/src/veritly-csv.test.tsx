import { Property } from '@activepieces/pieces-framework';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { FormProvider, useForm } from 'react-hook-form';
import { expect, it, vi } from 'vitest';

import type { Properties } from '@/app/builder/extensions';

import { VeritlyProperties } from './veritly-properties';

vi.mock('@/app/builder/piece-properties/generic-properties-form', () => ({
  GenericPropertiesForm: (props: Properties) =>
    createElement('output', null, JSON.stringify(props.props)),
}));
vi.mock('./veritly-hook', () => ({ VeritlyHook: () => null }));

function Form() {
  const form = useForm({ defaultValues: { settings: { input: { url: '' } } } });
  return (
    <FormProvider {...form}>
      <VeritlyProperties.Form
        props={{
          file: Property.File({
            displayName: 'CSV file from an earlier step',
            required: false,
          }),
          id: Property.ShortText({
            displayName: 'Existing dataset',
            required: false,
          }),
        }}
        dynamicPropsInfo={{
          pieceName: '@activepieces/piece-veritly-data',
          actionOrTriggerName: 'import_csv',
          pieceVersion: '0.3.0',
        }}
        prefix="settings.input"
        disabled={false}
      />
    </FormProvider>
  );
}

it('CSV setup preserves the file input, offers an optional target and adds no workbook or worksheet', () => {
  const view = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <VeritlyProperties.Provider
        value={{
          project: 'project',
          services: { data: '/data', office: '/office' },
        }}
      >
        <Form />
      </VeritlyProperties.Provider>
    </QueryClientProvider>,
  );
  expect(view).toContain('CSV file from an earlier step');
  expect(view).toContain('FILE');
  expect(view).toContain('Existing table (optional)');
  expect(view).toContain('Use this step');
  expect(view).not.toContain('Workbook');
  expect(view).not.toContain('Worksheet');
});
