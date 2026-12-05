import { createDocument, type JSONContent } from "@tiptap/react";
import type { Schema } from "@tiptap/pm/model";
import { prosemirrorToYXmlFragment } from "@tiptap/y-tiptap";
import { WebsocketProvider } from "y-websocket";
import * as Y from "yjs";

const WS_URL = process.env.NEXT_PUBLIC_WS_URL || "ws://localhost:8000/ws";
const FIELD = "default";
// Every client seeds as this client id, so concurrent seeds are byte-identical updates that Yjs dedupes.
const SEED_CLIENT_ID = 1;

export type Collab = { ydoc: Y.Doc; provider: WebsocketProvider };

export function openCollab(documentId: number, token: string, ydoc: Y.Doc): Collab {
  // The token rides as a subprotocol so it stays out of URLs and access logs.
  const provider = new WebsocketProvider(`${WS_URL.replace(/\/$/, "")}/collab`, String(documentId), ydoc, {
    protocols: ["ajaia.collab", token],
  });
  return { ydoc, provider };
}

/** Fills an empty doc from the REST seed. Throws when the seed doesn't fit the schema. */
export function seed(ydoc: Y.Doc, schema: Schema, content: string | JSONContent): void {
  if (ydoc.getXmlFragment(FIELD).length > 0) return;
  const scratch = new Y.Doc();
  scratch.clientID = SEED_CLIENT_ID;
  prosemirrorToYXmlFragment(
    createDocument(content, schema, {}, { errorOnInvalidContent: true }),
    scratch.getXmlFragment(FIELD),
  );
  Y.applyUpdate(ydoc, Y.encodeStateAsUpdate(scratch));
  scratch.destroy();
}
