export type Session = {
  access_token: string;
  refresh_token: string;
  token_type: string;
  user: WeaveUser;
};

export type WeaveUser = {
  id: number;
  email: string;
  email_verified: boolean;
  username: string;
  role: string;
  status: string;
  is_test_account: boolean;
  is_demo?: boolean;
  research_preview?: boolean;
  profile: UserProfile;
};

export type UserProfile = {
  user_id?: number;
  display_name?: string;
  avatar_url?: string;
  city?: string;
  bio?: string;
  accepts_local?: number | boolean;
  accepts_online?: number | boolean;
  onboarding_completed?: number | boolean;
  show_name?: number | boolean;
  show_city?: number | boolean;
  show_intent?: number | boolean;
  show_signals?: number | boolean;
  share_posts?: number | boolean;
  share_activity_history?: number | boolean;
  discoverable?: number | boolean;
  name_hidden?: number | boolean;
  city_hidden?: number | boolean;
  signals_hidden?: number | boolean;
};

export type ProfileSignal = {
  id: number;
  signal_type: string;
  label: string;
  evidence_summary: string;
  confirmation_status: string;
  source_type?: string;
  source_post_ids?: string | number[];
};

export type SocialPost = {
  id: number;
  preview_source?: "socialpersona" | null;
  can_edit?: boolean;
  activity_id?: number | null;
  text: string;
  image_url?: string;
  image_urls?: string[];
  image_review?: "private" | "pending" | "approved" | "rejected";
  original_url?: string;
  image_caption?: string;
  city?: string;
  visibility?: string;
  is_used_for_profile?: number | boolean;
  posted_at?: string;
};

export type DirectoryPerson = {
  id: number;
  username: string;
  display_name: string;
  avatar_url?: string;
  is_demo?: boolean;
  research_preview?: boolean;
};

export type FeedPost = Pick<SocialPost, "id" | "text" | "posted_at" | "preview_source"> & {
  image_url: string | null;
  author: DirectoryPerson;
};

export type DirectoryProfile = DirectoryPerson & {
  bio?: string;
  interests?: string[];
  accepts_online: number | boolean;
  posts: SocialPost[];
  relationship: "open" | "one_way" | "connected";
  connection_id?: number | null;
  post_count?: number;
  connection_count?: number;
  shared_interests?: string[];
};

export type DiscoveryPerson = DirectoryPerson & { bio: string; interests: string[]; shared_interests: string[] };
export type EditorialDiscovery = { interests: string[]; people: DiscoveryPerson[]; topics: string[] };

export type ConnectionIntent = {
  id: number;
  raw_text: string;
  structured_summary?: string;
  target_topics?: string[] | string;
  local_or_online?: string;
  max_introductions_per_week?: number;
  status: string;
};

export type GoldInterest = {
  label: string;
  evidence_post_ids?: string[];
  evidence_post_indices?: number[];
  evidence_source_summary?: {
    modalities?: string[];
    text_only_post_ids?: string[];
    visual_only_post_ids?: string[];
    mixed_post_ids?: string[];
  };
};

export type GoldProfileDomainName =
  | "sports_outdoor"
  | "entertainment"
  | "gaming"
  | "food_drink"
  | "travel_city_exploration"
  | "photography_creation"
  | "pets";

export type GoldProfileDomain = {
  domain: GoldProfileDomainName | string;
  status?: string;
  long_term_interests?: GoldInterest[];
  short_term_interests?: GoldInterest[];
  negative_interests?: GoldInterest[];
};

export type GoldProfile = {
  user_id?: string;
  observation_window?: {
    post_count_total?: number;
    observed_start?: string;
    observed_end?: string;
    window_days?: number;
  };
  domains: GoldProfileDomain[];
};

export type Recommendation = {
  id: number;
  connection_id?: number | null;
  shared_details?: IntroductionPreview["fields"];
  conversation_starter?: string;
  candidate: WeaveUser;
  candidate_context?: {
    signals: ProfileSignal[];
    posts: SocialPost[];
    gold_profile?: GoldProfile | null;
    active_intent?: ConnectionIntent | null;
  };
  evidence_json?: {
    shared_time?: string;
    shared_tags?: string[];
    source_intent?: string;
    candidate_intent?: string;
  };
  reason_for_viewer?: string;
  reason_for_source?: string;
  reason_for_other?: string;
  reason_for_candidate?: string;
  why_now: string;
  mismatch_note: string;
  status?: string;
  relationship?: "connected" | "one_way" | "open";
};

export type Connection = {
  id: number;
  shared_details?: IntroductionPreview["fields"];
  status: string;
  other_user: WeaveUser;
  user_a_id: number;
  recommendation_id: number;
  privacy_a_confirmed?: number | boolean;
  privacy_b_confirmed?: number | boolean;
  introduction_message?: string;
  last_message_preview?: string;
  last_message_at?: string | null;
  conversation_starter?: string;
  privacy_preview?: IntroductionPreview;
  created_at?: string;
};

export type IntroductionPreview = {
  revision: string;
  fields: { key: string; value: string }[];
  selected_fields?: string[];
};

export type SocialNotification = {
  id: number;
  type: "candidate_found" | "introduction_offered";
  payload: { recommendation_id: number; plan_id?: number };
  read_at: string | null;
};

export type ActivityInvitationNotice = {
  id: number;
  type: "activity_invite";
  payload: { activity_id: number };
  read_at: string | null;
};

export type IntroductionOverview = {
  suggested: Recommendation[];
  incoming: Recommendation[];
  waiting: Recommendation[];
  connections: Connection[];
  history: { recommendation_id: number; decision: string; created_at: string; status: string }[];
  notifications: (SocialNotification | ActivityInvitationNotice)[];
};

export type ConnectionMessage = {
  id: number;
  connection_id: number;
  sender_user_id?: number;
  sender_type: "system" | "user" | string;
  content: string;
  created_at?: string;
};

export type AiChatMessage = {
  id: number;
  role: "user" | "assistant" | string;
  content: string;
  about_recommendation_id?: number | null;
  recommendations?: Recommendation[];
  created_at?: string;
};

export type AdminReport = {
  id: number;
  category: string;
  status: string;
  description?: string;
  reported_user_id: number;
  reported_content?: string | null;
  post_id?: number | null;
  message_id?: number | null;
  activity_id?: number | null;
  activity_message_id?: number | null;
  reported_activity_title?: string | null;
  reported_image_url?: string | null;
};

export type AdminAiJob = {
  provider: string;
  status: string;
  model?: string;
  failed_reason?: string;
};
