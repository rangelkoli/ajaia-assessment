import { useCallback, useEffect, useRef, useState } from "react";
import { getToken, parseAccount, type Account } from "@/lib/api";

const WS_URL = (process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000/ws").replace(/\/$/, "");
const EDITING_TTL_MS = 4000;
const ANNOUNCE_INTERVAL_MS = 2000;
const MAX_BACKOFF_MS = 15000;
// Signed out or no access: reconnecting can't change the answer.
const FINAL_CLOSE_CODES = new Set([4401, 4403]);

type ServerMessage = { type: "presence"; viewers: Account[] } | { type: "editing"; userId: number };

function parseMessage(data: unknown): ServerMessage | null {
  if (typeof data !== "string") return null;
  let payload: unknown;
  try {
    payload = JSON.parse(data);
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object" || !("type" in payload)) return null;
  if (payload.type === "presence" && "viewers" in payload && Array.isArray(payload.viewers)) {
    try {
      return { type: "presence", viewers: payload.viewers.map(parseAccount) };
    } catch {
      return null;
    }
  }
  if (payload.type === "editing" && "user_id" in payload && typeof payload.user_id === "number") {
    return { type: "editing", userId: payload.user_id };
  }
  return null;
}

export function usePresence(
  documentId: number,
  selfId: number,
): { viewers: Account[]; editing: ReadonlySet<number>; announceEditing: () => void } {
  const [viewers, setViewers] = useState<Account[]>([]);
  const [editing, setEditing] = useState<ReadonlySet<number>>(() => new Set());
  const socketRef = useRef<WebSocket | null>(null);
  const lastAnnounce = useRef(0);

  useEffect(() => {
    const editingTimers = new Map<number, ReturnType<typeof setTimeout>>();
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let attempt = 0;
    let stopped = false;

    const publishEditing = () => setEditing(new Set(editingTimers.keys()));
    const stopEditing = (userId: number) => {
      clearTimeout(editingTimers.get(userId));
      editingTimers.delete(userId);
    };
    const markEditing = (userId: number) => {
      clearTimeout(editingTimers.get(userId));
      editingTimers.set(
        userId,
        setTimeout(() => {
          editingTimers.delete(userId);
          publishEditing();
        }, EDITING_TTL_MS),
      );
      publishEditing();
    };

    function connect() {
      const socket = new WebSocket(`${WS_URL}/documents/${documentId}`);
      socketRef.current = socket;
      socket.onopen = () => socket.send(JSON.stringify({ type: "auth", token: getToken() }));
      socket.onmessage = (event) => {
        const message = parseMessage(event.data);
        if (message?.type === "presence") {
          attempt = 0;
          const others = message.viewers.filter((viewer) => viewer.id !== selfId);
          const present = new Set(others.map((viewer) => viewer.id));
          for (const userId of editingTimers.keys()) if (!present.has(userId)) stopEditing(userId);
          setViewers(others);
          publishEditing();
        } else if (message?.type === "editing" && message.userId !== selfId) {
          markEditing(message.userId);
        }
      };
      socket.onclose = (event) => {
        if (stopped) return;
        socketRef.current = null;
        for (const userId of editingTimers.keys()) stopEditing(userId);
        setViewers([]);
        publishEditing();
        if (FINAL_CLOSE_CODES.has(event.code)) return;
        reconnect = setTimeout(connect, Math.min(1000 * 2 ** attempt, MAX_BACKOFF_MS));
        attempt += 1;
      };
    }

    connect();
    return () => {
      stopped = true;
      clearTimeout(reconnect);
      for (const timer of editingTimers.values()) clearTimeout(timer);
      socketRef.current?.close();
      socketRef.current = null;
    };
  }, [documentId, selfId]);

  const announceEditing = useCallback(() => {
    const socket = socketRef.current;
    const now = Date.now();
    if (socket?.readyState !== WebSocket.OPEN || now - lastAnnounce.current < ANNOUNCE_INTERVAL_MS) return;
    lastAnnounce.current = now;
    socket.send(JSON.stringify({ type: "editing" }));
  }, []);

  return { viewers, editing, announceEditing };
}
