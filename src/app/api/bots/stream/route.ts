import {
  listBots,
  reconcileFromDatabase,
  subscribe,
  type KnownBotSnapshot,
} from "@/lib/bot-store";
import { isDatabaseConfigured } from "@/lib/db";
import type { StreamEvent } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** How often an open SSE connection re-reads Neon for cross-instance changes. */
const RECONCILE_MS = 2000;

function snapshotFromBots(
  bots: { id: string; name: string; avatar: string }[],
): KnownBotSnapshot {
  const known: KnownBotSnapshot = new Map();
  for (const bot of bots) {
    known.set(bot.id, { name: bot.name, avatar: bot.avatar });
  }
  return known;
}

export async function GET() {
  const encoder = new TextEncoder();
  let unsubscribe: (() => void) | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let reconcileTimer: ReturnType<typeof setInterval> | undefined;
  let known: KnownBotSnapshot = new Map();
  let closed = false;

  const cleanup = () => {
    if (closed) return;
    closed = true;
    unsubscribe?.();
    if (heartbeat) clearInterval(heartbeat);
    if (reconcileTimer) clearInterval(reconcileTimer);
  };

  const stream = new ReadableStream({
    start(controller) {
      const send = (
        event:
          | StreamEvent
          | { type: "hello"; bots: Awaited<ReturnType<typeof listBots>> },
      ) => {
        if (closed) return;
        try {
          controller.enqueue(
            encoder.encode(`data: ${JSON.stringify(event)}\n\n`),
          );
        } catch {
          cleanup();
        }
      };

      void listBots()
        .then((bots) => {
          if (closed) return;
          known = snapshotFromBots(bots);
          send({ type: "hello", bots });
        })
        .catch(() => {
          if (closed) return;
          known = new Map();
          send({ type: "hello", bots: [] });
        });

      unsubscribe = subscribe((event) => {
        switch (event.type) {
          case "spawn":
          case "update":
            known.set(event.bot.id, {
              name: event.bot.name,
              avatar: event.bot.avatar,
            });
            break;
          case "delete":
            known.delete(event.id);
            break;
          case "reset":
            known = new Map();
            break;
          default: {
            const _exhaustive: never = event;
            void _exhaustive;
            break;
          }
        }
        send(event);
      });

      heartbeat = setInterval(() => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          cleanup();
        }
      }, 15000);

      if (isDatabaseConfigured()) {
        reconcileTimer = setInterval(() => {
          void reconcileFromDatabase(known).then((result) => {
            if (closed) return;
            known = result.known;
            for (const event of result.events) {
              send(event);
            }
          });
        }, RECONCILE_MS);
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
