"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import type { SessionUser } from "../../lib/api/types.ts";
import {
  buildCurrentRelativePath,
  createSessionExpiryController,
} from "../../lib/auth/session-expiry.ts";
import { subscribeSessionExpired } from "../../lib/auth/session-events.ts";

export type SessionStatus =
  | "authenticated"
  | "redirecting"
  | "unauthenticated";

export interface SessionContextValue {
  user: SessionUser | null;
  status: SessionStatus;
  /**
   * Membersihkan state pengguna in-memory dan membatalkan sinyal request yang
   * masih berjalan sehingga konten terproteksi langsung unmount.
   */
  clearSession: () => void;
  /**
   * Sinyal AbortController aktif untuk panggilan data terproteksi. Sinyal
   * di-abort saat sesi dibersihkan/kedaluwarsa agar data yang masih dimuat
   * dihentikan dan hasilnya diabaikan.
   */
  getSignal: () => AbortSignal;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export interface SessionProviderProps {
  initialUser: SessionUser | null;
  children?: ReactNode;
}

/**
 * Provider sesi area terproteksi. User hanya disimpan di React state
 * (tanpa token/session id dan tanpa storage). Saat user kosong, children
 * tidak dirender. Event sesi kedaluwarsa dari klien API ditangani terpusat
 * dengan dedupe redirect ke /login?reason=session_expired&next=<path aman>.
 */
export function SessionProvider({
  initialUser,
  children,
}: SessionProviderProps) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();

  const [user, setUser] = useState<SessionUser | null>(initialUser);
  const [status, setStatus] = useState<SessionStatus>(
    initialUser ? "authenticated" : "unauthenticated",
  );

  const userRef = useRef<SessionUser | null>(initialUser);
  const routerRef = useRef(router);
  routerRef.current = router;
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  const searchRef = useRef(searchParams);
  searchRef.current = searchParams;

  const controllerRef = useRef<AbortController | null>(null);

  const abortInFlight = useCallback(() => {
    if (controllerRef.current) {
      controllerRef.current.abort();
      controllerRef.current = null;
    }
  }, []);

  const getSignal = useCallback(() => {
    if (!controllerRef.current) {
      controllerRef.current = new AbortController();
    }
    return controllerRef.current.signal;
  }, []);

  const clearSession = useCallback(() => {
    userRef.current = null;
    setUser(null);
    setStatus("unauthenticated");
    abortInFlight();
  }, [abortInFlight]);

  const expiryControllerRef = useRef<ReturnType<
    typeof createSessionExpiryController
  > | null>(null);
  if (expiryControllerRef.current === null) {
    expiryControllerRef.current = createSessionExpiryController({
      getCurrentPath: () =>
        buildCurrentRelativePath(
          pathnameRef.current,
          searchRef.current?.toString() ?? "",
        ),
      clearSession: () => {
        userRef.current = null;
        setUser(null);
        setStatus("redirecting");
        abortInFlight();
      },
      redirect: (destination) => {
        routerRef.current.replace(destination);
        routerRef.current.refresh();
      },
    });
  }

  useEffect(() => {
    return subscribeSessionExpired(() => {
      if (!userRef.current) {
        return;
      }
      expiryControllerRef.current?.expire();
    });
  }, []);

  const value = useMemo<SessionContextValue>(
    () => ({
      user,
      status,
      clearSession,
      getSignal,
    }),
    [user, status, clearSession, getSignal],
  );

  return (
    <SessionContext.Provider value={value}>
      {user ? children : null}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const context = useContext(SessionContext);
  if (!context) {
    throw new Error("useSession harus dipakai di dalam SessionProvider.");
  }
  return context;
}

export default SessionProvider;
