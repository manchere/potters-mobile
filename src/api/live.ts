import { useEffect, useRef } from "react";
import { AppState } from "react-native";

import { API_BASE_URL } from "../config";
import * as authStorage from "./authStorage";

// Live updates from PottersPortalServer's /api/live WebSocket (see
// Server/LiveUpdates.h): whenever anyone -- another member, the desktop
// app -- changes data, the server names the tables that changed and screens
// showing them re-load.
//
// Listeners get the changed table names (e.g. ["duties"]), or null after a
// reconnect: changes made while disconnected aren't replayed, so anything
// on screen should simply re-load.
//
// The socket is only open while signed in and the app is in the
// foreground (the server only watches the database while someone is
// connected); coming back to the app reconnects and re-loads.
type Listener = (tables: string[] | null) => void;

const LIVE_URL = `${API_BASE_URL.replace(/^http/, "ws")}/api/live`;
const MAX_RETRY_MS = 30000;

const listeners = new Set<Listener>();
let socket: WebSocket | null = null;
let wanted = false;
let retryMs = 1000;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
// The first connection after startLive() follows a fresh load of every
// screen, so only later ones ask screens to re-load.
let connectedBefore = false;

function emit(tables: string[] | null) {
  for (const listener of [...listeners]) {
    listener(tables);
  }
}

async function connect() {
  if (!wanted || socket || AppState.currentState === "background") {
    return;
  }
  const token = await authStorage.getToken();
  if (!token || !wanted || socket) {
    return;
  }
  const ws = new WebSocket(LIVE_URL);
  socket = ws;
  ws.onopen = () => {
    ws.send(JSON.stringify({ type: "auth", token }));
  };
  ws.onmessage = (event) => {
    let message: { type?: string; tables?: unknown };
    try {
      message = JSON.parse(String(event.data));
    } catch {
      return;
    }
    if (message.type === "ready") {
      retryMs = 1000;
      if (connectedBefore) {
        emit(null);
      }
      connectedBefore = true;
    } else if (message.type === "changes" && Array.isArray(message.tables)) {
      emit(message.tables.filter((table): table is string => typeof table === "string"));
    }
  };
  ws.onclose = (event) => {
    if (socket !== ws) {
      return;
    }
    socket = null;
    // 1008: the server turned the token down. The app's next API call gets
    // a 401 and signs out; don't keep knocking until then.
    if (event.code === 1008 || !wanted) {
      return;
    }
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, retryMs);
    retryMs = Math.min(retryMs * 2, MAX_RETRY_MS);
  };
}

function disconnect() {
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  const ws = socket;
  socket = null;
  ws?.close();
}

AppState.addEventListener("change", (state) => {
  if (state === "background") {
    disconnect();
  } else if (state === "active") {
    connect();
  }
});

// Called on signing in (or launching signed in) and on signing out.
export function startLive() {
  if (wanted) {
    return;
  }
  wanted = true;
  connectedBefore = false;
  retryMs = 1000;
  connect();
}

export function stopLive() {
  wanted = false;
  disconnect();
}

// Subscribes to changes; returns the unsubscribe function.
export function onLiveChange(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Calls onChange whenever one of the tables changes (or after a reconnect),
// for as long as the component is mounted.
export function useLiveChanges(tables: readonly string[], onChange: () => void) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const key = tables.join(",");
  useEffect(() => {
    const watched = key.split(",");
    return onLiveChange((changed) => {
      if (touchesAny(changed, watched)) {
        onChangeRef.current();
      }
    });
  }, [key]);
}

// Whether a listener's argument concerns any of `tables` (a reconnect,
// null, concerns everything).
export function touchesAny(changed: string[] | null, tables: readonly string[]): boolean {
  return !changed || changed.some((table) => tables.includes(table));
}

// The tables behind each kind of data, for useFocusLoad / useLiveChanges.
export const LIVE = {
  items: ["items", "item_tags", "tags", "categories"],
  songs: ["songs"],
  feedback: ["feedback", "users"],
  // A member's own duties and requests, with names of duties and partners.
  myDuties: ["duties", "duty_types", "users", "non_availability_requests"],
  calendar: ["availability_marks", "duties", "duty_types", "non_availability_requests"],
  schedule: ["duties", "duty_types", "users", "teams", "availability_marks", "non_availability_requests"],
  access: ["access_rules", "duties"],
} as const;
