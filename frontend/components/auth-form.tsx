"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { api, saveSession } from "@/lib/api";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const id = useId();
  const headingId = `${id}-heading`;
  const passwordId = `${id}-password`;
  const hintId = `${id}-hint`;
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const isSignup = mode === "signup";
  const title = isSignup ? "Create an account" : "Sign in";
  const demoPassword = process.env.NEXT_PUBLIC_DEMO_PASSWORD ?? "ajaia-demo-2026";

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return;

    setError("");
    setPending(true);
    const form = event.currentTarget;
    const data = new FormData(form);
    const credentials = { email: data.get("email"), password: data.get("password") };

    try {
      const session = await api(`/auth/${mode}`, {
        method: "POST",
        json: isSignup ? { ...credentials, name: data.get("name") } : credentials,
      });
      saveSession(session);
      form.reset();
      window.location.replace("/");
    } catch (error) {
      setError(error instanceof Error ? error.message : "Something went wrong. Try again.");
      setPending(false);
    }
  }

  return (
    <main className="auth-shell">
      <section className="auth-column" aria-labelledby={headingId}>
        <p className="auth-brand">Ajaia Docs</p>
        <h1 id={headingId}>{title}</h1>
        <form method="post" onSubmit={submit} className="auth-form" aria-busy={pending}>
          {isSignup && (
            <label className="auth-field">
              Name
              <input name="name" autoComplete="name" maxLength={100} required />
            </label>
          )}
          <label className="auth-field">
            Email
            <input name="email" type="email" autoComplete="username" maxLength={254} required />
          </label>
          <div className="auth-field">
            <label htmlFor={passwordId}>Password</label>
            <div className="auth-password">
              <input
                id={passwordId}
                name="password"
                type={showPassword ? "text" : "password"}
                autoComplete={isSignup ? "new-password" : "current-password"}
                minLength={isSignup ? 8 : undefined}
                maxLength={128}
                aria-describedby={isSignup ? hintId : undefined}
                required
              />
              <button
                type="button"
                aria-controls={passwordId}
                aria-label={showPassword ? "Hide password" : "Show password"}
                onClick={() => setShowPassword(!showPassword)}
              >
                {showPassword ? "Hide" : "Show"}
              </button>
            </div>
            {isSignup && <p id={hintId} className="auth-muted">Use at least 8 characters.</p>}
          </div>
          {error && <p className="auth-error" role="alert">{error}</p>}
          <button className="auth-primary" disabled={pending}>
            {pending ? (isSignup ? "Creating account…" : "Signing in…") : title}
          </button>
        </form>
        <p className="auth-switch">
          {isSignup ? "Already have an account?" : "New to Ajaia Docs?"}{" "}
          <Link href={isSignup ? "/login" : "/signup"}>
            {isSignup ? "Sign in" : "Create an account"}
          </Link>
        </p>
        {!isSignup && demoPassword && (
          <details className="auth-demo">
            <summary>Demo accounts</summary>
            <ul>
              <li>alice@ajaia.test</li>
              <li>bob@ajaia.test</li>
              <li>carol@ajaia.test</li>
            </ul>
            <p>Shared password <code>{demoPassword}</code></p>
          </details>
        )}
      </section>
    </main>
  );
}
