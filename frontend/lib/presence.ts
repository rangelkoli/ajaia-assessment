import { useCallback, useEffect, useRef, useState } from "react";
import type { WebsocketProvider } from "y-websocket";
import type { Account } from "@/lib/api";

type Awareness = WebsocketProvider["awareness"];
export type Viewer = Pick<Account, "id" | "name" | "color">;

const EDITING_TTL_MS = 4000;
const ANNOUNCE_INTERVAL_MS = 2000;

function parseViewer(state: Record<string, unknown>): Viewer | null {
  const user = state.user;
  if (
    user && typeof user === "object" &&
    "id" in user && typeof user.id === "number" &&
    "name" in user && typeof user.name === "string" &&
    "color" in user && typeof user.color === "string"
  ) {
    return { id: user.id, name: user.name, color: user.color };
  }
  return null;
}

export function usePresence(
  awareness: Awareness | null,
  selfId: number,
): { viewers: Viewer[]; editing: ReadonlySet<number>; announceEditing: () => void } {
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [editing, setEditing] = useState<ReadonlySet<number>>(() => new Set());
  const announced = useRef({ count: 0, at: 0 });

  useEffect(() => {
    if (!awareness) return;
    const timers = new Map<number, ReturnType<typeof setTimeout>>();
    let editingByClient = new Map<number, unknown>();
    let present: Viewer[] = [];
    let published = "";

    // Remote cursor moves fire "change" too; publishing only real changes keeps them from re-rendering the page.
    const publish = () => {
      const signature = JSON.stringify([present, [...timers.keys()]]);
      if (signature === published) return;
      published = signature;
      setViewers(present);
      setEditing(new Set(timers.keys()));
    };
    const markEditing = (userId: number) => {
      clearTimeout(timers.get(userId));
      timers.set(
        userId,
        setTimeout(() => {
          timers.delete(userId);
          publish();
        }, EDITING_TTL_MS),
      );
    };

    const onChange = () => {
      const byUser = new Map<number, Viewer>();
      const seen = new Map<number, unknown>();
      for (const [clientId, state] of awareness.getStates()) {
        const viewer = parseViewer(state);
        if (!viewer || viewer.id === selfId) continue;
        if (!byUser.has(viewer.id)) byUser.set(viewer.id, viewer);
        seen.set(clientId, state.editing);
        if (editingByClient.has(clientId) && editingByClient.get(clientId) !== state.editing) markEditing(viewer.id);
      }
      editingByClient = seen;
      for (const [userId, timer] of timers) {
        if (byUser.has(userId)) continue;
        clearTimeout(timer);
        timers.delete(userId);
      }
      present = [...byUser.values()];
      publish();
    };

    onChange();
    awareness.on("change", onChange);
    return () => {
      awareness.off("change", onChange);
      for (const timer of timers.values()) clearTimeout(timer);
      setViewers([]);
      setEditing(new Set());
    };
  }, [awareness, selfId]);

  const announceEditing = useCallback(() => {
    const now = Date.now();
    if (!awareness || now - announced.current.at < ANNOUNCE_INTERVAL_MS) return;
    announced.current = { count: announced.current.count + 1, at: now };
    awareness.setLocalStateField("editing", announced.current.count);
  }, [awareness]);

  return { viewers, editing, announceEditing };
}
