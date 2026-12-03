import { appendPromptArg, assertReadOnlyExtraArgs, BaseAgent, parseAgentOutput, runProcess } from "./baseAgent.js";
import { createJsonStreamCollector } from "./streamEvents.js";

const CODEX_EFFORTS = new Set(["low", "medium", "high", "xhigh"]);

export class CodexAgent extends BaseAgent {
  buildArgs(prompt, images = [], { readOnly = false, liveThinking = false } = {}) {
    const args = ["exec"];
    if (this.config.model) {
      args.push("-m", this.config.model);
    }
    const extraArgs = Array.isArray(this.config.extraArgs) ? this.config.extraArgs : [];
    const hasEffort = extraArgs.some((arg) => arg.includes("model_reasoning_effort"));
    const effort = String(this.config.reasoningEffort || "").toLowerCase();
    if (CODEX_EFFORTS.has(effort) && !hasEffort) {
      args.push("-c", `model_reasoning_effort=${effort}`);
    }
    if (readOnly) {
      assertReadOnlyExtraArgs(this.name, extraArgs, {
        modeFlags: ["-s", "--sandbox"],
        safeValue: "read-only",
        forbidden: ["--full-auto", "--dangerously-bypass-approvals-and-sandbox", "--yolo"],
      });
    }
    const hasSandbox = extraArgs.some((arg) => arg === "-s" || arg === "--sandbox" || arg.startsWith("--sandbox="));
    if (readOnly && !hasSandbox) {
      args.push("-s", "read-only");
    }
    const hasSkipGitCheck = extraArgs.includes("--skip-git-repo-check");
    if (readOnly && !hasSkipGitCheck) {
      args.push("--skip-git-repo-check");
    }
    if (liveThinking && !extraArgs.includes("--json")) {
      args.push("--json");
    }
    const hasReasoningSummary = extraArgs.some((arg) => arg.includes("model_reasoning_summary"));
    if (liveThinking && !hasReasoningSummary) {
      args.push("-c", "model_reasoning_summary=detailed");
    }
    if (extraArgs.length) {
      args.push(...extraArgs);
    }
    for (const imagePath of images) {
      args.push("-i", imagePath);
    }
    return appendPromptArg(args, prompt);
  }

  async ask({ prompt, cwd, timeoutMs, images = [], readOnly = false, signal, liveThinking = false, onEvent }) {
    const command = this.config.command || "codex";
    const collector = liveThinking ? createJsonStreamCollector("codex", onEvent) : null;
    const stdout = await runProcess({
      command,
      args: this.buildArgs(prompt, images, { readOnly, liveThinking }),
      timeoutMs: timeoutMs || this.config.timeoutMs || 90000,
      cwd,
      signal,
      ...(collector ? { onStdoutLine: (line) => collector.onLine(line) } : {}),
    });
    return parseAgentOutput(collector ? collector.getFinalText(stdout) : stdout);
  }
}
