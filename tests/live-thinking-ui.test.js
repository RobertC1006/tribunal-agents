import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/api/createApp.js";
import { consumeSseStream, initViewer, renderTraceStepsHtml } from "../src/api/public/app.js";
import { TribunalEngine } from "../src/engine/tribunalEngine.js";
import { SessionStore } from "../src/sessions/sessionStore.js";

function createFakeElement(id = "") {
  const classes = new Set();
  const listeners = new Map();
  return {
    id,
    value: "",
    innerHTML: "",
    textContent: "",
    placeholder: "",
    hidden: false,
    disabled: false,
    scrollTop: 0,
    scrollHeight: 900,
    clientHeight: 200,
    dataset: {},
    style: {},
    attributes: {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      contains: (c) => classes.has(c),
      toggle: (c, force) => {
        if (force === undefined) {
          if (classes.has(c)) { classes.delete(c); return false; }
          classes.add(c); return true;
        }
        if (force) classes.add(c); else classes.delete(c);
        return Boolean(force);
      },
    },
    setAttribute(k, v) { this.attributes[k] = v; },
    addEventListener(type, fn) { listeners.set(type, fn); },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    focus() {},
    click() { listeners.get("click")?.(); },
    remove() {},
  };
}

function createFakeDoc() {
  const ids = [
    "sidebar", "canvas", "brandHome", "toggleSidebarBtn", "refreshBtn", "newCaseBtn",
    "searchInput", "sessionList", "topbarTitle", "topbarMeta", "scrollArea", "centerCol",
    "suggestionsWrap", "optionsDrawer", "optionsBtn", "liveToggleBtn", "agentPills",
    "composerError", "pendingStrip", "fileInput", "attachBtn", "composerForm", "mainInput",
    "cancelBtn", "reopenBtn", "debateBtn", "sendBtn", "contextInput", "workspaceInput",
    "roundsInput", "timeoutInput",
  ];
  const map = new Map(ids.map((id) => [id, createFakeElement(id)]));
  return {
    body: null,
    getElementById: (id) => map.get(id) || null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
}

test("API: SSE transmite eventos en vivo para abrir, cuestionar y debatir, y /traza expone las trazas guardadas aparte", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-sse-api-"));
  try {
    const store = new SessionStore(tempDir);
    const config = {
      sessionsDir: tempDir,
      liveThinking: true,
      defaultAgents: ["sim1", "sim2"],
      agents: {
        sim1: { type: "mock", stance: "cauteloso" },
        sim2: { type: "mock", stance: "critico" },
      },
    };
    const engine = new TribunalEngine({ config, store });
    const app = createApp({ config, engine });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;

    try {
      // /api/agentes expone el ajuste liveThinking
      const agentsRes = await fetch(`${base}/api/agentes`);
      const agentsJson = await agentsRes.json();
      assert.equal(agentsJson.data.liveThinking, true);

      // Validación de liveThinking inválido devuelve 400 JSON
      const badRes = await fetch(`${base}/api/casos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: "Test", liveThinking: "si" }),
      });
      assert.equal(badRes.status, 400);

      // Abrir caso por SSE con liveThinking: true
      const openEvents = [];
      const openRes = await fetch(`${base}/api/casos`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ topic: "¿SSE en web?", debateRounds: 0, liveThinking: true, stream: true }),
      });
      assert.match(openRes.headers.get("content-type") || "", /text\/event-stream/);
      const created = await consumeSseStream(openRes, {
        agent_start: (ev) => openEvents.push(["start", ev.agent]),
        agent_event: (ev) => openEvents.push(["event", ev.agent, ev.kind]),
        agent_done: (ev) => openEvents.push(["done", ev.agent, ev.ok]),
        round_done: (ev) => openEvents.push(["round", ev.round.number]),
      });
      assert.ok(created.id);
      assert.ok(openEvents.some(([k]) => k === "start"));
      assert.ok(openEvents.some(([k, , kind]) => k === "event" && kind === "thinking"));
      assert.ok(openEvents.some(([k]) => k === "round"));

      // GET /api/casos/:id/traza devuelve la traza aparte
      const traceRes = await fetch(`${base}/api/casos/${encodeURIComponent(created.id)}/traza`);
      assert.equal(traceRes.status, 200);
      const traceJson = await traceRes.json();
      assert.equal(traceJson.ok, true);
      assert.equal(traceJson.data.rounds.length, 1);
      assert.ok(traceJson.data.rounds[0].agents.sim1.steps.length >= 2);

      // Cuestionar por SSE agrega ronda 2 a la traza
      const chalRes = await fetch(`${base}/api/casos/${encodeURIComponent(created.id)}/cuestionar`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ objection: "¿Y sin conexión?", liveThinking: true, stream: true }),
      });
      const afterChal = await consumeSseStream(chalRes);
      assert.equal(afterChal.rounds.length, 2);

      // Debatir por SSE agrega ronda 3 a la traza
      const debRes = await fetch(`${base}/api/casos/${encodeURIComponent(created.id)}/debatir`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
        body: JSON.stringify({ liveThinking: true, stream: true }),
      });
      const afterDeb = await consumeSseStream(debRes);
      assert.equal(afterDeb.rounds.length, 3);

      const finalTrace = await (await fetch(`${base}/api/casos/${encodeURIComponent(created.id)}/traza`)).json();
      assert.equal(finalTrace.data.rounds.length, 3);

      // ID inválido en /traza da 400
      const badTraceRes = await fetch(`${base}/api/casos/bad..id/traza`);
      assert.equal(badTraceRes.status, 400);

      // Modo normal sin liveThinking no crea traza
      const quietRes = await fetch(`${base}/api/casos`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ topic: "Caso normal", debateRounds: 0, liveThinking: false }),
      });
      assert.equal(quietRes.status, 201);
      const quietSession = (await quietRes.json()).data;
      const emptyTrace = await (await fetch(`${base}/api/casos/${encodeURIComponent(quietSession.id)}/traza`)).json();
      assert.equal(emptyTrace.data, null);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("Visor web: toggle liveThinking usa SSE y muestra trazas colapsables con scroll", async () => {
  const session = {
    id: "caso-LIVE",
    topic: "Debate en vivo",
    status: "dormida",
    agents: ["claude"],
    rounds: [
      {
        number: 1,
        type: "apertura",
        entries: [{ agent: "claude", model: "claude-opus-5-5", summary: "Postura", dissents: "Ninguna", reasoning: "Base" }],
      },
    ],
  };
  const trace = {
    sessionId: "caso-LIVE",
    rounds: [
      {
        number: 1,
        type: "apertura",
        agents: {
          claude: {
            steps: [
              { kind: "tool", text: "read_file: src/index.js" },
              { kind: "thinking", text: "Evaluando alternativas locales." },
            ],
          },
        },
      },
    ],
  };

  let capturedHeaders = null;
  let capturedBody = null;
  const encoder = new TextEncoder();

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/agentes") {
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ ok: true, data: { liveThinking: true, agents: [{ name: "claude", isDefault: true }] } }),
      };
    }
    if (url === "/api/casos" && !options.method) {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data: [session] }) };
    }
    if (url === "/api/casos" && options.method === "POST") {
      capturedHeaders = options.headers;
      capturedBody = JSON.parse(options.body);
      const payload = [
        `event: agent_start\ndata: ${JSON.stringify({ agent: "claude", roundNumber: 1, roundType: "apertura" })}\n\n`,
        `event: agent_event\ndata: ${JSON.stringify({ agent: "claude", kind: "thinking", text: "Evaluando alternativas locales." })}\n\n`,
        `event: agent_done\ndata: ${JSON.stringify({ agent: "claude", ok: true, durationMs: 500 })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ session })}\n\n`,
      ].join("");
      let sent = false;
      return {
        ok: true,
        status: 200,
        headers: { get: (k) => (k.toLowerCase() === "content-type" ? "text/event-stream; charset=utf-8" : null) },
        body: {
          getReader: () => ({
            read: async () => {
              if (sent) return { done: true, value: undefined };
              sent = true;
              return { done: false, value: encoder.encode(payload) };
            },
          }),
        },
      };
    }
    if (url === "/api/casos/caso-LIVE/traza") {
      return { ok: true, status: 200, text: async () => JSON.stringify({ ok: true, data: trace }) };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const doc = createFakeDoc();
  const viewer = initViewer({ doc, fetchImpl, autoLoad: false });
  await viewer.refreshLists();
  assert.equal(viewer.state.liveThinking, true);
  assert.equal(viewer.els.liveToggleBtn.attributes["aria-pressed"], "true");

  viewer.els.mainInput.value = "Debate en vivo";
  await viewer.submitComposer();

  assert.equal(capturedHeaders.Accept, "text/event-stream");
  assert.equal(capturedBody.liveThinking, true);
  assert.equal(capturedBody.stream, true);
  assert.match(viewer.els.centerCol.innerHTML, /Ver deliberación \(2 pasos\)/);
  assert.match(viewer.els.centerCol.innerHTML, /read_file: src\/index\.js/);
  assert.match(viewer.els.centerCol.innerHTML, /Evaluando alternativas locales\./);

  const html = renderTraceStepsHtml(trace.rounds[0].agents.claude.steps);
  assert.match(html, /trace-step-tool/);
  assert.match(html, /trace-step-thinking/);
});
