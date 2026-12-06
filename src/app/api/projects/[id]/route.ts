import { NextResponse } from "next/server";
import { parseProjectInput } from "@/lib/project-input";
import {
  deleteProject,
  ProjectStoreError,
  updateProject,
} from "@/lib/project-store";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

export async function PATCH(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json({ error: "Project id is required" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const parsed = parseProjectInput(body);
  if (!parsed.ok) {
    return NextResponse.json({ error: parsed.error }, { status: 400 });
  }

  try {
    const project = await updateProject(id, parsed.value);
    if (!project) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }
    return NextResponse.json({ project });
  } catch (error) {
    return storeError(error);
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json({ error: "Project id is required" }, { status: 400 });
  }

  try {
    const deleted = await deleteProject(id);
    if (!deleted) {
      return NextResponse.json({ error: "Project not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    return storeError(error);
  }
}

function storeError(error: unknown) {
  if (error instanceof ProjectStoreError) {
    return NextResponse.json({ error: error.message }, { status: error.status });
  }
  console.error("Project request failed");
  return NextResponse.json(
    { error: "Project store request failed" },
    { status: 500 },
  );
}
