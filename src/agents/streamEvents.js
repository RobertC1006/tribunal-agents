const MAX_TOOL_SUMMARY_CHARS = 240;

function formatToolCall(name, input) {
  const toolName = String(name || "tool").trim();
  if (!input || typeof input !== "object") {
    return toolName;
  }
  const detail =
    input.path ||
    input.file_path ||
    input.filePath ||
    input.pattern ||
    input.query ||
    input.command ||
    input.url;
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

  const emit = (kind, rawText, { incremental = false } = {}) => {
    if (typeof rawText !== "string") return;
    const text = kind === "delta" || incremental ? rawText : rawText.trim();
    if (!text) return;
    onEvent?.({ kind, text, ...(incremental ? { incremental: true } : {}) });
  };

  const handleClaudeOrAgy = (obj) => {
    if (obj.type === "stream_event" && obj.event?.type === "content_block_delta") {
      const delta = obj.event.delta;
      if (delta?.type === "thinking_delta" && typeof delta.thinking === "string") {
        emit("thinking", delta.thinking, { incremental: true });
      } else if (delta?.type === "text_delta" && typeof delta.text === "string") {
        textParts.push(delta.text);
        emit("delta", delta.text, { incremental: true });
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
          textParts.push(block.text);
          emit("delta", block.text);
        }
      }
      return;
    }

    if (obj.type === "message" && obj.role === "assistant" && typeof obj.content === "string") {
      textParts.push(obj.content);
      emit("delta", obj.content);
      return;
    }

    if (obj.type === "result" && typeof obj.result === "string") {
      finalResult = obj.result;
    }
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
        emit("delta", item.text);
      }
      return;
    }

    if (obj.type === "agent_reasoning" || obj.msg?.type === "agent_reasoning") {
      emit("thinking", extractReasoningText(obj.text ?? obj.msg?.text));
    } else if (obj.type === "agent_message" || obj.msg?.type === "agent_message") {
      const msgText = obj.text ?? obj.msg?.message ?? obj.msg?.text;
      if (typeof msgText === "string") {
        finalResult = msgText;
        emit("delta", msgText);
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
      emit("delta", part.text);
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
      } else {
        handleClaudeOrAgy(obj);
      }
    },

    getFinalText(rawStdout) {
      if (finalResult.trim()) return finalResult;
      const joined = textParts.join("").trim();
      if (joined) return joined;
      if (parsedJsonLines === 0) return rawStdout;
      return rawStdout;
    },
  };
}
