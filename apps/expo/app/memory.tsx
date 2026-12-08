import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams } from "expo-router";
import { Pressable, RefreshControl, StyleSheet, View } from "react-native";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { MotionSwitch } from "@/components/ui/MotionSwitch";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { useSession } from "@/features/auth/session";
import { EditorialPage, NoaField, typeStyles } from "@/features/noa/Editorial";
import { errorCopy, isOffline, MEMORY_KINDS, updateItems, type Memory, type MemoryKind } from "@/features/noa/model";
import { colors, spacing } from "@/theme/tokens";

const sections = Object.entries(MEMORY_KINDS) as [MemoryKind, string][];

export default function MemoryScreen() {
  const { api, session, user } = useSession();
  const { review } = useLocalSearchParams<{ review?: string }>();
  const animateLayout = useLayoutMotion();
  const [memories, setMemories] = React.useState<Memory[] | null>(null);
  const [editor, setEditor] = React.useState<Memory | "new" | null>(null);
  const [error, setError] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [refreshing, setRefreshing] = React.useState(false);
  const revision = React.useRef(0);
  const openedReview = React.useRef<string | null>(null);

  const load = React.useCallback(async () => {
    if (!session || !user?.profile?.onboarding_completed) return;
    const request = ++revision.current;
    setRefreshing(true);
    try {
      const next = await api.request<{ items: Memory[] }>("/guide/memory");
      if (request === revision.current) {
        setMemories(next.items);
        setError("");
      }
    } catch (failure) {
      if (request === revision.current) setError(errorCopy(failure, "Couldn’t load your memories."));
    } finally {
      if (request === revision.current) setRefreshing(false);
    }
  }, [api, session, user?.profile?.onboarding_completed]);

  useFocusEffect(React.useCallback(() => { void load(); }, [load]));

  React.useEffect(() => {
    if (!review || !memories || openedReview.current === review) return;
    openedReview.current = review;
    const selected = memories.find((memory) => String(memory.id) === review);
    if (selected) setEditor(selected);
  }, [memories, review]);

  function saveMemory(memory: Memory) {
    revision.current += 1;
    animateLayout();
    setRefreshing(false);
    setMemories((current) => updateItems(current ?? [], memory));
    setNotice("Memory saved.");
  }

  function removeMemory(memory: Memory) {
    revision.current += 1;
    animateLayout();
    setRefreshing(false);
    setMemories((current) => current?.filter((item) => item.id !== memory.id) ?? []);
    setNotice("Memory removed.");
  }

  const suggestions = memories?.filter((item) => item.status === "suggested") ?? [];
  const confirmed = memories?.filter((item) => item.status === "confirmed") ?? [];
  function memoryRow(item: Memory) {
    return (
      <Pressable
        accessibilityHint={item.status === "suggested" ? "Review this suggested memory" : "Edit this memory"}
        accessibilityRole="button"
        key={item.id}
        onPress={() => { setNotice(""); setEditor(item); }}
        style={({ pressed }) => [styles.row, pressed && styles.pressed]}
      >
        <View style={styles.rowCopy}>
          <Text style={typeStyles.rowLabel}>{item.value}</Text>
          {item.status === "suggested" ? <Text variant="small" style={typeStyles.caption}>{MEMORY_KINDS[item.kind]}</Text> : null}
        </View>
        <Ionicons color={colors.forest} name={item.status === "suggested" ? "chevron-forward" : "create-outline"} size={19} />
      </Pressable>
    );
  }

  return (
    <EditorialPage
      fallback="/profile"
      overlay={editor ? (
        <MemoryEditor memory={editor === "new" ? undefined : editor} onClose={() => setEditor(null)} onRemoved={removeMemory} onSaved={saveMemory} />
      ) : undefined}
      refreshControl={<RefreshControl onRefresh={() => void load()} refreshing={refreshing && Boolean(memories)} tintColor={colors.forest} />}
      title="Noa’s memory"
    >
      <View style={styles.privacy}>
        <Ionicons color={colors.forest} name="lock-closed-outline" size={17} />
        <Text variant="small" style={[typeStyles.caption, styles.privacyCopy]}>Only you can see your memories. Noa uses them in chats and introductions.</Text>
      </View>
      {!memories && !error ? <ScreenState kind="loading" title="Loading your memories" /> : null}
      {error ? <ScreenState actionLabel="Try again" kind={isOffline(error) ? "offline" : "error"} message={error} onAction={() => void load()} title="Memories couldn’t refresh" /> : null}
      <Toast message={notice} tone="success" />
      {memories?.length === 0 ? (
        <ScreenState icon="bookmark-outline" kind="empty" title="No memories yet" />
      ) : null}
      {memories ? <Button onPress={() => { setNotice(""); setEditor("new"); }} style={styles.addButton} variant="primary">Add a memory</Button> : null}
      {suggestions.length ? (
        <View style={styles.section}>
          <Text accessibilityRole="header" style={typeStyles.subtitle}>For your review</Text>
          {suggestions.map(memoryRow)}
        </View>
      ) : null}
      {sections.map(([kind, label]) => {
        const items = confirmed.filter((item) => item.kind === kind);
        if (!items.length) return null;
        return (
          <View key={kind} style={styles.section}>
            <Text accessibilityRole="header" style={typeStyles.subtitle}>{label}</Text>
            {items.map(memoryRow)}
          </View>
        );
      })}
      <ModelPreference />
    </EditorialPage>
  );
}

type NoaModelPreference = { available: boolean; enabled: boolean; provider_name?: string | null };

function ModelPreference() {
  const { api } = useSession();
  const [preference, setPreference] = React.useState<NoaModelPreference | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const inFlight = React.useRef(false);

  useFocusEffect(React.useCallback(() => {
    let focused = true;
    api.request<NoaModelPreference>("/guide/model-preference").then((next) => {
      if (focused && !inFlight.current) setPreference(next);
    }).catch(() => undefined);
    return () => { focused = false; };
  }, [api]));

  async function save(enabled: boolean) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const next = await api.request<NoaModelPreference>("/guide/model-preference", {
        method: "PUT",
        body: JSON.stringify({ enabled }),
      });
      setPreference(next);
    } catch (failure) {
      setError(errorCopy(failure, "Couldn’t save your reply preference."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  if (!preference || (!preference.enabled && !preference.available)) return null;
  const provider = preference.provider_name || "the hosted provider";

  return (
    <View style={styles.model}>
      <View style={styles.modelHeader}>
        <Text accessibilityRole="header" variant="heading" style={styles.rowCopy}>Hosted replies</Text>
        <MotionSwitch accessibilityLabel="Allow Noa to use a hosted model" disabled={saving} onValueChange={(enabled) => void save(enabled)} value={preference.enabled} />
      </View>
      <Text variant="small" style={typeStyles.caption}>
        With your permission, {provider} receives your current message. Memories and past chats stay on Weave.
      </Text>
      {!preference.available ? <Text variant="small" style={typeStyles.caption}>Hosted replies are currently unavailable.</Text> : null}
      {saving ? <View accessibilityLiveRegion="polite"><Text variant="small" style={typeStyles.caption}>Saving your preference…</Text></View> : null}
      {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
    </View>
  );
}

function MemoryEditor({ memory, onClose, onSaved, onRemoved }: {
  memory?: Memory;
  onClose: () => void;
  onSaved: (memory: Memory) => void;
  onRemoved: (memory: Memory) => void;
}) {
  const { api } = useSession();
  const [kind, setKind] = React.useState<MemoryKind>(memory?.kind ?? "interests");
  const [value, setValue] = React.useState(memory?.value ?? "");
  const [confirmRemove, setConfirmRemove] = React.useState(false);
  const [saving, setSaving] = React.useState(false);
  const [error, setError] = React.useState("");
  const inFlight = React.useRef(false);
  const suggested = memory?.status === "suggested";

  async function mutate(remove = false) {
    if (inFlight.current || (!remove && !value.trim()) || (remove && !memory)) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const path = memory ? `/guide/memory/${memory.id}` : "/guide/memory";
      if (remove && memory) {
        await api.request(path, { method: "DELETE" });
        onRemoved(memory);
      } else {
        const updated = await api.request<Memory>(path, {
          method: memory ? "PATCH" : "POST",
          body: JSON.stringify({ kind, value: value.trim(), status: "confirmed" }),
        });
        onSaved(updated);
      }
      onClose();
    } catch (failure) {
      setError(errorCopy(failure, "Couldn’t update this memory."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <BottomSheet accessibilityLabel={memory ? "Edit memory" : "New memory"} dismissible={!saving} onClose={onClose} scrollable sheetStyle={styles.sheet} visible>
      <Text accessibilityRole="header" variant="heading" style={typeStyles.subtitle}>{confirmRemove ? "Remove this memory?" : suggested ? "Review memory" : memory ? "Edit memory" : "New memory"}</Text>
      {confirmRemove ? (
        <Text style={typeStyles.description}>{suggested ? "This suggestion will be removed from your review list." : "Noa will stop using this note as a saved memory."}</Text>
      ) : (
        <>
          <Text variant="label">Category</Text>
          <View style={styles.chips}>
            {sections.map(([key, label]) => (
              <Pressable
                accessibilityRole="button"
                accessibilityState={{ selected: key === kind }}
                disabled={saving}
                key={key}
                onPress={() => setKind(key)}
                style={[styles.chip, key === kind && styles.selected]}
              >
                <Text style={key === kind ? styles.selectedText : undefined} variant="label">{label}</Text>
              </Pressable>
            ))}
          </View>
          <NoaField editable={!saving} label="What should Noa remember?" maxLength={500} multiline onChangeText={setValue} value={value} />
        </>
      )}
      {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
      {confirmRemove ? (
        <Button loading={saving} onPress={() => void mutate(true)} variant="primary">Remove memory</Button>
      ) : (
        <Button disabled={!value.trim()} loading={saving} onPress={() => void mutate()} variant="primary">{suggested ? "Confirm memory" : "Save memory"}</Button>
      )}
      {memory && !confirmRemove ? (
        <Button disabled={saving} onPress={() => { setError(""); setConfirmRemove(true); }} variant="ghost">{suggested ? "Dismiss suggestion" : "Delete memory"}</Button>
      ) : null}
      <Button disabled={saving} onPress={confirmRemove ? () => { setError(""); setConfirmRemove(false); } : onClose} variant="ghost">Go back</Button>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  addButton: { alignSelf: "flex-start" },
  section: { gap: spacing.sm },
  privacy: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm, backgroundColor: colors.mist, borderRadius: 12, padding: spacing.md },
  privacyCopy: { flex: 1 },
  model: { gap: spacing.sm, paddingTop: spacing.md, borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
  modelHeader: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  row: { flexDirection: "row", gap: spacing.md, alignItems: "center", minHeight: 54, paddingVertical: spacing.sm, borderTopColor: colors.line, borderTopWidth: StyleSheet.hairlineWidth },
  rowCopy: { flex: 1, gap: 4 },
  pressed: { opacity: 0.65 },
  sheet: { backgroundColor: colors.parchment },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  chip: { minHeight: 44, justifyContent: "center", paddingHorizontal: spacing.md, borderRadius: 22, backgroundColor: colors.surface },
  selected: { backgroundColor: colors.mist },
  selectedText: { color: colors.forest },
});
