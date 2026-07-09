// Browser-only persistence (no cloud storage by design).
//   - localStorage: API key, server URL, and session structure (small JSON).
//   - IndexedDB:    screenshot base64 (id -> JPEG); localStorage's ~5MB cap fills
//                   after a handful of shots, so the heavy data goes here.
// Every function here touches browser globals — call only on the client.

import type { ReasoningEffort, Session } from "./types";

const KEY_OPENAI = "vhidio.openaiKey";
const KEY_SERVER = "vhidio.serverUrl";
const KEY_SESSIONS = "vhidio.sessions";
const KEY_DEBUG = "vhidio.debug";
const KEY_REASONING = "vhidio.reasoningEffort";
const KEY_MAX_STEPS = "vhidio.maxSteps";
const KEY_SETTLE_MS = "vhidio.settleMs";
const KEY_SYS_BASE = "vhidio.systemPromptBase"; // user override of the base prompt; absent => use shipped default
const KEY_SYS_APPEND = "vhidio.systemPromptAppend"; // user's appended local setup; absent => none
const KEY_ENTERED = "vhidio.entered"; // user has left the onboarding for the console at least once

export const DEFAULT_SERVER_URL = "http://127.0.0.1:8765";
export const DEFAULT_REASONING_EFFORT: ReasoningEffort = "high";
const REASONING_EFFORTS = new Set<ReasoningEffort>(["none", "low", "medium", "high", "xhigh"]);

// Loop step cap. Mirrors the server's own bounds (default/limit live in serve.ts);
// the server re-clamps regardless, so this is a UX guard, not the source of truth.
export const DEFAULT_MAX_STEPS = 50;
export const MAX_STEPS_LIMIT = 200;

// Settle (ms) after each action before the screenshot. Mirrors serve.ts bounds;
// 0 disables. Server re-clamps, so this is a UX guard only.
export const DEFAULT_SETTLE_MS = 300;
export const MAX_SETTLE_MS = 5000;

export const loadKey = () => localStorage.getItem(KEY_OPENAI) ?? "";
export const saveKey = (v: string) => localStorage.setItem(KEY_OPENAI, v);

export const loadServerUrl = () => localStorage.getItem(KEY_SERVER) ?? DEFAULT_SERVER_URL;
export const saveServerUrl = (v: string) => localStorage.setItem(KEY_SERVER, v || DEFAULT_SERVER_URL);

export const loadDebug = () => localStorage.getItem(KEY_DEBUG) === "1";
export const saveDebug = (v: boolean) => localStorage.setItem(KEY_DEBUG, v ? "1" : "0");

// Sticky once true: the user has entered the console, so never bounce them back
// to onboarding (even if they later clear all sessions while disconnected).
export const loadEntered = () => localStorage.getItem(KEY_ENTERED) === "1";
export const saveEntered = (v: boolean) => localStorage.setItem(KEY_ENTERED, v ? "1" : "0");

export const loadReasoningEffort = (): ReasoningEffort => {
  const v = localStorage.getItem(KEY_REASONING);
  return REASONING_EFFORTS.has(v as ReasoningEffort) ? (v as ReasoningEffort) : DEFAULT_REASONING_EFFORT;
};
export const saveReasoningEffort = (v: ReasoningEffort) => localStorage.setItem(KEY_REASONING, v);

export const loadMaxSteps = (): number => {
  const v = Number(localStorage.getItem(KEY_MAX_STEPS));
  return Number.isInteger(v) && v >= 1 && v <= MAX_STEPS_LIMIT ? v : DEFAULT_MAX_STEPS;
};
export const saveMaxSteps = (v: number) =>
  localStorage.setItem(KEY_MAX_STEPS, String(Math.min(MAX_STEPS_LIMIT, Math.max(1, Math.floor(v)))));

export const loadSettleMs = (): number => {
  // getItem returns null when unset → Number(null) === 0, which passes the
  // `>= 0` guard and silently becomes 0 (the lower bound, unlike maxSteps' `>= 1`).
  // Treat "never configured" as the default explicitly.
  const raw = localStorage.getItem(KEY_SETTLE_MS);
  if (raw === null) return DEFAULT_SETTLE_MS;
  const v = Number(raw);
  return Number.isInteger(v) && v >= 0 && v <= MAX_SETTLE_MS ? v : DEFAULT_SETTLE_MS;
};
export const saveSettleMs = (v: number) =>
  localStorage.setItem(KEY_SETTLE_MS, String(Math.min(MAX_SETTLE_MS, Math.max(0, Math.floor(v)))));

// System prompt — base override + appended local setup. Persist ONLY the override
// (null = user hasn't customized the base, so render the shipped default and let a
// future default reach them). Append is removed when blank.
export const loadSystemBaseOverride = (): string | null => localStorage.getItem(KEY_SYS_BASE);
export const saveSystemBaseOverride = (v: string | null) =>
  v === null ? localStorage.removeItem(KEY_SYS_BASE) : localStorage.setItem(KEY_SYS_BASE, v);

export const loadSystemAppend = (): string => localStorage.getItem(KEY_SYS_APPEND) ?? "";
export const saveSystemAppend = (v: string) =>
  v.trim() ? localStorage.setItem(KEY_SYS_APPEND, v) : localStorage.removeItem(KEY_SYS_APPEND);

export function loadSessions(): Session[] {
  try {
    return JSON.parse(localStorage.getItem(KEY_SESSIONS) ?? "[]") as Session[];
  } catch {
    return [];
  }
}
export const saveSessions = (s: Session[]) => localStorage.setItem(KEY_SESSIONS, JSON.stringify(s));

// --- IndexedDB: screenshots -------------------------------------------------

const DB_NAME = "vhidio";
const STORE = "screenshots";

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function putShot(id: string, base64: string): Promise<void> {
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put(base64, id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

export async function getShot(id: string): Promise<string | undefined> {
  const db = await openDb();
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const r = db.transaction(STORE, "readonly").objectStore(STORE).get(id);
      r.onsuccess = () => resolve(r.result as string | undefined);
      r.onerror = () => reject(r.error);
    });
  } finally {
    db.close();
  }
}

export async function deleteShots(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const db = await openDb();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      const store = tx.objectStore(STORE);
      for (const id of ids) store.delete(id);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}
