import { useCallback, useEffect, useRef, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import { RefreshControl, StyleSheet, View } from "react-native";
import { Reveal } from "@/components/motion/Reveal";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { ActivityCard } from "@/features/activities/ActivityCard";
import { activeActivity, activityError, listActivities, type Activity } from "@/features/activities/models";
import { useSession } from "@/features/auth/session";
import { EditorialPage, NoaField } from "@/features/noa/Editorial";
import { colors, spacing } from "@/theme/tokens";

const sections = [
  { scope: "hosting", title: "Hosting" },
  { scope: "upcoming", title: "Upcoming" },
  { scope: "past", title: "Past" },
  { scope: "saved", title: "Saved" },
] as const;

type Scope = typeof sections[number]["scope"];
type Snapshot = { query: string; groups: Record<Scope, Activity[]> };

export default function MyActivitiesScreen() {
  const router = useRouter();
  const { api, session, user } = useSession();
  const [search, setSearch] = useState("");
  const [query, setQuery] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [error, setError] = useState("");
  const [refreshing, setRefreshing] = useState(false);
  const revision = useRef(0);
  const ready = Boolean(session && user?.profile?.onboarding_completed);
  const groups = snapshot?.query === query ? snapshot.groups : undefined;
  const total = groups ? sections.reduce((sum, { scope }) => sum + groups[scope].length, 0) : 0;

  useEffect(() => {
    const timer = setTimeout(() => setQuery(search.trim()), 270);
    return () => clearTimeout(timer);
  }, [search]);

  const load = useCallback(async () => {
    if (!ready) return;
    const request = ++revision.current;
    setRefreshing(true);
    setError("");
    try {
      const [hosting, upcoming, past, saved] = await Promise.all(
        sections.map(({ scope }) => listActivities(api, { scope, q: query, limit: 100 })),
      );
      if (revision.current === request) {
        setSnapshot({ query, groups: { hosting: hosting.filter(activeActivity), upcoming, past, saved } });
      }
    } catch (failure) {
      if (revision.current === request) setError(activityError(failure, "Couldn’t load your activities."));
    } finally {
      if (revision.current === request) setRefreshing(false);
    }
  }, [api, query, ready]);

  useFocusEffect(useCallback(() => {
    void load();
    return () => { revision.current += 1; };
  }, [load]));

  function activityChanged(activity: Activity) {
    setSnapshot((current) => {
      if (!current) return current;
      const replace = (items: Activity[]) => items.map((item) => item.id === activity.id ? activity : item);
      return {
        query: current.query,
        groups: {
          hosting: replace(current.groups.hosting),
          upcoming: replace(current.groups.upcoming),
          past: replace(current.groups.past),
          saved: replace(current.groups.saved).filter((item) => item.saved),
        },
      };
    });
    void load();
  }

  return <EditorialPage
    title="My Activities"
    fallback="/home"
    refreshControl={<RefreshControl onRefresh={() => void load()} refreshing={refreshing && Boolean(groups)} tintColor={colors.forest} />}
  >
    <View style={styles.controls}>
      <NoaField autoCapitalize="none" autoCorrect={false} label="Search activities" maxLength={160} placeholder="Name, interest or location" returnKeyType="search" onChangeText={setSearch} value={search} />
      <Button onPress={() => router.push("/activity/create")} style={styles.newActivity} variant="primary">Create activity</Button>
    </View>

    {error ? <ScreenState kind="error" title="Couldn’t refresh activities" message={error} actionLabel="Try again" onAction={() => void load()} /> : null}
    {!groups && !error ? <ScreenState kind="loading" title={query ? "Searching activities…" : "Loading your activities…"} /> : null}
    {groups && !total && !error ? <ScreenState
      kind="empty"
      icon={query ? "search-outline" : "calendar-outline"}
      title={query ? "No matching activities" : "No activities yet"}
      message={query ? "Try a different name, interest or location." : "Activities you host, join or save will appear here."}
      actionLabel={query ? "Clear search" : "Explore activities"}
      onAction={query ? () => { setSearch(""); setQuery(""); } : () => router.push("/discover")}
    /> : null}
    {groups ? sections.map(({ scope, title }, index) => groups[scope].length ? (
      <Reveal key={scope} index={index} style={styles.section}>
        <Text accessibilityRole="header" variant="title">{title}</Text>
        {groups[scope].map((activity) => <ActivityCard key={activity.id} activity={activity} onChange={activityChanged} variant="compact" />)}
      </Reveal>
    ) : null) : null}
  </EditorialPage>;
}

const styles = StyleSheet.create({
  controls: { gap: spacing.md },
  newActivity: { alignSelf: "flex-start" },
  section: { gap: spacing.md },
});
