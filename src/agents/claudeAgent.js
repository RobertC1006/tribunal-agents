import { appendPromptArg, assertReadOnlyExtraArgs, BaseAgent, parseAgentOutput, runProcess } from "./baseAgent.js";
import { createJsonStreamCollector } from "./streamEvents.js";

const CLAUDE_EFFORT_MAP = {
  low: "low",
  medium: "medium",
  high: "high",
  xhigh: "high",
};

export class ClaudeAgent extends BaseAgent {
  buildArgs(prompt, { readOnly = false, liveThinking = false } = {}) {
    const args = ["-p"];
    if (this.config.model) {
      args.push("--model", this.config.model);
    }
    const extraArgs = Array.isArray(this.config.extraArgs) ? this.config.extraArgs : [];
    const hasEffort = extraArgs.some((arg) => arg === "--effort" || arg.startsWith("--effort="));
    const mappedEffort = CLAUDE_EFFORT_MAP[String(this.config.reasoningEffort || "").toLowerCase()];
    if (mappedEffort && !hasEffort) {
      args.push("--effort", mappedEffort);
    }
    if (readOnly) {
      assertReadOnlyExtraArgs(this.name, extraArgs, {
        modeFlags: ["--permission-mode"],
        safeValue: "plan",
        forbidden: ["--dangerously-skip-permissions", "--allow-dangerously-skip-permissions"],
      });
    }
    const hasPermissionMode = extraArgs.some((arg) => arg === "--permission-mode" || arg.startsWith("--permission-mode="));
    if (readOnly && !hasPermissionMode) {
      args.push("--permission-mode", "plan");
    }
    const hasOutputFormat = extraArgs.some((arg) => arg === "--output-format" || arg.startsWith("--output-format="));
    if (liveThinking && !hasOutputFormat) {
      args.push("--output-format", "stream-json");
      if (!extraArgs.includes("--verbose")) {
        args.push("--verbose");
      }
      if (!extraArgs.includes("--include-partial-messages")) {
        args.push("--include-partial-messages");
      }
    }
    if (extraArgs.length) {
      args.push(...extraArgs);
    }
    return appendPromptArg(args, prompt);
  }

  async ask({ prompt, cwd, timeoutMs, readOnly = false, signal, liveThinking = false, onEvent }) {
    const command = this.config.command || "claude";
    const collector = liveThinking ? createJsonStreamCollector("claude", onEvent) : null;
    const stdout = await runProcess({
      command,
      args: this.buildArgs(prompt, { readOnly, liveThinking }),
      timeoutMs: timeoutMs || this.config.timeoutMs || 90000,
      cwd,
      signal,
      ...(collector ? { onStdoutLine: (line) => collector.onLine(line) } : {}),
    });
    return parseAgentOutput(collector ? collector.getFinalText(stdout) : stdout);
  }
}
