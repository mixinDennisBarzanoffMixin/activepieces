import {
  BranchExecutionType,
  BranchOperator,
  FlowAction,
  FlowActionType,
  FlowOperationType,
  FlowTrigger,
  FlowTriggerType,
  RouterExecutionType,
  StepLocationRelativeToParent,
  UpdateActionRequest,
} from '@activepieces/shared';
import {
  CalendarDays,
  GitBranch,
  Layers,
  MoreHorizontal,
  Plus,
  Puzzle,
  Sparkles,
  Table2,
  Webhook,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { PieceSelector } from '@/app/builder/pieces-selector';
import {
  piecesApi,
  stepsHooks,
  PieceSelectorOperation,
} from '@/features/pieces';

function identity(step: FlowAction | FlowTrigger) {
  if (step.type === FlowActionType.ROUTER) return 'branch';
  if (step.type === FlowTriggerType.EMPTY) return 'empty';
  if (step.type !== FlowActionType.PIECE && step.type !== FlowTriggerType.PIECE)
    return 'community';
  if (
    step.type === FlowTriggerType.PIECE &&
    step.settings.pieceName === '@activepieces/piece-schedule' &&
    step.settings.triggerName === 'cron_expression'
  )
    return 'schedule';
  if (step.settings.pieceName === '@activepieces/piece-veritly-data') {
    if (
      step.type === FlowActionType.PIECE &&
      (step.settings.actionName === 'query_model' ||
        step.settings.actionName === 'ai_agent' ||
        step.settings.actionName === 'ask_person')
    )
      return step.settings.actionName;
    if (
      step.type === FlowTriggerType.PIECE &&
      (step.settings.triggerName === 'threshold' ||
        step.settings.triggerName === 'webhook')
    )
      return step.settings.triggerName;
  }
  if (
    step.type === FlowActionType.PIECE &&
    step.settings.pieceName === '@activepieces/piece-veritly-office' &&
    step.settings.actionName === 'write_summary'
  )
    return 'sheet';
  return 'community';
}

function summary(step: FlowAction | FlowTrigger) {
  if (step.type === FlowActionType.ROUTER) {
    const branch = step.settings.branches[0];
    const condition =
      branch?.branchType === BranchExecutionType.CONDITION
        ? branch.conditions[0]?.[0]
        : undefined;
    return condition
      ? [
          condition.firstValue,
          comparator(condition.operator),
          'secondValue' in condition ? condition.secondValue : '',
        ]
          .filter(Boolean)
          .join(' ')
      : 'Follow the matching condition';
  }
  if (step.type === FlowTriggerType.EMPTY) return 'Choose how this flow starts';
  if (step.type !== FlowActionType.PIECE && step.type !== FlowTriggerType.PIECE)
    return step.displayName;
  const input = step.settings.input;
  switch (identity(step)) {
    case 'schedule':
      return `${
        input.cronExpression === '0 * * * *'
          ? 'Every 60 minutes'
          : input.minutes
          ? `Every ${input.minutes} minutes`
          : 'Scheduled'
      } · ${input.timezone || 'UTC'}`;
    case 'query_model':
      return input.model
        ? `Published model · revision ${input.revision}`
        : 'Choose a published model';
    case 'ai_agent':
      return typeof input.prompt === 'string' && input.prompt
        ? input.prompt.split('\n')[0]
        : 'Analyse data and draft actions';
    case 'ask_person':
      return 'Wait for the runner’s answer';
    case 'sheet':
      return input.sheet
        ? `${input.sheet} · ${input.cell}`
        : 'Choose a Sheet destination';
    case 'threshold':
      return `${input.above === false ? 'Below' : 'Above'} ${
        input.value
      } · crossing only`;
    case 'webhook':
      return 'Authenticated incoming event';
    default:
      return (
        (step.type === FlowActionType.PIECE
          ? step.settings.actionName
          : step.settings.triggerName
        )?.replaceAll('_', ' ') || 'Configure connector'
      );
  }
}

function comparator(operator: BranchOperator | undefined) {
  if (!operator) return '';
  if (operator === BranchOperator.NUMBER_IS_LESS_THAN) return '<';
  if (operator === BranchOperator.NUMBER_IS_GREATER_THAN) return '>';
  if (operator === BranchOperator.NUMBER_IS_EQUAL_TO) return '=';
  return operator
    .toLowerCase()
    .replace(/^(text|boolean|date|list)_/, '')
    .replaceAll('_', ' ');
}

function Glyph(props: { step: FlowAction | FlowTrigger }) {
  const { stepMetadata: metadata } = stepsHooks.useStepMetadata({
    step: props.step,
  });
  const kind = identity(props.step);
  const icon = new Map([
    ['empty', CalendarDays],
    ['schedule', CalendarDays],
    ['branch', GitBranch],
    ['query_model', Layers],
    ['ai_agent', Sparkles],
    ['sheet', Table2],
    ['threshold', Layers],
    ['webhook', Webhook],
  ]);
  const Icon = icon.get(kind);
  if (Icon) return <Icon size={16} aria-hidden />;
  if (metadata?.logoUrl)
    return <img src={metadata.logoUrl} alt="" width={16} height={16} />;
  return <Puzzle size={16} aria-hidden />;
}

function Add(props: { parent: string; branch?: number; loop?: boolean }) {
  const [apply, version, select, readonly] = useBuilderStateContext((state) => [
    state.applyOperation,
    state.flowVersion,
    state.selectStepByName,
    state.readonly,
  ]);
  const [open, show] = useState(false);
  const [error, fail] = useState('');
  const selected = useBuilderStateContext((state) => state.selectedStep);
  useEffect(() => show(false), [selected]);
  const operation: Extract<
    PieceSelectorOperation,
    { type: FlowOperationType.ADD_ACTION }
  > =
    props.branch !== undefined
      ? {
          type: FlowOperationType.ADD_ACTION,
          actionLocation: {
            parentStep: props.parent,
            stepLocationRelativeToParent:
              StepLocationRelativeToParent.INSIDE_BRANCH,
            branchIndex: props.branch,
          },
        }
      : {
          type: FlowOperationType.ADD_ACTION,
          actionLocation: {
            parentStep: props.parent,
            stepLocationRelativeToParent: props.loop
              ? StepLocationRelativeToParent.INSIDE_LOOP
              : StepLocationRelativeToParent.AFTER,
          },
        };
  const location = operation.actionLocation;
  const add = async (kind: string) => {
    fail('');
    const name = `step_${crypto.randomUUID().replaceAll('-', '').slice(0, 8)}`;
    if (kind === 'branch') {
      apply({
        type: FlowOperationType.ADD_ACTION,
        request: {
          ...location,
          action: {
            name,
            type: FlowActionType.ROUTER,
            displayName: 'Branch',
            valid: false,
            settings: {
              executionType: RouterExecutionType.EXECUTE_FIRST_MATCH,
              branches: [
                {
                  branchName: 'Yes',
                  branchType: BranchExecutionType.CONDITION,
                  conditions: [
                    [
                      {
                        firstValue: '',
                        operator: BranchOperator.NUMBER_IS_LESS_THAN,
                        secondValue: '',
                      },
                    ],
                  ],
                },
                { branchName: 'No', branchType: BranchExecutionType.FALLBACK },
              ],
            },
          },
        },
      });
      select(name);
      show(false);
      return;
    }
    const piece =
      kind === 'sheet'
        ? '@activepieces/piece-veritly-office'
        : '@activepieces/piece-veritly-data';
    const metadata = await piecesApi
      .get({ name: piece })
      .catch(() => undefined);
    if (!metadata) {
      fail('Could not load this connector. Try again.');
      return;
    }
    const action = kind === 'sheet' ? 'write_summary' : kind;
    const prior = (
      step: FlowAction | FlowTrigger,
    ): FlowAction | FlowTrigger | undefined => {
      if (
        step.type === FlowActionType.PIECE &&
        step.settings.actionName ===
          (kind === 'sheet' ? 'ai_agent' : 'query_model')
      )
        return step;
      if (step.type === FlowActionType.ROUTER)
        return (
          step.children
            .filter((child) => child !== null)
            .map(prior)
            .find(Boolean) ||
          (step.nextAction && prior(step.nextAction))
        );
      return step.nextAction && prior(step.nextAction);
    };
    const source = prior(version.trigger);
    const input =
      kind === 'ai_agent'
        ? {
            query: source ? `{{${source.name}.id}}` : '',
            prompt: '',
            timeout: 24,
          }
        : kind === 'sheet'
        ? {
            agent: source ? `{{${source.name}.id}}` : '',
            file: '',
            sheet: '',
            cell: 'A1',
            mode: 'replace',
            revision: null,
          }
        : kind === 'ask_person'
        ? { question: '' }
        : { model: '', revision: 1, measures: [], dimensions: [] };
    const request: UpdateActionRequest = {
      name,
      displayName:
        kind === 'sheet'
          ? 'Write to Sheet'
          : kind === 'ai_agent'
          ? 'AI agent'
          : kind === 'ask_person'
          ? 'Ask a person'
          : 'Model query',
      type: FlowActionType.PIECE,
      valid: false,
      settings: {
        pieceName: piece,
        pieceVersion: metadata.version,
        actionName: action,
        input,
        propertySettings: {},
      },
    };
    apply({
      type: FlowOperationType.ADD_ACTION,
      request: { ...location, action: request },
    });
    select(name);
    show(false);
  };
  if (readonly) return <div className="flow-connector" />;
  return (
    <div className="flow-add">
      <button
        aria-label="Add step"
        className="flow-plus"
        onClick={() => show(!open)}
      >
        <Plus size={14} />
      </button>
      {open && (
        <div className="flow-menu">
          {['query_model', 'ai_agent', 'ask_person', 'sheet', 'branch'].map(
            (kind) => (
              <button key={kind} onClick={() => void add(kind)}>
                {
                  {
                    query_model: 'Model query',
                    ai_agent: 'AI agent',
                    ask_person: 'Ask a person',
                    sheet: 'Write to Sheet',
                    branch: 'Branch',
                  }[kind]
                }
              </button>
            ),
          )}
          <PieceSelector
            id={`connector-${props.parent}-${props.branch}`}
            operation={operation}
          >
            <button>Community connector…</button>
          </PieceSelector>
          {error && <p role="alert">{error}</p>}
        </div>
      )}
    </div>
  );
}

function Chain(props: { step: FlowAction | FlowTrigger }) {
  const [selected, select, apply, readonly] = useBuilderStateContext(
    (state) => [
      state.selectedStep,
      state.selectStepByName,
      state.applyOperation,
      state.readonly,
    ],
  );
  const step = props.step;
  return (
    <div className="flow-chain">
      <div
        className={`flow-node ${
          step.type === FlowActionType.ROUTER ? 'flow-decision' : ''
        } ${selected === step.name ? 'selected' : ''}`}
      >
        {step.type === FlowActionType.ROUTER && (
          <svg className="flow-outline" viewBox="0 0 260 96" aria-hidden>
            <path d="M130 1 L259 48 L130 95 L1 48 Z" />
          </svg>
        )}
        <button
          className="flow-node-body"
          onClick={() => select(step.name)}
          title={step.displayName}
        >
          <Glyph step={step} />
          <span>
            <strong>{step.displayName}</strong>
            <small>{summary(step)}</small>
          </span>
        </button>
        {!readonly && step.name !== 'trigger' && (
          <details className="flow-overflow">
            <summary aria-label={`Actions for ${step.displayName}`}>
              <MoreHorizontal size={16} />
            </summary>
            <div className="flow-menu">
              <button
                onClick={() =>
                  apply({
                    type: FlowOperationType.DELETE_ACTION,
                    request: { names: [step.name] },
                  })
                }
              >
                Delete step
              </button>
            </div>
          </details>
        )}
      </div>
      {step.type === FlowActionType.ROUTER && (
        <div className="flow-branches">
          {step.children.map((child, index) => (
            <div className="flow-chain" key={index}>
              <span className="flow-branch-label">
                {step.settings.branches[index].branchName}
              </span>
              <Add parent={step.name} branch={index} />
              {child ? (
                <Chain step={child} />
              ) : (
                <div className="flow-end">
                  {step.nextAction ? 'Continue' : 'End'}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
      {step.type === FlowActionType.LOOP_ON_ITEMS && (
        <div className="flow-loop">
          <span>For each item</span>
          <Add parent={step.name} loop />
          {step.firstLoopAction && <Chain step={step.firstLoopAction} />}
        </div>
      )}
      <Add parent={step.name} />
      {step.nextAction && <Chain step={step.nextAction} />}
    </div>
  );
}

export function VeritlyGraph() {
  const trigger = useBuilderStateContext((state) => state.flowVersion.trigger);
  return (
    <div className="flow-canvas">
      <Chain step={trigger} />
    </div>
  );
}

export const graph = { identity, summary, comparator, Glyph };
