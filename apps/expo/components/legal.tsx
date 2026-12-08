import React from "react";
import { Linking, Pressable, StyleSheet, View } from "react-native";
import { Text } from "@/components/ui/Text";
import { API_BASE_URL } from "@/services/api/client";
import { spacing } from "@/theme/tokens";

const pages = [
  { path: "/terms", label: "Community Rules" },
  { path: "/privacy", label: "Privacy Policy" },
  { path: "/support", label: "Support" },
];

export function LegalLinks({ inverse = false }: { inverse?: boolean }) {
  const [error, setError] = React.useState("");

  return (
    <View style={styles.links}>
      {pages.map(({ path, label }) => (
        <Pressable
          accessibilityRole="link"
          key={path}
          onPress={() => {
            setError("");
            void Promise.resolve().then(() => Linking.openURL(API_BASE_URL + path))
              .catch(() => setError("Couldn't open the link. Try again."));
          }}
          style={styles.link}
        >
          <Text muted variant="small" style={[styles.label, inverse && styles.inverse]}>{label}</Text>
        </Pressable>
      ))}
      {error ? <Text accessibilityRole="alert" variant="small" style={inverse && styles.inverse}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  links: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", columnGap: spacing.lg },
  link: { justifyContent: "center", minHeight: 44 },
  label: { textDecorationLine: "underline" },
  inverse: { color: "#C5C5C5" },
});
