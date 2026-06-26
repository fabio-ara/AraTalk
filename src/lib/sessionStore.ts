import type { SessionRecord } from "../types/transcription";

const storageKey = "aratalk.sessions";

export function loadSessions(): SessionRecord[] {
  const raw = localStorage.getItem(storageKey);
  if (!raw) {
    return [];
  }

  try {
    const parsed = JSON.parse(raw) as SessionRecord[];
    if (!Array.isArray(parsed)) {
      return [];
    }
    return parsed.map((session) => ({
      ...session,
      debugLogs: Array.isArray(session.debugLogs) ? session.debugLogs : []
    }));
  } catch {
    return [];
  }
}

export function saveSessions(sessions: SessionRecord[]) {
  localStorage.setItem(storageKey, JSON.stringify(sessions));
}

export function upsertSession(nextSession: SessionRecord) {
  const current = loadSessions();
  const updated = [
    nextSession,
    ...current.filter((session) => session.id !== nextSession.id)
  ].slice(0, 40);

  saveSessions(updated);
  return updated;
}

export function deleteSession(sessionId: string) {
  const updated = loadSessions().filter((session) => session.id !== sessionId);
  saveSessions(updated);
  return updated;
}

export function buildSessionText(session: SessionRecord) {
  return session.entries
    .map((entry) =>
      [
        entry.sourceText.trim(),
        entry.translatedText.trim() ? `=> ${entry.translatedText.trim()}` : ""
      ]
        .filter(Boolean)
        .join("\n")
    )
    .filter(Boolean)
    .join("\n\n");
}
