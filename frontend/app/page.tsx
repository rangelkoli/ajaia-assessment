"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ChangeEvent, type ComponentProps } from "react";
import { FileText, LogOut, Plus, Search, Trash2, Upload, UserPlus, Users } from "lucide-react";
import {
  MAX_IMPORT_BYTES,
  clearToken,
  createDocument,
  deleteDocument,
  importDocument,
  listDocuments,
  type Document,
  type DocumentList,
  type DocumentSummary,
} from "@/lib/api";
import { initials, shareCountLabel } from "@/lib/format";
import { useMe } from "@/lib/useMe";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ShareDialog } from "@/components/share-dialog";

type ListState =
  | { kind: "loading" }
  | { kind: "ready"; list: DocumentList }
  | { kind: "error"; message: string };

type Access = "owner" | "shared";
type Row = DocumentSummary & { access: Access };
type View = "all" | "owned" | "shared";

const VIEW_ORDER: readonly View[] = ["all", "owned", "shared"];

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
            <span title={state.account.email} className="hidden truncate text-sm sm:block">
              {state.account.name}
            </span>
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
  const [shareTarget, setShareTarget] = useState<DocumentSummary | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DocumentSummary | null>(null);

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

  function updateShareCount(docId: number, count: number) {
    setState((current) => {
      if (current.kind !== "ready") return current;
      const existing = current.list.owned.find((doc) => doc.id === docId);
      if (!existing || existing.share_count === count) return current;
      return {
        ...current,
        list: {
          ...current.list,
          owned: current.list.owned.map((doc) => (doc.id === docId ? { ...doc, share_count: count } : doc)),
        },
      };
    });
  }

  function removeDocument(docId: number) {
    setState((current) =>
      current.kind === "ready"
        ? { ...current, list: { ...current.list, owned: current.list.owned.filter((doc) => doc.id !== docId) } }
        : current,
    );
  }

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
                <li
                  key={i}
                  className="grid grid-cols-[1fr_auto] items-center gap-4 px-4 py-3 sm:grid-cols-[1fr_10.5rem_6.5rem_7rem]"
                >
                  <div className="flex items-center gap-3">
                    <span className="size-8 shrink-0 rounded-md bg-muted" />
                    <span className="h-4 w-48 max-w-full animate-pulse rounded bg-muted" />
                  </div>
                  <span className="hidden sm:block" />
                  <span className="ml-auto h-4 w-20 animate-pulse rounded bg-muted" />
                  <span className="hidden sm:block" />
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
      {state.kind === "ready" && <DocumentTable list={state.list} onShare={setShareTarget} onDelete={setDeleteTarget} />}
      <ShareDialog
        doc={shareTarget}
        onOpenChange={(open) => !open && setShareTarget(null)}
        onShareCountChange={updateShareCount}
      />
      <DeleteDialog doc={deleteTarget} onClose={() => setDeleteTarget(null)} onDeleted={removeDocument} />
    </>
  );
}

function DeleteDialog({
  doc,
  onClose,
  onDeleted,
}: {
  doc: DocumentSummary | null;
  onClose: () => void;
  onDeleted: (docId: number) => void;
}) {
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState("");
  const [shown, setShown] = useState(doc);
  if (doc && doc !== shown) {
    setShown(doc);
    setError("");
  }
  const sharedWith = shown?.share_count ?? 0;

  async function confirm() {
    if (!doc) return;
    setDeleting(true);
    setError("");
    try {
      await deleteDocument(doc.id);
      onDeleted(doc.id);
      onClose();
    } catch (err) {
      setError(errorMessage(err, "Could not delete the document."));
    } finally {
      setDeleting(false);
    }
  }

  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && !deleting && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words">Delete “{shown?.title}”?</DialogTitle>
          <DialogDescription>
            {sharedWith > 0 &&
              `The ${sharedWith === 1 ? "person" : `${sharedWith} people`} it's shared with will lose access too. `}
            This can&apos;t be undone.
          </DialogDescription>
        </DialogHeader>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={deleting}>
            Cancel
          </Button>
          <Button variant="destructive" onClick={confirm} disabled={deleting}>
            {deleting ? "Deleting…" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function DocumentTable({
  list,
  onShare,
  onDelete,
}: {
  list: DocumentList;
  onShare: (doc: DocumentSummary) => void;
  onDelete: (doc: DocumentSummary) => void;
}) {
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
          {VIEW_ORDER.map((v) => (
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
              <li key={doc.id} className="flex items-center gap-4 pr-4 transition-colors hover:bg-muted/60 focus-within:bg-muted/60">
                <Link
                  href={`/docs/${doc.id}`}
                  className="grid min-w-0 flex-1 grid-cols-[1fr_auto] items-center gap-4 py-3 pl-4 outline-none sm:grid-cols-[1fr_10.5rem_6.5rem]"
                >
                  <span className="flex min-w-0 items-center gap-3">
                    <span
                      className={`grid size-8 shrink-0 place-items-center rounded-md ${
                        doc.access === "owner" ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                      }`}
                    >
                      {doc.access === "owner" ? <FileText className="size-4" /> : <Users className="size-4" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-medium">{doc.title}</span>
                      <span className="flex items-center gap-1.5 truncate text-xs text-muted-foreground">
                        {doc.access === "owner" ? (
                          shareCountLabel(doc.share_count)
                        ) : (
                          <>
                            <span
                              aria-hidden
                              className="size-2 shrink-0 rounded-full"
                              style={{ backgroundColor: doc.owner.color }}
                            />
                            <span className="truncate">Owned by {doc.owner.name}</span>
                          </>
                        )}
                      </span>
                    </span>
                  </span>
                  <span className="hidden min-w-0 items-center gap-2 sm:flex">
                    {doc.access === "owner" ? (
                      <>
                        <Badge variant="secondary" className="bg-primary/10 text-primary">
                          Owner
                        </Badge>
                        {doc.share_count > 0 && (
                          <span className="inline-flex items-center gap-1 text-xs text-muted-foreground tabular-nums">
                            <Users className="size-3" />
                            {doc.share_count}
                          </span>
                        )}
                      </>
                    ) : (
                      <Badge variant="secondary" className="text-muted-foreground">
                        Shared
                      </Badge>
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
                {doc.access === "owner" ? (
                  <div className="flex shrink-0 justify-end gap-1 sm:w-28">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => onShare(doc)}
                      aria-label={`Share ${doc.title}`}
                    >
                      <UserPlus className="size-3.5" />
                      <span className="hidden sm:inline">Share</span>
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      onClick={() => onDelete(doc)}
                      aria-label={`Delete ${doc.title}`}
                      title="Delete"
                      className="text-muted-foreground hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                ) : (
                  <div className="hidden sm:block sm:w-28" />
                )}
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
      <div className="hidden grid-cols-[1fr_10.5rem_6.5rem_7rem] gap-4 border-b bg-muted/40 px-4 py-2 text-xs font-medium text-muted-foreground sm:grid">
        <span>Name</span>
        <span>Access</span>
        <span className="text-right">Last edited</span>
        <span className="sr-only">Actions</span>
      </div>
      {children}
    </div>
  );
}
