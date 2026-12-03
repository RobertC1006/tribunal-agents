import { readdir } from "node:fs/promises";
import path from "node:path";
import { createInterface, emitKeypressEvents } from "node:readline";

const PROVIDER_COLORS = {
  claude: 95,
  codex: 92,
  agy: 96,
  opencode: 94,
  ollama: 93,
  mock: 90,
};

const FALLBACK_COLORS = [36, 33, 35, 32, 94, 91];

export function colorize(text, code, output = process.stdout) {
  return code && output.isTTY && !process.env.NO_COLOR ? `\x1b[${code}m${text}\x1b[0m` : text;
}

export function agentColor(agents, name) {
  const type = agents?.[name]?.type;
  if (type && Object.hasOwn(PROVIDER_COLORS, type)) {
    return PROVIDER_COLORS[type];
  }
  const index = Math.max(0, Object.keys(agents || {}).indexOf(name));
  return FALLBACK_COLORS[index % FALLBACK_COLORS.length];
}

export function agentOptions(agents, defaultAgents = []) {
  return Object.entries(agents).map(([value, agent]) => ({
    value,
    label: value,
    badge: agent.type || "agente",
    detail: agent.model || (agent.type === "mock" ? "simulador" : "modelo predeterminado"),
    color: agentColor(agents, value),
    isDefault: defaultAgents.includes(value),
  }));
}

export const TRIBUNAL_GOLD = "38;5;214";
export const TRIBUNAL_GOLD_BOLD = "1;38;5;214";

export function banner(title, subtitle = "", output = process.stdout) {
  const width = Math.min(76, Math.max(40, (output.columns || 80) - 2));
  const inner = width - 2;
  const pad = (text) => ` ${text}`.slice(0, inner).padEnd(inner);
  const top = `╔${"═".repeat(inner)}╗`;
  const bottom = `╚${"═".repeat(inner)}╝`;
  const border = colorize("║", TRIBUNAL_GOLD, output);
  const lines = [
    colorize(top, TRIBUNAL_GOLD, output),
    `${border}${colorize(pad(title), TRIBUNAL_GOLD_BOLD, output)}${border}`,
  ];
  if (subtitle) {
    lines.push(
      `${border}${colorize(pad(subtitle), 97, output)}${border}`
    );
  }
  lines.push(colorize(bottom, TRIBUNAL_GOLD, output));
  return lines.join("\n");
}

export function divider(label = "", color = TRIBUNAL_GOLD, output = process.stdout) {
  const width = Math.min(76, Math.max(32, (output.columns || 80) - 2));
  if (!label) return colorize("═".repeat(width), TRIBUNAL_GOLD, output);
  const prefix = `══ ${label} `;
  const rest = Math.max(4, width - prefix.length);
  return `${colorize("══", TRIBUNAL_GOLD, output)} ${colorize(label, `1;${color}`, output)} ${colorize("═".repeat(rest), 90, output)}`;
}

const SPINNER_FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];

const ANSI_RE = /\x1b\[[0-9;]*m/g;

function visibleLength(text) {
  return text.replace(ANSI_RE, "").length;
}

function colorizeWords(text, code, output) {
  return text
    .split(/(\s+)/)
    .map((part) => (part.trim() ? colorize(part, code, output) : part))
    .join("");
}

function formatInlineMarkdown(text, output = process.stdout) {
  let result = text.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_m, label) =>
    colorizeWords(label, "4;96", output)
  );
  result = result.replace(/`([^`]+)`/g, (_m, code) => colorizeWords(code, 96, output));
  result = result.replace(/\*\*([^*]+)\*\*/g, (_m, bold) => colorizeWords(bold, "1;97", output));
  result = result.replace(/__([^_]+)__/g, (_m, bold) => colorizeWords(bold, "1;97", output));
  return result;
}

function wrapStyledText(text, width) {
  const maxWidth = Math.max(20, width);
  const words = text.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return [""];

  const lines = [];
  let current = words[0];
  let currentLen = visibleLength(current);

  for (let i = 1; i < words.length; i += 1) {
    const word = words[i];
    const wordLen = visibleLength(word);
    if (currentLen + 1 + wordLen <= maxWidth) {
      current += ` ${word}`;
      currentLen += 1 + wordLen;
    } else {
      lines.push(current);
      current = word;
      currentLen = wordLen;
    }
  }
  lines.push(current);
  return lines;
}

export function renderRichLines(text, { width = 76, output = process.stdout } = {}) {
  const normalized = String(text || "").replace(/\r\n/g, "\n").trim();
  if (!normalized) return [];

  const result = [];
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.trimEnd();
    if (!line.trim()) {
      if (result.length && result[result.length - 1] !== "") result.push("");
      continue;
    }

    const headingMatch = line.match(/^\s*#{1,6}\s+(.*)$/);
    if (headingMatch) {
      const styled = formatInlineMarkdown(headingMatch[1], output);
      for (const wrapped of wrapStyledText(styled, width)) {
        result.push(colorize(wrapped, `1;${TRIBUNAL_GOLD}`, output));
      }
      continue;
    }

    const bulletMatch = line.match(/^(\s*)[-*+]\s+(.*)$/);
    if (bulletMatch) {
      const indent = " ".repeat(Math.min(4, bulletMatch[1].length));
      const styled = formatInlineMarkdown(bulletMatch[2], output);
      const wrapped = wrapStyledText(styled, Math.max(20, width - indent.length - 2));
      wrapped.forEach((chunk, idx) => {
        const prefix = idx === 0 ? `${indent}${colorize("•", TRIBUNAL_GOLD, output)} ` : `${indent}  `;
        result.push(`${prefix}${chunk}`);
      });
      continue;
    }

    const numMatch = line.match(/^(\s*)(\d+[.)])\s+(.*)$/);
    if (numMatch) {
      const indent = " ".repeat(Math.min(4, numMatch[1].length));
      const marker = `${numMatch[2]} `;
      const styled = formatInlineMarkdown(numMatch[3], output);
      const wrapped = wrapStyledText(styled, Math.max(20, width - indent.length - marker.length));
      wrapped.forEach((chunk, idx) => {
        const prefix = idx === 0
          ? `${indent}${colorize(numMatch[2], `1;${TRIBUNAL_GOLD}`, output)} `
          : `${indent}${" ".repeat(marker.length)}`;
        result.push(`${prefix}${chunk}`);
      });
      continue;
    }

    const styled = formatInlineMarkdown(line, output);
    for (const wrapped of wrapStyledText(styled, width)) {
      result.push(wrapped);
    }
  }

  return result;
}

function summarizeLiveSnippet(text, maxLen) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxLen) return clean;
  return `…${clean.slice(-(maxLen - 1))}`;
}

function wrapPlainLines(text, maxWidth) {
  const width = Math.max(16, maxWidth);
  const out = [];
  const rawLines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  for (const rawLine of rawLines) {
    const trimmed = rawLine.replace(/\s+/g, " ").trim();
    if (!trimmed) continue;
    let remaining = trimmed;
    while (remaining.length > width) {
      let cut = remaining.lastIndexOf(" ", width);
      if (cut < Math.floor(width * 0.4)) cut = width;
      out.push(remaining.slice(0, cut).trimEnd());
      remaining = remaining.slice(cut).trimStart();
    }
    if (remaining) out.push(remaining);
  }
  return out;
}

function computeScrollbar(totalLines, visibleLines, scrollOffset) {
  if (totalLines <= visibleLines) {
    return Array.from({ length: visibleLines }, () => false);
  }
  const thumbSize = Math.max(1, Math.round((visibleLines / totalLines) * visibleLines));
  const maxOffset = Math.max(1, totalLines - visibleLines);
  const ratio = Math.min(1, Math.max(0, scrollOffset / maxOffset));
  const thumbStart = Math.round(ratio * (visibleLines - thumbSize));
  return Array.from({ length: visibleLines }, (_v, idx) => idx >= thumbStart && idx < thumbStart + thumbSize);
}

function padRightExact(text, width) {
  const clean = String(text || "");
  if (clean.length >= width) return clean.slice(0, width);
  return clean + " ".repeat(width - clean.length);
}

function buildScrollableEntries(info, innerWidth) {
  const entries = [];
  for (const tool of info.tools) {
    wrapPlainLines(tool, innerWidth - 2).forEach((line, idx) => {
      entries.push({ text: `${idx === 0 ? "› " : "  "}${line}`, code: 93 });
    });
  }
  if (info.thinkingBuf.trim()) {
    const blocks = info.thinkingBuf.replace(/\r\n/g, "\n").split("\n");
    for (const block of blocks) {
      if (!block.trim()) continue;
      wrapPlainLines(block, innerWidth - 2).forEach((line, idx) => {
        entries.push({ text: `${idx === 0 ? "· " : "  "}${line}`, code: 37 });
      });
    }
  }
  if (!entries.length) {
    const msg = info.statusText
      ? info.statusText
      : info.status === "running"
        ? "Esperando deliberación del modelo..."
        : info.ok
          ? "Respuesta lista (sin deliberación registrada)."
          : "Falló en esta ronda.";
    entries.push({ text: `· ${summarizeLiveSnippet(msg, innerWidth - 2)}`, code: 90 });
  }
  return entries;
}

export function createRoundProgress(
  agentsConfig,
  output = process.stdout,
  {
    liveThinking = false,
    input = process.stdin,
    interactive = Boolean(liveThinking && input?.isTTY && output?.isTTY),
    onAbort,
  } = {},
) {
  const isTTY = Boolean(output?.isTTY);
  let timer = null;
  let frame = 0;
  let roundMeta = null;
  let renderedLines = 0;
  let cursorHidden = false;
  let interactiveActive = false;
  let wasRaw = false;
  let focusedIndex = 0;
  let roundCompleted = false;
  let waitResolve = null;
  const states = new Map();

  function hideCursor() {
    if (isTTY && !cursorHidden) {
      output.write("\x1b[?25l");
      cursorHidden = true;
    }
  }

  function showCursor() {
    if (isTTY && cursorHidden) {
      output.write("\x1b[?25h");
      cursorHidden = false;
    }
  }

  function clearRendered() {
    if (!isTTY || renderedLines === 0) return;
    if (renderedLines > 1) {
      output.write(`\x1b[${renderedLines - 1}A`);
    }
    output.write("\r\x1b[J");
    renderedLines = 0;
  }

  function getLayout() {
    const agentCount = Math.max(1, states.size);
    const width = Math.max(36, (output.columns || 88) - 2);
    const boxWidth = Math.min(92, width);
    const innerWidth = Math.max(20, boxWidth - 5);
    const rows = output.rows || 30;
    const availableBody = Math.max(agentCount * 2, rows - 4 - agentCount * 2);
    const maxBodyLines = Math.max(2, Math.min(8, Math.floor(availableBody / agentCount)));
    return { boxWidth, innerWidth, maxBodyLines };
  }

  function getAgentNames() {
    return [...states.keys()];
  }

  function scrollFocused(delta) {
    const names = getAgentNames();
    if (!names.length) return;
    focusedIndex = Math.max(0, Math.min(names.length - 1, focusedIndex));
    const info = states.get(names[focusedIndex]);
    if (!info) return;
    const { innerWidth, maxBodyLines } = getLayout();
    const total = buildScrollableEntries(info, innerWidth).length;
    const maxOffset = Math.max(0, total - maxBodyLines);
    const current = info.autoFollow ? maxOffset : Math.min(info.scrollOffset, maxOffset);
    const next = Math.max(0, Math.min(maxOffset, current + delta));
    info.scrollOffset = next;
    info.autoFollow = next >= maxOffset;
    render();
  }

  function onRawData(chunk) {
    const str = String(chunk);
    const sgrRe = /\x1b\[<(\d+);(\d+);(\d+)([Mm])/g;
    let match;
    let handled = false;
    while ((match = sgrRe.exec(str)) !== null) {
      const btn = Number(match[1]);
      if (btn === 64) {
        scrollFocused(-2);
        handled = true;
      } else if (btn === 65) {
        scrollFocused(2);
        handled = true;
      }
    }
    if (handled) return;
  }

  function onKeypress(str, key) {
    if (!interactiveActive) return;
    const names = getAgentNames();
    const { maxBodyLines } = getLayout();

    if (key?.ctrl && key.name === "c") {
      if (roundCompleted && waitResolve) {
        const resolve = waitResolve;
        waitResolve = null;
        resolve();
        return;
      }
      onAbort?.();
      return;
    }

    if (
      roundCompleted &&
      (key?.name === "return" ||
        key?.name === "enter" ||
        key?.name === "escape" ||
        str === "\r" ||
        str === "\n" ||
        str === "q" ||
        str === "Q")
    ) {
      if (waitResolve) {
        const resolve = waitResolve;
        waitResolve = null;
        resolve();
      }
      return;
    }

    if (!names.length) return;
    if (key?.name === "tab" || key?.name === "right") {
      focusedIndex = key.shift
        ? (focusedIndex - 1 + names.length) % names.length
        : (focusedIndex + 1) % names.length;
      render();
    } else if (key?.name === "left") {
      focusedIndex = (focusedIndex - 1 + names.length) % names.length;
      render();
    } else if (str && /^[1-9]$/.test(str)) {
      const idx = Number(str) - 1;
      if (idx < names.length) {
        focusedIndex = idx;
        render();
      }
    } else if (key?.name === "up" || str === "k") {
      scrollFocused(-1);
    } else if (key?.name === "down" || str === "j") {
      scrollFocused(1);
    } else if (key?.name === "pageup") {
      scrollFocused(-maxBodyLines);
    } else if (key?.name === "pagedown") {
      scrollFocused(maxBodyLines);
    } else if (key?.name === "home") {
      scrollFocused(-1e6);
    } else if (key?.name === "end") {
      scrollFocused(1e6);
    }
  }

  function enableInteractive() {
    if (!interactive || interactiveActive || !input) return;
    wasRaw = Boolean(input.isRaw);
    emitKeypressEvents(input);
    if (typeof input.setRawMode === "function") {
      input.setRawMode(true);
    }
    input.on("keypress", onKeypress);
    input.on("data", onRawData);
    input.resume?.();
    if (isTTY) {
      output.write("\x1b[?1000h\x1b[?1006h");
    }
    interactiveActive = true;
  }

  function disableInteractive() {
    if (!interactiveActive) return;
    interactiveActive = false;
    if (isTTY) {
      output.write("\x1b[?1006l\x1b[?1000l");
    }
    input?.off("keypress", onKeypress);
    input?.off("data", onRawData);
    if (typeof input?.setRawMode === "function") {
      input.setRawMode(wasRaw);
    }
    input?.pause?.();
  }

  function printNonTtyBlock(agent, kind, text) {
    if (isTTY) return;
    const clean = String(text || "").trim();
    if (!clean) return;
    const icon = kind === "tool" ? "🔧" : "💭";
    const width = Math.min(82, Math.max(40, (output.columns || 88) - 10));
    const lines = renderRichLines(clean, { width, output });
    output.write(`  ${agent} ${icon}\n`);
    for (const line of lines) {
      output.write(`  │ ${line}\n`);
    }
  }

  function buildAgentPanelLines(name, info, idx, boxWidth, innerWidth, maxBodyLines) {
    const color = agentColor(agentsConfig, name);
    const focused = interactive && idx === focusedIndex;
    const borderColor = focused ? `1;${color}` : color;
    const type = agentsConfig?.[name]?.type;
    const badge = type ? `[${type}] ` : "";
    const entries = buildScrollableEntries(info, innerWidth);
    const total = entries.length;
    const maxOffset = Math.max(0, total - maxBodyLines);
    const offset = info.autoFollow ? maxOffset : Math.min(info.scrollOffset, maxOffset);
    info.scrollOffset = offset;

    let statusPlain;
    if (info.status === "running") {
      const sec = `${Math.floor((Date.now() - info.startedAt) / 1000)}s`;
      const phase =
        info.lastKind === "status" && info.statusText
          ? ` · ${info.statusText}`
          : info.lastKind === "tool"
            ? " · inspeccionando"
            : info.lastKind === "delta"
              ? " · redactando veredicto"
              : info.thinkingBuf
                ? " · deliberando"
                : " · esperando";
      statusPlain = `${sec}${phase}`;
    } else if (info.ok) {
      statusPlain = `✓ ${(info.durationMs / 1000).toFixed(1)}s`;
    } else {
      statusPlain = "✗ error";
    }

    const posTag = total > maxBodyLines ? ` (${offset + 1}-${Math.min(total, offset + maxBodyLines)}/${total})` : "";
    const focusMark = focused ? "▸ " : "";
    const titleRaw = ` ${focusMark}${badge}${name} · ${statusPlain}${posTag} `;
    const maxTitle = Math.max(8, boxWidth - 4);
    const titleFitted = titleRaw.length > maxTitle ? `${titleRaw.slice(0, maxTitle - 1)}… ` : titleRaw;
    const fillCount = Math.max(1, boxWidth - 2 - titleFitted.length);
    const topLine =
      `${colorize("╭─", borderColor, output)}` +
      `${colorize(titleFitted, focused ? `1;${color}` : color, output)}` +
      `${colorize(`${"─".repeat(fillCount - 1)}╮`, borderColor, output)}`;

    const visibleSlice = entries.slice(offset, offset + maxBodyLines);
    while (visibleSlice.length < maxBodyLines) {
      visibleSlice.push({ text: "", code: 90 });
    }
    const barMap = computeScrollbar(total, maxBodyLines, offset);
    const leftBar = colorize("│", borderColor, output);

    const bodyLines = visibleSlice.map((entry, rowIdx) => {
      const padded = padRightExact(entry.text, innerWidth);
      const content = entry.text ? colorize(padded, entry.code, output) : padded;
      const scrollChar = barMap[rowIdx]
        ? colorize("┃", focused ? `1;${color}` : TRIBUNAL_GOLD, output)
        : colorize("│", 90, output);
      return `${leftBar} ${content} ${scrollChar}${colorize("│", borderColor, output)}`;
    });

    const bottomLine = colorize(`╰${"─".repeat(Math.max(10, boxWidth - 2))}╯`, borderColor, output);
    return [topLine, ...bodyLines, bottomLine];
  }

  function render() {
    if (!isTTY || !roundMeta) return;
    clearRendered();
    const spin = roundCompleted
      ? colorize("✓", "1;92", output)
      : colorize(SPINNER_FRAMES[frame % SPINNER_FRAMES.length], TRIBUNAL_GOLD_BOLD, output);
    frame += 1;
    const header = colorize(`Ronda ${roundMeta.roundNumber} · ${roundMeta.roundType.toUpperCase()}`, 1, output);
    const width = Math.max(28, (output.columns || 80) - 2);

    if (!liveThinking) {
      const items = [];
      for (const [name, info] of states.entries()) {
        const color = agentColor(agentsConfig, name);
        if (info.status === "running") {
          const sec = Math.floor((Date.now() - info.startedAt) / 1000);
          items.push(`${colorize(name, color)} ${colorize(`${sec}s`, 90, output)}`);
        } else if (info.ok) {
          const sec = (info.durationMs / 1000).toFixed(1);
          items.push(`${colorize(name, color)} ${colorize(`✓ ${sec}s`, 92, output)}`);
        } else {
          items.push(`${colorize(name, color)} ${colorize("✗", 91, output)}`);
        }
      }
      const line = `${spin} ${header}  ${items.join("  ")}`;
      output.write(`${line.slice(0, width + 80)}`);
      renderedLines = 1;
      return;
    }

    const { boxWidth, innerWidth, maxBodyLines } = getLayout();
    const lines = [`${spin} ${header} ${colorize("· deliberación en vivo", 90, output)}`];
    let idx = 0;
    for (const [name, info] of states.entries()) {
      lines.push(...buildAgentPanelLines(name, info, idx, boxWidth, innerWidth, maxBodyLines));
      idx += 1;
    }
    const footerHint = roundCompleted
      ? colorize("✓ Ronda completada · Tab/←→ agente · ↑↓/Rueda revisar · Pulsa [Enter] para ver los veredictos", "1;92", output)
      : colorize(
          interactive ? "Tab/←→ agente · ↑↓/Rueda scroll · Ctrl+C cancelar" : "Deliberación en curso...",
          90,
          output,
        );
    lines.push(footerHint);
    output.write(lines.join("\n"));
    renderedLines = lines.length;
  }

  function createAgentState() {
    return {
      status: "running",
      startedAt: Date.now(),
      lastKind: "",
      statusText: "",
      tools: [],
      thinkingBuf: "",
      incrementalBuf: "",
      deltaBuf: "",
      scrollOffset: 0,
      autoFollow: true,
    };
  }

  function start({ agent, roundNumber, roundType }) {
    if (!roundMeta || roundMeta.roundNumber !== roundNumber) {
      clearRendered();
      roundMeta = { roundNumber, roundType };
      roundCompleted = false;
      focusedIndex = 0;
      states.clear();
    }
    states.set(agent, createAgentState());
    if (isTTY && !timer) {
      hideCursor();
      enableInteractive();
      render();
      timer = setInterval(render, 140);
    }
  }

  function event({ agent, kind, text, incremental }) {
    if (!liveThinking || typeof text !== "string" || !text) return;
    if (kind !== "thinking" && kind !== "tool" && kind !== "status" && kind !== "delta") return;
    const info = states.get(agent) || createAgentState();
    states.set(agent, info);

    if (kind === "thinking" && incremental) {
      info.incrementalBuf = `${info.incrementalBuf}${text}`;
      info.thinkingBuf = `${info.thinkingBuf}${text}`.slice(-50000);
      info.lastKind = "thinking";
    } else if (kind === "thinking") {
      if (info.incrementalBuf.trim()) {
        printNonTtyBlock(agent, "thinking", info.incrementalBuf);
        info.incrementalBuf = "";
      }
      info.thinkingBuf = info.thinkingBuf ? `${info.thinkingBuf}\n${text}`.slice(-50000) : text.slice(-50000);
      info.lastKind = "thinking";
      printNonTtyBlock(agent, "thinking", text);
    } else if (kind === "tool") {
      if (info.incrementalBuf.trim()) {
        printNonTtyBlock(agent, "thinking", info.incrementalBuf);
        info.incrementalBuf = "";
      }
      info.tools.push(text);
      info.lastKind = "tool";
      printNonTtyBlock(agent, "tool", text);
    } else if (kind === "status") {
      info.statusText = text;
      info.lastKind = "status";
    } else if (kind === "delta") {
      if (info.incrementalBuf.trim()) {
        printNonTtyBlock(agent, "thinking", info.incrementalBuf);
        info.incrementalBuf = "";
      }
      info.lastKind = "delta";
    }

    if (isTTY) render();
  }

  function done({ agent, ok, durationMs }) {
    const prev = states.get(agent) || createAgentState();
    if (liveThinking && prev.incrementalBuf.trim()) {
      printNonTtyBlock(agent, "thinking", prev.incrementalBuf);
      prev.incrementalBuf = "";
    }
    states.set(agent, {
      ...prev,
      status: "done",
      ok,
      durationMs,
    });
    if (isTTY) render();
  }

  async function finishRound({ keepVisible = true } = {}) {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    roundCompleted = true;
    if (isTTY && liveThinking && roundMeta) {
      render();
      if (interactive && interactiveActive) {
        await new Promise((resolve) => {
          waitResolve = resolve;
        });
      }
      disableInteractive();
      if (keepVisible) {
        output.write("\n");
        renderedLines = 0;
      } else {
        clearRendered();
      }
      showCursor();
      roundMeta = null;
      states.clear();
      return;
    }
    stop();
  }

  function stop() {
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (waitResolve) {
      const resolve = waitResolve;
      waitResolve = null;
      resolve();
    }
    disableInteractive();
    if (liveThinking && !isTTY) {
      for (const [agent, info] of states.entries()) {
        if (info.incrementalBuf.trim()) {
          printNonTtyBlock(agent, "thinking", info.incrementalBuf);
          info.incrementalBuf = "";
        }
      }
    }
    clearRendered();
    showCursor();
    roundMeta = null;
    roundCompleted = false;
    states.clear();
  }

  return { start, event, done, finishRound, stop };
}

export async function browseTraceInteractive(
  sessionId,
  trace,
  agentsConfig,
  { input = process.stdin, output = process.stdout } = {},
) {
  for (const round of trace.rounds || []) {
    const progress = createRoundProgress(agentsConfig, output, {
      liveThinking: true,
      input,
      interactive: Boolean(input?.isTTY && output?.isTTY),
    });
    const entries = Object.entries(round.agents || {});
    if (!entries.length) continue;
    for (const [agentName, info] of entries) {
      progress.start({ agent: agentName, roundNumber: round.number, roundType: round.type || "ronda" });
      for (const step of info.steps || []) {
        progress.event({ agent: agentName, kind: step.kind, text: step.text });
      }
      progress.done({ agent: agentName, ok: true, durationMs: 0 });
    }
    await progress.finishRound({ keepVisible: true });
  }
}

export function askLine(label, input = process.stdin, output = process.stdout, {
  initial = "", interruptible = false,
} = {}) {
  return new Promise((resolve) => {
    const reader = createInterface({ input, output, ...(interruptible ? { terminal: true } : {}) });
    const interrupt = (action) => {
      if (interruptible) {
        resolve({ action, value: reader.line.trim() });
        output.write("\n");
      }
      reader.close();
    };
    const keypress = (_text, key) => {
      if (key?.name === "escape") interrupt("back");
    };
    if (interruptible) {
      output.write("Esc Volver · Ctrl+C Opciones\n");
      input.on("keypress", keypress);
    }
    reader.once("close", () => {
      input.off("keypress", keypress);
      resolve(interruptible && !input.readableEnded
        ? { action: "cancel", value: reader.line.trim() }
        : undefined);
    });
    reader.once("SIGINT", () => interrupt("cancel"));
    reader.question(`${colorize("›", 96, output)} ${colorize(label, 1, output)} `, (answer) => {
      resolve(answer.trim());
      reader.close();
    });
    if (initial) reader.write(initial);
  });
}

export async function askWorkspace({
  cwd = process.cwd(), input = process.stdin, output = process.stdout, initial = "", interruptible = false,
} = {}) {
  const io = { input, output, interruptible };
  const choice = await select("Carpeta del proyecto", [
    ...(initial ? [{ value: "keep", label: "Conservar ruta actual", detail: initial }] : []),
    { value: "omit", label: "Continuar sin carpeta" },
    { value: "browse", label: "Explorar carpetas" },
    { value: "paste", label: "Pegar o escribir la ruta" },
  ], io);
  if (choice === "keep") return initial;
  if (choice === "omit") return "";
  if (choice === "paste") {
    return askLine("Ruta del código a inspeccionar (Enter para omitir):", input, output, { initial, interruptible });
  }
  if (choice !== "browse") return choice;

  let current = cwd;
  const display = (name) => name.replace(/[\u0000-\u001f\u007f-\u009f]/g, "�");
  while (true) {
    const parent = path.dirname(current);
    const entries = await readdir(current, { withFileTypes: true }).catch(() => {
      output.write(`No se pudo listar la carpeta ${display(current)}.\n`);
      return [];
    });
    const directories = entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    const next = await select(`Carpeta actual · ${display(current)}`, [
      { value: current, label: "Usar esta carpeta" },
      ...(parent === current ? [] : [{ value: parent, label: "Subir a la carpeta superior" }]),
      ...directories.map((name) => ({ value: path.join(current, name), label: display(name) })),
    ], io);
    if (typeof next !== "string" || next === current) return next;
    current = next;
  }
}

export function select(title, options, {
  selected = [], multiple = false, input = process.stdin, output = process.stdout, interruptible = false,
} = {}) {
  if (!options.length) return Promise.resolve(undefined);
  return new Promise((resolve) => {
    const marked = new Set(selected);
    let cursor = Math.max(0, options.findIndex(({ value }) => marked.has(value)));
    const pageSize = Math.min(options.length, Math.max(1, Math.min(10, (output.rows || 24) - 5)));
    let first = 0;
    let drawn = false;

    function erase() {
      output.cursorTo(0);
      if (drawn) output.moveCursor(0, -(pageSize + 3));
      output.clearScreenDown();
    }

    function draw() {
      first = Math.min(Math.max(first, cursor - pageSize + 1), cursor);
      erase();
      const width = Math.max(1, (output.columns || 80) - 1);
      const pageInfo =
        options.length > pageSize
          ? ` (${first + 1}-${Math.min(first + pageSize, options.length)} de ${options.length})`
          : "";
      const header = `${title}${pageInfo}`.slice(0, width);
      output.write(`${colorize(header, "1;96", output)}\n`);
      output.write(`${colorize("─".repeat(Math.min(width, 64)), 90, output)}\n`);

      for (const [offset, option] of options.slice(first, first + pageSize).entries()) {
        const active = first + offset === cursor;
        const checked = marked.has(option.value);
        const pointer = active ? "❯ " : "  ";
        const check = multiple ? (checked ? "[✓] " : "[ ] ") : "";
        const badgeText = option.badge ? `[${option.badge}] ` : "";
        const usedPrefix = pointer.length + check.length + badgeText.length;
        const label = option.label.slice(0, Math.max(0, width - usedPrefix));
        const tags = [
          !multiple && checked ? "● actual" : "",
          option.isDefault ? "★" : "",
          option.detail,
        ].filter(Boolean);
        const remaining = Math.max(0, width - usedPrefix - label.length);
        const detail = tags.length ? ` · ${tags.join(" · ")}`.slice(0, remaining) : "";

        const row = active
          ? colorize(`${pointer}${check}${badgeText}${label}${detail}`.padEnd(width), "1;30;106", output)
          : `${pointer}${colorize(check, checked ? "1;92" : 90, output)}${colorize(badgeText, option.color || 90, output)}${colorize(label, option.color ? `1;${option.color}` : 1, output)}${colorize(detail, 90, output)}`;
        output.write(`${row.trimEnd()}\n`);
      }

      const pageKeys = options.length > pageSize ? " · RePág/AvPág" : "";
      const keys = multiple
        ? `↑↓ Mover · Espacio Marcar · Enter Aceptar${pageKeys} · Esc Volver`
        : `↑↓ Mover · Enter Elegir${pageKeys} · Esc Volver`;
      const help = interruptible ? `${keys} · Ctrl+C Opciones` : keys;
      output.write(`${colorize(help.slice(0, width), 90, output)}\n`);
      drawn = true;
    }

    function finish(value) {
      input.off("keypress", keypress);
      input.off("end", cancel);
      input.setRawMode(wasRaw);
      input.pause();
      erase();
      resolve(value);
    }

    function cancel() {
      finish(undefined);
    }

    function interrupt(action) {
      const value = multiple ? options.filter((option) => marked.has(option.value)).map((option) => option.value) : undefined;
      finish(interruptible ? { action, value } : undefined);
    }

    function keypress(_text, key) {
      switch (key?.name) {
        case "escape": return interrupt("back");
        case "c": if (key.ctrl) return interrupt("cancel"); break;
        case "up": cursor = (cursor - 1 + options.length) % options.length; break;
        case "down": cursor = (cursor + 1) % options.length; break;
        case "pageup": cursor = Math.max(0, cursor - pageSize); break;
        case "pagedown": cursor = Math.min(options.length - 1, cursor + pageSize); break;
        case "space": {
          if (!multiple) return;
          const { value } = options[cursor];
          if (marked.has(value)) marked.delete(value);
          else marked.add(value);
          break;
        }
        case "return":
          if (!multiple) return finish(options[cursor].value);
          if (marked.size) return finish(options.filter(({ value }) => marked.has(value)).map(({ value }) => value));
          return;
        default: return;
      }
      draw();
    }

    const wasRaw = Boolean(input.isRaw);
    emitKeypressEvents(input);
    input.setRawMode(true);
    input.on("keypress", keypress);
    input.once("end", cancel);
    input.resume();
    draw();
  });
}
