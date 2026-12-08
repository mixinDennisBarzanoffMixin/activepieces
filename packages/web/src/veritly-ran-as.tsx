import { useQuery } from '@tanstack/react-query';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { flowRunsApi } from '@/features/flow-runs';

/** Who the displayed run executed as, as recorded at its dispatch. */
export function VeritlyRanAs(props: { people: Record<string, string> }) {
  const run = useBuilderStateContext((state) => state.run);
  // Live progress events carry no identity, so read it from the stored run.
  const detail = useQuery({
    queryKey: ['veritly-ran-as', run?.id, run?.status],
    enabled: Boolean(run),
    queryFn: () => {
      if (!run) throw new Error('Missing run');
      return flowRunsApi.getPopulated(run.id);
    },
  });
  if (!run || !detail.data) return null;
  const names = detail.data.runners
    ?.map((id) => props.people[id] || id)
    .join(', ');
  return (
    <span className="text-xs text-muted-foreground">
      Ran as {names || 'Unknown'}
    </span>
  );
}
