import { useQuery } from '@tanstack/react-query';
import { strict } from '@veritly/contracts/zod';
import { z } from 'zod';

const receipt = z.object({ id: z.string().uuid(), session: z.string() });

export function VeritlyTools(props: {
  project: string;
  output: unknown;
  active: boolean;
  running: boolean;
}) {
  const task = receipt.safeParse(props.output);
  const tools = useQuery({
    queryKey: [
      'veritly-task',
      props.project,
      task.success ? task.data.id : undefined,
      props.running,
    ],
    enabled: task.success && props.active,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      if (!task.success) throw new Error('Missing AI task');
      const res = await fetch(
        `/api/projects/${encodeURIComponent(props.project)}/workflows/tasks/${
          task.data.id
        }`,
        {
          credentials: 'include',
          signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
          headers: { 'x-veritly-project-id': props.project },
        },
      );
      if (!res.ok) throw new Error('Could not load AI activity');
      return strict.WorkflowAgentProgress.parse(await res.json());
    },
    refetchInterval: props.active && props.running ? 1000 : false,
  });
  if (!task.success) return null;
  return (
    <div className="flow-tools">
      {tools.data?.tools.map((tool) => (
        <div className="flow-tool" key={tool.id}>
          <span>{tool.name.replaceAll('_', ' ')}</span>
          <span>
            {tool.state === 'succeeded'
              ? 'Succeeded'
              : tool.state === 'failed'
              ? 'Failed'
              : tool.state === 'running'
              ? 'Running'
              : 'Queued'}
          </span>
          {tool.started !== null && (
            <span>
              {Math.max(
                0,
                (tool.finished === null ? Date.now() / 1000 : tool.finished) -
                  tool.started,
              ).toFixed(1)}{' '}
              s
            </span>
          )}
        </div>
      ))}
      {tools.isError && (
        <p role="status">
          Reconnecting AI activity…{' '}
          <button onClick={() => void tools.refetch()}>Try again</button>
        </p>
      )}
    </div>
  );
}
