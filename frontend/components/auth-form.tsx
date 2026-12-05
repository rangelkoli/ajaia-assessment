"use client";

import Link from "next/link";
import { useId, useState, type FormEvent } from "react";
import { ChevronDown, Eye, EyeOff } from "lucide-react";
import { api, saveSession } from "@/lib/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { AuthShell } from "@/components/auth-shell";
import { Button } from "@/components/ui/button";
import { CardContent, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from "@/components/ui/input-group";
import { Separator } from "@/components/ui/separator";

export function AuthForm({ mode }: { mode: "login" | "signup" }) {
  const id = useId();
  const headingId = `${id}-heading`;
  const nameId = `${id}-name`;
  const emailId = `${id}-email`;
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
    <AuthShell labelledBy={headingId}>
      <CardHeader>
        <CardTitle>
          <h1 id={headingId} className="text-2xl font-semibold tracking-tight">{title}</h1>
        </CardTitle>
      </CardHeader>
      <CardContent>
        <form method="post" onSubmit={submit} aria-busy={pending}>
          <FieldGroup>
            {isSignup && (
              <Field>
                <FieldLabel htmlFor={nameId}>Name</FieldLabel>
                <Input id={nameId} name="name" autoComplete="name" maxLength={100} className="h-10" required />
              </Field>
            )}
            <Field>
              <FieldLabel htmlFor={emailId}>Email</FieldLabel>
              <Input
                id={emailId}
                name="email"
                type="email"
                autoComplete="username"
                maxLength={254}
                className="h-10"
                required
              />
            </Field>
            <Field>
              <FieldLabel htmlFor={passwordId}>Password</FieldLabel>
              <InputGroup className="h-10">
                <InputGroupInput
                  id={passwordId}
                  name="password"
                  type={showPassword ? "text" : "password"}
                  autoComplete={isSignup ? "new-password" : "current-password"}
                  minLength={isSignup ? 8 : undefined}
                  maxLength={128}
                  aria-describedby={isSignup ? hintId : undefined}
                  required
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupButton
                    size="icon-sm"
                    aria-controls={passwordId}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    onClick={() => setShowPassword(!showPassword)}
                  >
                    {showPassword ? <EyeOff /> : <Eye />}
                  </InputGroupButton>
                </InputGroupAddon>
              </InputGroup>
              {isSignup && <FieldDescription id={hintId}>Use at least 8 characters.</FieldDescription>}
            </Field>
            {error && (
              <Alert variant="destructive">
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}
            <Button type="submit" size="lg" className="h-10 w-full" disabled={pending}>
              {pending ? (isSignup ? "Creating account…" : "Signing in…") : title}
            </Button>
          </FieldGroup>
        </form>
      </CardContent>
      <CardFooter className="flex-col items-stretch gap-4">
        <p className="text-sm text-muted-foreground">
          {isSignup ? "Already have an account?" : "New to Ajaia Docs?"}{" "}
          <Link href={isSignup ? "/login" : "/signup"} className="font-medium text-primary underline underline-offset-4">
            {isSignup ? "Sign in" : "Create an account"}
          </Link>
        </p>
        {!isSignup && demoPassword && (
          <>
            <Separator />
            <Collapsible>
              <CollapsibleTrigger
                render={<Button variant="ghost" size="sm" className="-ml-2.5 text-primary" />}
                className="group"
              >
                Demo accounts
                <ChevronDown className="transition-transform group-data-panel-open:rotate-180" />
              </CollapsibleTrigger>
              <CollapsibleContent className="space-y-2 pt-2 text-sm text-muted-foreground">
                <ul>
                  <li>alice@ajaia.test</li>
                  <li>bob@ajaia.test</li>
                  <li>carol@ajaia.test</li>
                </ul>
                <p className="break-all">
                  Shared password <code className="font-mono text-foreground">{demoPassword}</code>
                </p>
              </CollapsibleContent>
            </Collapsible>
          </>
        )}
      </CardFooter>
    </AuthShell>
  );
}
