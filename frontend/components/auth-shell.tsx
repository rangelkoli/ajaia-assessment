import type { ReactNode } from "react";
import { Card } from "@/components/ui/card";

export function AuthShell({ labelledBy, children }: { labelledBy: string; children: ReactNode }) {
  return (
    <main className="flex flex-1 flex-col items-center bg-muted/40 px-5 pt-[clamp(3rem,14vh,8rem)] pb-12">
      <p className="mb-4 w-full max-w-sm font-bold text-primary">Ajaia Docs</p>
      <Card className="w-full max-w-sm" aria-labelledby={labelledBy}>
        {children}
      </Card>
    </main>
  );
}
