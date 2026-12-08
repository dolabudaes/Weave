import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Platform, ScrollView, StyleSheet, type ScrollViewProps, type StyleProp, type ViewStyle } from "react-native";
import { useReducedMotion } from "./useMotion";

export function FreeRail({ children, contentStyle, style, scrollRef, onScroll }: {
  children: ReactNode; contentStyle?: StyleProp<ViewStyle>; style?: StyleProp<ViewStyle>;
  scrollRef?: RefObject<ScrollView | null>; onScroll?: ScrollViewProps["onScroll"];
}) {
  const fallback = useRef<ScrollView>(null);
  const rail = scrollRef ?? fallback;
  const reduced = useReducedMotion();
  useEffect(() => {
    if (Platform.OS !== "web") return;
    const element = rail.current?.getScrollableNode() as unknown;
    if (!(element instanceof HTMLElement)) return;
    let drag: { x: number; offset: number; last: number; time: number; velocity: number; moved: boolean } | undefined;
    let ignoreClick = false;
    let frame = 0;
    const cancelMomentum = () => { if (frame) cancelAnimationFrame(frame); frame = 0; };
    const down = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" || event.button !== 0) return;
      cancelMomentum();
      ignoreClick = false;
      drag = { x: event.clientX, offset: element.scrollLeft, last: event.clientX, time: performance.now(), velocity: 0, moved: false };
    };
    const move = (event: PointerEvent) => {
      if (!drag || (!drag.moved && Math.abs(event.clientX - drag.x) < 6)) return;
      event.preventDefault();
      drag.moved = true;
      const now = performance.now();
      drag.velocity = (drag.last - event.clientX) / Math.max(8, now - drag.time) * 16;
      drag.last = event.clientX;
      drag.time = now;
      element.scrollLeft = drag.offset + drag.x - event.clientX;
      element.style.cursor = "grabbing";
    };
    const up = () => {
      if (!drag) return;
      ignoreClick = drag.moved;
      let velocity = performance.now() - drag.time < 90 ? Math.max(-42, Math.min(42, drag.velocity)) : 0;
      drag = undefined;
      element.style.cursor = "grab";
      if (reduced || !ignoreClick) return;
      const step = () => {
        const offset = element.scrollLeft;
        element.scrollLeft += velocity;
        velocity *= 0.92;
        frame = Math.abs(velocity) > 0.6 && element.scrollLeft !== offset ? requestAnimationFrame(step) : 0;
      };
      frame = requestAnimationFrame(step);
    };
    const click = (event: MouseEvent) => {
      if (!ignoreClick || event.detail === 0) return;
      ignoreClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const preventNativeDrag = (event: DragEvent) => event.preventDefault();
    element.style.cursor = "grab";
    element.addEventListener("pointerdown", down);
    element.addEventListener("dragstart", preventNativeDrag);
    element.addEventListener("click", click, true);
    element.addEventListener("wheel", cancelMomentum, { passive: true });
    window.addEventListener("pointermove", move, { passive: false });
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    window.addEventListener("blur", up);
    return () => {
      cancelMomentum();
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("dragstart", preventNativeDrag);
      element.removeEventListener("click", click, true);
      element.removeEventListener("wheel", cancelMomentum);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      window.removeEventListener("blur", up);
    };
  }, [rail, reduced]);

  return <ScrollView ref={rail} horizontal directionalLockEnabled showsHorizontalScrollIndicator={false}
    keyboardShouldPersistTaps="handled" onScroll={onScroll} scrollEventThrottle={32}
    style={[styles.rail, style]} contentContainerStyle={[styles.contents, contentStyle]}>{children}</ScrollView>;
}

const styles = StyleSheet.create({ rail: { flexGrow: 0 }, contents: { gap: 14, alignItems: "flex-start" } });
