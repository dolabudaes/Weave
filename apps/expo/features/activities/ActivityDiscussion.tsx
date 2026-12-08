import { useCallback, useEffect, useRef, useState } from "react";
import { FlatList, StyleSheet, View } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { useAppActive } from "@/components/motion/useMotion";
import { SafetySheet } from "@/components/social/SafetySheet";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { IconButton, NoaField, typeStyles } from "@/features/noa/Editorial";
import { ApiError } from "@/services/api/client";
import { colors, radius, spacing } from "@/theme/tokens";
import { ActivityAvatar } from "./ActivityUI";
import { activeActivity, activityError, activityPersonName, activityWhen, type Activity, type ActivityMessage } from "./models";

export function ActivityDiscussion({ activity, onClose, onAccessLost, onClosed }: {
  activity: Activity;
  onClose: () => void;
  onAccessLost: () => void;
  onClosed: () => void;
}) {
  const { api, user } = useSession();
  const appActive = useAppActive();
  const [messages, setMessages] = useState<ActivityMessage[]>();
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [accessLost, setAccessLost] = useState(false);
  const [verified, setVerified] = useState(false);
  const [closed, setClosed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [reported, setReported] = useState<ActivityMessage>();
  const inFlight = useRef(false);
  const revoked = useRef(false);
  const messageRevision = useRef(0);
  const list = useRef<FlatList<ActivityMessage>>(null);
  const canSend = verified && appActive && activeActivity(activity) && !accessLost && !closed && !loadError;
  const path = `/activities/${activity.id}/messages`;
  const revokeAccess = useCallback(() => {
    revoked.current = true;
    setAccessLost(true);
    setVerified(false);
    setMessages([]);
    setReported(undefined);
    setLoadError("The discussion is no longer available.");
    onAccessLost();
  }, [onAccessLost]);

  useEffect(() => {
    if (!appActive || revoked.current) {
      setVerified(false);
      return;
    }
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function poll() {
      const revision = messageRevision.current;
      try {
        const rows = await api.request<ActivityMessage[]>(path);
        if (!current || revoked.current) return;
        if (messageRevision.current === revision) setMessages([...rows].reverse());
        setVerified(true);
        setLoadError("");
      } catch (failure) {
        if (!current || revoked.current) return;
        if (failure instanceof ApiError && [401, 403, 404, 410].includes(failure.status)) {
          revokeAccess();
          return;
        }
        setVerified(false);
        setLoadError(activityError(failure, "Couldn’t refresh the discussion."));
      }
      if (current && !revoked.current) timer = setTimeout(() => void poll(), 6000);
    }
    void poll();
    return () => { current = false; clearTimeout(timer); };
  }, [api, appActive, path, retry, revokeAccess]);

  async function send() {
    const text = draft.trim();
    if (!text || !canSend || !activeActivity(activity) || inFlight.current || revoked.current) return;
    inFlight.current = true;
    setSending(true);
    setError("");
    try {
      const message = await api.request<ActivityMessage>(path, { method: "POST", body: JSON.stringify({ text }) });
      if (revoked.current) return;
      messageRevision.current += 1;
      setMessages((previous) => [message, ...(previous ?? []).filter(({ id }) => id !== message.id)].slice(0, 100));
      setDraft("");
      list.current?.scrollToOffset({ offset: 0, animated: false });
      tactileFeedback("success");
    } catch (failure) {
      if (revoked.current) return;
      if (failure instanceof ApiError) {
        if ([401, 403, 404, 410].includes(failure.status)) {
          revokeAccess();
        } else if (failure.status === 409) {
          setClosed(true);
          onClosed();
        }
      }
      setError(activityError(failure, "Couldn’t send your message."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  }

  if (reported && !accessLost) return <SafetySheet
    key={reported.id} name={activityPersonName(reported.sender)} userId={reported.sender.id}
    reportPath={`${path}/${reported.id}/report`} reportTitle="Report group message"
    visible onBlocked={() => setReported(undefined)} onClose={() => setReported(undefined)}
  />;

  return <BottomSheet accessibilityLabel="Group discussion" visible onClose={onClose} dismissible={!sending} maxHeightRatio={0.88}>
    <Text accessibilityRole="header" variant="title">Group discussion</Text>
    {loadError ? <ScreenState kind="error" message={loadError} actionLabel={accessLost ? undefined : "Try again"}
      onAction={accessLost ? undefined : () => setRetry((value) => value + 1)} /> : null}
    {!verified && !loadError ? <ScreenState kind="loading" title="Loading discussion…" /> : null}
    {verified && messages?.length ? <FlatList
      ref={list}
      data={messages}
      inverted
      keyExtractor={(message) => String(message.id)}
      keyboardShouldPersistTaps="handled"
      style={styles.list}
      contentContainerStyle={styles.listContent}
      renderItem={({ item }) => {
        const mine = item.sender.id === user?.id;
        return <View style={styles.messageRow}>
          <ActivityAvatar person={item.sender} size={32} />
          <View style={[styles.message, mine && styles.mine]}>
            <View style={styles.messageHeader}>
              <Text variant="label" style={styles.sender}>{activityPersonName(item.sender)}{item.sender.is_demo ? " · Demo" : ""}</Text>
              {!mine ? <IconButton icon="flag-outline" label={`Report message from ${activityPersonName(item.sender)}`}
                disabled={Boolean(loadError || sending)} onPress={() => setReported(item)} /> : null}
            </View>
            <Text>{item.text}</Text>
            <Text variant="small" muted>{activityWhen(item.created_at)}</Text>
          </View>
        </View>;
      }}
    /> : null}
    {verified && messages?.length === 0 ? <Text muted>{canSend ? "No messages yet. Say hello or check in about the plans." : "No messages were sent."}</Text> : null}
    {canSend ? <View style={styles.composer}>
      <View style={styles.field}>
        <NoaField editable={!sending} label="Message" maxLength={2000} multiline onChangeText={setDraft} placeholder="Write to the group…" value={draft} />
      </View>
      <Button disabled={!draft.trim()} loading={sending} onPress={() => void send()} variant="primary">Send</Button>
    </View> : !accessLost && (closed || !activeActivity(activity)) ? <Text muted variant="small">This discussion is read-only.</Text> : null}
    {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  list: { maxHeight: 320, flexGrow: 0, minHeight: 0 },
  listContent: { gap: spacing.sm, paddingVertical: spacing.xs },
  messageRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  message: { flex: 1, minWidth: 0, borderRadius: radius.md, backgroundColor: colors.surface, padding: spacing.md },
  messageHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: spacing.xs },
  sender: { flex: 1, minWidth: 0 },
  mine: { backgroundColor: colors.bubbleUser },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: spacing.sm },
  field: { flex: 1, minWidth: 0 },
});
