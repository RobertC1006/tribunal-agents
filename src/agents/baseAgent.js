import { spawn } from "node:child_process";

const SECTION_COLON_RE =
  /^\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+))*(?:\*\*|__)?\s*(DELIBERACION|DELIBERACIÓN|DELIBERATION|RESUMEN|DISIDENCIAS|RAZONAMIENTO|SUMMARY|DISSENTS|REASONING)\s*(?:(?:\*\*|__)?\s*:\s*(?:\*\*|__)?)\s*(.*)$/i;

const SECTION_HEADING_RE =
  /^\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+))*(?:\*\*|__)?\s*(DELIBERACION|DELIBERACIÓN|DELIBERATION|RESUMEN|DISIDENCIAS|RAZONAMIENTO|SUMMARY|DISSENTS|REASONING)\s*(?:\*\*|__)?\s*$/i;

const SECTION_ALIASES = {
  deliberacion: "deliberation",
  "deliberación": "deliberation",
  deliberation: "deliberation",
  resumen: "summary",
  summary: "summary",
  disidencias: "dissents",
  dissents: "dissents",
  razonamiento: "reasoning",
  reasoning: "reasoning",
};

export function parseAgentOutput(rawText) {
  const text = String(rawText || "").replace(/\r\n/g, "\n").trim();
  const sections = { deliberation: [], summary: [], dissents: [], reasoning: [] };
  let current = null;

  for (const line of text.split("\n")) {
    const colonMatch = line.match(SECTION_COLON_RE);
    if (colonMatch) {
      current = SECTION_ALIASES[colonMatch[1].toLowerCase()];
      if (colonMatch[2].trim()) {
        sections[current].push(colonMatch[2].trim());
      }
      continue;
    }

    const headingMatch = line.match(SECTION_HEADING_RE);
    if (headingMatch) {
      current = SECTION_ALIASES[headingMatch[1].toLowerCase()];
      continue;
    }

    if (current) {
      sections[current].push(line);
    }
  }

  const deliberation = sections.deliberation.join("\n").trim();

  const summary =
    sections.summary.join("\n").trim() ||
    text.split("\n").slice(0, 2).join(" ").slice(0, 260);

  const dissents =
    sections.dissents.join("\n").trim() ||
    "Sin disidencias explícitas registradas.";

  const reasoning = sections.reasoning.join("\n").trim() || text;

  return {
    ...(deliberation ? { deliberation } : {}),
    summary,
    dissents,
    reasoning,
    raw: text,
  };
}

export function assertReadOnlyExtraArgs(agentName, extraArgs, { modeFlags, safeValue, forbidden = [] }) {
  extraArgs.forEach((arg, index) => {
    const [flag, inlineValue] = String(arg).split(/=(.*)/s);
    const value = inlineValue ?? extraArgs[index + 1];
    const conflict = forbidden.includes(flag) ? flag : modeFlags.includes(flag) && value !== safeValue ? `${flag} ${value}` : null;
    if (conflict) {
      throw new Error(
        `El perfil "${agentName}" quita el modo de solo lectura con "${conflict}" en extraArgs. Los magistrados no pueden escribir; quítalo del perfil.`
      );
    }
  });
}

export function appendPromptArg(args, prompt) {
  if (typeof prompt === "string" && prompt.startsWith("-")) {
    args.push("--");
  }
  args.push(prompt);
  return args;
}

export function runProcess({
  command,
  args,
  timeoutMs = 90000,
  killGraceMs = 2000,
  maxOutputBytes = 4 * 1024 * 1024,

  allowEmptyOutput = false,
  input,
  cwd,
  signal,
  onStdoutLine,
}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      const error = new Error(`Ejecución cancelada para "${command}".`);
      error.name = "AbortError";
      reject(error);
      return;
    }

    const child = spawn(command, args, {
      cwd,
      stdio: [input !== undefined ? "pipe" : "ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stdoutLineBuffer = "";
    let stderr = "";
    let totalBytes = 0;
    let finished = false;
    let exited = false;
    let forceKillTimer;

    const onAbort = () => {
      const error = new Error(`Ejecución cancelada para "${command}".`);
      error.name = "AbortError";
      killProcess(error);
    };

    const cleanupTimers = () => {
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      if (signal) signal.removeEventListener("abort", onAbort);
    };

    const killProcess = (reasonError) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
      child.kill("SIGTERM");
      forceKillTimer = setTimeout(() => {
        if (!exited) {
          child.kill("SIGKILL");
        }
      }, killGraceMs);
      reject(reasonError);
    };

    const timer = setTimeout(() => {
      killProcess(new Error(`Timeout (${timeoutMs}ms) ejecutando "${command}".`));
    }, timeoutMs);

    if (signal) {
      signal.addEventListener("abort", onAbort, { once: true });
    }

    if (input !== undefined && child.stdin) {
      child.stdin.end(String(input));
    }

    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");

    const collect = (target, chunk) => {
      totalBytes += Buffer.byteLength(chunk);
      if (totalBytes > maxOutputBytes) {
        cleanupTimers();
        killProcess(new Error(`Salida excesiva (>${maxOutputBytes} bytes) ejecutando "${command}".`));
        return target;
      }
      return target + chunk;
    };

    child.stdout.on("data", (chunk) => {
      stdout = collect(stdout, chunk);
      if (!finished && onStdoutLine) {
        stdoutLineBuffer += chunk;
        const lines = stdoutLineBuffer.split("\n");
        stdoutLineBuffer = lines.pop();
        for (const line of lines) {
          onStdoutLine(line.replace(/\r$/, ""));
        }
      }
    });

    child.stderr.on("data", (chunk) => {
      stderr = collect(stderr, chunk);
    });

    child.on("error", (error) => {
      exited = true;
      cleanupTimers();
      if (!finished) {
        finished = true;
        reject(
          new Error(
            `No se pudo iniciar "${command}" (${error.code || error.message}). Verifica que esté instalado en tu PATH.`
          )
        );
      }
    });

    child.on("close", (code) => {
      exited = true;
      cleanupTimers();
      if (!finished) {
        finished = true;
        if (onStdoutLine && stdoutLineBuffer) {
          onStdoutLine(stdoutLineBuffer.replace(/\r$/, ""));
          stdoutLineBuffer = "";
        }
        if (code === 0 && !allowEmptyOutput && !stdout.trim()) {
          reject(new Error(`"${command}" terminó sin respuesta${stderr.trim() ? `: ${stderr.trim()}` : "."}`));
        } else if (code === 0) {
          resolve(stdout);
        } else {
          reject(
            new Error(
              `"${command}" terminó con código ${code}: ${stderr.trim() || stdout.trim()}`
            )
          );
        }
      }
    });
  });
}

export class BaseAgent {
  constructor(name, config = {}) {
    this.name = name;
    this.type = config.type || "unknown";
    this.role = config.role;
    this.config = config;
  }

  async ask(_input) {
    throw new Error(`El agente "${this.name}" debe implementar ask().`);
  }
}
