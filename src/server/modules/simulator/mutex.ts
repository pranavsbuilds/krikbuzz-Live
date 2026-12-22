/**
 * Per-key in-process async mutex to serialize concurrent deliveries for the same matchId.
 */
export class KeyedMutex {
  private queues = new Map<string, Promise<unknown>>();

  async run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    const next = prev.then(
      () => fn(),
      () => fn(),
    );
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(key, tail);

    try {
      return await next;
    } finally {
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    }
  }
}
