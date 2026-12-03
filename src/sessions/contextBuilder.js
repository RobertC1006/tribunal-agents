const FORMAT_INSTRUCTIONS = `
Responde usando EXACTAMENTE estas tres secciones para mantener el contexto limpio:
RESUMEN: (máximo 2-3 líneas con tu postura concreta)
DISIDENCIAS: (en qué difieres de otros agentes o qué riesgo ves)
RAZONAMIENTO: (tu explicación detallada para el usuario humano)
`.trim();

const LIVE_FORMAT_INSTRUCTIONS = `
Responde usando EXACTAMENTE estas cuatro secciones en este orden:
DELIBERACION: (3-5 puntos breves con tu proceso de decisión: qué opciones evaluaste, qué descartaste, qué dudas tienes y por qué te inclinas por tu postura; se muestra aparte al juez y no entra en el acta final)
RESUMEN: (máximo 2-3 líneas con tu postura concreta)
DISIDENCIAS: (en qué difieres de otros agentes o qué riesgo ves)
RAZONAMIENTO: (tu explicación detallada para el usuario humano)
`.trim();

export function buildPrompt({ session, agent, roundType, objection = "", images = [], liveThinking = false }) {
  if (roundType === "sentencia") {
    return [
      `Redacta como magistrado "${agent.name}" una propuesta de sentencia para que el juez pueda revisarla.`,
      `Tema del caso: ${session.topic}`,
      `Contexto inicial: ${session.context || "Sin contexto adicional."}`,
      "Usa el acta siguiente como única fuente. Distingue los acuerdos de las disidencias y conserva los desacuerdos que sigan abiertos. Cita el magistrado y la ronda que sustentan tu recomendación.",
      formatCompactHistory(session.rounds),
      "ÚLTIMA POSTURA REGISTRADA DE CADA MAGISTRADO:",
      formatLatestPositions(session.rounds),
      formatHighlights(session.highlights),
      "RESUMEN: indica la decisión propuesta. DISIDENCIAS: explica qué objeciones siguen abiertas. RAZONAMIENTO: justifica la decisión y qué evidencia podría cambiarla. Escribe cada sección en una línea de encabezado distinta.",
    ].filter(Boolean).join("\n\n");
  }

  const attachedImages = [...new Set([...(session.images || []), ...(images || [])])];
  const header = [
    `Eres el magistrado "${agent.name}" dentro de un Tribunal de Agentes.`,
    ...(agent.role ? [`Tu rol: ${agent.role}`] : []),
    `Tema del caso: ${session.topic}`,
    `Cápsula de contexto inicial: ${session.context || "Sin contexto adicional."}`,
    ...(session.workspaceDir
      ? [
          `Directorio del proyecto a investigar: ${session.workspaceDir}`,
          "Instrucción de investigación: Puedes leer e inspeccionar los archivos del proyecto en modo solo lectura (sin modificar archivos) para fundamentar tu postura citando rutas o código real.",
        ]
      : []),
    ...(attachedImages.length
      ? [`Imágenes adjuntas para inspeccionar: ${attachedImages.join(", ")}`]
      : []),
  ].join("\n");

  const formatInstructions = liveThinking ? LIVE_FORMAT_INSTRUCTIONS : FORMAT_INSTRUCTIONS;

  if (roundType === "apertura") {
    return [
      header,
      "",
      "RONDA 1 (APERTURA CIEGA): Expón tu postura inicial de forma independiente.",
      formatInstructions,
    ].join("\n");
  }

  const verdict = session.verdicts?.at(-1);
  const compactHistory = [
    formatCompactHistory(session.rounds),
    formatHighlights(session.highlights),
    verdict && [
      `SENTENCIA REGISTRADA POR EL JUEZ TRAS LA RONDA ${verdict.round}:`,
      ...formatVerdict(verdict).map((line) => clip(line, DETAILED_CHARS)),
    ].join("\n"),
  ]
    .filter(Boolean)
    .join("\n\n");

  if (roundType === "debate") {
    return [
      header,
      "",
      "RESUMEN DE RONDAS PREVIAS:",
      compactHistory,
      "",
      "RONDA DE DEBATE: Lee lo que propusieron los demás magistrados. Señala puntos ciegos, indica explícitamente en qué difieres y defiende o ajusta tu postura.",
      formatInstructions,
    ].join("\n");
  }

  return [
    header,
    "",
    "RESUMEN DE RONDAS PREVIAS:",
    compactHistory,
    "",
    `CUESTIONAMIENTO DEL USUARIO (JUEZ): "${objection}"`,
    "Responde directamente a la objeción del usuario y reconsidera tu postura si tiene razón.",
    formatInstructions,
  ].join("\n");
}

export function formatHighlight(h) {
  return `[${h.id} · Ronda ${h.round} · ${h.agent}] "${h.text}"${h.note ? ` — Nota del juez: ${h.note}` : ""}`;
}

export function formatVerdict(verdict) {
  return [
    verdict.agent ? `**Propuesta por ${verdict.agent}, confirmada por el juez.**` : "**Redactada por el juez.**",
    `**Decisión:** ${verdict.summary}`,
    verdict.reasoning && `**Fundamento:** ${verdict.reasoning}`,
    verdict.dissents && `**Disidencias:** ${verdict.dissents}`,
  ].filter(Boolean);
}

function formatHighlights(highlights = []) {
  if (!highlights.length) return "";
  return [
    "FRAGMENTOS DESTACADOS POR EL USUARIO (JUEZ): el juez marcó estos puntos como importantes. Abórdalos explícitamente en tu respuesta.",
    ...highlights.map((h) => `- ${formatHighlight(h)}`),
  ].join("\n");
}

const DETAILED_ROUNDS = 2;
const BRIEF_ROUNDS = 6;
const DETAILED_CHARS = 1200;
const BRIEF_CHARS = 300;

function clip(text, max) {
  const flat = String(text || "").replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

function formatLatestPositions(rounds) {
  const latest = new Map();
  for (const round of rounds) {
    for (const entry of round.entries) {
      if (!entry.error) latest.set(entry.agent, { round: round.number, entry });
    }
  }
  return [...latest.values()].map(({ round, entry }) => [
    `- Ronda ${round} · ${entry.agent}: ${clip(entry.summary, DETAILED_CHARS)}`,
    `  Disidencias: ${clip(entry.dissents, DETAILED_CHARS)}`,
  ].join("\n")).join("\n");
}

function formatCompactHistory(rounds) {
  if (!rounds.length) return "(Sin intervenciones previas)";

  const kept = rounds.slice(-(DETAILED_ROUNDS + BRIEF_ROUNDS));
  const omitted = rounds.length - kept.length;
  const blocks = kept.map((round, index) => {
    const detailed = index >= kept.length - DETAILED_ROUNDS;
    const isLatest = index === kept.length - 1;
    const max = detailed ? DETAILED_CHARS : BRIEF_CHARS;
    const lines = [`--- Ronda ${round.number} (${round.type}) ---`];
    if (round.userObjection) {
      lines.push(`Objeción del usuario: ${clip(round.userObjection, max)}`);
    }
    for (const entry of round.entries) {
      if (entry.error) {
        lines.push(`- ${entry.agent}: [ERROR] ${clip(entry.error, BRIEF_CHARS)}`);
        continue;
      }
      lines.push(`- ${entry.agent} | Resumen: ${clip(entry.summary, max)}`);
      if (detailed) {
        lines.push(`  Disidencias: ${clip(entry.dissents, max)}`);
      }
      if (isLatest && entry.reasoning) {
        lines.push(`  Argumentos (extracto): ${clip(entry.reasoning, DETAILED_CHARS)}`);
      }
    }
    return lines.join("\n");
  });

  if (omitted > 0) {
    blocks.unshift(`(${omitted} rondas anteriores omitidas para mantener el contexto acotado)`);
  }
  return blocks.join("\n\n");
}
