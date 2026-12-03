# Capa MCP — Integración con Claude Code, Codex y Antigravity (AGY)

El servidor MCP ([server.js](server.js)) corre sobre `stdio` sin dependencias externas adicionales y expone el motor del Tribunal directamente dentro de **Claude Code**, **Codex** o **Antigravity**:

- `abrir_caso(topic, context?, workspaceDir?, images?, agents?, debateRounds?, timeoutSec?, liveThinking?)`
- `cuestionar_caso(sessionId, objection, targetAgents?, images?, timeoutSec?, liveThinking?)`
- `debatir_caso(sessionId, targetAgents?, timeoutSec?, liveThinking?)`
- `destacar_fragmento(sessionId, round, agent, text, note?)` — fija lo que dijo un agente para que todos lo aborden en las próximas rondas
- `quitar_destacado(sessionId, highlightId)`
- `proponer_sentencia(sessionId, agent)` — pide a un magistrado una propuesta de sentencia sobre la última ronda (sin guardarla aún)
- `registrar_sentencia(sessionId, round, summary, agent?, reasoning?, dissents?)` — guarda la sentencia confirmada del juez en el acta y cierra el caso
- `reabrir_caso(sessionId)` — reabre un caso cerrado tras una sentencia para volver a habilitar rondas y destacados
- `inspeccionar_caso(sessionId)`
- `inspeccionar_traza(sessionId)` — lee la traza de deliberación y herramientas guardada aparte en `sessions/traces/` (0 tokens)
- `listar_casos()`
- `listar_agentes()`

Los agentes CLI siempre corren en modo de solo lectura (plan o sandbox de lectura, según el CLI). Si un perfil intenta quitarlo con `extraArgs` (por ejemplo `--permission-mode acceptEdits` o `-s workspace-write`), ese magistrado responde con un error en lugar de ejecutarse. Cuando pasas `workspaceDir`, se ejecutan en esa carpeta.

`targetAgents` solo admite magistrados que participan en el caso. Si el cliente cancela una llamada, los agentes de esa ronda se detienen. Si el cliente envía `_meta.progressToken`, el servidor emite notificaciones `notifications/progress` conforme avanzan los magistrados. La configuración se vuelve a leer en cada llamada.

## Cómo registrarlo

### Opción rápida (asistente CLI para Claude, Codex y Antigravity)
```bash
# Desde el repositorio clonado (registra tu copia local en los tres CLIs):
pnpm start mcp instalar todos --local

# O solo en Codex y Antigravity:
pnpm start mcp instalar codex,agy

# Ver los comandos sin ejecutar nada:
pnpm start mcp mostrar
```

### Comandos directos con `npx`

Con `npx` no hace falta clonar nada: se descarga desde GitHub la primera vez. La configuración y los casos quedan en `~/.agent-tribunal/`.

#### 1. Claude Code (`claude`)
```bash
claude mcp add --scope user agent-tribunal -- npx -y -p github:RobertC1006/tribunal-agents#v0.1.1 agent-tribunal-mcp
```

#### 2. Codex (`codex`)
```bash
codex mcp add agent-tribunal -- npx -y -p github:RobertC1006/tribunal-agents#v0.1.1 agent-tribunal-mcp
```

O manualmente en `~/.codex/config.toml`:
```toml
[mcp_servers.agent-tribunal]
command = "npx"
args = ["-y", "-p", "github:RobertC1006/tribunal-agents#v0.1.1", "agent-tribunal-mcp"]
```

#### 3. Antigravity (`agy`)
```bash
agy mcp add agent-tribunal -- npx -y -p github:RobertC1006/tribunal-agents#v0.1.1 agent-tribunal-mcp
```

### Con una copia local del repositorio

Si clonaste el repositorio (por ejemplo, para modificarlo), usa `pnpm start mcp instalar todos --local` o pasa `node` con la ruta a `src/mcp/server.js`:

```bash
claude mcp add --scope user agent-tribunal -- node <ruta-a-tribunal-agents>/src/mcp/server.js
codex mcp add agent-tribunal -- node <ruta-a-tribunal-agents>/src/mcp/server.js
agy mcp add agent-tribunal -- node <ruta-a-tribunal-agents>/src/mcp/server.js
```

En ese caso la configuración y los casos quedan dentro de la carpeta del repositorio.

> Si usas `fnm` o `nvm` y tu cliente MCP no encuentra `node` o `npx` en el `PATH` del sistema, reemplázalo por la ruta absoluta que devuelva `which node` o `which npx` (el comando `mcp instalar --local` ya usa la ruta absoluta actual de `node`).
> Puedes indicar otra configuración con la variable de entorno `TRIBUNAL_CONFIG`, u otra carpeta de datos con `TRIBUNAL_HOME`.
