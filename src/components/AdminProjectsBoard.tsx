"use client";

import { useEffect, useRef, useState } from "react";
import type { Project } from "@/lib/types";

type ProjectListResponse = { projects?: Project[]; error?: string };
type ProjectResponse = { project?: Project; error?: string };

async function readApiError(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { error?: unknown };
    if (typeof data.error === "string" && data.error.trim()) return data.error;
  } catch {
    // Non-JSON bodies fall through to the fallback copy.
  }
  return fallback;
}

function formatRegisteredAt(createdAt: string): string {
  const date = new Date(createdAt);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function sameProjectFields(a: Project, b: Project): boolean {
  return (
    a.projectName === b.projectName &&
    (a.participant ?? "") === (b.participant ?? "") &&
    (a.githubUrl ?? "") === (b.githubUrl ?? "") &&
    (a.webUrl ?? "") === (b.webUrl ?? "")
  );
}

export function AdminProjectsBoard({ active }: { active: boolean }) {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  // Only Cancel / Confirm (removeAll) clear this — never the active-tab refetch.
  const [confirmRemoveAll, setConfirmRemoveAll] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editProjectName, setEditProjectName] = useState("");
  const [editParticipant, setEditParticipant] = useState("");
  const [editGithubUrl, setEditGithubUrl] = useState("");
  const [editWebUrl, setEditWebUrl] = useState("");
  const [savingId, setSavingId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [reloading, setReloading] = useState(false);
  const mutationEpoch = useRef(0);
  const busyRef = useRef(false);

  const busy = resetting || savingId !== null || deletingId !== null;
  busyRef.current = busy;

  async function applyProjectsFetch(isStale: () => boolean): Promise<void> {
    try {
      const response = await fetch("/api/projects", { cache: "no-store" });
      const data = (await response.json()) as ProjectListResponse;
      if (isStale()) return;
      if (!response.ok) {
        // Keep the last good list; stay null only before the first success.
        setLoadError(data.error ?? "Couldn't load projects");
        return;
      }
      setProjects(data.projects ?? []);
      setLoadError(null);
    } catch {
      if (isStale()) return;
      setLoadError("Couldn't load projects");
    }
  }

  useEffect(() => {
    if (!active || busy) return;

    let cancelled = false;
    const epochAtStart = mutationEpoch.current;

    void applyProjectsFetch(
      () =>
        cancelled ||
        busyRef.current ||
        mutationEpoch.current !== epochAtStart,
    );

    return () => {
      cancelled = true;
    };
  }, [active, busy]);

  async function refreshList() {
    const response = await fetch("/api/projects", { cache: "no-store" });
    const data = (await response.json()) as ProjectListResponse;
    if (!response.ok) {
      throw new Error(data.error ?? "Couldn't load projects");
    }
    setProjects(data.projects ?? []);
    setLoadError(null);
  }

  async function retryLoad() {
    if (busy || reloading) return;
    const epochAtStart = mutationEpoch.current;
    setReloading(true);
    try {
      await applyProjectsFetch(
        () => busyRef.current || mutationEpoch.current !== epochAtStart,
      );
    } finally {
      setReloading(false);
    }
  }

  function beginMutation() {
    mutationEpoch.current += 1;
  }

  function startEdit(project: Project) {
    setMutationError(null);
    setEditingId(project.id);
    setEditProjectName(project.projectName);
    setEditParticipant(project.participant ?? "");
    setEditGithubUrl(project.githubUrl ?? "");
    setEditWebUrl(project.webUrl ?? "");
  }

  function cancelEdit() {
    setEditingId(null);
    setEditProjectName("");
    setEditParticipant("");
    setEditGithubUrl("");
    setEditWebUrl("");
  }

  async function saveEdit(project: Project) {
    const projectName = editProjectName.replace(/\s+/g, " ").trim();
    if (!projectName) {
      setMutationError("Project name is required");
      return;
    }

    const next: Project = {
      ...project,
      projectName,
    };
    const participant = editParticipant.replace(/\s+/g, " ").trim();
    const githubUrl = editGithubUrl.trim();
    const webUrl = editWebUrl.trim();
    if (participant) next.participant = participant;
    else delete next.participant;
    if (githubUrl) next.githubUrl = githubUrl;
    else delete next.githubUrl;
    if (webUrl) next.webUrl = webUrl;
    else delete next.webUrl;

    if (sameProjectFields(project, next)) {
      cancelEdit();
      return;
    }

    beginMutation();
    setSavingId(project.id);
    setMutationError(null);
    setProjects((prev) =>
      (prev ?? []).map((item) => (item.id === project.id ? next : item)),
    );

    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            projectName: next.projectName,
            participant: participant || undefined,
            githubUrl: githubUrl || undefined,
            webUrl: webUrl || undefined,
          }),
        },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response, "Couldn't update project"));
      }
      const data = (await response.json()) as ProjectResponse;
      if (data.project) {
        setProjects((prev) =>
          (prev ?? []).map((item) =>
            item.id === project.id ? data.project! : item,
          ),
        );
      }
      cancelEdit();
    } catch (err) {
      setMutationError(
        err instanceof Error ? err.message : "Couldn't update project",
      );
      try {
        await refreshList();
      } catch (refreshErr) {
        setLoadError(
          refreshErr instanceof Error
            ? refreshErr.message
            : "Couldn't load projects",
        );
      }
    } finally {
      setSavingId(null);
    }
  }

  async function deleteOne(project: Project) {
    beginMutation();
    setDeletingId(project.id);
    setMutationError(null);
    if (editingId === project.id) cancelEdit();
    setProjects((prev) => (prev ?? []).filter((item) => item.id !== project.id));

    try {
      const response = await fetch(
        `/api/projects/${encodeURIComponent(project.id)}`,
        { method: "DELETE" },
      );
      if (!response.ok) {
        throw new Error(await readApiError(response, "Couldn't delete project"));
      }
    } catch (err) {
      setMutationError(
        err instanceof Error ? err.message : "Couldn't delete project",
      );
      try {
        await refreshList();
      } catch (refreshErr) {
        setLoadError(
          refreshErr instanceof Error
            ? refreshErr.message
            : "Couldn't load projects",
        );
      }
    } finally {
      setDeletingId(null);
    }
  }

  async function removeAll() {
    beginMutation();
    setResetting(true);
    setMutationError(null);
    setConfirmRemoveAll(false);
    setEditingId(null);
    try {
      const response = await fetch("/api/projects", { method: "DELETE" });
      if (!response.ok) {
        throw new Error(
          await readApiError(response, "Couldn't clear project registrations"),
        );
      }
      setProjects([]);
      setLoadError(null);
    } catch (err) {
      setMutationError(
        err instanceof Error
          ? err.message
          : "Couldn't clear project registrations",
      );
      try {
        await refreshList();
      } catch (refreshErr) {
        setLoadError(
          refreshErr instanceof Error
            ? refreshErr.message
            : "Couldn't load projects",
        );
      }
    } finally {
      setResetting(false);
    }
  }
  const canRemoveAll = projects !== null && projects.length > 0;

  return (
    <section className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <h1 className="font-[family-name:var(--font-display)] text-2xl font-semibold tracking-tight">
          Projects
        </h1>
        {confirmRemoveAll ? (
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm text-zinc-600">
              Remove all project registrations?
            </p>
            <button
              type="button"
              onClick={() => void removeAll()}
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
              setMutationError(null);
              setConfirmRemoveAll(true);
            }}
            disabled={busy || !canRemoveAll}
            className="rounded-lg bg-zinc-900 px-4 py-2 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-60"
          >
            Remove all
          </button>
        )}
      </header>

      {mutationError ? (
        <p role="alert" className="text-sm text-red-700">
          {mutationError}
        </p>
      ) : null}
      {loadError ? (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 text-sm text-red-700"
        >
          <p>{loadError}</p>
          <button
            type="button"
            onClick={() => void retryLoad()}
            disabled={busy || reloading}
            className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:opacity-60"
          >
            {reloading ? "Retrying…" : "Retry"}
          </button>
        </div>
      ) : null}

      {projects === null && !loadError ? (
        <p className="text-sm text-zinc-500">Loading projects…</p>
      ) : projects === null && loadError ? null : projects !== null &&
        projects.length === 0 ? (
        <p>No projects yet</p>
      ) : projects !== null ? (
        <table className="w-full border-collapse text-left text-sm">
          <thead>
            <tr className="border-b border-zinc-300 text-zinc-500">
              <th scope="col" className="py-2 pr-4 font-medium">
                Project
              </th>
              <th scope="col" className="hidden py-2 pr-4 font-medium sm:table-cell">
                Registered at
              </th>
              <th scope="col" className="py-2 font-medium">
                Actions
              </th>
            </tr>
          </thead>
          <tbody>
            {projects.map((project) => {
              const isEditing = editingId === project.id;
              const rowBusy =
                savingId === project.id ||
                deletingId === project.id ||
                resetting;

              return (
                <tr
                  key={project.id}
                  className="border-b border-zinc-200 align-top"
                >
                  <td className="py-3 pr-4">
                    {isEditing ? (
                      <div className="flex flex-col gap-3">
                        <label className="flex flex-col gap-1">
                          <span className="text-xs font-medium text-zinc-500">
                            Project name
                          </span>
                          <input
                            type="text"
                            value={editProjectName}
                            onChange={(event) =>
                              setEditProjectName(event.target.value)
                            }
                            disabled={rowBusy}
                            className="w-full max-w-md rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200"
                            autoComplete="off"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-xs font-medium text-zinc-500">
                            Participant
                          </span>
                          <input
                            type="text"
                            value={editParticipant}
                            onChange={(event) =>
                              setEditParticipant(event.target.value)
                            }
                            disabled={rowBusy}
                            className="w-full max-w-md rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200"
                            autoComplete="off"
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-xs font-medium text-zinc-500">
                            GitHub link
                          </span>
                          <input
                            type="text"
                            value={editGithubUrl}
                            onChange={(event) =>
                              setEditGithubUrl(event.target.value)
                            }
                            disabled={rowBusy}
                            className="w-full max-w-md rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </label>
                        <label className="flex flex-col gap-1">
                          <span className="text-xs font-medium text-zinc-500">
                            Web page
                          </span>
                          <input
                            type="text"
                            value={editWebUrl}
                            onChange={(event) =>
                              setEditWebUrl(event.target.value)
                            }
                            disabled={rowBusy}
                            className="w-full max-w-md rounded-lg border border-zinc-300 bg-white px-3 py-2 text-sm outline-none focus:border-zinc-500 focus:ring-2 focus:ring-zinc-200"
                            autoComplete="off"
                            spellCheck={false}
                          />
                        </label>
                      </div>
                    ) : (
                      <div className="flex min-w-0 flex-col gap-1">
                        <span className="break-words font-medium">
                          {project.projectName}
                        </span>
                        {project.participant ? (
                          <span className="break-words text-zinc-600">
                            {project.participant}
                          </span>
                        ) : null}
                        {project.githubUrl ? (
                          <span className="break-all text-xs text-zinc-500">
                            {project.githubUrl}
                          </span>
                        ) : null}
                        {project.webUrl ? (
                          <span className="break-all text-xs text-zinc-500">
                            {project.webUrl}
                          </span>
                        ) : null}
                      </div>
                    )}
                  </td>
                  <td className="hidden py-3 pr-4 tabular-nums sm:table-cell">
                    {formatRegisteredAt(project.createdAt)}
                  </td>
                  <td className="py-3">
                    {isEditing ? (
                      <div className="flex flex-wrap gap-2">
                        <button
                          type="button"
                          onClick={() => void saveEdit(project)}
                          disabled={rowBusy}
                          className="rounded-lg bg-zinc-900 px-3 py-1.5 text-sm font-semibold text-white transition hover:bg-zinc-800 disabled:opacity-60"
                        >
                          {savingId === project.id ? "Saving…" : "Save"}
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
                          onClick={() => startEdit(project)}
                          disabled={busy}
                          className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-sm font-medium text-zinc-800 transition hover:bg-zinc-50 disabled:opacity-60"
                        >
                          Edit
                        </button>
                        <button
                          type="button"
                          onClick={() => void deleteOne(project)}
                          disabled={busy}
                          className="rounded-lg border border-red-200 bg-white px-3 py-1.5 text-sm font-medium text-red-700 transition hover:bg-red-50 disabled:opacity-60"
                        >
                          {deletingId === project.id ? "Deleting…" : "Delete"}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : null}
    </section>
  );
}
