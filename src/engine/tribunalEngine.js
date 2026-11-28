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
// Los CLI reciben el prompt como un solo argumento y Linux corta en 128 KB (E2BIG).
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

/**
 * Motor central del Tribunal.
 * Es completamente independiente de la interfaz (puede llamarse desde CLI,
 * desde una futura UI o desde un servidor MCP sin cambiar una línea aquí).
 */
export class TribunalEngine {
  constructor({ config, store }) {
    this.config = config;
    this.store = store;
  }

  /**
   * Crea una nueva sesión hija con su cápsula de contexto, ejecuta:
   *  - Ronda 1: apertura ciega en paralelo (Promise.all)
   *  - Rondas de debate opcionales que usan los resúmenes previos
   * Al terminar, la sesión queda en estado "dormida" en disco (0 procesos activos).
   */
  async openCase({
    topic, context = "", workspaceDir = "", images = [], agents, includeDebateRound = true,
    debateRounds = includeDebateRound ? 1 : 0, timeoutMs, signal, onRound, onAgentStart, onAgentDone,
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

    const roundOptions = { targetAgents: selectedAgents, images: resolvedImages, signal, onRound, onAgentStart, onAgentDone };
    // Cada ronda devuelve la versión del disco, así el debate ve lo añadido entretanto (destacados).
    let current = session;
    try {
      current = await this.runRound(current, { ...roundOptions, roundType: "apertura" });
      for (let i = 0; i < debateRounds; i += 1) {
        // Sin ninguna postura, otra ronda solo repetiría los mismos fallos o timeouts.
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

  /**
   * Despierta temporalmente una sesión dormida, inyecta la objeción del usuario,
   * recoge las nuevas respuestas y vuelve a guardarla como "dormida".
   */
  async challengeCase({ sessionId, objection, images = [], targetAgents, timeoutMs, signal, onRound, onAgentStart, onAgentDone }) {
    assertInputSize(objection, "La objeción");
    const validatedTimeout = validateTimeoutMs(timeoutMs);
    const resolvedImages = await resolveImagePaths(images);
    return this.resumeCase(sessionId, targetAgents, {
      roundType: "cuestionamiento",
      userObjection: objection,
      images: resolvedImages,
      timeoutMs: validatedTimeout,
      signal,
      onRound,
      onAgentStart,
      onAgentDone,
    });
  }

  /**
   * Despierta una sesión dormida para que los magistrados debatan entre sí
   * sobre la última ronda (apertura o cuestionamiento previo).
   */
  async debateCase({ sessionId, targetAgents, timeoutMs, signal, onRound, onAgentStart, onAgentDone }) {
    const validatedTimeout = validateTimeoutMs(timeoutMs);
    return this.resumeCase(sessionId, targetAgents, {
      roundType: "debate",
      timeoutMs: validatedTimeout,
      signal,
      onRound,
      onAgentStart,
      onAgentDone,
    });
  }

  async proposeVerdict({ sessionId, agent: name, signal }) {
    const session = await this.store.load(sessionId);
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
    });
  }

  /**
   * Fija un fragmento de lo que dijo un agente. Queda en la sesión y se envía
   * a los magistrados en cada ronda siguiente hasta que se quite.
   */
  async highlightCase({ sessionId, round, agent, text, note = "" }) {
    const fragment = typeof text === "string" ? text.trim() : "";
    const cleanNote = typeof note === "string" ? note.trim() : "";
    if (!fragment || fragment.length > MAX_HIGHLIGHT_CHARS || cleanNote.length > MAX_HIGHLIGHT_CHARS) {
      throw badRequest(`El fragmento es obligatorio y, igual que la nota, admite hasta ${MAX_HIGHLIGHT_CHARS} caracteres.`);
    }
    return this.store.update(sessionId, (session) => {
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
      const highlights = session.highlights || [];
      if (!highlights.some((h) => h.id === highlightId)) {
        const error = new Error(`El destacado "${highlightId}" no existe en ${sessionId}.`);
        error.statusCode = 404;
        throw error;
      }
      session.highlights = highlights.filter((h) => h.id !== highlightId);
    });
  }

  /**
   * Inspecciona una sesión dormida sin llamar a ninguna IA (costo 0 tokens).
   */
  async inspectCase(sessionId) {
    return this.store.load(sessionId);
  }

  async listCases() {
    return this.store.list();
  }

  async runRound(
    session,
    { roundType, targetAgents, userObjection = "", images = [], timeoutMs: roundTimeoutMs, signal, onRound, onAgentStart, onAgentDone },
  ) {
    const agents = targetAgents.map((name) =>
      createAgent(name, this.config.agents[name])
    );
    const roundNumber = session.rounds.length + 1;
    const roundImages = [...new Set([...(session.images || []), ...(images || [])])];

    const entries = await Promise.all(
      agents.map(async (agent) => {
        const prompt = buildPrompt({
          session,
          agent,
          roundType,
          objection: userObjection,
          images: roundImages,
        });

        const startedAt = Date.now();
        onAgentStart?.({ agent: agent.name, roundNumber, roundType });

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
            // Un magistrado opina; nunca modifica archivos, haya o no carpeta de proyecto.
            readOnly: true,
            signal,
          });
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

    // Cada agente convierte la cancelación en una entrada con error; no se guarda
    // como ronda válida y se corta el resto del debate.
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
    // La ronda se añade sobre la versión más reciente del disco: si otro proceso
    // guardó algo mientras los agentes pensaban (p. ej. un destacado), se conserva.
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
    onRound?.(round);
    return saved;
  }

  async setStatus(sessionId, status) {
    return this.store.update(sessionId, (session) => {
      session.status = status;
    });
  }

  /**
   * Ronda sobre un caso ya guardado (cuestionamiento o réplica).
   * Los agentes se consultan sin candado; el candado solo protege cada escritura.
   */
  async resumeCase(sessionId, targetAgents, roundOptions) {
    const session = await this.store.load(sessionId);
    const agentsToAsk = Array.isArray(targetAgents) && targetAgents.length > 0 ? [...new Set(targetAgents)] : session.agents;
    // Antes del try: el contexto del caso solo llega a sus magistrados, y un rechazo no lo marca «interrumpida».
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
