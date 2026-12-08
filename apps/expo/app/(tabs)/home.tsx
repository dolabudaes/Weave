import { useCallback, useState } from "react";
import { useFocusEffect, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Image, Pressable, StyleSheet, View } from "react-native";
import { ScreenFrame } from "@/components/layout/ScreenFrame";
import { FreeRail } from "@/components/motion/FreeRail";
import { Reveal } from "@/components/motion/Reveal";
import { useSharedPhotoSource } from "@/components/motion/SharedPhoto";
import { CommunityPost } from "@/components/social/CommunityPost";
import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import { PostPhoto } from "@/components/social/PostPhoto";
import { SafetySheet } from "@/components/social/SafetySheet";
import { avatarImageUrl, personAvatarUrl, personName, visibleProfileBio } from "@/components/social/profileDisplay";
import { WeaveLogo } from "@/components/social/WeaveLogo";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { ScreenState } from "@/components/ui/ScreenState";
import { Skeleton } from "@/components/ui/Skeleton";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { IconButton } from "@/features/noa/Editorial";
import { useResponsive } from "@/hooks/useResponsive";
import { colors, mediaRatios, radius, spacing } from "@/theme/tokens";
import type { Connection, DirectoryPerson, FeedPost } from "@/types/weave";

type Person = DirectoryPerson & {
  bio?: string;
  shared_interests?: string[];
  reason?: string;
  moment?: { id: number; text: string; image_url: string | null };
};

type People = { items: Person[]; examples: Person[]; has_more: boolean };
const PAGE = 12;

export default function HomeScreen() {
  const router = useRouter();
  const { api } = useSession();
  const { width } = useResponsive();
  const cardWidth = Math.min(298, Math.round(width * 0.68));
  const [people, setPeople] = useState<People>();
  const [connections, setConnections] = useState<Connection[]>([]);
  const [posts, setPosts] = useState<FeedPost[]>([]);
  const [post, setPost] = useState<FeedPost>();
  const [limit, setLimit] = useState(PAGE);
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [matches, setMatches] = useState<DirectoryPerson[]>();
  const [searchError, setSearchError] = useState(false);

  useFocusEffect(useCallback(() => {
    const request = new AbortController();
    const options = { signal: request.signal };
    setLoading(true);
    setError("");
    void api.request<People>(`/home/people?limit=${limit}`, options)
      .then((result) => { if (!request.signal.aborted) setPeople(result); })
      .catch(() => { if (!request.signal.aborted) setError("Couldn’t refresh people right now."); })
      .finally(() => { if (!request.signal.aborted) setLoading(false); });
    return () => request.abort();
  }, [api, limit, retry]));

  useFocusEffect(useCallback(() => {
    const request = new AbortController();
    const options = { signal: request.signal };
    void api.request<Connection[]>("/connections", options)
      .then((items) => { if (!request.signal.aborted) setConnections(items.filter((item) => item.status === "active")
        .sort((a, b) => (b.created_at || "").localeCompare(a.created_at || "")).slice(0, 6)); })
      .catch(() => undefined);
    void api.request<FeedPost[]>("/feed?connections_only=true", options)
      .then((items) => { if (!request.signal.aborted) setPosts(items.slice(0, 4)); })
      .catch(() => undefined);
    return () => request.abort();
  }, [api, retry]));

  useFocusEffect(useCallback(() => {
    const term = search.trim();
    if (!searchOpen || term.length < 2) return;
    const request = new AbortController();
    const timer = setTimeout(() => {
      void api.request<DirectoryPerson[]>(`/people/search?q=${encodeURIComponent(term)}`, { signal: request.signal })
        .then((items) => { if (!request.signal.aborted) setMatches(items); })
        .catch(() => { if (!request.signal.aborted) setSearchError(true); });
    }, 220);
    return () => { request.abort(); clearTimeout(timer); };
  }, [api, search, searchOpen]));

  function changeSearch(next: string) {
    setMatches(undefined);
    setSearchError(false);
    setSearch(next);
  }

  function openMember(id: number, photoKey?: string) {
    router.push({ pathname: "/member/[id]", params: { id: String(id), ...(photoKey ? { photoKey } : {}) } });
  }

  const withSharedInterests = people?.items.filter((item) => item.shared_interests?.length) ?? [];
  const withSimilarPlans = people?.items.filter((item) => !item.shared_interests?.length) ?? [];
  // Keep the best-ranked suggestions in the first rail. Split only when both groups have room.
  const split = withSharedInterests.length > 3 && withSimilarPlans.length > 1;
  const recommended = split ? withSharedInterests : people?.items ?? [];

  return <ScreenFrame movingHeader header={<View style={styles.header}>
    <WeaveLogo size="large" />
    <IconButton icon={searchOpen ? "close-outline" : "search-outline"} label={searchOpen ? "Close people search" : "Search people"}
      onPress={() => { setSearchOpen(!searchOpen); changeSearch(""); }} />
  </View>}>
    <View style={styles.content}>
      {searchOpen ? <View style={styles.section}>
        <Text accessibilityRole="header" variant="display">Find people</Text>
        <Field value={search} onChangeText={(next) => changeSearch(next.slice(0, 120))} placeholder="Name or interest" />
        {searchError ? <Text accessibilityRole="alert" muted>Search unavailable.</Text> : search.trim().length >= 2 && !matches
          ? <Skeleton rows={2} /> : matches?.length === 0 ? <Text muted>No matches.</Text> : null}
        {matches?.map((person) => <Pressable key={person.id} accessibilityRole="button" onPress={() => openMember(person.id)} style={styles.searchResult}>
          <Avatar size={44} name={person.display_name || person.username} imageUrl={avatarImageUrl(person.avatar_url)} />
          <View style={styles.grow}>
            <Text variant="heading">{person.display_name || person.username}</Text>
            <ExampleAccountLabel example={person.is_demo} />
          </View>
          <Ionicons name="chevron-forward" color={colors.muted} size={17} />
        </Pressable>)}
      </View> : <>
        <Reveal><Text accessibilityRole="header" variant="display">People for you</Text></Reveal>
        {!people && loading ? <Skeleton photo rows={2} /> : null}
        {recommended.length ? <PeopleRail title={split ? "Shared interests" : "Recommended for you"} people={recommended}
          width={cardWidth} onOpen={openMember} /> : null}
        {split ? <PeopleRail title="Similar plans" people={withSimilarPlans} width={cardWidth} onOpen={openMember} /> : null}
        {people?.has_more ? <Button variant="link" loading={loading} onPress={() => setLimit((size) => Math.min(size + PAGE, 240))}>More people</Button> : null}
        {people && !people.items.length ? <View style={styles.empty}>
          <View style={styles.actions}>
            <Button variant="primary" onPress={() => router.push("/discovery-preferences")}>Add interests</Button>
            <Button variant="ghost" onPress={() => router.push("/ai")}>Ask Noa</Button>
          </View>
        </View> : null}
        {error ? <ScreenState kind="error" message={error} actionLabel="Try again" onAction={() => setRetry((value) => value + 1)} /> : null}
        {connections.length ? <View style={styles.section}>
          <Text accessibilityRole="header" variant="title">New connections</Text>
          <FreeRail>
            {connections.map((item) => {
              const name = personName(item.other_user);
              return <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={`Message ${name}`}
                onPress={() => router.navigate({ pathname: "/connections", params: { thread: String(item.id), view: "messages" } })}
                style={({ pressed }) => [styles.contact, pressed && styles.pressed]}>
                <Avatar name={name} imageUrl={personAvatarUrl(item.other_user)} size={56} />
                <Text variant="label" numberOfLines={1}>{name}</Text>
                <ExampleAccountLabel example={item.other_user.is_demo} />
              </Pressable>;
            })}
          </FreeRail>
        </View> : null}
        {posts.length ? <View style={styles.section}>
          <Text accessibilityRole="header" variant="title">From your connections</Text>
          {posts.map((item) => <CommunityPost key={item.id} post={item} onPress={() => openMember(item.author.id)}
            onOpenPost={() => router.push({ pathname: "/post/[id]", params: { id: String(item.id) } })}
            onOptions={() => setPost(item)} />)}
        </View> : null}
        {people?.examples.length ? <PeopleRail title="Demo profiles" people={people.examples} width={cardWidth} onOpen={openMember} /> : null}
      </>}
    </View>
    {post ? <SafetySheet showMenuFirst visible postId={post.id} userId={post.author.id}
      name={post.author.display_name || post.author.username} onClose={() => setPost(undefined)}
      onBlocked={() => {
        setPosts((current) => current.filter((item) => item.author.id !== post.author.id));
        setPost(undefined);
        setRetry((value) => value + 1);
      }} /> : null}
  </ScreenFrame>;
}

function PeopleRail({ title, people, width, onOpen }: {
  title: string; people: Person[]; width: number; onOpen: (id: number, key?: string) => void;
}) {
  return <View style={styles.section}>
    <Text accessibilityRole="header" variant="title">{title}</Text>
    <FreeRail>
      {people.map((person, index) => <Reveal key={person.id} index={Math.min(index, 4)}>
        <Portrait person={person} width={width} onOpen={onOpen} />
      </Reveal>)}
    </FreeRail>
  </View>;
}

function Portrait({ person, width, onOpen }: { person: Person; width: number; onOpen: (id: number, key?: string) => void }) {
  const [failed, setFailed] = useState(false);
  const name = person.display_name || person.username;
  const bio = visibleProfileBio(person.bio, person.is_demo);
  const uri = avatarImageUrl(person.avatar_url);
  const source = uri && !failed ? { uri } : undefined;
  const key = `home-member-${person.id}`;
  const flight = useSharedPhotoSource({ id: key, imageSource: source, borderRadius: radius.lg });

  return <Pressable accessibilityRole="button" accessibilityLabel={`View ${name}${person.is_demo ? ", demo" : ""}`}
    accessibilityHint={person.reason}
    onPress={() => flight.open(() => onOpen(person.id, source ? key : undefined))}
    style={({ pressed }) => [styles.person, { width }, pressed && styles.pressed]}>
    <View ref={flight.ref} collapsable={false} style={styles.portrait}>
      {source ? <Image source={source} resizeMode="cover" onError={() => setFailed(true)} style={StyleSheet.absoluteFill} />
        : <Avatar name={name} size={74} />}
    </View>
    <View style={styles.nameRow}>
      <Text variant="heading" numberOfLines={2} style={styles.name}>{name}</Text>
      <ExampleAccountLabel example={person.is_demo} />
    </View>
    {bio ? <Text numberOfLines={2}>{bio}</Text> : null}
    {!person.reason && person.shared_interests?.length ? <Text variant="small" style={styles.topics}>{person.shared_interests.join(" · ")}</Text> : null}
    {person.reason ? <Text variant="small">{person.reason}</Text> : null}
    {person.moment && (person.moment.image_url || person.moment.text) ? <View style={styles.moment}>
      {person.moment.image_url ? <View style={styles.thumbnail}><PostPhoto path={person.moment.image_url} fit="cover" /></View> : null}
      {person.moment.text ? <Text variant="small" muted numberOfLines={2} style={styles.grow}>{person.moment.text}</Text> : null}
    </View> : null}
  </Pressable>;
}

const styles = StyleSheet.create({
  header: { width: "100%", maxWidth: 920, alignSelf: "center", flexDirection: "row", alignItems: "center", justifyContent: "space-between", minHeight: 54 },
  content: { maxWidth: 920, width: "100%", alignSelf: "center", gap: spacing.xl, paddingTop: spacing.md },
  section: { gap: spacing.md },
  empty: { paddingVertical: spacing.xs },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  person: { gap: spacing.sm, paddingBottom: spacing.sm },
  nameRow: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  name: { flexShrink: 1 },
  portrait: { width: "100%", aspectRatio: mediaRatios.portrait, borderRadius: radius.lg, overflow: "hidden",
    backgroundColor: colors.surface, alignItems: "center", justifyContent: "center" },
  moment: { flexDirection: "row", alignItems: "center", gap: spacing.sm, paddingTop: spacing.xs },
  thumbnail: { width: 52, aspectRatio: mediaRatios.post, overflow: "hidden" },
  grow: { flex: 1, minWidth: 0 },
  contact: { gap: spacing.sm, width: 88, alignItems: "center" },
  searchResult: { flexDirection: "row", alignItems: "center", minHeight: 54, gap: spacing.md },
  topics: { color: colors.forest },
  pressed: { opacity: 0.75 },
});
