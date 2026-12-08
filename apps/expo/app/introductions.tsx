import { useCallback, useRef, useState } from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useAppActive } from "@/components/motion/useMotion";
import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import { IntroductionCard } from "@/components/social/IntroductionCard";
import { personAvatarUrl, personName } from "@/components/social/profileDisplay";
import { Avatar } from "@/components/ui/Avatar";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { EditorialPage } from "@/features/noa/Editorial";
import { colors, spacing } from "@/theme/tokens";
import type { IntroductionOverview, SocialNotification } from "@/types/weave";

export default function IntroductionsScreen() {
  const { api, user, session } = useSession();
  const router = useRouter();
  const { view } = useLocalSearchParams<{ view?: string }>();
  const history = view === "history";
  const active = useAppActive();
  const [overview, setOverview] = useState<IntroductionOverview>();
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef<AbortController | null>(null);
  const ready = Boolean(session && user?.profile.onboarding_completed);

  const load = useCallback(async (quiet = false) => {
    if (!ready || !active || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    if (!quiet) setRefreshing(true);
    try {
      const next = await api.request<IntroductionOverview>("/introductions/overview", { signal: controller.signal });
      if (controller.signal.aborted) return;
      setOverview(next);
      setError("");
    } catch (failure) {
      if (!quiet && !controller.signal.aborted) setError(failure instanceof Error ? failure.message : "Couldn’t load introductions.");
    } finally {
      if (request.current === controller) {
        request.current = null;
        setRefreshing(false);
      }
    }
  }, [active, api, ready, user?.id]);

  useFocusEffect(useCallback(() => {
    if (!ready || !active) return;
    void load();
    const timer = setInterval(() => void load(true), 30_000);
    return () => {
      clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, [active, load, ready]));

  const open = (id: number) => router.push({ pathname: "/person/[id]", params: { id: String(id) } });
  const message = (id: number) => router.push({ pathname: "/connections", params: { view: "messages", thread: String(id) } });
  const unread = overview?.notifications.find((entry): entry is SocialNotification => entry.type !== "activity_invite" && !entry.read_at);
  const pending = overview?.connections.filter((item) => item.status !== "active") ?? [];
  const connected = overview?.connections.filter((item) => item.status === "active") ?? [];
  const declined = overview?.history.filter((item) => item.decision === "not_relevant") ?? [];
  const sections = overview ? [
    { title: "Received", state: "incoming" as const, rows: overview.incoming },
    { title: "Suggested by Noa", state: "suggested" as const, rows: overview.suggested },
    { title: "Sent", state: "waiting" as const, rows: overview.waiting },
  ] : [];

  return <EditorialPage fallback="/home" title={history ? "Connections" : "Introductions"}
    refreshControl={<RefreshControl refreshing={refreshing && Boolean(overview)} onRefresh={() => void load()} />}>
    <View style={styles.segments}>
      {(["current", "history"] as const).map((tab) => {
        const selected = history === (tab === "history");
        return <Pressable key={tab} accessibilityRole="button" accessibilityState={{ selected }}
          onPress={() => router.setParams({ view: tab })} style={[styles.tab, selected && styles.selected]}>
          <Text variant="label" muted={!selected}>{tab === "history" ? "History" : "Current"}</Text>
        </Pressable>;
      })}
    </View>
    {error ? <ScreenState kind="error" message={error} actionLabel="Try again" onAction={() => void load()} /> : null}
    {!error && !overview ? <ScreenState kind="loading" /> : null}
    {overview && history ? <>
      {connected.map((item) => <Pressable key={item.id} accessibilityRole="button" onPress={() => message(item.id)} style={styles.row}>
        <Avatar imageUrl={personAvatarUrl(item.other_user)} name={personName(item.other_user)} size={44} />
        <View style={styles.copy}>
          <Text variant="label">{personName(item.other_user)}</Text>
          <ExampleAccountLabel example={item.other_user.is_demo} />
        </View>
        <Ionicons name="chatbubble-outline" color={colors.forest} size={19} />
      </Pressable>)}
      {declined.map((item) => <View key={item.recommendation_id} style={styles.row}>
        <Text style={styles.copy}>Introduction declined</Text>
        {item.created_at ? <Text muted variant="small">{new Date(item.created_at).toLocaleDateString()}</Text> : null}
      </View>)}
      {!connected.length && !declined.length ? <ScreenState kind="empty" title="No connections yet" actionLabel="Find people" onAction={() => router.push("/home")} /> : null}
    </> : null}
    {overview && !history ? <>
      {unread ? <Pressable accessibilityRole="button" onPress={() => {
        void api.request(`/notifications/${unread.id}/read`, { method: "POST" }).catch(() => undefined);
        open(unread.payload.recommendation_id);
      }} style={[styles.row, styles.notice]}>
        <Ionicons name="sparkles-outline" color={colors.forest} size={20} />
        <Text style={styles.copy} variant="label">New introduction</Text>
        <Ionicons name="chevron-forward" color={colors.forest} size={17} />
      </Pressable> : null}
      {pending.length ? <View style={styles.section}>
        <Text accessibilityRole="header" variant="title">Before you chat</Text>
        {pending.map((item) => <Pressable key={item.id} accessibilityRole="button" onPress={() => message(item.id)} style={styles.row}>
          <View style={styles.copy}>
            <Text variant="label">{personName(item.other_user)}</Text>
            <ExampleAccountLabel example={item.other_user.is_demo} />
          </View>
          <Ionicons name="chevron-forward" color={colors.forest} size={17} />
        </Pressable>)}
      </View> : null}
      {sections.filter((section) => section.rows.length).map((section) => <View key={section.state} style={styles.section}>
        <Text accessibilityRole="header" variant="title">{section.title}</Text>
        {section.rows.map((item) => <IntroductionCard key={item.id} recommendation={item}
          state={section.state} onPress={() => open(item.id)} />)}
      </View>)}
      {!unread && !pending.length && sections.every((section) => !section.rows.length) ?
        <ScreenState kind="empty" title="No introductions yet" actionLabel="Talk to Noa" onAction={() => router.push("/ai")} /> : null}
    </> : null}
  </EditorialPage>;
}

const styles = StyleSheet.create({
  segments: { flexDirection: "row", gap: spacing.md, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.line },
  tab: { minHeight: 44, paddingHorizontal: spacing.xs, justifyContent: "center", borderBottomWidth: 2, borderColor: "transparent" },
  selected: { borderBottomColor: colors.forest },
  row: { minHeight: 52, paddingVertical: spacing.sm, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  notice: { backgroundColor: colors.mist, paddingHorizontal: spacing.md },
  copy: { flex: 1, minWidth: 0 },
  section: { gap: spacing.sm },
});
