import { isChangeOrigin } from "@tiptap/extension-collaboration";
import { Extension, type Editor } from "@tiptap/react";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";

type PaginationState = { pushes: DecorationSet; pages: number };
type Unit = { top: number; height: number };

const key = new PluginKey<PaginationState>("pagination");
const PAGE_GAP = 16;

// ponytail: block-level, not line-level, splitting. A paragraph moves whole to the next page, and a
// single textblock taller than one page overflows into the gap. Measuring is O(n) getBoundingClientRect
// per edit; go incremental if docs get huge.
function layout(units: Unit[], inch: number) {
  const period = inch * 11 + PAGE_GAP;
  const content = inch * 9;
  const pushes: number[] = [];
  let shift = 0;
  let bottom = 0;
  for (const { top: naturalTop, height } of units) {
    const top = naturalTop + shift;
    const k = Math.floor(top / period);
    const end = k * period + content;
    const startsInGap = top >= end;
    const crossesEnd = top + height > end && height <= content && top > k * period + 0.5;
    const push = startsInGap || crossesEnd ? (k + 1) * period - top : 0;
    pushes.push(push);
    shift += push;
    bottom = Math.max(bottom, top + push + height);
  }
  return { pushes, pages: Math.max(1, Math.floor((bottom - 0.5) / period) + 1) };
}

function measure(view: EditorView, scroll: boolean) {
  const box = view.dom.getBoundingClientRect();
  if (box.width === 0) return;
  const inch = box.width / 8.5;
  const origin = box.top + inch;

  const positions: number[] = [];
  view.state.doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    positions.push(pos);
    return false;
  });

  const current: number[] = [];
  const units: Unit[] = [];
  let pushedAbove = 0;
  for (const pos of positions) {
    const el = view.nodeDOM(pos) as HTMLElement;
    // A mapped node decoration can stretch over both halves of a split node, so the DOM, not the
    // decoration set, says which padding is actually rendered.
    const push = parseFloat(el.style.paddingTop) || 0;
    const rect = el.getBoundingClientRect();
    current.push(push);
    units.push({ top: rect.top - origin - pushedAbove, height: rect.height - push });
    pushedAbove += push;
  }

  const next = layout(units, inch);
  const changed =
    next.pages !== key.getState(view.state)?.pages || next.pushes.some((push, i) => Math.abs(push - current[i]) >= 1);
  if (!changed) return;

  const pushes = DecorationSet.create(
    view.state.doc,
    positions.flatMap((pos, i) => {
      const push = next.pushes[i];
      if (!push) return [];
      const node = view.state.doc.nodeAt(pos)!;
      return [Decoration.node(pos, pos + node.nodeSize, { style: `padding-top: ${push}px` })];
    }),
  );
  const tr = view.state.tr.setMeta(key, { pushes, pages: next.pages }).setMeta("addToHistory", false);
  view.dispatch(scroll && view.hasFocus() ? tr.scrollIntoView() : tr);
}

export const Pagination = Extension.create({
  name: "pagination",

  addProseMirrorPlugins() {
    // A collaborator's edit can move page breaks; that must not pull this reader back to their caret.
    let remoteEdit = false;
    return [
      new Plugin<PaginationState>({
        key,
        appendTransaction: (trs) => {
          for (const tr of trs) if (tr.docChanged) remoteEdit = isChangeOrigin(tr);
          return null;
        },
        state: {
          init: () => ({ pushes: DecorationSet.empty, pages: 1 }),
          apply: (tr, value) => {
            const meta = tr.getMeta(key) as PaginationState | undefined;
            if (meta) return meta;
            return tr.docChanged ? { pushes: value.pushes.map(tr.mapping, tr.doc), pages: value.pages } : value;
          },
        },
        props: {
          decorations: (state) => key.getState(state)?.pushes,
        },
        view: (view) => {
          let pending = false;
          const schedule = () => {
            if (pending) return;
            pending = true;
            // A microtask runs after this dispatch settles but before paint, so a push never flashes.
            queueMicrotask(() => {
              pending = false;
              if (!view.isDestroyed) measure(view, !remoteEdit);
              remoteEdit = false;
            });
          };
          const observer = new ResizeObserver(schedule);
          observer.observe(view.dom);
          document.fonts?.ready.then(schedule);
          return {
            update: (view, prev) => {
              if (view.state.doc !== prev.doc || key.getState(view.state) !== key.getState(prev)) schedule();
            },
            destroy: () => observer.disconnect(),
          };
        },
      }),
    ];
  },
});

export const pageCount = (editor: Editor) => key.getState(editor.state)?.pages ?? 1;
