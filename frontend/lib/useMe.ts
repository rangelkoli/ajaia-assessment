"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, getToken, parseAccount, TOKEN_KEY, type Account } from "./api";

type AccountState =
  | { kind: "loading" }
  | { kind: "ready"; account: Account }
  | { kind: "error"; message: string };

export function useMe(): AccountState {
  const router = useRouter();
  const [state, setState] = useState<AccountState>({ kind: "loading" });

  // Pages kept alive in Activity hold the previous account's data; a full reload discards them.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === TOKEN_KEY) window.location.reload();
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (!getToken()) {
      router.replace("/login");
      return;
    }

    const controller = new AbortController();
    api("/me", { signal: controller.signal })
      .then(parseAccount)
      .then((account) => {
        if (!controller.signal.aborted) setState({ kind: "ready", account });
      })
      .catch((error: unknown) => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 401 && !getToken()) return;
        // A failed refetch on Activity show keeps the loaded account so the page's draft survives.
        setState((current) =>
          current.kind === "ready"
            ? current
            : { kind: "error", message: error instanceof Error ? error.message : "Could not load your account." },
        );
      });

    return () => controller.abort();
  }, [router]);

  return state;
}
