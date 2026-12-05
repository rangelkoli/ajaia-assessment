"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { clearToken } from "@/lib/api";
import { useMe } from "@/lib/useMe";

export default function Home() {
  const router = useRouter();
  const state = useMe();
  const [logoutError, setLogoutError] = useState("");

  function logout() {
    try {
      clearToken();
      router.replace("/login");
    } catch {
      setLogoutError("Could not clear your session. Allow browser storage and try again.");
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-column" aria-labelledby="home-heading">
        <p className="auth-brand">Ajaia Docs</p>
        <h1 id="home-heading">Your account</h1>
        {state.kind === "loading" && <p role="status">Checking your session…</p>}
        {state.kind === "error" && (
          <>
            <p className="auth-error" role="alert">{state.message}</p>
            <button className="auth-primary" onClick={() => window.location.reload()}>Try again</button>
          </>
        )}
        {state.kind === "ready" && (
          <>
            <div className="auth-profile">
              <p>{state.account.name}</p>
              <p className="auth-muted">{state.account.email}</p>
            </div>
            {logoutError && <p className="auth-error" role="alert">{logoutError}</p>}
            <button className="auth-primary" onClick={logout}>Log out</button>
          </>
        )}
      </section>
    </main>
  );
}
