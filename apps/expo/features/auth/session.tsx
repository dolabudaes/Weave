import React, { type ReactNode } from "react";
import { ApiClient, ApiError, type SessionTokens } from "@/services/api/client";
import { storage } from "@/services/storage/storage";
import type { Session, WeaveUser } from "@/types/weave";

type SessionContextValue = {
  api: ApiClient;
  loading: boolean;
  startupError: string;
  retry: () => void;
  session: SessionTokens | null;
  user: WeaveUser | null;
  logout: () => Promise<void>;
  saveSession: (session: Session) => Promise<void>;
  refreshMe: () => Promise<void>;
};

const SessionContext = React.createContext<SessionContextValue | null>(null);
const SESSION_KEY = "weave_session";

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = React.useState(true);
  const [startupError, setStartupError] = React.useState("");
  const [session, setSession] = React.useState<SessionTokens | null>(null);
  const [user, setUser] = React.useState<WeaveUser | null>(null);
  const tokens = React.useRef<SessionTokens | null>(null);
  const previousTokens = React.useRef<SessionTokens | null>(null);
  const writes = React.useRef(Promise.resolve());
  const pending = React.useRef<{ tokens: SessionTokens; result: Promise<SessionTokens | null> } | null>(null);

  const persist = React.useCallback((next: SessionTokens | null) => {
    const write = writes.current.catch(() => undefined).then(() =>
      next ? storage.setItem(SESSION_KEY, JSON.stringify(next)) : storage.removeItem(SESSION_KEY),
    );
    writes.current = write;
    return write;
  }, []);

  const logout = React.useCallback(async () => {
    tokens.current = null;
    previousTokens.current = null;
    setSession(null);
    setUser(null);
    setStartupError("");
    await persist(null);
  }, [persist]);

  const saveSession = React.useCallback(async (next: Session) => {
    const credentials = { access_token: next.access_token, refresh_token: next.refresh_token };
    await persist(credentials);
    previousTokens.current = null;
    tokens.current = credentials;
    setSession(credentials);
    setUser(next.user);
  }, [persist]);

  const api = React.useMemo(() => {
    const client: ApiClient = new ApiClient(
      () => tokens.current,
      (stale) => {
        if (tokens.current !== stale) {
          return Promise.resolve(previousTokens.current === stale ? tokens.current : null);
        }
        if (pending.current?.tokens === stale) return pending.current.result;

        const result = (async () => {
          try {
            const form = new FormData();
            form.append("refresh_token", stale.refresh_token);
            const renewed = await client.request<Session>("/auth/refresh", { method: "POST", body: form }, false);
            if (tokens.current !== stale) return null;
            const credentials = { access_token: renewed.access_token, refresh_token: renewed.refresh_token };
            await persist(credentials);
            if (tokens.current !== stale) return null;
            previousTokens.current = stale;
            tokens.current = credentials;
            setSession(credentials);
            setUser(renewed.user);
            return credentials;
          } catch (error) {
            if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
              if (tokens.current === stale) await logout();
              return null;
            }
            throw error;
          } finally {
            if (pending.current?.tokens === stale) pending.current = null;
          }
        })();
        pending.current = { tokens: stale, result };
        return result;
      },
    );
    return client;
  }, [logout, persist]);

  const refreshMe = React.useCallback(async () => {
    const previous = tokens.current;
    if (!previous) return;
    const nextUser = await api.request<WeaveUser>("/me");
    if (tokens.current === previous || previousTokens.current === previous) setUser(nextUser);
  }, [api]);

  const retry = React.useCallback(() => {
    setLoading(true);
    setStartupError("");
    void (async () => {
      try {
        const raw = await storage.getItem(SESSION_KEY);
        if (!raw) return;
        let saved: Partial<SessionTokens> | null;
        try {
          saved = JSON.parse(raw);
        } catch {
          saved = null;
        }
        if (!saved?.access_token || !saved.refresh_token) {
          await logout();
          return;
        }
        const credentials = { access_token: saved.access_token, refresh_token: saved.refresh_token };
        tokens.current = credentials;
        setSession(credentials);
        await refreshMe();
      } catch (error) {
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) {
          await logout().catch(() => undefined);
        } else {
          setStartupError("Weave couldn't restore your session. Check your connection and try again.");
        }
      } finally {
        setLoading(false);
      }
    })();
  }, [logout, refreshMe]);

  React.useEffect(retry, [retry]);

  return (
    <SessionContext.Provider value={{ api, loading, logout, refreshMe, retry, saveSession, session, startupError, user }}>
      {children}
    </SessionContext.Provider>
  );
}

export function useSession() {
  const value = React.useContext(SessionContext);
  if (!value) throw new Error("useSession must be used within SessionProvider");
  return value;
}
