import { Redirect } from "expo-router";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { colors, spacing } from "@/theme/tokens";

export default function Index() {
  const { loading, logout, retry, session, startupError, user } = useSession();
  if (loading || startupError) {
    return (
      <View style={styles.loading}>
        {loading ? <ActivityIndicator /> : (
          <>
            <Text accessibilityRole="alert" style={styles.message}>{startupError}</Text>
            <Button onPress={retry} variant="primary">Try again</Button>
            <Button onPress={() => void logout().catch(() => undefined)} variant="ghost">Return to sign in</Button>
          </>
        )}
      </View>
    );
  }
  if (!session) return <Redirect href="/login" />;
  if (!user?.profile?.onboarding_completed) return <Redirect href="/onboarding" />;
  return <Redirect href="/home" />;
}

const styles = StyleSheet.create({
  loading: {
    flex: 1, alignItems: "center", justifyContent: "center", backgroundColor: colors.bg,
    gap: spacing.md, padding: spacing.xxl,
  },
  message: { textAlign: "center" },
});
