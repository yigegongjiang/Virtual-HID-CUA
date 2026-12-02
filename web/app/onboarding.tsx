// First-run face of the dashboard: a public landing + a LIVE quickstart whose
// steps light up from the real health probe (server reachable, helper ready) and
// the stored API key. Shown only before the user has entered the console
// (see home.tsx). The CLI/helper steps can't be probed before the server is up,
// so they read as ordered instructions that auto-check once the system comes
// online; the connection itself (step 3) and the key (step 4) are detected live.

import { useState, type ReactNode } from "react";
import {
  ArrowRight,
  Check,
  Copy,
  Cpu,
  ExternalLink,
  Eye,
  Loader2,
  MousePointer2,
  ShieldCheck,
  TriangleAlert,
} from "lucide-react";

import type { HealthReport } from "~/lib/types";

const REPO_URL = "https://github.com/yigegongjiang/Virtual-HID-CUA";
const INSTALL_CMD =
  "curl -fsSL https://raw.githubusercontent.com/yigegongjiang/Virtual-HID-CUA/main/install.sh | bash";

/* ── Copyable command (shared with Settings ▸ Install & manage) ─────────── */

export function CommandBlock({ command }: { command: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      /* clipboard blocked (insecure context) — the command is still selectable */
    }
  };
  return (
    <div className="flex items-center gap-2 rounded-lg border border-line bg-inset px-3 py-2">
      <span className="select-none text-faint">$</span>
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-[12.5px] text-fg/90">{command}</code>
      <button
        onClick={copy}
        title={copied ? "Copied" : "Copy"}
        className="grid size-7 shrink-0 place-items-center rounded-md text-faint transition hover:bg-surface-hover hover:text-fg"
      >
        {copied ? <Check size={14} className="text-success" /> : <Copy size={14} />}
      </button>
    </div>
  );
}

/* ── Brand mark (kept local so this page has no dependency on home.tsx) ──── */

function Logo({ size = 28 }: { size?: number }) {
  return (
    <div
      className="grid shrink-0 place-items-center rounded-xl bg-gradient-to-br from-accent to-accent-hover shadow-sm"
      style={{ width: size, height: size }}
    >
      <MousePointer2 size={size * 0.5} className="text-white" fill="white" strokeWidth={1.5} />
    </div>
  );
}

function Chip({ icon: Icon, label }: { icon: typeof Cpu; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-surface px-3 py-1 text-[12px] font-medium text-muted shadow-sm">
      <Icon size={13} className="text-accent" />
      {label}
    </span>
  );
}

/* ── Step scaffold ──────────────────────────────────────────────────────── */

type StepStatus = "done" | "active" | "todo" | "attention";

function StepDot({ status, n, spinner }: { status: StepStatus; n: number; spinner?: boolean }) {
  if (status === "done")
    return (
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-success-soft text-success">
        <Check size={15} strokeWidth={2.5} />
      </span>
    );
  if (status === "attention")
    return (
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-danger-soft text-danger">
        <TriangleAlert size={14} />
      </span>
    );
  if (spinner)
    return (
      <span className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-accent">
        <Loader2 size={14} className="animate-spin" />
      </span>
    );
  const cls = status === "active" ? "bg-accent text-accent-fg shadow-sm" : "bg-inset text-faint";
  return (
    <span className={`grid size-7 shrink-0 place-items-center rounded-full text-[12px] font-semibold tabular-nums ${cls}`}>
      {n}
    </span>
  );
}

function Step({
  n,
  status,
  spinner,
  last,
  title,
  children,
}: {
  n: number;
  status: StepStatus;
  spinner?: boolean;
  last?: boolean;
  title: string;
  children: ReactNode;
}) {
  return (
    <li className="flex gap-3.5">
      <div className="flex flex-col items-center">
        <StepDot status={status} n={n} spinner={spinner} />
        {!last && <span className="mt-1.5 w-px flex-1 bg-line" />}
      </div>
      <div className={`min-w-0 flex-1 ${last ? "" : "pb-7"}`}>
        <h3 className="pt-0.5 text-sm font-semibold text-fg">{title}</h3>
        <div className="mt-2 space-y-2">{children}</div>
      </div>
    </li>
  );
}

function Note({ tone, children }: { tone: "ok" | "danger"; children: ReactNode }) {
  const cls =
    tone === "ok"
      ? "border-success/30 bg-success-soft text-success"
      : "border-danger/30 bg-danger-soft text-danger";
  return (
    <div className={`flex items-center gap-1.5 rounded-lg border px-3 py-2 text-[12px] font-medium ${cls}`}>
      {tone === "ok" ? <Check size={13} className="shrink-0" /> : <TriangleAlert size={13} className="shrink-0" />}
      <span className="min-w-0">{children}</span>
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-line bg-inset px-3 py-2 text-sm text-fg placeholder:text-faint transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-ring";

/* ── Page ───────────────────────────────────────────────────────────────── */

export function Onboarding({
  health,
  apiKey,
  setApiKey,
  serverUrl,
  setServerUrl,
  serverToken,
  setServerToken,
  ready,
  onEnter,
}: {
  health: HealthReport | null;
  apiKey: string;
  setApiKey: (v: string) => void;
  serverUrl: string;
  serverToken: string;
  setServerToken: (value: string) => void;
  setServerUrl: (v: string) => void;
  ready: boolean;
  onEnter: () => void;
}) {
  const connected = !!health;
  const helperOk = !!health?.helper?.reachable;
  const hasKey = apiKey.trim().length > 0;

  // Steps 1..4. Only 3 (connection) and 4 (key) carry a real pre-connect signal;
  // 1 and 2 can only be confirmed once the server is up, so they flip to done
  // together when `connected`. `helper.reachable` independently gates step 2.
  const done = [connected, connected && helperOk, connected, hasKey];
  const activeIdx = done.findIndex((d) => !d); // 0-based; -1 when everything is done
  const stOf = (i: number): StepStatus => {
    if (done[i - 1]) return "done";
    if (i === 2 && connected && !helperOk) return "attention";
    return i - 1 === activeIdx ? "active" : "todo";
  };

  return (
    <div className="vh-fade flex min-h-screen flex-col bg-canvas text-fg">
      {/* top bar */}
      <header className="sticky top-0 z-10 flex items-center gap-2.5 border-b border-line bg-canvas/80 px-5 py-3 backdrop-blur sm:px-6">
        <Logo />
        <div className="flex items-center gap-1.5">
          <span className="text-sm font-semibold tracking-tight">VirtualHIDCUA</span>
          <span className="rounded-full bg-inset px-1.5 py-0.5 text-[10px] font-medium text-subtle">v{__APP_VERSION__}</span>
        </div>
        <a
          href={REPO_URL}
          target="_blank"
          rel="noreferrer"
          className="ml-auto flex items-center gap-1 rounded-md px-2 py-1 text-[12.5px] font-medium text-subtle transition hover:bg-surface-hover hover:text-fg"
        >
          GitHub <ExternalLink size={13} />
        </a>
      </header>

      <main className="mx-auto w-full max-w-2xl flex-1 px-5 py-10 sm:px-6 sm:py-14">
        {/* hero */}
        <div className="text-center">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">Drive your Mac with natural language</h1>
          <p className="mx-auto mt-3 max-w-lg text-[15px] leading-relaxed text-subtle">
            A computer-use agent that sees your screen and acts through hardware-level keyboard &amp; mouse input — macOS
            treats it as genuine input, with <span className="text-fg">no Accessibility permissions</span>.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-2">
            <Chip icon={Cpu} label="Hardware-level HID" />
            <Chip icon={ShieldCheck} label="No Accessibility grant" />
            <Chip icon={Eye} label="Sees the screen" />
          </div>
        </div>

        {/* quickstart card */}
        <div className="mt-10 rounded-2xl border border-line bg-surface p-5 shadow-sm sm:p-7">
          <div className="mb-5 flex items-baseline justify-between">
            <h2 className="text-[15px] font-semibold">Get started</h2>
            <span className="text-[11px] font-medium text-faint">macOS · single display</span>
          </div>

          <ol>
            <Step n={1} status={stOf(1)} title="Install the vhidio CLI">
              <p className="text-[13px] leading-relaxed text-subtle">
                One line, user-space, no <code className="rounded bg-inset px-1 py-px font-mono text-[11.5px]">sudo</code>. Installs the{" "}
                <code className="rounded bg-inset px-1 py-px font-mono text-[11.5px]">vhidio</code> command.
              </p>
              <CommandBlock command={INSTALL_CMD} />
            </Step>

            <Step n={2} status={stOf(2)} title="Set up the root helper">
              <p className="text-[13px] leading-relaxed text-subtle">
                Installs the resident injector (LaunchDaemon). Enter your password once, then approve the KIRI system
                extension in System Settings.
              </p>
              <CommandBlock command="sudo vhidio setup" />
              <p className="text-[11.5px] leading-relaxed text-faint">
                No driver yet? <code className="font-mono text-subtle">sudo vhidio setup --install-kiri</code> installs it
                too. Check anytime with <code className="font-mono text-subtle">vhidio doctor</code>.
              </p>
              {connected && !helperOk && <Note tone="danger">Helper not reachable — re-run the command above.</Note>}
            </Step>

            <Step n={3} status={done[2] ? "done" : "todo"} spinner={!connected} title="Start the local server">
              <p className="text-[13px] leading-relaxed text-subtle">
                Runs the agent loop on your Mac. Keep it running while you use the dashboard — this page connects to it
                automatically.
              </p>
              <CommandBlock command="vhidio serve --origin <dashboard-origin>" />
              <p className="text-[11.5px] text-subtle">Set VHIDIO_SERVER_TOKEN before starting the server. Enter the same token below.</p>
              <input type="password" className={inputCls} value={serverToken} onChange={(e) => setServerToken(e.target.value)} aria-label="Local server token" autoComplete="off" />
              {connected ? (
                <Note tone="ok">
                  Connected{health?.display ? ` · ${health.display.width}×${health.display.height}` : ""} · v{health?.version}
                </Note>
              ) : (
                <div className="rounded-lg border border-line bg-inset px-3 py-2.5">
                  <div className="flex items-center gap-1.5 text-[12px] font-medium text-fg">
                    <Loader2 size={12} className="animate-spin" /> Waiting for the server…
                  </div>
                  <p className="mt-1.5 text-[11.5px] leading-relaxed text-subtle">
                    Not connecting? Confirm <code className="font-mono">vhidio serve</code> is running, and allow this site
                    to reach your local network (an HTTPS page reaching <code className="font-mono">127.0.0.1</code> may
                    prompt for Local Network access).
                  </p>
                  <input
                    className={`${inputCls} mt-2 font-mono text-[12px]`}
                    value={serverUrl}
                    onChange={(e) => setServerUrl(e.target.value)}
                    spellCheck={false}
                    aria-label="Server URL"
                  />
                </div>
              )}
            </Step>

            <Step n={4} status={stOf(4)} last title="Add your OpenAI API key">
              <p className="text-[13px] leading-relaxed text-subtle">Powers the computer-use model.</p>
              <input
                type="password"
                className={inputCls}
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="sk-…"
                autoComplete="off"
              />
              <p className="flex items-start gap-1.5 text-[11.5px] leading-relaxed text-faint">
                <ShieldCheck size={13} className="mt-px shrink-0 text-success" />
                <span>Stored only in this browser · sent only to your local server (127.0.0.1) · never written to disk or logs.</span>
              </p>
            </Step>
          </ol>

          {/* CTA */}
          <div className="mt-2 border-t border-line pt-5">
            <button
              onClick={onEnter}
              className={
                ready
                  ? "flex w-full items-center justify-center gap-2 rounded-lg bg-accent px-4 py-2.5 text-sm font-semibold text-accent-fg shadow-sm transition hover:bg-accent-hover active:scale-[0.99]"
                  : "flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface px-4 py-2.5 text-sm font-medium text-muted transition hover:bg-surface-hover hover:text-fg"
              }
            >
              {ready ? "Open the console" : "Skip to the console"} <ArrowRight size={16} />
            </button>
            {!ready && (
              <p className="mt-2 text-center text-[11.5px] text-faint">
                Finish the steps above whenever you like — the console waits until the server is connected and a key is set.
              </p>
            )}
          </div>
        </div>
      </main>

      <footer className="border-t border-line px-6 py-5">
        <div className="mx-auto flex max-w-2xl flex-wrap items-center justify-center gap-x-4 gap-y-1 text-center text-[11.5px] text-faint">
          <a href={REPO_URL} target="_blank" rel="noreferrer" className="font-medium transition hover:text-fg">
            Open source on GitHub
          </a>
          <span aria-hidden>·</span>
          <span>Single display only — main screen, no multi-monitor</span>
          <span aria-hidden>·</span>
          <span>Everything stays in your browser</span>
        </div>
      </footer>
    </div>
  );
}
