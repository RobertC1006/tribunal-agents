export function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

export function renderInline(escaped) {
  return escaped
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/__([^_]+)__/g, "<strong>$1</strong>");
}

export function renderMarkdown(raw) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").trim().split("\n");
  let html = "";
  let inUl = false;
  let inOl = false;
  const closeLists = () => {
    if (inUl) { html += "</ul>"; inUl = false; }
    if (inOl) { html += "</ol>"; inOl = false; }
  };
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) { closeLists(); continue; }
    const ul = line.match(/^[-*+]\s+(.*)$/);
    if (ul) {
      if (inOl) { html += "</ol>"; inOl = false; }
      if (!inUl) { html += "<ul>"; inUl = true; }
      html += `<li>${renderInline(escapeHtml(ul[1]))}</li>`;
      continue;
    }
    const ol = line.match(/^\d+[.)]\s+(.*)$/);
    if (ol) {
      if (inUl) { html += "</ul>"; inUl = false; }
      if (!inOl) { html += "<ol>"; inOl = true; }
      html += `<li>${renderInline(escapeHtml(ol[1]))}</li>`;
      continue;
    }
    closeLists();
    const h = line.match(/^#{1,6}\s+(.*)$/);
    html += h
      ? `<p><strong>${renderInline(escapeHtml(h[1]))}</strong></p>`
      : `<p>${renderInline(escapeHtml(line))}</p>`;
  }
  closeLists();
  return html || "<p><em>Sin contenido</em></p>";
}

export function imageSrcFromPath(imgPath) {
  const parts = String(imgPath || "").split(/[\\/]/);
  const fileName = parts[parts.length - 1];
  if (parts[parts.length - 2] === "attachments" && fileName) {
    return `/api/casos/attachments/${encodeURIComponent(fileName)}`;
  }
  return null;
}

export function renderImageStrip(images = []) {
  if (!images || !images.length) return "";
  const items = images
    .map((p) => {
      const src = imageSrcFromPath(p);
      const name = String(p).split(/[\\/]/).pop();
      return src
        ? `<a href="${src}" target="_blank" rel="noreferrer"><img class="img-thumb" src="${src}" alt="${escapeHtml(name)}" /></a>`
        : `<span class="meta-chip">🖼 ${escapeHtml(name)}</span>`;
    })
    .join("");
  return `<div class="img-strip">${items}</div>`;
}

export async function parseApiResponse(res) {
  const rawText = await res.text();
  let data = null;
  if (rawText) {
    try {
      data = JSON.parse(rawText);
    } catch {
      const snippet = rawText.replace(/\s+/g, " ").trim().slice(0, 140);
      throw new Error(
        res.ok ? "Respuesta inválida del servidor" : `HTTP ${res.status}${snippet ? `: ${snippet}` : ""}`
      );
    }
  }
  if (!res.ok || !data?.ok) {
    throw new Error(data?.error || `HTTP ${res.status}`);
  }
  return data.data;
}

export async function consumeSseStream(res, handlers = {}) {
  const contentType = String(res.headers?.get?.("content-type") || "");
  if (!contentType.includes("text/event-stream") || !res.body?.getReader) {
    return parseApiResponse(res);
  }
  if (!res.ok) {
    return parseApiResponse(res);
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";
  let finalSession = null;

  const dispatchBlock = (block) => {
    const lines = block.replace(/\r\n/g, "\n").split("\n");
    let eventName = "message";
    const dataLines = [];
    for (const line of lines) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
    if (!dataLines.length) return;
    let payload;
    try {
      payload = JSON.parse(dataLines.join("\n"));
    } catch {
      return;
    }
    if (eventName === "error") {
      throw new Error(payload?.error || "Error durante la transmisión en vivo.");
    }
    if (eventName === "done") {
      finalSession = payload?.session ?? payload;
    }
    handlers[eventName]?.(payload);
  };

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split(/\r?\n\r?\n/);
    buffer = parts.pop();
    for (const part of parts) {
      if (part.trim()) dispatchBlock(part);
    }
  }
  buffer += decoder.decode();
  if (buffer.trim()) dispatchBlock(buffer);

  if (!finalSession) {
    throw new Error("La transmisión terminó antes de recibir el acta final.");
  }
  return finalSession;
}

export function renderTraceStepsHtml(steps = []) {
  if (!steps.length) {
    return `<div class="live-empty">Esperando deliberación del modelo…</div>`;
  }
  return steps
    .map((step) => {
      if (step.kind === "tool") {
        return `<div class="trace-step-tool">🔧 ${escapeHtml(step.text)}</div>`;
      }
      return `<div class="trace-step-thinking">${renderMarkdown(step.text)}</div>`;
    })
    .join("");
}

export function initViewer({
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
  fetchImpl = typeof fetch !== "undefined" ? fetch : null,
  autoLoad = true,
} = {}) {
  if (!doc) throw new Error("initViewer requiere un documento DOM.");

  const state = {
    cases: [],
    agents: [],
    agentMap: {},
    selectedId: null,
    selectedSession: null,
    selectedTrace: null,
    liveThinking: false,
    liveToggleTouched: false,
    uploads: [],
    busy: false,
    loadingSession: false,
    selectionToken: 0,
    activeController: null,
    thinkingTimer: null,
    agentsInitialized: false,
  };

  const els = {
    sidebar: doc.getElementById("sidebar"),
    canvas: doc.getElementById("canvas"),
    brandHome: doc.getElementById("brandHome"),
    toggleSidebarBtn: doc.getElementById("toggleSidebarBtn"),
    refreshBtn: doc.getElementById("refreshBtn"),
    newCaseBtn: doc.getElementById("newCaseBtn"),
    searchInput: doc.getElementById("searchInput"),
    sessionList: doc.getElementById("sessionList"),
    topbarTitle: doc.getElementById("topbarTitle"),
    topbarMeta: doc.getElementById("topbarMeta"),
    scrollArea: doc.getElementById("scrollArea"),
    centerCol: doc.getElementById("centerCol"),
    suggestionsWrap: doc.getElementById("suggestionsWrap"),
    optionsDrawer: doc.getElementById("optionsDrawer"),
    optionsBtn: doc.getElementById("optionsBtn"),
    liveToggleBtn: doc.getElementById("liveToggleBtn"),
    agentPills: doc.getElementById("agentPills"),
    composerError: doc.getElementById("composerError"),
    pendingStrip: doc.getElementById("pendingStrip"),
    fileInput: doc.getElementById("fileInput"),
    attachBtn: doc.getElementById("attachBtn"),
    composerForm: doc.getElementById("composerForm"),
    mainInput: doc.getElementById("mainInput"),
    cancelBtn: doc.getElementById("cancelBtn"),
    reopenBtn: doc.getElementById("reopenBtn"),
    debateBtn: doc.getElementById("debateBtn"),
    sendBtn: doc.getElementById("sendBtn"),
    contextInput: doc.getElementById("contextInput"),
    workspaceInput: doc.getElementById("workspaceInput"),
    roundsInput: doc.getElementById("roundsInput"),
    timeoutInput: doc.getElementById("timeoutInput"),
  };

  function showError(message, { notice = false } = {}) {
    els.composerError.classList.toggle("notice", Boolean(notice));
    els.composerError.innerHTML = `<span>${escapeHtml(message)}</span><button type="button" class="composer-error-close" aria-label="Cerrar aviso">✕</button>`;
    els.composerError.hidden = false;
    els.composerError.querySelector?.(".composer-error-close")?.addEventListener("click", clearError);
  }

  function clearError() {
    els.composerError.hidden = true;
    els.composerError.innerHTML = "";
    els.composerError.classList.remove("notice");
  }

  function syncLiveToggle() {
    if (!els.liveToggleBtn) return;
    els.liveToggleBtn.classList.toggle("active", Boolean(state.liveThinking));
    els.liveToggleBtn.setAttribute?.("aria-pressed", String(Boolean(state.liveThinking)));
  }

  function updateActionButtons() {
    const locked = state.busy || state.loadingSession;
    const canActOnSelected = Boolean(state.selectedId && state.selectedSession?.id === state.selectedId);
    const isClosed = Boolean(canActOnSelected && state.selectedSession?.status === "cerrada");
    els.sendBtn.disabled = locked || isClosed || (Boolean(state.selectedId) && !canActOnSelected);
    els.debateBtn.disabled = locked || isClosed || !canActOnSelected;
    els.debateBtn.hidden = !canActOnSelected || isClosed;
    if (els.reopenBtn) {
      els.reopenBtn.hidden = !isClosed;
      els.reopenBtn.disabled = locked;
    }
    els.mainInput.disabled = isClosed;
    els.attachBtn.disabled = isClosed;
    if (els.liveToggleBtn) els.liveToggleBtn.disabled = locked || isClosed;
    els.cancelBtn.hidden = !state.busy;
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ name: file.name || "captura.png", dataUrl: reader.result });
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  function renderPendingUploads() {
    if (!state.uploads.length) {
      els.pendingStrip.hidden = true;
      els.pendingStrip.innerHTML = "";
      return;
    }
    els.pendingStrip.hidden = false;
    els.pendingStrip.innerHTML = state.uploads
      .map(
        (u, idx) => `
        <span class="pending-chip">
          <img src="${u.dataUrl}" alt="${escapeHtml(u.name)}" />
          <span>${escapeHtml(u.name)}</span>
          <button type="button" data-idx="${idx}" aria-label="Quitar imagen ${escapeHtml(u.name)}">✕</button>
        </span>
      `
      )
      .join("");
    els.pendingStrip.querySelectorAll?.("button").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.uploads.splice(Number(btn.dataset.idx), 1);
        renderPendingUploads();
      });
    });
  }

  async function addFiles(files) {
    const valid = [...files].filter((f) => /^image\/(png|jpeg|webp|gif)$/.test(f.type));
    for (const f of valid) state.uploads.push(await fileToDataUrl(f));
    renderPendingUploads();
  }

  async function api(url, options) {
    const res = await fetchImpl(url, options);
    return parseApiResponse(res);
  }

  function renderSessionList() {
    const q = (els.searchInput.value || "").trim().toLowerCase();
    const list = state.cases.filter(
      (c) => !q || c.topic.toLowerCase().includes(q) || c.id.toLowerCase().includes(q)
    );
    els.sessionList.innerHTML = list.length
      ? list
          .map(
            (c) => `
            <button type="button" class="session-item ${c.id === state.selectedId ? "active" : ""}" data-id="${escapeHtml(c.id)}">
              <div class="session-topic">${escapeHtml(c.topic)}</div>
              <div class="session-sub"><span>${escapeHtml(c.id.slice(-6))}</span><span>${c.roundsCount}r</span></div>
            </button>
          `
          )
          .join("")
      : `<div class="empty-sessions">Sin sesiones</div>`;

    els.sessionList.querySelectorAll?.(".session-item").forEach((btn) => {
      btn.addEventListener("click", () => selectSession(btn.dataset.id));
    });
  }

  function showWelcome() {
    state.selectionToken += 1;
    state.loadingSession = false;
    state.selectedId = null;
    state.selectedSession = null;
    state.selectedTrace = null;
    clearError();
    updateActionButtons();
    els.topbarTitle.textContent = "Nuevo debate";
    els.topbarMeta.textContent = "";
    els.suggestionsWrap.hidden = false;
    els.debateBtn.hidden = true;
    els.mainInput.placeholder = "Plantea un tema al Tribunal o pega una captura (Ctrl+V)...";
    renderSessionList();
    els.centerCol.innerHTML = `
      <div class="welcome">
        <img class="welcome-logo" src="/logo.svg" alt="Tribunal Agents" />
        <h1>¿Qué quieres someter al Tribunal?</h1>
        <p>Convoca varios agentes en apertura ciega, compara posturas y cuestiona como juez.</p>
      </div>
    `;
  }

  function markHighlight(h) {
    if (typeof doc.createTreeWalker !== "function" || typeof NodeFilter === "undefined") return;
    const card = [...els.centerCol.querySelectorAll(".agent-card")]
      .find((c) => c.dataset.round === String(h.round) && c.dataset.agent === h.agent);
    if (!card) return;
    const walker = doc.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      const start = node.nodeValue.indexOf(h.text);
      if (start === -1) continue;
      const range = doc.createRange();
      range.setStart(node, start);
      range.setEnd(node, start + h.text.length);
      const mark = doc.createElement("mark");
      mark.className = "hl";
      mark.title = h.note || h.id;
      range.surroundContents(mark);
      mark.closest("details")?.setAttribute("open", "");
      return;
    }
  }

  function findAgentTrace(trace, roundNumber, agentName) {
    const round = (trace?.rounds || []).find((r) => r.number === roundNumber);
    return round?.agents?.[agentName] || null;
  }

  function renderSession(session, { preserveScroll = false, trace = state.selectedTrace } = {}) {
    const prevScrollTop = preserveScroll ? els.scrollArea.scrollTop : null;
    const isClosed = session.status === "cerrada";
    els.topbarTitle.textContent = session.topic;
    els.topbarMeta.innerHTML = `<span>${escapeHtml(session.id)}</span><span>·</span><span>${escapeHtml(session.agents.join(", "))}</span>`;
    els.suggestionsWrap.hidden = true;
    els.debateBtn.hidden = isClosed;
    if (els.reopenBtn) els.reopenBtn.hidden = !isClosed;
    els.optionsDrawer.classList.remove("open");
    els.optionsBtn.setAttribute?.("aria-expanded", "false");
    els.mainInput.placeholder = isClosed
      ? "Caso cerrado tras la sentencia. Pulsa «Reabrir caso» para continuar."
      : "Escribe una objeción o pregunta como juez (Ctrl+V para captura)...";

    const blocks = [
      `<div class="case-banner">
        <h2>${escapeHtml(session.topic)}</h2>
        ${session.context ? `<p>${escapeHtml(session.context)}</p>` : ""}
        <div class="meta-chips">
          <span class="meta-chip">${escapeHtml(session.status)}</span>
          <span class="meta-chip">${escapeHtml(session.agents.join(", "))}</span>
          ${session.workspaceDir ? `<span class="meta-chip">📁 ${escapeHtml(session.workspaceDir)}</span>` : ""}
        </div>
        ${renderImageStrip(session.images)}
      </div>`,
    ];

    for (const round of session.rounds || []) {
      blocks.push(`<div class="round-divider"><span>Ronda ${round.number} · ${escapeHtml(round.type)}</span></div>`);
      if (round.userObjection || round.images?.length) {
        blocks.push(`
          <div class="judge-row">
            <div class="judge-bubble">
              ${round.userObjection ? `<div>${escapeHtml(round.userObjection)}</div>` : ""}
              ${renderImageStrip(round.images)}
            </div>
          </div>
        `);
      }
      for (const entry of round.entries || []) {
        const duration = entry.durationMs ? `${(entry.durationMs / 1000).toFixed(1)}s` : "";
        const modelTag = entry.model ? `<span class="agent-sub">· ${escapeHtml(entry.model)}</span>` : "";
        if (entry.error) {
          blocks.push(`
            <article class="agent-card">
              <div class="agent-head">
                <div class="agent-id"><span class="agent-dot"></span><span class="agent-name">${escapeHtml(entry.agent)}</span>${modelTag}</div>
                <span class="agent-sub">${escapeHtml(duration)}</span>
              </div>
              <div class="error-msg">${escapeHtml(entry.error)}</div>
            </article>
          `);
          continue;
        }
        const summary = entry.summary ?? "";
        const dissents = entry.dissents ?? "";
        const reasoning = entry.reasoning ?? "";
        const agentTrace = findAgentTrace(trace, round.number, entry.agent);
        const traceSection = agentTrace?.steps?.length
          ? `<details class="trace-details">
              <summary>💭 Ver deliberación (${agentTrace.steps.length} ${agentTrace.steps.length === 1 ? "paso" : "pasos"}${agentTrace.truncated ? " · truncada" : ""})</summary>
              <div class="trace-scroll">${renderTraceStepsHtml(agentTrace.steps)}</div>
            </details>`
          : "";
        blocks.push(`
          <article class="agent-card" data-round="${round.number}" data-agent="${escapeHtml(entry.agent)}">
            <div class="agent-head">
              <div class="agent-id">
                <span class="agent-dot"></span>
                <span class="agent-name">${escapeHtml(entry.agent)}</span>
                ${modelTag}
              </div>
              <span class="agent-sub">${escapeHtml(duration)}</span>
            </div>
            <div>
              <div class="section-tag">Resumen</div>
              <div class="rich">${renderMarkdown(summary)}</div>
            </div>
            <div>
              <div class="section-tag muted">Disidencias</div>
              <div class="rich">${renderMarkdown(dissents)}</div>
            </div>
            ${traceSection}
            <details>
              <summary>Ver argumentos completos</summary>
              <div class="rich">${renderMarkdown(reasoning)}</div>
            </details>
          </article>
        `);
      }
    }

    const highlights = session.highlights || [];
    blocks.push(`
      <section class="highlights-panel">
        <h3>📌 Destacados (${highlights.length})</h3>
        ${highlights.length
          ? highlights.map((h) => `
            <div class="hl-item">
              <div>
                <div class="hl-meta">${escapeHtml(h.id)} · Ronda ${h.round} · ${escapeHtml(h.agent)}</div>
                <blockquote>“${escapeHtml(h.text)}”</blockquote>
                ${h.note ? `<div class="hl-meta">Nota: ${escapeHtml(h.note)}</div>` : ""}
              </div>
              ${isClosed ? "" : `<button type="button" class="hl-remove" data-hl="${escapeHtml(h.id)}" title="Quitar destacado" aria-label="Quitar destacado ${escapeHtml(h.id)}">✕</button>`}
            </div>`).join("")
          : `<div class="hl-meta">Selecciona texto en la respuesta de un agente para destacarlo. Los agentes lo recibirán en la próxima ronda.</div>`}
      </section>
    `);

    for (const verdict of session.verdicts ?? []) {
      const author = verdict.agent ? `Propuesta por ${verdict.agent}, confirmada por el juez.` : "Redactada por el juez.";
      blocks.push(`
        <section class="highlights-panel">
          <h3>Sentencia del juez · ronda ${escapeHtml(String(verdict.round))}</h3>
          <div class="hl-meta">${escapeHtml(author)}</div>
          <div class="rich">${renderMarkdown(verdict.summary)}</div>
          ${verdict.reasoning ? `<div class="section-tag">Fundamento</div><div class="rich">${renderMarkdown(verdict.reasoning)}</div>` : ""}
          ${verdict.dissents ? `<div class="section-tag">Disidencias</div><div class="rich">${renderMarkdown(verdict.dissents)}</div>` : ""}
        </section>
      `);
    }

    els.centerCol.innerHTML = `<div class="thread">${blocks.join("")}</div>`;
    for (const h of highlights) markHighlight(h);
    els.scrollArea.scrollTop = preserveScroll && prevScrollTop !== null ? prevScrollTop : els.scrollArea.scrollHeight;
  }

  let hlPop = null;
  let pendingHighlight = null;

  function closeHighlightPopover() {
    if (!hlPop) return;
    hlPop.classList.remove("open");
    pendingHighlight = null;
  }

  if (doc.body && typeof doc.createElement === "function") {
    hlPop = doc.createElement("div");
    hlPop.className = "hl-pop";
    hlPop.setAttribute("role", "dialog");
    hlPop.setAttribute("aria-label", "Destacar fragmento");
    hlPop.innerHTML = `<input type="text" placeholder="Nota para los agentes (opcional)" aria-label="Nota para el destacado" maxlength="2000" /><button type="button">📌 Destacar</button>`;
    doc.body.appendChild(hlPop);

    function inspectHighlightSelection(target) {
      if (target && hlPop.contains(target)) return;
      const selection = win?.getSelection?.();
      if (!selection) return;
      const text = selection.toString().trim();
      const range = selection.rangeCount ? selection.getRangeAt(0) : null;
      const anchor = range?.commonAncestorContainer;
      const card = (anchor?.nodeType === 1 ? anchor : anchor?.parentElement)?.closest(".agent-card[data-round]");
      if (!text || !card || !state.selectedId || state.selectedSession?.id !== state.selectedId || state.selectedSession?.status === "cerrada") {
        closeHighlightPopover();
        return;
      }
      pendingHighlight = { round: Number(card.dataset.round), agent: card.dataset.agent, text };
      const rect = range.getBoundingClientRect();
      hlPop.style.top = `${Math.max(8, rect.top - 48)}px`;
      hlPop.style.left = `${Math.min((win?.innerWidth || 1024) - 320, Math.max(8, rect.left))}px`;
      hlPop.querySelector("input").value = "";
      hlPop.classList.add("open");
    }

    doc.addEventListener?.("mouseup", (e) => inspectHighlightSelection(e.target));
    doc.addEventListener?.("keyup", (e) => {
      if (e.key === "Escape") {
        closeHighlightPopover();
        return;
      }
      if (e.shiftKey || e.key.startsWith("Arrow")) {
        inspectHighlightSelection(e.target);
      }
    });

    hlPop.querySelector?.("input")?.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        hlPop.querySelector("button").click();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeHighlightPopover();
      }
    });

    hlPop.querySelector?.("button")?.addEventListener("click", async () => {
      if (!pendingHighlight || !state.selectedId) return;
      const targetId = state.selectedId;
      const body = { ...pendingHighlight, note: hlPop.querySelector("input").value.trim() };
      closeHighlightPopover();
      win?.getSelection?.().removeAllRanges();
      try {
        const updated = await api(`/api/casos/${encodeURIComponent(targetId)}/destacados`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        if (state.selectedId === targetId) {
          state.selectedSession = updated;
          renderSession(updated, { preserveScroll: true });
        }
      } catch (err) {
        showError(`Error al destacar: ${err.message}`);
      }
    });
  }

  els.centerCol.addEventListener?.("click", async (e) => {
    const id = e.target?.closest?.(".hl-remove")?.dataset?.hl;
    if (!id || !state.selectedId) return;
    const targetId = state.selectedId;
    try {
      const updated = await api(`/api/casos/${encodeURIComponent(targetId)}/destacados/${encodeURIComponent(id)}`, {
        method: "DELETE",
      });
      if (state.selectedId === targetId) {
        state.selectedSession = updated;
        renderSession(updated, { preserveScroll: true });
      }
    } catch (err) {
      showError(`Error al quitar destacado: ${err.message}`);
    }
  });

  function startThinking(label, controller = null, { live = false } = {}) {
    state.busy = true;
    state.activeController = controller;
    clearError();
    updateActionButtons();
    els.canvas.classList.add("thinking");

    const liveAgents = new Map();
    let currentRoundLabel = label;

    if (typeof doc.createElement === "function") {
      let thread = els.centerCol.querySelector?.(".thread");
      if (!thread) {
        els.centerCol.innerHTML = `<div class="thread"></div>`;
        thread = els.centerCol.querySelector?.(".thread");
      }
      if (thread) {
        const started = Date.now();
        const card = doc.createElement("div");
        card.id = "thinkingCard";
        card.setAttribute("role", "status");
        card.setAttribute("aria-live", "polite");

        if (live) {
          card.className = "live-board";
          card.innerHTML = `
            <div class="live-board-head">
              <span class="live-board-title"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span id="thinkingText">${escapeHtml(label)} · 0s</span></span>
              <span class="agent-sub">💭 Deliberación en vivo</span>
            </div>
            <div id="liveGrid" class="live-grid"></div>
          `;
        } else {
          card.className = "thinking-card";
          card.innerHTML = `<span class="dots" aria-hidden="true"><i></i><i></i><i></i></span><span id="thinkingText">${escapeHtml(label)} · 0s</span>`;
        }

        thread.appendChild(card);
        els.scrollArea.scrollTop = els.scrollArea.scrollHeight;

        state.thinkingTimer = setInterval(() => {
          const sec = Math.floor((Date.now() - started) / 1000);
          const t = doc.getElementById("thinkingText");
          if (t) t.textContent = `${currentRoundLabel} · ${sec}s`;
        }, 500);
      }
    }

    function ensureLiveAgent(agentName) {
      if (liveAgents.has(agentName)) return liveAgents.get(agentName);
      const entry = { steps: [], phase: "Esperando…", done: false, ok: true };
      liveAgents.set(agentName, entry);
      const grid = doc.getElementById("liveGrid");
      if (grid && typeof doc.createElement === "function") {
        const panel = doc.createElement("section");
        panel.className = "live-agent-card";
        panel.dataset.liveAgent = agentName;
        panel.innerHTML = `
          <div class="live-agent-head">
            <div class="agent-id"><span class="agent-dot"></span><span class="agent-name">${escapeHtml(agentName)}</span></div>
            <span class="live-agent-phase">${escapeHtml(entry.phase)}</span>
          </div>
          <div class="live-agent-body"><div class="live-empty">Esperando deliberación del modelo…</div></div>
        `;
        grid.appendChild(panel);
        entry.el = panel;
        els.scrollArea.scrollTop = els.scrollArea.scrollHeight;
      }
      return entry;
    }

    function paintLiveAgent(entry) {
      if (!entry.el) return;
      const phaseEl = entry.el.querySelector?.(".live-agent-phase");
      if (phaseEl) phaseEl.textContent = entry.phase;
      entry.el.classList.toggle("done-ok", entry.done && entry.ok);
      entry.el.classList.toggle("done-err", entry.done && !entry.ok);
      const bodyEl = entry.el.querySelector?.(".live-agent-body");
      if (bodyEl) {
        const atBottom = bodyEl.scrollHeight - bodyEl.scrollTop - bodyEl.clientHeight < 28;
        bodyEl.innerHTML = renderTraceStepsHtml(entry.steps);
        if (atBottom) {
          bodyEl.scrollTop = bodyEl.scrollHeight;
        }
      }
    }

    return {
      agent_start(ev) {
        if (ev?.roundNumber && ev?.roundType) {
          const nextLabel = `Ronda ${ev.roundNumber} · ${ev.roundType}`;
          if (nextLabel !== currentRoundLabel) {
            currentRoundLabel = nextLabel;
            liveAgents.clear();
            const grid = doc.getElementById("liveGrid");
            if (grid) grid.innerHTML = "";
          }
        }
        const entry = ensureLiveAgent(ev.agent);
        entry.phase = "Esperando…";
        paintLiveAgent(entry);
      },
      agent_event(ev) {
        if (!ev?.agent) return;
        const entry = ensureLiveAgent(ev.agent);
        if (ev.kind === "tool") {
          entry.steps.push({ kind: "tool", text: ev.text });
          entry.phase = "Inspeccionando…";
        } else if (ev.kind === "thinking") {
          const last = entry.steps[entry.steps.length - 1];
          if (ev.incremental && last?.kind === "thinking" && last._inc) {
            last.text += ev.text;
          } else {
            entry.steps.push({ kind: "thinking", text: ev.text, _inc: Boolean(ev.incremental) });
          }
          entry.phase = "Deliberando…";
        } else if (ev.kind === "status") {
          entry.phase = ev.text || "Pensando…";
        } else if (ev.kind === "delta") {
          entry.phase = "Redactando veredicto…";
        }
        paintLiveAgent(entry);
      },
      agent_done(ev) {
        if (!ev?.agent) return;
        const entry = ensureLiveAgent(ev.agent);
        entry.done = true;
        entry.ok = Boolean(ev.ok);
        entry.phase = ev.ok
          ? `✓ ${(Number(ev.durationMs || 0) / 1000).toFixed(1)}s`
          : `✗ ${ev.error ? String(ev.error).slice(0, 48) : "Error"}`;
        if (!entry.steps.length && ev.ok) {
          entry.steps.push({ kind: "thinking", text: "_Sin pasos de deliberación registrados._" });
        }
        paintLiveAgent(entry);
      },
    };
  }

  async function postCaseAction(url, body, controller, label) {
    if (!state.liveThinking) {
      startThinking(label, controller, { live: false });
      return api(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        signal: controller.signal,
        body: JSON.stringify({ ...body, liveThinking: false }),
      });
    }
    const handlers = startThinking(label, controller, { live: true });
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
      },
      signal: controller.signal,
      body: JSON.stringify({ ...body, liveThinking: true, stream: true }),
    });
    return consumeSseStream(res, handlers);
  }

  async function loadTraceForSession(id, token) {
    try {
      const trace = await api(`/api/casos/${encodeURIComponent(id)}/traza`);
      if (token !== state.selectionToken || state.selectedId !== id) return null;
      state.selectedTrace = trace;
      if (trace?.rounds?.length && state.selectedSession?.id === id) {
        renderSession(state.selectedSession, { preserveScroll: true, trace });
      }
      return trace;
    } catch {
      return null;
    }
  }

  function stopThinking() {
    state.busy = false;
    state.activeController = null;
    updateActionButtons();
    els.canvas.classList.remove("thinking");
    if (state.thinkingTimer) {
      clearInterval(state.thinkingTimer);
      state.thinkingTimer = null;
    }
    doc.getElementById("thinkingCard")?.remove?.();
  }

  async function refreshLists() {
    const previouslyChecked = state.agentsInitialized
      ? new Set([...(els.agentPills.querySelectorAll?.("input:checked") || [])].map((i) => i.value))
      : null;
    const [cases, agentsData] = await Promise.all([api("/api/casos"), api("/api/agentes")]);
    state.cases = cases;
    state.agents = agentsData.agents || [];
    state.agentMap = Object.fromEntries(state.agents.map((a) => [a.name, a]));
    if (!state.liveToggleTouched && typeof agentsData.liveThinking === "boolean") {
      state.liveThinking = agentsData.liveThinking;
      syncLiveToggle();
    }
    els.agentPills.innerHTML = state.agents
      .map((a) => {
        const checked = previouslyChecked ? previouslyChecked.has(a.name) : a.isDefault;
        return `
        <label class="agent-pill">
          <input type="checkbox" value="${escapeHtml(a.name)}" ${checked ? "checked" : ""} />
          <span>${escapeHtml(a.name)}</span>
        </label>
      `;
      })
      .join("");
    state.agentsInitialized = true;
    renderSessionList();
  }

  async function loadAll() {
    await refreshLists();
    if (state.selectedId) {
      await selectSession(state.selectedId, { preserveScroll: true });
    } else {
      showWelcome();
    }
  }

  async function selectSession(id, { preserveScroll = false } = {}) {
    const token = ++state.selectionToken;
    state.selectedId = id;
    if (state.selectedSession?.id !== id) {
      state.selectedSession = null;
      state.selectedTrace = null;
    }
    state.loadingSession = true;
    clearError();
    updateActionButtons();
    renderSessionList();
    try {
      const session = await api(`/api/casos/${encodeURIComponent(id)}`);
      if (token !== state.selectionToken) return null;
      state.selectedSession = session;
      state.loadingSession = false;
      updateActionButtons();
      renderSession(session, { preserveScroll });
      loadTraceForSession(id, token);
      return session;
    } catch (err) {
      if (token !== state.selectionToken) return null;
      state.loadingSession = false;
      updateActionButtons();
      showError(`No se pudo cargar el expediente: ${err.message}`);
      return null;
    }
  }

  async function submitComposer(e) {
    e?.preventDefault?.();
    const text = (els.mainInput.value || "").trim();
    if (!text || state.busy || state.loadingSession) return;

    const targetId = state.selectedId;
    if (targetId && (state.selectedSession?.id !== targetId || state.selectedSession?.status === "cerrada")) return;

    const uploads = [...state.uploads];
    const controller = new AbortController();

    try {
      if (!targetId) {
        const context = (els.contextInput?.value || "").trim();
        const workspaceDir = (els.workspaceInput?.value || "").trim();
        const debateRounds = Number(els.roundsInput?.value || 1);
        const timeoutSecRaw = (els.timeoutInput?.value || "").trim();
        const agents = [...(els.agentPills.querySelectorAll?.("input:checked") || [])].map((i) => i.value);

        els.suggestionsWrap.hidden = true;
        const created = await postCaseAction(
          "/api/casos",
          {
            topic: text,
            context,
            workspaceDir,
            imageUploads: uploads,
            agents: agents.length ? agents : undefined,
            debateRounds,
            ...(timeoutSecRaw ? { timeoutSec: Number(timeoutSecRaw) } : {}),
          },
          controller,
          "Los magistrados están deliberando",
        );
        stopThinking();
        els.mainInput.value = "";
        state.uploads = [];
        renderPendingUploads();
        const token = ++state.selectionToken;
        state.selectedId = created.id;
        state.selectedSession = created;
        state.selectedTrace = null;
        updateActionButtons();
        renderSession(created);
        loadTraceForSession(created.id, token);
        try {
          await refreshLists();
        } catch {
          showError("Caso creado correctamente, pero falló al refrescar la lista. Pulsa ↻ para actualizar.", { notice: true });
        }
      } else {
        const updated = await postCaseAction(
          `/api/casos/${encodeURIComponent(targetId)}/cuestionar`,
          { objection: text, imageUploads: uploads },
          controller,
          "Consultando a los magistrados",
        );
        stopThinking();
        els.mainInput.value = "";
        state.uploads = [];
        renderPendingUploads();
        if (state.selectedId === targetId) {
          state.selectedSession = updated;
          updateActionButtons();
          renderSession(updated);
          loadTraceForSession(targetId, state.selectionToken);
        }
        try {
          await refreshLists();
        } catch {
          showError("Objeción guardada correctamente, pero falló al refrescar la lista. Pulsa ↻ para actualizar.", { notice: true });
        }
      }
    } catch (err) {
      stopThinking();
      if (!targetId && !state.selectedId) {
        showWelcome();
      }
      if (err?.name === "AbortError") {
        showError("Operación cancelada. Tu texto y adjuntos se conservaron.", { notice: true });
      } else {
        showError(`Error: ${err.message}`);
      }
    }
  }

  async function triggerDebate() {
    const targetId = state.selectedId;
    if (!targetId || state.busy || state.loadingSession || state.selectedSession?.id !== targetId) return;
    const controller = new AbortController();
    try {
      const updated = await postCaseAction(
        `/api/casos/${encodeURIComponent(targetId)}/debatir`,
        {},
        controller,
        "Ejecutando ronda de réplica",
      );
      stopThinking();
      if (state.selectedId === targetId) {
        state.selectedSession = updated;
        updateActionButtons();
        renderSession(updated);
        loadTraceForSession(targetId, state.selectionToken);
      }
      try {
        await refreshLists();
      } catch {
        showError("Réplica guardada correctamente, pero falló al refrescar la lista. Pulsa ↻ para actualizar.", { notice: true });
      }
    } catch (err) {
      stopThinking();
      if (err?.name === "AbortError") {
        showError("Ronda de réplica cancelada.", { notice: true });
      } else {
        showError(`Error al redebatir: ${err.message}`);
      }
    }
  }

  async function reopenCurrentCase() {
    const targetId = state.selectedId;
    if (!targetId || state.busy || state.loadingSession || state.selectedSession?.status !== "cerrada") return;
    try {
      clearError();
      const updated = await api(`/api/casos/${encodeURIComponent(targetId)}/reabrir`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      if (state.selectedId === targetId) {
        state.selectedSession = updated;
        updateActionButtons();
        renderSession(updated, { preserveScroll: true });
      }
      try {
        await refreshLists();
      } catch {
        showError("Caso reabierto correctamente, pero falló al refrescar la lista. Pulsa ↻ para actualizar.", { notice: true });
      }
    } catch (err) {
      showError(`Error al reabrir el caso: ${err.message}`);
    }
  }

  els.toggleSidebarBtn.addEventListener?.("click", () => els.sidebar.classList.toggle("collapsed"));
  els.brandHome.addEventListener?.("click", showWelcome);
  els.newCaseBtn.addEventListener?.("click", () => {
    showWelcome();
    els.mainInput.focus?.();
  });
  els.refreshBtn.addEventListener?.("click", () => {
    loadAll().catch((err) => showError(`Error al recargar: ${err.message}`));
  });
  els.searchInput.addEventListener?.("input", renderSessionList);
  els.optionsBtn.addEventListener?.("click", () => {
    const isOpen = els.optionsDrawer.classList.toggle("open");
    els.optionsBtn.setAttribute?.("aria-expanded", String(isOpen));
  });
  els.liveToggleBtn?.addEventListener?.("click", () => {
    state.liveToggleTouched = true;
    state.liveThinking = !state.liveThinking;
    syncLiveToggle();
  });
  syncLiveToggle();
  els.attachBtn.addEventListener?.("click", () => els.fileInput.click?.());
  els.cancelBtn.addEventListener?.("click", () => {
    state.activeController?.abort();
  });
  els.fileInput.addEventListener?.("change", (e) => {
    addFiles(e.target.files);
    e.target.value = "";
  });

  doc.querySelectorAll?.(".suggestion-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      els.mainInput.value = chip.dataset.prompt;
      els.mainInput.focus?.();
    });
  });

  doc.addEventListener?.("paste", (e) => {
    const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith("image/"));
    if (files.length) addFiles(files);
  });

  els.composerForm.addEventListener?.("submit", submitComposer);
  els.debateBtn.addEventListener?.("click", triggerDebate);
  els.reopenBtn?.addEventListener?.("click", reopenCurrentCase);

  if (autoLoad) {
    loadAll().catch((err) => {
      showError(`Error al cargar el Tribunal: ${err.message}`);
    });
  }

  return {
    state,
    els,
    api,
    loadAll,
    refreshLists,
    selectSession,
    showWelcome,
    renderSession,
    renderPendingUploads,
    submitComposer,
    triggerDebate,
    reopenCurrentCase,
    showError,
    clearError,
    setLiveThinking(value) {
      state.liveToggleTouched = true;
      state.liveThinking = Boolean(value);
      syncLiveToggle();
    },
  };
}

if (typeof document !== "undefined" && document.getElementById("composerForm")) {
  initViewer();
}
