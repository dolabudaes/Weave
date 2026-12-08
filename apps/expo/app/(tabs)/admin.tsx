import React from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { Pill } from "@/components/ui/Pill";
import { Text } from "@/components/ui/Text";
import { recommendationReason } from "@/components/social/profileDisplay";
import { PostPhoto } from "@/components/social/PostPhoto";
import { useSession } from "@/features/auth/session";
import { usePageLayout } from "@/theme/pageStyles";
import { colors, radius, spacing } from "@/theme/tokens";
import type { AdminAiJob, AdminReport, Recommendation, SocialPost, WeaveUser } from "@/types/weave";

const funnelStages = [
  ["intent_confirmed", "Intent confirmed"],
  ["candidate_found", "Candidate found"],
  ["introduction_offered", "Introduction offered"],
  ["mutual_acceptance", "Mutual acceptance"],
  ["conversation_started", "Conversation started"],
  ["two_way_conversation", "Two-way conversation"],
] as const;

type SocialFunnel = Record<(typeof funnelStages)[number][0], number> & {
  meaningful_connection_rate_7d: number | null;
  cohort_users_7d: number;
  cohort_connected_7d: number;
};

type ActivityCoverReview = {
  id: number;
  title: string;
  host: { display_name: string; username: string };
  cover_url: string;
  version: number;
};

export default function AdminScreen() {
  const page = usePageLayout();
  const { api, user } = useSession();
  const [metrics, setMetrics] = React.useState<Record<string, string | number>>({});
  const [funnel, setFunnel] = React.useState<SocialFunnel | null>(null);
  const [users, setUsers] = React.useState<WeaveUser[]>([]);
  const [reports, setReports] = React.useState<AdminReport[]>([]);
  const [photos, setPhotos] = React.useState<SocialPost[]>([]);
  const [covers, setCovers] = React.useState<ActivityCoverReview[]>([]);
  const [recommendations, setRecommendations] = React.useState<Recommendation[]>([]);
  const [jobs, setJobs] = React.useState<AdminAiJob[]>([]);
  const [error, setError] = React.useState("");
  const [saving, setSaving] = React.useState(false);

  const load = React.useCallback(async () => {
    setError("");
    try {
      const [nextMetrics, nextFunnel, nextUsers, nextReports, nextRecommendations, nextJobs, nextPhotos, nextCovers] = await Promise.all([
        api.request<Record<string, string | number>>("/admin/metrics"),
        api.request<SocialFunnel>("/admin/social-funnel"),
        api.request<WeaveUser[]>("/admin/users"),
        api.request<AdminReport[]>("/admin/reports"),
        api.request<Recommendation[]>("/admin/recommendations"),
        api.request<AdminAiJob[]>("/admin/ai-jobs"),
        api.request<SocialPost[]>("/admin/photo-review"),
        api.request<ActivityCoverReview[]>("/admin/activity-covers"),
      ]);
      setMetrics(nextMetrics);
      setFunnel(nextFunnel);
      setUsers(nextUsers);
      setReports(nextReports);
      setRecommendations(nextRecommendations);
      setJobs(nextJobs);
      setPhotos(nextPhotos);
      setCovers(nextCovers);
    } catch (nextError) {
      setError(nextError instanceof Error ? nextError.message : "Could not load admin data");
    }
  }, [api]);

  React.useEffect(() => {
    if (user?.role === "admin") void load();
  }, [load, user?.role]);

  const moderate = async (path: string, status: string) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      const body = new FormData();
      body.append("status", status);
      await api.request(path, { method: "PATCH", body });
      await load();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't save the review decision.");
    } finally {
      setSaving(false);
    }
  };

  const reviewPhoto = async (postId: number, approved: boolean) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await api.request(`/admin/photo-review/${postId}`, {
        method: "PATCH",
        body: JSON.stringify({ approved }),
      });
      setPhotos((current) => current.filter((post) => post.id !== postId));
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't review the photo.");
    } finally {
      setSaving(false);
    }
  };

  const reviewCover = async (cover: ActivityCoverReview, approved: boolean) => {
    if (saving) return;
    setSaving(true);
    setError("");
    try {
      await api.request(`/admin/activity-covers/${cover.id}`, {
        method: "PATCH", body: JSON.stringify({ approved, version: cover.version }),
      });
      setCovers((current) => current.filter((item) => item.id !== cover.id));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't review the cover.");
    } finally {
      setSaving(false);
    }
  };

  if (user?.role !== "admin") {
    return (
      <ScrollView contentContainerStyle={[page.shell, page.tabPadding, styles.content]} style={page.scroll}>
        <Text accessibilityRole="header" variant="display">Admin</Text>
        <Card title="Access denied">
          <Text muted>Admin access required.</Text>
        </Card>
      </ScrollView>
    );
  }

  return (
    <ScrollView contentContainerStyle={[page.shell, page.tabPadding, styles.content]} style={page.scroll}>
      <View style={styles.header}>
        <View>
          <Text accessibilityRole="header" variant="display">Admin</Text>
        </View>
        <Button onPress={load}>Refresh</Button>
      </View>
      {error ? <View style={styles.error}><Ionicons color={colors.warning} name="alert-circle-outline" size={18} /><Text>{error}</Text></View> : null}
      {funnel ? (
        <Card title="7-day meaningful connections">
          <View style={styles.funnel}>
            <Text variant="heading">
              {funnel.meaningful_connection_rate_7d === null ? "—" : `${(funnel.meaningful_connection_rate_7d * 100).toFixed(1)}%`}
            </Text>
            <Text muted>{funnel.cohort_users_7d
              ? `${funnel.cohort_connected_7d} of ${funnel.cohort_users_7d} users with a full seven-day observation window`
              : "The first cohort needs a full seven-day window."}</Text>
            {funnelStages.map(([key, label]) => (
              <View key={key} style={styles.funnelStage}>
                <Text>{label}</Text>
                <Text variant="label">{funnel[key]}</Text>
              </View>
            ))}
          </View>
        </Card>
      ) : null}
      <View style={styles.metrics}>
        {Object.entries(metrics).map(([label, value]) => (
          <View key={label} style={styles.metric}>
            <Text variant="heading">{String(value)}</Text>
            <Text variant="small" muted>{label}</Text>
          </View>
        ))}
      </View>
      <Card title="Photo review">
        {photos.length === 0 ? <Text muted>No photos waiting for review.</Text> : null}
        {photos.map((photo) => (
          <View key={photo.id} style={styles.rowItem}>
            {(photo.image_urls ?? (photo.image_url ? [photo.image_url] : [])).map((path, index) =>
              <PostPhoto key={path} label={`Photo ${index + 1} awaiting review`} path={path} />)}
            {photo.text ? <Text>{photo.text}</Text> : null}
            <View style={styles.reportActions}>
              <Button disabled={saving} onPress={() => void reviewPhoto(photo.id, true)} variant="primary">Approve</Button>
              <Button disabled={saving} onPress={() => void reviewPhoto(photo.id, false)}>Reject</Button>
            </View>
          </View>
        ))}
      </Card>
      <Card title="Activity cover review">
        {!covers.length ? <Text muted>No activity covers awaiting review.</Text> : null}
        {covers.map((cover) => (
          <View key={cover.id} style={styles.rowItem}>
            <PostPhoto label={`Cover for ${cover.title}`} path={cover.cover_url} />
            <Text variant="label">{cover.title}</Text>
            <Text muted>{cover.host.display_name || cover.host.username}</Text>
            <View style={styles.reportActions}>
              <Button disabled={saving} onPress={() => void reviewCover(cover, true)} variant="primary">Approve</Button>
              <Button disabled={saving} onPress={() => void reviewCover(cover, false)}>Reject</Button>
            </View>
          </View>
        ))}
      </Card>
      <Card title="Users">
        {users.map((item) => (
          <View key={item.id} style={styles.rowItem}>
            <View style={styles.rowHeader}>
              <Text>{item.email}</Text>
              <Pill tone="outline">{item.role}</Pill>
            </View>
            <Text muted>#{item.id} · {item.username} · {item.status} · {item.is_test_account ? "Test account" : "Real user"}</Text>
            {item.role !== "admin" ? (
              <Button
                disabled={saving}
                onPress={() => void moderate(`/admin/users/${item.id}/status`, item.status === "suspended" ? "active" : "suspended")}
              >
                {item.status === "suspended" ? "Restore account" : "Suspend account"}
              </Button>
            ) : null}
          </View>
        ))}
      </Card>
      <Card title="Recommendations">
        {recommendations.map((item) => (
          <View key={item.id} style={styles.rowItem}>
            <Text>#{item.id} · {item.status || "pending"}</Text>
            <Text muted>{recommendationReason(item)}</Text>
          </View>
        ))}
      </Card>
      <Card title="Reports">
        {reports.map((item) => (
          <View key={item.id} style={styles.rowItem}>
            <View style={styles.rowHeader}>
              <Text>#{item.id} · {item.category}</Text>
              <Pill tone="outline">{item.status}</Pill>
            </View>
            <Text muted>Account #{item.reported_user_id} · {item.description || "No description"}</Text>
            {item.activity_message_id && item.reported_activity_title ? (
              <Text muted>Group message in {item.reported_activity_title}</Text>
            ) : null}
            {item.reported_content ? <Text>{item.reported_content}</Text> : null}
            {item.reported_image_url ? <PostPhoto label="Reported photo" path={item.reported_image_url} /> : null}
            {item.status === "open" ? (
              <View style={styles.reportActions}>
                <Button disabled={saving} onPress={() => void moderate(`/admin/reports/${item.id}`, "dismissed")}>Dismiss</Button>
                <Button disabled={saving} onPress={() => void moderate(`/admin/reports/${item.id}`, "resolved")}>Resolve</Button>
                {item.post_id || item.message_id || item.activity_id ? (
                  <Button disabled={saving} onPress={() => void moderate(`/admin/reports/${item.id}`, "removed")}>Remove content</Button>
                ) : null}
              </View>
            ) : null}
          </View>
        ))}
      </Card>
      <Card title="AI jobs">
        {jobs.map((item, index) => (
          <View key={`${item.provider}-${index}`} style={styles.rowItem}>
            <View style={styles.rowHeader}>
              <Text>{item.provider}</Text>
              <Pill tone="outline">{item.status}</Pill>
            </View>
            <Text muted>{item.model || "No model recorded"} · {item.failed_reason || "No failure"}</Text>
          </View>
        ))}
      </Card>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: {
    gap: spacing.lg,
    paddingTop: spacing.lg,
  },
  reportActions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.lg,
    paddingTop: spacing.lg,
  },
  metrics: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
    marginTop: spacing.md,
  },
  funnel: { gap: spacing.sm, paddingTop: spacing.sm },
  funnelStage: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", gap: spacing.md },
  metric: {
    width: "48%",
    borderRadius: radius.md,
    backgroundColor: colors.soft,
    padding: spacing.md,
  },
  rowItem: {
    gap: spacing.xs,
    marginTop: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.soft,
    padding: spacing.md,
  },
  rowHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  error: {
    flexDirection: "row",
    gap: spacing.sm,
    alignItems: "center",
    borderRadius: radius.md,
    backgroundColor: colors.dangerBg,
    padding: spacing.md,
  },
});
