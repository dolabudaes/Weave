import { useCallback, useEffect, useState } from "react";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, StyleSheet, TextInput, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { ScreenFrame } from "@/components/layout/ScreenFrame";
import { FreeRail } from "@/components/motion/FreeRail";
import { Reveal } from "@/components/motion/Reveal";
import { ScrollReveal } from "@/components/motion/ScrollReveal";
import { tactileFeedback } from "@/components/motion/haptics";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { InterestChip } from "@/components/social/InterestChip";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Skeleton } from "@/components/ui/Skeleton";
import { Text } from "@/components/ui/Text";
import { ActivityCard } from "@/features/activities/ActivityCard";
import { localWeekendWindow } from "@/features/activities/exploreWindow";
import { useActivityDiscovery } from "@/features/activities/useActivityDiscovery";
import { useSession } from "@/features/auth/session";
import { discoveryPreferencesPath, type DiscoveryPreferences } from "@/features/discovery/DiscoveryFields";
import { ExploreJournal, exploreInterestLabels } from "@/features/editorial/ExploreJournal";
import { useResponsive } from "@/hooks/useResponsive";
import { interestRouteId } from "@/theme/editorialPhotography";
import { colors, fonts, radius, spacing } from "@/theme/tokens";

const filters = [
  { key: "soon", label: "Upcoming", heading: "Upcoming activities" },
  { key: "nearby", label: "Nearby", heading: "Nearby activities" },
  { key: "weekend", label: "This weekend", heading: "This weekend" },
] as const;
const interestSearchAliases: Readonly<Record<string, readonly string[]>> = {
  Coffee: ["café", "cafe"],
  Exhibitions: ["art", "gallery", "museum"],
  Cycling: ["bike", "bikes", "biking"],
  Music: ["concert", "record"],
  Photography: ["camera", "camera walk"],
  Technology: ["tech"],
};
type Filter = typeof filters[number]["key"];

export default function ExploreRoute() {
  const { view, topic, order } = useLocalSearchParams<{ view?: string; topic?: string; order?: string }>();
  if (view === "introductions" || view === "history") {
    return <Redirect href={{ pathname: "/introductions", params: { view } }} />;
  }
  return <Explore initialSearch={topic ?? ""} order={order} />;
}

function Explore({ initialSearch, order }: { initialSearch: string; order?: string }) {
  const { api, user } = useSession();
  const router = useRouter();
  const animateLayout = useLayoutMotion();
  const { width, pagePadding } = useResponsive();
  const [city, setCity] = useState(user?.profile.city?.trim() ?? "");
  const [cityUnavailable, setCityUnavailable] = useState(false);
  const [search, setSearch] = useState(initialSearch);
  const term = search.trim();
  const filter = filters.find((item) => item.key === order) ?? filters[0];
  const weekend = filter.key === "weekend" ? localWeekendWindow() : undefined;
  const activities = useActivityDiscovery({
    search: term, order: filter.key === "nearby" ? "nearby" : "soon", limit: 10, ...weekend,
  });
  const edge = width < 720 ? -pagePadding : 0;
  const normalized = term.toLocaleLowerCase();
  const interestMatches = term ? exploreInterestLabels.filter((label) =>
    label.toLocaleLowerCase().includes(normalized) || Boolean(interestSearchAliases[label]?.some((word) => word.startsWith(normalized))),
  ) : [];
  const openInterest = (label: string) => router.push({ pathname: "/interest/[id]", params: { id: interestRouteId(label) } });
  const createActivity = () => router.push("/activity/create");
  const setFilter = (key: Filter) => {
    if (key === filter.key) return;
    tactileFeedback("selection");
    animateLayout();
    router.setParams({ order: key });
  };

  useEffect(() => { setSearch(initialSearch); }, [initialSearch]);
  useFocusEffect(useCallback(() => {
    const controller = new AbortController();
    void api.request<DiscoveryPreferences>(discoveryPreferencesPath, { signal: controller.signal })
      .then((preferences) => {
        if (controller.signal.aborted) return;
        setCity(preferences.city);
        setCityUnavailable(false);
      })
      .catch(() => { if (!controller.signal.aborted) setCityUnavailable(true); });
    return () => controller.abort();
  }, [api, user?.id]));

  const [featured, ...remaining] = activities.items ?? [];
  const nearbyMissing = filter.key === "nearby" && !city && !cityUnavailable && activities.items?.length === 0 && !activities.error;
  const activityRow = (activity: NonNullable<typeof featured>) =>
    <ScrollReveal key={activity.id}><ActivityCard activity={activity} variant="compact" onChange={activities.update} /></ScrollReveal>;

  return <ScreenFrame contentStyle={styles.page} trackDepth>
    <Reveal style={styles.header}>
      <Text accessibilityRole="header" variant="display">Explore</Text>
      <Button accessibilityLabel="Create activity" onPress={createActivity} style={styles.create} variant="secondary">
        + Create
      </Button>
    </Reveal>
    <View style={styles.search}>
      <Ionicons name="search-outline" color={colors.muted} size={19} />
      <TextInput accessibilityLabel="Search activities and interests" autoCapitalize="none" autoCorrect={false} maxLength={100}
        onChangeText={setSearch} placeholder="Search activities and interests" placeholderTextColor={colors.muted}
        returnKeyType="search" style={styles.input} value={search} />
      {search ? <Pressable accessibilityRole="button" accessibilityLabel="Clear search" onPress={() => setSearch("")} style={styles.clear}>
        <Ionicons name="close-circle-outline" size={18} color={colors.muted} />
      </Pressable> : null}
    </View>
    {interestMatches.length ? <View style={styles.section}>
      <Text accessibilityRole="header" variant="title">Interests</Text>
      <View style={styles.matches}>{interestMatches.map((label) => <InterestChip key={label} label={label} onPress={() => openInterest(label)} />)}</View>
    </View> : null}
    <View style={styles.section}>
      <Text accessibilityRole="header" variant="title">{term ? "Activity results" : filter.heading}</Text>
      <FreeRail style={{ marginHorizontal: edge }} contentStyle={[styles.filters, { paddingHorizontal: -edge }]}>
        {filters.map(({ key, label }) => <Pressable key={key} accessibilityRole="button"
          accessibilityState={{ selected: key === filter.key }} onPress={() => setFilter(key)}
          style={[styles.filter, key === filter.key && styles.selected]}>
          <Text variant="label" muted={key !== filter.key} style={key === filter.key && styles.selectedText}>{label}</Text>
        </Pressable>)}
      </FreeRail>
      {!activities.items ? <View accessibilityLabel="Loading activities" accessibilityState={{ busy: true }}><Skeleton photo /></View> : null}
      {activities.error ? <ScreenState kind="error" title="Activities couldn’t refresh" message={activities.error}
        actionLabel="Try again" onAction={activities.retry} /> : null}
      {nearbyMissing ? <ScreenState kind="empty" icon="location-outline" title="See what’s nearby" message="Add a city to find local activities."
        actionLabel="Set your city" onAction={() => router.push({ pathname: "/discovery-preferences", params: { from: "nearby" } })} /> : null}
      {!featured && activities.items && !activities.error && !nearbyMissing && !(term && interestMatches.length) ?
        <ScreenState kind="empty" title={term ? "No matching activities" : city && filter.key === "nearby" ? `Nothing coming up in ${city}` : "Nothing planned yet"}
          actionLabel={term ? "Clear search" : "Create activity"} onAction={term ? () => setSearch("") : createActivity} /> : null}
      {featured ? activityRow(featured) : null}
    </View>
    {!term ? <ExploreJournal onInterest={openInterest} /> : null}
    {remaining.length ? <View style={styles.section}>{remaining.map(activityRow)}</View> : null}
    {activities.hasMore ? <Button variant="link" style={styles.more} loading={activities.loadingMore}
      onPress={activities.loadMore}>More activities</Button> : null}
  </ScreenFrame>;
}

const styles = StyleSheet.create({
  page: { gap: spacing.lg, paddingTop: spacing.sm, maxWidth: 680, width: "100%", alignSelf: "center" },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 48, gap: spacing.sm },
  create: { paddingHorizontal: spacing.md, flexShrink: 0 },
  search: { minHeight: 46, paddingLeft: spacing.md, paddingRight: spacing.xs, flexDirection: "row", alignItems: "center",
    gap: spacing.sm, borderRadius: radius.md, backgroundColor: colors.surface },
  input: { flex: 1, minWidth: 0, paddingVertical: spacing.sm, fontSize: 16, fontFamily: fonts.sans, color: colors.ink },
  clear: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  section: { gap: spacing.sm },
  filters: { gap: spacing.md },
  filter: { alignItems: "center", justifyContent: "center", paddingHorizontal: spacing.xs, minHeight: 44, borderBottomWidth: 2, borderBottomColor: "transparent" },
  selected: { borderBottomColor: colors.forest },
  selectedText: { color: colors.forest },
  matches: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  more: { alignSelf: "center" },
});
