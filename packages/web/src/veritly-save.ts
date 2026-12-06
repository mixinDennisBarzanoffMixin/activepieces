type Store = {
  getState(): { saving: boolean };
  subscribe(watch: (state: { saving: boolean }) => void): VoidFunction;
};

export class ActivepiecesSave {
  constructor(private store: Store) {}

  readonly protect = (event: BeforeUnloadEvent) => {
    const active = document.activeElement;
    const editing = active instanceof HTMLElement && active.isContentEditable;
    if (active instanceof HTMLElement) active.blur();
    if (!editing && !this.store.getState().saving) return;
    event.preventDefault();
    event.returnValue = '';
  };

  async flush() {
    if (document.querySelector('[role="dialog"][data-state="open"] form')) {
      throw new Error('Finish or close the open dialog before saving.');
    }
    const active = document.activeElement;
    if (active instanceof HTMLElement) active.blur();
    await new Promise<void>((done) => setTimeout(done, 0));
    if (!this.store.getState().saving) return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        stop();
        reject(new Error('Could not save your flow. Reconnect and try again.'));
      }, 4_500);
      const stop = this.store.subscribe((state) => {
        if (state.saving) return;
        clearTimeout(timer);
        stop();
        resolve();
      });
    });
  }
}
