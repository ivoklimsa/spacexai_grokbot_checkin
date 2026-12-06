"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { AdminProjectsBoard } from "@/components/AdminProjectsBoard";
import { AVATARS } from "@/lib/avatars";
import type { Bot, StreamEvent } from "@/lib/types";

type HelloEvent = { type: "hello"; bots: Bot[] };
type StreamPayload = HelloEvent | StreamEvent;
type AdminTab = "checkins" | "projects";

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error.trim()) return data.error;
  } catch {
    // Non-JSON bodies fall through to the fallback copy.
  }
  return fallback;
}

function formatRegisteredAt(createdAt: number): string {
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(createdAt);
}

/**
 * Admin check-in list: server is the only source of truth.
 * Full-list GETs use a monotonic request sequence (last-request-wins).
 * SSE may patch the UI for snappiness but never invalidates an in-flight GET.
 */
export function AdminBoard() {
  const [tab, setTab] = useState<AdminTab>("checkins");
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [resetting, setResetting] = useState(false);
  const [confirmRemoveAll, setConfirmRemoveAll] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editAvatar, setEditAvatar] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const requestSeq = useRef(0);

  const refresh = useCallback(async () => {
    const seq = ++requestSeq.current;
    try {
      const response = await fetch("/api/bots", { cache: "no-store" });
      const data = (await response.json()) as { bots?: Bot[]; error?: string };
      if (seq !== requestSeq.current) return;
      if (!response.ok) {
        setError(data.error ?? "Couldn't load check-ins");
        setBots((prev) => prev ?? []);
        return;
      }
      setBots(data.bots ?? []);
    } catch {
      if (seq !== requestSeq.current) return;
      setError("Couldn't load check-ins");
      setBots((prev) => prev ?? []);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    // Defer so the effect only subscribes; the GET applies via the callback.
    const boot = window.setTimeout(() => {
      if (!cancelled) void refresh();
    }, 0);

    const source = new EventSource("/api/bots/stream");

    source.onmessage = (message) => {
      if (cancelled) return;
      try {
        const data = JSON.parse(message.data) as StreamPayload;
        switch (data.type) {
          case "hello":
            // Full snapshot from the stream — still kick a sequenced GET so a
            // concurrent mutation's refresh cannot be starved by this frame.
            setBots(data.bots);
            void refresh();
            break;
          case "spawn":
            setBots((prev) => {
              if (prev === null) return prev;
              if (prev.some((b) => b.id === data.bot.id)) {
                return prev.map((b) => (b.id === data.bot.id ? data.bot : b));
              }
              return [...prev, data.bot].sort((a, b) => a.createdAt - b.createdAt);
            });
            void refresh();
            break;
          case "update":
            setBots((prev) => {
              if (prev === null) return prev;
              if (!prev.some((b) => b.id === data.bot.id)) {
                return [...prev, data.bot].sort((a, b) => a.createdAt - b.createdAt);
              }
              return prev.map((b) => (b.id === data.bot.id ? data.bot : b));
            });
            void refresh();
            break;
          case "delete":
            setBots((prev) =>
              prev === null ? prev : prev.filter((b) => b.id !== data.id),
            );
            setEditingId((current) => (current === data.id ? null : current));
            void refresh();
            break;
          case "reset":
            setBots([]);
            setEditingId(null);
            setConfirmRemoveAll(false);
            void refresh();
            break;
          default: {
            const _exhaustive: never = data;
            void _exhaustive;
            break;
          }
        }
      } catch {
        // Ignore malformed frames.
      }
    };

    return () => {
      cancelled = true;
      window.clearTimeout(boot);
      source.close();
    };
  }, [refresh]);

  function startEdit(bot: Bot) {
    setError(null);
    setEditingId(bot.id);
    setEditName(bot.name);
    setEditAvatar(bot.avatar);
  }

  function cancelEdit() {
    setEditingId(null);
    setEditName("");
    setEditAvatar("");
  }

  async function saveEdit(bot: Bot) {
    const name = editName.trim();
    if (!name) {
      setError("Name is required");
      return;
    }

    const nextName = name;
    const nextAvatar = editAvatar || bot.avatar;
    if (nextName === bot.name && nextAvatar === bot.avatar) {
      cancelEdit();
      return;
    }

    setSavingId(bot.id);
    setError(null);

    try {
      const response = await fetch(`/api/bots/${encodeURIComponent(bot.id)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: nextName, avatar: nextAvatar }),
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "Couldn't update check-in"));
      }
      cancelEdit();
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't update check-in");
      await refresh();
    } finally {
      setSavingId(null);
    }
  }

  async function deleteOne(bot: Bot) {
    setDeletingId(bot.id);
    setError(null);
    if (editingId === bot.id) cancelEdit();

    try {
      const response = await fetch(`/api/bots/${encodeURIComponent(bot.id)}`, {
        method: "DELETE",
      });
      if (!response.ok) {
        throw new Error(await readApiError(response, "Couldn't delete check-in"));
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't delete check-in");
      await refresh();
    } finally {
      setDeletingId(null);
    }
  }

  async function resetField() {
    setResetting(true);
    setError(null);
    setConfirmRemoveAll(false);
    setEditingId(null);
    try {
      // Projects have their own Remove all on the Projects tab.
      const botsResponse = await fetch("/api/bots", { method: "DELETE" });
      if (!botsResponse.ok) {
        throw new Error(
          await readApiError(botsResponse, "Check-in reset failed"),
        );
      }
      await refresh();
    } catch (err) {
      const detail = err instanceof Error ? err.message : "Reset failed";
      setError(`${detail}. Check-ins were not reset.`);
      await refresh();
    } finally {
      setResetting(false);
    }
  }

  const busy = resetting || savingId !== null || deletingId !== null;

  return (
    <div className="flex flex-col gap-6">
      <div
        role="tablist"
        aria-label="Admin sections"
        className="flex flex-wrap gap-2 border-b border-zinc-300 pb-3"
      >
        <button
          type="button"
          id="admin-tab-checkins"
          role="tab"
          aria-selected={tab === "checkins"}
          onClick={() => setTab("checkins")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            tab === "checkins"
              ? "bg-zinc-900 text-white"
              : "border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50"
          }`}
        >
          Check-ins
        </button>
        <button
          type="button"
          id="admin-tab-projects"
          role="tab"
          aria-selected={tab === "projects"}
          onClick={() => setTab("projects")}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium transition ${
            tab === "projects"
              ? "bg-zinc-900 text-white"
              : "border border-zinc-300 bg-white text-zinc-800 hover:bg-zinc-50"
          }`}
        >
          Projects
        </button>
      </div>

      {/* Keep mounted so in-flight save/delete/remove-all cannot race a remount GET.
          active triggers a refetch when the tab is selected (and after mutations settle). */}
      <div
        role="tabpanel"
        aria-labelledby="admin-tab-projects"
        hidden={tab !== "projects"}
      >
        <AdminProjectsBoard active={tab === "projects"} />
      </div>

      {tab === "checkins" ? (
        <section
          className="flex flex-col gap-6"
          role="tabpanel"
          aria-labelledby="admin-tab-checkins"
        >
          <header className="flex flex-wrap items-center justify-between gap-4">
            <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold tracking-tight">
              Check-ins
            </h1>
            {confirmRemoveAll ? (
              <div className="flex flex-wrap items-center gap-2">
                <p className="text-sm text-zinc-600">Remove all check-ins?</p>
                <button
                  type="button"
                  onClick={() => void resetField()}
                  disabled={busy}
                  className="rounded-lg bg-red-700 px-4 py-2 text-sm font-semibold text-white transition hover:bg-red-600 disabled:opacity-60"
                >
                  {resetting ? "Removing…" : "Confirm remove all"}
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmRemoveAll(false)}
                  disabled={resetting}
                  className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setError(null);
                  setConfirmRemoveAll(true);
                }}
                disabled={busy || bots === null || bots.length === 0}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-60"
              >
                Remove all
              </button>
            )}
          </header>

          {error ? (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          ) : null}

          {bots === null ? (
            <p className="text-sm text-zinc-500">Loading check-ins…</p>
          ) : bots.length === 0 ? (
            <p>No check-ins yet</p>
          ) : (
            <table className="w-full border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-zinc-300 text-zinc-500">
                  <th scope="col" className="py-2 pr-4 font-medium">
                    Name
                  </th>
                  <th
                    scope="col"
                    className="hidden py-2 pr-4 font-medium sm:table-cell"
                  >
                    Registered at
                  </th>
                  <th scope="col" className="py-2 font-medium">
                    Actions
                  </th>
                </tr>
              </thead>
              <tbody>
                {bots.map((bot) => {
                  const isEditing = editingId === bot.id;
                  const rowBusy =
                    savingId === bot.id || deletingId === bot.id || resetting;

                  return (
                    <tr
                      key={bot.id}
                      className="border-b border-zinc-200 align-top"
                    >
                      <td className="py-3 pr-4">
                        {isEditing ? (
                          <div className="flex flex-col gap-3">
                            <label className="flex flex-col gap-1">
                              <span className="text-xs font-medium text-zinc-500">
                                Name
                              </span>
                              <input
                                type="text"
                                value={editName}
                                onChange={(event) =>
                                  setEditName(event.target.value)
                                }
                                disabled={rowBusy}
                                className="w-full max-w-xs rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200"
                                autoComplete="off"
                              />
                            </label>
                            <fieldset
                              disabled={rowBusy}
                              className="flex flex-col gap-1.5"
                            >
                              <legend className="text-xs font-medium text-zinc-500">
                                Avatar
                              </legend>
                              <div className="flex flex-wrap gap-2">
                                {AVATARS.map((avatar) => {
                                  const selected = editAvatar === avatar;
                                  return (
                                    <button
                                      key={avatar}
                                      type="button"
                                      onClick={() => setEditAvatar(avatar)}
                                      aria-pressed={selected}
                                      className={`rounded-lg border p-1 transition ${
                                        selected
                                          ? "border-zinc-900 ring-2 ring-zinc-300"
                                          : "border-zinc-200 hover:border-zinc-400"
                                      }`}
                                    >
                                      {/* eslint-disable-next-line @next/next/no-img-element */}
                                      <img
                                        src={avatar}
                                        alt=""
                                        width={40}
                                        height={40}
                                        className="h-10 w-10 object-contain"
                                      />
                                    </button>
                                  );
                                })}
                              </div>
                            </fieldset>
                          </div>
                        ) : (
                          <div className="flex items-center gap-3">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={bot.avatar}
                              alt=""
                              width={36}
                              height={36}
                              className="h-9 w-9 shrink-0 object-contain"
                            />
                            <span>{bot.name}</span>
                          </div>
                        )}
                      </td>
                      <td className="hidden py-3 pr-4 tabular-nums sm:table-cell">
                        {formatRegisteredAt(bot.createdAt)}
                      </td>
                      <td className="py-3">
                        {isEditing ? (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => void saveEdit(bot)}
                              disabled={rowBusy}
                              className="rounded-lg bg-zinc-900 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-60"
                            >
                              {savingId === bot.id ? "Saving…" : "Save"}
                            </button>
                            <button
                              type="button"
                              onClick={cancelEdit}
                              disabled={rowBusy}
                              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            <button
                              type="button"
                              onClick={() => startEdit(bot)}
                              disabled={busy}
                              className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={() => void deleteOne(bot)}
                              disabled={busy}
                              className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:opacity-60"
                            >
                              {deletingId === bot.id ? "Deleting…" : "Delete"}
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </section>
      ) : null}
    </div>
  );
}
