import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, View } from "react-native";
import { Avatar } from "@/components/ui/Avatar";
import { Text } from "@/components/ui/Text";
import { colors, spacing } from "@/theme/tokens";
import type { FeedPost } from "@/types/weave";
import { PostPhoto } from "./PostPhoto";
import { avatarImageUrl, displayPostText } from "./profileDisplay";

export function CommunityPost({ post, onPress, onOptions, onOpenPost }: {
  post: FeedPost; onPress: () => void; onOptions?: () => void; onOpenPost?: () => void;
}) {
  const name = post.author.display_name || post.author.username;
  const text = displayPostText(post);
  const content = <>
    {post.image_url ? <PostPhoto path={post.image_url} fit="cover" label={`Photo shared by ${name}`} /> : null}
    {text ? <Text style={styles.postText}>{text}</Text> : null}
  </>;
  return (
    <View style={styles.post}>
      <View style={styles.author}>
        <Pressable accessibilityRole="button" accessibilityLabel={`View ${name}`} onPress={onPress}
          style={({ pressed }) => [styles.byline, pressed && styles.pressed]}>
          <Avatar size={39} name={name} imageUrl={avatarImageUrl(post.author.avatar_url)} />
          <Text variant="label" numberOfLines={1} style={styles.authorName}>{name}</Text>
          <ExampleAccountLabel example={post.author.is_demo} />
        </Pressable>
        {onOptions ? <Pressable accessibilityRole="button" accessibilityLabel="Post options" onPress={onOptions} style={styles.options}>
          <Ionicons name="ellipsis-horizontal" color={colors.ink} size={20} />
        </Pressable> : null}
      </View>
      {onOpenPost ? <Pressable accessibilityRole="button" accessibilityHint="Opens the full post" onPress={onOpenPost}
        style={({ pressed }) => pressed && styles.pressed}>{content}</Pressable> : content}
    </View>
  );
}

const styles = StyleSheet.create({
  post: { paddingBottom: spacing.xl, gap: spacing.sm },
  author: { minHeight: 48, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  byline: { flex: 1, minWidth: 0, minHeight: 44, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  authorName: { flexShrink: 1 },
  options: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  postText: { paddingVertical: spacing.xs, lineHeight: 23 },
  pressed: { opacity: 0.72 },
});
