import { useEffect, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { personAvatarUrl, personName } from "@/components/social/profileDisplay";
import { Avatar } from "@/components/ui/Avatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { typeStyles } from "@/features/noa/Editorial";
import { ApiError } from "@/services/api/client";
import { spacing } from "@/theme/tokens";
import type { Connection, WeaveUser } from "@/types/weave";
import { activeActivity, activityError, type Activity } from "./models";

export function ActivityInvite({ activity, onClose, onAccessLost, onClosed }: {
  activity: Activity;
  onClose: () => void;
  onAccessLost: () => void;
  onClosed: () => void;
}) {
  const { api } = useSession();
  const [people, setPeople] = useState<WeaveUser[]>();
  const [sent, setSent] = useState<number[]>([]);
  const [pending, setPending] = useState<number>();
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);
  const inFlight = useRef(false);

  useEffect(() => {
    let current = true;
    void api.request<Connection[]>("/connections")
      .then((rows) => {
        if (current) {
          setError("");
          setPeople(rows.filter((row) => row.status === "active" && row.other_user?.id).map((row) => row.other_user));
        }
      })
      .catch((failure) => { if (current) setError(activityError(failure, "Couldn’t load your connections.")); });
    return () => { current = false; };
  }, [api, retry]);

  async function invite(personId: number) {
    if (inFlight.current || !activeActivity(activity)) return;
    inFlight.current = true;
    setPending(personId);
    setError("");
    try {
      await api.request(`/activities/${activity.id}/invite`, { method: "POST", body: JSON.stringify({ user_id: personId }) });
      setSent((current) => [...current, personId]);
      tactileFeedback("success");
    } catch (failure) {
      setError(activityError(failure, "Couldn’t send this invitation."));
      if (failure instanceof ApiError) {
        if (failure.status === 401 || failure.status === 403 || failure.status === 410) onAccessLost();
        else if (failure.status === 404 || failure.status === 409) onClosed();
      }
    } finally {
      inFlight.current = false;
      setPending(undefined);
    }
  }

  const known = new Set([...activity.participants, ...(activity.requests ?? [])].map(({ id }) => id));
  const eligible = people?.filter((person) => !known.has(person.id));
  return <BottomSheet accessibilityLabel="Invite a connection" visible onClose={onClose} dismissible={!pending} scrollable>
    <Text accessibilityRole="header" variant="title">Invite a connection</Text>
    {!eligible && !error ? <ScreenState kind="loading" title="Loading connections…" /> : null}
    {eligible?.length === 0 ? <Text muted>No one in your connections is available to invite.</Text> : null}
    {eligible?.map((person) => {
      const invited = sent.includes(person.id);
      return <View key={person.id} style={styles.person}>
        <Avatar imageUrl={personAvatarUrl(person)} name={personName(person)} size={38} />
        <Text style={styles.name} variant="label">{personName(person)}{person.is_demo ? " · Demo" : ""}</Text>
        <Button
          accessibilityLabel={`Invite ${personName(person)}`}
          disabled={Boolean(pending) || invited}
          loading={pending === person.id}
          onPress={() => void invite(person.id)}
        >{invited ? "Invited" : "Invite"}</Button>
      </View>;
    })}
    {error && !eligible ? <ScreenState kind="error" message={error} actionLabel="Try again" onAction={() => setRetry((value) => value + 1)} /> : null}
    {error && eligible ? <Text accessibilityRole="alert" style={typeStyles.error}>{error}</Text> : null}
  </BottomSheet>;
}

const styles = StyleSheet.create({
  person: { flexDirection: "row", gap: spacing.md, alignItems: "center" },
  name: { flex: 1, minWidth: 0 },
});
