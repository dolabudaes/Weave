import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import { useCallback, useReducer, useState } from "react";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";
import { FreeRail } from "@/components/motion/FreeRail";
import { Reveal } from "@/components/motion/Reveal";
import { tactileFeedback } from "@/components/motion/haptics";
import { CommunityPost } from "@/components/social/CommunityPost";
import { SafetySheet } from "@/components/social/SafetySheet";
import { avatarImageUrl } from "@/components/social/profileDisplay";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { ActivityCard } from "@/features/activities/ActivityCard";
import { useActivityDiscovery } from "@/features/activities/useActivityDiscovery";
import { useSession } from "@/features/auth/session";
import { InterestCover } from "@/features/editorial/InterestCover";
import { IconButton } from "@/features/noa/Editorial";
import { useResponsive } from "@/hooks/useResponsive";
import { editorialPhotos, interestCoverPhotography, topicPhotography } from "@/theme/editorialPhotography";
import { colors, spacing } from "@/theme/tokens";
import type { DirectoryPerson, FeedPost } from "@/types/weave";

type InterestSnapshot = { category: string; people?: DirectoryPerson[]; moments?: FeedPost[]; following?: boolean; error?: string };

export default function InterestScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const { api, user, session, loading } = useSession();
  const { width, pagePadding } = useResponsive();
  const insets = useSafeAreaInsets();
  const label = String(id ?? "").trim();
  const photo = Object.values(editorialPhotos).find((item) => item.id === label) ?? topicPhotography(label);
  const category = photo?.label ?? label.slice(0, 100);
  const cover = photo ? interestCoverPhotography[photo.label] : undefined;
  const availableWidth = Math.min(720, width - insets.left - insets.right) - pagePadding * 2;
  const enabled = Boolean(category && session && user?.profile.onboarding_completed);
  const interestPath = `/interests/${encodeURIComponent(category.replace(/\//g, "-"))}`;
  const followPath = `${interestPath}/follow`;
  const [snapshot, setSnapshot] = useState<InterestSnapshot>();
  const data = snapshot?.category === category ? snapshot : undefined;
  const [followError, setFollowError] = useState("");
  const [followingBusy, setFollowingBusy] = useState(false);
  const [reported, setReported] = useState<FeedPost>();
  const [attempt, retry] = useReducer((value: number) => value + 1, 0);
  const activities = useActivityDiscovery({ interest: category, order: "soon", limit: 12, enabled });

  useFocusEffect(useCallback(() => {
    if (!enabled) return;
    let current = true;
    const topic = encodeURIComponent(category);
    setFollowError("");
    void Promise.allSettled([
      api.request<DirectoryPerson[]>(`${interestPath}/people`),
      api.request<FeedPost[]>(`/feed?interest=${topic}&include_self=true`),
      api.request<{ following: boolean }>(followPath),
    ]).then(([people, moments, follow]) => {
      if (!current) return;
      const issue = [people, moments, follow].find((result) => result.status === "rejected");
      setSnapshot((previous) => ({ category,
        people: people.status === "fulfilled" ? people.value : previous?.category === category ? previous.people : undefined,
        moments: moments.status === "fulfilled" ? moments.value : previous?.category === category ? previous.moments : undefined,
        following: follow.status === "fulfilled" ? follow.value.following : undefined,
        error: issue?.reason instanceof Error ? issue.reason.message : issue ? "Couldn’t refresh this interest." : "",
      }));
    });
    return () => { current = false; };
  }, [api, attempt, category, enabled, followPath, interestPath]));

  async function toggleFollow() {
    if (data?.following == null || followingBusy) return;
    setFollowingBusy(true);
    setFollowError("");
    try {
      const result = await api.request<{ following: boolean }>(followPath, {
        method: "PUT", body: JSON.stringify({ following: !data.following }),
      });
      setSnapshot((previous) => previous?.category === category ? { ...previous, following: result.following } : previous);
      tactileFeedback("selection");
    } catch (failure) {
      setFollowError(failure instanceof Error ? failure.message : "Couldn’t update this interest.");
    } finally {
      setFollowingBusy(false);
    }
  }

  const openMember = (personId: number) => personId === user?.id ? router.push("/profile")
    : router.push({ pathname: "/member/[id]", params: { id: String(personId) } });
  const create = () => router.push({ pathname: "/activity/create", params: { interest: category } });

  if (loading) return <ScreenState kind="loading" />;
  if (!session) return <Redirect href="/login" />;
  if (!user?.profile?.onboarding_completed) return <Redirect href="/onboarding" />;
  if (!category) return <Redirect href="/discover" />;

  return <SafeAreaView style={styles.page}>
    <View style={[styles.back, { paddingHorizontal: pagePadding }]}>
      <IconButton icon="arrow-back" label="Back" onPress={() => router.canGoBack() ? router.back() : router.replace("/discover")} />
    </View>
    <ScrollView contentContainerStyle={[styles.content, { paddingHorizontal: pagePadding }]} showsVerticalScrollIndicator={false}>
      {cover ? <InterestCover key={cover.id} label={category} source={cover.source} availableWidth={availableWidth} /> : null}
      <Reveal style={styles.intro}>
        <View style={styles.headingRow}>
          <Text accessibilityRole="header" variant="hero" style={styles.title}>{category}</Text>
          <Button disabled={followingBusy || data?.following == null} onPress={toggleFollow} variant={data?.following ? "secondary" : "primary"}>
            {data?.following ? "Following" : "Follow"}
          </Button>
        </View>
        {followError ? <Text accessibilityRole="alert" style={styles.error}>{followError}</Text> : null}
      </Reveal>

      <Reveal index={1} style={styles.section}>
        <View style={styles.headingRow}>
          <Text accessibilityRole="header" variant="title" style={styles.title}>Activities</Text>
          <Button onPress={create} variant="link">Create activity</Button>
        </View>
        {activities.items?.length ? <FreeRail contentStyle={styles.rail}>
          {activities.items.map((activity) => <View key={activity.id} style={{ width: Math.min(344, availableWidth * 0.86) }}>
            <ActivityCard activity={activity} onChange={activities.update} variant="compact" />
          </View>)}
        </FreeRail> : activities.error ? null : activities.items ? <Text muted>No activities yet.</Text>
          : <ScreenState kind="loading" />}
        {activities.hasMore ? <Button variant="link" loading={activities.loadingMore} onPress={activities.loadMore}>More activities</Button> : null}
        {activities.error ? <ScreenState kind="error" message={activities.error} actionLabel="Retry activities" onAction={activities.retry} /> : null}
      </Reveal>

      {data?.people?.length ? <Reveal index={2} style={styles.section}>
        <Text accessibilityRole="header" variant="title">People</Text>
        <FreeRail contentStyle={styles.rail}>
          {data.people.map((person) => <Pressable accessibilityRole="button" key={person.id} style={styles.person} onPress={() => openMember(person.id)}>
            <Avatar name={person.display_name || person.username} imageUrl={avatarImageUrl(person.avatar_url)} size={52} />
            <Text variant="label" numberOfLines={2} style={styles.personName}>{person.display_name || person.username}</Text>
            <ExampleAccountLabel example={person.is_demo} />
          </Pressable>)}
        </FreeRail>
      </Reveal> : null}

      {data?.moments?.length ? <Reveal index={3} style={styles.section}>
        <Text accessibilityRole="header" variant="title">Moments</Text>
        {data.moments.map((post) => <CommunityPost key={post.id} post={post}
          onPress={() => openMember(post.author.id)} onOptions={post.author.id === user?.id ? undefined : () => setReported(post)} />)}
      </Reveal> : null}
      {data?.error ? <ScreenState kind="error" message={data.error} actionLabel="Try again" onAction={retry} /> : null}
    </ScrollView>
    {reported ? <SafetySheet showMenuFirst visible postId={reported.id} userId={reported.author.id}
      name={reported.author.display_name || reported.author.username} onClose={() => setReported(undefined)}
      onBlocked={() => { setReported(undefined); retry(); activities.retry(); }} /> : null}
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  content: { width: "100%", maxWidth: 720, alignSelf: "center", gap: spacing.lg, paddingBottom: spacing.xxl },
  back: { width: "100%", maxWidth: 720, alignSelf: "center", paddingBottom: spacing.xs },
  intro: { gap: spacing.sm },
  section: { gap: spacing.sm },
  headingRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: spacing.sm },
  title: { flexShrink: 1, minWidth: 0 },
  rail: { gap: spacing.md },
  person: { width: 88, alignItems: "center", gap: spacing.xs, paddingVertical: spacing.xs },
  personName: { textAlign: "center" },
  error: { color: colors.rust },
});
