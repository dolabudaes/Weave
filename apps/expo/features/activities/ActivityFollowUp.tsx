import { useEffect, useState } from "react";
import { useRouter } from "expo-router";
import { StyleSheet, View } from "react-native";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { spacing } from "@/theme/tokens";
import type { Connection } from "@/types/weave";
import { ActivityAvatar } from "./ActivityUI";
import { activityError, activityPersonName, type Activity, type ActivityPerson } from "./models";

export function ActivityStayInTouch({ activity, onClose }: { activity: Activity; onClose: () => void }) {
  const { api, user } = useSession();
  const router = useRouter();
  const [connections, setConnections] = useState<Connection[]>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const attendees = activity.participants.filter(({ id }) => id !== user?.id);

  useEffect(() => {
    if (!attendees.length) return;
    let current = true;
    setError("");
    void api.request<Connection[]>("/connections")
      .then((rows) => { if (current) setConnections(rows); })
      .catch((failure) => { if (current) setError(activityError(failure, "Couldn’t check your connections.")); });
    return () => { current = false; };
  }, [api, attendees.length, retry]);

  function open(person: ActivityPerson, thread?: number) {
    onClose();
    if (thread) router.push({ pathname: "/connections", params: { thread: String(thread) } });
    else router.push({ pathname: "/member/[id]", params: { id: String(person.id) } });
  }

  return <BottomSheet accessibilityLabel="Stay in touch" scrollable visible onClose={onClose}>
    <Text accessibilityRole="header" variant="title">Stay in touch</Text>
    {!attendees.length ? <Text muted>No other attendees are available.</Text> : null}
    {attendees.length && !connections && !error ? <ScreenState kind="loading" title="Checking connections…" /> : null}
    {error ? <ScreenState kind="error" message={error} actionLabel="Try again" onAction={() => setRetry((value) => value + 1)} /> : null}
    {connections ? <>
      <Text muted>Open an existing conversation or visit an attendee’s profile to review an introduction.</Text>
      {attendees.map((person) => {
        const name = activityPersonName(person);
        const thread = connections.find((row) => row.other_user?.id === person.id && row.status === "active")?.id;
        return <View key={person.id} style={styles.person}>
          <ActivityAvatar person={person} />
          <Text variant="label" style={styles.name}>{name}{person.is_demo ? " · Demo" : ""}</Text>
          <Button onPress={() => open(person, thread)} accessibilityLabel={thread ? `Message ${name}` : `View ${name}’s profile`}>
            {thread ? "Message" : "View profile"}
          </Button>
        </View>;
      })}
    </> : null}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  person: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  name: { flex: 1, minWidth: 0 },
});
