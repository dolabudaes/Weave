import React from "react";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { ActivityIndicator, Pressable, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { SharedPhotoTarget, useSharedPhotoBack } from "@/components/motion/SharedPhoto";
import { avatarImageUrl, visibleProfileBio } from "@/components/social/profileDisplay";
import { ProfileHeader, PROFILE_AVATAR_SIZE } from "@/components/social/ProfileHeader";
import { SafetySheet } from "@/components/social/SafetySheet";
import { SocialPostFeed } from "@/components/social/SocialPostGrid";
import { Avatar } from "@/components/ui/Avatar";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { ActivityCard } from "@/features/activities/ActivityCard";
import type { Activity } from "@/features/activities/models";
import { interestRouteId } from "@/theme/editorialPhotography";
import { colors, spacing } from "@/theme/tokens";
import type { DirectoryProfile, Recommendation } from "@/types/weave";

export default function MemberScreen() {
  const { api, loading: sessionLoading, session, startupError, user } = useSession();
  const router = useRouter();
  const { id, photoKey } = useLocalSearchParams<{ id: string; photoKey?: string }>();
  const photoBack = useSharedPhotoBack(photoKey);
  const [person, setPerson] = React.useState<DirectoryProfile | null>(null);
  const [pastActivities, setPastActivities] = React.useState<{ member: string; items: Activity[] }>();
  const [loading, setLoading] = React.useState(true);
  const [notice, setNotice] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [safetyOpen, setSafetyOpen] = React.useState(false);
  const [reportedPost, setReportedPost] = React.useState<number>();
  const available = Boolean(session && user?.profile.onboarding_completed);

  useFocusEffect(React.useCallback(() => {
    if (!available || !/^\d+$/.test(id || "")) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setNotice("");
    void api.request<DirectoryProfile>(`/people/${id}`)
      .then((profile) => { if (!cancelled) setPerson(profile); })
      .catch((error) => {
        if (cancelled) return;
        setPerson(null);
        setNotice(error instanceof Error ? error.message : "Couldn't load the profile.");
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    void api.request<Activity[]>(`/activities?scope=profile&person_id=${id}&limit=4`)
      .then((items) => { if (!cancelled) setPastActivities({ member: id, items }); })
      .catch(() => { if (!cancelled) setPastActivities(undefined); });
    return () => { cancelled = true; };
  }, [api, available, id]));

  if (startupError) return <Redirect href="/" />;
  if (sessionLoading) return <ActivityIndicator style={styles.center} />;
  if (!session) return <Redirect href="/login" />;
  if (!user?.profile.onboarding_completed) return <Redirect href="/onboarding" />;

  const goBack = () => photoBack.close(() => router.canGoBack() ? router.back() : router.replace("/home"));

  if (!person || String(person.id) !== id) {
    return (
      <View style={styles.center}>
        {loading ? <ActivityIndicator /> : <>
          <Text accessibilityRole="alert">{notice || "Profile not found."}</Text>
          <Button onPress={goBack}>Back</Button>
        </>}
      </View>
    );
  }

  const name = person.display_name || person.username;
  const imageUrl = avatarImageUrl(person.avatar_url);
  const closeSafety = () => { setSafetyOpen(false); setReportedPost(undefined); };
  const sendInterest = async () => {
    setSending(true);
    setNotice("");
    try {
      const result = await api.request<{ recommendation: Recommendation }>(
        `/people/${person.id}/prepare-introduction`, { method: "POST" },
      );
      router.push({ pathname: "/person/[id]", params: { id: String(result.recommendation.id) } });
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn’t open this introduction.");
    } finally {
      setSending(false);
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      <View style={styles.actions}>
        <Pressable accessibilityLabel="Back" accessibilityRole="button" onPress={goBack} style={styles.icon}>
          <Ionicons color={colors.ink} name="chevron-back" size={25} />
        </Pressable>
        <Pressable accessibilityLabel="Report or block user" accessibilityRole="button" onPress={() => setSafetyOpen(true)} style={styles.icon}>
          <Ionicons color={colors.ink} name="ellipsis-horizontal" size={23} />
        </Pressable>
      </View>
      <SocialPostFeed
        authorName={name}
        authorImageUrl={imageUrl}
        header={<>
          <ProfileHeader name={name} demo={person.is_demo} bio={visibleProfileBio(person.bio, person.is_demo)}
            connections={person.connection_count} postCount={person.post_count}
            interests={person.interests ?? []} sharedInterests={person.shared_interests}
            onInterest={(topic) => router.push({ pathname: "/interest/[id]", params: { id: interestRouteId(topic) } })}
            avatar={
              <View ref={photoBack.ref} collapsable={false}>
                <SharedPhotoTarget id={photoKey || `member-${id}`} borderRadius={PROFILE_AVATAR_SIZE / 2}>
                  <Avatar imageUrl={imageUrl} name={name} size={PROFILE_AVATAR_SIZE} />
                </SharedPhotoTarget>
              </View>
            }
            action={person.relationship === "connected" ? (
              <Button onPress={() => router.push({ pathname: "/connections",
                params: { view: "messages", ...(person.connection_id ? { thread: String(person.connection_id) } : {}) } })}
                variant="primary">Message</Button>
            ) : person.relationship === "one_way" ? <Button disabled>Requested</Button>
              : person.accepts_online ? <Button loading={sending} onPress={sendInterest} variant="primary">Connect</Button> : undefined} />
          {notice ? <Text accessibilityRole="alert">{notice}</Text> : null}
        </>}
        footer={pastActivities?.member === id && pastActivities.items.length ? <View style={styles.profileSection}>
          <Text variant="heading" accessibilityRole="header">Past activities</Text>
          {pastActivities.items.map((activity) => <ActivityCard key={activity.id} activity={activity} variant="compact"
            onChange={(updated) => setPastActivities((current) => current && { ...current,
              items: current.items.map((item) => item.id === updated.id ? updated : item),
            })} />)}
        </View> : null}
        onOpenPost={(postId) => router.push({ pathname: "/post/[id]", params: { id: String(postId) } })}
        onReportPost={(postId) => { setReportedPost(postId); setSafetyOpen(true); }}
        posts={person.posts}
      />
      <SafetySheet
        key={reportedPost ?? "member"}
        name={name}
        onBlocked={goBack}
        onClose={closeSafety}
        postId={reportedPost}
        userId={person.id}
        visible={safetyOpen}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, justifyContent: "center", alignItems: "center", gap: spacing.lg, padding: spacing.lg },
  profileSection: { gap: spacing.md },
  actions: { width: "100%", maxWidth: 680, alignSelf: "center", paddingHorizontal: spacing.sm,
    flexDirection: "row", justifyContent: "space-between" },
  icon: { minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
});
