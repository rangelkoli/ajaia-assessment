"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type ComponentProps } from "react";
import { FileText, LogOut, Plus, Search, Upload, Users } from "lucide-react";
import {
  MAX_IMPORT_BYTES,
  clearToken,
  createDocument,
  importDocument,
  listDocuments,
  type Document,
  type DocumentList,
  type DocumentSummary,
} from "@/lib/api";
import { useMe } from "@/lib/useMe";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

type ListState =
  | { kind: "loading" }
  | { kind: "ready"; list: DocumentList }
  | { kind: "error"; message: string };

type Access = "owner" | "shared";
type Row = DocumentSummary & { access: Access };
type View = "all" | "owned" | "shared";

const VIEWS: Record<View, { label: string; empty: string; includes: (row: Row) => boolean }> = {
  all: { label: "All", empty: "No documents yet. Create one to get started.", includes: () => true },
  owned: { label: "Owned by me", empty: "No documents yet. Create one to get started.", includes: (r) => r.access === "owner" },
  shared: { label: "Shared with me", empty: "Nothing has been shared with you yet.", includes: (r) => r.access === "shared" },
};

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

const formatUpdated = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

const relativeFormat = new Intl.RelativeTimeFormat(undefined, { numeric: "auto" });

const RELATIVE_STEPS: [number, Intl.RelativeTimeFormatUnit][] = [
  [60, "second"],
  [60, "minute"],
  [24, "hour"],
  [7, "day"],
  [4.345, "week"],
  [12, "month"],
];

function relativeTime(iso: string, now = Date.now()): string {
  let value = (new Date(iso).getTime() - now) / 1000;
  if (Math.abs(value) < 45) return "Just now";
  for (const [threshold, unit] of RELATIVE_STEPS) {
    if (Math.abs(value) < threshold) return relativeFormat.format(Math.round(value), unit);
    value /= threshold;
  }
  return relativeFormat.format(Math.round(value), "year");
}

const initials = (name: string) =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();

export default function Home() {
  const state = useMe();
  const [logoutError, setLogoutError] = useState("");

  function logout() {
    try {
      clearToken();
      window.location.replace("/login");
    } catch {
      setLogoutError("Could not clear your session. Allow browser storage and try again.");
    }
  }

  return (
    <main className="mx-auto w-full max-w-4xl px-5 py-10">
      <header className="mb-10 flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-md bg-primary text-primary-foreground">
            <FileText className="size-4" />
          </span>
          <p className="font-semibold">Ajaia Docs</p>
        </div>
        {state.kind === "ready" && (
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden
              className="grid size-7 shrink-0 place-items-center rounded-full text-xs font-medium text-white"
              style={{ backgroundColor: state.account.color }}
            >
              {initials(state.account.name)}
            </span>
            <span className="hidden truncate text-sm sm:block">{state.account.name}</span>
            <Button variant="ghost" size="sm" onClick={logout}>
              <LogOut />
              Log out
            </Button>
          </div>
        )}
      </header>
      {logoutError && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{logoutError}</AlertDescription>
        </Alert>
      )}
      {state.kind === "loading" && (
        <p role="status" className="text-sm text-muted-foreground">Checking your session…</p>
      )}
      {state.kind === "error" && (
        <div className="grid max-w-sm gap-4">
          <Alert variant="destructive">
            <AlertDescription>{state.message}</AlertDescription>
          </Alert>
          <Button size="lg" onClick={() => window.location.reload()}>Try again</Button>
        </div>
      )}
      {state.kind === "ready" && <Documents />}
    </main>
  );
}

function Documents() {
  const router = useRouter();
  const [state, setState] = useState<ListState>({ kind: "loading" });
  const [pending, setPending] = useState<"create" | "import" | null>(null);
  const [actionError, setActionError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let active = true;
    listDocuments().then(
      (list) => active && setState({ kind: "ready", list }),
      (error: unknown) =>
        active && setState({ kind: "error", message: errorMessage(error, "Could not load documents.") }),
    );
    return () => {
      active = false;
    };
  }, []);

  async function openNew(kind: "create" | "import", action: () => Promise<Document>, fallback: string) {
    setPending(kind);
    setActionError("");
    try {
      const doc = await action();
      router.push(`/docs/${doc.id}`);
    } catch (error) {
      setActionError(errorMessage(error, fallback));
    } finally {
      setPending(null);
    }
  }

  function pickFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setActionError("Files must be 2 MB or smaller.");
      return;
    }
    void openNew("import", () => importDocument(file), "Could not import the file.");
  }

  return (
    <>
      <div className="mb-6 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
          <p className="text-sm text-muted-foreground">Documents you own and documents shared with you.</p>
        </div>
        <div className="grid gap-1.5 sm:justify-items-end">
          <div className="flex gap-2">
            <input ref={fileInput} type="file" accept=".txt,.md,.docx" hidden onChange={pickFile} />
            <Button
              size="lg"
              variant="outline"
              onClick={() => fileInput.current?.click()}
              disabled={pending !== null}
            >
              <Upload />
              {pending === "import" ? "Importing…" : "Import file"}
            </Button>
            <Button
              size="lg"
              onClick={() => openNew("create", createDocument, "Could not create a document.")}
              disabled={pending !== null}
            >
              <Plus />
              {pending === "create" ? "Creating…" : "New document"}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">Import .txt, .md, or .docx files up to 2 MB.</p>
        </div>
      </div>
      {actionError && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{actionError}</AlertDescription>
        </Alert>
      )}
      {state.kind === "loading" && (
        <div role="status">
          <span className="sr-only">Loading documents…</span>
          <Table>
            <ul aria-hidden className="divide-y">
              {[0, 1, 2].map((i) => (
                <li key={i} className="grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3 sm:grid-cols-[1fr_7rem_9rem]">
                  <div className="flex items-center gap-3">
                    <span className="size-8 shrink-0 rounded-md bg-muted" />
                    <span className="h-4 w-48 max-w-full animate-pulse rounded bg-muted" />
                  </div>
                  <span className="hidden sm:block" />
                  <span className="ml-auto h-4 w-20 animate-pulse rounded bg-muted" />
                </li>
              ))}
            </ul>
          </Table>
        </div>
      )}
      {state.kind === "error" && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}
      {state.kind === "ready" && <DocumentTable list={state.list} />}
    </>
  );
}

function DocumentTable({ list }: { list: DocumentList }) {
  const [view, setView] = useState<View>("all");
  const [query, setQuery] = useState("");

  const rows: Row[] = [
    ...list.owned.map((doc): Row => ({ ...doc, access: "owner" })),
    ...list.shared.map((doc): Row => ({ ...doc, access: "shared" })),
  ].sort((a, b) => Date.parse(b.updated_at) - Date.parse(a.updated_at));
  const needle = query.trim().toLowerCase();
  const visible = rows.filter(
    (row) => VIEWS[view].includes(row) && row.title.toLowerCase().includes(needle),
  );

  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <div role="tablist" aria-label="Filter documents" className="inline-flex rounded-lg bg-muted p-0.5">
          {(Object.keys(VIEWS) as View[]).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={v === view}
              aria-controls="documents-panel"
              onClick={() => setView(v)}
              className={`h-7 rounded-md px-3 text-sm font-medium transition-colors ${
                v === view ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {VIEWS[v].label}
              <span className="ml-1.5 text-xs text-muted-foreground tabular-nums">
                {rows.filter(VIEWS[v].includes).length}
              </span>
            </button>
          ))}
        </div>
        <div className="relative w-full sm:ml-auto sm:w-64">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="search"
            aria-label="Search documents"
            placeholder="Search by title"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="pl-8"
          />
        </div>
      </div>
      <Table id="documents-panel" role="tabpanel">
        {visible.length === 0 ? (
          <div className="grid justify-items-center gap-3 px-4 py-14 text-center">
            <span className="grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
              <FileText className="size-4" />
            </span>
            <p className="text-sm text-muted-foreground">
              {needle ? `No documents match “${query.trim()}”.` : VIEWS[view].empty}
            </p>
          </div>
        ) : (
          <ul className="divide-y">
            {visible.map((doc) => (
              <li key={doc.id}>
                <Link
                  href={`/docs/${doc.id}`}
                  className="grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3 outline-none transition-colors hover:bg-muted/60 focus-visible:bg-muted/60 sm:grid-cols-[1fr_7rem_9rem]"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
                      <FileText className="size-4" />
                    </span>
                    <span className="truncate font-medium">{doc.title}</span>
                  </span>
                  <span className="hidden sm:block">
                    {doc.access === "owner" ? (
                      <span className="inline-flex rounded-full bg-primary/10 px-2 py-0.5 text-xs font-medium text-primary">
                        Owner
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground">
                        <Users className="size-3" />
                        Shared
                      </span>
                    )}
                  </span>
                  <time
                    dateTime={doc.updated_at}
                    title={formatUpdated(doc.updated_at)}
                    className="text-right text-sm whitespace-nowrap text-muted-foreground tabular-nums"
                  >
                    {relativeTime(doc.updated_at)}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </Table>
    </>
  );
}

function Table({ children, ...props }: ComponentProps<"div">) {
  return (
    <div className="overflow-hidden rounded-lg border" {...props}>
      <div className="hidden grid-cols-[1fr_7rem_9rem] gap-4 border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground sm:grid">
        <span>Name</span>
        <span>Access</span>
        <span className="text-right">Last edited</span>
      </div>
      {children}
    </div>
  );
}
