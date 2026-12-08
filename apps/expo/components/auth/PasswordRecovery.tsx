import { useRef, useState } from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { colors, fonts, radius, spacing } from "@/theme/tokens";

export function PasswordRecovery({ initialEmail, onBack, onReset }: { initialEmail: string; onBack: () => void; onReset: (email: string) => void }) {
  const { api } = useSession();
  const [email, setEmail] = useState(initialEmail.includes("@") ? initialEmail : "");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [phase, setPhase] = useState<"email" | "code">("email");
  const [pending, setPending] = useState<"send" | "reset" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const requestInFlight = useRef(false);
  const validEmail = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email.trim());
  const canReset = code.length === 6 && password.length >= 8;

  async function submit(action: "send" | "reset") {
    if (requestInFlight.current || (action === "send" ? !validEmail : !canReset)) return;
    requestInFlight.current = true;
    setPending(action);
    setError("");
    setNotice("");
    try {
      if (action === "send") {
        const form = new FormData();
        form.append("email", email.trim());
        const result = await api.request<{ message: string }>("/auth/forgot-password", { method: "POST", body: form }, false);
        setNotice(result.message);
        setPhase("code");
      } else {
        await api.request("/auth/reset-password", { method: "POST", body: JSON.stringify({ email: email.trim(), code, password }) }, false);
        onReset(email.trim());
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t reset your password. Try again.");
    } finally {
      requestInFlight.current = false;
      setPending(null);
    }
  }

  return (
    <View style={styles.form}>
      <Text accessibilityRole="header" variant="title">{phase === "email" ? "Reset your password" : "Set a new password"}</Text>
      {phase === "email" ? (
        <>
          <Text muted>Enter the email you use for Weave.</Text>
          <TextInput accessibilityLabel="Account email" autoCapitalize="none" autoComplete="email" autoCorrect={false}
            editable={!pending} keyboardType="email-address" maxLength={254} onChangeText={setEmail} onSubmitEditing={() => void submit("send")}
            placeholder="Email" placeholderTextColor={colors.muted} returnKeyType="go" style={styles.input} value={email} />
          <Button disabled={!validEmail} loading={pending === "send"} onPress={() => void submit("send")} variant="primary">Send reset code</Button>
        </>
      ) : (
        <>
          {notice ? <View accessibilityLiveRegion="polite"><Text muted>{notice}</Text></View> : null}
          <TextInput accessibilityLabel="Reset code" autoComplete="one-time-code" editable={!pending} keyboardType="number-pad"
            maxLength={6} onChangeText={(value) => setCode(value.replace(/\D/g, ""))} placeholder="Six-digit code"
            placeholderTextColor={colors.muted} style={styles.input} value={code} />
          <TextInput accessibilityLabel="New password" autoCapitalize="none" autoComplete="new-password" editable={!pending} maxLength={128}
            onChangeText={setPassword} onSubmitEditing={() => void submit("reset")} placeholder="New password (8+ characters)"
            placeholderTextColor={colors.muted} returnKeyType="go" secureTextEntry style={styles.input} value={password} />
          <Button disabled={!canReset || pending === "send"} loading={pending === "reset"} onPress={() => void submit("reset")} variant="primary">Update password</Button>
          <View style={styles.links}>
            <Button disabled={Boolean(pending)} onPress={() => void submit("send")} variant="link">Resend code</Button>
            <Button disabled={Boolean(pending)} onPress={() => { setPhase("email"); setNotice(""); setError(""); setCode(""); setPassword(""); }} variant="link">Change email</Button>
          </View>
        </>
      )}
      {error ? <Text accessibilityRole="alert" style={styles.error} variant="small">{error}</Text> : null}
      <Button disabled={Boolean(pending)} onPress={onBack} variant="ghost">Back to sign in</Button>
    </View>
  );
}

const styles = StyleSheet.create({
  form: { gap: spacing.md },
  input: { minHeight: 48, paddingHorizontal: spacing.lg, backgroundColor: colors.surface, borderRadius: radius.md, fontSize: 16, fontFamily: fonts.sans, color: colors.ink },
  links: { flexDirection: "row", justifyContent: "space-between", flexWrap: "wrap" },
  error: { color: colors.warning },
});
