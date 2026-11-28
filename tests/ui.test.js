import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { PassThrough, Readable } from "node:stream";
import { editConfig } from "../src/config/configEditor.js";
import * as terminal from "../src/terminal.js";

const { agentColor, agentOptions } = terminal;

test("el selector de proyecto permite recorrer carpetas y confirmar una ruta con espacios", async (t) => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "tribunal-folder-test-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const projectDir = path.join(cwd, "proyecto de prueba");
  await mkdir(projectDir);
  await writeFile(path.join(cwd, "archivo.txt"), "");

  const input = new PassThrough();
  const output = new PassThrough();
  input.setRawMode = () => {};
  output.cursorTo = output.moveCursor = output.clearScreenDown = () => {};
  const press = (name) => input.emit("keypress", "", { name });
  const waitForMenu = async (label) => {
    for await (const chunk of output.iterator({ destroyOnReturn: false })) {
      if (chunk.toString().includes(label)) return;
    }
  };

  const selection = terminal.askWorkspace({ cwd, input, output });
  press("down");
  press("return");
  await waitForMenu("proyecto de prueba");
  press("down");
  press("down");
  press("return");
  await waitForMenu(projectDir);
  press("return");

  assert.equal(await selection, projectDir);
});

test("el asistente conserva texto al volver, permite guardar y retoma el borrador desde otra instancia", async (t) => {
  const { runOpenCaseWizard } = await import("../src/openCaseWizard.js");
  const { SessionStore } = await import("../src/sessions/sessionStore.js");
  const dir = await mkdtemp(path.join(os.tmpdir(), "tribunal-draft-test-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = { defaultAgents: ["sim"], agents: { sim: { type: "mock" } } };
  const launch = async (form) => form;
  const start = () => {
    const input = new PassThrough();
    const output = new PassThrough();
    input.setRawMode = () => {};
    output.cursorTo = output.moveCursor = output.clearScreenDown = () => {};
    const store = new SessionStore(dir);
    const result = runOpenCaseWizard({ store, config, launch, input, output });
    const chunks = output.iterator({ destroyOnReturn: false });
    return {
      result,
      store,
      async enter(prompt, keys) {
        let rendered = "";
        while (!rendered.includes(prompt)) {
          const { value } = await chunks.next();
          rendered += value.toString();
        }
        for (const key of keys) {
          if (key === "escape") input.emit("keypress", "", { name: "escape" });
          else input.write(key);
        }
      },
    };
  };

  const first = start();
  await first.enter("Tema del caso", ["Caso de prueba\r"]);
  await first.enter("Contexto (opcional)", ["Contexto sin enviar", "escape"]);
  await first.enter("Tema del caso", ["\r"]);
  await first.enter("Contexto (opcional)", ["\x03"]);
  await first.enter("Salir del asistente", ["\x1b[B", "\r"]);
  assert.equal(await first.result, null);
  assert.deepEqual(await first.store.list(), []);
  assert.equal((await first.store.loadOpenDraft()).form.context, "Contexto sin enviar");

  const resumed = start();
  await resumed.enter("Borrador guardado", ["\r"]);
  await resumed.enter("Contexto (opcional)", ["\r"]);
  await resumed.enter("Carpeta del proyecto", ["\r"]);
  await resumed.enter("Imágenes adjuntas", ["\r"]);
  await resumed.enter("Participantes del caso", ["\r"]);
  await resumed.enter("Rondas de debate", ["\r"]);
  await resumed.enter("Timeout por agente", ["\r"]);
  await resumed.enter("Preparar caso", ["\r"]);
  assert.equal((await resumed.result).context, "Contexto sin enviar");
  assert.equal(await resumed.store.loadOpenDraft(), null);
});

test("agentColor diferencia agentes por proveedor (claude, codex, agy, ollama, mock)", () => {
  const agents = {
    claude: { type: "claude", model: "claude-opus-5-5" },
    codex: { type: "codex" },
    agy: { type: "agy" },
    ollama: { type: "ollama", model: "qwen2.5-coder:7b" },
    sim: { type: "mock", stance: "critico" },
  };

  const colors = new Set(Object.keys(agents).map((name) => agentColor(agents, name)));
  assert.equal(colors.size, 5);

  const options = agentOptions(agents);
  const claudeOpt = options.find((o) => o.value === "claude");
  assert.equal(claudeOpt.badge, "claude");
  assert.equal(claudeOpt.color, agentColor(agents, "claude"));
});

test("configurar permite eliminar perfiles (incluidos simuladores) y actualiza defaultAgents", async () => {
  const cwd = await mkdtemp(path.join(os.tmpdir(), "tribunal-delete-test-"));
  try {
    const configPath = path.join(cwd, "tribunal.config.json");
    const initial = {
      sessionsDir: "./sessions",
      defaultAgents: ["claude-sim", "codex"],
      agents: {
        "claude-sim": { type: "mock", stance: "cauteloso" },
        codex: { type: "codex" },
      },
    };
    await writeFile(configPath, JSON.stringify(initial, null, 2));

    // Opción 4: eliminar claude-sim; luego intentar eliminar el último (codex) debe rechazarse; 0 salir
    const input = Readable.from(["4\nclaude-sim\n4\ncodex\n0\n"]);
    const output = new PassThrough();
    await editConfig({ configPath, input, output });

    const text = output.read().toString();
    assert.match(text, /Perfil "claude-sim" eliminado/);
    assert.match(text, /Debe quedar al menos un perfil/);

    const saved = JSON.parse(await readFile(configPath, "utf8"));
    assert.deepEqual(Object.keys(saved.agents), ["codex"]);
    assert.deepEqual(saved.defaultAgents, ["codex"]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});
