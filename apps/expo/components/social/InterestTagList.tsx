import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/ui/Text";
import { colors, radius, spacing } from "@/theme/tokens";
import { representativeInterests } from "./profileContent";

type Props = {
  tags: string[];
  shared?: string[];
  onSelect?: (tag: string) => void;
};

const VISIBLE_INTERESTS = 4;

export function InterestTagList({ tags, shared, onSelect }: Props) {
  const [expanded, setExpanded] = useState(false);
  const interests = representativeInterests(tags, shared);
  const remaining = interests.length - VISIBLE_INTERESTS;
  const shown = expanded ? interests : interests.slice(0, VISIBLE_INTERESTS);

  if (!interests.length) return null;

  return (
    <View style={styles.wrap}>
      {shown.map(({ label, topic, shared: mutual }) => (
        <Pressable key={label} accessibilityRole={onSelect ? "button" : undefined}
          accessibilityLabel={mutual ? `${label}, shared interest` : label} disabled={!onSelect}
          onPress={() => onSelect?.(topic)} style={({ pressed }) => [styles.touch, pressed && styles.pressed]}>
          <View style={[styles.tag, mutual && styles.shared]}>
            <Text variant="small" style={mutual ? styles.accent : undefined}>{label}</Text>
          </View>
        </Pressable>
      ))}
      {remaining > 0 ? <Pressable accessibilityRole="button" accessibilityState={{ expanded }}
        accessibilityLabel={expanded ? "Show fewer interests" : `Show ${remaining} more interests`}
        style={styles.touch} onPress={() => setExpanded((value) => !value)}>
        <Text variant="small" style={styles.accent}>{expanded ? "Show less" : "+ More"}</Text>
      </Pressable> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: "row", flexWrap: "wrap", columnGap: spacing.sm },
  touch: { justifyContent: "center", minHeight: 44 },
  tag: { paddingVertical: 3, paddingHorizontal: spacing.sm, borderRadius: radius.sm, backgroundColor: colors.surface },
  shared: { backgroundColor: colors.mist },
  accent: { color: colors.forest, fontWeight: "600" },
  pressed: { opacity: 0.72 },
});
