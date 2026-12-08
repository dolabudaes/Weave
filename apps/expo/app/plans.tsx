import React from "react";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { RefreshControl, StyleSheet, View } from "react-native";
import { useLayoutMotion } from "@/components/motion/useMotion";
import { useSharedPhotoBack } from "@/components/motion/SharedPhoto";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { EditorialPage, typeStyles } from "@/features/noa/Editorial";
import { PlanCard, PlanEditor, PlanReview } from "@/features/noa/PlanCard";
import { errorCopy, isOffline, planControls, updateItems, type Plan } from "@/features/noa/model";
import { colors, spacing } from "@/theme/tokens";

export default function PlansScreen() {
  const { api, session, user } = useSession();
  const router = useRouter();
  const { id, photoKey } = useLocalSearchParams<{ id?: string; photoKey?: string }>();
  const photoBack = useSharedPhotoBack(photoKey);
  const animateLayout = useLayoutMotion();
  const [plans, setPlans] = React.useState<Plan[] | null>(null);
  const [error, setError] = React.useState("");
  const [refreshing, setRefreshing] = React.useState(false);
  const [editor, setEditor] = React.useState<Plan | "new" | null>(null);
  const [review, setReview] = React.useState<{ plan: Plan; action: "cancel" | "complete" } | null>(null);
  const revision = React.useRef(0);

  const load = React.useCallback(async () => {
    if (!session || !user?.profile?.onboarding_completed) return;
    const request = ++revision.current;
    setRefreshing(true);
    try {
      const next = await api.request<{ items: Plan[] }>("/plans");
      if (request === revision.current) {
        setPlans(next.items);
        setError("");
      }
    } catch (failure) {
      if (request === revision.current) setError(errorCopy(failure, "Couldn’t load your plans."));
    } finally {
      if (request === revision.current) setRefreshing(false);
    }
  }, [api, session, user?.profile?.onboarding_completed]);

  useFocusEffect(React.useCallback(() => { void load(); }, [load]));

  function savePlan(plan: Plan) {
    revision.current += 1;
    animateLayout();
    setRefreshing(false);
    setPlans((current) => updateItems(current ?? [], plan));
  }

  const current = plans?.filter((plan) => planControls(plan).length > 0) ?? [];
  const past = plans?.filter((plan) => planControls(plan).length === 0) ?? [];
  const detail = id ? plans?.find((plan) => String(plan.id) === id) : undefined;
  const renderPlan = (plan: Plan) => (
    <PlanCard
      key={plan.id}
      onEdit={setEditor}
      onIntroductions={() => router.push("/introductions")}
      onReview={(selected, action) => setReview({ plan: selected, action })}
      onUpdated={savePlan}
      plan={plan}
      detailPhotoKey={detail ? photoKey : undefined}
      detailPhotoRef={detail ? photoBack.ref : undefined}
    />
  );

  return (
    <EditorialPage
      overlay={
        <>
          {editor ? <PlanEditor onClose={() => setEditor(null)} onSaved={savePlan} plan={editor === "new" ? undefined : editor} visible /> : null}
          {review ? <PlanReview onClose={() => setReview(null)} onSaved={savePlan} review={review} /> : null}
        </>
      }
      refreshControl={<RefreshControl onRefresh={() => void load()} refreshing={refreshing && Boolean(plans)} tintColor={colors.forest} />}
      title={id ? "Plan details" : "Plans"}
      onBack={id ? () => photoBack.close(() => router.canGoBack() ? router.back() : router.replace("/plans")) : undefined}
    >
      {!plans && !error ? <ScreenState kind="loading" /> : null}
      {error ? <ScreenState actionLabel="Try again" kind={isOffline(error) ? "offline" : "error"} message={error} onAction={() => void load()} title="Plans couldn’t refresh" /> : null}
      {id && plans ? detail ? renderPlan(detail) : <ScreenState kind="empty" title="Plan unavailable" /> : null}
      {!id ? <>
      {plans?.length === 0 ? (
        <ScreenState icon="calendar-outline" kind="empty" title="No plans yet" />
      ) : null}
      {plans ? <Button onPress={() => setEditor("new")} style={styles.newButton} variant="primary">New plan</Button> : null}
      {current.length ? <View style={styles.list}>
        <Text accessibilityRole="header" variant="title">Coming up</Text>
        {current.map(renderPlan)}
      </View> : null}
      {past.length ? (
        <View style={styles.list}>
          <Text accessibilityRole="header" variant="heading" style={typeStyles.subtitle}>Past plans</Text>
          {past.map(renderPlan)}
        </View>
      ) : null}
      </> : null}
    </EditorialPage>
  );
}

const styles = StyleSheet.create({
  list: { gap: spacing.lg },
  newButton: { alignSelf: "flex-start" },
});
