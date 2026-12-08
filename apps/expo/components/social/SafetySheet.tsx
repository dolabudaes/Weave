import React from "react";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { spacing } from "@/theme/tokens";

type Props = {
  userId: number;
  name: string;
  connectionId?: number;
  postId?: number;
  messageId?: number;
  reportPath?: string;
  reportTitle?: string;
  showMenuFirst?: boolean;
  visible: boolean;
  onClose: () => void;
  onBlocked: () => void;
  onCancelLink?: () => void;
};

const reasons = [
  { id: "harassment", label: "Harassment" },
  { id: "objectionable_content", label: "Objectionable content" },
  { id: "spam", label: "Spam or impersonation" },
  { id: "other", label: "Other" },
];

export function SafetySheet({ userId, name, connectionId, postId, messageId, reportPath, reportTitle, showMenuFirst = false, visible, onClose, onBlocked, onCancelLink }: Props) {
  const { api } = useSession();
  const initialMode = reportPath || (!showMenuFirst && (postId || messageId)) ? "report" : "menu";
  const [mode, setMode] = React.useState<"menu" | "report" | "block" | "sent">(initialMode);
  const [reason, setReason] = React.useState("");
  const [description, setDescription] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState("");
  const inFlight = React.useRef(false);

  React.useEffect(() => {
    if (!visible) {
      setMode(initialMode);
      setReason("");
      setDescription("");
      setError("");
    }
  }, [initialMode, visible]);

  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      if (mode === "report") {
        await api.request(reportPath ?? `/users/${userId}/report`, {
          method: "POST",
          body: JSON.stringify({
            category: reason,
            description: description.trim(),
            connection_id: connectionId,
            post_id: postId,
            message_id: messageId,
          }),
        });
        setMode("sent");
      } else {
        await api.request(`/users/${userId}/block`, { method: "POST" });
        onBlocked();
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "Couldn't complete that action.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  return (
    <BottomSheet accessibilityLabel={reportTitle} dismissible={!busy} onClose={onClose} scrollable visible={visible}>
      <Text variant="heading" accessibilityRole="header">{mode === "menu" ? `About ${name}` : mode === "report" ? reportTitle ?? "Report content or behavior" : mode === "block" ? `Block ${name}?` : "Report received"}</Text>
      {mode === "menu" ? (
        <>
          <Button onPress={() => setMode("report")}>Report</Button>
          <Button onPress={() => setMode("block")}>Block user</Button>
          {onCancelLink ? <Button onPress={onCancelLink} variant="ghost">Close connection</Button> : null}
        </>
      ) : null}
      {mode === "report" ? (
        <>
          <View style={styles.reasons}>
            {reasons.map((item) => (
              <Button key={item.id} onPress={() => setReason(item.id)} variant={reason === item.id ? "primary" : "secondary"}>
                {item.label}
              </Button>
            ))}
          </View>
          <Field label="Details (optional)" multiline onChangeText={(value) => setDescription(value.slice(0, 1000))} value={description} />
          <Button disabled={!reason || busy} onPress={submit} variant="primary">{busy ? "Sending…" : "Send report"}</Button>
        </>
      ) : null}
      {mode === "block" ? (
        <>
          <Text muted>You’ll stop seeing each other in matches and messages. Any open connection will close.</Text>
          <Button disabled={busy} onPress={submit} variant="primary">{busy ? "Blocking…" : "Block user"}</Button>
        </>
      ) : null}
      {mode === "sent" ? <Text muted>Weave will review the report.</Text> : null}
      {error ? <Text accessibilityRole="alert" variant="small">{error}</Text> : null}
      <Button disabled={busy} onPress={onClose} variant="ghost">{mode === "sent" ? "Done" : "Cancel"}</Button>
    </BottomSheet>
  );
}

const styles = StyleSheet.create({
  reasons: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
});
