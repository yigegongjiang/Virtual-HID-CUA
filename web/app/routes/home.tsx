import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import {
  ArrowUp,
  Bug,
  Camera,
  Check,
  Clock,
  Copy,
  Eye,
  Footprints,
  Gauge,
  Keyboard,
  Loader2,
  Maximize2,
  Mouse,
  MousePointer2,
  MousePointerClick,
  Move,
  Pencil,
  Plus,
  RotateCcw,
  Settings,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  TriangleAlert,
  Type as TypeIcon,
  X,
  Zap,
} from "lucide-react";

import type { Route } from "./+types/home";
import { probeHealth, requestStop, runStream } from "~/lib/api";
import {
  DEFAULT_MAX_STEPS,
  DEFAULT_SERVER_URL,
  DEFAULT_SETTLE_MS,
  MAX_SETTLE_MS,
  MAX_STEPS_LIMIT,
  deleteShots,
  getShot,
  loadDebug,
  loadEntered,
  loadKey,
  loadMaxSteps,
  loadReasoningEffort,
  loadSettleMs,
  loadServerUrl,
  loadSessions,
  loadSystemAppend,
  loadSystemBaseOverride,
  putShot,
  saveDebug,
  saveEntered,
  saveKey,
  saveMaxSteps,
  saveReasoningEffort,
  saveSettleMs,
  saveServerUrl,
  saveSessions,
  saveSystemAppend,
  saveSystemBaseOverride,
} from "~/lib/storage";
import { composeSystemPrompt, DEFAULT_SYSTEM_PROMPT } from "~/lib/system-prompt";
import { CommandBlock, Onboarding } from "~/onboarding";
import type { CuAction, HealthReport, ReasoningEffort, RunEvent, Session, Step, Turn } from "~/lib/types";

export function meta(_: Route.MetaArgs) {
  return [
    { title: "VirtualHIDCUA · Agent Dashboard" },
    { name: "description", content: "Remote driver for the VirtualHIDCUA computer-use agent" },
  ];
}

const uid = () => crypto.randomUUID();
const truncate = (s: string, n = 48) => (s.length > n ? s.slice(0, n) + "…" : s);
const REASONING_EFFORTS: ReasoningEffort[] = ["low", "medium", "high", "xhigh"];

const EXAMPLES = [
  "Open Safari and search for today's weather",
  "Open System Settings and show the Displays pane",
  "Take a screenshot, then open Notes and paste it",
];

function timeAgo(ts: number): string {
  const s = Math.floor((Date.now() - ts) / 1000);
  if (s < 60) return "just now";
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.floor(h / 24)}d ago`;
}

export default function Home() {
  const [serverUrl, setServerUrl] = useState(DEFAULT_SERVER_URL);
  const [apiKey, setApiKey] = useState("");
  const [serverToken, setServerToken] = useState("");
  const [health, setHealth] = useState<HealthReport | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [shots, setShots] = useState<Map<string, string>>(new Map());
  const [prompt, setPrompt] = useState("");
  const [running, setRunning] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [debug, setDebug] = useState(false);
  const [reasoningEffort, setReasoningEffort] = useState<ReasoningEffort>("high");
  const [maxSteps, setMaxSteps] = useState(DEFAULT_MAX_STEPS);
  const [settleMs, setSettleMs] = useState(DEFAULT_SETTLE_MS);
  const [loaded, setLoaded] = useState(false);
  // System prompt: base override (null => use the shipped default) + appended local setup.
  const [baseOverride, setBaseOverride] = useState<string | null>(null);
  const [append, setAppend] = useState("");
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Onboarding gate: `entered` is sticky (persisted) once the user leaves for the
  // console; `forceSetup` re-opens the guide on demand (e.g. from the sidebar).
  const [entered, setEntered] = useState(false);
  const [forceSetup, setForceSetup] = useState(false);
  const [lightbox, setLightbox] = useState<string | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);

  // --- load persisted state (client only) ---
  useEffect(() => {
    setApiKey(loadKey());
    setServerToken(sessionStorage.getItem("vhidio.serverToken") ?? "");
    setServerUrl(loadServerUrl());
    setDebug(loadDebug());
    setReasoningEffort(loadReasoningEffort());
    setMaxSteps(loadMaxSteps());
    setSettleMs(loadSettleMs());
    setBaseOverride(loadSystemBaseOverride());
    setAppend(loadSystemAppend());
    setEntered(loadEntered());
    const ss = loadSessions();
    setSessions(ss);
    if (ss[0]) {
      setActiveId(ss[0].id);
      void preloadShots(ss[0]);
    }
    setLoaded(true);
  }, []);

  // --- persist on change ---
  useEffect(() => {
    if (!loaded) return;
    if (serverToken) sessionStorage.setItem("vhidio.serverToken", serverToken);
    else sessionStorage.removeItem("vhidio.serverToken");
  }, [serverToken, loaded]);
  useEffect(() => {
    if (loaded) saveSessions(sessions);
  }, [sessions, loaded]);
  useEffect(() => {
    if (loaded) saveKey(apiKey);
  }, [apiKey, loaded]);
  useEffect(() => {
    if (loaded) saveServerUrl(serverUrl);
  }, [serverUrl, loaded]);
  useEffect(() => {
    if (loaded) saveDebug(debug);
  }, [debug, loaded]);
  useEffect(() => {
    if (loaded) saveReasoningEffort(reasoningEffort);
  }, [reasoningEffort, loaded]);
  useEffect(() => {
    if (loaded) saveMaxSteps(maxSteps);
  }, [maxSteps, loaded]);
  useEffect(() => {
    if (loaded) saveSettleMs(settleMs);
  }, [settleMs, loaded]);
  useEffect(() => {
    if (loaded) saveSystemBaseOverride(baseOverride);
  }, [baseOverride, loaded]);
  useEffect(() => {
    if (loaded) saveSystemAppend(append);
  }, [append, loaded]);

  // --- connection probe ---
  useEffect(() => {
    let stopped = false;
    setHealth(null);
    const controller = new AbortController();
    const tick = async () => {
      const h = await probeHealth(serverUrl, serverToken, controller.signal);
      if (!stopped) setHealth(h);
    };
    void tick();
    const iv = setInterval(tick, 3000);
    return () => {
      stopped = true;
      controller.abort();
      clearInterval(iv);
    };
  }, [serverUrl, serverToken]);

  // --- auto-grow composer + global Escape (close overlays) ---
  useEffect(() => {
    const el = taRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 200)}px`;
  }, [prompt]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (lightbox) setLightbox(null);
      else if (settingsOpen) setSettingsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightbox, settingsOpen]);

  const active = sessions.find((s) => s.id === activeId) ?? null;

  // --- immutable patch helpers ---
  const patchSession = (sid: string, fn: (s: Session) => Session) =>
    setSessions((prev) => prev.map((s) => (s.id === sid ? fn(s) : s)));
  const patchTurn = (sid: string, tid: string, fn: (t: Turn) => Turn) =>
    patchSession(sid, (s) => ({ ...s, turns: s.turns.map((t) => (t.id === tid ? fn(t) : t)) }));

  async function preloadShots(s: Session) {
    const ids = s.turns.flatMap((t) => t.steps.filter((x): x is Extract<Step, { kind: "screenshot" }> => x.kind === "screenshot").map((x) => x.shotId));
    const loaded = await Promise.all(ids.map(async (id) => [id, await getShot(id)] as const));
    setShots((prev) => {
      const m = new Map(prev);
      for (const [id, b64] of loaded) if (b64) m.set(id, b64);
      return m;
    });
  }

  function newSession() {
    const s: Session = { id: uid(), title: "New session", createdAt: Date.now(), turns: [] };
    setSessions((prev) => [s, ...prev]);
    setActiveId(s.id);
  }

  function selectSession(id: string) {
    setActiveId(id);
    const s = sessions.find((x) => x.id === id);
    if (s) void preloadShots(s);
  }

  function removeSession(id: string) {
    const s = sessions.find((x) => x.id === id);
    if (s) void deleteShots(s.turns.flatMap((t) => t.steps.filter((x): x is Extract<Step, { kind: "screenshot" }> => x.kind === "screenshot").map((x) => x.shotId)));
    setSessions((prev) => prev.filter((x) => x.id !== id));
    if (activeId === id) setActiveId(null);
  }

  function onEvent(sid: string, tid: string, ev: RunEvent) {
    switch (ev.type) {
      case "debug":
        patchTurn(sid, tid, (t) => ({ ...t, logFile: ev.logFile }));
        break;
      case "action":
        patchTurn(sid, tid, (t) => ({ ...t, steps: [...t.steps, { kind: "action", action: ev.action, status: ev.status, detail: ev.detail }] }));
        break;
      case "screenshot": {
        const shotId = uid();
        void putShot(shotId, ev.image);
        setShots((prev) => new Map(prev).set(shotId, ev.image));
        patchTurn(sid, tid, (t) => ({ ...t, steps: [...t.steps, { kind: "screenshot", shotId, width: ev.width, height: ev.height }] }));
        break;
      }
      case "done":
        patchTurn(sid, tid, (t) => ({ ...t, status: ev.stopped ? "aborted" : "done", finalText: ev.text }));
        // Keep the chain even on a graceful stop; never overwrite with an empty id.
        patchSession(sid, (s) => ({ ...s, responseId: ev.responseId || s.responseId }));
        break;
      case "error":
        patchTurn(sid, tid, (t) => ({ ...t, status: "error", error: ev.message }));
        break;
      case "aborted":
        patchTurn(sid, tid, (t) => ({ ...t, status: "aborted" }));
        break;
    }
  }

  async function send() {
    const text = prompt.trim();
    if (!text || running || !apiKey || !health) return;

    // Ensure an active session; capture its response chain before mutating.
    let sid = activeId;
    let previousResponseId: string | undefined;
    if (sid) {
      previousResponseId = sessions.find((s) => s.id === sid)?.responseId;
    } else {
      const s: Session = { id: uid(), title: truncate(text), createdAt: Date.now(), turns: [] };
      setSessions((prev) => [s, ...prev]);
      setActiveId(s.id);
      sid = s.id;
    }

    const tid = uid();
    const turn: Turn = { id: tid, prompt: text, steps: [], status: "running" };
    patchSession(sid, (s) => ({ ...s, title: s.turns.length === 0 ? truncate(text) : s.title, turns: [...s.turns, turn] }));
    setPrompt("");
    setRunning(true);
    setStopping(false);

    // The model only knows our environment through this; resend it every turn
    // (the server forwards it as `instructions`, which OpenAI does not carry over).
    const systemPrompt = composeSystemPrompt(baseOverride ?? DEFAULT_SYSTEM_PROMPT, append);

    const ac = new AbortController();
    try {
      await runStream(
        serverUrl,
        serverToken,
        { openaiKey: apiKey, prompt: text, systemPrompt, previousResponseId, reasoningEffort, maxSteps, settleMs, debug, sessionId: sid },
        (ev) => onEvent(sid!, tid, ev),
        ac.signal,
      );
    } catch (e) {
      const aborted = e instanceof DOMException && e.name === "AbortError";
      patchTurn(sid, tid, (t) => ({
        ...t,
        status: aborted ? "aborted" : "error",
        error: aborted ? t.error : e instanceof Error ? e.message : String(e),
      }));
    } finally {
      setRunning(false);
      setStopping(false);
    }
  }

  function pickExample(text: string) {
    setPrompt(text);
    requestAnimationFrame(() => taRef.current?.focus());
  }

  const ready = Boolean(health && apiKey);
  const promptCustomized = baseOverride !== null || append.trim().length > 0;

  // Onboarding shows for first-time visitors (never entered, no history) or when
  // explicitly re-opened. Gate on `loaded` so a returning user never flashes it.
  const showOnboarding = forceSetup || (loaded && !entered && sessions.length === 0);
  const enterConsole = () => {
    setForceSetup(false);
    setEntered(true);
    saveEntered(true);
  };

  if (!loaded) return <div className="h-screen bg-canvas" />;
  if (showOnboarding) {
    return (
      <Onboarding
        health={health}
        apiKey={apiKey}
        setApiKey={setApiKey}
        serverUrl={serverUrl}
        serverToken={serverToken}
        setServerToken={setServerToken}
        setServerUrl={setServerUrl}
        ready={ready}
        onEnter={enterConsole}
      />
    );
  }

  return (
    <div className="flex h-screen overflow-hidden bg-canvas text-fg">
      {/* ── Sidebar ──────────────────────────────────────────────────── */}
      <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-surface">
        <div className="flex items-center gap-2.5 px-4 pb-3 pt-4">
          <Logo />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5">
              <h1 className="text-sm font-semibold tracking-tight">VirtualHIDCUA</h1>
              <span className="rounded-full bg-inset px-1.5 py-0.5 text-[10px] font-medium text-subtle">v{__APP_VERSION__}</span>
            </div>
            <p className="truncate text-[11px] text-subtle">Computer-use agent console</p>
          </div>
        </div>

        <div className="px-3 pb-1">
          <button
            onClick={newSession}
            className="flex w-full items-center justify-center gap-1.5 rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-fg shadow-sm transition hover:bg-accent-hover active:scale-[0.99]"
          >
            <Plus size={16} strokeWidth={2.5} /> New session
          </button>
        </div>

        <div className="flex items-center justify-between px-4 pb-1 pt-3">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-faint">Sessions</span>
          {sessions.length > 0 && <span className="text-[11px] tabular-nums text-faint">{sessions.length}</span>}
        </div>
        <nav className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {sessions.length === 0 && <p className="px-2 py-1 text-xs text-faint">No sessions yet.</p>}
          {sessions.map((s) => (
            <SessionRow key={s.id} session={s} active={s.id === activeId} onSelect={() => selectSession(s.id)} onDelete={() => removeSession(s.id)} />
          ))}
        </nav>

        <div className="space-y-2 border-t border-line p-3">
          <ConnectionCard health={health} onShowSetup={() => setForceSetup(true)} />
          <button
            onClick={() => setSettingsOpen(true)}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-sm text-muted transition hover:bg-surface-hover hover:text-fg"
          >
            <Settings size={15} />
            <span>Settings</span>
            {promptCustomized && <span className="ml-auto rounded-full bg-accent-soft px-1.5 py-0.5 text-[10px] font-medium text-accent">custom prompt</span>}
          </button>
          <p className="px-1 text-[10.5px] leading-snug text-faint">
            Single display only — input and vision both target the main screen. Multi-monitor is not supported.
          </p>
        </div>
      </aside>

      {/* ── Main ─────────────────────────────────────────────────────── */}
      <main className="flex min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-line bg-surface/70 px-5 backdrop-blur-sm">
          {active && active.turns.length > 0 ? (
            <>
              <span className="truncate text-sm font-medium" title={active.title}>
                {active.title}
              </span>
              <span className="text-[11px] tabular-nums text-faint">· {active.turns.length} turn{active.turns.length > 1 ? "s" : ""}</span>
              {running && (
                <span className="ml-auto flex items-center gap-1.5 text-[11px] font-medium text-warning">
                  <Loader2 size={12} className="animate-spin" /> Working
                </span>
              )}
            </>
          ) : (
            <span className="text-sm text-faint">VirtualHIDCUA</span>
          )}
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto">
          {!active || active.turns.length === 0 ? (
            <EmptyState ready={ready} onPick={pickExample} onOpenSettings={() => setSettingsOpen(true)} />
          ) : (
            <div className="mx-auto flex max-w-3xl flex-col gap-7 px-5 py-7">
              {active.turns.map((t) => (
                <TurnView key={t.id} turn={t} shots={shots} onZoom={setLightbox} />
              ))}
            </div>
          )}
        </div>

        {/* composer */}
        <div className="shrink-0 border-t border-line bg-surface/70 px-4 py-3 backdrop-blur-sm">
          <div className="mx-auto max-w-3xl">
            <div className="rounded-2xl border border-line bg-surface shadow-sm transition focus-within:border-accent focus-within:ring-2 focus-within:ring-ring">
              <textarea
                ref={taRef}
                className="block max-h-[200px] w-full resize-none bg-transparent px-4 pb-1.5 pt-3 text-sm leading-relaxed placeholder:text-faint focus:outline-none disabled:cursor-not-allowed"
                rows={1}
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                onKeyDown={(e) => {
                  // Never submit while an IME is composing (CJK candidate selection):
                  // the Enter that confirms a candidate must not be treated as "run".
                  // `isComposing` is the standard signal; keyCode 229 is the legacy fallback.
                  if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                    e.preventDefault();
                    void send();
                  }
                }}
                placeholder={ready ? "Describe a task…" : "Connect the server and set your API key in Settings to start"}
                disabled={!ready}
              />
              <div className="flex items-center justify-between gap-2 px-2.5 pb-2.5">
                <div className="flex items-center gap-1">
                  <MetaChip icon={Gauge} label={reasoningEffort} title="Reasoning effort" onClick={() => setSettingsOpen(true)} />
                  <MetaChip icon={Footprints} label={`${maxSteps} steps`} title="Max steps per turn" onClick={() => setSettingsOpen(true)} />
                  <MetaChip icon={Clock} label={`${settleMs}ms`} title="Settle after each action before the screenshot" onClick={() => setSettingsOpen(true)} />
                  {debug && <MetaChip icon={Bug} label="debug" title="Debug logging on" onClick={() => setSettingsOpen(true)} />}
                  {promptCustomized && <MetaChip icon={SlidersHorizontal} label="prompt" title="Custom system prompt" onClick={() => setSettingsOpen(true)} />}
                </div>
                {running ? (
                  <button
                    onClick={() => {
                      void requestStop(serverUrl, serverToken);
                      setStopping(true);
                    }}
                    disabled={stopping}
                    title="Finishes the current step and keeps session context"
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-danger text-white transition hover:opacity-90 disabled:opacity-50"
                  >
                    {stopping ? <Loader2 size={16} className="animate-spin" /> : <Square size={15} fill="currentColor" />}
                  </button>
                ) : (
                  <button
                    onClick={() => void send()}
                    disabled={!ready || !prompt.trim()}
                    title="Run (Enter)"
                    className="grid size-9 shrink-0 place-items-center rounded-full bg-accent text-accent-fg transition hover:bg-accent-hover active:scale-95 disabled:cursor-not-allowed disabled:opacity-30"
                  >
                    <ArrowUp size={18} strokeWidth={2.5} />
                  </button>
                )}
              </div>
            </div>
            <p className="mt-1.5 px-1 text-[11px] text-faint">
              <kbd className="font-sans font-medium text-subtle">Enter</kbd> to run · <kbd className="font-sans font-medium text-subtle">Shift+Enter</kbd> for newline
            </p>
          </div>
        </div>
      </main>

      {settingsOpen && (
        <SettingsDrawer
          serverUrl={serverUrl}
          serverToken={serverToken}
          setServerToken={setServerToken}
          setServerUrl={setServerUrl}
          apiKey={apiKey}
          setApiKey={setApiKey}
          reasoningEffort={reasoningEffort}
          setReasoningEffort={setReasoningEffort}
          maxSteps={maxSteps}
          setMaxSteps={setMaxSteps}
          settleMs={settleMs}
          setSettleMs={setSettleMs}
          debug={debug}
          setDebug={setDebug}
          baseOverride={baseOverride}
          setBaseOverride={setBaseOverride}
          append={append}
          setAppend={setAppend}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {lightbox && <Lightbox src={lightbox} onClose={() => setLightbox(null)} />}
    </div>
  );
}

/* ── Brand ──────────────────────────────────────────────────────────── */

function Logo({ size = 32 }: { size?: number }) {
  return (
    <div
      className="grid shrink-0 place-items-center rounded-xl bg-gradient-to-br from-accent to-accent-hover shadow-sm"
      style={{ width: size, height: size }}
    >
      <MousePointer2 size={size * 0.5} className="text-white" fill="white" strokeWidth={1.5} />
    </div>
  );
}

/* ── Sidebar pieces ─────────────────────────────────────────────────── */

function SessionRow({ session, active, onSelect, onDelete }: { session: Session; active: boolean; onSelect: () => void; onDelete: () => void }) {
  return (
    <div className={`group relative flex items-center rounded-lg transition ${active ? "bg-accent-soft" : "hover:bg-surface-hover"}`}>
      {active && <span className="absolute left-0 top-1/2 h-5 w-[3px] -translate-y-1/2 rounded-full bg-accent" />}
      <button onClick={onSelect} className="min-w-0 flex-1 px-2.5 py-1.5 text-left" title={session.title}>
        <div className={`truncate text-[13px] font-medium ${active ? "text-fg" : "text-muted"}`}>{session.title}</div>
        <div className="truncate text-[11px] text-faint">
          {session.turns.length > 0 ? `${session.turns.length} turn${session.turns.length > 1 ? "s" : ""} · ` : ""}
          {timeAgo(session.createdAt)}
        </div>
      </button>
      <button
        onClick={onDelete}
        title="Delete session"
        className="mr-1.5 grid size-6 shrink-0 place-items-center rounded-md text-faint opacity-0 transition hover:bg-danger-soft hover:text-danger focus:opacity-100 group-hover:opacity-100"
      >
        <Trash2 size={13} />
      </button>
    </div>
  );
}

function ConnectionCard({ health, onShowSetup }: { health: HealthReport | null; onShowSetup: () => void }) {
  if (!health) {
    return (
      <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
        <div className="flex items-center gap-2">
          <StatusDot tone="danger" />
          <span className="text-[12.5px] font-medium text-fg">Disconnected</span>
        </div>
        <p className="mt-1 pl-4 text-[11px] text-subtle">
          Run <code className="rounded bg-inset px-1 py-px font-mono text-[10.5px] text-muted">vhidio serve</code> on your Mac.
        </p>
        <button onClick={onShowSetup} className="mt-1.5 block pl-4 text-[11px] font-medium text-accent transition hover:opacity-80">
          Setup &amp; install guide →
        </button>
      </div>
    );
  }
  const d = health.display;
  const helperOk = health.helper.reachable;
  const stale = health.version !== __APP_VERSION__;
  return (
    <div className="rounded-lg border border-line bg-canvas px-2.5 py-2">
      <div className="flex items-center gap-2">
        <StatusDot tone="success" pulse />
        <span className="text-[12.5px] font-medium text-fg">Connected</span>
        <span className="ml-auto font-mono text-[10.5px] text-faint">v{health.version}</span>
      </div>
      <div className="mt-1 flex items-center gap-1.5 pl-4 text-[11px] text-subtle">
        <span>{d ? `${d.width}×${d.height}` : "no display"}</span>
        <span className="text-faint">·</span>
        <span className={helperOk ? "" : "text-danger"}>{health.busy ? "loop busy" : `helper ${helperOk ? "ready" : "down"}`}</span>
      </div>
      {stale && (
        <div className="mt-1.5 flex items-start gap-1.5 border-t border-line pt-1.5 text-[11px] text-warning">
          <TriangleAlert size={12} className="mt-px shrink-0" />
          <span>
            Dashboard is v{__APP_VERSION__} — run <code className="font-mono">vhidio update</code>
          </span>
        </div>
      )}
    </div>
  );
}

function StatusDot({ tone, pulse }: { tone: "success" | "danger" | "warning"; pulse?: boolean }) {
  const bg = tone === "success" ? "bg-success" : tone === "danger" ? "bg-danger" : "bg-warning";
  return (
    <span className="relative grid size-2 place-items-center">
      {pulse && <span className={`absolute inline-flex size-2 rounded-full ${bg} vh-ping`} />}
      <span className={`relative inline-flex size-2 rounded-full ${bg}`} />
    </span>
  );
}

function MetaChip({ icon: Icon, label, title, onClick }: { icon: typeof Gauge; label: string; title: string; onClick: () => void }) {
  return (
    <button
      onClick={onClick}
      title={title}
      className="flex items-center gap-1 rounded-md px-1.5 py-1 text-[11px] font-medium text-subtle transition hover:bg-surface-hover hover:text-fg"
    >
      <Icon size={12} />
      <span className="lowercase">{label}</span>
    </button>
  );
}

/* ── Empty state ────────────────────────────────────────────────────── */

function EmptyState({ ready, onPick, onOpenSettings }: { ready: boolean; onPick: (t: string) => void; onOpenSettings: () => void }) {
  return (
    <div className="vh-fade flex h-full flex-col items-center justify-center px-6 text-center">
      <div className="grid size-14 place-items-center rounded-2xl bg-accent-soft text-accent shadow-sm">
        <Sparkles size={26} />
      </div>
      <h2 className="mt-4 text-base font-semibold tracking-tight">Drive your Mac with natural language</h2>
      <p className="mt-1.5 max-w-sm text-sm text-subtle">
        Describe a task — the agent sees the screen and acts through hardware-level keyboard and mouse input.
      </p>
      {ready ? (
        <div className="mt-6 flex w-full max-w-md flex-col gap-1.5">
          {EXAMPLES.map((e) => (
            <button
              key={e}
              onClick={() => onPick(e)}
              className="group flex items-center gap-2.5 rounded-xl border border-line bg-surface px-3.5 py-2.5 text-left text-sm text-muted shadow-sm transition hover:border-accent hover:text-fg"
            >
              <Sparkles size={14} className="shrink-0 text-faint transition group-hover:text-accent" />
              <span className="flex-1">{e}</span>
              <ArrowUp size={14} className="shrink-0 rotate-45 text-faint opacity-0 transition group-hover:opacity-100" />
            </button>
          ))}
        </div>
      ) : (
        <button
          onClick={onOpenSettings}
          className="mt-6 flex items-center gap-2 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-fg shadow-sm transition hover:bg-accent-hover"
        >
          <Settings size={15} /> Open Settings to connect
        </button>
      )}
    </div>
  );
}

/* ── Conversation ───────────────────────────────────────────────────── */

function CopyButton({ text, className = "", label = "Copy message" }: { text: string; className?: string; label?: string }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand("copy"); } catch {}
      document.body.removeChild(ta);
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      onClick={copy}
      title={copied ? "Copied" : label}
      aria-label={label}
      className={`grid size-6 shrink-0 place-items-center rounded-md text-faint transition hover:bg-inset hover:text-fg ${className}`}
    >
      {copied ? <Check size={13} className="text-success" /> : <Copy size={13} />}
    </button>
  );
}

function TurnView({ turn, shots, onZoom }: { turn: Turn; shots: Map<string, string>; onZoom: (src: string) => void }) {
  return (
    <article className="vh-rise flex flex-col gap-3">
      {/* user prompt */}
      <div className="group flex items-center justify-end gap-1.5">
        <div className="opacity-0 transition group-hover:opacity-100">
          <CopyButton text={turn.prompt} />
        </div>
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-br-md bg-accent px-4 py-2.5 text-sm text-accent-fg shadow-sm">
          {turn.prompt}
        </div>
      </div>

      {/* agent activity */}
      <div className="flex flex-col gap-2.5">
        {turn.logFile && (
          <div className="flex items-center gap-1.5 text-[11px] text-faint">
            <Bug size={12} />
            <span>
              debug log: <code className="font-mono">{turn.logFile}</code>
            </span>
          </div>
        )}

        {turn.steps.map((step, i) => (
          <StepView key={i} step={step} shots={shots} onZoom={onZoom} />
        ))}

        {turn.status === "running" && (
          <div className="flex items-center gap-2 text-xs font-medium text-warning">
            <Loader2 size={13} className="animate-spin" /> Working…
          </div>
        )}

        {turn.finalText && (
          <div className="rounded-xl border border-line bg-surface px-4 py-3 shadow-sm">
            <div className="mb-1.5 flex items-center gap-1.5 text-[11px] font-medium text-subtle">
              <Sparkles size={12} className="text-accent" /> VirtualHIDCUA
              <CopyButton text={turn.finalText} className="-my-1 ml-auto" label="Copy response" />
            </div>
            <div className="md">
              <ReactMarkdown remarkPlugins={[remarkGfm]}>{turn.finalText}</ReactMarkdown>
            </div>
          </div>
        )}

        {turn.error && (
          <div className="flex items-start gap-2 rounded-xl border border-danger/30 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger">
            <TriangleAlert size={15} className="mt-px shrink-0" />
            <span className="break-words">{turn.error}</span>
          </div>
        )}

        {turn.status === "aborted" && (
          <div className="flex items-center gap-1.5 text-xs text-faint">
            <Square size={11} fill="currentColor" /> Stopped
          </div>
        )}
      </div>
    </article>
  );
}

function StepView({ step, shots, onZoom }: { step: Step; shots: Map<string, string>; onZoom: (src: string) => void }) {
  if (step.kind === "screenshot") {
    const b64 = shots.get(step.shotId);
    const src = b64 ? `data:image/jpeg;base64,${b64}` : null;
    return (
      <figure className="overflow-hidden rounded-xl border border-line bg-surface shadow-sm">
        <figcaption className="flex items-center gap-1.5 border-b border-line px-3 py-1.5 text-[11px] text-subtle">
          <Camera size={12} />
          <span className="font-mono">
            {step.width}×{step.height}
          </span>
          {src && <span className="ml-auto flex items-center gap-1 text-faint">click to zoom</span>}
        </figcaption>
        {src ? (
          <button onClick={() => onZoom(src)} className="group relative block w-full" title="Click to zoom">
            <img src={src} alt="screenshot" className="max-h-[28rem] w-full bg-inset object-contain" />
            <span className="absolute right-2 top-2 grid size-7 place-items-center rounded-md bg-black/55 text-white opacity-0 backdrop-blur transition group-hover:opacity-100">
              <Maximize2 size={14} />
            </span>
          </button>
        ) : (
          <div className="flex h-32 items-center justify-center bg-inset text-xs text-faint">screenshot unavailable</div>
        )}
      </figure>
    );
  }
  return <ActionRow action={step.action} status={step.status} detail={step.detail} />;
}

function ActionRow({ action, status, detail }: { action: CuAction; status: string; detail: string }) {
  const Icon = actionIcon(action.type);
  const tone =
    /error|fail/i.test(status) ? "text-danger" : /skip/i.test(status) ? "text-faint" : "text-subtle";
  // The full typed text (URLs, pasted docs) is shown verbatim — never truncated.
  // Scrollable only past a generous height so very long input can't blow up the layout.
  const typedText = action.type === "type" ? (action.text ?? "") : null;
  return (
    <div className="flex flex-col gap-1 text-xs">
      <div className="flex items-start gap-2.5">
        <span className="mt-px grid size-6 shrink-0 place-items-center rounded-md border border-line bg-inset text-muted">
          <Icon size={13} />
        </span>
        <code className="font-mono text-[12px] text-fg/90">{actionLabel(action)}</code>
        <span className={`min-w-0 break-words ${tone}`}>
          {status}
          {detail ? ` · ${detail}` : ""}
        </span>
      </div>
      {typedText !== null && (
        <pre className="ml-[34px] max-h-72 overflow-auto whitespace-pre-wrap break-all rounded-md border border-line bg-inset px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-fg/80">
          {typedText}
        </pre>
      )}
    </div>
  );
}

function actionIcon(type?: string): typeof Zap {
  switch (type) {
    case "click":
    case "double_click":
      return MousePointerClick;
    case "move":
      return MousePointer2;
    case "scroll":
      return Mouse;
    case "keypress":
      return Keyboard;
    case "type":
      return TypeIcon;
    case "drag":
      return Move;
    case "wait":
      return Clock;
    default:
      return Zap;
  }
}

function actionLabel(a: CuAction): string {
  switch (a.type) {
    case "click":
    case "double_click":
      return `${a.type} ${a.button ?? "left"} @ ${a.x},${a.y}`;
    case "move":
      return `move @ ${a.x},${a.y}`;
    case "scroll":
      return `scroll @ ${a.x},${a.y} Δ${a.scrollX ?? 0},${a.scrollY ?? 0}`;
    case "keypress":
      return `keypress ${(a.keys ?? []).join("+")}`;
    case "type": {
      // Label stays compact; the full text is rendered verbatim below the row
      // (see ActionRow) so long URLs / pasted documents are never truncated.
      const n = (a.text ?? "").length;
      return `type · ${n} char${n === 1 ? "" : "s"}`;
    }
    case "drag":
      return "drag";
    case "wait":
      return "wait";
    default:
      return a.type ?? "action";
  }
}

/* ── Lightbox ───────────────────────────────────────────────────────── */

function Lightbox({ src, onClose }: { src: string; onClose: () => void }) {
  return (
    <div className="vh-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-6 backdrop-blur-sm" onClick={onClose}>
      <img src={src} alt="screenshot" className="max-h-full max-w-full rounded-lg shadow-lg" onClick={(e) => e.stopPropagation()} />
      <button onClick={onClose} className="absolute right-4 top-4 grid size-9 place-items-center rounded-full bg-white/10 text-white transition hover:bg-white/20" title="Close (Esc)">
        <X size={18} />
      </button>
    </div>
  );
}

/* ── Settings drawer ────────────────────────────────────────────────── */

function SettingsDrawer({
  serverUrl,
  serverToken,
  setServerToken,
  setServerUrl,
  apiKey,
  setApiKey,
  reasoningEffort,
  setReasoningEffort,
  maxSteps,
  setMaxSteps,
  settleMs,
  setSettleMs,
  debug,
  setDebug,
  baseOverride,
  setBaseOverride,
  append,
  setAppend,
  onClose,
}: {
  serverUrl: string;
  serverToken: string;
  setServerToken: (value: string) => void;
  setServerUrl: (v: string) => void;
  apiKey: string;
  setApiKey: (v: string) => void;
  reasoningEffort: ReasoningEffort;
  setReasoningEffort: (v: ReasoningEffort) => void;
  maxSteps: number;
  setMaxSteps: (v: number) => void;
  settleMs: number;
  setSettleMs: (v: number) => void;
  debug: boolean;
  setDebug: (v: boolean) => void;
  baseOverride: string | null;
  setBaseOverride: (v: string | null) => void;
  append: string;
  setAppend: (v: string) => void;
  onClose: () => void;
}) {
  const base = baseOverride ?? DEFAULT_SYSTEM_PROMPT;
  const customized = baseOverride !== null;
  return (
    <div className="vh-fade fixed inset-0 z-50 flex justify-end bg-black/40 backdrop-blur-sm" onClick={onClose}>
      <div className="vh-slide-in flex h-full w-full max-w-md flex-col bg-elevated shadow-lg" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between border-b border-line px-5 py-3.5">
          <h2 className="flex items-center gap-2 text-[15px] font-semibold">
            <Settings size={16} className="text-muted" /> Settings
          </h2>
          <button onClick={onClose} className="grid size-7 place-items-center rounded-md text-faint transition hover:bg-surface-hover hover:text-fg" title="Close (Esc)">
            <X size={16} />
          </button>
        </div>

        <div className="flex-1 space-y-7 overflow-y-auto px-5 py-5">
          <Section title="Connection">
            <Field label="Server URL">
              <input className={inputCls} value={serverUrl} onChange={(e) => setServerUrl(e.target.value)} placeholder={DEFAULT_SERVER_URL} spellCheck={false} />
            </Field>
            <Field label="Local server token" hint="Stored for this tab.">
              <input type="password" className={inputCls} value={serverToken} onChange={(e) => setServerToken(e.target.value)} autoComplete="off" />
            </Field>
            <Field label="OpenAI API key">
              <input type="password" className={inputCls} value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="sk-…" autoComplete="off" />
            </Field>
          </Section>

          <Section title="Model">
            <Field label="Reasoning effort" hint="Passed as reasoning.effort to the OpenAI Responses API.">
              <div className="flex rounded-lg border border-line bg-inset p-0.5">
                {REASONING_EFFORTS.map((v) => (
                  <button
                    key={v}
                    onClick={() => setReasoningEffort(v)}
                    className={`flex-1 rounded-[6px] py-1.5 text-xs font-medium capitalize transition ${
                      reasoningEffort === v ? "bg-surface text-fg shadow-sm" : "text-subtle hover:text-fg"
                    }`}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </Field>
            <Field label="Max steps per turn" hint={`The loop stops after this many actions if the model hasn't finished. 1–${MAX_STEPS_LIMIT}.`}>
              <input
                type="number"
                min={1}
                max={MAX_STEPS_LIMIT}
                className={inputCls}
                value={maxSteps}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  if (Number.isFinite(n)) setMaxSteps(Math.min(MAX_STEPS_LIMIT, Math.max(1, n)));
                }}
              />
            </Field>
            <Field
              label="Settle before screenshot (ms)"
              hint={`Pause after each action so animations/loading settle before the screenshot the model sees. Too low → stale frames; slow loads still need the model to wait. 0–${MAX_SETTLE_MS}, 0 disables.`}
            >
              <input
                type="number"
                min={0}
                max={MAX_SETTLE_MS}
                step={50}
                className={inputCls}
                value={settleMs}
                onChange={(e) => {
                  const n = Math.floor(Number(e.target.value));
                  if (Number.isFinite(n)) setSettleMs(Math.min(MAX_SETTLE_MS, Math.max(0, n)));
                }}
              />
            </Field>
            <Toggle
              checked={debug}
              onChange={setDebug}
              label="Debug logging"
              hint={
                <>
                  Write detailed LLM/action logs to <code className="font-mono">~/.vhidio/logs</code> on the Mac running the server.
                </>
              }
            />
          </Section>

          <Section title="System prompt">
            <div>
              <div className="mb-1.5 flex items-center justify-between">
                <label className="text-xs font-medium text-muted">Base — environment briefing</label>
                <button
                  onClick={() => setBaseOverride(null)}
                  disabled={!customized}
                  className="flex items-center gap-1 text-[11px] text-subtle transition hover:text-fg disabled:opacity-40"
                  title="Discard your edits and follow the shipped default"
                >
                  <RotateCcw size={11} /> Reset
                </button>
              </div>
              <p className="mb-2 text-[11px] text-faint">
                Sent to the model every turn.{" "}
                {customized ? "Customized — overrides the shipped default." : "Using the shipped default; future updates improve it automatically."}
              </p>
              <PromptField value={base} onChange={setBaseOverride} minRows={12} />
            </div>
            <div>
              <label className="text-xs font-medium text-muted">Append — your local setup</label>
              <p className="mb-2 mt-1 text-[11px] text-faint">Machine-specific notes (launcher, frequent apps), appended below the base. Markdown supported.</p>
              <PromptField
                value={append}
                onChange={setAppend}
                minRows={7}
                placeholder={"# Your local setup\n\n- Launcher: Raycast (cmd+g) instead of Spotlight\n- Browser: Arc\n- ..."}
              />
            </div>
          </Section>

          <Section title="Install & manage">
            <Field label="Update" hint="Updates the CLI + positioning lib; re-installs the helper to match.">
              <CommandBlock command="vhidio update && sudo vhidio setup" />
            </Field>
            <Field label="Self-check" hint="Verifies the KIRI driver and helper are ready.">
              <CommandBlock command="vhidio doctor" />
            </Field>
            <Field label="Uninstall" hint="Removes the helper, daemon, CLI, and positioning lib.">
              <CommandBlock command="sudo vhidio setup --uninstall && vhidio uninstall && rm -rf ~/.local/lib/vhidio" />
            </Field>
          </Section>
        </div>

        <div className="border-t border-line px-5 py-3 text-[11px] text-faint">Stored only in this browser. Applied to the next message you send.</div>
      </div>
    </div>
  );
}

const inputCls =
  "w-full rounded-lg border border-line bg-inset px-3 py-2 text-sm text-fg placeholder:text-faint transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-ring";

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="space-y-3">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-faint">{title}</h3>
      {children}
    </section>
  );
}

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="mb-1.5 block text-xs font-medium text-muted">{label}</label>
      {children}
      {hint && <p className="mt-1.5 text-[11px] text-faint">{hint}</p>}
    </div>
  );
}

function Toggle({ checked, onChange, label, hint }: { checked: boolean; onChange: (v: boolean) => void; label: string; hint?: React.ReactNode }) {
  return (
    <button onClick={() => onChange(!checked)} role="switch" aria-checked={checked} className="flex w-full items-start gap-3 text-left">
      <span className={`relative mt-0.5 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition ${checked ? "bg-accent" : "bg-line-strong"}`}>
        <span className={`inline-block size-4 rounded-full bg-white shadow transition ${checked ? "translate-x-[18px]" : "translate-x-0.5"}`} />
      </span>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-fg">{label}</span>
        {hint && <span className="mt-0.5 block text-[11px] leading-snug text-faint">{hint}</span>}
      </span>
    </button>
  );
}

function PromptField({ value, onChange, placeholder, minRows = 8 }: { value: string; onChange: (v: string) => void; placeholder?: string; minRows?: number }) {
  const [tab, setTab] = useState<"edit" | "preview">("edit");
  return (
    <div className="overflow-hidden rounded-lg border border-line">
      <div className="flex items-center gap-1 border-b border-line bg-inset px-1.5 py-1.5">
        {(["edit", "preview"] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className={`flex items-center gap-1 rounded-md px-2 py-0.5 text-xs font-medium capitalize transition ${
              tab === t ? "bg-surface text-fg shadow-sm" : "text-subtle hover:text-fg"
            }`}
          >
            {t === "edit" ? <Pencil size={11} /> : <Eye size={11} />}
            {t}
          </button>
        ))}
      </div>
      {tab === "edit" ? (
        <textarea
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          rows={minRows}
          spellCheck={false}
          className="block w-full resize-y bg-surface px-3 py-2.5 font-mono text-xs leading-relaxed text-fg placeholder:text-faint focus:outline-none"
        />
      ) : (
        <div className="md max-h-[55vh] overflow-y-auto bg-surface px-3 py-2.5">
          <ReactMarkdown remarkPlugins={[remarkGfm]}>{value.trim() || "_(empty)_"}</ReactMarkdown>
        </div>
      )}
    </div>
  );
}
