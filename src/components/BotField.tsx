"use client";

import Image from "next/image";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { SpawnCloud } from "@/components/SpawnCloud";
import {
  clearPersistedBots,
  loadBots,
  removePersistedBot,
  replacePersistedBots,
  saveBots,
  upsertPersistedBot,
} from "@/lib/bot-persistence";
import { createBot } from "@/lib/create-bot";
import {
  createBody,
  stepPhysics,
  type ExclusionRect,
  type PhysicsBody,
} from "@/lib/physics";
import type { Bot, StreamEvent } from "@/lib/types";

const AVATAR_SIZE = 92;
const HIT_RADIUS = 48;
const LABEL_CLEARANCE = 28;
/** Header lockup box grows by this much on every side before physics treats it as solid. */
const LOCKUP_EXCLUSION_PAD = 24;
// Pad applies to the full lockup union (logo + Check-in title), remeasured each frame.

/** Cloud pops in, holds, then crossfades into the grok avatar. */
const CLOUD_IN_MS = 420;
const CLOUD_HOLD_MS = 320;
const REVEAL_MS = 520;
const INTRO_TOTAL_MS = CLOUD_IN_MS + CLOUD_HOLD_MS + REVEAL_MS;

type DemoSpawnContextValue = {
  spawnLocal: (name: string) => Bot | null;
};

const DemoSpawnContext = createContext<DemoSpawnContextValue | null>(null);

export function useDemoSpawn(): DemoSpawnContextValue {
  const value = useContext(DemoSpawnContext);
  if (!value) {
    throw new Error("useDemoSpawn must be used within BotField");
  }
  return value;
}

type Props = {
  initialBots?: Bot[];
  /**
   * Header brand lockup: logo image plus the adjacent Check-in title chrome.
   * Its layout box (not the logo image alone) is the exclusion zone.
   */
  lockupRef?: RefObject<HTMLElement | null>;
  /**
   * Client-only sandbox (e.g. `/demo`): no localStorage, no `/api/bots`, no SSE.
   * Spawns go through `DemoSpawnContext.spawnLocal` into React state + physics only.
   */
  ephemeral?: boolean;
  children?: ReactNode;
};

/**
 * Border box of the lockup plus every logo image and title line inside it.
 * A flex wrapper can be smaller than overflowing title ink; the union keeps
 * “Check-in” and “Live arrivals” inside the obstacle, not only the XA img.
 */
function readLockupExclusion(
  stage: DOMRect | undefined,
  lockup: HTMLElement | null | undefined,
): ExclusionRect | null {
  if (!stage || !lockup) return null;
  const nodes: Element[] = [lockup, ...lockup.querySelectorAll("img, p")];
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const node of nodes) {
    const box = node.getBoundingClientRect();
    if (box.width < 1 || box.height < 1) continue;
    left = Math.min(left, box.left);
    top = Math.min(top, box.top);
    right = Math.max(right, box.right);
    bottom = Math.max(bottom, box.bottom);
  }
  if (!Number.isFinite(left) || right - left < 1 || bottom - top < 1) return null;
  return {
    left: left - stage.left - LOCKUP_EXCLUSION_PAD,
    top: top - stage.top - LOCKUP_EXCLUSION_PAD,
    right: right - stage.left + LOCKUP_EXCLUSION_PAD,
    bottom: bottom - stage.top + LOCKUP_EXCLUSION_PAD,
  };
}

type HelloEvent = { type: "hello"; bots: Bot[] };
type StreamPayload = HelloEvent | StreamEvent;

function clamp01(n: number) {
  return Math.min(1, Math.max(0, n));
}

function easeOutBack(t: number) {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function easeOutCubic(t: number) {
  return 1 - Math.pow(1 - t, 3);
}

export function BotField({
  initialBots = [],
  lockupRef,
  ephemeral = false,
  children,
}: Props) {
  const stageRef = useRef<HTMLDivElement>(null);
  const bodiesRef = useRef<Map<string, PhysicsBody>>(new Map());
  const botsRef = useRef<Map<string, Bot>>(new Map());
  const rafRef = useRef<number | null>(null);
  const lastTsRef = useRef<number>(0);
  const [, setTick] = useState(0);

  const [bots, setBots] = useState<Bot[]>(initialBots);

  const botMap = useMemo(() => {
    const map = new Map<string, Bot>();
    for (const bot of bots) map.set(bot.id, bot);
    botsRef.current = map;
    return map;
  }, [bots]);

  useEffect(() => {
    for (const bot of initialBots) {
      botsRef.current.set(bot.id, bot);
    }
  }, [initialBots]);

  const ensureBody = (id: string, options?: { animate?: boolean }) => {
    if (bodiesRef.current.has(id)) return;
    const rect = stageRef.current?.getBoundingClientRect();
    const width = rect?.width ?? window.innerWidth;
    const height = rect?.height ?? window.innerHeight;
    const usableHeight = Math.max(HIT_RADIUS * 2, height - LABEL_CLEARANCE);
    const body = createBody(
      id,
      width,
      usableHeight,
      HIT_RADIUS,
      Array.from(bodiesRef.current.values()),
      readLockupExclusion(rect, lockupRef?.current),
    );
    // Hydrated bots skip the cloud intro.
    if (options?.animate === false) {
      body.bornAt = performance.now() - INTRO_TOTAL_MS - 100;
    }
    bodiesRef.current.set(id, body);
  };

  const applyBotList = (next: Bot[], options?: { animateNew?: boolean }) => {
    const animateNew = options?.animateNew ?? false;
    const prevIds = new Set(botsRef.current.keys());
    setBots(next);
    if (!ephemeral) saveBots(next);
    for (const bot of next) {
      const isNew = !prevIds.has(bot.id) && !bodiesRef.current.has(bot.id);
      ensureBody(bot.id, { animate: animateNew && isNew });
    }
    const alive = new Set(next.map((b) => b.id));
    for (const id of bodiesRef.current.keys()) {
      if (!alive.has(id)) bodiesRef.current.delete(id);
    }
  };

  const upsertBot = (bot: Bot, options?: { animateNew?: boolean }) => {
    if (!ephemeral) upsertPersistedBot(bot);
    setBots((prev) => {
      const exists = prev.some((b) => b.id === bot.id);
      const next = exists
        ? prev.map((b) => (b.id === bot.id ? bot : b))
        : [...prev, bot];
      if (!ephemeral) saveBots(next);
      return next;
    });
    if (!bodiesRef.current.has(bot.id)) {
      ensureBody(bot.id, { animate: options?.animateNew ?? true });
    }
  };

  const removeBot = (id: string) => {
    if (!ephemeral) removePersistedBot(id);
    setBots((prev) => {
      const next = prev.filter((b) => b.id !== id);
      if (!ephemeral) saveBots(next);
      return next;
    });
    bodiesRef.current.delete(id);
  };

  const spawnLocal = useCallback(
    (name: string): Bot | null => {
      const bot = createBot(name);
      if (!bot) return null;
      setBots((prev) => {
        if (prev.some((b) => b.id === bot.id)) return prev;
        return [...prev, bot];
      });
      ensureBody(bot.id, { animate: true });
      return bot;
    },
    // ensureBody closes over refs; stable for the field lifetime.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const demoSpawnValue = useMemo(() => ({ spawnLocal }), [spawnLocal]);

  // Restore from localStorage first so a stuck/refreshed browser keeps groks.
  useEffect(() => {
    if (ephemeral) return;
    const persisted = loadBots();
    if (persisted.length === 0) return;
    setBots(persisted);
    for (const bot of persisted) ensureBody(bot.id, { animate: false });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ephemeral]);

  useEffect(() => {
    if (ephemeral) return;

    let cancelled = false;
    let source: EventSource | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    // Bumped on every SSE mutation so an in-flight poll started earlier cannot
    // overwrite a fresher spawn/update/delete/reset when its response lands.
    let listEpoch = 0;

    // Server list is source of truth for membership and name/avatar fields so
    // admin delete/update (and cross-instance reconcile) stick across polls.
    const applyServerList = (incoming: Bot[], epoch: number) => {
      if (cancelled || epoch !== listEpoch) return;
      if (!ephemeral) replacePersistedBots(incoming);
      applyBotList(incoming, { animateNew: false });
    };

    const pullBots = () => {
      const epochAtStart = listEpoch;
      void fetch("/api/bots", { cache: "no-store" })
        .then((r) => r.json())
        .then((data: { bots?: Bot[] }) => {
          if (cancelled || !data.bots) return;
          applyServerList(data.bots, epochAtStart);
        })
        .catch(() => undefined);
    };

    const connect = () => {
      source = new EventSource("/api/bots/stream");

      source.onmessage = (message) => {
        if (cancelled) return;
        try {
          const data = JSON.parse(message.data) as StreamPayload;
          switch (data.type) {
            case "hello":
              listEpoch += 1;
              applyServerList(data.bots, listEpoch);
              break;
            case "spawn":
              listEpoch += 1;
              upsertBot(data.bot, { animateNew: true });
              break;
            case "update":
              listEpoch += 1;
              upsertBot(data.bot, { animateNew: false });
              break;
            case "delete":
              listEpoch += 1;
              removeBot(data.id);
              break;
            case "reset":
              listEpoch += 1;
              clearPersistedBots();
              setBots([]);
              bodiesRef.current.clear();
              break;
            default: {
              const _exhaustive: never = data;
              void _exhaustive;
              break;
            }
          }
        } catch {
          // ignore malformed frames
        }
      };

      source.onerror = () => {
        source?.close();
        if (cancelled) return;
        retryTimer = setTimeout(connect, 1500);
      };
    };

    pullBots();
    connect();
    // Poll Neon-backed list so a webhook on another instance still lands
    // even if this tab's SSE instance is slow to reconcile.
    pollTimer = setInterval(pullBots, 3000);

    return () => {
      cancelled = true;
      source?.close();
      if (retryTimer) clearTimeout(retryTimer);
      if (pollTimer) clearInterval(pollTimer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ephemeral]);

  useEffect(() => {
    const loop = (ts: number) => {
      const last = lastTsRef.current || ts;
      const dt = Math.min(0.05, (ts - last) / 1000);
      lastTsRef.current = ts;

      const rect = stageRef.current?.getBoundingClientRect();
      const width = rect?.width ?? window.innerWidth;
      const height = rect?.height ?? window.innerHeight;
      const usableHeight = Math.max(HIT_RADIUS * 2, height - LABEL_CLEARANCE);

      const bodies = Array.from(bodiesRef.current.values());
      const exclusion = readLockupExclusion(rect, lockupRef?.current);
      stepPhysics(bodies, width, usableHeight, dt, exclusion);

      setTick((n) => (n + 1) % 1_000_000);
      rafRef.current = requestAnimationFrame(loop);
    };

    rafRef.current = requestAnimationFrame(loop);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [lockupRef]);

  useEffect(() => {
    const onResize = () => {
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect) return;
      const usableHeight = Math.max(HIT_RADIUS * 2, rect.height - LABEL_CLEARANCE);
      const bodies = Array.from(bodiesRef.current.values());
      for (const body of bodies) {
        body.x = Math.min(Math.max(body.radius, body.x), rect.width - body.radius);
        body.y = Math.min(
          Math.max(body.radius, body.y),
          usableHeight - body.radius,
        );
      }
      // Re-measure the full lockup and bounce anyone the new box now covers.
      stepPhysics(
        bodies,
        rect.width,
        usableHeight,
        0,
        readLockupExclusion(rect, lockupRef?.current),
      );
    };
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [lockupRef]);

  const rendered = Array.from(botMap.values());

  return (
    <DemoSpawnContext.Provider value={demoSpawnValue}>
      <div ref={stageRef} className="absolute inset-0 overflow-hidden">
        {rendered.map((bot) => {
          const body = bodiesRef.current.get(bot.id);
          if (!body) return null;

          const age = performance.now() - body.bornAt;
          const cloudIn = easeOutBack(clamp01(age / CLOUD_IN_MS));
          const inHold = age > CLOUD_IN_MS;
          const holdAge = Math.max(0, age - CLOUD_IN_MS);
          const pulse =
            inHold && age < CLOUD_IN_MS + CLOUD_HOLD_MS
              ? Math.sin((holdAge / CLOUD_HOLD_MS) * Math.PI) * 0.35
              : 0;
          const revealT = easeOutCubic(
            clamp01((age - CLOUD_IN_MS - CLOUD_HOLD_MS * 0.35) / REVEAL_MS),
          );
          const cloudFade = clamp01(
            (age - CLOUD_IN_MS - CLOUD_HOLD_MS * 0.2) / (REVEAL_MS * 0.85),
          );
          const showCloud = age < INTRO_TOTAL_MS && cloudFade < 1;
          const grokScale = 0.55 + revealT * 0.45;
          const grokOpacity = revealT;
          const nameOpacity = clamp01((revealT - 0.35) / 0.65);

          return (
            <div
              key={bot.id}
              className="pointer-events-none absolute"
              style={{
                left: body.x,
                top: body.y,
                width: AVATAR_SIZE,
                height: AVATAR_SIZE,
                transform: "translate(-50%, -50%)",
                willChange: "transform, left, top",
              }}
            >
              {showCloud && (
                <SpawnCloud appear={cloudIn} fadeOut={cloudFade} pulse={pulse} />
              )}

              <div
                className="absolute inset-0"
                style={{
                  transform: `scale(${grokScale})`,
                  opacity: grokOpacity,
                }}
              >
                <Image
                  src={bot.avatar}
                  alt=""
                  width={AVATAR_SIZE}
                  height={AVATAR_SIZE}
                  className="h-full w-full object-contain drop-shadow-[0_10px_24px_rgba(0,0,0,0.35)]"
                  priority={false}
                  unoptimized
                />
              </div>

              <span
                className="absolute left-1/2 top-[calc(100%+2px)] w-[120px] -translate-x-1/2 truncate text-center text-[13px] font-medium tracking-wide text-white/90 [text-shadow:0_1px_8px_rgba(0,0,0,0.85)]"
                style={{ opacity: nameOpacity }}
              >
                {bot.name}
              </span>
            </div>
          );
        })}
      </div>
      {children}
    </DemoSpawnContext.Provider>
  );
}
