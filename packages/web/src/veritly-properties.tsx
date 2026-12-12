import { PiecePropertyMap, Property } from '@activepieces/pieces-framework';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext } from 'react';
import { useFormContext } from 'react-hook-form';

import { Properties } from '@/app/builder/extensions';
import { GenericPropertiesForm } from '@/app/builder/piece-properties/generic-properties-form';

import { catalog } from './veritly-catalog';
import { VeritlyHook } from './veritly-hook';

const Context = createContext<{
  project: string;
  services: { data: string; office: string };
} | null>(null);

function dropdown(input: {
  label: string;
  required: boolean;
  rows: { id: string; name: string }[];
}) {
  return Property.StaticDropdown({
    displayName: input.label,
    required: input.required,
    options: {
      options: input.rows.map((row) => ({ label: row.name, value: row.id })),
    },
  });
}

function Form(props: Properties) {
  const context = useContext(Context);
  if (!context) throw new Error('Missing workspace catalog');
  const form = useFormContext();
  const native = props.dynamicPropsInfo?.pieceName.startsWith(
    '@activepieces/piece-veritly-',
  );
  const action = props.dynamicPropsInfo?.actionOrTriggerName;
  const office =
    props.dynamicPropsInfo?.pieceName === '@activepieces/piece-veritly-office';
  const input = form.watch('settings.input');
  const models = useQuery({
    queryKey: ['veritly-models', context.project],
    queryFn: ({ signal }) =>
      catalog.models({
        project: context.project,
        base: context.services.data,
        signal,
      }),
    enabled:
      native &&
      ['query_model', 'threshold', 'refresh_data'].includes(action || ''),
  });
  const datasets = useQuery({
    queryKey: ['veritly-datasets', context.project],
    queryFn: ({ signal }) =>
      catalog.datasets({
        project: context.project,
        base: context.services.data,
        signal,
      }),
    enabled: native && ['refresh_data', 'import_csv'].includes(action || ''),
  });
  const reports = useQuery({
    queryKey: ['veritly-reports', context.project],
    queryFn: ({ signal }) =>
      catalog.reports({
        project: context.project,
        base: context.services.data,
        signal,
      }),
    enabled: native && action === 'export_report',
  });
  const files = useQuery({
    queryKey: ['veritly-sheets', context.project],
    queryFn: ({ signal }) =>
      catalog.files({
        project: context.project,
        base: context.services.office,
        kind: 'cell',
        signal,
      }),
    enabled: office && Boolean(props.props.file),
  });
  const docs = useQuery({
    queryKey: ['veritly-docs', context.project],
    queryFn: ({ signal }) =>
      catalog.files({
        project: context.project,
        base: context.services.office,
        kind: 'word',
        signal,
      }),
    enabled: native && action === 'write_query_doc',
  });
  const book = files.data?.find((row) => row.id === input?.file);
  const sheets = useQuery({
    queryKey: ['veritly-worksheets', context.project, book?.id, book?.revision],
    queryFn: ({ signal }) => {
      if (!book) throw new Error('Choose a workbook');
      return catalog.sheets({
        project: context.project,
        base: context.services.office,
        file: book.id,
        revision: book.revision,
        signal,
      });
    },
    enabled: office && Boolean(book),
    gcTime: 0,
  });
  const published = useQuery({
    queryKey: ['veritly-published-model', context.project, input?.model],
    queryFn: ({ signal }) => {
      if (typeof input?.model !== 'string') throw new Error('Choose a model');
      return catalog.model({
        project: context.project,
        base: context.services.data,
        id: input.model,
        signal,
      });
    },
    enabled:
      native &&
      Boolean(models.data?.some((row) => row.model.id === input?.model)),
  });
  if (!native) return <GenericPropertiesForm {...props} />;
  const model = published.data;
  const resources =
    input?.kind === 'model'
      ? (models.data || []).map((row) => ({
          id: row.model.id,
          name: row.model.name,
          revision: row.published_revision,
        }))
      : datasets.data || [];
  const report = reports.data?.find((row) => row.id === input?.id);
  const fields: PiecePropertyMap = {
    ...props.props,
    ...(office && props.props.file
      ? {
          file: dropdown({
            label: 'Workbook',
            required: true,
            rows: (files.data || []).map((row) => ({
              id: row.id,
              name: row.path,
            })),
          }),
          sheet: dropdown({
            label: 'Worksheet',
            required: true,
            rows: sheets.data || [],
          }),
        }
      : {}),
    ...(action === 'write_query_doc'
      ? {
          doc: dropdown({
            label: 'Doc',
            required: true,
            rows: (docs.data || []).map((row) => ({
              id: row.id,
              name: row.path,
            })),
          }),
        }
      : {}),
    ...(props.props.model
      ? {
          model: dropdown({
            label: 'Published model',
            required: true,
            rows: (models.data || []).map((row) => row.model),
          }),
        }
      : {}),
    ...(props.props.measures
      ? {
          measures: Property.StaticMultiSelectDropdown({
            displayName: 'Measures',
            required: true,
            options: {
              options: (model?.model.measures || []).map((row) => ({
                label: row.name,
                value: row.id,
              })),
            },
          }),
        }
      : {}),
    ...(props.props.dimensions
      ? {
          dimensions: Property.StaticMultiSelectDropdown({
            displayName: 'Group by',
            required: false,
            options: {
              options: (model?.fields || []).map((row) => ({
                label: row.name,
                value: row.id,
              })),
            },
          }),
        }
      : {}),
    ...(props.props.measure
      ? {
          measure: dropdown({
            label: 'Measure',
            required: true,
            rows: model?.model.measures || [],
          }),
        }
      : {}),
    ...(action === 'refresh_data'
      ? {
          id: dropdown({
            label: input?.kind === 'model' ? 'Published model' : 'Dataset',
            required: true,
            rows: resources,
          }),
        }
      : {}),
    ...(action === 'import_csv'
      ? {
          id: Property.StaticDropdown({
            displayName: 'Existing table (optional)',
            description:
              'Leave this blank to create a table. Choose an existing CSV table to replace or add rows instead.',
            required: false,
            options: {
              options: [
                { label: 'Use this step’s own table', value: '' },
                ...(datasets.data || []).map((row) => ({
                  label: row.name,
                  value: row.id,
                })),
              ],
            },
          }),
        }
      : {}),
    ...(action === 'export_report'
      ? {
          id: dropdown({
            label: 'Report',
            required: true,
            rows: (reports.data || []).map((row) => ({
              id: row.id,
              name: row.spec.title,
            })),
          }),
          page: dropdown({
            label: 'Report page',
            required: false,
            rows: (report?.spec.definition.pages || []).map((row) => ({
              id: row.id,
              name: row.title,
            })),
          }),
        }
      : {}),
  };
  const set = (key: string, value: unknown) =>
    form.setValue(`settings.input.${key}`, value, {
      shouldDirty: true,
      shouldValidate: true,
    });
  return (
    <>
      {action === 'webhook' && <VeritlyHook editable={!props.disabled} />}
      {[models, datasets, reports, files, docs, sheets, published].some(
        (query) => query.isError,
      ) && (
        <p role="alert" className="text-sm text-destructive">
          Could not load workspace resources. Check access and reopen this step.
        </p>
      )}
      <GenericPropertiesForm
        key={JSON.stringify([
          model?.model.id,
          model?.published_revision,
          book?.id,
          report?.id,
          resources.find((row) => row.id === input?.id)?.id,
        ])}
        {...props}
        props={fields}
        onValueChange={(event) => {
          props.onValueChange?.(event);
          if (event.propertyName === 'model') {
            set(
              'revision',
              models.data?.find((row) => row.model.id === event.value)
                ?.published_revision,
            );
            if (fields.measures) set('measures', []);
            if (fields.dimensions) set('dimensions', []);
            if (fields.measure) set('measure', '');
          }
          if (event.propertyName === 'kind') {
            set('id', '');
            set('revision', undefined);
          }
          if (office && event.propertyName === 'file') {
            set('sheet', '');
            set(
              'revision',
              files.data?.find((row) => row.id === event.value)?.revision,
            );
          }
          if (event.propertyName === 'id' && action === 'refresh_data')
            set(
              'revision',
              resources.find((row) => row.id === event.value)?.revision,
            );
          if (event.propertyName === 'id' && action === 'export_report') {
            set(
              'revision',
              reports.data?.find((row) => row.id === event.value)?.revision,
            );
            set('page', '');
          }
        }}
      />
    </>
  );
}

const VeritlyProperties = { Provider: Context.Provider, Form };
export { VeritlyProperties };
