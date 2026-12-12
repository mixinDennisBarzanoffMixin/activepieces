import type {
  IframeChildDriver,
  IframeFlush,
  IframeOpen,
  IframeInvoke,
  IframeVisibility,
} from '@veritly/iframe';
import { BehaviorSubject } from 'rxjs';

import type { VeritlyAutomationEditorProps } from './veritly-editor';

type Save = {
  path: string;
  run: () => Promise<void>;
};

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class ActivepiecesWorkspaceDriver
  implements IframeChildDriver<VeritlyAutomationEditorProps>
{
  readonly #current = new BehaviorSubject<
    IframeOpen<VeritlyAutomationEditorProps> | undefined
  >(undefined);
  readonly #theme = new BehaviorSubject<'light' | 'dark'>('light');
  readonly #visible = new BehaviorSubject(false);
  readonly #epoch = new BehaviorSubject(0);
  #save: Save | undefined;
  #ready: PromiseWithResolvers<void> | undefined;

  readonly subscribe = (watch: VoidFunction) => {
    const sub = this.#current.subscribe(watch);
    return () => sub.unsubscribe();
  };

  readonly current = () => this.#current.value;
  readonly theme = () => this.#theme.value;
  readonly visible = () => this.#visible.value;
  readonly epoch = () => this.#epoch.value;
  readonly changes = (watch: VoidFunction) => {
    const sub = this.#epoch.subscribe(watch);
    return () => sub.unsubscribe();
  };
  readonly listen = (watch: VoidFunction) => {
    const sub = this.#visible.subscribe(watch);
    return () => sub.unsubscribe();
  };
  readonly observe = (watch: VoidFunction) => {
    const sub = this.#theme.subscribe(watch);
    return () => sub.unsubscribe();
  };

  open(message: IframeOpen<VeritlyAutomationEditorProps>) {
    this.#validate(message.payload);
    this.appearance(message.payload.theme);
    this.#visible.next(true);
    this.#ready?.reject(
      new Error(
        `Automation ${this.#current.value?.path} was replaced before it loaded`,
      ),
    );
    this.#ready = Promise.withResolvers<void>();
    this.#save = undefined;
    this.#current.next(message);
    return this.#ready.promise;
  }

  async flush(message: IframeFlush) {
    if (!this.#save || this.#save.path !== message.path) {
      throw new Error(
        `Activepieces editor has no flush handler for ${message.path}`,
      );
    }
    await this.#save.run();
  }

  async invoke(message: IframeInvoke) {
    if (message.method === 'refresh') {
      const current = this.#current.value;
      if (!current || current.path !== message.path)
        throw new Error('The flow changed. Reopen it.');
      const client = await import('@/app/query-client');
      if (current !== this.#current.value)
        throw new Error('The flow changed. Reopen it.');
      this.#ready = Promise.withResolvers<void>();
      this.#save = undefined;
      client.queryClient.removeQueries({
        queryKey: ['veritly-flow', current.payload.flowId],
      });
      this.#epoch.next(this.#epoch.value + 1);
      return this.#ready.promise;
    }
    if (message.method === 'run') {
      // The invoke reopens the editor, so the button may mount after this call.
      window.sessionStorage.setItem('veritly-run', '1');
      window.dispatchEvent(new Event('veritly-run'));
      return;
    }
    if (message.method !== 'appearance')
      throw new Error('Unknown flow editor operation');
    this.appearance(message.payload);
  }

  visibility(message: IframeVisibility) {
    if (message.path !== this.#current.value?.path) return;
    this.#visible.next(message.visible);
  }

  private appearance(theme: unknown) {
    if (theme !== 'light' && theme !== 'dark')
      throw new Error('Invalid flow editor appearance');
    this.#theme.next(theme);
  }

  register(
    message: IframeOpen<VeritlyAutomationEditorProps>,
    run: (() => Promise<void>) | undefined,
  ) {
    if (message.request !== this.#current.value?.request) return;
    if (!run) {
      if (this.#save?.path === message.path) this.#save = undefined;
      return;
    }
    this.#save = { path: message.path, run };
    this.#ready?.resolve();
    this.#ready = undefined;
  }

  fail(message: IframeOpen<VeritlyAutomationEditorProps>, error: Error) {
    if (message.request !== this.#current.value?.request) return;
    this.#ready?.reject(error);
    this.#ready = undefined;
  }

  dispose() {
    this.#ready?.reject(
      new Error('Activepieces iframe workspace was disposed'),
    );
    this.#ready = undefined;
    this.#save = undefined;
    this.#current.next(undefined);
    this.#visible.next(false);
  }

  #validate(value: unknown): asserts value is VeritlyAutomationEditorProps {
    if (!record(value)) {
      throw new Error('Activepieces iframe payload is not an object');
    }
    if (typeof value.flowId !== 'string' || !value.flowId) {
      throw new Error('Activepieces iframe payload has no flowId');
    }
    if (typeof value.projectId !== 'string' || !value.projectId) {
      throw new Error('Activepieces iframe payload has no projectId');
    }
    if (typeof value.path !== 'string' || !value.path) {
      throw new Error('Activepieces iframe payload has no path');
    }
    if (value.name !== undefined && typeof value.name !== 'string') {
      throw new Error('Activepieces iframe payload has an invalid name');
    }
    const version = (item: unknown) =>
      record(item) &&
      typeof item.version === 'string' &&
      typeof item.number === 'number';
    if (
      value.history !== undefined &&
      !(
        record(value.history) &&
        version(value.history) &&
        (value.history.previous === undefined ||
          version(value.history.previous))
      )
    ) {
      throw new Error('Activepieces iframe payload has invalid history');
    }
  }
}
