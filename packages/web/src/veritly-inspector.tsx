import {
  BranchCondition,
  BranchExecutionType,
  BranchOperator,
  FlowAction,
  FlowActionType,
  FlowOperationType,
  FlowTrigger,
  FlowTriggerType,
  FlowStatus,
  FlowVersionState,
  RouterAction,
  RouterActionSettingsWithValidation,
  flowStructureUtil,
} from '@activepieces/shared';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useContext, useState } from 'react';

import {
  BuilderStateContext,
  useBuilderStateContext,
} from '@/app/builder/builder-hooks';
import { PieceSelector } from '@/app/builder/pieces-selector';
import { StepSettingsContainer } from '@/app/builder/step-settings';
import { StepSettingsProvider } from '@/app/builder/step-settings/step-settings-context';
import { flowsApi } from '@/features/flows';
import { piecesApi, piecesHooks, formUtils } from '@/features/pieces';

import { catalog } from './veritly-catalog';
import { graph } from './veritly-graph';
import { VeritlyHook } from './veritly-hook';
import { VeritlyInput } from './veritly-input';
import { VeritlyPreview } from './veritly-preview';
import { setup } from './veritly-recipe';
import { ActivepiecesSave } from './veritly-save';

const zones = ['UTC', ...Intl.supportedValuesOf('timeZone')].map((zone) => (
  <option key={zone}>{zone}</option>
));

function Timezone(props: { value: string; change: (value: string) => void }) {
  return (
    <label className="flow-field">
      Time zone
      <select
        value={props.value}
        onChange={(event) => props.change(event.target.value)}
      >
        {zones}
      </select>
    </label>
  );
}

function Community(props: { step: FlowAction | FlowTrigger }) {
  const { pieceModel: piece } = piecesHooks.usePieceModelForStepSettings({
    name: props.step.settings.pieceName,
    version: props.step.settings.pieceVersion,
    enabled:
      props.step.type === FlowActionType.PIECE ||
      props.step.type === FlowTriggerType.PIECE,
  });
  if (
    (props.step.type === FlowActionType.PIECE ||
      props.step.type === FlowTriggerType.PIECE) &&
    !piece
  )
    return <p>Loading connector…</p>;
  return (
    <StepSettingsProvider
      key={`${props.step.name}-${piece?.version}`}
      selectedStep={props.step}
      pieceModel={piece}
    >
      <StepSettingsContainer />
    </StepSettingsProvider>
  );
}

function Branch(props: { step: RouterAction; editable: boolean }) {
  const apply = useBuilderStateContext((state) => state.applyOperation);
  const branch = props.step.settings.branches[0];
  if (
    props.step.settings.branches.length !== 2 ||
    branch.branchType !== BranchExecutionType.CONDITION ||
    branch.conditions.length !== 1 ||
    branch.conditions[0].length !== 1
  )
    return <Community step={props.step} />;
  const condition = branch.conditions[0][0];
  const update = (key: string, value: string) => {
    const parsed = BranchCondition.parse({ ...condition, [key]: value });
    const settings = {
      ...props.step.settings,
      branches: [
        { ...branch, conditions: [[parsed]] },
        props.step.settings.branches[1],
      ],
    };
    apply({
      type: FlowOperationType.UPDATE_ACTION,
      request: {
        ...props.step,
        settings,
        valid: RouterActionSettingsWithValidation.safeParse(settings).success,
      },
    });
  };
  return (
    <fieldset disabled={!props.editable} className="flow-form">
      <label className="flow-field">
        Left operand
        <VeritlyInput
          value={condition.firstValue}
          change={(value) => update('firstValue', value)}
        />
      </label>
      <label className="flow-field">
        Condition
        <select
          value={condition.operator}
          onChange={(event) => update('operator', event.target.value)}
        >
          {Object.values(BranchOperator).map((value) => (
            <option key={value} value={value}>
              {graph.comparator(value)}
            </option>
          ))}
        </select>
      </label>
      {'secondValue' in condition && (
        <label className="flow-field">
          Right operand
          <VeritlyInput
            value={condition.secondValue}
            change={(value) => update('secondValue', value)}
          />
        </label>
      )}
      <p>
        Yes follows the matching condition. No follows the other branch. Empty
        branches end without running their actions.
      </p>
    </fieldset>
  );
}

function Native(props: NativeProps) {
  const store = useContext(BuilderStateContext);
  if (!store) throw new Error('Missing flow store');
  const [apply, flow, trigger] = useBuilderStateContext((state) => [
    state.applyOperation,
    state.flow,
    state.flowVersion.trigger,
  ]);
  const [error, fail] = useState('');
  const [busy, pending] = useState(false);
  const step = props.step;
  const { pieceModel: piece } = piecesHooks.usePieceModelForStepSettings({
    name: step.settings.pieceName,
    version: step.settings.pieceVersion,
    enabled:
      step.type === FlowActionType.PIECE || step.type === FlowTriggerType.PIECE,
  });
  const kind = graph.identity(step);
  const input: Record<string, unknown> =
    step.type === FlowTriggerType.PIECE || step.type === FlowActionType.PIECE
      ? step.settings.input
      : {};
  const models = useQuery({
    queryKey: ['veritly-models', props.project],
    queryFn: ({ signal }) =>
      catalog.models({
        project: props.project,
        base: props.services.data,
        signal,
      }),
    enabled: kind === 'query_model' || kind === 'threshold',
  });
  const model = useQuery({
    queryKey: ['veritly-model', props.project, input.model],
    queryFn: ({ signal }) => {
      if (typeof input.model !== 'string' || !input.model)
        throw new Error('Choose a model');
      return catalog.model({
        project: props.project,
        base: props.services.data,
        id: input.model,
        signal,
      });
    },
    enabled:
      (kind === 'query_model' || kind === 'threshold') && Boolean(input.model),
  });
  const files = useQuery({
    queryKey: ['veritly-sheets', props.project],
    queryFn: ({ signal }) =>
      catalog.files({
        project: props.project,
        base: props.services.office,
        signal,
      }),
    enabled: kind === 'sheet',
  });
  const book = files.data?.find((row) => row.id === input.file);
  const sheets = useQuery({
    queryKey: ['veritly-worksheets', props.project, book?.id, book?.revision],
    queryFn: ({ signal }) => {
      if (!book) throw new Error('Choose a workbook.');
      return catalog.sheets({
        project: props.project,
        base: props.services.office,
        file: book.id,
        revision: book.revision,
        signal,
      });
    },
    enabled: kind === 'sheet' && Boolean(book),
    gcTime: 0,
  });
  const update = (
    key: string,
    value: unknown,
    fields: Record<string, unknown> = {},
  ) => {
    if (
      step.type !== FlowTriggerType.PIECE &&
      step.type !== FlowActionType.PIECE
    )
      return;
    const settings = {
      ...step.settings,
      input: { ...input, ...fields, [key]: value },
    };
    if (!piece) {
      fail('The connector is still loading. Try again.');
      return;
    }
    const schema = formUtils.buildPieceSchema(
      step.type,
      (step.type === FlowActionType.PIECE
        ? step.settings.actionName
        : step.settings.triggerName) || '',
      piece,
    );
    const valid = schema.safeParse({ ...step, settings }).success;
    if (step.type === FlowTriggerType.PIECE)
      apply({
        type: FlowOperationType.UPDATE_TRIGGER,
        request: { ...step, settings, valid },
      });
    if (step.type === FlowActionType.PIECE)
      apply({
        type: FlowOperationType.UPDATE_ACTION,
        request: { ...step, settings, valid },
      });
  };
  const change = async (target: string) => {
    fail('');
    const name =
      target === 'schedule'
        ? '@activepieces/piece-schedule'
        : '@activepieces/piece-veritly-data';
    const piece = await piecesApi.get({ name }).catch(() => undefined);
    if (!piece) {
      fail('Could not load trigger. Try again.');
      return;
    }
    apply({
      type: FlowOperationType.UPDATE_TRIGGER,
      request: {
        name: 'trigger',
        displayName:
          target === 'schedule'
            ? 'Schedule'
            : target === 'webhook'
            ? 'Webhook'
            : 'Threshold',
        type: FlowTriggerType.PIECE,
        valid: target !== 'threshold',
        settings: {
          pieceName: name,
          pieceVersion: piece.version,
          triggerName: target === 'schedule' ? 'cron_expression' : target,
          propertySettings: {},
          input:
            target === 'schedule'
              ? { cronExpression: '0 * * * *', timezone: 'UTC' }
              : target === 'threshold'
              ? {
                  model: '',
                  revision: 1,
                  measure: '',
                  above: true,
                  value: 0,
                  minutes: 5,
                  timezone: 'UTC',
                }
              : {},
        },
      },
    });
  };
  const field = (key: string, label: string, type = 'text') => (
    <label className="flow-field" key={key}>
      {label}
      <VeritlyInput
        type={type}
        required
        readOnly={key === 'revision'}
        value={
          typeof input[key] === 'string' || typeof input[key] === 'number'
            ? input[key]
            : ''
        }
        change={(value) =>
          update(
            key,
            type === 'number'
              ? value === ''
                ? Number.NaN
                : Number(value)
              : value,
          )
        }
      />
    </label>
  );
  const array = (
    key: string,
    label: string,
    options: { id: string; name: string }[],
  ) => (
    <label className="flow-field">
      {label}
      <select
        multiple
        value={Array.isArray(input[key]) ? input[key] : []}
        onChange={(event) =>
          update(
            key,
            Array.from(event.target.selectedOptions).map(
              (option) => option.value,
            ),
          )
        }
      >
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </label>
  );
  const timezone = (
    <Timezone
      value={typeof input.timezone === 'string' ? input.timezone : 'UTC'}
      change={(value) => update('timezone', value)}
    />
  );
  const receipt = (key: string, label: string, action: string) => (
    <label className="flow-field">
      {label}
      <select
        value={typeof input[key] === 'string' ? input[key] : ''}
        onChange={(event) => update(key, event.target.value)}
      >
        <option value="">Choose a step</option>
        {flowStructureUtil
          .getAllSteps(trigger)
          .filter(
            (row) =>
              row.type === FlowActionType.PIECE &&
              row.settings.actionName === action,
          )
          .map((row) => (
            <option key={row.name} value={`{{${row.name}.id}}`}>
              {row.displayName}
            </option>
          ))}
      </select>
    </label>
  );
  return (
    <fieldset disabled={!props.editable || busy} className="flow-form">
      {step.name === 'trigger' && (
        <div role="group" aria-label="Trigger type" className="flow-segments">
          {['schedule', 'webhook', 'threshold'].map((target) => (
            <button
              key={target}
              aria-pressed={kind === target}
              onClick={() => void change(target)}
            >
              {target[0].toUpperCase() + target.slice(1)}
            </button>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="flow-error">
          {error}
        </p>
      )}
      {step.name === 'trigger' && step.type !== FlowTriggerType.EMPTY && (
        <label className="flow-check">
          <input
            type="checkbox"
            disabled={
              Boolean(
                setup({
                  metadata: flow.metadata,
                  version: store.getState().flowVersion,
                }),
              ) &&
              (store.getState().flowVersion.state !== FlowVersionState.LOCKED ||
                Boolean(
                  setup({
                    metadata: flow.metadata,
                    version: store.getState().flowVersion,
                  })?.length,
                ))
            }
            checked={flow.status === 'ENABLED'}
            onChange={(event) => {
              const enabled = event.target.checked;
              pending(true);
              fail('');
              void new ActivepiecesSave(store)
                .flush()
                .then(() =>
                  enabled
                    ? flowsApi.update(flow.id, {
                        type: FlowOperationType.LOCK_AND_PUBLISH,
                        request: { status: FlowStatus.ENABLED },
                      })
                    : flowsApi.update(flow.id, {
                        type: FlowOperationType.CHANGE_STATUS,
                        request: { status: FlowStatus.DISABLED },
                      }),
                )
                .then((value) => {
                  const state = store.getState();
                  state.setFlow(value);
                  state.setVersion(value.version, false);
                  state.setReadOnly(!props.editable);
                  state.selectStepByName(step.name);
                })
                .catch(() =>
                  fail(
                    'Could not change activation. Complete the step settings and try again.',
                  ),
                )
                .finally(() => pending(false));
            }}
          />
          {kind === 'schedule'
            ? 'Run on schedule'
            : kind === 'webhook'
            ? 'Enable webhook'
            : 'Watch threshold'}
        </label>
      )}
      {kind === 'schedule' && step.type !== FlowTriggerType.EMPTY && (
        <>
          {typeof input.cronExpression === 'string' &&
          !/^(0|\*\/\d+) \* \* \* \*$/.test(input.cronExpression) ? (
            <label className="flow-field">
              Schedule (cron)
              <VeritlyInput
                required
                value={input.cronExpression}
                change={(value) => update('cronExpression', value)}
              />
              <small>
                Minute, hour, day of month, month, day of week. For example, 0 9
                * * 1 runs Mondays at 09:00.
              </small>
            </label>
          ) : (
            <label className="flow-field">
              Every
              <div className="flow-inline">
                <VeritlyInput
                  type="number"
                  min={1}
                  max={60}
                  value={
                    input.cronExpression === '0 * * * *'
                      ? 60
                      : typeof input.cronExpression === 'string'
                      ? Number(input.cronExpression.match(/\*\/(\d+)/)?.[1])
                      : typeof input.minutes === 'number'
                      ? input.minutes
                      : ''
                  }
                  change={(value) => {
                    const minutes = value === '' ? Number.NaN : Number(value);
                    if (
                      !Number.isInteger(minutes) ||
                      minutes < 1 ||
                      minutes > 60
                    ) {
                      fail('Choose 1–60 minutes.');
                      return;
                    }
                    fail('');
                    update(
                      'cronExpression',
                      minutes === 60 ? '0 * * * *' : `*/${minutes} * * * *`,
                    );
                  }}
                />
                <span>minutes</span>
              </div>
            </label>
          )}
          {timezone}
        </>
      )}
      {kind === 'webhook' && (
        <>
          <label className="flow-field">
            Webhook URL
            <input
              readOnly
              value={`${window.location.origin}/activepieces/hooks/${flow.id}`}
            />
          </label>
          <VeritlyHook editable={props.editable} />
          <p>Bearer key authentication · event IDs deduplicate deliveries.</p>
        </>
      )}
      {(kind === 'query_model' || kind === 'threshold') && (
        <>
          <label className="flow-field" data-flow-field="model">
            Published model
            <select
              value={typeof input.model === 'string' ? input.model : ''}
              onChange={(event) => {
                const row = models.data?.find(
                  (row) => row.model.id === event.target.value,
                );
                if (!row) return;
                update('model', row.model.id, {
                  revision: row.published_revision,
                  measures: [],
                  dimensions: [],
                  measure: '',
                });
              }}
            >
              <option value="">Choose a published model</option>
              {models.data?.map((row) => (
                <option key={row.model.id} value={row.model.id}>
                  {row.model.name}
                </option>
              ))}
            </select>
          </label>
          {(models.isError || model.isError) && (
            <p role="alert" className="flow-error">
              The published model is unavailable. Check its source and your
              access.{' '}
              <button
                onClick={() => {
                  void models.refetch();
                  void model.refetch();
                }}
              >
                Try again
              </button>
            </p>
          )}
          {!models.isLoading && !models.isError && !models.data?.length && (
            <p role="alert">
              Publish a model in the Model tab, then refresh this list.
            </p>
          )}
          <details>
            <summary>Advanced</summary>
            {field('revision', 'Published version', 'number')}
            <small>
              Uses the latest published version when you choose a model.
            </small>
          </details>
          {kind === 'query_model' ? (
            <>
              {array('measures', 'Measures', model.data?.model.measures || [])}
              {array('dimensions', 'Group by', model.data?.fields || [])}
              <VeritlyPreview
                key={JSON.stringify([
                  input.model,
                  input.revision,
                  input.measures,
                  input.dimensions,
                ])}
                project={props.project}
                base={props.services.data}
                input={input}
              />
            </>
          ) : (
            <>
              <label className="flow-field">
                Measure
                <select
                  value={typeof input.measure === 'string' ? input.measure : ''}
                  onChange={(event) => update('measure', event.target.value)}
                >
                  <option value="">Choose a measure</option>
                  {model.data?.model.measures.map((row) => (
                    <option key={row.id} value={row.id}>
                      {row.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="flow-field">
                Condition
                <select
                  value={String(input.above)}
                  onChange={(event) =>
                    update('above', event.target.value === 'true')
                  }
                >
                  <option value="true">Above</option>
                  <option value="false">Below</option>
                </select>
              </label>
              {field('value', 'Threshold', 'number')}
              {field('minutes', 'Check every (minutes)', 'number')}
              {timezone}
              <p>
                Runs on a false-to-true crossing. Enabling starts a new
                baseline; current matches do not fire.
              </p>
            </>
          )}
        </>
      )}
      {kind === 'ask_person' && (
        <label className="flow-field">
          Question
          <VeritlyInput
            multiline
            rows={5}
            maxLength={4000}
            value={typeof input.question === 'string' ? input.question : ''}
            change={(value) => update('question', value)}
          />
          <span>
            The runner answers in the run timeline. The answer is available to
            later steps.
          </span>
        </label>
      )}
      {kind === 'ai_agent' && (
        <>
          {receipt('query', 'Model query', 'query_model')}
          {field('timeout', 'Answer timeout (hours)', 'number')}
          <label className="flow-field">
            Instructions
            <VeritlyInput
              multiline
              rows={6}
              value={typeof input.prompt === 'string' ? input.prompt : ''}
              change={(value) => update('prompt', value)}
            />
          </label>
          <label className="flow-field">
            Permitted tools
            <input readOnly value="Originating owner’s workspace tools" />
          </label>
          <p>
            Uses the originating owner’s permissions and workspace AI credits.
          </p>
        </>
      )}
      {kind === 'sheet' && (
        <>
          {receipt('agent', 'AI task', 'ai_agent')}
          <label className="flow-field" data-flow-field="file">
            Workbook
            <select
              value={typeof input.file === 'string' ? input.file : ''}
              onChange={(event) =>
                update('file', event.target.value, {
                  sheet: '',
                  revision: null,
                })
              }
            >
              <option value="">Choose a workbook</option>
              {files.data?.map((row) => (
                <option key={row.id} value={row.id}>
                  {row.path}
                </option>
              ))}
            </select>
          </label>
          {files.isError && (
            <p role="alert">
              Could not load workbooks.{' '}
              <button onClick={() => void files.refetch()}>Try again</button>
            </p>
          )}
          <label className="flow-field">
            Sheet
            <select
              value={typeof input.sheet === 'string' ? input.sheet : ''}
              disabled={!book || sheets.isPending}
              onChange={(event) => update('sheet', event.target.value)}
            >
              <option value="">
                {sheets.isFetching ? 'Loading sheets…' : 'Choose a sheet'}
              </option>
              {sheets.data?.map((row) => (
                <option key={row.id} value={row.name}>
                  {row.name}
                </option>
              ))}
            </select>
          </label>
          {sheets.isError && (
            <p role="alert">
              Could not load sheets.{' '}
              <button onClick={() => void sheets.refetch()}>Try again</button>
            </p>
          )}
          {field('cell', 'Starting cell')}
          <label className="flow-field">
            Write mode
            <select
              value={typeof input.mode === 'string' ? input.mode : ''}
              onChange={(event) => update('mode', event.target.value)}
            >
              <option value="" disabled>
                Choose a write mode
              </option>
              <option value="replace">Replace cell text</option>
              <option value="append_text">Append to cell text</option>
            </select>
          </label>
          <label className="flow-field">
            Expected revision
            <select
              value={
                input.revision === null ? 'current' : String(input.revision)
              }
              onChange={(event) =>
                update(
                  'revision',
                  event.target.value === 'current'
                    ? null
                    : Number(event.target.value),
                )
              }
            >
              <option value="current">Current when the run starts</option>
              {book && (
                <option value={book.revision}>
                  Pin revision {book.revision}
                </option>
              )}
            </select>
          </label>
          <small>
            Writes literal text, up to 4,000 characters total. Append accepts
            empty or text cells; formulas and other value types require Replace.
            Every write checks the workbook revision before saving.
          </small>
        </>
      )}
      {step.name === 'trigger' && (
        <PieceSelector
          id="trigger-community"
          operation={{ type: FlowOperationType.UPDATE_TRIGGER }}
        >
          <button className="flow-secondary">Community trigger…</button>
        </PieceSelector>
      )}
    </fieldset>
  );
}

export function VeritlyInspector(props: NativeProps & { close: () => void }) {
  const kind = graph.identity(props.step);
  return (
    <aside className="flow-inspector" aria-label="Step settings">
      <header>
        <graph.Glyph step={props.step} />
        <strong>{props.step.displayName}</strong>
        <button aria-label="Close inspector" onClick={props.close}>
          <X size={16} />
        </button>
      </header>
      {props.step.type === FlowActionType.ROUTER ? (
        <Branch
          key={props.step.name}
          step={props.step}
          editable={props.editable}
        />
      ) : kind === 'community' ? (
        <Community step={props.step} />
      ) : (
        <Native key={props.step.name} {...props} />
      )}
    </aside>
  );
}

type NativeProps = {
  step: FlowAction | FlowTrigger;
  editable: boolean;
  project: string;
  services: { data: string; office: string };
};
