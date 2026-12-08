import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { Text } from "@/components/ui/Text";
import { colors, spacing } from "@/theme/tokens";
import type { IntroductionPreview } from "@/types/weave";

const fieldLabels: Record<string, string> = {
  "Confirmed signals": "Interests",
  "Current intent": "What I’m looking for",
};

export function shareFieldLabel(key: string) {
  return fieldLabels[key] ?? key;
}

export function useSharingSelection(preview: IntroductionPreview | null | undefined) {
  const [selected, setSelected] = React.useState<string[]>([]);
  React.useEffect(() => {
    const fields = preview?.fields.map((field) => field.key) ?? [];
    setSelected(preview?.selected_fields ? fields.filter((key) => preview.selected_fields?.includes(key)) : fields);
  }, [preview?.revision]);
  return {
    selected,
    toggle: (key: string) => setSelected((previous) => previous.includes(key) ? previous.filter((item) => item !== key) : [...previous, key]),
  };
}

export function SharePreview({ preview, selected, onToggle }: {
  preview: IntroductionPreview;
  selected: string[];
  onToggle: (key: string) => void;
}) {
  return (
    <View style={styles.list}>
      {preview.fields.length === 0 ? (
        <Text muted>No profile details selected.</Text>
      ) : preview.fields.map(({ key, value }) => {
        const checked = selected.includes(key);
        const label = shareFieldLabel(key);
        return (
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={{ checked }}
            accessibilityLabel={`${label}: ${value}`}
            key={key}
            onPress={() => onToggle(key)}
            style={styles.row}
          >
            <View style={styles.value}>
              <Text variant="label">{label}</Text>
              <Text muted>{value}</Text>
            </View>
            <Ionicons name={checked ? "checkmark-circle" : "ellipse-outline"} size={22} color={checked ? colors.accentMuted : colors.muted} />
          </Pressable>
        );
      })}
      <Text muted variant="small">Sharing your name can show your visible profile and shared posts.</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.sm },
  row: { flexDirection: "row", alignItems: "center", minHeight: 48, gap: spacing.md, paddingVertical: spacing.sm, borderBottomColor: colors.line, borderBottomWidth: StyleSheet.hairlineWidth },
  value: { flex: 1 },
});
