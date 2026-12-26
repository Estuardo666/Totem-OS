"use client";

import { useEffect, useRef, useState } from "react";
import { signIn } from "next-auth/react";
import { Loader2 } from "lucide-react";
import { requestLoginCode } from "@/actions/login-code-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const CODE_LENGTH = 6;
/** Espera entre un código y el siguiente: el anterior suele venir en camino. */
const RESEND_SECONDS = 30;

interface LoginCodeFormProps {
  email: string;
  /** El servidor también lo envía por correo; si no, solo a dispositivos con Totem. */
  byEmail: boolean;
  callbackUrl: string;
  onBack: () => void;
}

/** Segundo paso del acceso con código: escribirlo o pedir otro. */
export function LoginCodeForm({ email, byEmail, callbackUrl, onBack }: LoginCodeFormProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [isChecking, setIsChecking] = useState(false);
  const [isSending, setIsSending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(RESEND_SECONDS);
  const isWaiting = secondsLeft > 0;

  useEffect(() => {
    if (!isWaiting) return;
    const timer = window.setInterval(() => setSecondsLeft((seconds) => seconds - 1), 1000);
    return () => window.clearInterval(timer);
  }, [isWaiting]);

  const verify = async (value: string) => {
    if (isChecking) return;
    setIsChecking(true);
    setError("");
    setNotice("");
    const result = await signIn("login-code", { email, code: value, redirect: false }).catch(() => null);
    if (result?.ok && !result.error) {
      // Sin apagar la espera: la página se va a otra ruta.
      window.location.href = callbackUrl;
      return;
    }
    setIsChecking(false);
    setCode("");
    setError(result ? "Ese código no es correcto o ya venció. Revisa el último que recibiste." : "Sin conexión. Inténtalo de nuevo.");
    window.requestAnimationFrame(() => inputRef.current?.focus());
  };

  const resend = async () => {
    setIsSending(true);
    setError("");
    const result = await requestLoginCode(email).catch(() => null);
    setIsSending(false);
    if (!result?.success) {
      setError(result?.error ?? "Sin conexión. Inténtalo de nuevo.");
      return;
    }
    setCode("");
    setNotice("Enviamos otro código. El anterior ya no sirve.");
    setSecondsLeft(RESEND_SECONDS);
    inputRef.current?.focus();
  };

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (code.length === CODE_LENGTH) void verify(code);
        else setError(`El código tiene ${CODE_LENGTH} números.`);
      }}
      className="space-y-5"
    >
      <p id="login-code-help" className="text-sm text-muted-foreground">
        Si <span className="font-medium text-foreground">{email}</span> tiene cuenta, el código llega{" "}
        {byEmail ? "a tu correo y como notificación a los dispositivos donde ya usas Totem" : "como notificación a los dispositivos donde ya usas Totem"}.
        Vence en 10 minutos.
      </p>

      <div className="space-y-1.5">
        <Label htmlFor="login-code" className="text-sm font-medium">Código de {CODE_LENGTH} números</Label>
        <Input
          ref={inputRef}
          id="login-code"
          autoFocus
          inputMode="numeric"
          autoComplete="one-time-code"
          placeholder="000000"
          value={code}
          disabled={isChecking}
          aria-invalid={Boolean(error)}
          aria-describedby={error ? "login-code-error" : "login-code-help"}
          onChange={(event) => {
            // Acepta lo pegado con espacios ("482 913").
            const next = event.target.value.replace(/\D/g, "").slice(0, CODE_LENGTH);
            setCode(next);
            setError("");
            if (next.length === CODE_LENGTH && next !== code) void verify(next);
          }}
          className="h-14 text-center text-2xl font-semibold tabular-nums tracking-[0.35em] placeholder:font-normal placeholder:text-muted-foreground/40"
        />
        <p id="login-code-error" role="alert" className="min-h-4 text-xs text-destructive">{error}</p>
      </div>

      <Button type="submit" size="lg" disabled={isChecking} className="w-full bg-foreground text-background hover:bg-foreground/85">
        {isChecking ? <><Loader2 className="animate-spin" />Entrando…</> : "Entrar"}
      </Button>

      <div className="grid gap-2 sm:grid-cols-2">
        <Button type="button" variant="outline" size="lg" disabled={isWaiting || isSending || isChecking} onClick={() => void resend()}>
          {isSending ? "Enviando…" : isWaiting ? `Pedir otro (${secondsLeft} s)` : "Pedir otro"}
        </Button>
        <Button type="button" variant="ghost" size="lg" disabled={isChecking} onClick={onBack}>Volver</Button>
      </div>
      <p role="status" className="text-center text-xs text-muted-foreground">{notice}</p>
    </form>
  );
}
