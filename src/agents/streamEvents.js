const MAX_TOOL_SUMMARY_CHARS = 240;

const DELIB_HEADER_COLON_RE =
  /^\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+))*(?:\*\*|__)?\s*(?:DELIBERACION|DELIBERACIÓN|DELIBERATION)\s*(?:(?:\*\*|__)?\s*:\s*(?:\*\*|__)?)\s*(.*)$/i;
const DELIB_HEADER_RE =
  /^\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+))*(?:\*\*|__)?\s*(?:DELIBERACION|DELIBERACIÓN|DELIBERATION)\s*(?:\*\*|__)?\s*$/i;
const VERDICT_HEADER_RE =
  /^\s*(?:(?:#{1,6}\s+)|(?:[-*+]\s+)|(?:\d+[.)]\s+))*(?:\*\*|__)?\s*(?:RESUMEN|DISIDENCIAS|RAZONAMIENTO|SUMMARY|DISSENTS|REASONING)\s*(?:(?:\*\*|__)?(?::|$))/i;

export function createDeliberationStreamRouter(onEvent) {
  let phase = "before";
  let lineBuffer = "";
  let announcedVerdict = false;

  const announceVerdict = () => {
    if (!announcedVerdict) {
      announcedVerdict = true;
      onEvent?.({ kind: "status", text: "Redactando veredicto..." });
    }
  };

  const processLine = (line) => {
    const clean = line.replace(/\r$/, "");
    const delibColon = clean.match(DELIB_HEADER_COLON_RE);
    if (delibColon) {
      phase = "deliberation";
      const rest = delibColon[1].trim();
      if (rest) {
        onEvent?.({ kind: "thinking", text: `${rest}\n`, incremental: true });
      }
      return;
    }
    if (DELIB_HEADER_RE.test(clean)) {
      phase = "deliberation";
      return;
    }
    if (VERDICT_HEADER_RE.test(clean)) {
      phase = "verdict";
      announceVerdict();
      return;
    }
    if (phase === "deliberation") {
      if (clean.trim()) {
        onEvent?.({ kind: "thinking", text: `${clean}\n`, incremental: true });
      }
    } else if (phase === "verdict") {
      announceVerdict();
    }
  };

  return {
    push(chunk) {
      if (typeof chunk !== "string" || !chunk) return;
      lineBuffer += chunk;
      const lines = lineBuffer.split("\n");
      lineBuffer = lines.pop();
      for (const line of lines) {
        processLine(line);
      }
    },
    flush() {
      if (lineBuffer) {
        processLine(lineBuffer);
        lineBuffer = "";
      }
    },
    getPhase() {
      return phase;
    },
  };
}

function formatToolCall(name, input) {
  const toolName = String(name || "tool").trim();
  if (!input || typeof input !== "object") {
    return toolName;
  }
  const detail =
    input.path ||
    input.Path ||
    input.file_path ||
    input.filePath ||
    input.DirectoryPath ||
    input.SearchPath ||
    input.pattern ||
    input.Pattern ||
    input.query ||
    input.Query ||
    input.command ||
    input.CommandLine ||
    input.url ||
    input.Url;
  if (typeof detail === "string" && detail.trim()) {
    const clean = detail.trim().replace(/\s+/g, " ");
    return `${toolName}: ${clean}`.slice(0, MAX_TOOL_SUMMARY_CHARS);
  }
  return toolName;
}

function extractReasoningText(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object") {
          return item.text || item.thinking || item.summary || "";
        }
        return "";
      })
      .filter(Boolean)
      .join("\n");
  }
  if (value && typeof value === "object") {
    return value.text || value.thinking || "";
  }
  return "";
}

/**
 * Crea un acumulador para flujos NDJSON/JSONL (Claude, AGY, Codex, OpenCode).
 * Emite eventos normalizados (`thinking`, `tool`, `delta`) en tiempo real y
 * extrae el texto final de la respuesta para parseAgentOutput().
 */
export function createJsonStreamCollector(provider, onEvent) {
  let finalResult = "";
  const textParts = [];
  let parsedJsonLines = 0;
  let emittedTextDelta = false;
  const router = createDeliberationStreamRouter(onEvent);

  const emit = (kind, rawText, { incremental = false } = {}) => {
    if (typeof rawText !== "string") return;
    const text = kind === "delta" || incremental ? rawText : rawText.trim();
    if (!text) return;
    onEvent?.({ kind, text, ...(incremental ? { incremental: true } : {}) });
  };

  const emitText = (rawText, { incremental = false } = {}) => {
    if (typeof rawText !== "string" || !rawText) return;
    emittedTextDelta = true;
    router.push(rawText);
    if (router.getPhase() !== "deliberation") {
      emit("delta", rawText, { incremental });
    }
  };

  const handleClaudeOrAgy = (obj) => {
    if (obj.type === "system" && obj.subtype === "thinking_tokens" && Number.isFinite(obj.estimated_tokens)) {
      emit("status", `Pensando (${obj.estimated_tokens} tokens)…`);
      return;
    }

    if (obj.type === "stream_event" && obj.event?.type === "content_block_delta") {
      const delta = obj.event.delta;
      if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
        emit("thinking", delta.thinking, { incremental: true });
      } else if (delta?.type === "text_delta" && typeof delta.text === "string") {
        textParts.push(delta.text);
        emitText(delta.text, { incremental: true });
      }
      return;
    }

    if (obj.type === "thinking" || obj.type === "thought") {
      emit("thinking", extractReasoningText(obj.thinking ?? obj.thought ?? obj.text ?? obj.content));
      return;
    }

    if (obj.type === "tool_use" || obj.type === "tool_call") {
      emit("tool", formatToolCall(obj.name || obj.tool, obj.input || obj.arguments));
      return;
    }

    if (obj.type === "assistant" && Array.isArray(obj.message?.content)) {
      for (const block of obj.message.content) {
        if (!block || typeof block !== "object") continue;
        if (block.type === "thinking" || block.type === "thought") {
          emit("thinking", extractReasoningText(block.thinking ?? block.thought ?? block.text));
        } else if (block.type === "tool_use" || block.type === "tool_call") {
          emit("tool", formatToolCall(block.name || block.tool, block.input || block.arguments));
        } else if (block.type === "text" && typeof block.text === "string") {
          if (!emittedTextDelta) {
            textParts.push(block.text);
            emitText(block.text);
          }
        }
      }
      return;
    }

    if (obj.type === "message" && obj.role === "assistant" && typeof obj.content === "string") {
      textParts.push(obj.content);
      emitText(obj.content);
      return;
    }

    if (obj.type === "result" && typeof obj.result === "string") {
      finalResult = obj.result;
      router.flush();
    }
  };

  const handleAgy = (obj) => {
    if (obj.event === "step_update" && obj.step_update && typeof obj.step_update === "object") {
      const step = obj.step_update;
      if (typeof step.thinking_delta === "string" && step.thinking_delta.length > 0) {
        emit("thinking", step.thinking_delta, { incremental: true });
      } else if (typeof step.thought === "string" || typeof step.thinking === "string") {
        emit("thinking", extractReasoningText(step.thought ?? step.thinking));
      }
      if (step.step_type === "tool" && step.state === "ACTIVE") {
        const name = step.tool_name || step.tool_info?.name || "tool";
        const params = step.tool_info?.parameters || step.tool_info?.input || step.parameters;
        emit("tool", formatToolCall(name, params));
      }
      if (typeof step.text_delta === "string" && step.text_delta.length > 0) {
        textParts.push(step.text_delta);
        emitText(step.text_delta, { incremental: true });
      }
      return;
    }

    if (obj.event === "result" && obj.result && typeof obj.result === "object") {
      if (typeof obj.result.response === "string") {
        finalResult = obj.result.response;
        router.flush();
      }
      return;
    }

    handleClaudeOrAgy(obj);
  };

  const handleCodex = (obj) => {
    const item = obj.item;
    if (item && typeof item === "object") {
      if (item.type === "reasoning") {
        emit("thinking", extractReasoningText(item.text ?? item.summary));
      } else if (item.type === "command_execution") {
        emit("tool", formatToolCall("command", { command: item.command }));
      } else if (item.type === "mcp_tool_call") {
        emit("tool", formatToolCall(item.tool || item.server || "mcp", item.arguments));
      } else if (item.type === "web_search") {
        emit("tool", formatToolCall("web_search", { query: item.query }));
      } else if (item.type === "file_change") {
        emit("tool", formatToolCall("file_change", { path: item.path }));
      } else if (item.type === "agent_message" && typeof item.text === "string") {
        finalResult = item.text;
        emitText(item.text);
        router.flush();
      }
      return;
    }

    if (obj.type === "agent_reasoning" || obj.msg?.type === "agent_reasoning") {
      emit("thinking", extractReasoningText(obj.text ?? obj.msg?.text));
    } else if (obj.type === "agent_message" || obj.msg?.type === "agent_message") {
      const msgText = obj.text ?? obj.msg?.message ?? obj.msg?.text;
      if (typeof msgText === "string") {
        finalResult = msgText;
        emitText(msgText);
        router.flush();
      }
    }
  };

  const handleOpencode = (obj) => {
    const part = obj.part && typeof obj.part === "object" ? obj.part : obj;
    const partType = part.type || obj.type;

    if (partType === "reasoning" || partType === "thinking") {
      emit("thinking", extractReasoningText(part.text ?? part.thinking));
      return;
    }

    if (partType === "tool" || partType === "tool_use") {
      emit("tool", formatToolCall(part.tool || part.name, part.state?.input || part.input));
      return;
    }

    if (partType === "text" && typeof part.text === "string") {
      textParts.push(part.text);
      emitText(part.text);
      router.flush();
    }
  };

  return {
    onLine(line) {
      const trimmed = String(line || "").trim();
      if (!trimmed || !trimmed.startsWith("{")) return;
      let obj;
      try {
        obj = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (!obj || typeof obj !== "object") return;
      parsedJsonLines += 1;

      if (provider === "codex") {
        handleCodex(obj);
      } else if (provider === "opencode") {
        handleOpencode(obj);
      } else if (provider === "agy") {
        handleAgy(obj);
      } else {
        handleClaudeOrAgy(obj);
      }
    },

    getFinalText(rawStdout) {
      router.flush();
      if (finalResult.trim()) return finalResult;
      const joined = textParts.join("").trim();
      if (joined) return joined;
      if (parsedJsonLines === 0) return rawStdout;
      return rawStdout;
    },
  };
}
