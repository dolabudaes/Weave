import { Ionicons } from "@expo/vector-icons";
import { useRouter } from "expo-router";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/ui/Text";
import { activityStateLabel, activityWhen } from "@/features/activities/models";
import type { ActivityDraft, ActivityRecommendation } from "@/features/noa/model";
import { colors, radius, spacing } from "@/theme/tokens";

type Props = {
  recommendations?: ActivityRecommendation[];
  draft?: ActivityDraft | null;
  inviteHelp?: boolean;
};

export function ActivityAttachments({ recommendations, draft, inviteHelp }: Props) {
  const router = useRouter();
  return (
    <>
      {recommendations?.map((activity) => {
        const availability = activity.status === "open" ? null : activityStateLabel(activity);
        const details = [activity.is_demo ? "Demo" : null, activityWhen(activity.starts_at, activity.time_zone),
          activity.location, availability].filter(Boolean).join(" · ");
        return (
          <ActivityLink
            key={activity.id}
            icon="calendar-outline"
            title={activity.title}
            details={details}
            onPress={() => router.push({ pathname: "/activity/[id]", params: { id: String(activity.id) } })}
          />
        );
      })}
      {draft ? (
        <ActivityLink
          icon="create-outline"
          title="Activity draft"
          details={[draft.title, draft.location].filter(Boolean).join(" · ")}
          onPress={() => router.push({ pathname: "/activity/create", params: { ...draft, origin: "noa" } })}
        />
      ) : null}
      {inviteHelp && !recommendations?.length ? (
        <ActivityLink icon="albums-outline" title="My Activities" onPress={() => router.push("/activity/mine")} />
      ) : null}
    </>
  );
}

function ActivityLink({ icon, title, details, onPress }: {
  icon: React.ComponentProps<typeof Ionicons>["name"];
  title: string;
  details?: string;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.link, pressed && styles.pressed]}>
      <Ionicons color={colors.forest} name={icon} size={20} />
      <View style={styles.copy}>
        <Text variant="label">{title}</Text>
        {details ? <Text variant="small" muted>{details}</Text> : null}
      </View>
      <Ionicons color={colors.forest} name="chevron-forward" size={16} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  link: { alignItems: "center", flexDirection: "row", minHeight: 54, padding: spacing.md, gap: spacing.md, borderRadius: radius.lg, backgroundColor: colors.surface },
  copy: { flex: 1, gap: 2 },
  pressed: { opacity: 0.65 },
});
