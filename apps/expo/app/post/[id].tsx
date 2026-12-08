import { useCallback, useEffect, useState } from "react";
import { Pressable, ScrollView, StyleSheet, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { FreeRail } from "@/components/motion/FreeRail";
import { PostPhoto } from "@/components/social/PostPhoto";
import { displayPostText, postDate } from "@/components/social/profileDisplay";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { useSession } from "@/features/auth/session";
import { ApiError } from "@/services/api/client";
import { colors, spacing } from "@/theme/tokens";
import type { SocialPost } from "@/types/weave";

type Audience = "profile_only" | "public_tags";
type Mode = "options" | "edit" | "delete";

export default function PostScreen() {
  const { api, session, loading: authenticating, user } = useSession();
  const { id, options } = useLocalSearchParams<{ id: string; options?: string }>();
  const router = useRouter();
  const [result, setResult] = useState<{ id: string; post?: SocialPost; error?: "missing" | "network" }>();
  const [revision, setRevision] = useState(0);
  const [mode, setMode] = useState<Mode>();
  const [caption, setCaption] = useState("");
  const [audience, setAudience] = useState<Audience>("profile_only");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [railWidth, setRailWidth] = useState(0);
  const clearNotice = useCallback(() => setNotice(""), []);
  const back = () => router.canGoBack() ? router.back() : router.replace("/home");

  useFocusEffect(useCallback(() => {
    if (!session) return;
    if (!/^\d+$/.test(id ?? "")) {
      setResult({ id, error: "missing" });
      return;
    }
    const controller = new AbortController();
    setResult(undefined);
    void api.request<SocialPost>(`/posts/${id}`, { signal: controller.signal })
      .then((post) => { if (!controller.signal.aborted) setResult({ id, post }); })
      .catch((failure) => {
        if (controller.signal.aborted) return;
        setResult({ id, error: failure instanceof ApiError && [403, 404].includes(failure.status) ? "missing" : "network" });
      });
    return () => controller.abort();
  }, [api, id, revision, session]));

  const available = result?.id === id ? result : undefined;
  const post = available?.post;
  const pictures = post?.image_urls ?? (post?.image_review && post.image_url ? [post.image_url] : []);
  const changeMode = (next?: Mode) => { setError(""); setMode(next); };

  useEffect(() => {
    if (!post || options !== "1") return;
    router.setParams({ options: "" });
    if (post.can_edit) {
      setError("");
      setMode("options");
    }
  }, [options, post, router]);

  if (!authenticating && !session) return <Redirect href="/login" />;

  async function save() {
    if (busy || !post?.can_edit || (!caption.trim() && !pictures.length)) return;
    setBusy(true);
    setError("");
    try {
      const updated = await api.request<SocialPost>(`/posts/${id}`, {
        method: "PATCH", body: JSON.stringify({ text: caption.trim(), visibility: audience }),
      });
      setResult({ id, post: updated });
      changeMode();
      setNotice(updated.image_review === "pending" && post.image_review !== "pending" ? "Sent for review." : "Post updated.");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t save changes.");
    } finally {
      setBusy(false);
    }
  }

  async function remove() {
    if (busy || !post?.can_edit) return;
    setBusy(true);
    setError("");
    try {
      await api.request(`/posts/${id}`, { method: "DELETE" });
      changeMode();
      router.dismissTo({ pathname: "/profile", params: { postResult: "deleted" } });
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t delete this post.");
    } finally {
      setBusy(false);
    }
  }

  return <SafeAreaView style={styles.page}>
    <View style={styles.top}>
      <Pressable accessibilityRole="button" accessibilityLabel="Back" onPress={back} style={styles.icon}>
        <Ionicons color={colors.ink} name="chevron-back" size={23} />
      </Pressable>
      <Text accessibilityRole="header" variant="heading">Post</Text>
      {post?.can_edit ? <Pressable accessibilityRole="button" accessibilityLabel="Post options" style={styles.icon}
        onPress={() => changeMode("options")}>
        <Ionicons color={colors.ink} name="ellipsis-horizontal" size={22} />
      </Pressable> : <View style={styles.icon} />}
    </View>
    <ScrollView contentContainerStyle={styles.content}>
      {!available ? <ScreenState kind="loading" /> : !post ? (
        <ScreenState kind="error" title={available.error === "missing" ? "Post unavailable" : "Couldn’t load this post"}
          actionLabel={available.error === "missing" ? "Go back" : "Try again"}
          onAction={available.error === "missing" ? back : () => setRevision((value) => value + 1)} />
      ) : <>
        {pictures.length === 1 ? <PostPhoto path={pictures[0]} /> : null}
        {pictures.length > 1 ? <View style={styles.gallery} onLayout={(event) => setRailWidth(event.nativeEvent.layout.width)}>
          <FreeRail>
            {railWidth ? pictures.map((path, index) => <View key={path} style={{ width: railWidth - spacing.md }}>
              <PostPhoto label={`Photo ${index + 1} of ${pictures.length}`} path={path} />
            </View>) : null}
          </FreeRail>
          <Text variant="small" muted>{pictures.length} photos</Text>
        </View> : null}
        {displayPostText(post) ? <Text>{displayPostText(post)}</Text> : null}
        <Text variant="small" muted>{postDate(post)}</Text>
        {post.preview_source === "socialpersona" ? <Text variant="small" muted>Demo</Text> : null}
        {post.can_edit && (post.visibility === "profile_only" || post.image_review === "pending" || post.image_review === "rejected") ?
          <Text variant="small" muted>{post.visibility === "profile_only" ? "Only you" :
            post.image_review === "pending" ? "Photos awaiting review" : "Photos weren’t approved"}</Text> : null}
        {post.activity_id ? <Button variant="ghost" onPress={() => router.push({ pathname: "/activity/[id]", params: { id: String(post.activity_id) } })}>
          View linked activity
        </Button> : null}
      </>}
    </ScrollView>
    <Toast message={notice} tone="success" duration={2500} onDismiss={clearNotice} style={styles.toast} />
    <BottomSheet visible={Boolean(mode && post?.can_edit)} dismissible={!busy} scrollable onClose={() => changeMode()}>
      {mode === "options" && post ? <>
        <Text variant="heading">Post options</Text>
        <Button onPress={() => {
          setCaption(post.text ?? "");
          setAudience(post.visibility === "public_tags" ? "public_tags" : "profile_only");
          changeMode("edit");
        }}>Edit post or audience</Button>
        <Button variant="ghost" onPress={() => changeMode("delete")}>Delete post</Button>
      </> : mode === "edit" ? <>
        <Text variant="heading">Edit post</Text>
        <Field label="Caption" multiline onChangeText={(value) => setCaption(value.slice(0, 2000))} value={caption} />
        <Button variant="ghost" disabled={busy} onPress={() => {
          if (audience === "public_tags" || user?.profile.share_posts) setAudience(audience === "public_tags" ? "profile_only" : "public_tags");
        }}>{audience === "public_tags" ? "Audience · People who can view my profile" : "Audience · Only me"}</Button>
        {audience === "profile_only" && !user?.profile.share_posts ? <Text variant="small" muted>Enable post sharing in You settings to share this post.</Text> : null}
        {error ? <Text accessibilityRole="alert">{error}</Text> : null}
        <Button variant="primary" disabled={busy || (!caption.trim() && !pictures.length)} loading={busy} onPress={() => void save()}>Save changes</Button>
        <Button variant="ghost" disabled={busy} onPress={() => changeMode()}>Cancel</Button>
      </> : mode === "delete" ? <>
        <Text variant="heading">Delete this post?</Text>
        {error ? <Text accessibilityRole="alert">{error}</Text> : null}
        <Button variant="primary" loading={busy} disabled={busy} onPress={() => void remove()}>Delete post</Button>
        <Button variant="ghost" disabled={busy} onPress={() => changeMode()}>Cancel</Button>
      </> : null}
    </BottomSheet>
  </SafeAreaView>;
}

const styles = StyleSheet.create({
  page: { flex: 1, backgroundColor: colors.bg },
  top: { width: "100%", maxWidth: 690, alignSelf: "center", flexDirection: "row", alignItems: "center",
    justifyContent: "space-between", paddingHorizontal: spacing.md },
  icon: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  content: { width: "100%", maxWidth: 690, alignSelf: "center", gap: spacing.md, padding: spacing.page },
  gallery: { gap: spacing.xs },
  toast: { position: "absolute", bottom: spacing.lg, alignSelf: "center" },
});
