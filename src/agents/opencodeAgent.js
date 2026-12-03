import { appendPromptArg, assertReadOnlyExtraArgs, BaseAgent, parseAgentOutput, runProcess } from "./baseAgent.js";
import { createJsonStreamCollector } from "./streamEvents.js";

export class OpencodeAgent extends BaseAgent {
  buildArgs(prompt, images = [], { readOnly = false, liveThinking = false } = {}) {
    const args = ["run"];
    if (this.config.model) {
      args.push("-m", this.config.model);
    }
    const extraArgs = Array.isArray(this.config.extraArgs) ? this.config.extraArgs : [];
    if (readOnly) {
      assertReadOnlyExtraArgs(this.name, extraArgs, { modeFlags: ["--agent"], safeValue: "plan" });
    }
    const hasAgent = extraArgs.some((arg) => arg === "--agent" || arg.startsWith("--agent="));
    if (readOnly && !hasAgent) {
      args.push("--agent", "plan");
    }
    const hasFormat = extraArgs.some((arg) => arg === "--format" || arg.startsWith("--format="));
    if (liveThinking && !hasFormat) {
      args.push("--format", "json");
    }
    if (liveThinking && !extraArgs.includes("--thinking")) {
      args.push("--thinking");
    }
    args.push(...extraArgs);
    for (const imagePath of images) {
      args.push("-f", imagePath);
    }
    return appendPromptArg(args, prompt);
  }

  async ask({ prompt, cwd, timeoutMs, images = [], readOnly = false, signal, liveThinking = false, onEvent }) {
    const collector = liveThinking ? createJsonStreamCollector("opencode", onEvent) : null;
    const stdout = await runProcess({
      command: this.config.command || "opencode",
      args: this.buildArgs(prompt, images, { readOnly, liveThinking }),
      timeoutMs: timeoutMs || this.config.timeoutMs || 90000,
      cwd,
      signal,
      ...(collector ? { onStdoutLine: (line) => collector.onLine(line) } : {}),
    });
    return parseAgentOutput(collector ? collector.getFinalText(stdout) : stdout);
  }
}
