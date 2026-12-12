import { IframeChildBridge } from '@veritly/iframe';
import React, {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
} from 'react';
import { ErrorBoundary } from 'react-error-boundary';

import { ActivepiecesWorkspaceDriver } from './veritly-workspace-driver';

const Editor = lazy(() => {
  return import('./veritly-editor');
});

type Props = {
  origin: string;
  frame: string;
};

export default function VeritlyAutomationWorkspace(props: Props) {
  const [driver] = useState(() => new ActivepiecesWorkspaceDriver());
  const current = useSyncExternalStore(driver.subscribe, driver.current);
  const theme = useSyncExternalStore(driver.observe, driver.theme);
  const active = useSyncExternalStore(driver.listen, driver.visible);
  const epoch = useSyncExternalStore(driver.changes, driver.epoch);
  useEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark');
    document.documentElement.style.colorScheme = theme;
  }, [theme]);

  useEffect(() => {
    const bridge = new IframeChildBridge({
      frame: props.frame,
      origin: props.origin,
      driver,
      window,
    });
    bridge.start();
    return () => {
      bridge.dispose();
      driver.dispose();
    };
  }, [driver, props.frame, props.origin]);

  const register = useCallback(
    (run: (() => Promise<void>) | undefined) => {
      if (!current) return;
      driver.register(current, run);
    },
    [current, driver]
  );

  const failed = useCallback(
    (error: Error) => {
      if (current) driver.fail(current, error);
    },
    [current, driver]
  );

  if (!current) {
    return (
      <div className="bg-background flex h-screen w-screen items-center justify-center text-sm text-muted-foreground">
        Waiting for an automation
      </div>
    );
  }

  return (
    <ErrorBoundary
      key={`${current.request}:${epoch}`}
      onError={(error) =>
        failed(error instanceof Error ? error : new Error(String(error)))
      }
      fallback={
        <div
          role="alert"
          className="flex h-screen items-center justify-center text-sm text-destructive"
        >
          Couldn't open the flow. Reload the page to try again.
        </div>
      }
    >
      <Suspense
        fallback={
          <div
            role="status"
            className="flex h-screen items-center justify-center text-sm text-muted-foreground"
          >
            Loading flow editor…
          </div>
        }
      >
        <Editor
          {...current.payload}
          active={active}
          register={register}
          failed={failed}
        />
      </Suspense>
    </ErrorBoundary>
  );
}
