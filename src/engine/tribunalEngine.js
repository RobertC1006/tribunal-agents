import { randomBytes } from "node:crypto";
import { stat } from "node:fs/promises";
import path from "node:path";
import { createAgent } from "../agents/registry.js";
import { buildPrompt } from "../sessions/contextBuilder.js";

export const MAX_DEBATE_ROUNDS = 5;
export const WORKSPACE_TIMEOUT_MS = 300000;
export const HIGH_EFFORT_TIMEOUT_MS = 180000;
export const XHIGH_EFFORT_TIMEOUT_MS = 300000;
export const MIN_TIMEOUT_MS = 1000;
export const MAX_TIMEOUT_MS = 3600000;
export const MAX_HIGHLIGHT_CHARS = 2000;
export const MAX_HIGHLIGHTS = 10;
export const MAX_TRACE_CHARS_PER_AGENT = 50000;

function createAgentTraceBuffer(maxChars = MAX_TRACE_CHARS_PER_AGENT) {
  const steps = [];
  let totalChars = 0;
  let truncated = false;

  return {
    push(event, timestamp) {
      if (!event || (event.kind !== "thinking" && event.kind !== "tool")) return;
      if (typeof event.text !== "string" || !event.text) return;
      const remaining = maxChars - totalChars;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      const chunk = event.text.length > remaining ? event.text.slice(0, remaining) : event.text;
      if (event.text.length > remaining) truncated = true;
      totalChars += chunk.length;

      const last = steps.at(-1);
      if (event.kind === "thinking" && event.incremental && last?.kind === "thinking" && last._incremental) {
        last.text += chunk;
        return;
      }
      steps.push({
        kind: event.kind,
        text: chunk,
        timestamp,
        _incremental: Boolean(event.incremental),
      });
    },
    toTrace() {
      const cleanSteps = steps
        .map(({ kind, text, timestamp }) => ({ kind, text: text.trim(), timestamp }))
        .filter((step) => step.text.length > 0);
      if (cleanSteps.length === 0) return null;
      return {
        steps: cleanSteps,
        ...(truncated ? { truncated: true } : {}),
      };
    },
  };
}

export const MAX_INPUT_CHARS = 20000;

function assertInputSize(text, what) {
  if (String(text || "").length > MAX_INPUT_CHARS) {
    throw badRequest(`${what} admite hasta ${MAX_INPUT_CHARS} caracteres. Resúmelo o pasa los archivos como carpeta del proyecto.`);
  }
}

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function assertCaseOpen(session) {
  if (session.status === "cerrada") {
    throw badRequest(`El caso ${session.id} está cerrado tras la sentencia. Reábrelo primero para continuar.`);
  }
}

export function resolveAgentTimeoutMs(
  agentConfig = {},
  { sessionTimeoutMs, roundTimeoutMs, hasWorkspace = false } = {},
) {
  const effort = String(agentConfig.reasoningEffort || "").toLowerCase();
  const model = String(agentConfig.model || "").toLowerCase();
  let effortFloor = 0;
  if (effort === "xhigh" || /(?:^|[-_])xhigh$/.test(model)) {
    effortFloor = XHIGH_EFFORT_TIMEOUT_MS;
  } else if (effort === "high" || /(?:^|[-_])high$/.test(model)) {
    effortFloor = HIGH_EFFORT_TIMEOUT_MS;
  }

  const profileTimeout = agentConfig.timeoutMs || 90000;
  const explicitTimeout = roundTimeoutMs || sessionTimeoutMs || 0;
  const workspaceFloor = hasWorkspace ? WORKSPACE_TIMEOUT_MS : 0;

  return Math.max(profileTimeout, explicitTimeout, effortFloor, workspaceFloor);
}

function validateTimeoutMs(timeoutMs) {
  if (timeoutMs === undefined) return undefined;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < MIN_TIMEOUT_MS || timeoutMs > MAX_TIMEOUT_MS) {
    throw badRequest(`El timeout debe estar entre ${MIN_TIMEOUT_MS / 1000} y ${MAX_TIMEOUT_MS / 1000} segundos.`);
  }
  return timeoutMs;
}

async function resolveWorkspaceDir(workspaceDir) {
  if (!workspaceDir) return undefined;
  const resolved = path.resolve(workspaceDir);
  let info;
  try {
    info = await stat(resolved);
  } catch {
    throw badRequest(`El directorio del proyecto no existe: "${resolved}".`);
  }
  if (!info.isDirectory()) {
    throw badRequest(`La ruta del proyecto no es una carpeta: "${resolved}".`);
  }
  return resolved;
}

async function resolveImagePaths(images = []) {
  if (!Array.isArray(images) || images.length === 0) return [];
  const resolved = [];
  for (const rawPath of images) {
    if (typeof rawPath !== "string" || !rawPath.trim()) continue;
    const fullPath = path.resolve(rawPath.trim());
    let info;
    try {
      info = await stat(fullPath);
    } catch {
      throw badRequest(`La imagen adjunta no existe: "${fullPath}".`);
    }
    if (!info.isFile()) {
      throw badRequest(`La ruta de imagen no es un archivo válido: "${fullPath}".`);
    }
    resolved.push(fullPath);
  }
  return resolved;
}

export class TribunalEngine {
  constructor({ config, store }) {
    this.config = config;
    this.store = store;
  }

  async openCase({
    topic, context = "", workspaceDir = "", images = [], agents, includeDebateRound = true,
    debateRounds = includeDebateRound ? 1 : 0, timeoutMs, liveThinking, signal,
    onRound, onAgentStart, onAgentDone, onAgentEvent,
  }) {
    if (!Number.isSafeInteger(debateRounds) || debateRounds < 0 || debateRounds > MAX_DEBATE_ROUNDS) {
      throw badRequest(`El número de rondas de debate debe ser un entero no negativo (entre 0 y ${MAX_DEBATE_ROUNDS}).`);
    }

    assertInputSize(`${topic || ""}${context || ""}`, "El tema junto con el contexto");
    const validatedTimeout = validateTimeoutMs(timeoutMs);
    const resolvedWorkspace = await resolveWorkspaceDir(workspaceDir);
    const resolvedImages = await resolveImagePaths(images);

    const selectedAgents =
      Array.isArray(agents) && agents.length > 0
        ? [...new Set(agents)]
        : this.config.defaultAgents;

    const unknownAgents = selectedAgents.filter((name) => !this.config.agents?.[name]);
    if (unknownAgents.length) {
      throw badRequest(
        `Agente(s) no configurado(s): ${unknownAgents.join(", ")}. Disponibles: ${Object.keys(this.config.agents || {}).join(", ")}.`
      );
    }

    const id = generateSessionId();
    const now = new Date().toISOString();

    const session = {
      id,
      topic,
      context,
      ...(resolvedWorkspace ? { workspaceDir: resolvedWorkspace } : {}),
      ...(resolvedImages.length ? { images: resolvedImages } : {}),
      ...(validatedTimeout ? { timeoutMs: validatedTimeout } : {}),
      status: "activa",
      agents: selectedAgents,
      createdAt: now,
      updatedAt: now,
      rounds: [],
    };

    const roundOptions = {
      targetAgents: selectedAgents,
      images: resolvedImages,
      liveThinking,
      signal,
      onRound,
      onAgentStart,
      onAgentDone,
      onAgentEvent,
    };
    let current = session;
    try {
      current = await this.runRound(current, { ...roundOptions, roundType: "apertura" });
      for (let i = 0; i < debateRounds; i += 1) {

        if (current.rounds.at(-1).entries.every((entry) => entry.error)) break;
        current = await this.runRound(current, { ...roundOptions, roundType: "debate" });
      }
      return await this.setStatus(id, "dormida");
    } catch (error) {
      if (current.rounds.length > 0) {
        await this.setStatus(id, "interrumpida").catch(() => {});
      }
      throw error;
    }
  }

  async challengeCase({
    sessionId, objection, images = [], targetAgents, timeoutMs, liveThinking, signal,
    onRound, onAgentStart, onAgentDone, onAgentEvent,
  }) {
    assertInputSize(objection, "La objeción");
    const validatedTimeout = validateTimeoutMs(timeoutMs);
    const resolvedImages = await resolveImagePaths(images);
    return this.resumeCase(sessionId, targetAgents, {
      roundType: "cuestionamiento",
      userObjection: objection,
      images: resolvedImages,
      timeoutMs: validatedTimeout,
      liveThinking,
      signal,
      onRound,
      onAgentStart,
      onAgentDone,
      onAgentEvent,
    });
  }

  async debateCase({
    sessionId, targetAgents, timeoutMs, liveThinking, signal,
    onRound, onAgentStart, onAgentDone, onAgentEvent,
  }) {
    const validatedTimeout = validateTimeoutMs(timeoutMs);
    return this.resumeCase(sessionId, targetAgents, {
      roundType: "debate",
      timeoutMs: validatedTimeout,
      liveThinking,
      signal,
      onRound,
      onAgentStart,
      onAgentDone,
      onAgentEvent,
    });
  }

  async proposeVerdict({ sessionId, agent: name, signal }) {
    const session = await this.store.load(sessionId);
    assertCaseOpen(session);
    const round = session.rounds.at(-1)?.number;
    if (!round) throw badRequest("El caso necesita al menos una ronda para proponer una sentencia.");
    if (!session.agents.includes(name)) throw badRequest(`"${name}" no participa en ${sessionId}.`);
    const agent = createAgent(name, this.config.agents[name]);
    const roundType = "sentencia";
    const { summary, dissents, reasoning } = await agent.ask({
      prompt: buildPrompt({ session, agent, roundType }),
      topic: session.topic,
      roundType,
      cwd: session.workspaceDir,
      timeoutMs: resolveAgentTimeoutMs(agent.config, {
        sessionTimeoutMs: session.timeoutMs,
        hasWorkspace: Boolean(session.workspaceDir),
      }),
      readOnly: true,
      signal,
    });
    return { round, agent: name, summary, dissents, reasoning };
  }

  async recordVerdict({ sessionId, round, agent, summary, dissents = "", reasoning = "" }) {
    if (typeof summary !== "string" || !summary.trim()) {
      throw badRequest("La sentencia debe incluir una decisión.");
    }
    if (typeof dissents !== "string" || typeof reasoning !== "string") {
      throw badRequest("Las disidencias y el fundamento deben ser texto.");
    }
    return this.store.update(sessionId, (session) => {
      assertCaseOpen(session);
      if (!session.rounds.length) throw badRequest("El caso necesita al menos una ronda para guardar una sentencia.");
      if (session.rounds.at(-1).number !== round) {
        throw badRequest("Ya hay rondas posteriores. Revisa el acta y redacta una sentencia para la última ronda.");
      }
      if (agent !== undefined && !session.agents.includes(agent)) {
        throw badRequest(`"${agent}" no participa en ${sessionId}.`);
      }
      session.verdicts ??= [];
      session.verdicts.push({
        round, agent, summary: summary.trim(), dissents: dissents.trim(), reasoning: reasoning.trim(),
        createdAt: new Date().toISOString(),
      });
      session.status = "cerrada";
    });
  }

  async reopenCase(sessionId) {
    return this.store.update(sessionId, (session) => {
      if (session.status !== "cerrada") {
        throw badRequest(`El caso ${sessionId} no está cerrado (estado actual: ${session.status}).`);
      }
      session.status = "dormida";
    });
  }

  async highlightCase({ sessionId, round, agent, text, note = "" }) {
    const fragment = typeof text === "string" ? text.trim() : "";
    const cleanNote = typeof note === "string" ? note.trim() : "";
    if (!fragment || fragment.length > MAX_HIGHLIGHT_CHARS || cleanNote.length > MAX_HIGHLIGHT_CHARS) {
      throw badRequest(`El fragmento es obligatorio y, igual que la nota, admite hasta ${MAX_HIGHLIGHT_CHARS} caracteres.`);
    }
    return this.store.update(sessionId, (session) => {
      assertCaseOpen(session);
      const roundNumber = Number(round);
      const target = session.rounds.find((r) => r.number === roundNumber);
      if (!target?.entries.some((entry) => entry.agent === agent && !entry.error)) {
        throw badRequest(`No hay una respuesta de "${agent}" en la ronda ${round} de ${sessionId}.`);
      }
      const highlights = session.highlights || [];
      if (highlights.length >= MAX_HIGHLIGHTS) {
        throw badRequest(`Un caso admite como máximo ${MAX_HIGHLIGHTS} destacados. Quita alguno antes de añadir otro.`);
      }
      const next =Math.max(0, ...highlights.map((h) => Number(h.id.slice(1)) || 0)) + 1;
      session.highlights = [...highlights, {
        id: `d${next}`,
        round: roundNumber,
        agent,
        text: fragment,
        ...(cleanNote ? { note: cleanNote } : {}),
        createdAt: new Date().toISOString(),
      }];
    });
  }

  async removeHighlight({ sessionId, highlightId }) {
    return this.store.update(sessionId, (session) => {
      assertCaseOpen(session);
      const highlights = session.highlights || [];
      if (!highlights.some((h) => h.id === highlightId)) {
        const error = new Error(`El destacado "${highlightId}" no existe en ${sessionId}.`);
        error.statusCode = 404;
        throw error;
      }
      session.highlights = highlights.filter((h) => h.id !== highlightId);
    });
  }

  async inspectCase(sessionId) {
    return this.store.load(sessionId);
  }

  async inspectTrace(sessionId) {
    return this.store.loadTrace(sessionId);
  }

  async listCases() {
    return this.store.list();
  }

  async runRound(
    session,
    {
      roundType,
      targetAgents,
      userObjection = "",
      images = [],
      timeoutMs: roundTimeoutMs,
      liveThinking,
      signal,
      onRound,
      onAgentStart,
      onAgentDone,
      onAgentEvent,
    },
  ) {
    const agents = targetAgents.map((name) =>
      createAgent(name, this.config.agents[name])
    );
    const roundNumber = session.rounds.length + 1;
    const roundImages = [...new Set([...(session.images || []), ...(images || [])])];
    const streamThinking = liveThinking ?? Boolean(this.config.liveThinking);
    const traceBuffers = new Map();

    const entries = await Promise.all(
      agents.map(async (agent) => {
        const prompt = buildPrompt({
          session,
          agent,
          roundType,
          objection: userObjection,
          images: roundImages,
          liveThinking: streamThinking,
        });

        const startedAt = Date.now();
        const traceBuffer = streamThinking ? createAgentTraceBuffer() : null;
        if (traceBuffer) traceBuffers.set(agent.name, traceBuffer);
        onAgentStart?.({ agent: agent.name, roundNumber, roundType });

        const handleEvent = streamThinking
          ? (event) => {
              const timestamp = new Date().toISOString();
              traceBuffer.push(event, timestamp);
              onAgentEvent?.({
                agent: agent.name,
                roundNumber,
                roundType,
                kind: event.kind,
                text: event.text,
                ...(event.incremental ? { incremental: true } : {}),
                timestamp,
              });
            }
          : undefined;

        try {
          const timeoutMs = resolveAgentTimeoutMs(agent.config, {
            sessionTimeoutMs: session.timeoutMs,
            roundTimeoutMs,
            hasWorkspace: Boolean(session.workspaceDir),
          });
          const result = await agent.ask({
            prompt,
            roundType,
            topic: session.topic,
            cwd: session.workspaceDir,
            timeoutMs,
            images: roundImages,

            readOnly: true,
            liveThinking: streamThinking,
            onEvent: handleEvent,
            signal,
          });
          if (streamThinking && result.deliberation && !traceBuffer?.toTrace()?.steps.some((s) => s.kind === "thinking")) {
            handleEvent?.({ kind: "thinking", text: result.deliberation });
          }
          const durationMs = Date.now() - startedAt;
          onAgentDone?.({ agent: agent.name, roundNumber, roundType, durationMs, ok: true });
          return {
            agent: agent.name,
            role: agent.role,
            ...(agent.config.model ? { model: agent.config.model } : {}),
            summary: result.summary,
            dissents: result.dissents,
            reasoning: result.reasoning,
            durationMs,
            timestamp: new Date().toISOString(),
          };
        } catch (error) {
          const durationMs = Date.now() - startedAt;
          onAgentDone?.({
            agent: agent.name,
            roundNumber,
            roundType,
            durationMs,
            ok: false,
            error: error.message,
          });
          return {
            agent: agent.name,
            role: agent.role,
            ...(agent.config.model ? { model: agent.config.model } : {}),
            error: error.message,
            durationMs,
            timestamp: new Date().toISOString(),
          };
        }
      })
    );

    if (signal?.aborted) {
      const error = new Error("Ronda cancelada por el usuario.");
      error.name = "AbortError";
      throw error;
    }

    const round = {
      number: roundNumber,
      type: roundType,
      userObjection: userObjection || undefined,
      images: images.length ? images : undefined,
      entries,
    };

    const commit = (fresh) => {
      round.number = fresh.rounds.length + 1;
      fresh.rounds.push(round);
    };
    let saved;
    if (session.rounds.length === 0) {
      commit(session);
      saved = await this.store.save(session);
    } else {
      saved = await this.store.update(session.id, commit);
    }

    let roundTrace;
    if (streamThinking) {
      const agentsTrace = {};
      for (const [agentName, buffer] of traceBuffers) {
        const trace = buffer.toTrace();
        if (trace) agentsTrace[agentName] = trace;
      }
      if (Object.keys(agentsTrace).length > 0) {
        roundTrace = {
          number: round.number,
          type: roundType,
          agents: agentsTrace,
        };
        await this.store.saveRoundTrace(saved.id, roundTrace);
      }
    }

    await onRound?.(round, roundTrace);
    return saved;
  }

  async setStatus(sessionId, status) {
    return this.store.update(sessionId, (session) => {
      session.status = status;
    });
  }

  async resumeCase(sessionId, targetAgents, roundOptions) {
    const session = await this.store.load(sessionId);
    assertCaseOpen(session);
    const agentsToAsk = Array.isArray(targetAgents) && targetAgents.length > 0 ? [...new Set(targetAgents)] : session.agents;

    const outsiders = agentsToAsk.filter((name) => !session.agents.includes(name));
    if (outsiders.length) {
      throw badRequest(
        `${outsiders.join(", ")} no participa en ${sessionId}. Magistrados del caso: ${session.agents.join(", ")}.`
      );
    }
    try {
      await this.runRound(session, { ...roundOptions, targetAgents: agentsToAsk });
      return await this.setStatus(sessionId, "dormida");
    } catch (error) {
      await this.setStatus(sessionId, "interrumpida").catch(() => {});
      throw error;
    }
  }
}

function generateSessionId() {
  const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const suffix = randomBytes(3).toString("hex");
  return `caso-${date}-${suffix}`;
}
