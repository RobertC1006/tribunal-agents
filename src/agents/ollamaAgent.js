import { readFile } from "node:fs/promises";
import { BaseAgent, parseAgentOutput } from "./baseAgent.js";
import { createDeliberationStreamRouter } from "./streamEvents.js";

export class OllamaAgent extends BaseAgent {
  async ask({ prompt, timeoutMs: overrideTimeoutMs, images = [], signal, liveThinking = false, onEvent }) {
    const baseUrl = (this.config.baseUrl || "http://localhost:11434").replace(/\/$/, "");
    const model = this.config.model;
    const timeoutMs = overrideTimeoutMs || this.config.timeoutMs || 120000;

    if (!model) {
      throw new Error(`OllamaAgent "${this.name}" requiere un campo 'model'.`);
    }

    const encodedImages = images.length
      ? await Promise.all(images.map(async (imgPath) => (await readFile(imgPath)).toString("base64")))
      : undefined;

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const combinedSignal = signal ? AbortSignal.any([controller.signal, signal]) : controller.signal;

    const describeAbort = (error) => {
      if (signal?.aborted) {
        const cancelled = new Error(`Consulta a Ollama (${model}) cancelada por el usuario.`);
        cancelled.name = "AbortError";
        return cancelled;
      }
      if (error.name === "AbortError") return new Error(`Timeout (${timeoutMs}ms) consultando Ollama (${model}).`);
      return null;
    };

    try {
      let response;
      try {
        response = await fetch(`${baseUrl}/api/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            model,
            prompt,
            stream: Boolean(liveThinking),
            ...(encodedImages ? { images: encodedImages } : {}),
          }),
          signal: combinedSignal,
        });
      } catch (error) {
        throw describeAbort(error) || new Error(`No se pudo conectar con Ollama en ${baseUrl} (${error.message}).`);
      }

      if (!response.ok) {
        let body = "";
        try {
          body = await response.text();
        } catch (error) {
          throw describeAbort(error) || error;
        }
        throw new Error(`Ollama respondió HTTP ${response.status}: ${body}`);
      }

      let text = "";
      if (liveThinking && response.body) {
        const reader = response.body.getReader();
        const decoder = new TextDecoder("utf-8");
        const router = createDeliberationStreamRouter(onEvent);
        let buffer = "";
        const handleLine = (line) => {
          const trimmed = line.trim();
          if (!trimmed) return;
          let obj;
          try {
            obj = JSON.parse(trimmed);
          } catch {
            return;
          }
          if (typeof obj.thinking === "string" && obj.thinking.length > 0) {
            onEvent?.({ kind: "thinking", text: obj.thinking, incremental: true });
          }
          if (typeof obj.response === "string" && obj.response.length > 0) {
            text += obj.response;
            router.push(obj.response);
            onEvent?.({ kind: "delta", text: obj.response, incremental: true });
          }
        };

        try {
          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const lines = buffer.split("\n");
            buffer = lines.pop();
            for (const line of lines) handleLine(line);
          }
          buffer += decoder.decode();
          if (buffer) handleLine(buffer);
          router.flush();
        } catch (error) {
          throw describeAbort(error) || error;
        }
      } else {
        let body;
        try {
          body = await response.text();
        } catch (error) {
          throw describeAbort(error) || error;
        }
        text = JSON.parse(body).response || "";
      }

      if (!text.trim()) {
        throw new Error(`Ollama (${model}) terminó sin respuesta.`);
      }
      return parseAgentOutput(text);
    } finally {
      clearTimeout(timer);
    }
  }
}
