import { createContext, useContext, useEffect, useRef, useState, type ComponentRef, type ReactNode } from "react";
import { Platform, View } from "react-native";
import { Reveal } from "./Reveal";
import { useReducedMotion } from "./useMotion";

type CheckVisibility = (top: number, bottom: number) => void;
export const ScrollVisibility = createContext<((listener: CheckVisibility) => () => void) | null>(null);

export function ScrollReveal({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  const observe = useContext(ScrollVisibility);
  const target = useRef<ComponentRef<typeof View>>(null);
  const [seen, setSeen] = useState(false);
  const canObserve = Platform.OS === "web" ? typeof IntersectionObserver === "function" : Boolean(observe);

  useEffect(() => {
    if (seen || reduced || !canObserve || !target.current) return;
    if (Platform.OS === "web") {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) setSeen(true);
      }, { rootMargin: "0px 0px -16px 0px" });
      observer.observe(target.current as unknown as Element);
      return () => observer.disconnect();
    }
    let active = true;
    const stop = observe?.((top, bottom) => target.current?.measureInWindow((_x, y, _width, height) => {
      if (active && height > 0 && y + height > top && y + 16 < bottom) setSeen(true);
    }));
    return () => { active = false; stop?.(); };
  }, [canObserve, observe, reduced, seen]);

  return (
    <View collapsable={false} ref={target}>
      <Reveal ready={seen || !canObserve}>{children}</Reveal>
    </View>
  );
}
