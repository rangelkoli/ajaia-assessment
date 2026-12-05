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
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { ApiError, getDocument, updateDocument, type Document } from "@/lib/api";
import { useMe } from "@/lib/useMe";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; doc: Document }
  | { kind: "not-found" }
  | { kind: "error"; message: string };

type SavePhase = { kind: "idle" } | { kind: "saving" } | { kind: "error"; message: string };

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

export default function DocPage() {
  const me = useMe();

  return (
    <main className="mx-auto w-full max-w-3xl px-6 py-8">
      <Link href="/" className="text-sm text-muted-foreground hover:text-foreground">
        ← All documents
      </Link>
      {me.kind === "loading" && <p className="mt-8 text-sm text-muted-foreground">Loading document…</p>}
      {me.kind === "error" && (
        <Alert variant="destructive" className="mt-8">
          <AlertDescription>{me.message}</AlertDescription>
        </Alert>
      )}
      {me.kind === "ready" && <DocLoader />}
    </main>
  );
}

function DocLoader() {
  const { id } = useParams<{ id: string }>();
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });

  // Activity can restore a stale copy of this page; the refetch on show remounts the editor when the server is newer.
  useEffect(() => {
    let active = true;
    getDocument(id).then(
      (doc) => active && setLoad({ kind: "ready", doc }),
      (err: unknown) =>
        active &&
        setLoad(
          // A non-numeric id fails path validation with 422; to the reader it is just a missing doc.
          err instanceof ApiError && (err.status === 404 || err.status === 422)
            ? { kind: "not-found" }
            : { kind: "error", message: errorMessage(err) },
        ),
    );
    return () => {
      active = false;
    };
  }, [id]);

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
      {load.kind === "ready" && <DocEditor key={load.doc.updated_at} doc={load.doc} />}
    </>
  );
}

function DocEditor({ doc }: { doc: Document }) {
  const [title, setTitle] = useState(doc.title);
  const [dirty, setDirty] = useState(false);
  const [phase, setPhase] = useState<SavePhase>({ kind: "idle" });
  const edits = useRef(0);
  const draft = useRef<JSONContent | null>(null);

  function markDirty() {
    edits.current += 1;
    setDirty(true);
  }

  const editor = useEditor({
    extensions: [StarterKit.configure({ link: false })],
    content: doc.content,
    immediatelyRender: false,
    editorProps: { attributes: { "aria-label": "Document body" } },
    // Next's Activity hides this page on navigation; TipTap then destroys and recreates the editor from `content`.
    onCreate: ({ editor }) => {
      if (draft.current) editor.commands.setContent(draft.current, { emitUpdate: false });
    },
    onUpdate: ({ editor }) => {
      draft.current = editor.getJSON();
      markDirty();
    },
  });

  const state = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor && {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        h1: editor.isActive("heading", { level: 1 }),
        h2: editor.isActive("heading", { level: 2 }),
        bulletList: editor.isActive("bulletList"),
        orderedList: editor.isActive("orderedList"),
        canUndo: editor.can().undo(),
        canRedo: editor.can().redo(),
      },
  });

  async function save() {
    if (!editor || phase.kind === "saving") return;
    if (!title.trim()) {
      setPhase({ kind: "error", message: "Title can't be empty" });
      return;
    }
    const editsAtSave = edits.current;
    setPhase({ kind: "saving" });
    try {
      await updateDocument(doc.id, { title, content: editor.getJSON() });
      if (edits.current === editsAtSave) setDirty(false);
      setPhase({ kind: "idle" });
    } catch (err) {
      setPhase({ kind: "error", message: `Save failed. ${errorMessage(err)}` });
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

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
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
    { label: "Heading 1", text: "H1", active: state?.h1, onClick: run((c) => c.toggleHeading({ level: 1 })) },
    { label: "Heading 2", text: "H2", active: state?.h2, onClick: run((c) => c.toggleHeading({ level: 2 })) },
    { label: "Bullet list", text: "List", active: state?.bulletList, onClick: run((c) => c.toggleBulletList()) },
    { label: "Numbered list", text: "1. List", active: state?.orderedList, onClick: run((c) => c.toggleOrderedList()) },
  ];

  const buttonClass =
    "rounded px-2.5 py-1 text-sm text-foreground/80 hover:bg-muted disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-primary aria-pressed:text-primary-foreground";

  return (
    <div className="mt-6">
      <div className="flex items-center gap-4">
        <input
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            markDirty();
          }}
          aria-label="Document title"
          placeholder="Untitled"
          className="min-w-0 flex-1 rounded-md bg-transparent px-1 py-1 text-2xl font-semibold tracking-tight outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
        />
        <span role="status" className={`shrink-0 text-sm ${phase.kind === "error" ? "text-destructive" : "text-muted-foreground"}`}>
          {status}
        </span>
        <Button size="lg" className="px-4" onClick={save} disabled={!editor || phase.kind === "saving"}>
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
        <span aria-hidden className="mx-1 w-px self-stretch bg-border" />
        <button type="button" aria-label="Undo" disabled={!state?.canUndo} onClick={run((c) => c.undo())} className={buttonClass}>
          Undo
        </button>
        <button type="button" aria-label="Redo" disabled={!state?.canRedo} onClick={run((c) => c.redo())} className={buttonClass}>
          Redo
        </button>
      </div>

      <EditorContent editor={editor} className="mt-4" />
    </div>
  );
}
