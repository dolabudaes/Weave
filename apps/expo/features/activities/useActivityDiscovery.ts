import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { useAppActive } from "@/components/motion/useMotion";
import { useSession } from "@/features/auth/session";
import type { Activity } from "./models";

export type ActivityOrder = "recommended" | "soon" | "nearby";
type Snapshot = { key: string; items: Activity[]; error: string; hasMore: boolean; nextOffset: number };

export function useActivityDiscovery({ interest = "", search = "", order = "recommended", limit = 14, enabled = true, from, to }: {
  interest?: string; search?: string; order?: ActivityOrder; limit?: number; enabled?: boolean; from?: string; to?: string;
} = {}) {
  const { api, user } = useSession();
  const active = useAppActive();
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const latest = useRef<Snapshot>(undefined);
  const request = useRef<AbortController>(undefined);
  const focused = useRef(false);
  const revision = useRef(0);
  const [loadingMore, setLoadingMore] = useState(false);
  const bounds = `${from ? `&from_at=${encodeURIComponent(from)}` : ""}${to ? `&to_at=${encodeURIComponent(to)}` : ""}`;
  const path = `/activities?interest=${encodeURIComponent(interest)}&q=${encodeURIComponent(search)}&sort=${order}${bounds}`;
  const key = `${user?.id}:${path}:${limit}`;

  const commit = useCallback((next: Snapshot) => {
    latest.current = next;
    setSnapshot(next);
  }, []);

  const refresh = useCallback(async (append = false) => {
    if (!enabled || !active || !focused.current || request.current) return;
    const previous = latest.current?.key === key ? latest.current : undefined;
    if (append && !previous?.hasMore) return;
    const retained = previous?.items.length ?? 0;
    const pageSize = append ? limit : Math.max(limit, retained);
    const offset = append ? previous?.nextOffset ?? retained : 0;
    const controller = new AbortController();
    const version = revision.current;
    request.current = controller;
    if (append) setLoadingMore(true);
    try {
      const rows = await api.request<Activity[]>(`${path}&limit=${Math.min(pageSize + 1, 100)}&offset=${offset}`, {
        signal: controller.signal,
      });
      if (controller.signal.aborted || revision.current !== version) return;
      const page = rows.slice(0, pageSize);
      const merged = append ? [...previous!.items, ...page] : page;
      commit({ key, error: "", nextOffset: offset + page.length, hasMore: rows.length > pageSize && merged.length < 96,
        items: [...new Map(merged.map((item) => [item.id, item])).values()] });
    } catch (failure) {
      if (controller.signal.aborted || revision.current !== version) return;
      commit({ key, items: previous?.items ?? [], hasMore: previous?.hasMore ?? false, nextOffset: previous?.nextOffset ?? 0,
        error: failure instanceof Error ? failure.message : "Couldn’t load activities." });
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        if (append) setLoadingMore(false);
      }
    }
  }, [active, api, commit, enabled, key, limit, path]);

  useFocusEffect(useCallback(() => {
    if (!enabled || !active) return;
    focused.current = true;
    const initial = setTimeout(() => void refresh(), search ? 220 : 0);
    const updates = setInterval(() => void refresh(), 30_000);
    return () => {
      focused.current = false;
      clearTimeout(initial);
      clearInterval(updates);
      request.current?.abort();
      request.current = undefined;
      setLoadingMore(false);
    };
  }, [active, enabled, refresh, search]));

  const update = useCallback((activity: Activity) => {
    if (latest.current?.key !== key) return;
    revision.current += 1;
    const current = latest.current;
    const items = activity.status === "ended" || activity.status === "cancelled"
      ? current.items.filter((item) => item.id !== activity.id)
      : current.items.map((item) => item.id === activity.id ? activity : item);
    commit({ ...current, items });
  }, [commit, key]);

  const available = enabled && snapshot?.key === key ? snapshot : undefined;
  return { items: available?.items, error: available?.error ?? "", hasMore: available?.hasMore ?? false,
    loadingMore, retry: () => void refresh(), loadMore: () => void refresh(true), update };
}
