import { useRouter } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import { tactileFeedback } from "@/components/motion/haptics";
import { easeTo, useAnimatedValue, useReducedMotion } from "@/components/motion/useMotion";
import { Text } from "@/components/ui/Text";
import { colors, motion, spacing } from "@/theme/tokens";
import type { EditorialPhoto } from "@/theme/editorialPhotography";
import { EditorialMedia } from "./EditorialMedia";

export function StoryCard({ photo, ratio = photo.ratio, style, hero = false, motionPhoto = false, playMotion, categoryOnly = false }: {
  photo: EditorialPhoto; ratio?: number; hero?: boolean; motionPhoto?: boolean;
  playMotion?: boolean; categoryOnly?: boolean; style?: StyleProp<ViewStyle>;
}) {
  const router = useRouter();
  const reduced = useReducedMotion();
  const scale = useAnimatedValue(1.065);
  const zoom = (value: number) => { if (!reduced) easeTo(scale, value, motion.duration.base).start(); };

  return (
    <Pressable accessibilityRole="button" accessibilityLabel={categoryOnly ? `Explore ${photo.label.toLowerCase()}` : `Explore ${photo.label.toLowerCase()}: ${photo.title}`}
      onHoverIn={() => zoom(1.105)} onHoverOut={() => zoom(1.065)}
      onPressIn={() => zoom(1.025)} onPressOut={() => zoom(1.065)}
      onPress={() => {
        tactileFeedback("selection");
        router.push({ pathname: "/interest/[id]", params: { id: photo.id } });
      }}
      style={({ pressed }) => [styles.card, style, pressed && styles.pressed]}>
      <EditorialMedia source={photo.source} ratio={ratio} emphasis={scale} movement={motionPhoto} playMotion={playMotion} />
      <View style={styles.caption}>
        <View style={styles.copy}>
          {categoryOnly ? <Text variant="heading">{photo.label}</Text> : <>
            <Text variant="small" style={styles.category}>{photo.label}</Text>
            <Text variant={hero ? "title" : "heading"} style={hero && styles.hero}>{photo.title}</Text>
          </>}
        </View>
        <Ionicons name="arrow-up-outline" size={hero ? 24 : 18} color={colors.ink} style={styles.diagonal} />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { minWidth: 0 },
  caption: { flexDirection: "row", alignItems: "flex-end", gap: spacing.sm, paddingTop: spacing.sm },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  category: { color: colors.forest, fontWeight: "600" },
  diagonal: { transform: [{ rotate: "45deg" }] },
  hero: { fontSize: 31, lineHeight: 34 },
  pressed: { opacity: 0.84 },
});
