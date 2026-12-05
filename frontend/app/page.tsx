"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { clearToken, createDocument, listDocuments, type DocumentList, type DocumentSummary } from "@/lib/api";
import { useMe } from "@/lib/useMe";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

type ListState =
  | { kind: "loading" }
  | { kind: "ready"; list: DocumentList }
  | { kind: "error"; message: string };

const errorMessage = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

const formatUpdated = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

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
    <main className="mx-auto w-full max-w-3xl px-5 py-10">
      <header className="mb-10 flex items-center justify-between gap-4">
        <p className="font-bold text-primary">Ajaia Docs</p>
        {state.kind === "ready" && (
          <div className="flex min-w-0 items-center gap-3">
            <span className="truncate text-sm text-muted-foreground">{state.account.name}</span>
            <Button variant="outline" onClick={logout}>Log out</Button>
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
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState("");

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

  async function create() {
    setCreating(true);
    setCreateError("");
    try {
      const doc = await createDocument();
      router.push(`/docs/${doc.id}`);
    } catch (error) {
      setCreateError(errorMessage(error, "Could not create a document."));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <div className="mb-6 flex items-center justify-between gap-4">
        <h1 className="text-2xl font-semibold tracking-tight">Documents</h1>
        <Button size="lg" onClick={create} disabled={creating}>
          {creating ? "Creating…" : "New document"}
        </Button>
      </div>
      {createError && (
        <Alert variant="destructive" className="mb-6">
          <AlertDescription>{createError}</AlertDescription>
        </Alert>
      )}
      {state.kind === "loading" && (
        <p role="status" className="text-sm text-muted-foreground">Loading documents…</p>
      )}
      {state.kind === "error" && (
        <Alert variant="destructive">
          <AlertDescription>{state.message}</AlertDescription>
        </Alert>
      )}
      {state.kind === "ready" && (
        <div className="grid gap-10">
          <DocumentSection
            title="Owned by me"
            docs={state.list.owned}
            empty="No documents yet. Create one to get started."
          />
          <DocumentSection
            title="Shared with me"
            docs={state.list.shared}
            empty="Nothing has been shared with you yet."
          />
        </div>
      )}
    </>
  );
}

function DocumentSection({ title, docs, empty }: { title: string; docs: DocumentSummary[]; empty: string }) {
  return (
    <section>
      <h2 className="mb-3 text-sm font-medium text-muted-foreground">{title}</h2>
      {docs.length === 0 ? (
        <p className="rounded-lg border border-dashed px-4 py-8 text-center text-sm text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ul className="divide-y rounded-lg border">
          {docs.map((doc) => (
            <li key={doc.id}>
              <Link
                href={`/docs/${doc.id}`}
                className="flex items-baseline justify-between gap-4 px-4 py-3 hover:bg-muted"
              >
                <span className="truncate font-medium">{doc.title}</span>
                <time dateTime={doc.updated_at} className="shrink-0 text-sm text-muted-foreground">
                  {formatUpdated(doc.updated_at)}
                </time>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
