import { Platform } from "react-native";

const palette = {
  parchment: "#FCFCFA",
  paper: "#FFFFFF",
  sand: "#F5F6F3",
  oat: "#E8ECE7",
  ink: "#171917",
  muted: "#5C645E",
  subtle: "#6D756F",
  artworkNeutral: "#858A85",
  forest: "#176B45",
  spruce: "#39DB80",
  moss: "#176B45",
  mist: "#E8F8EE",
  sage: "#D7F1E0",
  rust: "#B42318",
  clay: "#FEF2F2",
  line: "#E6E9E3",
  lineStrong: "#D6DCD4",
} as const;

export const colors = {
  ...palette,
  bg: palette.parchment,
  canvas: palette.sand,
  surface: palette.sand,
  surfaceRaised: palette.paper,
  card: palette.paper,
  accent: palette.spruce,
  accentBright: palette.spruce,
  accentSoft: palette.mist,
  accentMuted: palette.moss,
  lime: palette.spruce,
  limeSoft: palette.mist,
  rose: palette.ink,
  roseSoft: palette.sand,
  peach: palette.muted,
  peachSoft: palette.sand,
  sky: palette.muted,
  skySoft: palette.sand,
  iris: palette.subtle,
  irisSoft: palette.sand,
  success: palette.forest,
  dangerBg: palette.clay,
  warning: palette.rust,
  soft: palette.sand,
  overlay: "rgba(0, 0, 0, 0.42)",
  bubbleUser: palette.mist,
  bubbleFriend: palette.sand,
  onBubble: palette.ink,
  chatCanvas: palette.parchment,
  imessageBlue: palette.forest,
  storyRing: palette.spruce,
  storyRingAlt: palette.forest,
  onAccent: palette.ink,
};

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  page: 20,
  xl: 24,
  xxl: 32,
  section: 44,
};

export const layout = {
  screenMax: 520,
  railMax: 935,
  tabBarHeight: Platform.OS === "web" ? 56 : 64,
  sidebarWidth: 244,
};

const systemFont = Platform.select({
  web: "-apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', 'PingFang SC', 'Hiragino Sans GB', sans-serif",
  default: undefined,
});

export const fonts = { sans: systemFont, display: systemFont };

export const radius = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 22,
  sheet: 30,
  pill: 999,
};

export const typography = {
  display: 34,
  hero: 32,
  title: 22,
  heading: 18,
  body: 15,
  small: 12,
  label: 13,
};

export const mediaRatios = {
  portrait: 4 / 5,
  activity: 3 / 2,
  interest: 4 / 5,
  post: 1,
  avatar: 1,
} as const;

export const shadows = {
  card: {
    shadowColor: palette.ink,
    shadowOffset: { width: 0, height: 7 },
    shadowOpacity: 0.045,
    shadowRadius: 18,
    elevation: 2,
  },
  soft: {
    shadowColor: palette.ink,
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.07,
    shadowRadius: 8,
    elevation: 1,
  },
};

export const animations = {
  quick: 150,
  base: 220,
  page: 300,
  sharedPhoto: 390,
  skeletonPulse: 620,
  connection: 720,
};

export const motion = {
  duration: animations,
  stagger: 46,
  maxStagger: 184,
  spring: {
    press: { mass: 0.6, damping: 18, stiffness: 270 },
    settle: { mass: 0.85, damping: 23, stiffness: 240 },
    sheet: { mass: 0.95, damping: 27, stiffness: 275, overshootClamping: true },
  },
} as const;
