"use client";

import { EditorContent, getSchema, useEditor, useEditorState, type ChainedCommands } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import Collaboration, { isChangeOrigin } from "@tiptap/extension-collaboration";
import CollaborationCaret from "@tiptap/extension-collaboration-caret";
import Link from "next/link";
import { useParams } from "next/navigation";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type ChangeEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  Bold,
  CloudAlert,
  CloudCheck,
  CloudOff,
  Code,
  FileText,
  FileUp,
  Italic,
  List,
  ListOrdered,
  LoaderCircle,
  Lock,
  LogOut,
  Minus,
  Quote,
  Redo2,
  SquareCode,
  Strikethrough,
  Trash2,
  Underline,
  Undo2,
  Users,
  X,
  type LucideIcon,
} from "lucide-react";
import * as Y from "yjs";
import {
  ApiError,
  MAX_IMPORT_BYTES,
  convertFile,
  expireSession,
  getDocument,
  getToken,
  renameDocument,
  type Account,
  type Document,
} from "@/lib/api";
import { openCollab, seed, type Collab } from "@/lib/collab";
import { initials, shareCountLabel } from "@/lib/format";
import { Pagination, pageCount } from "@/lib/pagination";
import { usePresence, type Viewer } from "@/lib/presence";
import { useMe } from "@/lib/useMe";
import { cn } from "@/lib/utils";
import { Alert, AlertAction, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { PresenceAvatars } from "@/components/presence-avatars";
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

type Connection = "connecting" | "live" | "offline" | "revoked" | "deleted" | "unauthorized";

type Status = { label: string; icon: LucideIcon };

// `atRisk`: local edits may not have reached the server yet.
const CONNECTION: Record<Connection, Status & { canEdit: boolean; atRisk: boolean }> = {
  connecting: { label: "Connecting…", icon: LoaderCircle, canEdit: false, atRisk: false },
  live: { label: "Live", icon: CloudCheck, canEdit: true, atRisk: false },
  offline: { label: "Offline, reconnecting…", icon: CloudOff, canEdit: true, atRisk: true },
  revoked: { label: "Access removed", icon: Lock, canEdit: false, atRisk: false },
  deleted: { label: "Deleted", icon: Trash2, canEdit: false, atRisk: false },
  unauthorized: { label: "Signed out", icon: LogOut, canEdit: false, atRisk: false },
};

type Tool = {
  label: string;
  icon: LucideIcon;
  shortcut?: string;
  // Set only on toggles; actions like Undo carry no aria-pressed.
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
};

const TEXT_STYLES = [
  { label: "Normal text", level: 0, shortcut: "Mod-Alt-0" },
  { label: "Heading 1", level: 1, shortcut: "Mod-Alt-1" },
  { label: "Heading 2", level: 2, shortcut: "Mod-Alt-2" },
  { label: "Heading 3", level: 3, shortcut: "Mod-Alt-3" },
] as const;

type Zoom = "fit" | number;
const ZOOMS: Zoom[] = ["fit", 0.5, 0.75, 0.9, 1, 1.25, 1.5, 2];
const PAGE_PX = 816;

const MAC_KEYS: Record<string, string> = { Mod: "⌘", Shift: "⇧", Alt: "⌥" };

const formatShortcut = (shortcut: string, mac: boolean) =>
  mac
    ? shortcut
        .split("-")
        .map((key) => MAC_KEYS[key] ?? key)
        .join("")
    : shortcut.replace("Mod", "Ctrl").replaceAll("-", "+");

const AUTH_EXPIRED = 4401;
const DOCUMENT_DELETED = 4404;

const CLOSED_MESSAGE: Partial<Record<Connection, string>> = {
  revoked: "The owner removed your access to this document.",
  deleted: "This document was deleted.",
};
const AUTOSAVE_DELAY_MS = 800;
const AUTOSAVE_RETRY_MS = 5000;

const STICKY = "sticky top-0 z-10 border-b bg-background";

const extensions = [StarterKit.configure({ link: false, undoRedo: false }), Pagination];
const schema = getSchema(extensions);

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : "Something went wrong.");

function Padded({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto w-full max-w-[60rem] px-6 py-8">
      <Link href="/" className="text-sm text-muted-foreground hover:text-foreground">
        ← All documents
      </Link>
      {children}
    </div>
  );
}

export default function DocPage() {
  const me = useMe();

  return (
    <main className="flex flex-1 flex-col">
      {me.kind === "ready" ? (
        <DocLoader account={me.account} />
      ) : (
        <Padded>
          {me.kind === "loading" && <p className="mt-8 text-sm text-muted-foreground">Loading document…</p>}
          {me.kind === "error" && (
            <Alert variant="destructive" className="mt-8">
              <AlertDescription>{me.message}</AlertDescription>
            </Alert>
          )}
        </Padded>
      )}
    </main>
  );
}

function DocLoader({ account }: { account: Account }) {
  const { id } = useParams<{ id: string }>();
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);

  // Activity can restore a stale copy of this page; the refetch on show picks up a rename or share made elsewhere.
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

  if (load.kind === "ready") {
    return (
      <DocEditor
        key={load.doc.id}
        doc={load.doc}
        account={account}
        onRetryRefresh={load.refreshFailed ? () => setAttempt((n) => n + 1) : undefined}
        onShareCountChange={(count) =>
          setLoad((current) =>
            current.kind === "ready" && current.doc.share_count !== count
              ? { ...current, doc: { ...current.doc, share_count: count } }
              : current,
          )
        }
      />
    );
  }

  return (
    <Padded>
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
    </Padded>
  );
}

function DocEditor({
  doc,
  account,
  onRetryRefresh,
  onShareCountChange,
}: {
  doc: Document;
  account: Account;
  onRetryRefresh?: () => void;
  onShareCountChange: (count: number) => void;
}) {
  const [saved, setSaved] = useState(doc);
  const [titleDraft, setTitleDraft] = useState<string | null>(null);
  const [phase, setPhase] = useState<SavePhase>({ kind: "idle" });
  const [collab, setCollab] = useState<Collab | null>(null);
  const [connection, setConnection] = useState<Connection>("connecting");
  const [unreadable, setUnreadable] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const ydocRef = useRef<Y.Doc | null>(null);
  // A refetch on Activity show can be newer than our last rename (another tab) or older (fetched before it).
  const server = Date.parse(doc.updated_at) > Date.parse(saved.updated_at) ? doc : saved;
  const title = titleDraft ?? server.title;
  const titleDirty = title.trim() !== server.title;
  const isOwner = doc.owner.id === account.id;
  const shareCount = doc.share_count;
  const { canEdit, atRisk } = CONNECTION[connection];
  const closedMessage = CLOSED_MESSAGE[connection];
  const unsynced = collab !== null && atRisk;
  const presence = usePresence(collab?.provider.awareness ?? null, account.id);
  // An idle rename flushes on leave; only an in-flight or failed one can be lost.
  const leaveLoses = unsynced || (titleDirty && phase.kind !== "idle");
  const status: Status =
    phase.kind === "saving"
      ? { label: "Saving…", icon: LoaderCircle }
      : phase.kind === "error"
        ? { label: phase.message, icon: CloudAlert }
        : CONNECTION[connection];

  const onSynced = useEffectEvent((next: Collab) => {
    try {
      seed(next.ydoc, schema, doc.seed_html ?? doc.content);
    } catch {
      setUnreadable(true);
    }
    setCollab(next);
    setConnection("live");
  });

  // Activity runs this cleanup when navigation hides the page. The doc outlives it so edits made offline
  // reach the server through the next connection; the provider and editor are rebuilt on show.
  useEffect(() => {
    const token = getToken();
    if (!token) {
      expireSession(token);
      return;
    }
    const next = openCollab(doc.id, token, (ydocRef.current ??= new Y.Doc()));
    next.provider.on("sync", (synced) => {
      if (synced) onSynced(next);
    });
    next.provider.on("status", ({ status }) => {
      if (status === "disconnected") setConnection("offline");
      // The server dropped this client's awareness when the old socket closed; a newer clock lets the re-announce win.
      if (status === "connected") next.provider.awareness.setLocalState(next.provider.awareness.getLocalState());
    });
    next.provider.on("closed", ({ code }) => {
      if (code === AUTH_EXPIRED) {
        setConnection("unauthorized");
        expireSession(token);
      } else {
        setConnection(code === DOCUMENT_DELETED ? "deleted" : "revoked");
      }
    });
    return () => {
      next.provider.destroy();
      next.provider.awareness.destroy();
      setCollab(null);
      setConnection("connecting");
    };
  }, [doc.id]);

  async function save() {
    if (!titleDirty || phase.kind === "saving") return;
    const nextTitle = title.trim();
    if (!nextTitle) {
      setPhase({ kind: "error", message: "Title can't be empty", retryable: true });
      return;
    }
    setPhase({ kind: "saving" });
    try {
      const renamed = await renameDocument(doc.id, nextTitle);
      setSaved(renamed);
      setTitleDraft((current) => (current?.trim() === renamed.title ? null : current));
      setPhase({ kind: "idle" });
    } catch (err) {
      const revoked = err instanceof ApiError && (err.status === 403 || err.status === 404);
      setPhase({
        kind: "error",
        message:
          err instanceof ApiError && err.status === 404
            ? "Rename failed. You no longer have access to this document."
            : `Rename failed. ${errorMessage(err)}`,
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
    if (!titleDirty || !title.trim() || phase.kind === "saving" || (phase.kind === "error" && !phase.retryable)) {
      return;
    }
    const timer = setTimeout(autosave, phase.kind === "error" ? AUTOSAVE_RETRY_MS : AUTOSAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [title, titleDirty, phase]);

  const flush = useEffectEvent(() => {
    if (titleDirty && phase.kind === "idle") save();
  });

  // Activity runs effect cleanups when navigation hides this page, so a pending rename saves on the way out.
  useEffect(() => () => flush(), []);

  useEffect(() => {
    if (!unsynced && !titleDirty) return;
    const token = getToken();
    // An account switch in another tab reloads this one; the old account's edits must not block that.
    const warn = (e: BeforeUnloadEvent) => {
      if (getToken() === token) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsynced, titleDirty]);

  const StatusIcon = status.icon;
  const header = (
    <div className="flex h-14 items-center gap-3 bg-background px-4">
      <Link
        href="/"
        aria-label="All documents"
        onClick={(e) => {
          if (leaveLoses && !window.confirm("Leave with unsaved changes?")) e.preventDefault();
        }}
        className="grid size-9 shrink-0 place-items-center rounded-md outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50"
      >
        <FileText aria-hidden className="size-6 text-primary" />
      </Link>
      <input
        value={title}
        onChange={(e) => {
          setTitleDraft(e.target.value);
          presence.announceEditing();
        }}
        readOnly={!isOwner}
        title={isOwner ? undefined : "Only the owner can rename this document"}
        aria-label="Document title"
        placeholder="Untitled"
        className={cn(
          "field-sizing-content min-w-24 max-w-md rounded-md bg-transparent px-1.5 py-1 text-lg font-medium outline-none hover:ring-1 hover:ring-border focus-visible:ring-3 focus-visible:ring-ring/50",
          !isOwner && "cursor-default hover:ring-0",
        )}
      />
      <span
        role="status"
        title={status.label}
        className={cn(
          "flex min-w-0 items-center gap-1.5 text-xs",
          phase.kind === "error" ? "text-destructive" : "text-muted-foreground",
        )}
      >
        <StatusIcon aria-hidden className={cn("size-4 shrink-0", status.icon === LoaderCircle && "animate-spin")} />
        <span className={cn("truncate", phase.kind !== "error" && "hidden sm:inline")}>{status.label}</span>
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-3">
        <PresenceAvatars viewers={presence.viewers} editing={presence.editing} />
        {isOwner ? (
          <>
            <span className="hidden text-xs text-muted-foreground sm:inline">{shareCountLabel(shareCount)}</span>
            <Button type="button" onClick={() => setShareOpen(true)}>
              <Users />
              {shareCount > 0 ? `Share (${shareCount})` : "Share"}
            </Button>
          </>
        ) : (
          !closedMessage && (
            <span
              title="Shared with you. Only the owner can rename or share this document"
              className="inline-flex items-center gap-1.5 rounded-full bg-muted py-1 pr-1 pl-1 text-xs text-muted-foreground sm:pr-2.5"
            >
              <span
                aria-hidden
                className="grid size-5 shrink-0 place-items-center rounded-full text-[10px] font-medium text-white"
                style={{ backgroundColor: server.owner.color }}
              >
                {initials(server.owner.name)}
              </span>
              <span className="sr-only sm:not-sr-only">Owned by {server.owner.name}</span>
            </span>
          )
        )}
      </div>
    </div>
  );

  const alerts = (closedMessage || unreadable || onRetryRefresh) && (
    <div className="flex flex-col gap-2 bg-muted px-4 pt-4">
      {onRetryRefresh && (
        <Alert variant="destructive" className="mx-auto max-w-[816px]">
          <AlertDescription className="flex items-center justify-between gap-4">
            Couldn&apos;t refresh this document.
            <Button size="sm" variant="outline" onClick={onRetryRefresh}>
              Retry
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {closedMessage && (
        <Alert variant="destructive" className="mx-auto max-w-[816px]">
          <AlertDescription className="flex items-center justify-between gap-4">
            {closedMessage}
            <Link href="/" className="shrink-0 font-medium underline underline-offset-4">
              Back to all documents
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {unreadable && (
        <Alert variant="destructive" className="mx-auto max-w-[816px]">
          <AlertDescription>This document&apos;s content can&apos;t be displayed.</AlertDescription>
        </Alert>
      )}
    </div>
  );

  return (
    <div className="flex flex-1 flex-col">
      {collab ? (
        <DocBody
          collab={collab}
          header={header}
          user={{ id: account.id, name: account.name, color: account.color }}
          editable={canEdit && !unreadable}
          onContentError={() => setUnreadable(true)}
          onLocalEdit={presence.announceEditing}
        >
          {alerts}
        </DocBody>
      ) : (
        <>
          <div className={STICKY}>{header}</div>
          {alerts}
          {!closedMessage && (
            <p className="flex-1 bg-muted px-4 py-6 text-center text-sm text-muted-foreground">Loading document…</p>
          )}
        </>
      )}
      <ShareDialog
        doc={isOwner && shareOpen ? { id: doc.id, title: server.title, owner: server.owner } : null}
        onOpenChange={setShareOpen}
        onShareCountChange={(_id, count) => onShareCountChange(count)}
      />
    </div>
  );
}

function DocBody({
  collab,
  header,
  children,
  user,
  editable,
  onContentError,
  onLocalEdit,
}: {
  collab: Collab;
  header: ReactNode;
  children: ReactNode;
  user: Viewer;
  editable: boolean;
  onContentError: () => void;
  onLocalEdit: () => void;
}) {
  const [zoom, setZoom] = useState<Zoom>("fit");
  const [inserting, setInserting] = useState(false);
  const [insertError, setInsertError] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  const editor = useEditor(
    {
      extensions: [
        ...extensions,
        Collaboration.configure({ document: collab.ydoc }),
        CollaborationCaret.configure({ provider: collab.provider, user }),
      ],
      immediatelyRender: false,
      enableContentCheck: true,
      onContentError,
      onUpdate: ({ transaction }) => {
        if (!isChangeOrigin(transaction)) onLocalEdit();
      },
      editable,
      editorProps: {
        attributes: { "aria-label": "Document body" },
        // Keeps the caret clear of the sticky header and toolbar.
        scrollMargin: { top: 120, bottom: 16, left: 0, right: 0 },
        scrollThreshold: { top: 120, bottom: 16, left: 0, right: 0 },
      },
    },
    [collab],
  );

  useEffect(() => {
    editor?.setEditable(editable);
  }, [editor, editable]);

  const state = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor && {
        bold: editor.isActive("bold"),
        italic: editor.isActive("italic"),
        underline: editor.isActive("underline"),
        strike: editor.isActive("strike"),
        code: editor.isActive("code"),
        textStyle: TEXT_STYLES.findIndex((s) => s.level > 0 && editor.isActive("heading", { level: s.level })),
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
  const disabled = !editor || !editable;
  // DocBody mounts only on the client after the collab sync, so reading navigator here can't mismatch hydration.
  const mac = /Mac|iPhone|iPad/.test(navigator.userAgent);

  const run = (command: (chain: ChainedCommands) => ChainedCommands) => () => {
    if (editor) command(editor.chain().focus()).run();
  };

  const history: Tool[] = [
    { label: "Undo", icon: Undo2, shortcut: "Mod-Z", disabled: !state?.canUndo, onClick: run((c) => c.undo()) },
    { label: "Redo", icon: Redo2, shortcut: "Mod-Shift-Z", disabled: !state?.canRedo, onClick: run((c) => c.redo()) },
  ];
  const marks: Tool[] = [
    { label: "Bold", icon: Bold, shortcut: "Mod-B", active: !!state?.bold, onClick: run((c) => c.toggleBold()) },
    { label: "Italic", icon: Italic, shortcut: "Mod-I", active: !!state?.italic, onClick: run((c) => c.toggleItalic()) },
    { label: "Underline", icon: Underline, shortcut: "Mod-U", active: !!state?.underline, onClick: run((c) => c.toggleUnderline()) },
    { label: "Strikethrough", icon: Strikethrough, shortcut: "Mod-Shift-S", active: !!state?.strike, onClick: run((c) => c.toggleStrike()) },
    { label: "Inline code", icon: Code, shortcut: "Mod-E", active: !!state?.code, onClick: run((c) => c.toggleCode()) },
  ];
  const lists: Tool[] = [
    { label: "Bullet list", icon: List, shortcut: "Mod-Shift-8", active: !!state?.bulletList, onClick: run((c) => c.toggleBulletList()) },
    { label: "Numbered list", icon: ListOrdered, shortcut: "Mod-Shift-7", active: !!state?.orderedList, onClick: run((c) => c.toggleOrderedList()) },
  ];
  const blocks: Tool[] = [
    { label: "Quote", icon: Quote, shortcut: "Mod-Shift-B", active: !!state?.blockquote, onClick: run((c) => c.toggleBlockquote()) },
    { label: "Code block", icon: SquareCode, shortcut: "Mod-Alt-C", active: !!state?.codeBlock, onClick: run((c) => c.toggleCodeBlock()) },
    { label: "Divider", icon: Minus, onClick: run((c) => c.setHorizontalRule()) },
  ];

  async function insertFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    setInsertError("");
    if (!file || !editor) return;
    if (file.size > MAX_IMPORT_BYTES) {
      setInsertError("Files must be 2 MB or smaller.");
      return;
    }
    setInserting(true);
    try {
      const html = await convertFile(file);
      if (editor.isEditable) editor.chain().focus().insertContent(html).run();
    } catch (err) {
      setInsertError(errorMessage(err));
    } finally {
      setInserting(false);
    }
  }

  const toolClass =
    "grid size-8 place-items-center rounded-md text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 disabled:hover:bg-transparent aria-pressed:bg-primary/10 aria-pressed:text-primary";
  const InsertIcon = inserting ? LoaderCircle : FileUp;

  const buttons = (tools: Tool[]) =>
    tools.map(({ label, icon: Icon, shortcut, active, disabled: toolDisabled, onClick }) => (
      <button
        key={label}
        type="button"
        aria-label={label}
        aria-pressed={active}
        title={shortcut ? `${label} (${formatShortcut(shortcut, mac)})` : label}
        disabled={disabled || toolDisabled}
        onClick={onClick}
        className={toolClass}
      >
        <Icon aria-hidden className="size-4" />
      </button>
    ));

  const selectClass =
    "h-8 rounded-md bg-transparent px-1.5 text-sm text-foreground/80 outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring/50 disabled:opacity-40 disabled:hover:bg-transparent";
  const textStyle = Math.max(0, state?.textStyle ?? 0);

  const groups: ReactNode[] = [
    buttons(history),
    <select
      key="zoom"
      aria-label="Zoom"
      title="Zoom"
      value={ZOOMS.indexOf(zoom)}
      onChange={(e) => setZoom(ZOOMS[Number(e.target.value)])}
      className={selectClass}
    >
      {ZOOMS.map((z, i) => (
        <option key={i} value={i}>
          {z === "fit" ? "Fit" : `${Math.round(z * 100)}%`}
        </option>
      ))}
    </select>,
    <select
      key="style"
      aria-label="Text style"
      title="Text style"
      value={textStyle}
      disabled={disabled}
      onChange={(e) => {
        const { level } = TEXT_STYLES[Number(e.target.value)];
        run((c) => (level === 0 ? c.setParagraph() : c.setHeading({ level })))();
      }}
      className={cn(selectClass, "w-32")}
    >
      {TEXT_STYLES.map((s, i) => (
        <option key={s.label} value={i} title={`${s.label} (${formatShortcut(s.shortcut, mac)})`}>
          {s.label}
        </option>
      ))}
    </select>,
    buttons(marks),
    buttons(lists),
    buttons(blocks),
    <Fragment key="insert">
      <input ref={fileInput} type="file" accept=".txt,.md,.docx" hidden onChange={insertFile} />
      <button
        type="button"
        aria-label="Insert from file"
        title="Insert from file (.txt, .md, .docx, up to 2 MB)"
        disabled={disabled || inserting}
        onClick={() => fileInput.current?.click()}
        className={toolClass}
      >
        <InsertIcon aria-hidden className={cn("size-4", inserting && "animate-spin")} />
      </button>
    </Fragment>,
  ];

  return (
    <>
      <div className={STICKY}>
        {header}
        <div role="toolbar" aria-label="Formatting" className="flex flex-wrap items-center gap-0.5 border-t px-3 py-1">
          {groups.map((group, i) => (
            <Fragment key={i}>
              {i > 0 && <span aria-hidden className="mx-1 h-5 w-px bg-border" />}
              {group}
            </Fragment>
          ))}
        </div>
        {insertError && (
          <div className="border-t bg-muted px-4 py-2">
            <Alert variant="destructive" className="mx-auto max-w-[816px]">
              <AlertDescription>{insertError}</AlertDescription>
              <AlertAction>
                <Button variant="ghost" size="icon-xs" aria-label="Dismiss" onClick={() => setInsertError("")}>
                  <X />
                </Button>
              </AlertAction>
            </Alert>
          </div>
        )}
      </div>
      {children}

      <div className="flex-1 overflow-x-auto bg-muted px-4 py-6">
        <div
          className="doc-pages relative mx-auto [container-type:inline-size]"
          style={{ "--pages": pages, width: zoom === "fit" ? `min(${PAGE_PX}px, 100%)` : `${PAGE_PX * zoom}px` } as CSSProperties}
        >
          {Array.from({ length: pages }, (_, i) => (
            <div
              key={i}
              aria-hidden
              className="absolute inset-x-0 h-[calc(var(--u)*11)] bg-card shadow-sm ring-1 ring-foreground/10"
              style={{ top: `calc(${i} * (var(--u) * 11 + 16px))` }}
            >
              <span className="absolute right-(--u) bottom-[calc(var(--u)*0.4)] text-[length:calc(var(--u)*0.125)] text-muted-foreground tabular-nums">
                {i + 1}
              </span>
            </div>
          ))}
          <EditorContent editor={editor} className="relative" />
        </div>
      </div>
    </>
  );
}
