import { createContext } from 'react';

export type StepChangeKind = 'Added' | 'Removed' | 'Edited';

/** Set by a read-only comparison view: which steps changed and which one is open. */
export const StepChangeContext = createContext<
  { marks: Map<string, StepChangeKind>; selected: string | null } | undefined
>(undefined);

export const stepChangeStyle = {
  Added: {
    variant: 'success',
    border: '!border-2 !border-success-500',
    mark: '+',
  },
  Removed: {
    variant: 'error',
    border: '!border-2 !border-dashed !border-destructive-500',
    mark: '−',
  },
  Edited: {
    variant: 'warning',
    border: '!border-2 !border-amber-500',
    mark: '~',
  },
} as const;
