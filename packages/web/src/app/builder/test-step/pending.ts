function key(flow: string) {
  return `flow-step-tests:${flow}`;
}

export const pendingTests = {
  read(flow: string) {
    const value = sessionStorage.getItem(key(flow));
    if (!value) return [];
    const data: unknown = JSON.parse(value);
    if (!data || typeof data !== 'object' || Array.isArray(data))
      throw new Error('Invalid pending step tests');
    const entries: [string, unknown][] = Object.entries(data);
    return entries.map(([step, run]) => {
      if (typeof run !== 'string') throw new Error('Invalid pending step test');
      return { step, run };
    });
  },
  write(flow: string, step: string, run?: string) {
    const entries = this.read(flow).filter((entry) => entry.step !== step);
    if (run) entries.push({ step, run });
    if (!entries.length) return sessionStorage.removeItem(key(flow));
    sessionStorage.setItem(
      key(flow),
      JSON.stringify(
        Object.fromEntries(entries.map((entry) => [entry.step, entry.run])),
      ),
    );
  },
};
