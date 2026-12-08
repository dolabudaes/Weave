import { useCallback, useRef, useState } from "react";
import { useFocusEffect } from "expo-router";
import { useSession } from "@/features/auth/session";
import type { SocialPost } from "@/types/weave";

const PAGE_SIZE = 24;
type Snapshot = { owner: number; items: SocialPost[]; more: boolean; count?: number };

export function useOwnPosts() {
  const { api, user } = useSession();
  const owner = user?.id;
  const latest = useRef<Snapshot>(undefined);
  const request = useRef<AbortController>(undefined);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState<{ owner: number; message: string }>();
  const [mode, setMode] = useState<"load" | "append" | "refresh">();

  const load = useCallback(async (next: "load" | "append" | "refresh") => {
    if (!owner) return;
    const previous = latest.current?.owner === owner ? latest.current : undefined;
    if (next === "append" && (!previous?.more || request.current)) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(undefined);
    setMode(next);
    const countRequest = next === "append" ? undefined : api.request<{ count: number }>("/posts/count",
      { signal: controller.signal }).catch(() => undefined);

    try {
      const items = next === "append" ? [...(previous?.items ?? [])] : [];
      const target = next === "append" ? items.length + PAGE_SIZE : Math.max(PAGE_SIZE, previous?.items.length ?? 0);
      let more = false;
      do {
        const cursor = items.at(-1)?.id;
        const page = await api.request<SocialPost[]>(`/posts?limit=${PAGE_SIZE + 1}${cursor ? `&before=${cursor}` : ""}`,
          { signal: controller.signal });
        if (controller.signal.aborted) return;
        items.push(...page.slice(0, PAGE_SIZE));
        more = page.length > PAGE_SIZE;
      } while (items.length < target && more);
      const count = (await countRequest)?.count ?? (more ? previous?.count : items.length);
      if (controller.signal.aborted) return;
      const refreshed = { owner, items, more, count };
      latest.current = refreshed;
      setSnapshot(refreshed);
    } catch {
      if (!controller.signal.aborted) setError({ owner, message: "Couldn’t load your posts. Try again." });
    } finally {
      if (request.current === controller) {
        request.current = undefined;
        setMode(undefined);
      }
    }
  }, [api, owner]);

  useFocusEffect(useCallback(() => {
    void load("load");
    return () => { request.current?.abort(); };
  }, [load]));

  const visible = owner && snapshot?.owner === owner ? snapshot : undefined;
  const message = error?.owner === owner ? error?.message ?? "" : "";
  return { posts: visible?.items ?? [], more: visible?.more ?? false, postCount: visible?.count, error: message,
    loading: Boolean(mode) || (!visible && !message), refreshing: mode === "refresh",
    reload: () => void load("load"), loadMore: () => void load("append"), refresh: () => void load("refresh") };
}
