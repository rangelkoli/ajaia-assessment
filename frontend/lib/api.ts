const API_URL = process.env.NEXT_PUBLIC_API_URL || "http://localhost:8000";
const TOKEN_KEY = "ajaia_token";

export type Account = {
  id: number;
  email: string;
  name: string;
  color: string;
};

export class ApiError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = "ApiError";
  }
}

export function getToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setToken(token: string): void {
  try {
    window.localStorage.setItem(TOKEN_KEY, token);
  } catch {
    throw new Error("Allow browser storage for this site to sign in.");
  }
}

export function clearToken(): void {
  window.localStorage.removeItem(TOKEN_KEY);
}

function errorMessage(payload: unknown): string | undefined {
  if (!payload || typeof payload !== "object" || !("detail" in payload)) return;
  if (typeof payload.detail === "string") return payload.detail;
  if (!Array.isArray(payload.detail)) return;

  const messages = payload.detail.flatMap((item: unknown) =>
    item && typeof item === "object" && "msg" in item && typeof item.msg === "string"
      ? [item.msg.replace(/^Value error, /, "")]
      : [],
  );
  return messages.join(". ") || undefined;
}

export async function api(
  path: string,
  { json, ...init }: RequestInit & { json?: unknown } = {},
): Promise<unknown> {
  const isAuthRequest = path.startsWith("/auth/");
  const token = isAuthRequest ? null : getToken();
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (json !== undefined) headers.set("Content-Type", "application/json");

  let response: Response;
  try {
    response = await fetch(`${API_URL.replace(/\/$/, "")}${path}`, {
      cache: "no-store",
      ...init,
      headers,
      body: json === undefined ? init.body : JSON.stringify(json),
    });
  } catch (error) {
    if (init.signal?.aborted) throw error;
    throw new Error("Could not connect to Ajaia Docs. Try again.");
  }

  if (response.status === 401 && !isAuthRequest && getToken() === token && !init.signal?.aborted) {
    if (token) clearToken();
    window.location.replace("/login");
  }

  if (response.status === 204) return;
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    throw new ApiError(response.status, errorMessage(payload) ?? "Something went wrong. Try again.");
  }
  return payload;
}

export function parseAccount(payload: unknown): Account {
  if (
    payload && typeof payload === "object" &&
    "id" in payload && typeof payload.id === "number" &&
    "email" in payload && typeof payload.email === "string" &&
    "name" in payload && typeof payload.name === "string" &&
    "color" in payload && typeof payload.color === "string"
  ) {
    return { id: payload.id, email: payload.email, name: payload.name, color: payload.color };
  }
  throw new Error("Ajaia Docs returned an unexpected response. Try again.");
}

export function saveSession(payload: unknown): void {
  if (!payload || typeof payload !== "object" || !("token" in payload) ||
      typeof payload.token !== "string" || !payload.token) {
    throw new Error("Ajaia Docs returned an unexpected response. Try again.");
  }
  setToken(payload.token);
}
