export type SessionExpiredListener = () => void;

const listeners = new Set<SessionExpiredListener>();

/**
 * Bus event client untuk 401 dari API terproteksi. Tidak menyimpan token,
 * session id, atau data apa pun di storage.
 */
export function subscribeSessionExpired(
  listener: SessionExpiredListener,
): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifySessionExpired(): void {
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // Kegagalan listener tidak boleh mengubah error API menjadi error lain.
    }
  }
}
