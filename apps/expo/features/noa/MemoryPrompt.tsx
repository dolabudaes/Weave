import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { StyleSheet, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { colors, spacing } from "@/theme/tokens";
import { typeStyles } from "./Editorial";
import { errorCopy, type Memory } from "./model";

export function MemoryPrompt({ memory, onConfirmed, onReview }: { memory: Memory; onConfirmed: (memory: Memory) => void; onReview: () => void }) {
  const { api } = useSession();
  const [saving, setSaving] = React.useState(false);
  const inFlight = React.useRef(false);
  const [error, setError] = React.useState("");
  const confirmed = memory.status === "confirmed";

  async function confirm() {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      const updated = await api.request<Memory>(`/guide/memory/${memory.id}`, {
        method: "PATCH",
        body: JSON.stringify({ status: "confirmed" }),
      });
      onConfirmed(updated);
    } catch (failure) {
      setError(errorCopy(failure, "Couldn’t save this memory."));
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <View style={styles.note}>
      <View style={styles.label}>
        <Ionicons color={colors.forest} name={confirmed ? "checkmark-circle-outline" : "bookmark-outline"} size={17} />
        <Text variant="small" style={typeStyles.overline}>{confirmed ? "Saved to memory" : "Remember this?"}</Text>
      </View>
      <Text style={typeStyles.rowLabel}>{memory.value}</Text>
      {!confirmed ? <Text variant="small" style={typeStyles.caption}>Private to you and Noa</Text> : null}
      {error ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
      <View style={styles.actions}>
        {!confirmed ? <Button loading={saving} onPress={() => void confirm()} variant="primary">Remember</Button> : null}
        <Button disabled={saving} onPress={onReview} variant="link">{confirmed ? "View" : "Review"}</Button>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  note: { backgroundColor: colors.mist, borderRadius: 18, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.line, gap: 7, padding: 15 },
  label: { flexDirection: "row", gap: 7, alignItems: "center" },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm, paddingTop: 3 },
});
