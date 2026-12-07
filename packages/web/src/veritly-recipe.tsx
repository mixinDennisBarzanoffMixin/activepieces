import {
  FlowActionType,
  FlowTriggerType,
  FlowVersion,
  flowStructureUtil,
} from '@activepieces/shared';
import { useEffect } from 'react';
import { z } from 'zod';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';

const schema = z.object({
  veritly: z.object({
    recipe: z.object({
      id: z.string(),
      setup: z.array(
        z.object({
          step: z.string(),
          piece: z.string(),
          action: z.string(),
          field: z.string(),
          label: z.string(),
        }),
      ),
    }),
  }),
});

export function setup(input: { metadata: unknown; version: FlowVersion }) {
  const parsed = schema.safeParse(input.metadata);
  if (!parsed.success) return undefined;
  return parsed.data.veritly.recipe.setup.filter((field) => {
    const step = flowStructureUtil.getStep(field.step, input.version.trigger);
    if (
      !step ||
      (step.type !== FlowActionType.PIECE &&
        step.type !== FlowTriggerType.PIECE)
    )
      return false;
    if (
      step.settings.pieceName !== field.piece ||
      (step.type === FlowActionType.PIECE
        ? step.settings.actionName
        : step.settings.triggerName) !== field.action
    )
      return false;
    const value = step.settings.input[field.field];
    return (
      value === undefined ||
      value === null ||
      value === '' ||
      (Array.isArray(value) && value.length === 0)
    );
  });
}

export function VeritlyRecipe() {
  const [flow, version, select] = useBuilderStateContext((state) => [
    state.flow,
    state.flowVersion,
    state.selectStepByName,
  ]);
  const fields = setup({ metadata: flow.metadata, version });
  useEffect(() => {
    const field = setup({ metadata: flow.metadata, version })?.[0];
    if (!field) return;
    select(field.step);
    const focus = () => {
      const node = document.querySelector(
        `[data-flow-field="${CSS.escape(field.field)}"]`,
      );
      const control = node?.querySelector<HTMLElement>(
        'input:not([disabled]):not([aria-hidden="true"]), select:not([disabled]), textarea:not([disabled]), button[role="combobox"]:not([disabled]), [contenteditable="true"]',
      );
      if (!control) return;
      control.focus();
      observer.disconnect();
    };
    const observer = new MutationObserver(focus);
    observer.observe(document.body, { childList: true, subtree: true });
    focus();
    return () => observer.disconnect();
  }, [flow.id]);
  if (!fields) return null;
  return (
    <div className="flow-notice" aria-label="Recipe setup">
      {fields.length ? (
        <>
          <strong>Complete your recipe: </strong>
          {fields.map((field, index) => (
            <span key={`${field.step}:${field.field}`}>
              {index > 0 && ' · '}
              <button onClick={() => select(field.step)}>
                {field.label} (required)
              </button>
            </span>
          ))}
        </>
      ) : (
        'Recipe settings are ready.'
      )}{' '}
      Save before running. Scheduling stays off until you enable it.
    </div>
  );
}
