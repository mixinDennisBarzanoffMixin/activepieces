import { FlowRunStatus } from '@activepieces/shared';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { z } from 'zod';

import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { api } from '@/lib/api';

const schema = z.object({
  question: z
    .object({
      id: z.string(),
      step: z.string(),
      text: z.string(),
      choices: z.array(z.string()),
    })
    .nullable(),
});

function Answer(props: {
  run: string;
  question: { id: string; text: string; choices: string[] };
  editable: boolean;
  busy: boolean;
}) {
  const key = `flow-answer:${props.run}:${props.question.id}`;
  const [draft, write] = useState(() => sessionStorage.getItem(key) || '');
  const fence = useRef(false);
  const action = useMutation({
    mutationFn: async () => {
      if (fence.current || !props.editable || !draft.trim()) return;
      fence.current = true;
      await api
        .post(`/v1/veritly/runs/${props.run}/answer`, {
          question: props.question.id,
          answer: draft,
        })
        .then((result) => {
          if (
            !z.object({ accepted: z.literal(true) }).safeParse(result).success
          )
            throw new Error('The question is no longer waiting.');
          sessionStorage.removeItem(key);
          write('');
        })
        .catch((err: unknown) => {
          fence.current = false;
          throw err;
        });
    },
  });
  return (
    <div className="flow-question" role="group" aria-label="Flow question">
      <p>{props.question.text}</p>
      {props.editable ? (
        <>
          <label htmlFor={`answer-${props.question.id}`}>Your answer</label>
          {props.question.choices.length > 0 && (
            <div
              className="flow-actions"
              role="group"
              aria-label="Suggested answers"
            >
              {props.question.choices.map((choice) => (
                <Button
                  variant="outline"
                  key={choice}
                  type="button"
                  disabled={action.isPending || fence.current}
                  onClick={() => {
                    write(choice);
                    sessionStorage.setItem(key, choice);
                  }}
                >
                  {choice}
                </Button>
              ))}
            </div>
          )}
          <Textarea
            id={`answer-${props.question.id}`}
            maxLength={4000}
            rows={3}
            value={draft}
            disabled={action.isPending || fence.current}
            onChange={(event) => {
              write(event.target.value);
              sessionStorage.setItem(key, event.target.value);
            }}
          />
          <div className="flow-actions">
            <Button
              disabled={
                props.busy || action.isPending || fence.current || !draft.trim()
              }
              type="button"
              onClick={() => action.mutate()}
            >
              {action.isPending
                ? 'Answering…'
                : fence.current
                ? 'Answered'
                : 'Answer'}
            </Button>
          </div>
          {action.isError && (
            <p role="alert">
              Could not send your answer. Your draft is retained. Try again.
            </p>
          )}
        </>
      ) : (
        <p>Only the flow runner can answer. Viewing only.</p>
      )}
    </div>
  );
}

export function VeritlyQuestion(props: {
  run: string;
  step: string;
  status: string;
  editable: boolean;
  active: boolean;
  busy: boolean;
}) {
  const result = useQuery({
    queryKey: ['flow-question', props.run],
    enabled: props.active && props.status === FlowRunStatus.PAUSED,
    queryFn: async () =>
      schema.parse(await api.get(`/v1/veritly/runs/${props.run}/question`)),
    refetchInterval:
      props.active && props.status === FlowRunStatus.PAUSED ? 1000 : false,
  });
  if (props.status !== FlowRunStatus.PAUSED) return null;
  const question = result.data?.question;
  if (!question || question.step !== props.step) return null;
  return <Answer key={question.id} {...props} question={question} />;
}
