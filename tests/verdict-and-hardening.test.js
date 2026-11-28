import assert from "node:assert/strict";
import { chmod, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgyAgent } from "../src/agents/agyAgent.js";
import { createApp } from "../src/api/createApp.js";
import { TribunalEngine } from "../src/engine/tribunalEngine.js";
import { MAX_ATTACHMENT_BYTES, MAX_IMAGE_UPLOADS, SessionStore } from "../src/sessions/sessionStore.js";

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

async function withServer(app, fn) {
  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const { port } = server.address();
  try {
    await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

test("openCase valida agentes desconocidos antes de arrancar con 400", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-unknown-agent-"));
  try {
    const store = new SessionStore(tempDir);
    const engine = new TribunalEngine({
      config: {
        sessionsDir: tempDir,
        defaultAgents: ["sim1"],
        agents: { sim1: { type: "mock", model: "mock-v1" } },
      },
      store,
    });
    await assert.rejects(
      () => engine.openCase({ topic: "Prueba", agents: ["sim1", "fantasma"], debateRounds: 0 }),
      (err) => err.statusCode === 400 && /fantasma/.test(err.message)
    );
    assert.deepEqual(await store.list(), []);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("runRound persiste el modelo configurado en cada intervención para autoría histórica", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-model-hist-"));
  try {
    const store = new SessionStore(tempDir);
    const config = {
      sessionsDir: tempDir,
      defaultAgents: ["sim1"],
      agents: { sim1: { type: "mock", model: "mock-v1" } },
    };
    const engine = new TribunalEngine({ config, store });
    const session = await engine.openCase({ topic: "Autoría", debateRounds: 0 });
    assert.equal(session.rounds[0].entries[0].model, "mock-v1");

    // Cambiamos el modelo en la config: la ronda 1 conserva mock-v1 y la ronda 2 registra mock-v2.
    config.agents.sim1.model = "mock-v2";
    const updated = await engine.challengeCase({ sessionId: session.id, objection: "Siguiente ronda" });
    assert.equal(updated.rounds[0].entries[0].model, "mock-v1");
    assert.equal(updated.rounds[1].entries[0].model, "mock-v2");
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("proposeVerdict propaga workspaceDir al agente que redacta la propuesta", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-verdict-cwd-"));
  try {
    const fakeCli = path.join(tempDir, "fake-agy.mjs");
    await writeFile(
      fakeCli,
      `#!${process.execPath}\nconsole.log("RESUMEN: " + process.cwd() + "\\nDISIDENCIAS: Ninguna\\nRAZONAMIENTO: ok");\n`
    );
    await chmod(fakeCli, 0o755);

    const store = new SessionStore(tempDir);
    const config = {
      sessionsDir: tempDir,
      defaultAgents: ["echo-cwd"],
      agents: {
        "echo-cwd": {
          type: "agy",
          command: fakeCli,
        },
      },
    };
    const engine = new TribunalEngine({ config, store });
    const session = await engine.openCase({
      topic: "Revisar carpeta",
      workspaceDir: tempDir,
      debateRounds: 0,
    });
    const proposal = await engine.proposeVerdict({ sessionId: session.id, agent: "echo-cwd" });
    assert.ok(proposal.summary.includes(tempDir), `Esperaba ${tempDir} en "${proposal.summary}"`);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("API: POST /sentencia/proponer y POST /sentencia completan el ciclo de sentencia", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-api-verdict-"));
  try {
    const store = new SessionStore(tempDir);
    const config = {
      sessionsDir: tempDir,
      defaultAgents: ["sim1"],
      agents: { sim1: { type: "mock", model: "mock-v1" } },
    };
    const engine = new TribunalEngine({ config, store });
    const app = createApp({ config, engine });

    await withServer(app, async (base) => {
      const open = await fetch(`${base}/api/casos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: "Sentencia por API", debateRounds: 0 }),
      }).then((r) => r.json());
      assert.equal(open.ok, true);
      const id = open.data.id;

      const prop = await fetch(`${base}/api/casos/${id}/sentencia/proponer`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ agent: "sim1" }),
      });
      assert.equal(prop.status, 200);
      const propJson = await prop.json();
      assert.equal(propJson.data.round, 1);
      assert.equal(propJson.data.agent, "sim1");

      const rec = await fetch(`${base}/api/casos/${id}/sentencia`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          round: 1,
          agent: "sim1",
          summary: "Aprobar la propuesta.",
          reasoning: "Tiene evidencia suficiente.",
        }),
      });
      assert.equal(rec.status, 201);
      const recJson = await rec.json();
      assert.equal(recJson.data.verdicts.length, 1);
      assert.equal(recJson.data.verdicts[0].summary, "Aprobar la propuesta.");
      assert.equal(recJson.data.status, "cerrada");

      // Mientras está cerrada, rechaza cuestionar, debatir, destacar y otra sentencia con 400
      const blockedChallenge = await fetch(`${base}/api/casos/${id}/cuestionar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objection: "Intento en caso cerrado" }),
      });
      assert.equal(blockedChallenge.status, 400);

      const blockedDebate = await fetch(`${base}/api/casos/${id}/debatir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(blockedDebate.status, 400);

      // Reabrir devuelve el caso a estado dormida y vuelve a permitir rondas
      const reopened = await fetch(`${base}/api/casos/${id}/reabrir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      assert.equal(reopened.status, 200);
      const reopenedJson = await reopened.json();
      assert.equal(reopenedJson.data.status, "dormida");

      const allowedChallenge = await fetch(`${base}/api/casos/${id}/cuestionar`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ objection: "Ahora sí tras reabrir" }),
      });
      assert.equal(allowedChallenge.status, 200);
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("adjuntos respetan límite por imagen, límite por cantidad y límite JSON en rutas no-upload", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-limits-"));
  try {
    const store = new SessionStore(tempDir);
    const hugeBase64 = Buffer.alloc(MAX_ATTACHMENT_BYTES + 16, 1).toString("base64");
    await assert.rejects(
      () => store.saveAttachment({ dataUrl: `data:image/png;base64,${hugeBase64}` }),
      (err) => err.statusCode === 400 && /límite/i.test(err.message)
    );

    const config = {
      sessionsDir: tempDir,
      defaultAgents: ["sim1"],
      agents: { sim1: { type: "mock" } },
    };
    const engine = new TribunalEngine({ config, store });
    const app = createApp({ config, engine });

    await withServer(app, async (base) => {
      // Más de MAX_IMAGE_UPLOADS en una petición -> 400
      const tooMany = Array.from({ length: MAX_IMAGE_UPLOADS + 1 }, () => ({ dataUrl: TINY_PNG_DATA_URL }));
      const resCount = await fetch(`${base}/api/casos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: "Demasiadas imágenes", imageUploads: tooMany, debateRounds: 0 }),
      });
      assert.equal(resCount.status, 400);

      // Ruta sin uploads (p. ej. /debatir) rechaza payload > 512kb con 413
      const bigBody = JSON.stringify({ targetAgents: ["sim1"], pad: "x".repeat(600 * 1024) });
      const resBig = await fetch(`${base}/api/casos/caso-20261128-abcdef/debatir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: bigBody,
      });
      assert.equal(resBig.status, 413);
    });
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("SessionStore.list() cachea lecturas y refleja cambios y borrados", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-list-cache-"));
  try {
    const store = new SessionStore(tempDir);
    const baseSession = {
      id: "caso-20261128-aaaaaa",
      topic: "Tema inicial",
      status: "dormida",
      agents: ["sim1"],
      createdAt: "2026-11-28T10:00:00.000Z",
      updatedAt: "2026-11-28T10:00:00.000Z",
      rounds: [{ number: 1, type: "apertura", entries: [] }],
    };
    await store.save(baseSession);
    const first = await store.list();
    assert.equal(first.length, 1);
    assert.equal(first[0].topic, "Tema inicial");

    // Segunda llamada usa caché
    const second = await store.list();
    assert.equal(second[0].topic, "Tema inicial");

    // Modificación en disco invalida caché
    await writeFile(
      store.getJsonPath(baseSession.id),
      JSON.stringify({ ...baseSession, topic: "Tema actualizado con más texto" })
    );
    const third = await store.list();
    assert.equal(third[0].topic, "Tema actualizado con más texto");

    // Borrado en disco desaparece del listado
    await rm(store.getJsonPath(baseSession.id));
    assert.deepEqual(await store.list(), []);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("AgyAgent resume errores de autenticación OAuth sin volcar la URL completa", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-agy-oauth-"));
  try {
    const fakeAgy = path.join(tempDir, "fake-agy.mjs");
    await writeFile(
      fakeAgy,
      `#!${process.execPath}\nconsole.error("Authentication required. Please visit: https://accounts.google.com/o/oauth2/auth?client_id=secret&state=xyz");\nprocess.exit(1);\n`
    );
    await chmod(fakeAgy, 0o755);

    const agent = new AgyAgent("agy", {
      type: "agy",
      command: fakeAgy,
    });
    await assert.rejects(
      () => agent.ask({ prompt: "hola", readOnly: true }),
      (err) =>
        /requiere iniciar sesión/i.test(err.message) &&
        !err.message.includes("accounts.google.com/o/oauth2/auth")
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});
