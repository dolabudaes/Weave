import { ActivityIndicator, StyleSheet, View } from "react-native";
import { Redirect, Tabs } from "expo-router";
import { Ionicons } from "@expo/vector-icons";
import { SafeAreaView } from "react-native-safe-area-context";
import { MotionTabBar } from "@/components/layout/MotionTabBar";
import { useReducedMotion } from "@/components/motion/useMotion";
import { SideNav } from "@/components/layout/SideNav";
import { useResponsive } from "@/hooks/useResponsive";
import { useSession } from "@/features/auth/session";
import { hiddenTabBarStyle, useCompactTabBarStyle } from "@/theme/tabBar";
import { colors } from "@/theme/tokens";

export default function TabsLayout() {
  const { loading, session, startupError, user } = useSession();
  const { isWide } = useResponsive();
  const compactTabBarStyle = useCompactTabBarStyle();
  const reduced = useReducedMotion();

  if (loading) {
    return (
      <View style={styles.loading}>
        <ActivityIndicator color={colors.ink} />
      </View>
    );
  }
  if (startupError) return <Redirect href="/" />;
  if (!session) return <Redirect href="/login" />;
  if (!user?.profile?.onboarding_completed) return <Redirect href="/onboarding" />;

  return (
    <SafeAreaView edges={["top"]} style={[styles.root, isWide && styles.rootWide]}>
      {isWide ? <SideNav /> : null}
      <View style={styles.main}>
        <Tabs
          initialRouteName="home"
          tabBar={(props) => <MotionTabBar {...props} />}
          screenOptions={{
            headerShown: false,
            animation: reduced ? "none" : "fade",
            tabBarActiveTintColor: colors.forest,
            tabBarInactiveTintColor: colors.muted,
            tabBarShowLabel: true,
            tabBarStyle: isWide ? hiddenTabBarStyle : compactTabBarStyle,
            tabBarHideOnKeyboard: true,
          }}
        >
          <Tabs.Screen
            name="home"
            options={{
              title: "Home",
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons color={color} name={focused ? "home" : "home-outline"} size={size} />
              ),
            }}
          />
          <Tabs.Screen
            name="ai"
            options={{
              title: "Noa",
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons color={color} name={focused ? "sparkles" : "sparkles-outline"} size={size} />
              ),
            }}
          />
          <Tabs.Screen
            name="discover"
            options={{
              title: "Explore",
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons color={color} name={focused ? "search" : "search-outline"} size={size} />
              ),
            }}
          />
          <Tabs.Screen
            name="connections"
            options={{
              title: "Messages",
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons color={color} name={focused ? "paper-plane" : "paper-plane-outline"} size={size} />
              ),
            }}
          />
          <Tabs.Screen
            name="profile"
            options={{
              title: "You",
              tabBarIcon: ({ color, size, focused }) => (
                <Ionicons color={color} name={focused ? "person" : "person-outline"} size={size} />
              ),
            }}
          />
          <Tabs.Screen
            name="admin"
            options={{
              href: null,
              title: "Admin",
              tabBarIcon: ({ color, size }) => <Ionicons color={color} name="menu-outline" size={size} />,
            }}
          />
        </Tabs>
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: colors.bg,
  },
  rootWide: {
    flexDirection: "row",
    backgroundColor: colors.canvas,
  },
  main: {
    flex: 1,
    minWidth: 0,
    minHeight: 0,
    backgroundColor: colors.bg,
  },
  loading: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.bg,
  },
});
