import { rm } from "node:fs/promises";
import { Router } from "express";
import { MAX_IMAGE_UPLOADS } from "../../sessions/sessionStore.js";

export function createCasesRouter() {
  const router = Router();

  router.get("/attachments/:filename", (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const filePath = engine.store.getAttachmentPath(req.params.filename);
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.sendFile(filePath, (err) => {
        if (err) {
          if (err.code === "ENOENT") {
            return res.status(404).json({ ok: false, error: "Adjunto no encontrado." });
          }
          next(err);
        }
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const cases = await engine.listCases();
      res.json({ ok: true, data: cases });
    } catch (error) {
      next(error);
    }
  });

  router.post("/", async (req, res, next) => {
    const uploads = [];
    try {
      const { engine } = req.tribunal;
      const {
        topic,
        context = "",
        workspaceDir = "",
        images = [],
        imageUploads = [],
        agents,
        includeDebateRound = true,
        debateRounds,
      } = req.body || {};

      if (!topic || typeof topic !== "string") {
        throw badRequest("El campo 'topic' es obligatorio y debe ser texto.");
      }
      checkNames(agents, "agents");
      await saveUploads(engine.store, imageUploads, uploads);
      const timeoutMs = parseTimeoutMs(req.body);

      const session = await engine.openCase({
        topic,
        context,
        workspaceDir,
        images: [...(Array.isArray(images) ? images : []), ...uploads],
        agents,
        signal: abortOnClose(res),
        ...(debateRounds !== undefined ? { debateRounds } : { includeDebateRound }),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });

      res.status(201).json({ ok: true, data: session });
    } catch (error) {
      await dropUploads(error, uploads);
      next(error);
    }
  });

  router.get("/:sessionId", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const session = await engine.inspectCase(req.params.sessionId);
      res.json({ ok: true, data: session });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  router.post("/:sessionId/cuestionar", async (req, res, next) => {
    const uploads = [];
    try {
      const { engine } = req.tribunal;
      const { objection, targetAgents, images = [], imageUploads = [] } = req.body || {};

      if (!objection || typeof objection !== "string") {
        throw badRequest("El campo 'objection' es obligatorio y debe ser texto.");
      }
      checkNames(targetAgents, "targetAgents");
      await saveUploads(engine.store, imageUploads, uploads);
      const timeoutMs = parseTimeoutMs(req.body);

      const session = await engine.challengeCase({
        sessionId: req.params.sessionId,
        objection,
        images: [...(Array.isArray(images) ? images : []), ...uploads],
        targetAgents,
        signal: abortOnClose(res),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });

      res.json({ ok: true, data: session });
    } catch (error) {
      await dropUploads(error, uploads);
      next(notFound(error, req.params.sessionId));
    }
  });

  router.post("/:sessionId/debatir", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const { targetAgents } = req.body || {};
      checkNames(targetAgents, "targetAgents");
      const timeoutMs = parseTimeoutMs(req.body);

      const session = await engine.debateCase({
        sessionId: req.params.sessionId,
        targetAgents,
        signal: abortOnClose(res),
        ...(timeoutMs !== undefined ? { timeoutMs } : {}),
      });

      res.json({ ok: true, data: session });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  router.post("/:sessionId/destacados", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const { round, agent, text, note } = req.body || {};
      const session = await engine.highlightCase({ sessionId: req.params.sessionId, round, agent, text, note });
      res.status(201).json({ ok: true, data: session });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  router.delete("/:sessionId/destacados/:highlightId", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const session = await engine.removeHighlight(req.params);
      res.json({ ok: true, data: session });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  router.post("/:sessionId/sentencia/proponer", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const { agent } = req.body || {};
      if (!agent || typeof agent !== "string" || !agent.trim()) {
        throw badRequest("El campo 'agent' es obligatorio y debe ser texto.");
      }
      const proposal = await engine.proposeVerdict({
        sessionId: req.params.sessionId,
        agent: agent.trim(),
        signal: abortOnClose(res),
      });
      res.json({ ok: true, data: proposal });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  router.post("/:sessionId/sentencia", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const { round, agent, summary, dissents = "", reasoning = "" } = req.body || {};
      if (!Number.isSafeInteger(round) || round < 1) {
        throw badRequest("El campo 'round' es obligatorio y debe ser un entero positivo.");
      }
      if (agent !== undefined && (typeof agent !== "string" || !agent.trim())) {
        throw badRequest("El campo 'agent' debe ser el nombre de un magistrado o omitirse.");
      }
      const session = await engine.recordVerdict({
        sessionId: req.params.sessionId,
        round,
        agent: agent !== undefined ? agent.trim() : undefined,
        summary,
        dissents,
        reasoning,
      });
      res.status(201).json({ ok: true, data: session });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  router.post("/:sessionId/reabrir", async (req, res, next) => {
    try {
      const { engine } = req.tribunal;
      const session = await engine.reopenCase(req.params.sessionId);
      res.json({ ok: true, data: session });
    } catch (error) {
      next(notFound(error, req.params.sessionId));
    }
  });

  return router;
}

function badRequest(message) {
  const error = new Error(message);
  error.statusCode = 400;
  return error;
}

function notFound(error, sessionId) {
  if (error.code === "ENOENT") {
    error.message = `Sesión "${sessionId}" no encontrada.`;
    error.statusCode = 404;
  }
  return error;
}

function checkNames(names, field) {
  if (names !== undefined && (!Array.isArray(names) || names.some((name) => typeof name !== "string" || !name.trim()))) {
    throw badRequest(`El campo '${field}' debe ser un arreglo de nombres de agente.`);
  }
}

function parseTimeoutMs({ timeoutMs, timeoutSec } = {}) {
  if (timeoutMs !== undefined) return timeoutMs;
  return timeoutSec !== undefined ? Math.round(Number(timeoutSec) * 1000) : undefined;
}

function abortOnClose(res) {
  const controller = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) controller.abort();
  });
  return controller.signal;
}

async function saveUploads(store, imageUploads, saved) {
  if (!Array.isArray(imageUploads)) return;
  if (imageUploads.length > MAX_IMAGE_UPLOADS) {
    throw badRequest(`Se admiten como máximo ${MAX_IMAGE_UPLOADS} imágenes por envío.`);
  }
  for (const item of imageUploads) saved.push(await store.saveAttachment(item));
}

async function dropUploads(error, uploads) {
  if (error.statusCode !== 400) return;
  await Promise.all(uploads.map((file) => rm(file, { force: true })));
}
