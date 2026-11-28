import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/api/createApp.js";
import { TribunalEngine } from "../src/engine/tribunalEngine.js";
import { SessionStore } from "../src/sessions/sessionStore.js";

async function setup(t, agents = { sim: { type: "mock" } }) {
  const dir = await mkdtemp(path.join(os.tmpdir(), "tribunal-audit-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new SessionStore(path.join(dir, "sessions"));
  const config = { sessionsDir: store.sessionsDir, defaultAgents: Object.keys(agents), agents };
  return { dir, store, config, engine: new TribunalEngine({ config, store }) };
}

async function listen(t, app) {
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
  });
  t.after(() => server.close());
  return `http://127.0.0.1:${server.address().port}`;
}

const post = (url, body) => fetch(url, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

test("un contexto o una objeción demasiado largos se rechazan antes de consultar a nadie", async (t) => {
  const { store, engine } = await setup(t);
  await assert.rejects(
    engine.openCase({ topic: "Tema", context: "x".repeat(20001), debateRounds: 0 }),
    (error) => error.statusCode === 400 && /20000 caracteres/.test(error.message),
  );
  assert.deepEqual(await store.list(), []);

  const { id } = await engine.openCase({ topic: "Tema", debateRounds: 0 });
  await assert.rejects(
    engine.challengeCase({ sessionId: id, objection: "x".repeat(20001) }),
    (error) => error.statusCode === 400,
  );
  const saved = await store.load(id);
  assert.equal(saved.status, "dormida");
  assert.equal(saved.rounds.length, 1);
});

test("si nadie responde en la apertura, no se lanzan las rondas de debate", async (t) => {
  const { engine } = await setup(t, { roto: { type: "claude", command: "/no/existe/claude" } });
  const session = await engine.openCase({ topic: "Tema", debateRounds: 3 });
  assert.equal(session.rounds.length, 1);
  assert.ok(session.rounds[0].entries[0].error);
});

test("un magistrado repetido en la lista se consulta una sola vez", async (t) => {
  const { engine } = await setup(t);
  const session = await engine.openCase({ topic: "Tema", agents: ["sim", "sim"], debateRounds: 0 });
  assert.deepEqual(session.agents, ["sim"]);
  assert.equal(session.rounds[0].entries.length, 1);
});

test("la lista de casos va del más reciente al más antiguo aunque sean del mismo día", async (t) => {
  const { store } = await setup(t);
  const base = { topic: "T", agents: [], status: "dormida", rounds: [] };
  await store.save({ ...base, id: "caso-20261127-ffffff" });
  await new Promise((resolve) => setTimeout(resolve, 5));
  await store.save({ ...base, id: "caso-20261127-aaaaaa" });
  assert.deepEqual((await store.list()).map((c) => c.id), ["caso-20261127-aaaaaa", "caso-20261127-ffffff"]);
});

test("un acta vieja con resumen/disidencias/razonamiento se lee con los nombres actuales", async (t) => {
  const { store } = await setup(t);
  await store.ensureDir();
  const id = "caso-20261125-viejo1";
  await writeFile(store.getJsonPath(id), JSON.stringify({
    id, topic: "T", agents: ["sim"], status: "dormida",
    rounds: [{ number: 1, type: "apertura", entries: [{ agent: "sim", resumen: "R", disidencias: "D", razonamiento: "Z" }] }],
  }));
  const [entry] = (await store.load(id)).rounds[0].entries;
  assert.deepEqual(
    { summary: entry.summary, dissents: entry.dissents, reasoning: entry.reasoning },
    { summary: "R", dissents: "D", reasoning: "Z" },
  );
});

test("configurar guarda los cambios en el archivo de TRIBUNAL_CONFIG", async (t) => {
  const { dir } = await setup(t);
  const configPath = path.join(dir, "mi-config.json");
  await writeFile(configPath, JSON.stringify({ defaultAgents: ["claude"], agents: { claude: { type: "claude", timeoutMs: 90000 } } }));
  execFileSync(process.execPath, ["src/index.js", "configurar"], {
    input: "5\nclaude\n60\n0\n",
    env: { ...process.env, TRIBUNAL_CONFIG: configPath, TRIBUNAL_HOME: dir },
  });
  assert.equal(JSON.parse(await readFile(configPath, "utf8")).agents.claude.timeoutMs, 60000);
});

test("web: /cuestionar valida timeoutSec igual que /debatir y el MCP", async (t) => {
  const { config, engine } = await setup(t);
  const { id } = await engine.openCase({ topic: "Tema", debateRounds: 0 });
  const base = await listen(t, createApp({ config, engine }));
  const res = await post(`${base}/api/casos/${id}/cuestionar`, { objection: "¿Y?", timeoutSec: 99999 });
  assert.equal(res.status, 400);
});

test("web: si el caso no se puede abrir, las imágenes subidas no se quedan en disco", async (t) => {
  const { config, engine, store } = await setup(t);
  const base = await listen(t, createApp({ config, engine }));
  const png = "data:image/png;base64,iVBORw0KGgo=";
  const res = await post(`${base}/api/casos`, { topic: "Tema", agents: ["noexiste"], imageUploads: [{ dataUrl: png }] });
  assert.equal(res.status, 400);
  await mkdir(store.getAttachmentsDir(), { recursive: true });
  assert.deepEqual(await readdir(store.getAttachmentsDir()), []);
});
