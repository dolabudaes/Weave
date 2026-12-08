import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Avatar } from "@/components/ui/Avatar";
import { Text } from "@/components/ui/Text";
import { useSharedPhotoSource } from "@/components/motion/SharedPhoto";
import { colors, radius, spacing } from "@/theme/tokens";
import { personName, recommendationReason } from "@/components/social/profileDisplay";
import type { Recommendation } from "@/types/weave";
import { useIntroductionPhoto } from "./PostPhoto";

export function IntroductionCard({ recommendation, state, onPress }: {
  recommendation: Recommendation;
  state: "suggested" | "incoming" | "waiting";
  onPress: () => void;
}) {
  const { candidate, evidence_json: evidence } = recommendation;
  const name = personName(candidate);
  const imageSource = useIntroductionPhoto(recommendation);
  const photo = useSharedPhotoSource({ id: String(recommendation.id), imageSource, borderRadius: 27 });
  const status = state === "incoming" ? "Wants an introduction" : state === "waiting" ? "Waiting for their reply" : "Suggested by Noa";
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`${name}. ${status}. View introduction`}
      onPress={() => photo.open(onPress)}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}
    >
      <View style={styles.header}>
        <View collapsable={false} ref={photo.ref}>
          <Avatar name={name} imageSource={imageSource} size={54} />
        </View>
        <View style={styles.name}>
          <Text variant="heading" numberOfLines={1}>{name}</Text>
          <Text muted variant="small">{status}</Text>
          <ExampleAccountLabel example={recommendation.candidate.is_demo} />
        </View>
        <Ionicons name="open-outline" color={colors.accentMuted} size={20} />
      </View>
      <Text>{recommendationReason(recommendation)}</Text>
      {evidence?.shared_time ? <Text muted variant="small">{evidence.shared_time}</Text> : null}
      {evidence?.shared_tags?.length ? (
        <View style={styles.tags}>
          {evidence.shared_tags.slice(0, 4).map((tag) => (
            <Text key={tag} variant="small" style={styles.tag}>{tag}</Text>
          ))}
        </View>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.md, paddingVertical: spacing.lg, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.lineStrong },
  header: { flexDirection: "row", alignItems: "center", gap: spacing.md },
  name: { flex: 1, gap: spacing.xs },
  tags: { flexDirection: "row", flexWrap: "wrap", gap: spacing.sm },
  tag: { backgroundColor: colors.accentSoft, color: colors.accentMuted, paddingHorizontal: spacing.md, paddingVertical: spacing.xs, borderRadius: radius.pill },
  pressed: { opacity: 0.72 },
});
