#!/usr/bin/env node
import path from "node:path";
import { loadConfig } from "./config/loadConfig.js";
import { editConfig, printAgents } from "./config/configEditor.js";
import { TribunalEngine } from "./engine/tribunalEngine.js";
import {
  buildMcpInstallCommand,
  formatShellCommand,
  installMcpClient,
  MCP_CLIENTS,
  removeMcpClient,
  resolveServerSpec,
} from "./mcp/installer.js";
import { runOpenCaseWizard } from "./openCaseWizard.js";
import { formatVerdict } from "./sessions/contextBuilder.js";
import { SessionStore } from "./sessions/sessionStore.js";
import {
  agentColor,
  agentOptions,
  askLine,
  banner,
  browseTraceInteractive,
  colorize,
  createRoundProgress,
  divider,
  renderRichLines,
  select,
  TRIBUNAL_GOLD,
} from "./terminal.js";

const ROUND_COLORS = {
  apertura: 96,
  debate: TRIBUNAL_GOLD,
  cuestionamiento: 95,
};

function extractLiveFlag(rawArgs = []) {
  let liveThinking;
  const positional = [];
  for (const arg of rawArgs) {
    if (arg === "--vivo" || arg === "--live") {
      liveThinking = true;
    } else if (arg === "--sin-vivo" || arg === "--no-live") {
      liveThinking = false;
    } else {
      positional.push(arg);
    }
  }
  return { args: positional, liveThinking };
}

async function main() {
  const [command, ...rawArgs] = process.argv.slice(2);
  const { args, liveThinking } = extractLiveFlag(rawArgs);
  const isInteractive = Boolean(process.stdin.isTTY && process.stdout.isTTY);

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  if (!command) {
    if (isInteractive) {
      await runMainMenu();
      return;
    }
    printHelp();
    return;
  }

  const config = await loadConfig();
  if (command === "configurar") return editConfig();
  if (command === "mcp") return handleMcp({ args, isInteractive });
  if (command === "agentes") {
    console.log(`\n${divider("Agentes configurados", 96)}\n`);
    printAgents(config);
    console.log();
    return;
  }

  const store = new SessionStore(config.sessionsDir);
  const engine = new TribunalEngine({ config, store });

  if (command === "abrir") {
    await handleOpen({ args, config, engine, store, isInteractive, liveThinking });
    return;
  }

  if (command === "cuestionar") {
    await handleChallenge({ args, config, engine, store, isInteractive, liveThinking });
    return;
  }

  if (command === "debatir") {
    await handleDebate({ args, config, engine, store, isInteractive, liveThinking });
    return;
  }

  if (command === "ver") {
    await handleView({ args, config, engine, isInteractive });
    return;
  }

  if (command === "traza") {
    await handleTrace({ args, config, engine, isInteractive });
    return;
  }

  if (command === "sentencia") {
    await handleVerdict({ args, config, engine, isInteractive });
    return;
  }

  if (command === "reabrir") {
    await handleReopen({ args, engine, isInteractive });
    return;
  }

  if (command === "destacar") {
    await handleHighlight({ args, config, engine, isInteractive });
    return;
  }

  if (command === "quitar-destacado") {
    const [sessionId, highlightId] = args;
    if (!sessionId || !highlightId) throw new Error("Uso: pnpm start quitar-destacado <sessionId> <idDestacado>");
    printHighlights(await engine.removeHighlight({ sessionId, highlightId }));
    return;
  }

  if (command === "listar") {
    await handleList({ engine });
    return;
  }

  throw new Error(`Comando desconocido: "${command}". Usa "pnpm start help".`);
}

async function runMainMenu() {
  console.log(`\n${banner("⚖️  Tribunal Agents", "Debate local multi-agente · sesiones auditables")}\n`);

  while (true) {
    const config = await loadConfig();
    const store = new SessionStore(config.sessionsDir);
    const engine = new TribunalEngine({ config, store });
    const cases = await engine.listCases();

    const action = await select("¿Qué quieres hacer?", [
      { value: "abrir", label: "Abrir o retomar un caso", detail: `${config.defaultAgents.join(", ")}`, color: 96 },
      { value: "ver", label: "Ver o cuestionar un caso", detail: `${cases.length} guardados`, color: 93 },
      { value: "agentes", label: "Ver agentes configurados", detail: `${Object.keys(config.agents).length} perfiles`, color: 92 },
      { value: "configurar", label: "Configurar modelos y perfiles", detail: "añadir, cambiar o eliminar", color: 95 },
      { value: "mcp", label: "Integración MCP (Claude, Codex, AGY)", detail: "instalar, quitar o ver comandos", color: 94 },
      { value: "salir", label: "Salir", color: 90 },
    ]);

    if (!action || action === "salir") return;

    if (action === "abrir") {
      const session = await handleOpen({ args: [], config, engine, store, isInteractive: true });
      if (session) {
        await promptSessionFollowUp(session.id, { config, engine, store });
      }
    } else if (action === "ver") {
      const session = await handleView({ args: [], config, engine, isInteractive: true });
      if (session) {
        await promptSessionFollowUp(session.id, { config, engine, store });
      }
    } else if (action === "agentes") {
      console.log(`\n${divider("Agentes configurados", 96)}\n`);
      printAgents(config);
      console.log();
    } else if (action === "configurar") {
      await editConfig();
    } else if (action === "mcp") {
      await handleMcp({ args: [], isInteractive: true });
    }
  }
}

async function promptSessionFollowUp(sessionId, { config, engine, store }) {
  while (true) {
    const current = await engine.inspectCase(sessionId);
    const trace = await engine.inspectTrace(sessionId).catch(() => null);
    const traceOption = trace?.rounds?.length
      ? [{ value: "traza", label: "Ver traza de pensamiento", detail: `${trace.rounds.length} rondas guardadas aparte`, color: 94 }]
      : [];
    const options =
      current.status === "cerrada"
        ? [
            ...traceOption,
            { value: "reabrir", label: "Reabrir caso", detail: "vuelve a habilitar cuestionamientos, réplicas y destacados", color: 92 },
            { value: "volver", label: "Volver al menú", detail: "caso cerrado · guardado en disco", color: 90 },
          ]
        : [
            { value: "cuestionar", label: "Escribir cuestionamiento", detail: "envía una objeción o repregunta como juez", color: 95 },
            { value: "debatir", label: "Redebatir última ronda", detail: "los magistrados se replican entre sí", color: 93 },
            { value: "destacar", label: "Destacar un fragmento", detail: "fíjalo para que los agentes lo aborden", color: 96 },
            ...traceOption,
            { value: "sentencia", label: "Dictar sentencia", detail: "redáctala o elige un magistrado", color: 92 },
            { value: "volver", label: "Dejar dormida y volver al menú", detail: "0 memoria · guardada en disco", color: 90 },
          ];

    const next = await select(`¿Qué deseas hacer con ${sessionId}?`, options);
    if (!next || next === "volver") return;

    try {
      if (next === "traza") {
        await handleTrace({ args: [sessionId], config, engine, isInteractive: true });
      } else if (next === "reabrir") {
        await engine.reopenCase(sessionId);
        console.log(`\n${colorize("✓", "1;92")} Caso ${sessionId} reabierto (estado: dormida).\n`);
      } else if (next === "cuestionar") {
        await handleChallenge({ args: [sessionId], config, engine, store, isInteractive: true });
      } else if (next === "debatir") {
        await handleDebate({ args: [sessionId], config, engine, store, isInteractive: true });
      } else if (next === "destacar") {
        await handleHighlight({ args: [sessionId], config, engine, isInteractive: true });
      } else if (next === "sentencia") {
        await handleVerdict({ args: [sessionId], config, engine, isInteractive: true });
      }
    } catch (error) {
      console.error(`\n${colorize("Error:", "1;91")} ${error.message}`);
    }
  }
}

async function handleMcp({ args = [], isInteractive = false }) {
  let mode;
  const cleanArgs = [];
  for (const arg of args) {
    if (arg === "--local") mode = "local";
    else if (arg === "--npx") mode = "npx";
    else cleanArgs.push(arg);
  }

  let [action, clientsRaw] = cleanArgs;
  if (!action) {
    if (!isInteractive) {
      action = "mostrar";
    } else {
      action = await select("Integración MCP (Claude Code, Codex y Antigravity)", [
        { value: "instalar", label: "Instalar MCP automáticamente", detail: "registra agent-tribunal en los CLIs elegidos", color: 92 },
        { value: "mostrar", label: "Ver comandos de registro", detail: "muestra los comandos listos para copiar", color: 96 },
        { value: "desinstalar", label: "Quitar registro MCP", detail: "elimina agent-tribunal de los CLIs elegidos", color: 91 },
        { value: "volver", label: "Volver", color: 90 },
      ]);
      if (!action || action === "volver") return;
    }
  }

  if (!["instalar", "desinstalar", "mostrar"].includes(action)) {
    throw new Error('Uso: pnpm start mcp <instalar|desinstalar|mostrar> [claude,codex,agy|todos] [--local|--npx]');
  }

  let clients;
  if (!clientsRaw || clientsRaw === "todos" || clientsRaw === "all") {
    if (!clientsRaw && isInteractive && action !== "mostrar") {
      clients = await select(
        action === "instalar" ? "¿En qué clientes quieres registrar el MCP?" : "¿De qué clientes quieres quitar el MCP?",
        [
          { value: "claude", label: "Claude Code (claude)", color: 95 },
          { value: "codex", label: "Codex (codex)", color: 92 },
          { value: "agy", label: "Antigravity (agy)", color: 96 },
        ],
        { selected: MCP_CLIENTS, multiple: true },
      );
      if (!clients?.length) return;
    } else {
      clients = [...MCP_CLIENTS];
    }
  } else {
    clients = [...new Set(clientsRaw.split(",").map((c) => c.trim().toLowerCase()).filter(Boolean))];
  }

  if (!mode && isInteractive && action !== "desinstalar") {
    const defaultSpec = resolveServerSpec();
    mode = await select("¿Cómo ejecutará el cliente el servidor MCP?", [
      {
        value: "local",
        label: "Copia local del repositorio",
        detail: "usa node y esta carpeta (tribunal.config.json local)",
        isDefault: defaultSpec.mode === "local",
        color: 96,
      },
      {
        value: "npx",
        label: "Paquete npx desde GitHub",
        detail: "usa ~/.agent-tribunal/ sin depender de esta carpeta",
        isDefault: defaultSpec.mode === "npx",
        color: 93,
      },
    ]);
    if (!mode) return;
  }

  const serverSpec = resolveServerSpec({ mode });

  if (action === "mostrar") {
    console.log(`\n${divider(`Comandos MCP (modo ${serverSpec.mode})`, 96)}\n`);
    for (const client of clients) {
      const cmd = buildMcpInstallCommand(client, serverSpec);
      console.log(`  ${colorize(client, "1;96")}:`);
      console.log(`    ${formatShellCommand(cmd.command, cmd.args)}\n`);
    }
    return;
  }

  console.log(`\n${divider(action === "instalar" ? "Instalando servidor MCP" : "Quitando servidor MCP", 94)}\n`);
  for (const client of clients) {
    const res =
      action === "instalar"
        ? await installMcpClient(client, { serverSpec })
        : await removeMcpClient(client);
    if (res.ok) {
      const detail = res.updated ? " (actualizado)" : "";
      console.log(`  ${colorize("✓", "1;92")} ${colorize(client, "1;97")}${detail}`);
      console.log(`    ${colorize(res.commandLine, 90)}`);
    } else {
      console.log(`  ${colorize("✗", "1;91")} ${colorize(client, "1;97")}: ${res.error}`);
    }
  }
  console.log();
}

async function handleReopen({ args, engine, isInteractive }) {
  let [sessionId] = args;
  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige el caso cerrado que deseas reabrir");
    if (!sessionId) return;
  }
  if (!sessionId) {
    throw new Error("Uso: pnpm start reabrir <sessionId>");
  }
  const reopened = await engine.reopenCase(sessionId);
  console.log(`\n${colorize("✓", "1;92")} Caso ${reopened.id} reabierto (estado: ${reopened.status}).\n`);
}

async function withAbortOnSigint(fn) {
  const controller = new AbortController();
  const onSigint = () => controller.abort();
  process.once("SIGINT", onSigint);
  try {
    return await fn(controller.signal, () => controller.abort());
  } finally {
    process.off("SIGINT", onSigint);
  }
}

async function handleOpen({ args, config, engine, store, isInteractive, liveThinking }) {
  if (!args.length && isInteractive) {
    return runOpenCaseWizard({
      config,
      store,
      launch: (form) => launchCase({
        ...form,
        workspaceDir: form.workspaceDir ? path.resolve(form.cwd, form.workspaceDir) : "",
        images: parseImagePaths(form.imagesInput).map((file) => path.resolve(form.cwd, file)),
        debateRounds: form.debateRounds || "1",
        liveThinking,
      }, { config, engine, store }),
    });
  }

  const [topic, context = "", agentsCsv, debateRounds = "1", workspaceDir = "", timeoutSec = ""] = args;
  if (!topic) {
    throw new Error('Debes indicar un tema. Ej: pnpm start abrir "¿SQLite o Postgres?"');
  }
  return launchCase({
    topic, context, workspaceDir, images: [], agents: parseAgentNames(agentsCsv), debateRounds, timeoutSec, liveThinking,
  }, { config, engine, store });
}

async function launchCase({ topic, context, workspaceDir, images, agents, debateRounds, timeoutSec, liveThinking }, { config, engine, store }) {
  const parsedTimeoutMs = timeoutSec
    ? (/^\d+$/.test(timeoutSec) ? Number(timeoutSec) * 1000 : NaN)
    : undefined;
  const effectiveLive = liveThinking ?? Boolean(config.liveThinking);

  const chosen = agents.length ? agents : config.defaultAgents;
  const sub = [
    context,
    workspaceDir ? `Proyecto: ${workspaceDir}` : "",
    images.length ? `Imágenes: ${images.length}` : "",
    parsedTimeoutMs ? `Timeout: ${Math.round(parsedTimeoutMs / 1000)}s` : "",
    effectiveLive ? "Deliberación en vivo" : "",
    `Magistrados: ${chosen.join(", ")}`,
  ]
    .filter(Boolean)
    .join(" · ");
  console.log(`\n${banner(`⚖️  TRIBUNAL · ${topic}`, sub)}\n`);

  let progress;
  try {
    const session = await withAbortOnSigint((signal, abort) => {
      progress = createRoundProgress(config.agents, process.stdout, {
        liveThinking: effectiveLive,
        onAbort: abort,
      });
      return engine.openCase({
        topic,
        context,
        workspaceDir,
        images,
        agents,
        debateRounds: /^\d+$/.test(debateRounds) ? Number(debateRounds) : NaN,
        ...(parsedTimeoutMs !== undefined ? { timeoutMs: parsedTimeoutMs } : {}),
        ...(liveThinking !== undefined ? { liveThinking } : {}),
        signal,
        onAgentStart: (ev) => progress.start(ev),
        onAgentEvent: (ev) => progress.event(ev),
        onAgentDone: (ev) => progress.done(ev),
        onRound: async (round, roundTrace) => {
          await progress.finishRound({ keepVisible: true });
          printRound(round, config.agents, {
            roundTrace: effectiveLive && !process.stdout.isTTY ? roundTrace : undefined,
          });
        },
      });
    });
    printSavedSession(session, store, { showTraceHint: effectiveLive });
    return session;
  } finally {
    progress?.stop();
  }
}

async function handleChallenge({ args, config, engine, store, isInteractive, liveThinking }) {
  let [sessionId, objection, agentsCsv] = args;
  let targetAgents = parseAgentNames(agentsCsv);
  let images = [];

  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige el caso a cuestionar");
    if (!sessionId) return;
  }

  if (sessionId && !objection && isInteractive) {
    objection = await askLine("Tu objeción o pregunta como juez (Enter para volver):");
    if (!objection) return;
    const imagesInput = await askLine("Imágenes adjuntas (rutas separadas por coma, Enter para omitir):");
    if (imagesInput === undefined) return;
    images = parseImagePaths(imagesInput);
    const session = await engine.inspectCase(sessionId);
    const sessionAgents = Object.fromEntries(
      session.agents.map((name) => [name, config.agents[name] || { type: "agente" }])
    );
    targetAgents = await select(
      "¿A qué agentes dirigir el cuestionamiento?",
      agentOptions(sessionAgents, session.agents),
      { selected: session.agents, multiple: true }
    );
    if (!targetAgents) return;
  }

  if (!sessionId || !objection) {
    throw new Error('Uso: pnpm start cuestionar <sessionId> "<tu objeción>" [agente1,agente2]');
  }

  const effectiveLive = liveThinking ?? Boolean(config.liveThinking);
  console.log(`\n${divider(`Reabriendo ${sessionId}`, 95)}\n`);
  let progress;
  try {
    const session = await withAbortOnSigint((signal, abort) => {
      progress = createRoundProgress(config.agents, process.stdout, {
        liveThinking: effectiveLive,
        onAbort: abort,
      });
      return engine.challengeCase({
        sessionId,
        objection,
        images,
        targetAgents,
        ...(liveThinking !== undefined ? { liveThinking } : {}),
        signal,
        onAgentStart: (ev) => progress.start(ev),
        onAgentEvent: (ev) => progress.event(ev),
        onAgentDone: (ev) => progress.done(ev),
        onRound: async (round, roundTrace) => {
          await progress.finishRound({ keepVisible: true });
          printRound(round, config.agents, {
            roundTrace: effectiveLive && !process.stdout.isTTY ? roundTrace : undefined,
          });
        },
      });
    });
    printSavedSession(session, store, { showTraceHint: effectiveLive });
  } finally {
    progress?.stop();
  }
}

async function handleDebate({ args, config, engine, store, isInteractive, liveThinking }) {
  let [sessionId, agentsCsv] = args;
  let targetAgents = parseAgentNames(agentsCsv);

  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige el caso a redebatir");
    if (!sessionId) return;
  }
  if (!sessionId) {
    throw new Error("Uso: pnpm start debatir <sessionId> [agente1,agente2]");
  }

  if (!agentsCsv && isInteractive) {
    const session = await engine.inspectCase(sessionId);
    const sessionAgents = Object.fromEntries(
      session.agents.map((name) => [name, config.agents[name] || { type: "agente" }])
    );
    targetAgents = await select(
      "¿Qué agentes participan en la réplica?",
      agentOptions(sessionAgents, session.agents),
      { selected: session.agents, multiple: true }
    );
    if (!targetAgents) return;
  }

  const effectiveLive = liveThinking ?? Boolean(config.liveThinking);
  console.log(`\n${divider(`Réplica en ${sessionId}`, TRIBUNAL_GOLD)}\n`);
  let progress;
  try {
    const session = await withAbortOnSigint((signal, abort) => {
      progress = createRoundProgress(config.agents, process.stdout, {
        liveThinking: effectiveLive,
        onAbort: abort,
      });
      return engine.debateCase({
        sessionId,
        targetAgents,
        ...(liveThinking !== undefined ? { liveThinking } : {}),
        signal,
        onAgentStart: (ev) => progress.start(ev),
        onAgentEvent: (ev) => progress.event(ev),
        onAgentDone: (ev) => progress.done(ev),
        onRound: async (round, roundTrace) => {
          await progress.finishRound({ keepVisible: true });
          printRound(round, config.agents, {
            roundTrace: effectiveLive && !process.stdout.isTTY ? roundTrace : undefined,
          });
        },
      });
    });
    printSavedSession(session, store, { showTraceHint: effectiveLive });
  } finally {
    progress?.stop();
  }
}

async function handleView({ args, config, engine, isInteractive }) {
  let [sessionId] = args;
  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige un caso guardado");
    if (!sessionId) return null;
  }
  if (!sessionId) {
    throw new Error("Uso: pnpm start ver <sessionId>");
  }

  const session = await engine.inspectCase(sessionId);
  console.log(
    `\n${banner(`Caso ${session.id} · ${session.status}`, session.topic)}`
  );
  if (session.context) {
    console.log(`${colorize("Contexto:", "1;90")} ${session.context}`);
  }
  session.rounds.forEach((round) => printRound(round, config.agents));
  printHighlights(session);
  for (const verdict of session.verdicts ?? []) printVerdict(verdict);
  console.log();
  return session;
}

async function handleTrace({ args, config, engine, isInteractive }) {
  let [sessionId] = args;
  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige un caso para ver su traza");
    if (!sessionId) return null;
  }
  if (!sessionId) {
    throw new Error("Uso: pnpm start traza <sessionId>");
  }

  const trace = await engine.inspectTrace(sessionId);
  if (!trace || !trace.rounds?.length) {
    console.log(colorize(`\nNo hay traza de pensamiento guardada para ${sessionId}.\n`, 90));
    return null;
  }

  console.log(`\n${banner(`Traza de pensamiento · ${sessionId}`, `${trace.rounds.length} rondas registradas`)}\n`);
  if (isInteractive) {
    await browseTraceInteractive(sessionId, trace, config.agents);
    console.log();
    return trace;
  }

  const contentWidth = Math.min(82, Math.max(44, (process.stdout.columns || 90) - 10));
  for (const round of trace.rounds) {
    const roundColor = ROUND_COLORS[round.type] || 96;
    console.log(`\n${divider(`Ronda ${round.number} · ${String(round.type || "").toUpperCase()}`, roundColor)}`);
    for (const [agentName, info] of Object.entries(round.agents || {})) {
      const color = agentColor(config.agents, agentName);
      const bar = colorize("│", color);
      console.log(`\n  ${colorize("╭─", color)} ${colorize(agentName, `1;${color}`)}${info.truncated ? colorize(" · truncada", 90) : ""}`);
      for (const step of info.steps || []) {
        const prefix = step.kind === "tool" ? colorize("🔧", 93) : colorize("💭", 90);
        const lines = renderRichLines(step.text, { width: contentWidth });
        lines.forEach((line, idx) => {
          console.log(`  ${bar} ${idx === 0 ? `${prefix} ` : "   "}${line}`);
        });
      }
      console.log(`  ${colorize("╰" + "─".repeat(Math.min(48, contentWidth)), color)}`);
    }
  }
  console.log();
  return trace;
}

async function handleVerdict({ args, config, engine, isInteractive }) {
  let [sessionId, summary] = args;
  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige el caso para dictar sentencia");
    if (!sessionId) return;
  }
  if (!sessionId || (summary === undefined && !isInteractive)) {
    throw new Error('Uso: pnpm start sentencia [sessionId] ["<decisión>"]');
  }

  const session = await engine.inspectCase(sessionId);
  let verdict = { round: session.rounds.at(-1)?.number, summary };
  if (summary === undefined) {
    const judge = Symbol("juez");
    const options = session.agents
      .filter((name) => Object.hasOwn(config.agents, name))
      .map((name) => ({ value: name, label: name, color: agentColor(config.agents, name) }));
    const author = await select("¿Quién redacta la sentencia?", [
      { value: judge, label: "La redacto yo" },
      ...options,
    ]);
    if (author === undefined) return;

    if (author === judge) {
      const decision = await askLine("Decisión (Enter para volver):");
      if (!decision) return;
      const reasoning = await askLine("Fundamento (opcional):");
      if (reasoning === undefined) return;
      const dissents = await askLine("Disidencias pendientes (opcional):");
      if (dissents === undefined) return;
      verdict = { round: verdict.round, summary: decision, reasoning, dissents };
    } else {
      console.log(`\nPidiendo una propuesta a ${author}…`);
      verdict = await withAbortOnSigint((signal) =>
        engine.proposeVerdict({ sessionId, agent: author, signal })
      );
    }

    printVerdict(verdict, true);
    const action = await select("¿Guardar esta sentencia en el acta?", [
      { value: "save", label: "Confirmar sentencia" },
      { value: "back", label: "Volver al caso" },
    ]);
    if (action !== "save") return;
  }
  const saved = await engine.recordVerdict({ sessionId, ...verdict });
  printVerdict(saved.verdicts.at(-1));
}

function printVerdict(verdict, preview = false) {
  const title = preview ? "Propuesta de sentencia" : "Sentencia del juez";
  console.log(`\n${divider(`${title} · ronda ${verdict.round}`, 92)}`);
  const lines = formatVerdict(verdict);
  for (const line of renderRichLines((preview ? lines.slice(1) : lines).join("\n\n"))) {
    console.log(`  ${line}`);
  }
}

async function handleHighlight({ args, config, engine, isInteractive }) {
  let [sessionId, round, agent, text, note] = args;
  if (!sessionId && isInteractive) {
    sessionId = await pickSession(engine, "Elige el caso");
    if (!sessionId) return;
  }
  if (sessionId && !text && isInteractive) {
    const session = await engine.inspectCase(sessionId);
    const answers = session.rounds.flatMap((r) =>
      r.entries.filter((e) => !e.error).map((e) => ({
        value: `${r.number}|${e.agent}`,
        label: `Ronda ${r.number} · ${e.agent}`,
        detail: String(e.summary ?? "").replace(/\s+/g, " ").slice(0, 70),
        color: agentColor(config.agents, e.agent),
      }))
    );
    const picked = await select("¿De qué respuesta es el fragmento?", answers);
    if (!picked) return;
    [round, agent] = picked.split("|");
    text = await askLine("Pega el fragmento a destacar (Enter para volver):");
    if (!text) return;
    note = (await askLine("Nota para los agentes (opcional, Enter para omitir):")) || "";
  }
  if (!sessionId || !round || !agent || !text) {
    throw new Error('Uso: pnpm start destacar <sessionId> <ronda> <agente> "<fragmento>" ["nota"]');
  }
  printHighlights(await engine.highlightCase({ sessionId, round, agent, text, note }));
}

function printHighlights(session) {
  const highlights = session.highlights || [];
  console.log(`\n${divider(`Destacados de ${session.id} (${highlights.length})`, 96)}`);
  if (!highlights.length) {
    console.log(colorize("  Sin fragmentos destacados.", 90));
    return;
  }
  for (const h of highlights) {
    console.log(`  ${colorize(`📌 ${h.id}`, "1;96")} ${colorize(`Ronda ${h.round} · ${h.agent}`, 90)}`);
    console.log(`     “${h.text}”`);
    if (h.note) console.log(`     ${colorize("Nota:", "1;90")} ${h.note}`);
  }
  console.log(colorize("  Se enviarán a los agentes en la próxima ronda de debate o cuestionamiento.", 90));
}

async function handleList({ engine }) {
  const cases = await engine.listCases();
  if (!cases.length) {
    console.log(colorize("\nNo hay sesiones guardadas todavía.\n", 90));
    return;
  }
  console.log(`\n${divider(`Sesiones guardadas (${cases.length})`, 96)}\n`);
  for (const item of cases) {
    const statusColor = item.status === "activa" ? 92 : 90;
    const pill = colorize(`[${item.status}]`, statusColor);
    const rounds = colorize(`${item.roundsCount} rondas`, 93);
    console.log(`  ${colorize(item.id, "1;96")} ${pill} ${colorize("·", 90)} ${rounds}`);
    console.log(`    ${item.topic}\n`);
  }
}

async function pickSession(engine, title) {
  const cases = await engine.listCases();
  if (!cases.length) {
    console.log(colorize("\nNo hay sesiones guardadas todavía.\n", 90));
    return undefined;
  }
  return select(
    title,
    cases.map((item) => ({
      value: item.id,
      label: item.topic,
      badge: `${item.roundsCount}r`,
      detail: `${item.id} · ${item.status}`,
      color: item.status === "activa" ? 92 : 96,
    }))
  );
}

function parseAgentNames(names = "") {
  return names.split(",").map((name) => name.trim()).filter(Boolean);
}

function parseImagePaths(raw = "") {
  return raw
    .split(",")
    .map((item) => item.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}

function printSavedSession(session, store, { showTraceHint = false } = {}) {
  console.log(`\n${divider("Sesión guardada", 92)}`);
  console.log(`  ${colorize("ID:", "1;90")}    ${colorize(session.id, "1;96")} ${colorize(`(${session.status})`, 90)}`);
  console.log(`  ${colorize("Acta:", "1;90")}  ${store.getMarkdownPath(session.id)}`);
  if (showTraceHint) {
    console.log(`  ${colorize("Traza:", "1;90")} ${store.getTracePath(session.id)}`);
  }
  console.log();
}

function printRound(round, agents, { roundTrace } = {}) {
  const roundColor = ROUND_COLORS[round.type] || 96;
  const contentWidth = Math.min(82, Math.max(44, (process.stdout.columns || 90) - 8));

  console.log(`\n${divider(`Ronda ${round.number} · ${round.type.toUpperCase()}`, roundColor)}`);
  if (round.userObjection) {
    console.log(`\n  ${colorize("Objeción del juez:", "1;95")}`);
    for (const line of renderRichLines(round.userObjection, { width: contentWidth })) {
      console.log(`    ${line}`);
    }
  }
  for (const entry of round.entries) {
    const color = agentColor(agents, entry.agent);
    const type = agents?.[entry.agent]?.type;
    const badge = type ? `${colorize(`[${type}]`, color)} ` : "";
    const name = colorize(entry.agent, `1;${color}`);
    const role = entry.role ? colorize(` · ${entry.role}`, 90) : "";
    const duration = entry.durationMs ? colorize(` · ${(entry.durationMs / 1000).toFixed(1)}s`, 90) : "";
    const bar = colorize("│", color);
    const traceInfo = roundTrace?.agents?.[entry.agent];

    console.log(`\n  ${colorize("╭─", color)} ${badge}${name}${role}${duration}`);
    if (traceInfo?.steps?.length) {
      const label = traceInfo.truncated ? "DELIBERACIÓN (truncada)" : "DELIBERACIÓN";
      console.log(`  ${bar} ${colorize(label, "1;90")}`);
      for (const step of traceInfo.steps) {
        const icon = step.kind === "tool" ? colorize("🔧", 93) : colorize("💭", 90);
        const lines = renderRichLines(step.text, { width: Math.max(36, contentWidth - 4) });
        lines.forEach((line, idx) => {
          const text = step.kind === "tool" ? colorize(line, 93) : colorize(line, 90);
          console.log(`  ${bar}   ${idx === 0 ? `${icon} ` : "   "}${text}`);
        });
      }
      console.log(`  ${bar}`);
    }
    if (entry.error) {
      console.log(`  ${colorize("│", 91)} ${colorize("Error:", "1;91")}`);
      for (const line of renderRichLines(entry.error, { width: contentWidth })) {
        console.log(`  ${colorize("│", 91)}   ${line}`);
      }
    } else {
      const printSection = (title, titleStyle, text) => {
        console.log(`  ${bar} ${colorize(title, titleStyle)}`);
        for (const line of renderRichLines(text, { width: contentWidth })) {
          console.log(`  ${bar}   ${line}`);
        }
      };

      printSection("RESUMEN", `1;${TRIBUNAL_GOLD}`, entry.summary ?? "");
      console.log(`  ${bar}`);
      printSection("DISIDENCIAS", "1;93", entry.dissents ?? "");
      console.log(`  ${bar}`);
      printSection("ARGUMENTOS", "1;96", entry.reasoning ?? "");
    }
    console.log(`  ${colorize("╰" + "─".repeat(Math.min(48, contentWidth)), color)}`);
  }
}

function printHelp() {
  console.log(`
${banner("⚖️  Tribunal Agents", "CLI modular multi-agente")}

${colorize("Modo sencillo (menú interactivo):", "1;96")}
  pnpm start

${colorize("Comandos directos:", "1;93")}
  pnpm start abrir         ${colorize("(asistente interactivo)", 90)}
  pnpm start abrir "<tema>" "[contexto]" "[agente1,agente2]" [rondas] [rutaCodigo] [timeoutSeg]
  pnpm start listar        ${colorize("(sesiones guardadas)", 90)}
  pnpm start ver [id]      ${colorize("(inspecciona sin gastar tokens)", 90)}
  pnpm start traza [id]    ${colorize("(lee la traza de pensamiento guardada aparte)", 90)}
  pnpm start cuestionar [id] "<objeción>" "[agentes]"
  pnpm start debatir [id]  ${colorize("(lanza una ronda de réplica entre agentes)", 90)}
  pnpm start destacar [id] [ronda] [agente] "[fragmento]" "[nota]"  ${colorize("(fija un fragmento para las próximas rondas)", 90)}
  pnpm start quitar-destacado <id> <idDestacado>
  pnpm start sentencia [id] ["<decisión>"]         (dicta o confirma una sentencia y cierra el caso)
  pnpm start reabrir [id]  ${colorize("(reabre un caso cerrado tras la sentencia)", 90)}
  pnpm start agentes       ${colorize("(lista perfiles con sus colores, modelos y timeout)", 90)}
  pnpm start configurar    ${colorize("(añadir perfil, cambiar modelo, predeterminados, timeout o modo en vivo)", 90)}
  pnpm start mcp [instalar|desinstalar|mostrar] [claude,codex,agy|todos] [--local|--npx]
                           ${colorize("(registra o consulta el servidor MCP para Claude, Codex y Antigravity)", 90)}

${colorize("Opciones:", "1;93")}
  --vivo / --sin-vivo      ${colorize("(activa o desactiva la deliberación en vivo para esa ejecución)", 90)}
`);
}

main().catch((error) => {
  console.error(`\n${colorize("Error:", "1;91")} ${error.message}`);
  process.exit(1);
});
