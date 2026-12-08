import { useMemo, useState, type ReactNode } from "react";
import { FlatList, Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Avatar } from "@/components/ui/Avatar";
import { Skeleton } from "@/components/ui/Skeleton";
import { Text } from "@/components/ui/Text";
import { usePageLayout } from "@/theme/pageStyles";
import { colors, radius, spacing } from "@/theme/tokens";
import type { SocialPost } from "@/types/weave";
import { displayImageCaption, displayPostText, postDate, postKey } from "./profileDisplay";
import { postPreview } from "./profileContent";
import { PostPhoto } from "./PostPhoto";

type FeedProps = {
  posts: SocialPost[];
  authorName: string;
  authorImageUrl?: string;
  header?: ReactNode;
  footer?: ReactNode;
  inTab?: boolean;
  loading?: boolean;
  more?: boolean;
  error?: string;
  refreshing?: boolean;
  onRefresh?: () => void;
  onLoadMore?: () => void;
  onReportPost?: (postId: number) => void;
  onOpenPost?: (postId: number) => void;
  onPostOptions?: (postId: number) => void;
  onCreatePost?: () => void;
};

export function SocialPostFeed({
  posts, authorName, authorImageUrl, header, footer, inTab = false, loading = false, more = false, error,
  refreshing, onRefresh, onLoadMore, onReportPost, onOpenPost, onPostOptions, onCreatePost,
}: FeedProps) {
  const page = usePageLayout();
  const visible = useMemo(() => [...posts].sort((a, b) =>
    (Date.parse(b.posted_at ?? "") || 0) - (Date.parse(a.posted_at ?? "") || 0) || b.id - a.id
  ), [posts]);

  return (
    <FlatList
      ListHeaderComponent={<>
        {header}
        <Text accessibilityRole="header" variant="heading" style={styles.feedTitle}>Posts</Text>
      </>}
      ListEmptyComponent={loading ? <Skeleton /> : !error ? <View style={styles.empty}>
        <Text muted>{onCreatePost ? "No posts yet." : "No shared posts yet."}</Text>
        {onCreatePost ? <PostLink label="New post" onPress={onCreatePost} /> : null}
      </View> : null}
      ListFooterComponent={error || more || footer ? <View style={styles.footer}>
        {error ? <Text accessibilityRole="alert" muted>{error}</Text> : null}
        {error && onRefresh ? <PostLink label="Try again" onPress={onRefresh} disabled={loading} /> :
          more && onLoadMore ? <PostLink label={loading ? "Loading…" : "More posts"} onPress={onLoadMore} disabled={loading} /> : null}
        {footer}
      </View> : null}
      contentContainerStyle={[page.tabPadding, styles.listContent, !inTab && styles.detailPadding]}
      data={visible}
      keyExtractor={postKey}
      onRefresh={onRefresh}
      refreshing={refreshing ?? false}
      ItemSeparatorComponent={PostSeparator}
      renderItem={({ item }) => (
        <SocialPostItem
          authorName={authorName}
          authorImageUrl={authorImageUrl}
          onOpen={onOpenPost ? () => onOpenPost(item.id) : undefined}
          onOptions={onPostOptions ? () => onPostOptions(item.id) : undefined}
          onReport={onReportPost ? () => onReportPost(item.id) : undefined}
          post={item}
        />
      )}
      showsVerticalScrollIndicator={false}
      style={page.scroll}
    />
  );
}

function PostSeparator() {
  return <View style={styles.separator} />;
}

function PostLink({ label, onPress, disabled = false }: { label: string; onPress: () => void; disabled?: boolean }) {
  return <Pressable accessibilityRole="button" disabled={disabled} style={styles.link} onPress={onPress}>
    <Text variant="label" style={styles.linkText}>{label}</Text>
  </Pressable>;
}

function SocialPostItem({ post, authorName, authorImageUrl, onOpen, onOptions, onReport }: {
  post: SocialPost;
  authorName: string;
  authorImageUrl?: string;
  onOpen?: () => void;
  onOptions?: () => void;
  onReport?: () => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const text = displayPostText(post) || displayImageCaption(post);
  const { excerpt, canExpand } = postPreview(text);
  const photos = post.image_urls?.length ? post.image_urls : post.image_review && post.image_url ? [post.image_url] : [];
  const date = post.posted_at ? postDate(post) : "";
  const openMenu = onOptions ?? onReport;
  const byline = <>
    <Avatar name={authorName} imageUrl={authorImageUrl} size={34} />
    <View style={styles.postMeta}>
      <Text variant="label">{authorName}</Text>
      {date ? <Text variant="small" muted>{date}</Text> : null}
    </View>
  </>;

  return (
    <View style={styles.post}>
      <View style={styles.postHeader}>
        {onOpen ? <Pressable accessibilityRole="button" accessibilityHint="Opens this post" onPress={onOpen}
          style={({ pressed }) => [styles.byline, pressed && styles.pressed]}>{byline}</Pressable>
          : <View style={styles.byline}>{byline}</View>}
        {onOptions && post.visibility === "profile_only" ? <Ionicons accessibilityLabel="Only you"
          color={colors.muted} name="lock-closed-outline" size={15} /> : null}
        {openMenu ? <Pressable accessibilityLabel={onOptions ? "Post options" : "Report post"} accessibilityRole="button"
          onPress={openMenu} style={({ pressed }) => [styles.icon, pressed && styles.pressed]}>
          <Ionicons color={colors.ink} name="ellipsis-horizontal" size={20} />
        </Pressable> : null}
      </View>
      {text ? <View>
        <Text style={styles.postBody}>{expanded ? text : excerpt}</Text>
        {canExpand ? <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
          onPress={() => setExpanded((value) => !value)} style={styles.link}>
          <Text variant="label" style={styles.linkText}>{expanded ? "See less" : "See more"}</Text>
        </Pressable> : null}
      </View> : null}
      {photos.length ? onOpen ? <Pressable accessibilityRole="button" accessibilityLabel={photos.length > 1
        ? `View all ${photos.length} photos` : "View photo"} onPress={onOpen} style={({ pressed }) => pressed && styles.pressed}>
        <PostPhoto path={photos[0]} fit="cover" />
        {photos.length > 1 ? <View pointerEvents="none" style={styles.galleryBadge}>
          <Ionicons color={colors.ink} name="copy-outline" size={15} />
        </View> : null}
      </Pressable> : <PostPhoto path={photos[0]} fit="cover" /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  listContent: { width: "100%", maxWidth: 680, alignSelf: "center" },
  detailPadding: { paddingBottom: spacing.xl },
  feedTitle: { marginTop: spacing.md, marginBottom: spacing.xs },
  empty: { alignItems: "flex-start", gap: spacing.xs, paddingVertical: spacing.md },
  footer: { gap: spacing.sm, paddingVertical: spacing.md },
  post: { gap: spacing.sm, paddingVertical: spacing.md },
  postHeader: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  byline: { flex: 1, minHeight: 44, minWidth: 0, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  postMeta: { flex: 1, minWidth: 0, gap: 1 },
  postBody: { lineHeight: 23 },
  separator: { height: StyleSheet.hairlineWidth, backgroundColor: colors.line },
  icon: { width: 44, height: 44, justifyContent: "center", alignItems: "center" },
  link: { minHeight: 44, alignSelf: "flex-start", justifyContent: "center" },
  linkText: { color: colors.forest },
  galleryBadge: { position: "absolute", right: spacing.sm, top: spacing.sm, padding: spacing.xs,
    backgroundColor: colors.paper, borderRadius: radius.sm },
  pressed: { opacity: 0.72 },
});
