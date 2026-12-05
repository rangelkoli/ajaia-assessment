import { initials } from "@/lib/format";
import type { Viewer } from "@/lib/presence";

const MAX_AVATARS = 4;

const firstName = (name: string) => name.trim().split(/\s+/)[0];

export function PresenceAvatars({ viewers, editing }: { viewers: Viewer[]; editing: ReadonlySet<number> }) {
  if (viewers.length === 0) return null;
  const shown = viewers.slice(0, MAX_AVATARS);
  const hidden = viewers.slice(MAX_AVATARS);
  const editor = viewers.find((viewer) => editing.has(viewer.id));
  const label =
    viewers.length === 1
      ? `${firstName(viewers[0].name)} is ${editor ? "editing" : "viewing"}`
      : editor
        ? `${firstName(editor.name)} is editing +${viewers.length - 1}`
        : `${viewers.length} others here`;

  return (
    <div className="flex min-w-0 items-center gap-2">
      <div className="flex -space-x-1.5">
        {shown.map((viewer) => {
          const title = `${viewer.name} · ${editing.has(viewer.id) ? "editing" : "viewing"}`;
          return (
            <span
              key={viewer.id}
              role="img"
              aria-label={title}
              title={title}
              className="relative grid size-6 shrink-0 place-items-center rounded-full text-[10px] font-medium text-white ring-2 ring-background"
              style={{ backgroundColor: viewer.color }}
            >
              {editing.has(viewer.id) && (
                <span
                  aria-hidden
                  className="absolute -inset-[3px] rounded-full border-2 motion-safe:animate-pulse"
                  style={{ borderColor: viewer.color }}
                />
              )}
              <span aria-hidden>{initials(viewer.name)}</span>
            </span>
          );
        })}
        {hidden.length > 0 && (
          <span
            title={hidden.map((viewer) => viewer.name).join(", ")}
            className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-[10px] font-medium text-muted-foreground ring-2 ring-background"
          >
            +{hidden.length}
          </span>
        )}
      </div>
      <span aria-live="polite" className="sr-only truncate text-xs text-muted-foreground sm:not-sr-only">
        {label}
      </span>
    </div>
  );
}
