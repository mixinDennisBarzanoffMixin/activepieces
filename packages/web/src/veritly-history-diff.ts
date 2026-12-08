import { PieceMetadataModel } from '@activepieces/pieces-framework';
import {
  FlowActionType,
  flowStructureUtil,
  FlowTriggerType,
  FlowVersion,
  isNil,
  Step,
} from '@activepieces/shared';

import type { StepChangeKind } from '@/app/builder/flow-canvas/step-change';

export type Field = { label: string; before?: string; after?: string };
export type StepChange = {
  id: string;
  kind: StepChangeKind;
  before?: Step;
  after?: Step;
};

/** AP reuses a freed step name, so a different piece or action under one name is a replacement. */
function identity(step: Step) {
  if (step.type === FlowActionType.PIECE)
    return `${step.type}:${step.settings.pieceName}:${step.settings.actionName}`;
  if (step.type === FlowTriggerType.PIECE)
    return `${step.type}:${step.settings.pieceName}:${step.settings.triggerName}`;
  return step.type;
}

/** Marks are keyed by step name per side, because a replaced step is Removed on one and Added on the other. */
export function compare(before: FlowVersion, after: FlowVersion) {
  const prior = flowStructureUtil.getAllSteps(before.trigger);
  const current = flowStructureUtil.getAllSteps(after.trigger);
  const match = (rows: Step[], step: Step) =>
    rows.find(
      (row) => row.name === step.name && identity(row) === identity(step)
    );
  const kept = prior
    .filter((row) => match(current, row))
    .map((row) => row.name);
  const order = current
    .filter((row) => match(prior, row))
    .map((row) => row.name);
  const changes: StepChange[] = [
    ...current.flatMap((step): StepChange[] => {
      const old = match(prior, step);
      if (!old) return [{ id: step.name, kind: 'Added', after: step }];
      const moved = kept.indexOf(step.name) !== order.indexOf(step.name);
      if (!moved && !fields(old, step, before, after).length) return [];
      return [{ id: step.name, kind: 'Edited', before: old, after: step }];
    }),
    ...prior
      .filter((step) => !match(current, step))
      .map(
        (step): StepChange => ({
          id: step.name,
          kind: 'Removed',
          before: step,
        })
      ),
  ];
  const marks = (side: 'before' | 'after') =>
    new Map(
      changes
        .filter((item) => item[side])
        .map((item) => [item.id, item.kind] as const)
    );
  return { changes, before: marks('before'), after: marks('after') };
}

const hidden = ['sampleData', 'propertySettings', 'pieceName', 'inputUiInfo'];

function words(key: string) {
  const text = key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .toLowerCase();
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Turns `{{step_1['body']}}` into the step's own name, and connections into theirs. */
function readable(value: string, flow: FlowVersion) {
  const steps = flowStructureUtil.getAllSteps(flow.trigger);
  return value.replace(/\{\{(.*?)\}\}/g, (match, inner: string) => {
    const connection = inner.match(/^connections\[['"](.+?)['"]\]$/);
    if (connection) return `Connection “${connection[1]}”`;
    const name = inner.match(/^[A-Za-z_]\w*/)?.[0];
    const step = steps.find((row) => row.name === name);
    if (!name || !step) return match;
    const path = inner
      .slice(name.length)
      .replace(/\[['"]?(.*?)['"]?\]/g, '.$1')
      .split('.')
      .filter(Boolean);
    return `‹${[step.displayName, ...path].join(' › ')}›`;
  });
}

function schedule(cron: string) {
  const parts = cron.split(' ');
  if (!/^\d+$/.test(parts[0]) || !/^\d+$/.test(parts[1])) return cron;
  if (parts.slice(2).join(' ') !== '* * *') return cron;
  return `Every day at ${parts[1].padStart(2, '0')}:${parts[0].padStart(
    2,
    '0'
  )}`;
}

function flatten(
  value: unknown,
  label: string,
  flow: FlowVersion,
  out: Map<string, string>
) {
  if (isNil(value) || value === '') return;
  if (typeof value === 'boolean') {
    out.set(label, value ? 'On' : 'Off');
    return;
  }
  if (typeof value === 'string' || typeof value === 'number') {
    out.set(label, readable(String(value), flow));
    return;
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item !== 'object')) {
      if (value.length)
        out.set(
          label,
          value.map((item) => readable(String(item), flow)).join(', ')
        );
      return;
    }
    value.forEach((item, index) =>
      flatten(item, `${label} ${index + 1}`, flow, out)
    );
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  Object.entries(value).forEach(([key, item]) =>
    flatten(item, `${label} · ${words(key)}`, flow, out)
  );
}

function describe(
  step: Step,
  flow: FlowVersion,
  piece: PieceMetadataModel | undefined
) {
  const out = new Map<string, string>([['Step name', step.displayName]]);
  if ('skip' in step && step.skip) out.set('Skipped', 'Yes');
  const operation =
    step.type === FlowActionType.PIECE
      ? piece?.actions[step.settings.actionName ?? '']
      : step.type === FlowTriggerType.PIECE
      ? piece?.triggers[step.settings.triggerName ?? '']
      : undefined;
  const props = operation?.props;
  if (step.type === FlowActionType.CODE) {
    out.set('Code', step.settings.sourceCode.code);
    if (step.settings.sourceCode.packageJson !== '{}')
      out.set('Dependencies', step.settings.sourceCode.packageJson);
  }
  Object.entries(step.settings)
    .filter(([key]) => !hidden.includes(key) && key !== 'sourceCode')
    .forEach(([key, value]) => {
      if (key === 'input') {
        Object.entries(typeof value === 'object' && value ? value : {}).forEach(
          ([name, item]) => {
            const label =
              name === 'auth'
                ? 'Connection'
                : props?.[name]?.displayName ?? words(name);
            if (name === 'cronExpression' && typeof item === 'string') {
              out.set(label, schedule(item));
              return;
            }
            const option = choices(props?.[name]).find(
              (choice) => choice.value === item
            );
            flatten(option ? option.label : item, label, flow, out);
          }
        );
        return;
      }
      if (key === 'branches' && step.type === FlowActionType.ROUTER) {
        step.settings.branches.forEach((branch, index) => {
          const rule =
            'conditions' in branch
              ? branch.conditions
                  .map((group) =>
                    group
                      .map((item) =>
                        [
                          readable(String(item.firstValue), flow),
                          words(item.operator ?? '').toLowerCase(),
                          'secondValue' in item
                            ? readable(String(item.secondValue), flow)
                            : '',
                        ]
                          .join(' ')
                          .trim()
                      )
                      .join(' and ')
                  )
                  .join(', or ')
              : 'Otherwise';
          out.set(`Branch ${index + 1}`, `${branch.branchName}: ${rule}`);
        });
        return;
      }
      const label =
        {
          pieceVersion: 'Connector version',
          actionName: 'Action',
          triggerName: 'Trigger',
          errorHandlingOptions: 'On error',
          executionType: 'Routing',
          items: 'Items to loop over',
        }[key] ?? words(key);
      if (key === 'executionType') {
        out.set(
          label,
          value === 'EXECUTE_FIRST_MATCH'
            ? 'First matching branch'
            : 'Every matching branch'
        );
        return;
      }
      if ((key === 'actionName' || key === 'triggerName') && operation) {
        out.set(label, operation.displayName);
        return;
      }
      flatten(value, label, flow, out);
    });
  return out;
}

/** The fixed options of a dropdown, so a stored value reads as its label. */
function choices(prop: unknown): { label: string; value: unknown }[] {
  if (!prop || typeof prop !== 'object' || !('options' in prop)) return [];
  const list = prop.options;
  if (!list || typeof list !== 'object' || !('options' in list)) return [];
  return Array.isArray(list.options) ? list.options : [];
}

/** The settings that differ; a step on one side only lists everything it had. */
export function fields(
  before: Step | undefined,
  after: Step | undefined,
  prior: FlowVersion,
  current: FlowVersion,
  pieces: { before?: PieceMetadataModel; after?: PieceMetadataModel } = {}
): Field[] {
  const left = before
    ? describe(before, prior, pieces.before)
    : new Map<string, string>();
  const right = after
    ? describe(after, current, pieces.after)
    : new Map<string, string>();
  // The heading already names a step that exists on one side only.
  const skip = before && after ? [] : ['Step name', 'Connector version'];
  return [...new Set([...left.keys(), ...right.keys()])]
    .filter(
      (label) => !skip.includes(label) && left.get(label) !== right.get(label)
    )
    .map((label) => ({
      label,
      before: left.get(label),
      after: right.get(label),
    }));
}
