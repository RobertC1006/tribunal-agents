import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { formatHighlight, formatVerdict } from "./contextBuilder.js";

const SESSION_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

const OPEN_DRAFT_FILE = ".borrador-cli.json";
const LEGACY_ENTRY_FIELDS = { resumen: "summary", disidencias: "dissents", razonamiento: "reasoning" };
const ATTACHMENT_NAME_PATTERN = /^[a-zA-Z0-9_-]+\.(png|jpe?g|webp|gif)$/i;
export const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;
export const MAX_IMAGE_UPLOADS = 8;
const MIME_TO_EXT = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export function assertValidSessionId(sessionId) {
  if (typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) {
    const error = new Error(
      `ID de sesión inválido: "${sessionId}". Usa solo letras, números, guiones y guiones bajos.`
    );
    error.code = "INVALID_SESSION_ID";
    error.statusCode = 400;
    throw error;
  }
}

export class SessionStore {
  constructor(sessionsDir) {
    this.sessionsDir = sessionsDir;
    this._listCache = new Map();
  }

  async ensureDir() {
    await mkdir(this.sessionsDir, { recursive: true });
  }

  getJsonPath(sessionId) {
    assertValidSessionId(sessionId);
    return path.join(this.sessionsDir, `${sessionId}.json`);
  }

  getMarkdownPath(sessionId) {
    assertValidSessionId(sessionId);
    return path.join(this.sessionsDir, `${sessionId}.md`);
  }

  getAttachmentsDir() {
    return path.join(this.sessionsDir, "attachments");
  }

  getTracesDir() {
    return path.join(this.sessionsDir, "traces");
  }

  getTracePath(sessionId) {
    assertValidSessionId(sessionId);
    return path.join(this.getTracesDir(), `${sessionId}.trace.json`);
  }

  getAttachmentPath(fileName) {
    if (typeof fileName !== "string" || !ATTACHMENT_NAME_PATTERN.test(fileName)) {
      const error = new Error(`Nombre de adjunto inválido: "${fileName}".`);
      error.statusCode = 400;
      throw error;
    }
    return path.join(this.getAttachmentsDir(), fileName);
  }

  async saveAttachment({ dataUrl }) {
    const match = String(dataUrl || "").match(/^data:(image\/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$/);
    if (!match) {
      const error = new Error("Formato de imagen inválido. Usa PNG, JPEG, WEBP o GIF en data URL base64.");
      error.statusCode = 400;
      throw error;
    }
    const buffer = Buffer.from(match[2], "base64");
    if (buffer.length > MAX_ATTACHMENT_BYTES) {
      const error = new Error(`La imagen supera el límite permitido de ${Math.round(MAX_ATTACHMENT_BYTES / (1024 * 1024))} MB.`);
      error.statusCode = 400;
      throw error;
    }
    const ext = MIME_TO_EXT[match[1]];
    const fileName = `img-${randomUUID().slice(0, 12)}.${ext}`;
    const attachmentsDir = this.getAttachmentsDir();
    await mkdir(attachmentsDir, { recursive: true });
    const targetPath = path.join(attachmentsDir, fileName);
    await writeFile(targetPath, buffer);
    return targetPath;
  }

  async save(session) {
    await this.ensureDir();
    session.updatedAt = new Date().toISOString();

    await writeAtomic(
      this.getJsonPath(session.id),
      JSON.stringify(session, null, 2)
    );

    await writeAtomic(
      this.getMarkdownPath(session.id),
      renderMarkdownTranscript(session)
    );

    return session;
  }

  async update(sessionId, mutate) {

    assertValidSessionId(sessionId);
    const lockPath = path.join(this.sessionsDir, `${sessionId}.lock`);
    await this.ensureDir();
    await acquireLock(lockPath);
    try {
      const session = await this.load(sessionId);
      await mutate(session);
      return await this.save(session);
    } finally {
      await rm(lockPath, { force: true });
    }
  }

  async load(sessionId) {
    const session = JSON.parse(await readFile(this.getJsonPath(sessionId), "utf-8"));

    for (const entry of (session.rounds ?? []).flatMap((round) => round.entries)) {
      for (const [old, current] of Object.entries(LEGACY_ENTRY_FIELDS)) {
        if (!(old in entry)) continue;
        entry[current] ??= entry[old];
        delete entry[old];
      }
    }
    return session;
  }

  async loadOpenDraft() {
    try {
      return JSON.parse(await readFile(path.join(this.sessionsDir, OPEN_DRAFT_FILE), "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async updateOpenDraft(previous, next) {
    const draftPath = path.join(this.sessionsDir, OPEN_DRAFT_FILE);
    const lockPath = `${draftPath}.lock`;
    await this.ensureDir();
    await acquireLock(lockPath);
    try {
      if (!isDeepStrictEqual(await this.loadOpenDraft(), previous)) {
        throw new Error("El borrador guardado cambió en otra terminal. Vuelve a abrirlo para usar la versión más reciente.");
      }
      if (next) {
        await writeAtomic(draftPath, JSON.stringify(next, null, 2), 0o600);
      } else {
        await rm(draftPath, { force: true });
      }
    } finally {
      await rm(lockPath, { force: true });
    }
  }

  async loadTrace(sessionId) {
    const tracePath = this.getTracePath(sessionId);
    try {
      const raw = await readFile(tracePath, "utf-8");
      return JSON.parse(raw);
    } catch (error) {
      if (error.code === "ENOENT") return null;
      throw error;
    }
  }

  async saveRoundTrace(sessionId, roundTrace) {
    assertValidSessionId(sessionId);
    const tracesDir = this.getTracesDir();
    await mkdir(tracesDir, { recursive: true });
    const tracePath = this.getTracePath(sessionId);
    const lockPath = path.join(tracesDir, `${sessionId}.trace.lock`);

    await acquireLock(lockPath);
    try {
      const existing = (await this.loadTrace(sessionId)) || {
        sessionId,
        updatedAt: new Date().toISOString(),
        rounds: [],
      };
      const rounds = Array.isArray(existing.rounds) ? [...existing.rounds] : [];
      const index = rounds.findIndex((r) => r.number === roundTrace.number);
      if (index >= 0) {
        rounds[index] = roundTrace;
      } else {
        rounds.push(roundTrace);
      }
      const next = {
        sessionId,
        updatedAt: new Date().toISOString(),
        rounds,
      };
      await writeAtomic(tracePath, JSON.stringify(next, null, 2));
      return next;
    } finally {
      await rm(lockPath, { force: true });
    }
  }

  async list() {
    await this.ensureDir();
    const files = await readdir(this.sessionsDir);
    const jsonFiles = files.filter((f) => f !== OPEN_DRAFT_FILE && f.endsWith(".json"));
    const seen = new Set(jsonFiles);
    for (const cachedFile of this._listCache.keys()) {
      if (!seen.has(cachedFile)) this._listCache.delete(cachedFile);
    }

    const summaries = [];
    for (const file of jsonFiles) {
      try {
        const fullPath = path.join(this.sessionsDir, file);
        const info = await stat(fullPath);
        const cached = this._listCache.get(file);
        if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
          summaries.push(cached.summary);
          continue;
        }
        const raw = await readFile(fullPath, "utf-8");
        const session = JSON.parse(raw);
        if (!session?.id || !Array.isArray(session.rounds)) continue;
        const summary = {
          id: session.id,
          topic: session.topic,
          status: session.status,
          agents: session.agents,
          roundsCount: session.rounds.length,
          updatedAt: session.updatedAt,
        };
        this._listCache.set(file, { mtimeMs: info.mtimeMs, size: info.size, summary });
        summaries.push(summary);
      } catch {
        this._listCache.delete(file);

      }
    }
    return summaries.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  }
}

const LOCK_STALE_MS = 10_000;
const LOCK_WAIT_MS = 15_000;

async function acquireLock(lockPath) {
  const deadline = Date.now() + LOCK_WAIT_MS;
  while (true) {
    try {
      await writeFile(lockPath, String(process.pid), { flag: "wx" });
      return;
    } catch (error) {
      if (error.code !== "EEXIST") throw error;
    }

    const info = await stat(lockPath).catch(() => null);
    if (info && Date.now() - info.mtimeMs > LOCK_STALE_MS) {
      await rm(lockPath, { force: true });
      continue;
    }
    if (Date.now() > deadline) {
      const error = new Error(`La sesión está bloqueada por otro proceso (${lockPath}). Reintenta en unos segundos.`);
      error.statusCode = 409;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 20 + Math.random() * 30));
  }
}

async function writeAtomic(targetPath, content, mode) {
  const tempPath = `${targetPath}.${randomUUID()}.tmp`;
  try {
    await writeFile(tempPath, content, { encoding: "utf-8", flag: "wx", mode });
    await rename(tempPath, targetPath);
  } finally {
    await rm(tempPath, { force: true });
  }
}

export function renderMarkdownTranscript(session) {
  const lines = [
    `# Acta del Tribunal: ${session.topic}`,
    "",
    `- **ID de sesión:** \`${session.id}\``,
    `- **Estado:** \`${session.status}\``,
    `- **Agentes:** ${session.agents.join(", ")}`,
    ...(session.workspaceDir ? [`- **Proyecto:** \`${session.workspaceDir}\``] : []),
    ...(session.images?.length ? [`- **Imágenes:** ${session.images.map((p) => `\`${p}\``).join(", ")}`] : []),
    `- **Creada:** ${session.createdAt}`,
    `- **Actualizada:** ${session.updatedAt}`,
    "",
    "## Cápsula de contexto",
    "",
    session.context || "_Sin contexto adicional._",
    "",
  ];

  if (session.highlights?.length) {
    lines.push("## Fragmentos destacados", "");
    for (const h of session.highlights) lines.push(`- ${formatHighlight(h)}`);
    lines.push("");
  }

  for (const round of session.rounds) {
    lines.push(`## Ronda ${round.number} — ${round.type}`);
    lines.push("");
    if (round.userObjection) {
      lines.push(`> **Cuestionamiento del usuario:** ${round.userObjection}`);
      lines.push("");
    }
    for (const entry of round.entries) {
      const role = entry.role ? ` (${entry.role})` : "";
      lines.push(`### ${entry.agent}${role}`);
      lines.push("");
      if (entry.error) {
        lines.push(`- **Error:** ${entry.error}`);
      } else {
        lines.push(`- **Resumen:** ${entry.summary ?? ""}`);
        lines.push(`- **Disidencias:** ${entry.dissents ?? ""}`);
        lines.push(`- **Razonamiento completo:** ${entry.reasoning ?? ""}`);
      }
      lines.push("");
    }
  }

  for (const verdict of session.verdicts ?? []) {
    lines.push(`## Sentencia del juez · ronda ${verdict.round}`, "", formatVerdict(verdict).join("\n\n"), "");
  }

  return lines.join("\n");
}
