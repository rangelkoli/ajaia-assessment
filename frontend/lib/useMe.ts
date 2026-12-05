"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { api, ApiError, getToken, parseAccount, type Account } from "./api";

type AccountState =
  | { kind: "loading" }
  | { kind: "ready"; account: Account }
  | { kind: "error"; message: string };

export function useMe(): AccountState {
  const router = useRouter();
  const [state, setState] = useState<AccountState>({ kind: "loading" });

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
        setState({
          kind: "error",
          message: error instanceof Error ? error.message : "Could not load your account.",
        });
      });

    return () => controller.abort();
  }, [router]);

  return state;
}
