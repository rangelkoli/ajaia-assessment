"use client";

import {
  EditorContent,
  useEditor,
  useEditorState,
  type ChainedCommands,
  type JSONContent,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState, type CSSProperties, type RefObject } from "react";
import { Users } from "lucide-react";
import { ApiError, getDocument, getToken, renameDocument, saveContent, type Document } from "@/lib/api";
import { initials, shareCountLabel } from "@/lib/format";
import { Pagination, pageCount } from "@/lib/pagination";
import { useMe } from "@/lib/useMe";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ShareDialog } from "@/components/share-dialog";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; doc: Document; refreshFailed?: boolean }
  | { kind: "not-found" }
  | { kind: "error"; message: string };

type SavePhase =
  | { kind: "idle" }
  | { kind: "saving" }
  | { kind: "error"; message: string; retryable: boolean };

const AUTOSAVE_DELAY_MS = 800;
const AUTOSAVE_RETRY_MS = 5000;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

export default function DocPage() {
  const me = useMe();
  const dirtyRef = useRef(false);

  return (
    <main className="mx-auto w-full max-w-[60rem] px-6 py-8">
      <Link
        href="/"
        onClick={(e) => {
          if (dirtyRef.current && !window.confirm("Leave with unsaved changes?")) e.preventDefault();
        }}
        className="text-sm text-muted-foreground hover:text-foreground"
      >
        ← All documents
      </Link>
      {me.kind === "loading" && <p className="mt-8 text-sm text-muted-foreground">Loading document…</p>}
      {me.kind === "error" && (
        <Alert variant="destructive" className="mt-8">
          <AlertDescription>{me.message}</AlertDescription>
        </Alert>
      )}
      {me.kind === "ready" && <DocLoader accountId={me.account.id} dirtyRef={dirtyRef} />}
    </main>
  );
}

function DocLoader({ accountId, dirtyRef }: { accountId: number; dirtyRef: RefObject<boolean> }) {
  const { id } = useParams<{ id: string }>();
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  // Activity can restore a stale copy of this page; the refetch on show lets a clean editor pick up newer content.
  useEffect(() => {
    let active = true;
    getDocument(id).then(
      (doc) => active && setLoad({ kind: "ready", doc }),
      (err: unknown) =>
        active &&
        setLoad((current) =>
          // A non-numeric id fails path validation with 422; to the reader it is just a missing doc.
          err instanceof ApiError && (err.status === 404 || err.status === 422)
            ? { kind: "not-found" }
            : current.kind === "ready"
              ? { ...current, refreshFailed: true }
              : { kind: "error", message: errorMessage(err) },
        ),
    );
    return () => {
      active = false;
    };
  }, [id, attempt]);

  return (
    <>
      {load.kind === "loading" && <p className="mt-8 text-sm text-muted-foreground">Loading document…</p>}
      {load.kind === "not-found" && (
        <div className="mt-8">
          <h1 className="text-xl font-semibold">Document not found</h1>
          <p className="mt-2 text-sm text-muted-foreground">
            It may have been deleted, the link is wrong, or it hasn&apos;t been shared with you.
          </p>
        </div>
      )}
      {load.kind === "error" && (
        <Alert variant="destructive" className="mt-8">
          <AlertDescription>Could not load document. {load.message}</AlertDescription>
        </Alert>
      )}
      {load.kind === "ready" && load.refreshFailed && (
        <Alert variant="destructive" className="mt-6">
          <AlertDescription className="flex items-center justify-between gap-4">
            Couldn&apos;t refresh this document.
            <Button size="sm" variant="outline" onClick={() => setAttempt((n) => n + 1)}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {load.kind === "ready" && (
        <DocEditor
          key={load.doc.id}
          doc={load.doc}
          isOwner={load.doc.owner.id === accountId}
          dirtyRef={dirtyRef}
          onShareCountChange={(count) =>
            setLoad((current) =>
              current.kind === "ready" && current.doc.share_count !== count
                ? { ...current, doc: { ...current.doc, share_count: count } }
                : current,
            )
          }
        />
      )}
    </>
  );
}

function DocEditor({
  doc,
  isOwner,
  dirtyRef,
  onShareCountChange,
}: {
  doc: Document;
  isOwner: boolean;
  dirtyRef: RefObject<boolean>;
  onShareCountChange: (count: number) => void;
}) {
  const [saved, setSaved] = useState(doc);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [bodyDirty, setBodyDirty] = useState(false);
  const [edits, setEdits] = useState(0);
  const [unreadable, setUnreadable] = useState(false);
  const [phase, setPhase] = useState<SavePhase>({ kind: "idle" });
  const [shareOpen, setShareOpen] = useState(false);
  const draft = useRef<JSONContent | null>(null);
  const acked = useRef<string | null>(null);
  const shown = useRef(doc.updated_at);
  // A refetch on Activity show can be newer than our last save (another tab) or older (fetched before it).
  const server = Date.parse(doc.updated_at) > Date.parse(saved.updated_at) ? doc : saved;
  const title = titleDraft ?? server.title;
  const titleDirty = title.trim() !== server.title;
  const dirty = bodyDirty || titleDirty;
  const shareCount = doc.share_count;

  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false }), Pagination],
    // Server-converted HTML is seeded here because only the client has the editor schema.
    content: doc.seed_html ?? doc.content,
    immediatelyRender: false,
    enableContentCheck: true,
    onContentError: () => setUnreadable(true),
    editorProps: {
      attributes: { "aria-label": "Document body" },
      // Keeps the caret clear of the sticky toolbar.
      scrollMargin: { top: 80, bottom: 16, left: 0, right: 0 },
      scrollThreshold: { top: 80, bottom: 16, left: 0, right: 0 },
    },
    // Next's Activity hides this page on navigation; TipTap then destroys and recreates the editor from `content`.
    onCreate: ({ editor }) => {
      acked.current ??= JSON.stringify(editor.getJSON());
      if (draft.current) editor.commands.setContent(draft.current, { emitUpdate: false });
    },
    onUpdate: ({ editor }) => {
      draft.current = editor.getJSON();
      setBodyDirty(JSON.stringify(draft.current) !== acked.current);
      setEdits((n) => n + 1);
    },
  });

  useEffect(() => {
    if (!editor || bodyDirty || server.updated_at === shown.current) return;
    shown.current = server.updated_at;
    const incoming = server.seed_html ?? server.content;
    // A rename bumps updated_at without touching the body; reapplying it would reset the cursor and undo history.
    if (typeof incoming !== "string" && JSON.stringify(incoming) === acked.current) return;
    try {
      editor
        .chain()
        .setMeta("addToHistory", false)
        .setContent(incoming, { emitUpdate: false })
        .run();
      draft.current = editor.getJSON();
      acked.current = JSON.stringify(draft.current);
      // Validity is only known after the editor accepts the content.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setUnreadable(false);
    } catch (error) {
      // setContent throws on invalid content where initial content emits; report both the same way.
      editor.emit("contentError", { editor, error: error as Error, disableCollaboration: () => {} });
    }
  }, [editor, bodyDirty, server]);

  const state = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor && {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        strike: editor.isActive("strike"),
        code: editor.isActive("code"),
        h1: editor.isActive("heading", { level: 1 }),
        h2: editor.isActive("heading", { level: 2 }),
        h3: editor.isActive("heading", { level: 3 }),
        blockquote: editor.isActive("blockquote"),
        codeBlock: editor.isActive("codeBlock"),
        bulletList: editor.isActive("bulletList"),
        orderedList: editor.isActive("orderedList"),
        canUndo: editor.can().undo(),
        canRedo: editor.can().redo(),
        pages: pageCount(editor),
      },
  });

  const pages = state?.pages ?? 1;

  async function save() {
    if (!dirty || unreadable || phase.kind === "saving") return;
    const nextTitle = title.trim();
    if (!nextTitle) {
      setPhase({ kind: "error", message: "Title can't be empty", retryable: true });
      return;
    }
    // The leave flush can run after TipTap has destroyed the editor, so the body comes from the onUpdate draft.
    const body = bodyDirty ? draft.current : null;
    const renaming = titleDirty;
    setPhase({ kind: "saving" });
    try {
      if (renaming) {
        const renamed = await renameDocument(doc.id, nextTitle);
        setSaved(renamed);
        setTitleDraft((current) => (current?.trim() === renamed.title ? null : current));
      }
      if (body) {
        const stored = await saveContent(doc.id, body);
        shown.current = stored.updated_at;
        acked.current = JSON.stringify(body);
        setSaved(stored);
        setBodyDirty(JSON.stringify(draft.current) !== acked.current);
      }
      setPhase({ kind: "idle" });
    } catch (err) {
      const revoked = err instanceof ApiError && (err.status === 403 || err.status === 404);
      setPhase({
        kind: "error",
        message:
          err instanceof ApiError && err.status === 404
            ? "Save failed. You no longer have access to this document."
            : `Save failed. ${errorMessage(err)}`,
        retryable: !revoked,
      });
    }
  }

  const onKeyDown = useEffectEvent((e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      save();
    }
  });

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const autosave = useEffectEvent(() => save());

  useEffect(() => {
    if (!dirty || !title.trim() || unreadable || phase.kind === "saving" || (phase.kind === "error" && !phase.retryable)) {
      return;
    }
    const timer = setTimeout(autosave, phase.kind === "error" ? AUTOSAVE_RETRY_MS : AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [edits, title, dirty, unreadable, phase]);

  const flush = useEffectEvent(() => {
    if (dirty && phase.kind === "idle") save();
  });

  // Activity runs effect cleanups when navigation hides this page, so pending edits save on the way out.
  useEffect(() => () => flush(), []);

  useEffect(() => {
    // Idle edits flush on leave; only an in-flight save or a failed one can lose them.
    dirtyRef.current = dirty && phase.kind !== "idle";
    return () => {
      dirtyRef.current = false;
    };
  }, [dirty, phase, dirtyRef]);

  useEffect(() => {
    if (!dirty) return;
    const token = getToken();
    // A reload can't reliably finish a flush, so any unsaved change warns.
    // An account switch in another tab reloads this one; the old account's draft must not block that.
    const warn = (e: BeforeUnloadEvent) => {
      if (getToken() === token) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  const status =
    phase.kind === "saving"
      ? "Saving…"
      : phase.kind === "error"
        ? phase.message
        : dirty
          ? "Unsaved changes"
          : "Saved";

  const run = (command: (chain: ChainedCommands) => ChainedCommands) => () => {
    if (editor) command(editor.chain().focus()).run();
  };

  const toggles = [
    { label: "Bold", text: "B", className: "font-bold", active: state?.bold, onClick: run((c) => c.toggleBold()) },
    { label: "Italic", text: "I", className: "italic", active: state?.italic, onClick: run((c) => c.toggleItalic()) },
    { label: "Underline", text: "U", className: "underline", active: state?.underline, onClick: run((c) => c.toggleUnderline()) },
    { label: "Strikethrough", text: "S", className: "line-through", active: state?.strike, onClick: run((c) => c.toggleStrike()) },
    { label: "Inline code", text: "</>", className: "font-mono", active: state?.code, onClick: run((c) => c.toggleCode()) },
    { label: "Heading 1", text: "H1", active: state?.h1, onClick: run((c) => c.toggleHeading({ level: 1 })) },
    { label: "Heading 2", text: "H2", active: state?.h2, onClick: run((c) => c.toggleHeading({ level: 2 })) },
    { label: "Heading 3", text: "H3", active: state?.h3, onClick: run((c) => c.toggleHeading({ level: 3 })) },
    { label: "Bullet list", text: "List", active: state?.bulletList, onClick: run((c) => c.toggleBulletList()) },
    { label: "Numbered list", text: "1. List", active: state?.orderedList, onClick: run((c) => c.toggleOrderedList()) },
    { label: "Quote", text: "Quote", active: state?.blockquote, onClick: run((c) => c.toggleBlockquote()) },
    { label: "Code block", text: "Code", className: "font-mono", active: state?.codeBlock, onClick: run((c) => c.toggleCodeBlock()) },
  ];

  const buttonClass =
    "rounded px-2.5 py-1 text-sm text-foreground/80 hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground";

  return (
    <div className="mt-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        {isOwner ? (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="bg-primary/10 text-primary">
                Owner
              </Badge>
              <span className="text-xs text-muted-foreground">{shareCountLabel(shareCount)}</span>
            </div>
            <Button type="button" variant="outline" size="sm" onClick={() => setShareOpen(true)}>
              <Users className="size-3.5" />
              {shareCount > 0 ? `Share (${shareCount})` : "Share"}
            </Button>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="text-muted-foreground">
                <Users className="size-3" />
                Shared with you
              </Badge>
              <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
                <span
                  aria-hidden
                  className="grid size-4 shrink-0 place-items-center rounded-full text-[10px] font-medium text-white"
                  style={{ backgroundColor: server.owner.color }}
                >
                  {initials(server.owner.name)}
                </span>
                Owned by {server.owner.name}
              </span>
            </div>
            <span
              className="text-xs text-muted-foreground"
              title="Only the owner can rename or share this document"
            >
              Can edit
            </span>
          </>
        )}
      </div>
      <div className="flex items-center gap-4">
        <input
          value={title}
          onChange={(e) => setTitleDraft(e.target.value)}
          readOnly={!isOwner}
          title={isOwner ? undefined : "Only the owner can rename this document"}
          aria-label="Document title"
          placeholder="Untitled"
          className={`min-w-0 flex-1 rounded-md bg-transparent px-1 py-1 text-2xl font-semibold tracking-tight outline-none focus-visible:ring-3 focus-visible:ring-ring/50 ${
            !isOwner ? "cursor-default" : ""
          }`}
        />
        <span role="status" className={`shrink-0 text-sm ${phase.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}>
          {status}
        </span>
        <Button size="lg" className="px-4" onClick={save} disabled={!editor || !dirty || unreadable || phase.kind === "saving"}>
          Save
        </Button>
      </div>

      <div
        role="toolbar"
        aria-label="Formatting"
        className="sticky top-0 z-10 mt-4 flex flex-wrap gap-1 border-y bg-background py-1.5"
      >
        {toggles.map((t) => (
          <button
            key={t.label}
            type="button"
            aria-label={t.label}
            aria-pressed={!!t.active}
            disabled={!editor}
            onClick={t.onClick}
            className={`${buttonClass} ${t.className ?? ""}`}
          >
            {t.text}
          </button>
        ))}
        <button type="button" aria-label="Divider" disabled={!editor} onClick={run((c) => c.setHorizontalRule())} className={buttonClass}>
          Divider
        </button>
        <span aria-hidden className="mx-1 w-px self-stretch bg-border" />
        <button type="button" aria-label="Undo" disabled={!state?.canUndo} onClick={run((c) => c.undo())} className={buttonClass}>
          Undo
        </button>
        <button type="button" aria-label="Redo" disabled={!state?.canRedo} onClick={run((c) => c.redo())} className={buttonClass}>
          Redo
        </button>
      </div>

      {unreadable && (
        <Alert variant="destructive" className="mt-4">
          <AlertDescription>This document&apos;s content can&apos;t be displayed.</AlertDescription>
        </Alert>
      )}
      <div className="mt-4 rounded-lg bg-muted p-2 sm:p-6">
        <div
          className="doc-pages relative mx-auto w-[min(816px,100%)] [container-type:inline-size]"
          style={{ "--pages": pages } as CSSProperties}
        >
          {Array.from({ length: pages }, (_, i) => (
            <div
              key={i}
              aria-hidden
              className="absolute inset-x-0 h-[calc(var(--u)*11)] bg-card shadow-sm ring-1 ring-foreground/10"
              style={{ top: `calc(${i} * (var(--u) * 11 + 16px))` }}
            />
          ))}
          <EditorContent editor={editor} className="relative" />
        </div>
      </div>
      <ShareDialog
        doc={isOwner && shareOpen ? { id: doc.id, title: server.title, owner: server.owner } : null}
        onOpenChange={setShareOpen}
        onShareCountChange={(_id, count) => onShareCountChange(count)}
      />
    </div>
  );
}
