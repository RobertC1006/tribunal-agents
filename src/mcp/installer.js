import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runProcess } from "../agents/baseAgent.js";
import { isInstalledPackage, PROJECT_ROOT } from "../config/loadConfig.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MCP_SERVER_NAME = "agent-tribunal";
export const MCP_SERVER_PATH = path.join(__dirname, "server.js");
export const MCP_CLIENTS = ["claude", "codex", "agy"];

const PACKAGE_VERSION = JSON.parse(
  readFileSync(new URL("../../package.json", import.meta.url), "utf8"),
).version;

function assertValidClient(client) {
  if (!MCP_CLIENTS.includes(client)) {
    throw new Error(`Cliente MCP no soportado: "${client}". Usa: ${MCP_CLIENTS.join(", ")}.`);
  }
}

export function resolveServerSpec({
  mode,
  version = PACKAGE_VERSION,
  nodePath = process.execPath,
  serverPath = MCP_SERVER_PATH,
  rootDir = PROJECT_ROOT,
} = {}) {
  const effectiveMode = mode || (isInstalledPackage(rootDir) ? "npx" : "local");
  if (effectiveMode === "npx") {
    return {
      mode: "npx",
      command: "npx",
      args: ["-y", "-p", `github:RobertC1006/tribunal-agents#v${version}`, "agent-tribunal-mcp"],
    };
  }
  if (effectiveMode === "local") {
    return {
      mode: "local",
      command: nodePath,
      args: [path.resolve(serverPath)],
    };
  }
  throw new Error(`Modo MCP inválido: "${effectiveMode}". Usa "local" o "npx".`);
}

export function buildMcpInstallCommand(client, serverSpec = resolveServerSpec(), { env = {} } = {}) {
  assertValidClient(client);
  const envEntries = Object.entries(env || {}).filter(([, v]) => v !== undefined && v !== null && String(v).length > 0);

  if (client === "claude") {
    const args = ["mcp", "add", "--scope", "user"];
    for (const [key, value] of envEntries) {
      args.push("-e", `${key}=${value}`);
    }
    args.push(MCP_SERVER_NAME, "--", serverSpec.command, ...serverSpec.args);
    return { command: "claude", args };
  }

  if (client === "codex") {
    const args = ["mcp", "add"];
    for (const [key, value] of envEntries) {
      args.push("--env", `${key}=${value}`);
    }
    args.push(MCP_SERVER_NAME, "--", serverSpec.command, ...serverSpec.args);
    return { command: "codex", args };
  }

  const args = ["mcp", "add"];
  for (const [key, value] of envEntries) {
    args.push("--env", `${key}=${value}`);
  }
  args.push(MCP_SERVER_NAME, "--", serverSpec.command, ...serverSpec.args);
  return { command: "agy", args };
}

export function buildMcpRemoveCommand(client) {
  assertValidClient(client);
  if (client === "claude") {
    return { command: "claude", args: ["mcp", "remove", "--scope", "user", MCP_SERVER_NAME] };
  }
  if (client === "codex") {
    return { command: "codex", args: ["mcp", "remove", MCP_SERVER_NAME] };
  }
  return { command: "agy", args: ["mcp", "remove", MCP_SERVER_NAME] };
}

export function formatShellCommand(command, args = []) {
  const quote = (part) => (/^[a-zA-Z0-9_./:@#=-]+$/.test(part) ? part : JSON.stringify(part));
  return [quote(command), ...args.map(quote)].join(" ");
}

export async function installMcpClient(
  client,
  { mode, serverSpec, env = {}, runner = runProcess, timeoutMs = 15000 } = {},
) {
  assertValidClient(client);
  const spec = serverSpec || resolveServerSpec({ mode });
  const cmd = buildMcpInstallCommand(client, spec, { env });
  const commandLine = formatShellCommand(cmd.command, cmd.args);

  try {
    const output = await runner({ ...cmd, timeoutMs, allowEmptyOutput: true });
    return { client, ok: true, commandLine, output: String(output || "").trim() };
  } catch (error) {
    if (client === "claude" && /already exists/i.test(error.message)) {
      const rmCmd = buildMcpRemoveCommand(client);
      await runner({ ...rmCmd, timeoutMs, allowEmptyOutput: true }).catch(() => {});
      const output = await runner({ ...cmd, timeoutMs, allowEmptyOutput: true });
      return { client, ok: true, updated: true, commandLine, output: String(output || "").trim() };
    }
    return { client, ok: false, commandLine, error: error.message };
  }
}

export async function removeMcpClient(client, { runner = runProcess, timeoutMs = 15000 } = {}) {
  assertValidClient(client);
  const cmd = buildMcpRemoveCommand(client);
  const commandLine = formatShellCommand(cmd.command, cmd.args);
  try {
    const output = await runner({ ...cmd, timeoutMs, allowEmptyOutput: true });
    return { client, ok: true, commandLine, output: String(output || "").trim() };
  } catch (error) {
    return { client, ok: false, commandLine, error: error.message };
  }
}
