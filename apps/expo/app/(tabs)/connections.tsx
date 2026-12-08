import { ExampleAccountLabel } from "@/components/social/ExampleAccountLabel";
import React from "react";
import { useFocusEffect, useLocalSearchParams, useNavigation, useRouter } from "expo-router";
import { Animated, AppState, KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { ConnectionMoment } from "@/components/motion/ConnectionMoment";
import { Reveal } from "@/components/motion/Reveal";
import { tactileFeedback } from "@/components/motion/haptics";
import { useReducedMotion } from "@/components/motion/useMotion";
import { SharePreview, useSharingSelection } from "@/components/social/SharePreview";
import { ScreenState } from "@/components/ui/ScreenState";
import { SafetySheet } from "@/components/social/SafetySheet";
import { Button } from "@/components/ui/Button";
import { ScreenFrame } from "@/components/layout/ScreenFrame";
import { Avatar } from "@/components/ui/Avatar";
import { Text } from "@/components/ui/Text";
import { Toast } from "@/components/ui/Toast";
import { useSession } from "@/features/auth/session";
import { activityWhen, type Activity } from "@/features/activities/models";
import { NotificationInbox, useNotificationInbox, type NoticeDestination } from "@/features/notifications/NotificationInbox";
import { useResponsive } from "@/hooks/useResponsive";
import { ApiError } from "@/services/api/client";
import { usePageLayout } from "@/theme/pageStyles";
import { hiddenTabBarStyle, useCompactTabBarStyle } from "@/theme/tabBar";
import { colors, radius, spacing } from "@/theme/tokens";
import type { Connection, ConnectionMessage } from "@/types/weave";
import { personAvatarUrl, personName } from "@/components/social/profileDisplay";

type MessageGroupData = {
  id: string;
  isMine: boolean;
  messages: ConnectionMessage[];
};

type GroupChat = Activity & { last_message_preview?: string; last_message_at?: string | null };

type InboxThread =
  | { kind: "direct_chat"; recent: number; chat: Connection }
  | { kind: "group_chat"; recent: number; chat: GroupChat };

function messageTime(value?: string | null) {
  return value ? Date.parse(value) || 0 : 0;
}

export default function ConnectionsScreen() {
  const { api, user } = useSession();
  const router = useRouter();
  const navigation = useNavigation();
  const { thread, view, preferences } = useLocalSearchParams<{ thread?: string; view?: string; preferences?: string }>();
  const { isWide } = useResponsive();
  const { bottomInset } = usePageLayout();
  const compactTabBarStyle = useCompactTabBarStyle();
  const [connections, setConnections] = React.useState<Connection[]>([]);
  const [groups, setGroups] = React.useState<GroupChat[]>([]);
  const [groupProblem, setGroupProblem] = React.useState("");
  const [inboxProblem, setInboxProblem] = React.useState("");
  const [active, setActive] = React.useState<Connection | null>(null);
  const [messages, setMessages] = React.useState<ConnectionMessage[]>([]);
  const [draft, setDraft] = React.useState("");
  const [notice, setNotice] = React.useState("");
  const [feedback, setFeedback] = React.useState("");
  const [sending, setSending] = React.useState(false);
  const [loading, setLoading] = React.useState(true);
  const [safetyOpen, setSafetyOpen] = React.useState(false);
  const [reportedMessage, setReportedMessage] = React.useState<number>();
  const [confirming, setConfirming] = React.useState(false);
  const inboxRevision = React.useRef(0);
  const openConversationId = React.useRef<number | null>(null);
  const activeStatus = React.useRef<string | null>(null);
  const [celebrating, setCelebrating] = React.useState(false);
  const [suggestedDraft, setSuggestedDraft] = React.useState("");
  const { selected, toggle } = useSharingSelection(active?.privacy_preview);
  const notifications = useNotificationInbox(api);
  const clearFeedback = React.useCallback(() => setFeedback(""), []);
  const showingNotifications = view === "notifications";
  const sharingRequests = connections.filter(({ status }) => status === "privacy_pending");
  const threads = React.useMemo(() => {
    const direct = connections.filter(({ status }) => status === "active");
    const all: InboxThread[] = [
      ...direct.map((chat) => ({ kind: "direct_chat" as const, chat, recent: messageTime(chat.last_message_at || chat.created_at) })),
      ...groups.map((chat) => ({ kind: "group_chat" as const, chat, recent: messageTime(chat.last_message_at) })),
    ];
    return all.sort((left, right) => right.recent - left.recent);
  }, [connections, groups]);
  const hasChats = threads.length > 0;
  const unreadCount = notifications.inbox.unread_count;
  const unreadThreads = new Set(notifications.inbox.items.flatMap(({ read_at, destination }) =>
    !read_at && destination ? [`${destination.kind}:${destination.id}`] : []));

  const load = React.useCallback(async (quiet = false) => {
    const request = ++inboxRevision.current;
    if (!quiet) setLoading(true);
    const [direct, discussions] = await Promise.allSettled([
      api.request<Connection[]>("/connections"),
      api.request<GroupChat[]>("/activities?scope=discussions&limit=100"),
    ]);
    if (request !== inboxRevision.current) return;
    if (direct.status === "fulfilled") {
      setConnections(direct.value);
      setInboxProblem("");
    } else {
      setInboxProblem(direct.reason instanceof Error ? direct.reason.message : "Couldn’t load messages.");
    }
    if (discussions.status === "fulfilled") {
      setGroups(discussions.value);
      setGroupProblem("");
    } else {
      setGroupProblem(discussions.reason instanceof Error ? discussions.reason.message : "Couldn’t load activity chats.");
    }
    setLoading(false);
  }, [api]);

  useFocusEffect(
    React.useCallback(() => {
      void load();
      const timer = setInterval(() => {
        if (openConversationId.current === null && (AppState.currentState === "active" || Platform.OS === "web")) void load(true);
      }, 25_000);
      return () => {
        inboxRevision.current++;
        clearInterval(timer);
      };
    }, [load]),
  );

  const hasActiveConversation = Boolean(active);

  React.useEffect(() => {
    if (isWide) {
      navigation.setOptions({ tabBarStyle: hiddenTabBarStyle });
      return;
    }
    navigation.setOptions({ tabBarStyle: hasActiveConversation ? hiddenTabBarStyle : compactTabBarStyle });
    return () => {
      navigation.setOptions({ tabBarStyle: isWide ? hiddenTabBarStyle : compactTabBarStyle });
    };
  }, [hasActiveConversation, compactTabBarStyle, isWide, navigation]);

  useFocusEffect(React.useCallback(() => {
    const id = Number(thread);
    if (!id && showingNotifications) {
      openConversationId.current = null;
      activeStatus.current = null;
      setActive(null);
      setMessages([]);
      setDraft("");
    }
    if (!id || openConversationId.current === id) return;
    if (openConversationId.current !== null) {
      openConversationId.current = null;
      activeStatus.current = null;
      setActive(null);
      setMessages([]);
      setDraft("");
    }
    let cancelled = false;
    void api.request<Connection>(`/connections/${id}`).then((connection) => {
      if (cancelled) return;
      openConversationId.current = connection.id;
      activeStatus.current = connection.status;
      setActive(connection);
      setMessages([]);
      setNotice("");
    }).catch((error) => {
      if (!cancelled) setNotice(error instanceof Error ? error.message : "Couldn't open this conversation.");
    });
    return () => { cancelled = true; };
  }, [api, showingNotifications, thread]));

  const activeId = active?.id;

  useFocusEffect(React.useCallback(() => {
    if (!activeId) return;
    let cancelled = false;
    let loadingThread = false;
    const refreshThread = async () => {
      if (loadingThread) return;
      loadingThread = true;
      try {
        const connection = await api.request<Connection>(`/connections/${activeId}`);
        const rows = connection.status === "active"
          ? await api.request<ConnectionMessage[]>(`/connections/${activeId}/messages`)
          : [];
        if (cancelled || openConversationId.current !== activeId) return;
        if (activeStatus.current === "privacy_pending" && connection.status === "active") setCelebrating(true);
        activeStatus.current = connection.status;
        setActive(connection);
        setMessages(rows);
      } catch (error) {
        if (!cancelled) {
          if (error instanceof ApiError && (error.status === 403 || error.status === 404)) {
            openConversationId.current = null;
            activeStatus.current = null;
            setActive(null);
            setMessages([]);
            setDraft("");
            router.setParams({ thread: "" });
            void load();
          }
          setNotice(error instanceof Error ? error.message : "Couldn’t load the conversation.");
        }
      } finally {
        loadingThread = false;
      }
    };
    void refreshThread();
    const timer = setInterval(() => void refreshThread(), 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeId, api, load, router]));

  const open = (connection: Connection) => {
    openConversationId.current = connection.id;
    activeStatus.current = connection.status;
    setMessages([]);
    setNotice("");
    setActive(connection);
  };

  const confirm = async () => {
    if (!active || confirming) return;
    setConfirming(true);
    setNotice("");
    try {
      const connection = await api.request<Connection>(`/connections/${active.id}/privacy-confirmation`, {
        body: JSON.stringify({ allowed_fields: selected, revision: active.privacy_preview?.revision }),
        method: "POST",
      });
      if (openConversationId.current === connection.id) {
        if (active.status !== "active" && connection.status === "active") setCelebrating(true);
        activeStatus.current = connection.status;
        setActive(connection);
      }
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn’t confirm visibility.");
    } finally {
      setConfirming(false);
    }
  };

  const send = async () => {
    if (!active || !draft.trim() || sending) return;
    const submitted = draft;
    setSending(true);
    setNotice("");
    try {
      const message = await api.request<ConnectionMessage>(`/connections/${active.id}/messages`, {
        body: JSON.stringify({
          content: submitted.trim(),
          origin: suggestedDraft && submitted.trim() === suggestedDraft.trim() ? "noa_suggestion" : "user",
        }),
        method: "POST",
      });
      if (openConversationId.current !== active.id) return;
      setDraft((current) => current === submitted ? "" : current);
      setSuggestedDraft("");
      tactileFeedback("selection");
      setMessages((current) => current.some((item) => item.id === message.id) ? current : [...current, message]);
    } catch (error) {
      if (openConversationId.current === active.id) setNotice(error instanceof Error ? error.message : "Couldn't send that.");
    } finally {
      setSending(false);
    }
  };

  const leaveConversation = (message = "") => {
    openConversationId.current = null;
    activeStatus.current = null;
    if (thread) router.setParams({ thread: "" });
    setSuggestedDraft("");
    setCelebrating(false);
    setSafetyOpen(false);
    setReportedMessage(undefined);
    setActive(null);
    setDraft("");
    setMessages([]);
    setNotice("");
    setFeedback(message);
    void load();
  };

  const cancelLink = async () => {
    if (!active) return;
    setSafetyOpen(false);
    try {
      await api.request(`/connections/${active.id}/close`, { method: "POST" });
      leaveConversation("Connection closed.");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Couldn’t close the connection.");
    }
  };

  const suggestOpening = () => {
    if (!active) return;
    const suggestion = active.conversation_starter || "What have you been enjoying lately?";
    setSuggestedDraft(suggestion);
    setDraft(suggestion);
  };

  const openNotification = ({ kind, id }: NoticeDestination) => {
    if (kind === "direct_chat") router.setParams({ thread: String(id) });
    else if (kind === "introduction") router.push({ pathname: "/person/[id]", params: { id: String(id) } });
    else router.push({ pathname: "/activity/[id]", params: {
      id: String(id), ...(kind === "group_chat" ? { discussion: "1" } : kind === "activity_requests" ? { requests: "1" } : {}),
    } });
  };

  if (active) {
    return (
      <View style={styles.page}>
        <ChatView
          connection={active}
          draft={draft}
          messages={messages}
          notice={notice}
          onBack={() => leaveConversation()}
          onConfirm={confirm}
          confirming={confirming}
          selectedFields={selected}
          onToggleField={toggle}
          onSafety={() => setSafetyOpen(true)}
          onReportMessage={(messageId) => { setReportedMessage(messageId); setSafetyOpen(true); }}
          onChangeDraft={setDraft}
          onOpenProfile={() => router.push(`/person/${active.recommendation_id}` as never)}
          onSend={send}
          onSuggest={suggestOpening}
          sending={sending}
          userId={user?.id}
        />
        <ConnectionMoment
          visible={celebrating}
          name={personName(active.other_user)}
          imageUrl={personAvatarUrl(active.other_user)}
          onClose={() => setCelebrating(false)}
          onContinue={() => setCelebrating(false)}
        />
        <SafetySheet
          key={reportedMessage ?? "conversation"}
          connectionId={active.id}
          messageId={reportedMessage}
          name={personName(active.other_user)}
          onBlocked={() => leaveConversation("User blocked.")}
          onCancelLink={cancelLink}
          onClose={() => { setSafetyOpen(false); setReportedMessage(undefined); }}
          userId={active.other_user.id}
          visible={safetyOpen}
        />
      </View>
    );
  }

  return (
    <View style={styles.page}>
      <ScreenFrame contentStyle={styles.content}>
        <Reveal style={styles.inboxHeader}>
          <View style={styles.inboxHeading}>
            {showingNotifications ? <Pressable accessibilityLabel="Back to messages" accessibilityRole="button"
              onPress={() => router.setParams({ view: "messages", thread: "", preferences: "" })}
              style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}>
              <Ionicons name="arrow-back" color={colors.ink} size={22} />
            </Pressable> : null}
            <Text accessibilityRole="header" variant="display">{showingNotifications ? "Notifications" : "Messages"}</Text>
          </View>
          {!showingNotifications ? <Pressable accessibilityRole="button"
            accessibilityLabel={unreadCount ? `Notifications, ${unreadCount} unread` : "Notifications"}
            onPress={() => router.setParams({ view: "notifications", thread: "", preferences: "" })}
            style={({ pressed }) => [styles.headerButton, pressed && styles.pressed]}>
            <Ionicons name="notifications-outline" color={colors.ink} size={23} />
            {unreadCount ? <View style={styles.notificationDot} /> : null}
          </Pressable> : null}
        </Reveal>
        {notice ? <Notice text={notice} /> : null}
        {showingNotifications ? <>
          {sharingRequests.length ? <View style={styles.requests}>
            <Text accessibilityRole="header" variant="title">Before you chat</Text>
            {sharingRequests.map((connection) => <DirectRow key={connection.id} connection={connection} onOpen={() => open(connection)} />)}
          </View> : null}
          <NotificationInbox api={api} data={notifications} onOpen={openNotification} openPreferences={preferences === "1"} />
        </> : <>
          {loading && !hasChats ? <ScreenState kind="loading" /> : null}
          {!loading && (inboxProblem || groupProblem) ? (
            <ScreenState kind="error" message={inboxProblem || groupProblem} actionLabel="Try again" onAction={() => void load()} />
          ) : null}
          {!loading && !inboxProblem && !groupProblem && !hasChats ? (
            <View style={styles.empty}>
              <Text accessibilityRole="header" variant="title">No messages yet</Text>
              <Button variant="link" onPress={() => router.push("/home")}>Find people</Button>
            </View>
          ) : null}
          {threads.map((item) => {
            const key = `${item.kind}:${item.chat.id}`;
            const unread = unreadThreads.has(key);
            if (item.kind === "direct_chat") {
              const connection = item.chat;
              return <DirectRow key={key} connection={connection} unread={unread} onOpen={() => open(connection)} />;
            }
            const activity = item.chat;
            const preview = activity.last_message_preview || activityWhen(activity.starts_at, activity.time_zone);
            return (
              <Pressable key={key} accessibilityRole="button" accessibilityHint="Opens the group chat"
                onPress={() => openNotification({ kind: "group_chat", id: activity.id })}
                style={({ pressed }) => [styles.inboxRow, pressed && styles.pressed]}>
                <View style={styles.groupIcon}><Ionicons name="people-outline" color={colors.forest} size={22} /></View>
                <View style={styles.inboxCopy}>
                  <Text variant="label">{activity.title}</Text>
                  <Text muted numberOfLines={1} variant="small">{preview}</Text>
                </View>
                {unread ? <View style={styles.unreadDot} accessibilityLabel="Unread messages" /> : null}
              </Pressable>
            );
          })}
        </>}
      </ScreenFrame>
      <View pointerEvents="none" style={[styles.feedback, { bottom: bottomInset }]}>
        <Toast duration={2800} message={feedback} onDismiss={clearFeedback} tone="success" />
      </View>
    </View>
  );
}

function DirectRow({ connection, unread, onOpen }: { connection: Connection; unread?: boolean; onOpen: () => void }) {
  const name = personName(connection.other_user);
  const preview = connection.status === "active"
    ? connection.last_message_preview || "Say hello"
    : "Choose what to share";
  return (
    <Pressable accessibilityRole="button" onPress={onOpen} style={({ pressed }) => [styles.inboxRow, pressed && styles.pressed]}>
      <Avatar name={name} imageUrl={personAvatarUrl(connection.other_user)} size={46} />
      <View style={styles.inboxCopy}>
        <View style={styles.inboxName}>
          <Text variant="label" style={styles.chatName}>{name}</Text>
          <ExampleAccountLabel example={connection.other_user.is_demo} />
        </View>
        <Text muted numberOfLines={1} variant="small">{preview}</Text>
      </View>
      {unread ? <View style={styles.unreadDot} accessibilityLabel="Unread messages" /> : null}
    </Pressable>
  );
}

function ChatView({
  connection,
  draft,
  messages,
  notice,
  sending,
  userId,
  onBack,
  onConfirm,
  confirming,
  selectedFields,
  onToggleField,
  onReportMessage,
  onSafety,
  onChangeDraft,
  onOpenProfile,
  onSend,
  onSuggest,
}: {
  connection: Connection;
  draft: string;
  messages: ConnectionMessage[];
  notice: string;
  sending: boolean;
  userId?: number;
  onBack: () => void;
  onConfirm: () => void;
  confirming: boolean;
  selectedFields: string[];
  onToggleField: (key: string) => void;
  onReportMessage: (messageId: number) => void;
  onSafety: () => void;
  onChangeDraft: (text: string) => void;
  onOpenProfile: () => void;
  onSend: () => void;
  onSuggest: () => void;
}) {
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const scrollRef = React.useRef<ScrollView>(null);
  const slide = React.useRef(new Animated.Value(26)).current;
  const opacity = React.useRef(new Animated.Value(0)).current;
  const groups = React.useMemo(() => groupMessages(messages, userId), [messages, userId]);
  const hasHumanMessages = messages.some((message) => message.sender_type !== "system");
  const name = personName(connection.other_user);
  const { isCompact } = useResponsive();
  const isActive = connection.status === "active";
  const viewerConfirmed = connection.user_a_id === userId ? connection.privacy_a_confirmed : connection.privacy_b_confirmed;
  const composerPad = Math.max(insets.bottom, spacing.sm);
  const composerHeight = (isCompact ? 34 : 36) + Math.min(3, draft.split("\n").length - 1) * 18;

  React.useEffect(() => {
    if (reduced) {
      slide.setValue(0);
      opacity.setValue(1);
      return;
    }
    const transition = Animated.parallel([
      Animated.spring(slide, { stiffness: 300, damping: 28, toValue: 0, useNativeDriver: true }),
      Animated.timing(opacity, { duration: 180, toValue: 1, useNativeDriver: true }),
    ]);
    transition.start();
    return () => transition.stop();
  }, [opacity, reduced, slide]);

  React.useEffect(() => {
    if (isActive) scrollRef.current?.scrollToEnd({ animated: !reduced });
  }, [isActive, messages.length, reduced]);

  return (
    <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : undefined} style={styles.chatPage}>
      <Animated.View style={[styles.chatPage, { opacity, transform: [{ translateX: slide }] }]}>
        <View style={styles.imessageTop}>
          <Pressable hitSlop={12} accessibilityLabel="Back" onPress={onBack} style={({ pressed }) => [styles.imessageBack, pressed && styles.pressed]}>
            <Ionicons color={colors.forest} name="chevron-back" size={24} />
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityHint="Opens their profile" onPress={onOpenProfile}
            style={({ pressed }) => [styles.imessageTitle, pressed && styles.pressed]}>
            <Avatar imageUrl={personAvatarUrl(connection.other_user)} name={name} size={40} />
            <Text variant="label" numberOfLines={1} style={styles.chatName}>{name}</Text>
            <ExampleAccountLabel example={connection.other_user.is_demo} />
          </Pressable>
          <Pressable accessibilityLabel="Conversation options" accessibilityRole="button" hitSlop={12} onPress={onSafety} style={styles.cancelLink}>
            <Ionicons color={colors.forest} name="ellipsis-horizontal" size={22} />
          </Pressable>
        </View>

        {notice ? <Notice text={notice} /> : null}

        {!isActive ? (
          <View style={styles.messageList}>
            <Text variant="heading">{connection.status === "closed" ? "Connection closed" : "Before you chat"}</Text>
            {connection.status !== "closed" ? (
              <>
                <Text>{viewerConfirmed ? "Waiting for them to confirm." : "Choose what you’ll share with this person."}</Text>
                {!viewerConfirmed && connection.privacy_preview ? <SharePreview preview={connection.privacy_preview} selected={selectedFields} onToggle={onToggleField} /> : null}
                {!viewerConfirmed ? <Button loading={confirming} disabled={confirming} onPress={onConfirm} variant="primary">Confirm sharing</Button> : null}
              </>
            ) : null}
          </View>
        ) : (
          <>
            <ScrollView ref={scrollRef} contentContainerStyle={styles.messageList} keyboardShouldPersistTaps="handled" showsVerticalScrollIndicator={false}>
              {!hasHumanMessages ? <WeaveIntroMessage text={connection.introduction_message || ""} /> : null}
              {groups.map((group) => (
                <MessageGroup group={group} key={group.id} onReportMessage={onReportMessage} />
              ))}
              {!hasHumanMessages ? (
                <Pressable accessibilityRole="button" onPress={onSuggest} style={({ pressed }) => [styles.suggestChip, pressed && styles.pressed]}>
                  <Text variant="small" style={styles.suggestText}>
                    Suggest a message
                  </Text>
                </Pressable>
              ) : null}
            </ScrollView>

            <View style={[styles.composer, { paddingBottom: composerPad }]}>
              <TextInput
                accessibilityLabel="Message"
                maxLength={2000}
                multiline
                onChangeText={onChangeDraft}
                placeholder="Message"
                placeholderTextColor={colors.subtle}
                style={[styles.composerInput, isCompact && styles.composerInputCompact, { height: composerHeight }]}
                value={draft}
              />
              <Pressable
                accessibilityLabel="Send message"
                accessibilityRole="button"
                disabled={!draft.trim() || sending}
                onPress={onSend}
                style={({ pressed }) => [styles.sendCircle, (!draft.trim() || sending) && styles.sendDisabled, pressed && styles.pressed]}
              >
                <Ionicons color={colors.onAccent} name="arrow-up" size={18} />
              </Pressable>
            </View>
          </>
        )}
      </Animated.View>
    </KeyboardAvoidingView>
  );
}

function WeaveIntroMessage({ text }: { text: string }) {
  if (!text.trim()) return null;
  return (
    <View style={styles.introWrap}>
      <Text muted variant="small">
        {text}
      </Text>
    </View>
  );
}

function MessageGroup({ group, onReportMessage }: { group: MessageGroupData; onReportMessage: (messageId: number) => void }) {
  return (
    <View style={[styles.messageGroup, group.isMine ? styles.messageGroupMine : styles.messageGroupTheirs]}>
      {group.messages.map((message) => (
        <Pressable
          accessibilityActions={group.isMine ? undefined : [{ name: "report", label: "Report message" }]}
          onAccessibilityAction={group.isMine ? undefined : () => onReportMessage(message.id)}
          onLongPress={group.isMine ? undefined : () => onReportMessage(message.id)}
          key={message.id}
          style={[styles.messageBubble, group.isMine ? styles.messageMine : styles.messageTheirs]}
        >
          <Text style={group.isMine ? styles.messageMineText : styles.messageTheirsText}>{message.content}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function Notice({ text }: { text: string }) {
  return (
    <View style={styles.notice}>
      <Text variant="small">{text}</Text>
    </View>
  );
}

function groupMessages(messages: ConnectionMessage[], userId?: number) {
  const groups: MessageGroupData[] = [];
  for (const message of messages) {
    if (message.sender_type === "system") continue;
    const isMine = Boolean(userId && message.sender_user_id === userId);
    const last = groups[groups.length - 1];
    if (last && last.isMine === isMine) {
      last.messages.push(message);
    } else {
      groups.push({ id: `g-${message.id}`, isMine, messages: [message] });
    }
  }
  return groups;
}

const styles = StyleSheet.create({
  page: {
    flex: 1,
    position: "relative",
  },
  content: {
    maxWidth: 690,
    width: "100%",
    alignSelf: "center",
    gap: spacing.xs,
    paddingTop: spacing.sm,
  },
  inboxHeader: { minHeight: 50, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  inboxHeading: { flexDirection: "row", alignItems: "center", flex: 1, gap: spacing.xs },
  headerButton: { width: 44, height: 44, alignItems: "center", justifyContent: "center" },
  notificationDot: { position: "absolute", top: 8, right: 9, width: 8, height: 8, borderRadius: 4, backgroundColor: colors.accent },
  requests: { marginBottom: spacing.sm },
  feedback: { position: "absolute", alignSelf: "center", maxWidth: "90%" },
  empty: { gap: spacing.xs, alignItems: "flex-start", paddingVertical: spacing.lg },
  groupIcon: { width: 46, height: 46, borderRadius: 23, backgroundColor: colors.soft, alignItems: "center", justifyContent: "center" },
  inboxRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
  },
  inboxCopy: {
    flex: 1,
    gap: 2,
  },
  inboxName: { flexDirection: "row", alignItems: "center", gap: spacing.xs },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: colors.accent,
  },
  pressed: {
    opacity: 0.55,
  },
  chatPage: {
    flex: 1,
    backgroundColor: colors.chatCanvas,
  },
  imessageTop: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.line,
    backgroundColor: colors.bg,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.sm,
  },
  imessageBack: {
    width: 44,
    alignItems: "flex-start",
    justifyContent: "center",
  },
  imessageTitle: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
  },
  chatName: { flexShrink: 1 },
  cancelLink: {
    alignItems: "flex-end",
    justifyContent: "center",
    width: 44,
    minHeight: 44,
  },
  messageList: {
    gap: spacing.sm,
    padding: spacing.md,
    paddingBottom: spacing.xxl,
  },
  introWrap: {
    borderRadius: radius.md,
    backgroundColor: colors.soft,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  messageGroup: {
    gap: 2,
    marginBottom: 2,
  },
  messageGroupMine: {
    alignItems: "flex-end",
  },
  messageGroupTheirs: {
    alignItems: "flex-start",
  },
  messageBubble: {
    maxWidth: "78%",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  messageMine: {
    backgroundColor: colors.bubbleUser,
    borderRadius: 18,
    borderBottomRightRadius: 4,
  },
  messageTheirs: {
    backgroundColor: colors.bubbleFriend,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
  },
  messageMineText: {
    color: colors.onBubble,
  },
  messageTheirsText: {
    color: colors.ink,
  },
  suggestChip: {
    alignSelf: "center",
    borderRadius: radius.pill,
    backgroundColor: colors.mist,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  suggestText: {
    color: colors.imessageBlue,
  },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: spacing.sm,
    backgroundColor: colors.bg,
    paddingHorizontal: spacing.md,
    paddingTop: spacing.sm,
  },
  composerInput: {
    flex: 1,
    minWidth: 0,
    maxHeight: 96,
    borderRadius: radius.lg,
    backgroundColor: colors.surface,
    color: colors.ink,
    fontSize: 16,
    lineHeight: 20,
    paddingHorizontal: 14,
    paddingTop: 7,
    paddingBottom: 7,
  },
  composerInputCompact: {
    maxHeight: 68,
    borderRadius: 17,
    lineHeight: 18,
    paddingTop: 7,
    paddingBottom: 7,
  },
  sendCircle: {
    alignItems: "center",
    justifyContent: "center",
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: colors.accent,
  },
  sendDisabled: {
    opacity: 0.35,
  },
  notice: {
    backgroundColor: colors.accentSoft,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
});
