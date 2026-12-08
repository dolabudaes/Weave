import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";
import { Reveal } from "@/components/motion/Reveal";
import { Avatar } from "@/components/ui/Avatar";
import { Text } from "@/components/ui/Text";
import { colors, spacing } from "@/theme/tokens";
import { ExampleAccountLabel } from "./ExampleAccountLabel";
import { InterestTagList } from "./InterestTagList";

export const PROFILE_AVATAR_SIZE = 72;

export function ProfileHeader({
  name, imageUrl, avatar, demo, bio, connections, postCount, interests, sharedInterests, action, onInterest,
}: {
  name: string;
  imageUrl?: string;
  avatar?: ReactNode;
  demo?: boolean;
  bio?: string;
  connections?: number;
  postCount?: number;
  interests: string[];
  sharedInterests?: string[];
  action?: ReactNode;
  onInterest: (topic: string) => void;
}) {
  const counts = [
    postCount != null ? `${postCount} ${postCount === 1 ? "post" : "posts"}` : "",
    connections != null ? `${connections} ${connections === 1 ? "connection" : "connections"}` : "",
  ].filter(Boolean).join(" · ");

  return (
    <Reveal style={styles.header}>
      <View style={styles.identity}>
        {avatar ?? <Avatar name={name} imageUrl={imageUrl} size={PROFILE_AVATAR_SIZE} />}
        <View style={styles.meta}>
          <View style={styles.name}>
            <Text accessibilityRole="header" variant="title" style={styles.displayName}>{name}</Text>
            <ExampleAccountLabel example={demo} />
          </View>
          {counts ? <Text variant="small" muted>{counts}</Text> : null}
        </View>
      </View>
      {bio ? <Text>{bio}</Text> : null}
      {action ? <View style={styles.action}>{action}</View> : null}
      <InterestTagList tags={interests} shared={sharedInterests} onSelect={onInterest} />
    </Reveal>
  );
}

const styles = StyleSheet.create({
  header: { gap: spacing.sm, paddingBottom: spacing.sm },
  identity: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  meta: { flex: 1, minWidth: 0, gap: spacing.xs },
  name: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: spacing.sm },
  displayName: { color: colors.ink, flexShrink: 1 },
  action: { alignSelf: "flex-start" },
});
