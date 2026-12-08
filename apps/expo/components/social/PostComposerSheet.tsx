import { useRef, useState } from "react";
import * as ImagePicker from "expo-image-picker";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { Image, Platform, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { EditorialRow, typeStyles } from "@/features/noa/Editorial";
import { colors, radius, spacing } from "@/theme/tokens";
import type { SocialPost } from "@/types/weave";

export function PostComposerSheet({ visible, onClose, onPrivacy, onPublished, chooser, activity }: {
  visible: boolean;
  onClose: () => void;
  onPrivacy: () => void;
  onPublished: (message: string) => void;
  chooser?: { post: () => void; activity: () => void };
  activity?: { id: number; title: string; visibility: "public" | "connections" };
}) {
  const { api, user } = useSession();
  const [draft, setDraft] = useState("");
  const [photoUris, setPhotoUris] = useState<string[]>([]);
  const [share, setShare] = useState(!activity);
  const [linkActivity, setLinkActivity] = useState(Boolean(activity));
  const [notice, setNotice] = useState("");
  const [picking, setPicking] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const pickingRef = useRef(false);
  const publishingRef = useRef(false);
  const canShare = Boolean(user?.profile.share_posts) && (!activity || activity.visibility === "public" || !linkActivity);
  const busy = picking || publishing;
  const heading = activity ? "Share a moment" : "New post";

  async function choosePhoto() {
    if (pickingRef.current || publishingRef.current) return;
    pickingRef.current = true;
    setNotice("");
    setPicking(true);
    try {
      const remaining = 6 - photoUris.length;
      if (!remaining) return;
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ["images"], quality: 1, allowsMultipleSelection: true, selectionLimit: remaining, orderedSelection: true,
      });
      if (result.canceled) return;
      const chosen: string[] = [];
      for (const asset of result.assets.slice(0, remaining)) {
        const image = ImageManipulator.manipulate(asset.uri);
        if (Math.max(asset.width, asset.height) > 1600) {
          image.resize(asset.width >= asset.height ? { width: 1600 } : { height: 1600 });
        }
        const rendered = await image.renderAsync();
        const photo = await rendered.saveAsync({ compress: 0.78, format: SaveFormat.JPEG });
        chosen.push(photo.uri);
      }
      setPhotoUris((current) => [...current, ...chosen]);
    } catch {
      setNotice("Couldn't open that photo. Choose a different one.");
    } finally {
      pickingRef.current = false;
      setPicking(false);
    }
  }

  async function publish() {
    const text = draft.trim();
    if ((!text && !photoUris.length) || publishingRef.current || pickingRef.current) return;
    const visibility = canShare && share ? "public_tags" : "profile_only";
    publishingRef.current = true;
    setPublishing(true);
    setNotice("");
    try {
      if (photoUris.length) {
        const form = new FormData();
        for (const [index, uri] of photoUris.entries()) {
          const field = photoUris.length === 1 ? "file" : "files";
          const name = `photo-${index + 1}.jpg`;
          if (Platform.OS === "web") {
            const image = await fetch(uri);
            if (!image.ok) throw new Error("Choose the photo again to retry the upload.");
            form.append(field, await image.blob(), name);
          } else {
            form.append(field, { uri, name, type: "image/jpeg" } as unknown as Blob);
          }
        }
        form.append("text", text);
        form.append("visibility", visibility);
        if (activity && linkActivity) form.append("activity_id", String(activity.id));
        await api.request<SocialPost>("/posts/photo", { body: form, method: "POST" });
      } else {
        await api.request<SocialPost>("/posts", {
          body: JSON.stringify({ text, visibility, ...(activity && linkActivity ? { activity_id: activity.id } : {}) }),
          method: "POST",
        });
      }
      setDraft("");
      setPhotoUris([]);
      onClose();
      onPublished(photoUris.length && visibility === "public_tags" ? "Post submitted for review." : activity ? "Moment saved." : "Post saved.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn't publish the post.");
    } finally {
      publishingRef.current = false;
      setPublishing(false);
    }
  }

  return <BottomSheet accessibilityLabel={chooser ? "Create" : heading} dismissible={!busy} onClose={onClose} scrollable visible={visible}>
    {chooser ? <View style={styles.composer}>
      <Text accessibilityRole="header" variant="title">Create</Text>
      <EditorialRow icon="images-outline" label="Create a post" detail="Share a moment from your day" onPress={chooser.post} />
      <EditorialRow icon="calendar-outline" label="Create an activity" detail="Make a plan with other people" onPress={chooser.activity} />
    </View> : <View style={styles.composer}>
      <Text accessibilityRole="header" variant="title">{heading}</Text>
      {activity ? <Text muted variant="small">From {activity.title}</Text> : null}
      <Field multiline onChangeText={(value) => setDraft(value.slice(0, 2000))} placeholder="Write something or pick a photo" value={draft} />
      {photoUris.length ? <View style={styles.previews}>{photoUris.map((uri, index) => (
        <View key={uri} style={styles.preview}>
          <Image accessibilityLabel={`Selected photo ${index + 1}`} source={{ uri }} style={styles.previewImage} />
          <Pressable accessibilityRole="button" accessibilityLabel={`Remove photo ${index + 1}`} disabled={busy}
            onPress={() => setPhotoUris((current) => current.filter((item) => item !== uri))} style={styles.remove}>
            <Ionicons name="close" size={19} color={colors.ink} />
          </Pressable>
        </View>
      ))}</View> : null}
      {notice ? <Text accessibilityRole="alert" style={typeStyles.error}>{notice}</Text> : null}
      <View style={styles.actions}>
        {photoUris.length < 6 ? <Button disabled={busy} onPress={choosePhoto}>
          {picking ? "Opening photos…" : "Add photos"}
        </Button> : null}
        <Button disabled={busy || (!draft.trim() && !photoUris.length)} onPress={publish} variant="primary">
          {publishing ? "Publishing…" : "Publish"}
        </Button>
      </View>
      {activity ? <Button
        disabled={busy} onPress={() => {
          if (!linkActivity && activity.visibility === "connections") setShare(false);
          setLinkActivity((value) => !value);
        }} variant="secondary"
      >{linkActivity ? "Activity linked · Remove link" : "Link this activity"}</Button> : null}
      {activity?.visibility === "connections" && linkActivity
        ? <Text muted variant="small">Only you can see a post linked to a connections-only activity.</Text>
        : <Button disabled={busy} onPress={canShare ? () => setShare((value) => !value) : onPrivacy} variant="ghost">
          {canShare ? share ? "Audience · People who can view my profile" : "Audience · Only me" : "Only me · Post sharing settings"}
        </Button>}
      <Button disabled={busy} onPress={onClose} variant="ghost">Close</Button>
    </View>}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  composer: { gap: spacing.md },
  previews: { flexDirection: "row", flexWrap: "wrap", gap: spacing.xs },
  preview: { width: "30%", aspectRatio: 1, borderRadius: radius.sm, overflow: "hidden", backgroundColor: colors.surface },
  previewImage: { width: "100%", height: "100%" },
  remove: { position: "absolute", top: 2, right: 2, width: 44, height: 44, alignItems: "center",
    justifyContent: "center", borderRadius: 22, backgroundColor: colors.bg },
  actions: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: spacing.sm },
});
