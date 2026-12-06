import { FlowTriggerType } from '@activepieces/shared';
import { useState } from 'react';

import { useBuilderStateContext } from '@/app/builder/builder-hooks';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { api } from '@/lib/api';

function Details(props: {
  url: string;
  secret: string | undefined;
  copy: (value: string) => void;
}) {
  return (
    <>
      <label className="text-sm">
        URL
        <input
          aria-label="Webhook URL"
          className="mt-1 w-full rounded border p-2"
          value={props.url}
          readOnly
        />
      </label>
      <Button variant="outline" onClick={() => props.copy(props.url)}>
        Copy URL
      </Button>
      {props.secret && (
        <>
          <label className="text-sm">
            Access key
            <input
              aria-label="Webhook access key"
              type="password"
              className="mt-1 w-full rounded border p-2"
              value={props.secret}
              readOnly
            />
          </label>
          <Button
            variant="outline"
            onClick={() => {
              if (props.secret) props.copy(props.secret);
            }}
          >
            Copy key
          </Button>
          <p className="text-sm text-muted-foreground">
            Copy this key now. It cannot be shown again.
          </p>
        </>
      )}
    </>
  );
}

function Access(props: { id: string; close: () => void }) {
  const [key, save] = useState<{ key: string; expires: string }>();
  const [busy, pending] = useState(false);
  const [error, fail] = useState(false);
  const url = `${window.location.origin}/activepieces/hooks/${props.id}`;
  const issue = () => {
    pending(true);
    fail(false);
    void api
      .post<{ key: string; expires: string }>(
        `/v1/veritly/hooks/${props.id}/rotate`,
      )
      .then(save)
      .catch(() => fail(true))
      .finally(() => pending(false));
  };
  const copy = (value: string) => {
    void navigator.clipboard.writeText(value).catch(() => fail(true));
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) props.close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Webhook access</DialogTitle>
          <DialogDescription>
            Publish the flow before sending events. Rotating invalidates the
            previous key. Keys expire after 30 days.
          </DialogDescription>
        </DialogHeader>
        <Details url={url} secret={key?.key} copy={copy} />
        {key && (
          <p className="text-sm text-muted-foreground">
            Expires {new Date(key.expires).toLocaleString()}.
          </p>
        )}
        <p className="text-sm text-muted-foreground">
          Include a unique event ID with each authenticated delivery.
        </p>
        <Button loading={busy} onClick={issue}>
          {key ? 'Rotate key' : 'Issue new key'}
        </Button>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            Could not issue or copy the key. Check your connection and try
            again.
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}

export function VeritlyHook(props: { editable: boolean }) {
  const [flow, version] = useBuilderStateContext((state) => [
    state.flow,
    state.flowVersion,
  ]);
  const [open, show] = useState(false);
  const trigger = version.trigger;
  if (
    !props.editable ||
    trigger.type !== FlowTriggerType.PIECE ||
    trigger.settings.pieceName !== '@activepieces/piece-veritly-data' ||
    trigger.settings.triggerName !== 'webhook'
  )
    return null;
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => show(true)}>
        Manage webhook key
      </Button>
      {open && <Access key={flow.id} id={flow.id} close={() => show(false)} />}
    </>
  );
}
