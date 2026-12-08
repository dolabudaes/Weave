import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import React from "react";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { ConnectionMoment } from "@/components/motion/ConnectionMoment";
import { Reveal } from "@/components/motion/Reveal";
import { SharedPhotoTarget, useSharedPhotoBack } from "@/components/motion/SharedPhoto";
import { useIntroductionPhoto } from "@/components/social/PostPhoto";
import { SafetySheet } from "@/components/social/SafetySheet";
import { SharePreview, shareFieldLabel, useSharingSelection } from "@/components/social/SharePreview";
import { SocialPostFeed } from "@/components/social/SocialPostGrid";
import { personAvatarUrl, personBio, personName, recommendationReason } from "@/components/social/profileDisplay";
import { Avatar } from "@/components/ui/Avatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { useSession } from "@/features/auth/session";
import { colors, spacing } from "@/theme/tokens";
import type { Connection, IntroductionPreview, Recommendation } from "@/types/weave";

export default function PersonScreen() {
  const { api, loading: sessionLoading, session, startupError, user } = useSession();
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const photoBack = useSharedPhotoBack(id);
  const authorized = Boolean(session && user?.profile.onboarding_completed);
  const [recommendation, setRecommendation] = React.useState<Recommendation | null>(null);
  const photoSource = useIntroductionPhoto(recommendation);
  const [preview, setPreview] = React.useState<IntroductionPreview | null>(null);
  const { selected, toggle } = useSharingSelection(preview);
  const [loading, setLoading] = React.useState(true);
  const [notice, setNotice] = React.useState("");
  const [working, setWorking] = React.useState(false);
  const [declined, setDeclined] = React.useState(false);
  const [sharing, setSharing] = React.useState(false);
  const [connection, setConnection] = React.useState<Connection | null>(null);
  const [celebrating, setCelebrating] = React.useState(false);
  const [safetyOpen, setSafetyOpen] = React.useState(false);
  const [reportedPost, setReportedPost] = React.useState<number>();

  const load = React.useCallback(async () => {
    if (!authorized || !/^\d+$/.test(id ?? "")) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setNotice("");
    try {
      setRecommendation(await api.request<Recommendation>(`/recommendations/${id}`));
    } catch (error) {
      setRecommendation(null);
      setNotice(error instanceof Error ? error.message : "Couldn't load the introduction.");
    } finally {
      setLoading(false);
    }
  }, [api, authorized, id]);

  useFocusEffect(React.useCallback(() => { void load(); }, [load]));

  if (startupError) return <Redirect href="/" />;
  if (!sessionLoading && !session) return <Redirect href="/login" />;
  if (session && user && !user.profile.onboarding_completed) return <Redirect href="/onboarding" />;

  const goBack = () => photoBack.close(() => router.canGoBack() ? router.back() : router.replace("/discover"));
  if (loading || sessionLoading || !recommendation) {
    return (
      <SafeAreaView style={styles.center}>
        {loading || sessionLoading ? <ScreenState kind="loading" /> : (
          <ScreenState kind={notice.includes("reach") ? "offline" : "error"} title={notice || "Introduction unavailable"} actionLabel="Back to People" onAction={goBack} />
        )}
      </SafeAreaView>
    );
  }

  const person = recommendation.candidate;
  const name = personName(person);
  const imageUrl = personAvatarUrl(person);
  const sharedTime = recommendation.evidence_json?.shared_time;
  const bio = personBio(person);
  const inactive = recommendation.status === "stale" || declined;
  const closeSafety = () => { setSafetyOpen(false); setReportedPost(undefined); };
  const openThread = () => {
    setCelebrating(false);
    const threadId = connection?.id ?? recommendation.connection_id;
    if (threadId) router.push({ pathname: "/connections", params: { thread: String(threadId) } });
    else router.push("/connections");
  };

  const review = async () => {
    setWorking(true);
    setNotice("");
    try {
      setPreview(await api.request<IntroductionPreview>(`/introductions/${id}/preview`));
      setSharing(true);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn't load sharing details.");
    } finally {
      setWorking(false);
    }
  };

  const respond = async (decision: "accept" | "decline") => {
    setWorking(true);
    setNotice("");
    try {
      const outcome = await api.request<{ recommendation: Recommendation; connection?: Connection | null }>(`/introductions/${id}/respond`, {
        method: "POST",
        body: JSON.stringify({ decision, revision: preview?.revision, share_fields: selected }),
      });
      setRecommendation(outcome.recommendation);
      setSharing(false);
      if (outcome.connection) {
        setConnection(outcome.connection);
        if (outcome.connection.status === "active") setCelebrating(true);
        else setNotice("It’s mutual. Your sharing choices need a final review.");
      } else if (decision === "accept") {
        setNotice("Introduction sent. We’ll let you know when they respond.");
      } else {
        setDeclined(true);
        setNotice("Introduction declined.");
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn't save your choice.");
      setSharing(false);
    } finally {
      setWorking(false);
    }
  };

  return (
    <SafeAreaView style={styles.page}>
      <SocialPostFeed
        authorName={name}
        authorImageUrl={imageUrl}
        posts={recommendation.candidate_context?.posts ?? []}
        onReportPost={(postId) => { setReportedPost(postId); setSafetyOpen(true); }}
        header={
          <View style={styles.stage}>
            <View style={styles.topline}>
              <Pressable accessibilityLabel="Back to People" accessibilityRole="button" onPress={goBack} style={styles.icon}>
                <Ionicons name="chevron-back" color={colors.ink} size={25} />
              </Pressable>
              <Text variant="label">Introduction</Text>
              <Pressable accessibilityLabel="Report or block" accessibilityRole="button" onPress={() => setSafetyOpen(true)} style={styles.icon}>
                <Ionicons name="ellipsis-horizontal" color={colors.ink} size={21} />
              </Pressable>
            </View>
            <View style={styles.identity}>
              <View ref={photoBack.ref} collapsable={false}>
                <SharedPhotoTarget id={String(recommendation.id)} borderRadius={39} style={styles.portrait}>
                  <Avatar imageSource={photoSource} name={name} size={78} />
                </SharedPhotoTarget>
              </View>
              <View style={styles.identityCopy}>
                <Text accessibilityRole="header" variant="hero">{name}</Text>
                <ExampleAccountLabel example={person.is_demo} />
                {bio ? <Text>{bio}</Text> : null}
              </View>
            </View>
            <Reveal index={0} variant="unfold">
              <View style={styles.reason}>
                <Text>{recommendationReason(recommendation)}</Text>
                {sharedTime ? <Text muted>{sharedTime}</Text> : null}
              </View>
            </Reveal>
            {recommendation.conversation_starter ? <Reveal index={1}>
              <View style={styles.starter}>
                <Ionicons name="chatbubble-ellipses-outline" color={colors.accentMuted} size={20} />
                <View style={styles.starterContent}>
                  <Text>{recommendation.conversation_starter}</Text>
                </View>
              </View>
            </Reveal> : null}
            {recommendation.shared_details?.some((field) => field.key !== "Name") ? (
              <View style={styles.reason}>
                <Text variant="heading">Shared with you</Text>
                {recommendation.shared_details.filter((field) => field.key !== "Name").map(({ key, value }) => (
                  <View key={key}>
                    <Text variant="label">{shareFieldLabel(key)}</Text>
                    <Text>{value}</Text>
                  </View>
                ))}
              </View>
            ) : null}
            <Toast message={notice} tone={declined || recommendation.relationship === "one_way" ? "success" : "neutral"} />
            {recommendation.relationship === "connected" ? (
              <Button onPress={openThread} variant="primary">Message</Button>
            ) : !inactive && recommendation.relationship !== "one_way" ? (
              <View style={styles.actions}>
                <Button loading={working} disabled={working} onPress={() => void review()} variant="primary">Connect</Button>
                <Button disabled={working} onPress={() => void respond("decline")} variant="ghost">Pass</Button>
              </View>
            ) : recommendation.relationship === "one_way" ? (
              <Text muted>Request sent</Text>
            ) : null}
          </View>
        }
      />
      <BottomSheet visible={sharing} onClose={() => setSharing(false)} scrollable>
        <Text variant="title">What they’ll see</Text>
        {preview ? <SharePreview preview={preview} selected={selected} onToggle={toggle} /> : null}
        <Button loading={working} disabled={working || !preview} onPress={() => void respond("accept")} variant="primary">Accept introduction</Button>
        <Button disabled={working} onPress={() => setSharing(false)} variant="ghost">Back</Button>
      </BottomSheet>
      <ConnectionMoment visible={celebrating} name={name} imageUrl={imageUrl} onClose={() => setCelebrating(false)} onContinue={openThread} />
      <SafetySheet
        key={reportedPost ?? "person"} name={name} onBlocked={goBack} onClose={closeSafety}
        postId={reportedPost} userId={person.id} visible={safetyOpen}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  center: { flex: 1, justifyContent: "center", padding: spacing.xxl, backgroundColor: colors.bg },
  stage: { gap: spacing.lg, paddingTop: spacing.xs, paddingBottom: spacing.md },
  topline: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  identity: { flexDirection: "row", alignItems: "flex-start", gap: spacing.lg },
  identityCopy: { flex: 1, minWidth: 0, gap: spacing.xs },
  portrait: { width: 78, height: 78, borderRadius: 39 },
  reason: { gap: spacing.sm },
  starter: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  starterContent: { flex: 1, gap: spacing.xs },
  actions: { gap: spacing.sm },
});
