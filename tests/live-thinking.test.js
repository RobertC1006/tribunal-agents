import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { AgyAgent } from "../src/agents/agyAgent.js";
import { parseAgentOutput, runProcess } from "../src/agents/baseAgent.js";
import { ClaudeAgent } from "../src/agents/claudeAgent.js";
import { CodexAgent } from "../src/agents/codexAgent.js";
import { OllamaAgent } from "../src/agents/ollamaAgent.js";
import { OpencodeAgent } from "../src/agents/opencodeAgent.js";
import { createDeliberationStreamRouter, createJsonStreamCollector } from "../src/agents/streamEvents.js";
import { loadConfig } from "../src/config/loadConfig.js";
import { TribunalEngine } from "../src/engine/tribunalEngine.js";
import { buildPrompt } from "../src/sessions/contextBuilder.js";
import { SessionStore } from "../src/sessions/sessionStore.js";

test("los conectores CLI solo añaden flags de streaming cuando liveThinking está activo", () => {
  const claude = new ClaudeAgent("claude", { type: "claude" });
  const codex = new CodexAgent("codex", { type: "codex" });
  const agy = new AgyAgent("agy", { type: "agy" });
  const opencode = new OpencodeAgent("opencode", { type: "opencode" });

  assert.equal(claude.buildArgs("hola", { readOnly: true, liveThinking: false }).includes("stream-json"), false);
  const claudeLive = claude.buildArgs("hola", { readOnly: true, liveThinking: true });
  assert.ok(claudeLive.includes("--output-format"));
  assert.ok(claudeLive.includes("stream-json"));
  assert.ok(claudeLive.includes("--verbose"));
  assert.ok(claudeLive.includes("--include-partial-messages"));
  assert.ok(claudeLive.includes("--permission-mode"));

  assert.equal(codex.buildArgs("hola", [], { readOnly: true, liveThinking: false }).includes("--json"), false);
  const codexLive = codex.buildArgs("hola", [], { readOnly: true, liveThinking: true });
  assert.ok(codexLive.includes("--json"));
  assert.ok(codexLive.includes("model_reasoning_summary=detailed"));
  assert.ok(codexLive.includes("read-only"));

  assert.equal(agy.buildArgs("hola", { readOnly: true, liveThinking: false }).includes("stream-json"), false);
  const agyLive = agy.buildArgs("hola", { readOnly: true, liveThinking: true });
  assert.ok(agyLive.indexOf("--output-format") < agyLive.indexOf("-p"));
  assert.ok(agyLive.includes("stream-json"));
  assert.ok(agyLive.includes("--mode"));

  assert.equal(opencode.buildArgs("hola", [], { readOnly: true, liveThinking: false }).includes("--format"), false);
  const opencodeLive = opencode.buildArgs("hola", [], { readOnly: true, liveThinking: true });
  assert.ok(opencodeLive.includes("--format"));
  assert.ok(opencodeLive.includes("json"));
  assert.ok(opencodeLive.includes("--thinking"));
  assert.ok(opencodeLive.includes("--agent"));
});

test("createJsonStreamCollector normaliza eventos de claude, codex, agy y opencode y hace fallback en texto plano", () => {
  const claudeEvents = [];
  const claudeCol = createJsonStreamCollector("claude", (ev) => claudeEvents.push(ev));
  claudeCol.onLine(JSON.stringify({
    type: "system",
    subtype: "thinking_tokens",
    estimated_tokens: 120,
  }));
  claudeCol.onLine(JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Analizando " } },
  }));
  claudeCol.onLine(JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "el caso" } },
  }));
  claudeCol.onLine(JSON.stringify({
    type: "assistant",
    message: { content: [{ type: "tool_use", name: "read_file", input: { path: "src/index.js" } }] },
  }));
  claudeCol.onLine(JSON.stringify({
    type: "result",
    result: "RESUMEN: Usar SQLite.\nDISIDENCIAS: Ninguna.\nRAZONAMIENTO: Es simple.",
  }));
  assert.deepEqual(claudeEvents, [
    { kind: "status", text: "Pensando (120 tokens)…" },
    { kind: "thinking", text: "Analizando ", incremental: true },
    { kind: "thinking", text: "el caso", incremental: true },
    { kind: "tool", text: "read_file: src/index.js" },
  ]);
  assert.match(claudeCol.getFinalText(""), /Usar SQLite/);

  const codexEvents = [];
  const codexCol = createJsonStreamCollector("codex", (ev) => codexEvents.push(ev));
  codexCol.onLine(JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "Comparando opciones" } }));
  codexCol.onLine(JSON.stringify({ type: "item.completed", item: { type: "command_execution", command: "ls src" } }));
  codexCol.onLine(JSON.stringify({ type: "item.completed", item: { type: "agent_message", text: "RESUMEN: OK" } }));
  assert.equal(codexEvents[0].kind, "thinking");
  assert.equal(codexEvents[1].kind, "tool");
  assert.equal(codexCol.getFinalText(""), "RESUMEN: OK");

  const opencodeEvents = [];
  const opencodeCol = createJsonStreamCollector("opencode", (ev) => opencodeEvents.push(ev));
  opencodeCol.onLine(JSON.stringify({ type: "reasoning", part: { type: "reasoning", text: "Pensando en red" } }));
  opencodeCol.onLine(JSON.stringify({ type: "tool_use", part: { type: "tool", tool: "grep", state: { input: { pattern: "TODO" } } } }));
  opencodeCol.onLine(JSON.stringify({ type: "text", part: { type: "text", text: "RESUMEN: Listo" } }));
  assert.equal(opencodeEvents[0].kind, "thinking");
  assert.equal(opencodeEvents[1].text, "grep: TODO");
  assert.equal(opencodeCol.getFinalText(""), "RESUMEN: Listo");

  const agyEvents = [];
  const agyCol = createJsonStreamCollector("agy", (ev) => agyEvents.push(ev));
  agyCol.onLine(JSON.stringify({ event: "init", init: { model: "gemini-4-neon-high" } }));
  agyCol.onLine(JSON.stringify({
    event: "step_update",
    step_update: {
      state: "ACTIVE",
      step_type: "tool",
      tool_name: "read_file",
      tool_info: { name: "read_file", parameters: { Path: "/repo/package.json" } },
    },
  }));
  agyCol.onLine(JSON.stringify({
    event: "step_update",
    step_update: {
      state: "DONE",
      step_type: "tool",
      tool_name: "read_file",
      tool_info: { name: "read_file", parameters: { Path: "/repo/package.json" } },
    },
  }));
  agyCol.onLine(JSON.stringify({
    event: "step_update",
    step_update: { state: "ACTIVE", step_type: "agent_response", text_delta: "RESUMEN: OK" },
  }));
  agyCol.onLine(JSON.stringify({
    event: "result",
    result: { status: "SUCCESS", response: "RESUMEN: OK desde agy.\nDISIDENCIAS: Ninguna.\nRAZONAMIENTO: Verificado." },
  }));
  assert.deepEqual(
    agyEvents.filter((e) => e.kind === "tool").map((e) => e.text),
    ["read_file: /repo/package.json"],
  );
  assert.match(agyCol.getFinalText(""), /OK desde agy/);

  const fallbackCol = createJsonStreamCollector("agy", () => {});
  fallbackCol.onLine("RESUMEN: Texto plano");
  assert.equal(fallbackCol.getFinalText("RESUMEN: Texto plano"), "RESUMEN: Texto plano");
});

test("runProcess entrega líneas completas vía onStdoutLine incluso sin salto final", async () => {
  const lines = [];
  const out = await runProcess({
    command: process.execPath,
    args: ["-e", "process.stdout.write('linea1\\npar'); setTimeout(() => process.stdout.write('te2\\nultima'), 20);"],
    onStdoutLine: (line) => lines.push(line),
  });
  assert.equal(out, "linea1\nparte2\nultima");
  assert.deepEqual(lines, ["linea1", "parte2", "ultima"]);
});

test("OllamaAgent usa stream:true con liveThinking y emite thinking + delta", async () => {
  const receivedBodies = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    receivedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "Content-Type": "application/x-ndjson" });
    res.write(`${JSON.stringify({ thinking: "Evaluando " })}\n`);
    res.write(`${JSON.stringify({ thinking: "latencia" })}\n`);
    res.write(`${JSON.stringify({ response: "RESUMEN: Mantener local.\nDISIDENCIAS: Ninguna.\nRAZONAMIENTO: Cero red." })}\n`);
    res.end(`${JSON.stringify({ done: true })}\n`);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();

  try {
    const agent = new OllamaAgent("ollama-local", {
      type: "ollama",
      baseUrl: `http://127.0.0.1:${port}`,
      model: "qwen3:1.7b",
    });
    const events = [];
    const result = await agent.ask({
      prompt: "test",
      liveThinking: true,
      onEvent: (ev) => events.push(ev),
    });
    assert.equal(receivedBodies[0].stream, true);
    assert.equal(result.summary, "Mantener local.");
    assert.deepEqual(
      events.filter((e) => e.kind === "thinking").map((e) => e.text),
      ["Evaluando ", "latencia"],
    );
    assert.ok(events.some((e) => e.kind === "delta"));
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
});

test("TribunalEngine guarda la traza en archivo aparte solo cuando liveThinking está activo", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-trace-"));
  try {
    const store = new SessionStore(tmpDir);
    const config = {
      sessionsDir: tmpDir,
      liveThinking: false,
      defaultAgents: ["m1", "m2"],
      agents: {
        m1: { type: "mock", stance: "cauteloso" },
        m2: { type: "mock", stance: "critico" },
      },
    };
    const engine = new TribunalEngine({ config, store });

    // 1. Por defecto (liveThinking: false): sin eventos ni archivo de traza.
    const quietEvents = [];
    const quietCase = await engine.openCase({
      topic: "Caso silencioso",
      debateRounds: 0,
      onAgentEvent: (ev) => quietEvents.push(ev),
    });
    assert.equal(quietEvents.length, 0);
    assert.equal(await engine.inspectTrace(quietCase.id), null);

    // 2. Con liveThinking: true: emite eventos y guarda en sessions/traces/<id>.trace.json sin ensuciar el acta.
    const liveEvents = [];
    const liveCase = await engine.openCase({
      topic: "Caso con deliberación",
      debateRounds: 1,
      liveThinking: true,
      onAgentEvent: (ev) => liveEvents.push(ev),
    });
    assert.ok(liveEvents.length >= 4);
    assert.ok(liveEvents.every((ev) => ev.kind === "thinking" && ev.agent && ev.timestamp));

    const trace = await engine.inspectTrace(liveCase.id);
    assert.equal(trace.sessionId, liveCase.id);
    assert.equal(trace.rounds.length, 2);
    assert.equal(trace.rounds[0].number, 1);
    assert.equal(trace.rounds[0].type, "apertura");
    assert.ok(trace.rounds[0].agents.m1.steps.length >= 2);
    assert.ok(trace.rounds[1].agents.m2.steps.length >= 2);

    // El acta JSON y Markdown principal no contienen trazas, y list() solo devuelve los 2 casos.
    const rawSession = await readFile(store.getJsonPath(liveCase.id), "utf8");
    const rawMd = await readFile(store.getMarkdownPath(liveCase.id), "utf8");
    assert.equal(rawSession.includes("Evaluando riesgos y límites"), false);
    assert.equal(rawMd.includes("Evaluando riesgos y límites"), false);
    const listed = await engine.listCases();
    assert.equal(listed.length, 2);

    // Una ronda posterior (cuestionamiento) agrega la ronda 3 al archivo de traza separado.
    await engine.challengeCase({
      sessionId: liveCase.id,
      objection: "¿Y si hay 1000 casos?",
      liveThinking: true,
    });
    const updatedTrace = await engine.inspectTrace(liveCase.id);
    assert.equal(updatedTrace.rounds.length, 3);
    assert.equal(updatedTrace.rounds[2].type, "cuestionamiento");
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("TribunalEngine coalesce fragmentos incrementales de pensamiento y rechaza IDs inválidos en trazas", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-trace-coalesce-"));
  try {
    const store = new SessionStore(tmpDir);
    await assert.rejects(() => store.loadTrace("../escape"), { code: "INVALID_SESSION_ID" });
    await assert.rejects(() => store.saveRoundTrace("../escape", { number: 1, type: "apertura", agents: {} }), {
      code: "INVALID_SESSION_ID",
    });

    const fakeCliPath = path.join(tmpDir, "fake-claude.mjs");
    const script = [
      `#!${process.execPath}`,
      `console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Paso " } } }));`,
      `console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "uno." } } }));`,
      `console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "read_file", input: { path: "README.md" } }] } }));`,
      `console.log(JSON.stringify({ type: "stream_event", event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "Paso dos." } } }));`,
      `console.log(JSON.stringify({ type: "result", result: "RESUMEN: Hecho.\\nDISIDENCIAS: Ninguna.\\nRAZONAMIENTO: OK." }));`,
    ].join("\n");
    await writeFile(fakeCliPath, script, "utf8");
    await chmod(fakeCliPath, 0o755);

    const config = {
      sessionsDir: tmpDir,
      liveThinking: true,
      defaultAgents: ["claude-fake"],
      agents: {
        "claude-fake": {
          type: "claude",
          command: fakeCliPath,
        },
      },
    };
    const engine = new TribunalEngine({ config, store });
    const session = await engine.openCase({ topic: "Coalesce", debateRounds: 0 });
    assert.equal(session.rounds[0].entries[0].summary, "Hecho.");
    const trace = await engine.inspectTrace(session.id);
    assert.ok(trace);
    const steps = trace.rounds[0].agents["claude-fake"].steps;
    assert.equal(steps.length, 3);
    assert.deepEqual(
      steps.map((s) => [s.kind, s.text]),
      [
        ["thinking", "Paso uno."],
        ["tool", "read_file: README.md"],
        ["thinking", "Paso dos."],
      ],
    );
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("loadConfig lee liveThinking como booleano con false por defecto", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-cfg-live-"));
  try {
    const cfgPath = path.join(tmpDir, "tribunal.config.json");
    await writeFile(cfgPath, JSON.stringify({ agents: { m: { type: "mock" } } }), "utf8");
    const defaultCfg = await loadConfig(cfgPath);
    assert.equal(defaultCfg.liveThinking, false);

    await writeFile(cfgPath, JSON.stringify({ liveThinking: true, agents: { m: { type: "mock" } } }), "utf8");
    const liveCfg = await loadConfig(cfgPath);
    assert.equal(liveCfg.liveThinking, true);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("en modo liveThinking, buildPrompt pide DELIBERACION, el router la separa del veredicto y parseAgentOutput la aísla del acta", () => {
  const session = { topic: "SQLite vs Postgres", context: "CLI local", rounds: [] };
  const agent = { name: "claude" };
  const normalPrompt = buildPrompt({ session, agent, roundType: "apertura", liveThinking: false });
  const livePrompt = buildPrompt({ session, agent, roundType: "apertura", liveThinking: true });
  assert.doesNotMatch(normalPrompt, /DELIBERACION:/);
  assert.match(livePrompt, /DELIBERACION:/);

  const streamed = [];
  const router = createDeliberationStreamRouter((ev) => streamed.push(ev));
  const raw = [
    "DELIBERACION:",
    "- Evalué Postgres: requiere demonio y credenciales.",
    "- Evalué SQLite: cero configuración y archivo local.",
    "RESUMEN: Usar SQLite.",
    "DISIDENCIAS: Riesgo de concurrencia sin WAL.",
    "RAZONAMIENTO: Para una CLI local basta SQLite en modo WAL.",
  ].join("\n");
  for (let i = 0; i < raw.length; i += 11) {
    router.push(raw.slice(i, i + 11));
  }
  router.flush();

  const thoughts = streamed.filter((e) => e.kind === "thinking").map((e) => e.text).join("");
  assert.match(thoughts, /Evalué Postgres/);
  assert.match(thoughts, /Evalué SQLite/);
  assert.doesNotMatch(thoughts, /Usar SQLite/);
  assert.ok(streamed.some((e) => e.kind === "status" && /Redactando veredicto/.test(e.text)));

  const parsed = parseAgentOutput(raw);
  assert.match(parsed.deliberation, /Evalué Postgres/);
  assert.equal(parsed.summary, "Usar SQLite.");
  assert.equal(parsed.dissents, "Riesgo de concurrencia sin WAL.");
  assert.equal(parsed.reasoning, "Para una CLI local basta SQLite en modo WAL.");
});
