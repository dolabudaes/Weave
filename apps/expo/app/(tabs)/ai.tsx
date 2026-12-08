import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import React from "react";
import { Ionicons } from "@expo/vector-icons";
import { useFocusEffect, useLocalSearchParams, useRouter } from "expo-router";
import { AppState, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { NoaOrb, type NoaOrbState } from "@/components/motion/NoaOrb";
import { Reveal } from "@/components/motion/Reveal";
import { tactileFeedback } from "@/components/motion/haptics";
import { useLayoutMotion, useReducedMotion } from "@/components/motion/useMotion";
import { personAvatarUrl, personName } from "@/components/social/profileDisplay";
import { Avatar } from "@/components/ui/Avatar";
import { BottomSheet } from "@/components/ui/BottomSheet";
import { Button } from "@/components/ui/Button";
import { ScreenState } from "@/components/ui/ScreenState";
import { Text } from "@/components/ui/Text";
import { useSession } from "@/features/auth/session";
import { ActivityAttachments } from "@/features/noa/ActivityAttachments";
import { EditorialRow, IconButton, typeStyles } from "@/features/noa/Editorial";
import { MemoryPrompt } from "@/features/noa/MemoryPrompt";
import { PlanCard, PlanEditor } from "@/features/noa/PlanCard";
import { NoaReply, NoaThinking } from "@/features/noa/ReplyMotion";
import { errorCopy, isOffline, updateItems, type ActivityDraft, type ActivityRecommendation, type Memory, type Plan } from "@/features/noa/model";
import { usePageLayout } from "@/theme/pageStyles";
import { colors, fonts, spacing } from "@/theme/tokens";
import type { AiChatMessage, Recommendation } from "@/types/weave";

type ServerMessage = AiChatMessage & {
  intent_draft?: Plan | null;
  memory_suggestion?: Memory | null;
  activity_draft?: ActivityDraft | null;
  activity_recommendations?: ActivityRecommendation[];
  activity_invite_help?: boolean;
};
type TurnResponse = { user_message: ServerMessage; assistant_message: ServerMessage };
type Message = Omit<ServerMessage, "id"> & { id: string };
type Turn = { id: string; content: string; aboutId?: number };
type FailedTurn = { turn: Turn; message: string };

const starters = [
  { icon: "color-palette-outline", text: "Find someone to explore a gallery with." },
  { icon: "camera-outline", text: "Meet people who are into photography." },
  { icon: "calendar-outline", text: "Help me make a plan for this weekend." },
] as const;

function toMessage(message: ServerMessage): Message {
  return { ...message, id: String(message.id) };
}

function newTurn(content: string, aboutId?: number): Turn {
  return { content, aboutId, id: `turn-${Date.now()}-${Math.random().toString(36).slice(2, 12)}` };
}

export default function NoaScreen() {
  const { api } = useSession();
  const router = useRouter();
  const page = usePageLayout();
  const reducedMotion = useReducedMotion();
  const animateLayout = useLayoutMotion();
  const { about, ask, activityPrompt, activityPromptId } = useLocalSearchParams<{
    about?: string; ask?: string; activityPrompt?: string; activityPromptId?: string;
  }>();
  const [draft, setDraft] = React.useState("");
  const [inputHeight, setInputHeight] = React.useState(44);
  const [inputFocused, setInputFocused] = React.useState(false);
  const [keyboardVisible, setKeyboardVisible] = React.useState(false);
  const [showMore, setShowMore] = React.useState(false);
  const [confirmClear, setConfirmClear] = React.useState(false);
  const [clearing, setClearing] = React.useState(false);
  const [clearFailed, setClearFailed] = React.useState(false);
  const [screenFocused, setScreenFocused] = React.useState(true);
  const [messages, setMessages] = React.useState<Message[]>([]);
  const [threadLoaded, setThreadLoaded] = React.useState(false);
  const [threadLoading, setThreadLoading] = React.useState(false);
  const [threadError, setThreadError] = React.useState("");
  const [turnError, setTurnError] = React.useState<FailedTurn | null>(null);
  const [pending, setPending] = React.useState<Turn | null>(null);
  const [lastReply, setLastReply] = React.useState<string | null>(null);
  const [plans, setPlans] = React.useState<Plan[] | null>(null);
  const [memoryEdits, setMemoryEdits] = React.useState<Record<number, Memory>>({});
  const [editing, setEditing] = React.useState<Plan | null>(null);
  const activeTurn = React.useRef<Turn | null>(null);
  const clearingHistory = React.useRef(false);
  const aboutAsked = React.useRef<string | null>(null);
  const consumedActivityPrompt = React.useRef<string | null>(null);
  const threadRevision = React.useRef(0);
  const activityRevision = React.useRef(0);
  const historyLoaded = React.useRef(false);
  const scroll = React.useRef<ScrollView>(null);
  const shouldScrollEnd = React.useRef(false);
  const nearLatest = React.useRef(true);

  const loadThread = React.useCallback(async () => {
    if (activeTurn.current || clearingHistory.current) return;
    const request = ++threadRevision.current;
    setThreadLoading(true);
    setThreadError("");
    try {
      const result = await api.request<{ items: ServerMessage[] }>("/guide/messages");
      if (request === threadRevision.current) {
        if (!historyLoaded.current && result.items.some((item) => item.role === "user")) shouldScrollEnd.current = true;
        setMessages(result.items.map(toMessage));
        setMemoryEdits({});
        historyLoaded.current = true;
      }
    } catch (failure) {
      if (request === threadRevision.current) setThreadError(errorCopy(failure, "Couldn’t load your conversation."));
    } finally {
      if (request === threadRevision.current) {
        setThreadLoading(false);
        setThreadLoaded(true);
      }
    }
  }, [api]);

  const loadActivity = React.useCallback(async () => {
    const request = ++activityRevision.current;
    try {
      const result = await api.request<{ items: Plan[] }>("/plans");
      if (request !== activityRevision.current) return;
      setPlans(result.items);
    } catch {
      // Existing cards stay readable. Plans can also be reopened from More.
    }
  }, [api]);

  useFocusEffect(React.useCallback(() => {
    setScreenFocused(true);
    void loadThread();
    void loadActivity();
    const timer = setInterval(() => {
      if (AppState.currentState === "active" || Platform.OS === "web") void loadActivity();
    }, 45000);
    return () => {
      setScreenFocused(false);
      clearInterval(timer);
    };
  }, [loadActivity, loadThread]));

  React.useEffect(() => {
    if (Platform.OS === "web") return;
    const show = Keyboard.addListener("keyboardDidShow", () => setKeyboardVisible(true));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardVisible(false));
    return () => { show.remove(); hide.remove(); };
  }, []);

  React.useEffect(() => {
    if (!lastReply) return;
    const timer = setTimeout(() => setLastReply(null), 850);
    return () => clearTimeout(timer);
  }, [lastReply]);

  const send = React.useCallback(async (turn: Turn) => {
    if (!turn.content || activeTurn.current || clearingHistory.current) return;
    activeTurn.current = turn;
    threadRevision.current += 1;
    shouldScrollEnd.current = true;
    setThreadLoading(false);
    setThreadLoaded(true);
    setPending(turn);
    setLastReply(null);
    setTurnError(null);
    Keyboard.dismiss();
    try {
      const result = await api.request<TurnResponse>("/guide/chat", {
        method: "POST",
        body: JSON.stringify({
          content: turn.content,
          about_recommendation_id: turn.aboutId ?? null,
          client_request_id: turn.id,
          time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        }),
      });
      if (activeTurn.current !== turn) return;
      const received = [toMessage(result.user_message), toMessage(result.assistant_message)];
      const ids = new Set(received.map((message) => message.id));
      shouldScrollEnd.current = true;
      animateLayout();
      setMessages((current) => [...current.filter((item) => !ids.has(item.id)), ...received]);
      setLastReply(received[1].id);
      if (result.assistant_message.intent_draft) {
        const plan = result.assistant_message.intent_draft;
        activityRevision.current += 1;
        setPlans((current) => updateItems(current ?? [], plan));
        void loadActivity();
      }
    } catch (failure) {
      if (activeTurn.current !== turn) return;
      shouldScrollEnd.current = true;
      setTurnError({ turn, message: errorCopy(failure, "Noa couldn’t receive that message.") });
    } finally {
      if (activeTurn.current === turn) {
        activeTurn.current = null;
        setPending(null);
        if (!historyLoaded.current) void loadThread();
      }
    }
  }, [animateLayout, api, loadActivity, loadThread]);

  React.useEffect(() => {
    if (!threadLoaded || pending || clearingHistory.current || !about || !ask || aboutAsked.current === ask) return;
    const id = Number(about);
    if (!Number.isSafeInteger(id) || id <= 0) return;
    aboutAsked.current = ask;
    const turn = newTurn("What kind of person is this?", id);
    void send({ ...turn, id: `about-${id}-${ask}`.slice(0, 100) });
  }, [about, ask, clearing, pending, send, threadLoaded]);

  React.useEffect(() => {
    if (!screenFocused || pending || typeof activityPrompt !== "string" || typeof activityPromptId !== "string"
      || consumedActivityPrompt.current === activityPromptId) return;
    const prompt = activityPrompt.trim().slice(0, 2000);
    if (!prompt) return;
    consumedActivityPrompt.current = activityPromptId;
    shouldScrollEnd.current = true;
    setDraft((current) => {
      const previous = current.trim().slice(0, Math.max(0, 1998 - prompt.length));
      return previous && previous !== prompt ? `${previous}\n\n${prompt}` : prompt;
    });
    setInputHeight(44);
  }, [activityPrompt, activityPromptId, pending, screenFocused]);

  function startTurn(content: string) {
    const trimmed = content.trim();
    if (!trimmed || activeTurn.current || clearingHistory.current) return;
    setDraft("");
    setInputHeight(44);
    void send(newTurn(trimmed));
  }

  async function clearHistory() {
    if (clearingHistory.current) return;
    clearingHistory.current = true;
    setClearing(true);
    setClearFailed(false);
    try {
      await api.request("/guide/messages", { method: "DELETE" });
      activeTurn.current = null;
      threadRevision.current += 1;
      historyLoaded.current = false;
      shouldScrollEnd.current = false;
      nearLatest.current = true;
      setMessages([]);
      setPending(null);
      setMemoryEdits({});
      setLastReply(null);
      setTurnError(null);
      setThreadError("");
      setThreadLoading(false);
      setThreadLoaded(true);
      setShowMore(false);
      scroll.current?.scrollTo({ y: 0, animated: false });
      tactileFeedback("success");
    } catch {
      setClearFailed(true);
    } finally {
      clearingHistory.current = false;
      setClearing(false);
    }
  }

  function savePlan(plan: Plan) {
    activityRevision.current += 1;
    setPlans((current) => updateItems(current ?? [], plan));
    setMessages((current) => current.map((item) => item.intent_draft?.id === plan.id ? { ...item, intent_draft: plan } : item));
    void loadActivity();
  }

  const openPeople = () => router.push("/introductions");
  const orbState: NoaOrbState = pending ? "thinking" : lastReply ? "responding" : inputFocused ? "listening" : "idle";
  const hasHistory = messages.some((item) => item.role === "user");
  const showConversation = hasHistory || Boolean(pending || turnError);

  const latestAttachments = React.useMemo(() => {
    const plans = new Map<number, string>();
    const memories = new Map<number, string>();
    for (const message of messages) {
      if (message.intent_draft) plans.set(message.intent_draft.id, message.id);
      if (message.memory_suggestion) memories.set(message.memory_suggestion.id, message.id);
    }
    return { plans, memories };
  }, [messages]);
  const bottomPadding = keyboardVisible ? 6 : page.bottomInset;
  const canSend = Boolean(draft.trim()) && !pending && !clearing;

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.root}>
      <View style={[styles.rail, styles.header, { paddingHorizontal: page.pagePadding }]}>
        <View style={styles.threadTitle}>
          <NoaOrb active={screenFocused} activity={draft.length} size={36} state={orbState} />
          <Text accessibilityRole="header" variant="display">Noa</Text>
        </View>
        <IconButton icon="ellipsis-horizontal" label="Noa options" onPress={() => { Keyboard.dismiss(); setConfirmClear(false); setShowMore(true); }} />
      </View>

      <ScrollView
        contentContainerStyle={[styles.rail, showConversation ? styles.threadContent : styles.homeContent, { paddingHorizontal: page.pagePadding }]}
        keyboardShouldPersistTaps="handled"
        onContentSizeChange={() => {
          if (shouldScrollEnd.current || (lastReply && nearLatest.current)) {
            shouldScrollEnd.current = false;
            scroll.current?.scrollToEnd({ animated: !reducedMotion });
          }
        }}
        onScroll={({ nativeEvent }) => {
          const { contentOffset, contentSize, layoutMeasurement } = nativeEvent;
          nearLatest.current = contentSize.height - layoutMeasurement.height - contentOffset.y < 84;
        }}
        ref={scroll}
        scrollEventThrottle={48}
        showsVerticalScrollIndicator={false}
        style={styles.scroll}
      >
        {threadError ? <ScreenState actionLabel="Try again" kind={isOffline(threadError) ? "offline" : "error"} message={threadError} onAction={() => void loadThread()} title="Couldn’t open your conversation" /> : null}
        {showConversation ? (
          <>
            {threadLoading && !messages.length ? <ScreenState kind="loading" /> : null}
            {messages.map((item) => {
              const animated = screenFocused && !reducedMotion && item.id === lastReply;
              const attachedPlan = item.intent_draft;
              const attachedMemory = item.memory_suggestion;
              const plan = attachedPlan && latestAttachments.plans.get(attachedPlan.id) === item.id
                ? plans?.find(({ id }) => id === attachedPlan.id) ?? attachedPlan : undefined;
              const memory = attachedMemory && latestAttachments.memories.get(attachedMemory.id) === item.id
                ? memoryEdits[attachedMemory.id] ?? attachedMemory : undefined;
              if (item.role === "user") return <UserMessage key={item.id} text={item.content} />;
              return (
                <View key={item.id} style={styles.assistant}>
                  <NoaReply content={item.content} animate={animated}>
                    {plan ? (
                      <PlanCard
                        inConversation
                        onEdit={setEditing}
                        onIntroductions={openPeople}
                        onUpdated={savePlan}
                        plan={plan}
                      />
                    ) : null}
                    {memory ? (
                      <MemoryPrompt memory={memory} onConfirmed={(next) => setMemoryEdits((current) => ({ ...current, [next.id]: next }))} onReview={() => router.push({ pathname: "/memory", params: { review: String(memory.id) } })} />
                    ) : null}
                    {item.recommendations?.map((rec) => <RecommendationLink key={rec.id} onPress={() => router.push(`/person/${rec.id}`)} recommendation={rec} />)}
                    <ActivityAttachments
                      recommendations={item.activity_recommendations}
                      draft={item.activity_draft}
                      inviteHelp={item.activity_invite_help}
                    />
                  </NoaReply>
                </View>
              );
            })}
            {pending ? <><UserMessage text={pending.content} /><NoaThinking animate={screenFocused && !reducedMotion} /></> : null}
            {turnError ? (
              <View style={styles.failed}>
                <UserMessage text={turnError.turn.content} />
                <ScreenState actionLabel="Retry message" kind={isOffline(turnError.message) ? "offline" : "error"} message={turnError.message} onAction={() => void send(turnError.turn)} title="Noa couldn’t reply" />
              </View>
            ) : null}
          </>
        ) : (
          <>
            <Reveal style={styles.hero}>
              <Text accessibilityRole="header" variant="display" style={styles.heroTitle}>What sounds good today?</Text>
            </Reveal>
            <Reveal index={1} style={styles.starters}>
              {starters.map(({ icon, text }) => (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={text}
                  accessibilityState={{ disabled: Boolean(pending) }}
                  disabled={Boolean(pending)}
                  key={text}
                  onPress={() => { tactileFeedback("selection"); startTurn(text); }}
                  style={({ pressed }) => [styles.starter, pressed && styles.pressed]}
                >
                  <Ionicons color={colors.forest} name={icon} size={17} />
                  <Text style={styles.starterText}>{text}</Text>
                  <Ionicons color={colors.forest} name="arrow-forward-outline" size={16} />
                </Pressable>
              ))}
            </Reveal>
          </>
        )}
      </ScrollView>

      <View style={[styles.composerArea, { paddingBottom: bottomPadding }]}>
        <View style={[styles.rail, { paddingHorizontal: page.pagePadding }]}>
          <View style={[styles.composer, inputFocused && styles.composerFocused]}>
            <TextInput
              accessibilityLabel="Message Noa"
              maxLength={2000}
              multiline
              numberOfLines={1}
              onBlur={() => setInputFocused(false)}
              onChangeText={setDraft}
              onContentSizeChange={({ nativeEvent }) => setInputHeight(Math.min(110, Math.max(44, Math.ceil(nativeEvent.contentSize.height))))}
              onFocus={() => setInputFocused(true)}
              placeholder="Message Noa"
              placeholderTextColor={colors.muted}
              style={[styles.input, { height: inputHeight }]}
              value={draft}
            />
            <Pressable
              accessibilityLabel="Send to Noa"
              accessibilityRole="button"
              accessibilityState={{ disabled: !canSend }}
              disabled={!canSend}
              onPress={() => startTurn(draft)}
              style={({ pressed }) => [styles.send, canSend && styles.sendOn, pressed && styles.pressed]}
            >
              <Ionicons color={canSend ? colors.onAccent : colors.forest} name="arrow-up" size={21} />
            </Pressable>
          </View>
        </View>
      </View>
      <BottomSheet
        accessibilityLabel={confirmClear ? "Clear chat history" : "Noa options"}
        dismissible={!clearing}
        onClose={() => setShowMore(false)}
        visible={showMore}
      >
        {confirmClear ? (
          <>
            <Text accessibilityRole={clearFailed ? "alert" : "header"} variant="title">
              {clearFailed ? "Couldn’t clear chat." : "Permanently clear Noa chat?"}
            </Text>
            <Button loading={clearing} onPress={() => void clearHistory()}>{clearFailed ? "Try again" : "Clear chat"}</Button>
            <Button disabled={clearing} variant="ghost" onPress={() => setShowMore(false)}>Cancel</Button>
          </>
        ) : (
          <>
            <EditorialRow icon="calendar-outline" label="Plans" onPress={() => { setShowMore(false); router.push("/plans"); }} />
            <EditorialRow icon="people-outline" label="Introductions" onPress={() => { setShowMore(false); openPeople(); }} />
            <EditorialRow icon="trash-outline" label="Clear chat history" onPress={() => { setClearFailed(false); setConfirmClear(true); }} />
          </>
        )}
      </BottomSheet>
      {editing ? <PlanEditor onClose={() => setEditing(null)} onSaved={savePlan} plan={editing} visible /> : null}
    </KeyboardAvoidingView>
  );
}

function UserMessage({ text }: { text: string }) {
  return (
    <View style={styles.userMessage}>
      <Text style={[styles.messageText, styles.userText]}>{text}</Text>
    </View>
  );
}

function RecommendationLink({ recommendation, onPress }: { recommendation: Recommendation; onPress: () => void }) {
  const name = personName(recommendation.candidate);
  const reason = recommendation.reason_for_viewer;

  return (
    <Pressable accessibilityRole="button" onPress={onPress} style={({ pressed }) => [styles.recommendation, pressed && styles.pressed]}>
      <Avatar name={name} imageUrl={personAvatarUrl(recommendation.candidate)} size={46} />
      <View style={styles.recommendationCopy}>
        <Text variant="label" style={typeStyles.rowLabel}>{name}</Text>
        <ExampleAccountLabel example={recommendation.candidate.is_demo} />
        {reason ? <Text variant="small" style={typeStyles.caption} numberOfLines={2}>{reason}</Text> : null}
      </View>
      <Ionicons color={colors.forest} name="chevron-forward" size={17} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0, backgroundColor: colors.parchment },
  rail: { width: "100%", maxWidth: 650, alignSelf: "center" },
  header: { minHeight: 56, paddingVertical: 8, alignItems: "center", flexDirection: "row", justifyContent: "space-between", gap: spacing.sm },
  scroll: { flex: 1, minHeight: 0 },
  homeContent: { paddingTop: spacing.sm, paddingBottom: spacing.lg, gap: spacing.md },
  threadContent: { flexGrow: 1, gap: spacing.lg, paddingTop: spacing.sm, paddingBottom: spacing.md },
  threadTitle: { flex: 1, flexDirection: "row", alignItems: "center", gap: spacing.sm },
  hero: { gap: spacing.xs, paddingVertical: spacing.md },
  heroTitle: { maxWidth: 365 },
  starters: { gap: 0 },
  starter: { flexDirection: "row", alignItems: "center", minHeight: 54, gap: spacing.md, paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.line },
  starterText: { flex: 1, color: colors.ink, fontSize: 14, lineHeight: 20 },
  assistant: { alignSelf: "flex-start", width: "97%", maxWidth: 530, gap: 8 },
  userMessage: { alignSelf: "flex-end", maxWidth: "86%", paddingHorizontal: 15, paddingVertical: 11, backgroundColor: colors.bubbleUser, borderRadius: 18, borderBottomRightRadius: 4 },
  messageText: { fontSize: 16, lineHeight: 24 },
  userText: { color: colors.onBubble },
  failed: { gap: spacing.sm },
  recommendation: { flexDirection: "row", alignItems: "center", padding: spacing.md, gap: spacing.md, borderRadius: 16, backgroundColor: colors.surface },
  recommendationCopy: { flex: 1, gap: 3 },
  composerArea: { paddingTop: 4, backgroundColor: colors.parchment },
  composer: { flexDirection: "row", alignItems: "flex-end", gap: 8, paddingHorizontal: 5, paddingVertical: 5, borderWidth: 1, borderColor: "transparent", backgroundColor: colors.surface, borderRadius: 26 },
  composerFocused: { borderColor: colors.moss },
  input: {
    color: colors.ink,
    flex: 1,
    fontFamily: fonts.sans,
    fontSize: 16,
    lineHeight: 22,
    minHeight: 44,
    maxHeight: 111,
    minWidth: 0,
    paddingLeft: 9,
    paddingRight: 2,
    paddingVertical: 10,
  },
  send: { alignItems: "center", justifyContent: "center", borderRadius: 22, width: 44, height: 44, backgroundColor: colors.mist },
  sendOn: { backgroundColor: colors.accent },
  pressed: { opacity: 0.65 },
});
