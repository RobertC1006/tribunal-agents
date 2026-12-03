import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import test from "node:test";
import { promisify } from "node:util";
import { editConfig } from "../src/config/configEditor.js";
import { SessionStore } from "../src/sessions/sessionStore.js";
import { createRoundProgress } from "../src/terminal.js";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve("src/index.js");

test("createRoundProgress muestra paneles con barra de scroll interactiva en TTY y bloques en no-TTY", async () => {
  const agentsConfig = { claude: { type: "claude" } };

  let nonTtyOut = "";
  const nonTty = { isTTY: false, write: (chunk) => { nonTtyOut += chunk; } };
  const p1 = createRoundProgress(agentsConfig, nonTty, { liveThinking: true });
  p1.start({ agent: "claude", roundNumber: 1, roundType: "apertura" });
  p1.event({ agent: "claude", kind: "tool", text: "read_file: src/index.js" });
  p1.event({ agent: "claude", kind: "thinking", text: "Analizando ", incremental: true });
  p1.event({ agent: "claude", kind: "thinking", text: "estructura", incremental: true });
  p1.done({ agent: "claude", ok: true, durationMs: 1200 });
  p1.stop();
  assert.match(nonTtyOut, /claude 🔧/);
  assert.match(nonTtyOut, /read_file: src\/index\.js/);
  assert.match(nonTtyOut, /claude 💭/);
  assert.match(nonTtyOut, /Analizando estructura/);

  let ttyOut = "";
  const ttyInput = new PassThrough();
  ttyInput.isTTY = true;
  ttyInput.setRawMode = () => {};
  const tty = { isTTY: true, columns: 90, rows: 20, write: (chunk) => { ttyOut += chunk; } };
  const p2 = createRoundProgress(
    { claude: { type: "claude" }, agy: { type: "agy" } },
    tty,
    { liveThinking: true, input: ttyInput, interactive: true },
  );
  p2.start({ agent: "claude", roundNumber: 1, roundType: "apertura" });
  p2.start({ agent: "agy", roundNumber: 1, roundType: "apertura" });
  p2.event({ agent: "claude", kind: "thinking", text: "Linea 1\nLinea 2\nLinea 3\nLinea 4\nLinea 5\nLinea 6\nLinea 7" });
  p2.event({ agent: "agy", kind: "tool", text: "read_file: README.md" });
  p2.done({ agent: "claude", ok: true, durationMs: 800 });
  p2.done({ agent: "agy", ok: true, durationMs: 900 });

  const waiting = p2.finishRound({ keepVisible: true });
  // Subir con flecha arriba y cambiar de agente con Tab, luego Enter para continuar
  ttyInput.write("\x1b[A");
  ttyInput.write("\t");
  ttyInput.write("\r");
  await waiting;

  assert.match(ttyOut, /╭─.*claude/);
  assert.match(ttyOut, /╭─.*agy/);
  assert.match(ttyOut, /┃/);
  assert.match(ttyOut, /read_file: README\.md/);
  assert.match(ttyOut, /Pulsa \[Enter\] para ver los veredictos/);

  let quietOut = "";
  const quiet = { isTTY: false, write: (chunk) => { quietOut += chunk; } };
  const p3 = createRoundProgress(agentsConfig, quiet, { liveThinking: false });
  p3.start({ agent: "claude", roundNumber: 1, roundType: "apertura" });
  p3.event({ agent: "claude", kind: "thinking", text: "No debe mostrarse" });
  p3.done({ agent: "claude", ok: true, durationMs: 400 });
  p3.stop();
  assert.equal(quietOut, "");
});

test("CLI: abrir --vivo guarda traza aparte, `traza` la muestra y --sin-vivo desactiva la config", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-cli-live-"));
  try {
    const configPath = path.join(tmpDir, "tribunal.config.json");
    const sessionsDir = path.join(tmpDir, "sessions");
    await writeFile(
      configPath,
      JSON.stringify({
        sessionsDir,
        liveThinking: false,
        defaultAgents: ["m1"],
        agents: { m1: { type: "mock", stance: "cauteloso" } },
      }),
      "utf8",
    );

    const env = { ...process.env, TRIBUNAL_CONFIG: configPath, NO_COLOR: "1" };
    const openRes = await execFileAsync(
      process.execPath,
      [CLI_PATH, "abrir", "¿Probar modo vivo?", "ctx", "m1", "0", "--vivo"],
      { env },
    );
    assert.match(openRes.stdout, /Deliberación en vivo/);
    assert.match(openRes.stdout, /DELIBERACIÓN/);
    assert.match(openRes.stdout, /Evaluando riesgos y límites/);
    assert.match(openRes.stdout, /Traza:/);

    const store = new SessionStore(sessionsDir);
    const cases = await store.list();
    assert.equal(cases.length, 1);
    const liveId = cases[0].id;
    const savedTrace = await store.loadTrace(liveId);
    assert.ok(savedTrace?.rounds?.length === 1);

    const traceRes = await execFileAsync(process.execPath, [CLI_PATH, "traza", liveId], { env });
    assert.match(traceRes.stdout, /Traza de pensamiento/);
    assert.match(traceRes.stdout, /Evaluando riesgos y límites/);

    // Ahora activamos liveThinking en config pero pasamos --sin-vivo por CLI
    await writeFile(
      configPath,
      JSON.stringify({
        sessionsDir,
        liveThinking: true,
        defaultAgents: ["m1"],
        agents: { m1: { type: "mock", stance: "cauteloso" } },
      }),
      "utf8",
    );
    const quietRes = await execFileAsync(
      process.execPath,
      [CLI_PATH, "abrir", "Caso sin vivo", "ctx", "m1", "0", "--sin-vivo"],
      { env },
    );
    assert.doesNotMatch(quietRes.stdout, /Deliberación en vivo/);
    const afterCases = await store.list();
    const quietCase = afterCases.find((c) => c.id !== liveId);
    assert.equal(await store.loadTrace(quietCase.id), null);

    const emptyTraceRes = await execFileAsync(process.execPath, [CLI_PATH, "traza", quietCase.id], { env });
    assert.match(emptyTraceRes.stdout, /No hay traza de pensamiento guardada/);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});

test("configurar permite activar y desactivar el modo deliberación en vivo (opción 8)", async () => {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-cfg-toggle-live-"));
  try {
    const configPath = path.join(tmpDir, "tribunal.config.json");
    await writeFile(
      configPath,
      JSON.stringify({
        defaultAgents: ["m1"],
        agents: { m1: { type: "mock", stance: "pragmatico" } },
      }),
      "utf8",
    );

    const input1 = new PassThrough();
    const output1 = new PassThrough();
    input1.end("8\n0\n");
    await editConfig({ configPath, input: input1, output: output1 });
    const afterOn = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(afterOn.liveThinking, true);

    const input2 = new PassThrough();
    const output2 = new PassThrough();
    input2.end("8\n0\n");
    await editConfig({ configPath, input: input2, output: output2 });
    const afterOff = JSON.parse(await readFile(configPath, "utf8"));
    assert.equal(afterOff.liveThinking, false);
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
});
