import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";

/** How long a finger rests on an entry before lifting it; moving earlier scrolls the page instead. */
const HOLD_MS = 350;
const HOLD_TOLERANCE = 10;
/** Near the top or bottom of the scrolling area, a lifted entry scrolls it to reach the rows off screen. */
const EDGE = 72;
const MAX_SCROLL_STEP = 18;

export interface TouchDragItem { id: string; name: string; image: string | null; perk: boolean }
export interface TouchDragGhost extends TouchDragItem { x: number; y: number }

interface Handlers {
  onOver: (x: number, y: number) => void;
  /** `point` is null when the drag was interrupted: nothing moves. */
  onDrop: (id: string, point: { x: number; y: number } | null) => void;
}

interface Press {
  item: TouchDragItem; pointerId: number; button: HTMLButtonElement;
  originX: number; originY: number; x: number; y: number;
  timer: number; frame: number; active: boolean; scroller: Element | null;
}

/**
 * Touch screens do not drop the browser's own drag and drop on the page: a long press lifts the entry instead, the
 * finger carries it (scrolling near the edges) and lifting the finger drops it. Mice keep the native drag and drop.
 */
export function useTouchDrag(enabled: boolean, handlers: Handlers) {
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const containerRef = useRef<HTMLElement | null>(null);
  const [ghost, setGhost] = useState<TouchDragGhost | null>(null);
  const current = useRef({ enabled, handlers });
  current.current = { enabled, handlers };
  const [controller] = useState(() => createController(current, ghostRef, setGhost));

  useEffect(() => {
    const container = containerRef.current;
    // Non-passive, and only on the board: once an entry is lifted, the finger moves it instead of scrolling the page.
    const blockScroll = (event: TouchEvent): void => { if (controller.lifted() && event.cancelable) event.preventDefault(); };
    container?.addEventListener("touchmove", blockScroll, { passive: false });
    return () => { container?.removeEventListener("touchmove", blockScroll); controller.finish(false); };
  }, [controller]);

  return { ghost, ghostRef, containerRef, ...controller };
}

function createController(current: { current: { enabled: boolean; handlers: Handlers } }, ghostRef: { current: HTMLDivElement | null },
  setGhost: (ghost: TouchDragGhost | null) => void) {
  let press: Press | null = null;
  let clickBlocked = false;

  function start(event: ReactPointerEvent<HTMLButtonElement>, item: TouchDragItem): void {
    clickBlocked = false;
    if (!current.current.enabled || event.pointerType === "mouse" || !event.isPrimary || press) return;
    const button = event.currentTarget;
    // Otherwise the long press may start the browser's own drag, which a phone never drops on the page.
    button.draggable = false;
    press = { item, button, pointerId: event.pointerId, originX: event.clientX, originY: event.clientY, x: event.clientX, y: event.clientY,
      timer: window.setTimeout(lift, HOLD_MS), frame: 0, active: false, scroller: null };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  }

  function lift(): void {
    if (!press) return;
    press.active = true;
    press.scroller = scrollParent(press.button);
    try { navigator.vibrate?.(15); } catch { /* Vibration unavailable. */ }
    setGhost({ ...press.item, x: press.x, y: press.y });
    current.current.handlers.onOver(press.x, press.y);
    press.frame = requestAnimationFrame(autoScroll);
  }

  function move(event: PointerEvent): void {
    if (!press || event.pointerId !== press.pointerId) return;
    if (!press.active) {
      if (Math.hypot(event.clientX - press.originX, event.clientY - press.originY) > HOLD_TOLERANCE) finish(false);
      return;
    }
    press.x = event.clientX;
    press.y = event.clientY;
    const element = ghostRef.current;
    if (element) { element.style.left = `${press.x}px`; element.style.top = `${press.y}px`; }
    current.current.handlers.onOver(press.x, press.y);
  }

  function up(event: PointerEvent): void { if (press && event.pointerId === press.pointerId) finish(true); }
  function cancel(event: PointerEvent): void { if (press && event.pointerId === press.pointerId) finish(false); }

  function autoScroll(): void {
    if (!press?.active || !press.scroller) return;
    const scroller = press.scroller;
    const bounds = scroller === document.scrollingElement ? { top: 0, bottom: innerHeight } : scroller.getBoundingClientRect();
    const top = Math.max(bounds.top, 0) + EDGE;
    const bottom = Math.min(bounds.bottom, innerHeight) - EDGE;
    const step = press.y < top ? -scrollStep(top - press.y) : press.y > bottom ? scrollStep(press.y - bottom) : 0;
    if (step) {
      const before = scroller.scrollTop;
      scroller.scrollTop += step;
      // The rows moved under a finger that did not.
      if (scroller.scrollTop !== before) current.current.handlers.onOver(press.x, press.y);
    }
    press.frame = requestAnimationFrame(autoScroll);
  }

  function finish(drop: boolean): void {
    const ended = press;
    if (!ended) return;
    press = null;
    window.clearTimeout(ended.timer);
    cancelAnimationFrame(ended.frame);
    window.removeEventListener("pointermove", move);
    window.removeEventListener("pointerup", up);
    window.removeEventListener("pointercancel", cancel);
    ended.button.draggable = true;
    if (!ended.active) return;
    // The finger lifted on an entry: that is not a tap to open its details.
    clickBlocked = true;
    setGhost(null);
    current.current.handlers.onDrop(ended.item.id, drop ? { x: ended.x, y: ended.y } : null);
  }

  return {
    start,
    finish,
    lifted: (): boolean => press?.active === true,
    /** A long press is under way: the phone's own menu and drag would interrupt it. */
    pressing: (): boolean => press !== null,
    /** True once for the click that follows a drop. */
    consumeClick(): boolean { const blocked = clickBlocked; clickBlocked = false; return blocked; },
  };
}

function scrollStep(depth: number): number {
  return Math.ceil(Math.min(depth / EDGE, 1) * MAX_SCROLL_STEP);
}

function scrollParent(element: Element): Element | null {
  for (let node = element.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node);
    if ((overflowY === "auto" || overflowY === "scroll") && node.scrollHeight > node.clientHeight) return node;
  }
  return document.scrollingElement;
}
