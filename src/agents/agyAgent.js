import { assertReadOnlyExtraArgs, BaseAgent, parseAgentOutput, runProcess } from "./baseAgent.js";
import { createJsonStreamCollector } from "./streamEvents.js";

export class AgyAgent extends BaseAgent {
  buildArgs(prompt, { readOnly = false, liveThinking = false } = {}) {
    const args = [];
    if (this.config.model) {
      args.push("--model", this.config.model);
    }
    const extraArgs = Array.isArray(this.config.extraArgs) ? this.config.extraArgs : [];
    if (readOnly) {
      assertReadOnlyExtraArgs(this.name, extraArgs, {
        modeFlags: ["--mode"],
        safeValue: "plan",
        forbidden: ["--dangerously-skip-permissions"],
      });
    }
    const hasMode = extraArgs.some((arg) => arg === "--mode" || arg.startsWith("--mode="));
    if (readOnly && !hasMode) {
      args.push("--mode", "plan");
    }
    const hasOutputFormat = extraArgs.some((arg) => arg === "--output-format" || arg.startsWith("--output-format="));
    if (liveThinking && !hasOutputFormat) {
      args.push("--output-format", "stream-json");
    }
    args.push(...extraArgs);
    if (typeof prompt === "string" && prompt.startsWith("-")) {
      args.push(`-p=${prompt}`);
    } else {
      args.push("-p", prompt);
    }
    return args;
  }

  async ask({ prompt, cwd, timeoutMs, readOnly = false, signal, liveThinking = false, onEvent }) {
    const command = this.config.command || "agy";
    const request = readOnly
      ? `${prompt}\n\nUsa las herramientas integradas de búsqueda y lectura de archivos. No ejecutes comandos de terminal ni corras pruebas. Si no puedes verificar algo, indícalo y responde con la información disponible.`
      : prompt;
    const args = this.buildArgs(request, { readOnly, liveThinking });
    const collector = liveThinking ? createJsonStreamCollector("agy", onEvent) : null;
    try {
      const stdout = await runProcess({
        command,
        args,
        timeoutMs: timeoutMs || this.config.timeoutMs || 90000,
        cwd,
        signal,
        ...(collector ? { onStdoutLine: (line) => collector.onLine(line) } : {}),
      });
      return parseAgentOutput(collector ? collector.getFinalText(stdout) : stdout);
    } catch (error) {
      if (/"command" permission that headless mode cannot prompt for/i.test(error.message)) {
        throw new Error(
          "Antigravity bloqueó un comando porque el modo no interactivo no puede pedir permiso. Pide una revisión de archivos en solo lectura. Si necesitas el resultado de un comando, ejecútalo tú e incluye su salida en el contexto.",
          { cause: error },
        );
      }
      if (/authentication required|accounts\.google\.com\/o\/oauth2\/auth/i.test(error.message)) {
        throw new Error(
          "Antigravity requiere iniciar sesión. Ejecuta `agy` en tu terminal para autenticarte y vuelve a intentarlo.",
          { cause: error },
        );
      }
      throw error;
    }
  }
}
