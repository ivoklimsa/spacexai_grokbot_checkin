import { AVATARS } from "@/lib/avatars";
import { deleteBot, updateBot } from "@/lib/bot-store";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type RouteContext = { params: Promise<{ id: string }> };

const AVATAR_SET = new Set<string>(AVATARS);

export async function PATCH(request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json({ error: "Bot id is required" }, { status: 400 });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  if (typeof body !== "object" || body === null) {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const record = body as { name?: unknown; avatar?: unknown };
  const patch: { name?: string; avatar?: string } = {};

  if ("name" in record) {
    if (typeof record.name !== "string") {
      return NextResponse.json({ error: "Name must be a string" }, { status: 400 });
    }
    const name = record.name.trim();
    if (!name) {
      return NextResponse.json({ error: "Name is required" }, { status: 400 });
    }
    patch.name = name;
  }
  if ("avatar" in record) {
    if (typeof record.avatar !== "string") {
      return NextResponse.json(
        { error: "Avatar must be a string" },
        { status: 400 },
      );
    }
    if (!AVATAR_SET.has(record.avatar)) {
      return NextResponse.json({ error: "Invalid avatar" }, { status: 400 });
    }
    patch.avatar = record.avatar;
  }

  if (patch.name === undefined && patch.avatar === undefined) {
    return NextResponse.json(
      { error: "Provide name and/or avatar" },
      { status: 400 },
    );
  }

  try {
    const bot = await updateBot(id, patch);
    if (!bot) {
      return NextResponse.json({ error: "Check-in not found" }, { status: 404 });
    }
    return NextResponse.json({ bot });
  } catch {
    return NextResponse.json({ error: "Check-in update failed" }, { status: 502 });
  }
}

export async function DELETE(_request: Request, context: RouteContext) {
  const { id } = await context.params;
  if (!id?.trim()) {
    return NextResponse.json({ error: "Bot id is required" }, { status: 400 });
  }

  try {
    const deleted = await deleteBot(id);
    if (!deleted) {
      return NextResponse.json({ error: "Check-in not found" }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Check-in delete failed" }, { status: 502 });
  }
}
