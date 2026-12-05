"use client";

import { useState } from "react";
import { clearToken } from "@/lib/api";
import { useMe } from "@/lib/useMe";
import { AuthShell } from "@/components/auth-shell";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";

export default function Home() {
  const state = useMe();
  const [logoutError, setLogoutError] = useState("");

  function logout() {
    try {
      clearToken();
      window.location.replace("/login");
    } catch {
      setLogoutError("Could not clear your session. Allow browser storage and try again.");
    }
  }

  return (
    <AuthShell labelledBy="home-heading">
      <CardHeader>
        <CardTitle>
          <h1 id="home-heading" className="text-2xl font-semibold tracking-tight">Your account</h1>
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        {state.kind === "loading" && (
          <p role="status" className="text-sm text-muted-foreground">Checking your session…</p>
        )}
        {state.kind === "error" && (
          <>
            <Alert variant="destructive">
              <AlertDescription>{state.message}</AlertDescription>
            </Alert>
            <Button size="lg" className="h-10 w-full" onClick={() => window.location.reload()}>Try again</Button>
          </>
        )}
        {state.kind === "ready" && (
          <>
            <div className="break-words">
              <p className="font-medium">{state.account.name}</p>
              <p className="text-sm text-muted-foreground">{state.account.email}</p>
            </div>
            {logoutError && (
              <Alert variant="destructive">
                <AlertDescription>{logoutError}</AlertDescription>
              </Alert>
            )}
            <Button size="lg" className="h-10 w-full" onClick={logout}>Log out</Button>
          </>
        )}
      </CardContent>
    </AuthShell>
  );
}
