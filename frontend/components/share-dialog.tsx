"use client";

import { useEffect, useEffectEvent, useRef, useState, type FormEvent } from "react";
import { addShare, ApiError, listShares, removeShare, type Account, type ShareRecipient } from "@/lib/api";
import { initials } from "@/lib/format";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";

type ShareDialogDoc = {
  id: number;
  title: string;
  owner: Account;
};

type ShareDialogProps = {
  doc: ShareDialogDoc | null;
  onOpenChange: (open: boolean) => void;
  onShareCountChange?: (docId: number, count: number) => void;
};

type LoadState =
  | { kind: "loading" }
  | { kind: "ready"; shares: ShareRecipient[] }
  | { kind: "error"; message: string };

type InviteState =
  | { kind: "idle" }
  | { kind: "submitting" }
  | { kind: "error"; message: string };

export function ShareDialog({ doc, onOpenChange, onShareCountChange }: ShareDialogProps) {
  const [closingDoc, setClosingDoc] = useState<ShareDialogDoc | null>(null);
  if (doc !== null && (closingDoc === null || closingDoc.id !== doc.id || closingDoc.title !== doc.title)) {
    setClosingDoc(doc);
  }
  const activeDoc = doc ?? closingDoc;

  return (
    <Dialog
      open={doc !== null}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(open) => {
        if (!open && doc === null) setClosingDoc(null);
      }}
    >
      <DialogContent className="sm:max-w-md">
        {activeDoc !== null && (
          <ShareDialogBody key={activeDoc.id} doc={activeDoc} onShareCountChange={onShareCountChange} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function ShareDialogBody({
  doc,
  onShareCountChange,
}: {
  doc: ShareDialogDoc;
  onShareCountChange?: (docId: number, count: number) => void;
}) {
  const [load, setLoad] = useState<LoadState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [email, setEmail] = useState("");
  const [invite, setInvite] = useState<InviteState>({ kind: "idle" });
  const [removingIds, setRemovingIds] = useState<Set<number>>(() => new Set());
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const sharesRef = useRef<ShareRecipient[] | null>(null);

  const notifyShareCount = useEffectEvent((count: number) => {
    onShareCountChange?.(doc.id, count);
  });

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    sharesRef.current = load.kind === "ready" ? load.shares : null;
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    listShares(doc.id, controller.signal)
      .then((shares) => {
        if (controller.signal.aborted) return;
        sharesRef.current = shares;
        setLoad({ kind: "ready", shares });
        notifyShareCount(shares.length);
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        sharesRef.current = null;
        setLoad({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not load collaborators.",
        });
      });
    return () => controller.abort();
  }, [doc.id, attempt]);

  function syncCountFallback() {
    void listShares(doc.id)
      .then((shares) => onShareCountChange?.(doc.id, shares.length))
      .catch(() => {});
  }

  function retryLoad() {
    setLoad({ kind: "loading" });
    setAttempt((n) => n + 1);
  }

  async function handleInvite(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const trimmed = email.trim();
    if (!trimmed || invite.kind === "submitting") return;

    setInvite({ kind: "submitting" });
    setRemoveError(null);
    setNotice(null);

    try {
      const recipient = await addShare(doc.id, trimmed);
      const currentShares = sharesRef.current;
      if (currentShares !== null) {
        const next = [recipient, ...currentShares.filter((item) => item.user.id !== recipient.user.id)];
        sharesRef.current = next;
        onShareCountChange?.(doc.id, next.length);
        if (mountedRef.current) setLoad({ kind: "ready", shares: next });
      } else if (mountedRef.current) {
        setLoad({ kind: "loading" });
        setAttempt((n) => n + 1);
      } else {
        syncCountFallback();
      }
      if (mountedRef.current) {
        setEmail("");
        setInvite({ kind: "idle" });
        setNotice(`Shared with ${recipient.user.name}.`);
      }
    } catch (error: unknown) {
      if (mountedRef.current) {
        setInvite({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not share this document.",
        });
      }
    }
  }

  async function handleRemove(recipient: ShareRecipient) {
    const userId = recipient.user.id;
    setInvite((current) => (current.kind === "error" ? { kind: "idle" } : current));
    setRemoveError(null);
    setNotice(null);
    setRemovingIds((prev) => new Set(prev).add(userId));

    try {
      try {
        await removeShare(doc.id, userId);
      } catch (error: unknown) {
        if (!(error instanceof ApiError && error.status === 404 && error.message === "Share not found")) {
          throw error;
        }
      }
      const currentShares = sharesRef.current;
      if (currentShares !== null) {
        const next = currentShares.filter((item) => item.user.id !== userId);
        sharesRef.current = next;
        onShareCountChange?.(doc.id, next.length);
        if (mountedRef.current) setLoad({ kind: "ready", shares: next });
      } else if (!mountedRef.current) {
        syncCountFallback();
      }
      if (mountedRef.current) {
        setNotice(`Removed ${recipient.user.name}.`);
      }
    } catch (error: unknown) {
      if (mountedRef.current) {
        setRemoveError(error instanceof Error ? error.message : `Could not remove ${recipient.user.name}.`);
      }
    } finally {
      if (mountedRef.current) {
        setRemovingIds((prev) => {
          const next = new Set(prev);
          next.delete(userId);
          return next;
        });
      }
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle className="truncate pr-6 leading-snug">
          Share “{doc.title || "Untitled"}”
        </DialogTitle>
        <DialogDescription>
          Invite collaborators by email. Anyone with access can edit this document.
        </DialogDescription>
      </DialogHeader>

      <form onSubmit={handleInvite} className="grid gap-2">
        <div className="flex items-center gap-2">
          <Input
            type="email"
            aria-label="Email address"
            placeholder="colleague@ajaia.test"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
          <Button type="submit" disabled={invite.kind === "submitting"}>
            {invite.kind === "submitting" ? "Sharing…" : "Share"}
          </Button>
        </div>
        {invite.kind === "error" && (
          <Alert variant="destructive">
            <AlertDescription>{invite.message}</AlertDescription>
          </Alert>
        )}
        {notice && (
          <p role="status" aria-live="polite" className="text-xs font-medium text-primary">
            {notice}
          </p>
        )}
      </form>

      <Separator />

      <div className="grid gap-3">
        <h3 className="text-xs font-medium text-muted-foreground">People with access</h3>

        <div className="flex items-center justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3">
            <span
              aria-hidden
              className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-medium text-white"
              style={{ backgroundColor: doc.owner.color }}
            >
              {initials(doc.owner.name)}
            </span>
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{doc.owner.name} (you)</p>
              <p className="truncate text-xs text-muted-foreground">{doc.owner.email}</p>
            </div>
          </div>
          <Badge variant="secondary" className="bg-primary/10 text-primary">
            Owner
          </Badge>
        </div>

        {load.kind === "loading" && (
          <p role="status" className="text-xs text-muted-foreground">
            Loading collaborators…
          </p>
        )}

        {load.kind === "error" && (
          <Alert variant="destructive">
            <AlertDescription className="flex items-center justify-between gap-3">
              <span>{load.message}</span>
              <Button type="button" size="sm" variant="outline" onClick={retryLoad}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        )}

        {load.kind === "ready" && load.shares.length === 0 && (
          <p className="text-xs text-muted-foreground">Only you have access right now.</p>
        )}

        {load.kind === "ready" && load.shares.length > 0 && (
          <ul className="grid max-h-60 gap-3 overflow-y-auto pr-1">
            {load.shares.map((recipient) => (
              <li key={recipient.user.id} className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span
                    aria-hidden
                    className="grid size-8 shrink-0 place-items-center rounded-full text-xs font-medium text-white"
                    style={{ backgroundColor: recipient.user.color }}
                  >
                    {initials(recipient.user.name)}
                  </span>
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium">{recipient.user.name}</p>
                    <p className="truncate text-xs text-muted-foreground">{recipient.user.email}</p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs text-muted-foreground">Can edit</span>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={removingIds.has(recipient.user.id)}
                    onClick={() => handleRemove(recipient)}
                    aria-label={`Remove ${recipient.user.name}`}
                  >
                    Remove
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        )}

        {removeError && (
          <Alert variant="destructive">
            <AlertDescription>{removeError}</AlertDescription>
          </Alert>
        )}
      </div>
    </>
  );
}
