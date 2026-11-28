import { agentOptions, askLine, askWorkspace, select } from "./terminal.js";

export async function runOpenCaseWizard({
  store, config, launch, input = process.stdin, output = process.stdout,
}) {
  const io = { input, output };
  const navigation = { ...io, interruptible: true };
  const choose = (title, options) => select(title, options, io);
  const fill = (label, initial) => askLine(label, input, output, { initial, interruptible: true });
  const report = (error) => output.write(`\nError: ${error.message}\n`);
  const saved = await store.loadOpenDraft();
  if (saved) {
    const action = await choose("Borrador guardado", [
      { value: "resume", label: "Retomar borrador", detail: saved.form.topic },
      { value: "back", label: "Volver al menú" },
    ]);
    if (action !== "resume") return null;
  }

  const form = saved ? { ...saved.form } : {
    cwd: process.cwd(),
    topic: "",
    context: "",
    workspaceDir: "",
    imagesInput: "",
    agents: config.defaultAgents,
    debateRounds: "1",
    timeoutSec: "",
  };
  const fields = [
    ["topic", () => fill("Tema del caso:", form.topic)],
    ["context", () => fill("Contexto (opcional):", form.context)],
    ["workspaceDir", () => askWorkspace({ ...navigation, initial: form.workspaceDir, cwd: form.cwd })],
    ["imagesInput", () => fill("Imágenes adjuntas (rutas separadas por coma, Enter para omitir):", form.imagesInput)],
    ["agents", () => {
      const selected = form.agents.filter((name) => Object.hasOwn(config.agents, name));
      return select("Participantes del caso", agentOptions(config.agents, config.defaultAgents), {
        ...navigation, selected, multiple: true,
      });
    }],
    ["debateRounds", () => fill("Rondas de debate [1]:", form.debateRounds)],
    ["timeoutSec", () => fill(`Timeout por agente en segundos [${form.workspaceDir ? 300 : 90}]:`, form.timeoutSec)],
  ];
  let step = saved?.step ?? 0;
  while (true) {
    const field = fields[step];
    const answer = field
      ? await field[1]()
      : await select("Preparar caso", [
          { value: "launch", label: "Iniciar debate", detail: form.topic },
          { value: "back", label: "Volver al paso anterior" },
          { value: "save", label: "Guardar borrador y salir" },
          { value: "discard", label: "Descartar borrador" },
        ], navigation);
    if (answer === undefined) return null;

    if (field) {
      const value = answer.action ? answer.value : answer;
      if (value !== undefined) form[field[0]] = value;
      if (!answer.action) {
        step += 1;
        continue;
      }
    }

    let action = answer.action ?? answer;
    if (action === "back" && step > 0) {
      step -= 1;
      continue;
    }
    if (action === "cancel" || action === "back") {
      action = await choose("Salir del asistente", [
        { value: "continue", label: "Seguir editando" },
        { value: "save", label: "Guardar borrador y salir" },
        { value: "discard", label: "Descartar borrador" },
      ]);
    }
    if (action === "save") {
      try {
        await store.updateOpenDraft(saved, { step, form });
        output.write("\nBorrador guardado. Para retomarlo, elige Abrir o retomar un caso.\n");
        return null;
      } catch (error) {
        report(error);
      }
    } else if (action === "discard") {
      const confirm = await choose("¿Descartar lo escrito?", [
        { value: "continue", label: "Seguir editando" },
        { value: "discard", label: "Sí, descartar" },
      ]);
      if (confirm !== "discard") continue;
      try {
        if (saved) await store.updateOpenDraft(saved, null);
        return null;
      } catch (error) {
        report(error);
      }
    } else if (action === "launch") {
      if (!form.topic) {
        report(new Error("Indica un tema antes de iniciar el debate."));
        step = 0;
        continue;
      }
      let session;
      try {
        session = await launch(form);
      } catch (error) {
        report(error);
        continue;
      }
      if (saved) {
        try {
          await store.updateOpenDraft(saved, null);
        } catch (error) {
          output.write(`\nEl caso se inició. No se pudo quitar el borrador: ${error.message}\n`);
        }
      }
      return session;
    }
  }
}
