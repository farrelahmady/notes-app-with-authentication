export type GuardedTask<T> =
  | { status: "completed"; value: T }
  | { status: "skipped" };

export interface SubmitGuard {
  readonly locked: boolean;
  run<T>(task: () => Promise<T>): Promise<GuardedTask<T>>;
}

/**
 * Penjaga single-flight untuk submit form: panggilan kedua selama request
 * pertama masih berjalan diabaikan sehingga tidak ada request ganda.
 */
export function createSubmitGuard(): SubmitGuard {
  let locked = false;
  return {
    get locked() {
      return locked;
    },
    async run<T>(task: () => Promise<T>): Promise<GuardedTask<T>> {
      if (locked) {
        return { status: "skipped" };
      }
      locked = true;
      try {
        const value = await task();
        return { status: "completed", value };
      } finally {
        locked = false;
      }
    },
  };
}
