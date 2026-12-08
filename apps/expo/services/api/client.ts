import { Platform } from "react-native";
import type { Session } from "@/types/weave";
import { requestWithDeadline } from "./transport";

const localHost = Platform.OS === "web" && typeof window !== "undefined" && window.location.hostname
  ? `${window.location.protocol}//${window.location.hostname}:8000`
  : Platform.OS === "android" ? "http://10.0.2.2:8000" : "http://127.0.0.1:8000";

export const API_BASE_URL = (process.env.EXPO_PUBLIC_API_URL?.trim() || localHost).replace(/\/+$/, "");
export type SessionTokens = Pick<Session, "access_token" | "refresh_token">;

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export class ApiClient {
  constructor(
    private readonly getTokens: () => SessionTokens | null,
    private readonly refreshTokens: (tokens: SessionTokens) => Promise<SessionTokens | null>,
    private readonly baseUrl = API_BASE_URL,
  ) {}

  async request<T>(path: string, options: RequestInit = {}, authenticated = true): Promise<T> {
    const tokens = authenticated ? this.getTokens() : null;

    const send = (current: SessionTokens | null) => requestWithDeadline(async (signal) => {
      const headers = new Headers(options.headers);
      if (typeof options.body === "string" && !headers.has("content-type")) headers.set("content-type", "application/json");
      if (current) headers.set("authorization", `Bearer ${current.access_token}`);
      const response = await fetch(`${this.baseUrl}${path}`, { ...options, headers, signal });
      const body = await response.text();
      let data: unknown;
      try { data = body ? JSON.parse(body) : undefined; } catch { data = undefined; }
      return { response, data };
    }, options.signal);

    let result = await send(tokens);
    if ((result.response.status === 401 || (result.response.status === 403 && path === "/me")) && tokens) {
      const renewed = await this.refreshTokens(tokens);
      if (renewed) result = await send(renewed);
    }
    if (!result.response.ok) {
      const detail = result.data && typeof result.data === "object" && "detail" in result.data ? result.data.detail : undefined;
      const fallback = result.response.status === 422 ? "Check the information you entered." : "Request failed. Try again.";
      throw new ApiError(result.response.status, typeof detail === "string" ? detail : fallback);
    }
    if (result.data === undefined && result.response.status !== 204) {
      throw new ApiError(502, "Weave returned an unexpected response. Try again.");
    }
    return result.data as T;
  }
}
