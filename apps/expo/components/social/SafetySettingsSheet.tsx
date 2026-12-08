import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { Skeleton } from "@/components/ui/Skeleton";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { colors, spacing } from "@/theme/tokens";

type Safety = {
  blocked: Array<{ id: number; name: string }>;
  reports: Array<{ id: number; category: string; status: string; created_at: string }>;
};

export function SafetySettingsSheet({ onClose }: { onClose: () => void }) {
  const { api } = useSession();
  const [data, setData] = useState<Safety>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number>();
  const [retry, setRetry] = useState(0);
  const reload = useCallback(() => setRetry((value) => value + 1), []);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    void api.request<Safety>("/me/safety", { signal: controller.signal })
      .then((next) => { if (!controller.signal.aborted) setData(next); })
      .catch(() => { if (!controller.signal.aborted) setError("Couldn’t open your safety history."); });
    return () => controller.abort();
  }, [api, retry]);

  async function unblock(id: number) {
    if (busy !== undefined) return;
    setBusy(id);
    setError("");
    try {
      await api.request(`/users/${id}/block`, { method: "DELETE" });
      setData((current) => current && { ...current, blocked: current.blocked.filter((entry) => entry.id !== id) });
    } catch {
      setError("Couldn’t unblock this account. Please try again.");
    } finally {
      setBusy(undefined);
    }
  }

  return <BottomSheet visible scrollable dismissible={busy === undefined} onClose={onClose}>
    <Text accessibilityRole="header" variant="title">Safety</Text>
    {error ? <Text accessibilityRole="alert" muted>{error}</Text> : null}
    {!data && (error ? <Button onPress={reload}>Try again</Button> : <Skeleton />)}
    {data ? <>
      <Text accessibilityRole="header" variant="heading">Blocked accounts</Text>
      {data.blocked.length ? data.blocked.map((entry) => <View key={entry.id} style={styles.row}>
        <Text numberOfLines={2} style={styles.label}>{entry.name}</Text>
        <Button variant="ghost" accessibilityLabel={`Unblock ${entry.name}`} loading={busy === entry.id}
          disabled={busy !== undefined} onPress={() => void unblock(entry.id)}>Unblock</Button>
      </View>) : <Text muted>No blocked accounts.</Text>}
      <Text accessibilityRole="header" variant="heading">Your reports</Text>
      {data.reports.length ? data.reports.map((report) => <View key={report.id} style={styles.row}>
        <Text style={[styles.label, styles.report]}>{report.category.replace(/_/g, " ")}</Text>
        <Text variant="small" muted>{report.status === "open" ? "Submitted" : "Reviewed"} · {new Date(report.created_at).toLocaleDateString()}</Text>
      </View>) : <Text muted>No submitted reports.</Text>}
    </> : null}
    <Button variant="ghost" disabled={busy !== undefined} onPress={onClose}>Back to settings</Button>
  </BottomSheet>;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: spacing.sm, minHeight: 44,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  label: { flex: 1 },
  report: { textTransform: "capitalize" },
});
