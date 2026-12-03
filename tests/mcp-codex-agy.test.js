import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  buildMcpInstallCommand,
  buildMcpRemoveCommand,
  installMcpClient,
  removeMcpClient,
  resolveServerSpec,
} from "../src/mcp/installer.js";

const execFileAsync = promisify(execFile);
const CLI_PATH = path.resolve("src/index.js");

test("installer genera comandos válidos de registro y desinstalación para claude, codex y agy", () => {
  const localSpec = resolveServerSpec({ mode: "local", nodePath: "/usr/bin/node", serverPath: "/repo/src/mcp/server.js" });
  assert.deepEqual(localSpec, { mode: "local", command: "/usr/bin/node", args: ["/repo/src/mcp/server.js"] });

  const npxSpec = resolveServerSpec({ mode: "npx", version: "0.1.2" });
  assert.equal(npxSpec.command, "npx");
  assert.deepEqual(npxSpec.args, ["-y", "-p", "github:RobertC1006/tribunal-agents#v0.1.2", "agent-tribunal-mcp"]);

  const claudeCmd = buildMcpInstallCommand("claude", npxSpec, { env: { TRIBUNAL_HOME: "/tmp/t" } });
  assert.equal(claudeCmd.command, "claude");
  assert.deepEqual(claudeCmd.args, [
    "mcp", "add", "--scope", "user", "-e", "TRIBUNAL_HOME=/tmp/t", "agent-tribunal", "--",
    "npx", "-y", "-p", "github:RobertC1006/tribunal-agents#v0.1.2", "agent-tribunal-mcp",
  ]);

  const codexCmd = buildMcpInstallCommand("codex", npxSpec, { env: { TRIBUNAL_HOME: "/tmp/t" } });
  assert.equal(codexCmd.command, "codex");
  assert.deepEqual(codexCmd.args, [
    "mcp", "add", "--env", "TRIBUNAL_HOME=/tmp/t", "agent-tribunal", "--",
    "npx", "-y", "-p", "github:RobertC1006/tribunal-agents#v0.1.2", "agent-tribunal-mcp",
  ]);

  const agyCmd = buildMcpInstallCommand("agy", npxSpec, { env: { TRIBUNAL_HOME: "/tmp/t" } });
  assert.equal(agyCmd.command, "agy");
  assert.deepEqual(agyCmd.args, [
    "mcp", "add", "--env", "TRIBUNAL_HOME=/tmp/t", "agent-tribunal", "--",
    "npx", "-y", "-p", "github:RobertC1006/tribunal-agents#v0.1.2", "agent-tribunal-mcp",
  ]);

  assert.deepEqual(buildMcpRemoveCommand("claude").args, ["mcp", "remove", "--scope", "user", "agent-tribunal"]);
  assert.deepEqual(buildMcpRemoveCommand("codex").args, ["mcp", "remove", "agent-tribunal"]);
  assert.deepEqual(buildMcpRemoveCommand("agy").args, ["mcp", "remove", "agent-tribunal"]);

  assert.throws(() => buildMcpInstallCommand("otro", localSpec), /no soportado/i);
});

test("installMcpClient actualiza claude si ya existe y reporta errores limpiamente", async () => {
  const calls = [];
  let attempt = 0;
  const runner = async ({ command, args }) => {
    calls.push([command, ...args]);
    if (command === "claude" && args[1] === "add" && attempt === 0) {
      attempt += 1;
      throw new Error("MCP server agent-tribunal already exists");
    }
    if (command === "agy" && args[1] === "add") {
      throw new Error('No se pudo iniciar "agy" (ENOENT).');
    }
    return "OK";
  };

  const claudeRes = await installMcpClient("claude", { mode: "local", runner });
  assert.equal(claudeRes.ok, true);
  assert.equal(claudeRes.updated, true);
  assert.equal(calls.length, 3);

  const agyRes = await installMcpClient("agy", { mode: "local", runner });
  assert.equal(agyRes.ok, false);
  assert.match(agyRes.error, /ENOENT/);

  const rmRes = await removeMcpClient("codex", { runner });
  assert.equal(rmRes.ok, true);
});

test("CLI: `mcp mostrar` imprime comandos listos para claude, codex y agy", async () => {
  const res = await execFileAsync(process.execPath, [CLI_PATH, "mcp", "mostrar", "--npx"], {
    env: { ...process.env, NO_COLOR: "1" },
  });
  assert.match(res.stdout, /claude mcp add --scope user agent-tribunal -- npx/);
  assert.match(res.stdout, /codex mcp add agent-tribunal -- npx/);
  assert.match(res.stdout, /agy mcp add agent-tribunal -- npx/);
});

test("MCP: abrir_caso con liveThinking y progressToken emite notifications/progress y permite inspeccionar_traza", async () => {
  const tempDir = await mkdtemp(path.join(os.tmpdir(), "tribunal-mcp-progress-"));
  const configPath = path.join(tempDir, "tribunal.config.json");
  await writeFile(
    configPath,
    JSON.stringify({
      sessionsDir: path.join(tempDir, "sessions"),
      defaultAgents: ["sim1"],
      agents: { sim1: { type: "mock", stance: "cauteloso" } },
    }),
  );

  const serverPath = path.resolve("src/mcp/server.js");
  const child = spawn(process.execPath, [serverPath], {
    env: { ...process.env, TRIBUNAL_CONFIG: configPath },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map();
  const progressNotes = [];
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk.toString("utf8");
    const lines = buffer.split("\n");
    buffer = lines.pop() || "";
    for (const line of lines) {
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      if (msg.method === "notifications/progress") {
        progressNotes.push(msg.params);
        continue;
      }
      const resolver = pending.get(msg.id);
      if (resolver) {
        pending.delete(msg.id);
        resolver(msg);
      }
    }
  });

  const rpc = (id, method, params = {}) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout esperando ${method}`)), 5000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  try {
    const openRes = await rpc(1, "tools/call", {
      name: "abrir_caso",
      _meta: { progressToken: "tok-1" },
      arguments: {
        topic: "Prueba MCP con progreso",
        debateRounds: 0,
        liveThinking: true,
      },
    });
    assert.equal(openRes.result.isError, undefined);
    const idMatch = openRes.result.content[0].text.match(/caso-\d{8}-[a-f0-9]{6}/);
    assert.ok(idMatch);

    assert.ok(progressNotes.length >= 3, "Debe emitir notificaciones de progreso");
    assert.ok(progressNotes.every((p) => p.progressToken === "tok-1"));
    assert.ok(progressNotes.some((p) => /iniciando/.test(p.message)));
    assert.ok(progressNotes.some((p) => /listo/.test(p.message)));

    const traceRes = await rpc(2, "tools/call", {
      name: "inspeccionar_traza",
      arguments: { sessionId: idMatch[0] },
    });
    assert.equal(traceRes.result.isError, undefined);
    assert.match(traceRes.result.content[0].text, /Traza de deliberación/);
    assert.match(traceRes.result.content[0].text, /Evaluando riesgos y límites/);
  } finally {
    child.kill("SIGTERM");
    await rm(tempDir, { recursive: true, force: true });
  }
});
