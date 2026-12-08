import { useEffect, useState } from "react";
import { Ionicons } from "@expo/vector-icons";
import * as Linking from "expo-linking";
import { Image, Platform, Share, StyleSheet, TextInput, View, type ImageSourcePropType, type StyleProp, type ViewStyle } from "react-native";
import { useAppActive } from "@/components/motion/useMotion";
import { usePostPhotoSource } from "@/components/social/PostPhoto";
import { avatarImageUrl } from "@/components/social/profileDisplay";
import { Avatar } from "@/components/ui/Avatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { IconButton } from "@/features/noa/Editorial";
import { topicPhotography } from "@/theme/editorialPhotography";
import { colors, fonts, radius, spacing } from "@/theme/tokens";
import { activityPersonName, type Activity, type ActivityPerson } from "./models";

export function useActivityExpiry(endsAt?: string) {
  const active = useAppActive();
  const [, setElapsed] = useState<string>();
  useEffect(() => {
    if (!endsAt || !active) return;
    const end = Date.parse(endsAt);
    if (!Number.isFinite(end)) return;
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const delay = end - Date.now();
      if (delay <= 0) setElapsed(endsAt);
      else timer = setTimeout(schedule, Math.min(delay, 2_147_483_647));
    }
    schedule();
    return () => clearTimeout(timer);
  }, [active, endsAt]);
}

export function useActivityPhoto(activity: Pick<Activity, "cover_url" | "interest"> | undefined, preview?: ImageSourcePropType) {
  const path = activity?.cover_url ?? undefined;
  const { source, failed } = usePostPhotoSource(path);
  const [failedPath, setFailedPath] = useState<string>();
  const waitingForCover = path && path !== failedPath && !failed;
  const remote = waitingForCover ? source : undefined;
  const editorial = activity?.interest ? topicPhotography(activity.interest)?.source : undefined;
  return {
    source: remote ?? (!activity || waitingForCover ? preview : undefined) ?? editorial,
    onError: remote ? () => setFailedPath(path) : undefined,
  };
}

export function ActivityCover({ source, onError, style }: {
  source?: ImageSourcePropType;
  onError?: () => void;
  style?: StyleProp<ViewStyle>;
}) {
  return (
    <View style={[styles.cover, style]}>
      {source
        ? <Image accessible={false} resizeMode="cover" onError={onError} source={source} style={styles.image} />
        : <Ionicons accessible={false} name="calendar-outline" size={34} color={colors.forest} />}
    </View>
  );
}

export function ActivityAvatar({ person, size = 36 }: { person: ActivityPerson; size?: number }) {
  return <Avatar name={activityPersonName(person)} imageUrl={avatarImageUrl(person.avatar_url ?? undefined)} size={size} />;
}

export function ActivityMeta({ icon, children }: { icon: keyof typeof Ionicons.glyphMap; children: string }) {
  return <View style={styles.meta}>
    <Ionicons name={icon} color={colors.forest} size={17} />
    <Text muted style={styles.metaText}>{children}</Text>
  </View>;
}

export function ActivityShare({ activity }: { activity: Activity }) {
  const [linkOpen, setLinkOpen] = useState(false);
  const [copied, setCopied] = useState(false);
  const path = `/activity/${activity.id}`;
  const title = activity.visibility === "public" ? activity.title : "Weave activity";
  const url = Platform.OS === "web" && typeof window !== "undefined"
    ? new URL(path, window.location.origin).href
    : Linking.createURL(path, { scheme: "weave" });

  async function share() {
    if (Platform.OS === "web") {
      if (typeof navigator.share === "function") {
        try { await navigator.share({ title, url }); return; }
        catch (failure) { if (failure instanceof Error && failure.name === "AbortError") return; }
      }
    } else {
      try {
        await Share.share(Platform.OS === "ios" ? { title, message: title, url } : { title, message: `${title}\n${url}` });
        return;
      } catch {
        // The selectable link is also available when system sharing fails.
      }
    }
    setCopied(false);
    setLinkOpen(true);
  }

  return <>
    <IconButton icon="share-outline" label="Share activity" onPress={() => void share()} />
    <BottomSheet accessibilityLabel="Share activity" visible={linkOpen} onClose={() => setLinkOpen(false)}>
      <Text accessibilityRole="header" variant="heading">Share activity</Text>
      {activity.visibility === "connections" ? <Text muted>People who have access can open this link.</Text> : null}
      <TextInput accessibilityLabel="Activity link" editable={false} selectTextOnFocus value={url} style={styles.link} />
      {Platform.OS === "web" && typeof navigator !== "undefined" && navigator.clipboard ? (
        <Button variant="primary" onPress={() => void navigator.clipboard.writeText(url).then(() => setCopied(true)).catch(() => setCopied(false))}>
          {copied ? "Link copied" : "Copy link"}
        </Button>
      ) : null}
    </BottomSheet>
  </>;
}

const styles = StyleSheet.create({
  cover: { width: "100%", overflow: "hidden", backgroundColor: colors.sage, alignItems: "center", justifyContent: "center" },
  image: { width: "100%", height: "100%" },
  meta: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  metaText: { flex: 1, minWidth: 0 },
  link: { minHeight: 48, backgroundColor: colors.surface, color: colors.ink, fontFamily: fonts.sans, fontSize: 14, paddingHorizontal: spacing.md, borderRadius: radius.md },
});
