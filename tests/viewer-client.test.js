import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createApp } from "../src/api/createApp.js";
import { initViewer, parseApiResponse } from "../src/api/public/app.js";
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
    click() {},
    remove() {},
  };
}

function createFakeDoc() {
  const ids = [
    "sidebar", "canvas", "brandHome", "toggleSidebarBtn", "refreshBtn", "newCaseBtn",
    "searchInput", "sessionList", "topbarTitle", "topbarMeta", "scrollArea", "centerCol",
    "suggestionsWrap", "optionsDrawer", "optionsBtn", "agentPills", "composerError",
    "pendingStrip", "fileInput", "attachBtn", "composerForm", "mainInput", "cancelBtn", "reopenBtn",
    "debateBtn", "sendBtn", "contextInput", "workspaceInput", "roundsInput", "timeoutInput",
  ];
  const map = new Map(ids.map((id) => [id, createFakeElement(id)]));
  return {
    body: null,
    getElementById: (id) => map.get(id) || null,
    querySelectorAll: () => [],
    addEventListener: () => {},
  };
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: status === 200 ? "OK" : "Error",
    text: async () => JSON.stringify(payload),
  };
}

test("Express sirve cabeceras de seguridad CSP/nosniff/Referrer-Policy y activos separados sin inline", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-csp-"));
  try {
    const store = new SessionStore(tempDir);
    const config = { sessionsDir: tempDir, defaultAgents: ["sim1"], agents: { sim1: { type: "mock" } } };
    const engine = new TribunalEngine({ config, store });
    const app = createApp({ config, engine });

    const server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    try {
      const resHtml = await fetch(`${base}/`);
      assert.equal(resHtml.status, 200);
      assert.match(resHtml.headers.get("content-security-policy") || "", /script-src 'self'/);
      assert.match(resHtml.headers.get("content-security-policy") || "", /style-src 'self'/);
      assert.equal(resHtml.headers.get("x-content-type-options"), "nosniff");
      assert.equal(resHtml.headers.get("referrer-policy"), "no-referrer");

      const html = await resHtml.text();
      assert.doesNotMatch(html, /<style[\s>]/i);
      assert.doesNotMatch(html, /<script(?![^>]*src=)/i);
      assert.match(html, /href="\/app\.css"/);
      assert.match(html, /src="\/app\.js"/);

      const resCss = await fetch(`${base}/app.css`);
      assert.equal(resCss.status, 200);
      const resJs = await fetch(`${base}/app.js`);
      assert.equal(resJs.status, 200);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("parseApiResponse tolera respuestas HTML de error sin lanzar SyntaxError", async () => {
  await assert.rejects(
    () =>
      parseApiResponse({
        ok: false,
        status: 502,
        statusText: "Bad Gateway",
        text: async () => "<html><body>502 Bad Gateway</body></html>",
      }),
    (err) => /HTTP 502/.test(err.message) && !/Unexpected token/.test(err.message)
  );
});

test("selectSession descarta respuestas tardías de A tras elegir B y dirige la objeción a B", async () => {
  let resolveA;
  let resolveB;
  const postedUrls = [];

  const sessionA = {
    id: "caso-A",
    topic: "Expediente A",
    status: "dormida",
    agents: ["claude"],
    rounds: [{ number: 1, type: "apertura", entries: [{ agent: "claude", summary: "Postura A" }] }],
  };
  const sessionB = {
    id: "caso-B",
    topic: "Expediente B",
    status: "dormida",
    agents: ["codex"],
    rounds: [{ number: 1, type: "apertura", entries: [{ agent: "codex", summary: "Postura B" }] }],
  };

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/casos/caso-A") return new Promise((r) => { resolveA = () => r(jsonResponse({ ok: true, data: sessionA })); });
    if (url === "/api/casos/caso-B") return new Promise((r) => { resolveB = () => r(jsonResponse({ ok: true, data: sessionB })); });
    if (url === "/api/casos/caso-B/cuestionar" && options.method === "POST") {
      postedUrls.push(url);
      return jsonResponse({ ok: true, data: sessionB });
    }
    if (url === "/api/casos") return jsonResponse({ ok: true, data: [] });
    if (url === "/api/agentes") return jsonResponse({ ok: true, data: { agents: [] } });
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const viewer = initViewer({ doc: createFakeDoc(), fetchImpl, autoLoad: false });

  const pA = viewer.selectSession("caso-A");
  assert.equal(viewer.els.sendBtn.disabled, true, "Debe bloquear envío mientras carga A");

  const pB = viewer.selectSession("caso-B");
  resolveB();
  await pB;

  // A responde tarde después de que B ya está en pantalla
  resolveA();
  await pA;

  assert.equal(viewer.state.selectedId, "caso-B");
  assert.equal(viewer.state.selectedSession.id, "caso-B");
  assert.equal(viewer.els.topbarTitle.textContent, "Expediente B");
  assert.match(viewer.els.centerCol.innerHTML, /Postura B/);
  assert.doesNotMatch(viewer.els.centerCol.innerHTML, /Postura A/);

  viewer.els.mainInput.value = "Objeción para B";
  await viewer.submitComposer();
  assert.deepEqual(postedUrls, ["/api/casos/caso-B/cuestionar"]);
});

test("submitComposer conserva borrador y adjuntos si falla, y distingue fallo de recarga tras éxito", async () => {
  const sessionB = {
    id: "caso-B",
    topic: "Expediente B",
    status: "dormida",
    agents: ["codex"],
    rounds: [{ number: 1, type: "apertura", entries: [{ agent: "codex", summary: "Inicial" }] }],
  };

  let failChallenge = true;
  let failRefresh = false;

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/casos/caso-B") return jsonResponse({ ok: true, data: sessionB });
    if (url === "/api/casos/caso-B/cuestionar" && options.method === "POST") {
      if (failChallenge) return jsonResponse({ ok: false, error: "Ruta inválida" }, 400);
      return jsonResponse({ ok: true, data: sessionB });
    }
    if (url === "/api/casos") {
      if (failRefresh) return jsonResponse({ ok: false, error: "Disco ocupado" }, 500);
      return jsonResponse({ ok: true, data: [] });
    }
    if (url === "/api/agentes") return jsonResponse({ ok: true, data: { agents: [] } });
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const viewer = initViewer({ doc: createFakeDoc(), fetchImpl, autoLoad: false });
  await viewer.selectSession("caso-B");

  viewer.els.mainInput.value = "Mi objeción con captura";
  viewer.state.uploads.push({ name: "cap.png", dataUrl: "data:image/png;base64,AA==" });
  await viewer.submitComposer();

  // Tras fallo 400: borrador y adjuntos intactos, error visible
  assert.equal(viewer.els.mainInput.value, "Mi objeción con captura");
  assert.equal(viewer.state.uploads.length, 1);
  assert.equal(viewer.els.composerError.hidden, false);
  assert.match(viewer.els.composerError.innerHTML, /Ruta inválida/);

  // Ahora el envío funciona pero falla el refresco de lista
  failChallenge = false;
  failRefresh = true;
  await viewer.submitComposer();

  // El borrador SÍ se limpia (ya quedó guardado) y aparece aviso no destructivo
  assert.equal(viewer.els.mainInput.value, "");
  assert.equal(viewer.state.uploads.length, 0);
  assert.equal(viewer.els.composerError.hidden, false);
  assert.equal(viewer.els.composerError.classList.contains("notice"), true);
  assert.match(viewer.els.composerError.innerHTML, /guardada correctamente/i);
});

test("triggerDebate muestra el error al fallar y renderSession preserva autoría histórica y scroll", async () => {
  const session = {
    id: "caso-H",
    topic: "Autoría histórica",
    status: "dormida",
    agents: ["codex", "claude"],
    rounds: [
      {
        number: 1,
        type: "apertura",
        entries: [
          { agent: "codex", model: "gpt-6.0-old", summary: "Con modelo guardado" },
          { agent: "claude", summary: "Acta antigua sin modelo" },
        ],
      },
    ],
  };

  const fetchImpl = async (url) => {
    if (url === "/api/casos/caso-H") return jsonResponse({ ok: true, data: session });
    if (url === "/api/casos/caso-H/debatir") return jsonResponse({ ok: false, error: "Cuota agotada" }, 500);
    if (url === "/api/casos") return jsonResponse({ ok: true, data: [] });
    if (url === "/api/agentes") {
      return jsonResponse({
        ok: true,
        data: {
          agents: [
            { name: "codex", model: "gpt-9.9-new", isDefault: true },
            { name: "claude", model: "claude-9.9-new", isDefault: true },
          ],
        },
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const viewer = initViewer({ doc: createFakeDoc(), fetchImpl, autoLoad: false });
  await viewer.refreshLists();
  await viewer.selectSession("caso-H");

  // Muestra el modelo histórico de codex y NO inventa el modelo actual para claude
  assert.match(viewer.els.centerCol.innerHTML, /gpt-6\.0-old/);
  assert.doesNotMatch(viewer.els.centerCol.innerHTML, /gpt-9\.9-new/);
  assert.doesNotMatch(viewer.els.centerCol.innerHTML, /claude-9\.9-new/);

  // Preservar scroll al re-renderizar con preserveScroll: true
  viewer.els.scrollArea.scrollTop = 240;
  viewer.renderSession(session, { preserveScroll: true });
  assert.equal(viewer.els.scrollArea.scrollTop, 240);

  // Fallo en Redebatir se muestra al usuario en vez de silenciarse
  await viewer.triggerDebate();
  assert.equal(viewer.els.composerError.hidden, false);
  assert.match(viewer.els.composerError.innerHTML, /Cuota agotada/);
});

test("en un caso cerrado el visor bloquea acciones y solo ofrece Reabrir caso", async () => {
  const closedSession = {
    id: "caso-C",
    topic: "Caso sentenciado",
    status: "cerrada",
    agents: ["claude"],
    rounds: [{ number: 1, type: "apertura", entries: [{ agent: "claude", summary: "Postura" }] }],
    verdicts: [{ round: 1, summary: "Decisión final" }],
  };
  const reopenedSession = { ...closedSession, status: "dormida" };

  const fetchImpl = async (url, options = {}) => {
    if (url === "/api/casos/caso-C") return jsonResponse({ ok: true, data: closedSession });
    if (url === "/api/casos/caso-C/reabrir" && options.method === "POST") {
      return jsonResponse({ ok: true, data: reopenedSession });
    }
    if (url === "/api/casos") return jsonResponse({ ok: true, data: [] });
    if (url === "/api/agentes") return jsonResponse({ ok: true, data: { agents: [] } });
    throw new Error(`Unexpected fetch: ${url}`);
  };

  const viewer = initViewer({ doc: createFakeDoc(), fetchImpl, autoLoad: false });
  await viewer.selectSession("caso-C");

  assert.equal(viewer.els.sendBtn.disabled, true);
  assert.equal(viewer.els.mainInput.disabled, true);
  assert.equal(viewer.els.debateBtn.hidden, true);
  assert.equal(viewer.els.reopenBtn.hidden, false);

  await viewer.reopenCurrentCase();
  assert.equal(viewer.state.selectedSession.status, "dormida");
  assert.equal(viewer.els.sendBtn.disabled, false);
  assert.equal(viewer.els.mainInput.disabled, false);
  assert.equal(viewer.els.debateBtn.hidden, false);
  assert.equal(viewer.els.reopenBtn.hidden, true);
});
