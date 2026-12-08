import React from "react";
import { StyleSheet, TextInput, View } from "react-native";
import { Button } from "@/components/ui/Button";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { useSession } from "@/features/auth/session";
import { colors, radius, spacing } from "@/theme/tokens";

export function EmailVerification({ email }: { email: string }) {
  const { api, refreshMe } = useSession();
  const [code, setCode] = React.useState("");
  const [busy, setBusy] = React.useState<"send" | "verify" | null>(null);
  const [notice, setNotice] = React.useState<{ message: string; tone: "success" | "error" } | null>(null);
  const [remaining, setRemaining] = React.useState(0);

  React.useEffect(() => {
    if (!remaining) return;
    const tick = setTimeout(() => setRemaining((current) => current - 1), 1000);
    return () => clearTimeout(tick);
  }, [remaining]);

  const send = async () => {
    setBusy("send");
    setNotice(null);
    try {
      const result = await api.request<{ verified: boolean; resend_after?: number }>("/auth/email/request", { method: "POST" });
      if (result.verified) {
        await refreshMe();
      } else {
        setRemaining(result.resend_after ?? 60);
        setNotice({ message: "Code sent. Check your inbox or spam folder.", tone: "success" });
      }
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : "Couldn't send an email.", tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  const verify = async () => {
    setBusy("verify");
    setNotice(null);
    try {
      await api.request("/auth/email/verify", { method: "POST", body: JSON.stringify({ code }) });
      await refreshMe();
    } catch (error) {
      setNotice({ message: error instanceof Error ? error.message : "Couldn't verify the code.", tone: "error" });
    } finally {
      setBusy(null);
    }
  };

  return (
    <View style={styles.form}>
      <Text variant="title" style={styles.center}>Verify your email</Text>
      <Text muted style={styles.center}>Request a six-digit code and enter it here to verify {email}.</Text>
      <TextInput
        accessibilityLabel="Verification code"
        autoComplete="one-time-code"
        keyboardType="number-pad"
        maxLength={6}
        onChangeText={(value) => setCode(value.replace(/\D/g, ""))}
        placeholder="000000"
        placeholderTextColor={colors.subtle}
        style={styles.input}
        textContentType="oneTimeCode"
        value={code}
      />
      <Button disabled={code.length !== 6 || busy !== null} loading={busy === "verify"} onPress={verify} variant="primary">
        {busy === "verify" ? "Verifying…" : "Verify and continue"}
      </Button>
      <Button disabled={remaining > 0 || busy !== null} loading={busy === "send"} onPress={send}>
        {busy === "send" ? "Sending…" : remaining ? `Send again in ${remaining}s` : "Send verification code"}
      </Button>
      <Toast message={notice?.message ?? ""} tone={notice?.tone} />
    </View>
  );
}

const styles = StyleSheet.create({
  form: { width: "100%", maxWidth: 360, gap: spacing.md },
  center: { textAlign: "center" },
  input: {
    borderWidth: 1, borderColor: colors.lineStrong, borderRadius: radius.md, minHeight: 50,
    color: colors.ink, fontSize: 22, letterSpacing: 6, paddingHorizontal: spacing.lg, textAlign: "center",
  },
});
