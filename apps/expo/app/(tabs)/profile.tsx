import React from "react";
import { Platform, Pressable, Share, StyleSheet, View } from "react-native";
import { type Href, useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { LegalLinks } from "@/components/legal";
import { PostComposerSheet } from "@/components/social/PostComposerSheet";
import { ProfileHeader } from "@/components/social/ProfileHeader";
import { SafetySettingsSheet } from "@/components/social/SafetySettingsSheet";
import { SocialPostFeed } from "@/components/social/SocialPostGrid";
import { useOwnPosts } from "@/components/social/useOwnPosts";
import { personAvatarUrl, personBio, personName, tagsFromSignals, visibleProfileBio } from "@/components/social/profileDisplay";
import { Button } from "@/components/ui/Button";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Field } from "@/components/ui/Field";
import { MotionSwitch } from "@/components/ui/MotionSwitch";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { usePageLayout } from "@/theme/pageStyles";
import { useSession } from "@/features/auth/session";
import { EditorialRow } from "@/features/noa/Editorial";
import { interestDisplayName } from "@/features/discovery/DiscoveryFields";
import { interestRouteId } from "@/theme/editorialPhotography";
import { colors, radius, spacing } from "@/theme/tokens";
import type { Connection, ProfileSignal, UserProfile, WeaveUser } from "@/types/weave";

export default function ProfileScreen() {
  const router = useRouter();
  const page = usePageLayout();
  const { compose, settings, postResult } = useLocalSearchParams<{ compose?: string; settings?: string; postResult?: string }>();
  const { api, logout, refreshMe, user } = useSession();
  const { posts, more, postCount, error, loading, refreshing, reload, loadMore, refresh } = useOwnPosts();
  const userId = user?.id;
  const [identity, setIdentity] = React.useState<{ owner: number; signals?: ProfileSignal[]; followed?: string[]; connections?: number }>();
  const [notice, setNotice] = React.useState("");
  const [composing, setComposing] = React.useState(false);
  const [settingsOpen, setSettingsOpen] = React.useState(false);
  const [editing, setEditing] = React.useState(false);
  const clearNotice = React.useCallback(() => setNotice(""), []);

  useFocusEffect(React.useCallback(() => {
    if (compose === "1") {
      setComposing(true);
      router.setParams({ compose: "" });
    }
    if (settings === "posts") {
      setSettingsOpen(true);
      router.setParams({ settings: "" });
    }
    if (postResult === "deleted") {
      setNotice("Post deleted.");
      router.setParams({ postResult: "" });
    }
  }, [compose, postResult, router, settings]));

  useFocusEffect(React.useCallback(() => {
    if (!userId) return;
    const controller = new AbortController();
    function update(result: Partial<NonNullable<typeof identity>>) {
      if (controller.signal.aborted) return;
      setIdentity((current) => ({ ...(current?.owner === userId ? current : {}), ...result, owner: userId! }));
    }
    void api.request<ProfileSignal[]>("/profile/signals", { signal: controller.signal }).then((signals) => update({ signals })).catch(() => undefined);
    void api.request<string[]>("/interests/following", { signal: controller.signal }).then((followed) => update({ followed })).catch(() => undefined);
    void api.request<Connection[]>("/connections", { signal: controller.signal })
      .then((connections) => update({ connections: connections.filter((entry) => entry.status === "active").length }))
      .catch(() => undefined);
    return () => controller.abort();
  }, [api, userId]));

  const displayName = personName(user ?? undefined);
  const current = identity?.owner === userId ? identity : undefined;
  const interestTags = [...(current?.followed ?? []).map(interestDisplayName), ...tagsFromSignals(current?.signals ?? [], Number.POSITIVE_INFINITY)];
  const bio = personBio(user ?? undefined);
  const open = (href: Href) => { setSettingsOpen(false); router.push(href); };

  return (
    <View style={styles.page}>
      <SocialPostFeed
        inTab
        authorName={displayName}
        authorImageUrl={personAvatarUrl(user ?? undefined)}
        header={
          <View style={styles.headerContent}>
            <View style={styles.topBar}>
              <Text accessibilityRole="header" variant="display">You</Text>
              <View style={styles.toolbar}>
                <Pressable accessibilityLabel="New post" accessibilityRole="button"
                  onPress={() => setComposing(true)} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
                  <Ionicons color={colors.ink} name="add" size={23} />
                </Pressable>
                <Pressable accessibilityLabel="Settings" accessibilityRole="button"
                  onPress={() => setSettingsOpen(true)} style={({ pressed }) => [styles.iconButton, pressed && styles.pressed]}>
                  <Ionicons color={colors.ink} name="ellipsis-horizontal" size={21} />
                </Pressable>
              </View>
            </View>
            <ProfileHeader name={displayName} imageUrl={personAvatarUrl(user ?? undefined)} demo={user?.is_demo} bio={bio}
              connections={current?.connections} postCount={postCount} interests={interestTags}
              action={<Button onPress={() => setEditing(true)}>Edit profile</Button>}
              onInterest={(topic) => router.push({ pathname: "/interest/[id]", params: { id: interestRouteId(topic) } })} />
          </View>
        }
        posts={posts}
        more={more}
        error={error}
        loading={loading}
        refreshing={refreshing}
        onLoadMore={loadMore}
        onRefresh={refresh}
        onCreatePost={() => setComposing(true)}
        onOpenPost={(id) => router.push({ pathname: "/post/[id]", params: { id: String(id) } })}
        onPostOptions={(id) => router.push({ pathname: "/post/[id]", params: { id: String(id), options: "1" } })}
      />
      <Toast message={notice} tone="success" style={[styles.toast, { bottom: page.bottomInset }]} duration={2500} onDismiss={clearNotice} />
      <PostComposerSheet visible={composing} onClose={() => setComposing(false)}
        onPrivacy={() => { setComposing(false); setSettingsOpen(true); }}
        onPublished={(message) => { setNotice(message); reload(); }} />
      <EditProfileSheet key={editing ? "edit" : "closed"} onClose={() => setEditing(false)} visible={editing} />
      <SettingsSheet
        onClose={() => setSettingsOpen(false)}
        onActivities={() => open("/activity/mine")}
        onConnections={() => open({ pathname: "/introductions", params: { view: "history" } } as Href)}
        onMemory={() => open("/memory")}
        onAvailability={() => open("/availability")}
        onAdmin={user?.role === "admin" ? () => open("/admin") : undefined}
        onDiscovery={() => open("/discovery-preferences")}
        onNotifications={() => open({ pathname: "/connections", params: { view: "notifications", preferences: "1" } })}
        onLogout={logout}
        onSaved={refreshMe}
        profile={user?.profile}
        request={(path, options) => api.request(path, options)}
        visible={settingsOpen}
      />
    </View>
  );
}

function EditProfileSheet({ onClose, visible }: { onClose: () => void; visible: boolean }) {
  const { api, refreshMe, user } = useSession();
  const [name, setName] = React.useState(user ? personName(user) : "");
  const [bio, setBio] = React.useState(visibleProfileBio(user?.profile.bio, user?.is_demo));
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");

  const save = async () => {
    setSaving(true);
    setError("");
    try {
      await api.request("/me/profile", {
        method: "PATCH",
        body: JSON.stringify({ display_name: name.trim(), bio: bio.trim() }),
      });
      await refreshMe();
      onClose();
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't save your profile.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <BottomSheet onClose={() => { if (!saving) onClose(); }} scrollable visible={visible}>
      <Text variant="heading">Edit profile</Text>
      <Field label="Display name" onChangeText={(value) => setName(value.slice(0, 80))} value={name} />
      <Field label="Bio" multiline onChangeText={(value) => setBio(value.slice(0, 500))} value={bio} />
      {error ? <Text accessibilityRole="alert">{error}</Text> : null}
      <Button disabled={saving || !name.trim()} onPress={save} variant="primary">{saving ? "Saving…" : "Save profile"}</Button>
      <Button disabled={saving} onPress={onClose} variant="ghost">Cancel</Button>
    </BottomSheet>
  );
}

type VisibilitySettings = {
  accepts_online: boolean;
  show_name: boolean;
  show_city: boolean;
  show_intent: boolean;
  show_signals: boolean;
  share_posts: boolean;
  share_activity_history: boolean;
  discoverable: boolean;
};

function prefOn(value: number | boolean | undefined, fallback = true) {
  if (value === undefined || value === null) return fallback;
  return value !== false && value !== 0;
}

function readVisibility(profile?: UserProfile): VisibilitySettings {
  return {
    accepts_online: prefOn(profile?.accepts_online, true),
    show_name: prefOn(profile?.show_name, true),
    show_city: prefOn(profile?.show_city, true),
    show_intent: prefOn(profile?.show_intent, true),
    show_signals: prefOn(profile?.show_signals, true),
    share_posts: prefOn(profile?.share_posts, false),
    share_activity_history: prefOn(profile?.share_activity_history, false),
    discoverable: prefOn(profile?.discoverable, false),
  };
}

function SettingsSheet({
  profile,
  visible,
  onClose,
  onLogout,
  onActivities,
  onConnections,
  onMemory,
  onAvailability,
  onAdmin,
  onDiscovery,
  onNotifications,
  onSaved,
  request,
}: {
  profile?: UserProfile;
  visible: boolean;
  onClose: () => void;
  onLogout: () => Promise<void>;
  onActivities: () => void;
  onConnections: () => void;
  onMemory: () => void;
  onAvailability: () => void;
  onAdmin?: () => void;
  onDiscovery: () => void;
  onNotifications: () => void;
  onSaved: () => Promise<void>;
  request: <T>(path: string, options?: RequestInit) => Promise<T>;
}) {
  const [form, setForm] = React.useState<VisibilitySettings>(() => readVisibility(profile));
  const [saving, setSaving] = React.useState(false);
  const [notice, setNotice] = React.useState("");
  const [confirmDelete, setConfirmDelete] = React.useState(false);
  const [confirmExport, setConfirmExport] = React.useState(false);
  const [safetyOpen, setSafetyOpen] = React.useState(false);

  React.useEffect(() => {
    if (visible) setForm(readVisibility(profile));
  }, [profile, visible]);

  React.useEffect(() => {
    if (visible) setNotice("");
    else { setConfirmDelete(false); setConfirmExport(false); setSafetyOpen(false); }
  }, [visible]);

  const save = async (next: VisibilitySettings) => {
    const previous = form;
    setForm(next);
    setSaving(true);
    setNotice("");
    try {
      await request<WeaveUser>("/me/visibility", {
        body: JSON.stringify(next),
        method: "PUT",
      });
      await onSaved();
      setNotice("Saved");
    } catch (error) {
      setForm(previous);
      setNotice(error instanceof Error ? error.message : "Couldn't save");
    } finally {
      setSaving(false);
    }
  };

  const endSession = async (deleteAccount: boolean) => {
    if (saving) return;
    setSaving(true);
    setNotice("");
    try {
      if (deleteAccount) await request("/me", { method: "DELETE" });
      await onLogout();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn't complete that action.");
    } finally {
      setSaving(false);
    }
  };

  async function exportData() {
    if (saving) return;
    setSaving(true);
    setNotice("");
    try {
      const data = await request<unknown>("/me/export");
      const message = JSON.stringify(data, null, 2);
      if (Platform.OS === "web") {
        const url = URL.createObjectURL(new Blob([message], { type: "application/json" }));
        const link = document.createElement("a");
        link.href = url;
        link.download = "weave-data.json";
        link.click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      } else {
        await Share.share({ message, title: "My Weave data" });
      }
      setConfirmExport(false);
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "Couldn’t export your data.");
    } finally {
      setSaving(false);
    }
  }

  if (visible && safetyOpen) return <SafetySettingsSheet onClose={() => setSafetyOpen(false)} />;

  if (confirmExport) return <BottomSheet visible={visible} dismissible={!saving} onClose={() => setConfirmExport(false)}>
    <Text variant="heading">Export your account data</Text>
    <Text muted>This export includes private account details and content you’ve shared. Choose where to save it.</Text>
    {notice ? <Text accessibilityRole="alert" variant="small">{notice}</Text> : null}
    <Button variant="primary" loading={saving} onPress={() => void exportData()}>Export data</Button>
    <Button variant="ghost" disabled={saving} onPress={() => setConfirmExport(false)}>Back</Button>
  </BottomSheet>;

  if (confirmDelete) {
    return (
      <BottomSheet onClose={saving ? () => undefined : () => setConfirmDelete(false)} visible={visible}>
        <Text variant="heading">Delete your Weave account?</Text>
        <Text muted>Your profile, posts, Noa history, matches, and conversations will be removed permanently.</Text>
        {notice ? <Text accessibilityRole="alert" variant="small">{notice}</Text> : null}
        <Button disabled={saving} onPress={() => void endSession(true)} variant="primary">
          {saving ? "Deleting…" : "Permanently delete account"}
        </Button>
        <Button disabled={saving} onPress={() => setConfirmDelete(false)} variant="ghost">Cancel</Button>
      </BottomSheet>
    );
  }

  return (
    <BottomSheet onClose={onClose} scrollable visible={visible}>
      <View style={styles.sheetTop}>
        <View style={styles.sheetTitle}>
          <Text variant="heading">Settings</Text>
          <Text muted variant="small">
            Privacy and preferences
          </Text>
        </View>
        <Pressable accessibilityLabel="Close settings" onPress={onClose} style={({ pressed }) => [styles.closeButton, pressed && styles.pressed]}>
          <Ionicons color={colors.ink} name="close" size={20} />
        </Pressable>
      </View>

      <EditorialRow icon="calendar-outline" label="My activities and saved events" onPress={onActivities} />
      <EditorialRow icon="people-outline" label="Connections" onPress={onConnections} />
      <EditorialRow icon="bookmark-outline" label="Noa’s memory" onPress={onMemory} />
      <EditorialRow icon="sparkles-outline" label="Open to introductions" onPress={onAvailability} />
      {onAdmin ? <EditorialRow icon="shield-outline" label="Moderation" onPress={onAdmin} /> : null}
      <EditorialRow icon="compass-outline" label="Discovery" onPress={onDiscovery} />
      <EditorialRow icon="notifications-outline" label="Notifications" onPress={onNotifications} />
      <EditorialRow icon="shield-checkmark-outline" label="Safety" onPress={() => setSafetyOpen(true)} />

      <View style={styles.settingsBlock}>
        <Text muted variant="small">
          Allow introductions
        </Text>
        <View style={styles.segment}>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: form.accepts_online }}
            disabled={saving}
            onPress={() => void save({ ...form, accepts_online: true })}
            style={[styles.segmentItem, form.accepts_online && styles.segmentOn]}
          >
            <Text style={form.accepts_online ? styles.segmentOnText : undefined} variant="small">
              Open
            </Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ selected: !form.accepts_online }}
            disabled={saving}
            onPress={() => void save({ ...form, accepts_online: false })}
            style={[styles.segmentItem, !form.accepts_online && styles.segmentOn]}
          >
            <Text style={!form.accepts_online ? styles.segmentOnText : undefined} variant="small">
              Paused
            </Text>
          </Pressable>
        </View>
        <Text muted variant="small">
          {form.accepts_online ? "You can receive introductions when eligible." : "New introductions are paused across Weave."}
        </Text>
      </View>

      <View style={styles.settingsBlock}>
        <Text muted variant="small">
          Shown before you connect
        </Text>
        <View style={styles.settingGroup}>
          <SettingRow
            detail="Other users can find you by name or username when Name is visible."
            disabled={saving}
            label="Appear in Discover"
            onValueChange={(discoverable) => void save({ ...form, discoverable })}
            value={form.discoverable}
          />
          <SettingRow
            detail="Your display name and username"
            disabled={saving}
            label="Name"
            onValueChange={(show_name) => void save({ ...form, show_name })}
            value={form.show_name}
          />
          <SettingRow
            detail="City, or Online"
            disabled={saving}
            label="City"
            onValueChange={(show_city) => void save({ ...form, show_city })}
            value={form.show_city}
          />
          <SettingRow
            detail="A topic from your confirmed plan"
            disabled={saving}
            label="Current intent"
            onValueChange={(show_intent) => void save({ ...form, show_intent })}
            value={form.show_intent}
          />
          <SettingRow
            detail="Interests shown on your visible profile, in interest communities, and on a match."
            disabled={saving}
            label="Shared interests"
            last
            onValueChange={(show_signals) => void save({ ...form, show_signals })}
            value={form.show_signals}
          />
        </View>
      </View>

      <View style={styles.settingsBlock}>
        <Text muted variant="small">
          Profile content
        </Text>
        <View style={styles.settingGroup}>
          <SettingRow
            detail="People who can see your profile can read posts you share."
            disabled={saving}
            label="Share posts on my profile"
            onValueChange={(share_posts) => void save({ ...form, share_posts })}
            value={form.share_posts}
          />
          <SettingRow
            detail="Show past public activities you hosted or joined on your visible profile."
            label="Share past activities"
            disabled={saving}
            last
            onValueChange={(share_activity_history) => void save({ ...form, share_activity_history })}
            value={form.share_activity_history}
          />
        </View>
      </View>

      <View style={styles.lockRow}>
        <Ionicons color={colors.muted} name="lock-closed-outline" size={16} />
        <Text muted variant="small" style={styles.lockText}>
          Chat opens after you both agree.
        </Text>
      </View>

      {notice ? (
        <Text muted variant="small">
          {notice}
        </Text>
      ) : null}

      <LegalLinks />
      <Button disabled={saving} onPress={() => { setNotice(""); setConfirmExport(true); }} variant="ghost">Export account data</Button>
      <Button disabled={saving} onPress={() => void endSession(false)} style={styles.logout} variant="ghost">
        Log out
      </Button>
      <Button disabled={saving} onPress={() => { setNotice(""); setConfirmDelete(true); }} variant="ghost">Delete account</Button>
    </BottomSheet>
  );
}

function SettingRow({
  label,
  detail,
  value,
  disabled,
  last,
  onValueChange,
}: {
  label: string;
  detail: string;
  value: boolean;
  disabled?: boolean;
  last?: boolean;
  onValueChange: (value: boolean) => void;
}) {
  return (
    <View style={[styles.settingRow, last && styles.settingRowLast]}>
      <View style={styles.settingCopy}>
        <Text variant="label">{label}</Text>
        <Text muted variant="small">
          {detail}
        </Text>
      </View>
      <MotionSwitch
        accessibilityLabel={label}
        disabled={disabled}
        onValueChange={onValueChange}
        value={value}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    position: "relative",
  },
  headerContent: { gap: spacing.md, paddingTop: spacing.xs },
  topBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.lg,
  },
  iconButton: {
    alignItems: "center",
    justifyContent: "center",
    width: 44,
    height: 44,
  },
  toolbar: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  toast: { position: "absolute", left: spacing.lg, right: spacing.lg, alignSelf: "center" },
  sheetTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.lg,
  },
  sheetTitle: {
    flex: 1,
    gap: 2,
  },
  closeButton: {
    alignItems: "center",
    justifyContent: "center",
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: colors.line,
    backgroundColor: colors.card,
  },
  settingsBlock: {
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  segment: {
    flexDirection: "row",
    padding: 3,
    borderRadius: radius.pill,
    backgroundColor: colors.surface,
  },
  segmentItem: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    minHeight: 36,
    borderRadius: radius.pill,
  },
  segmentOn: {
    backgroundColor: colors.mist,
  },
  segmentOnText: {
    color: colors.forest,
    fontWeight: "700",
  },
  settingGroup: {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.line,
    borderRadius: radius.lg,
    backgroundColor: colors.card,
    overflow: "hidden",
  },
  settingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  settingRowLast: {
    borderBottomWidth: 0,
  },
  settingCopy: {
    flex: 1,
    gap: 2,
  },
  lockRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  lockText: {
    flex: 1,
    lineHeight: 18,
  },
  pressed: {
    opacity: 0.72,
    transform: [{ scale: 0.985 }],
  },
  logout: {
    marginTop: spacing.lg,
  },
});
