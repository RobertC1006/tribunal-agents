<p align="center">
  <img src="assets/banner.svg" alt="Tribunal Agents" width="640" />
</p>

# Tribunal Agents

**Demo local experimental · v0.1.2**

Convoca a varios agentes de IA (Claude, Codex, Antigravity/`agy`, OpenCode y modelos locales con Ollama) para que debatan una decisión técnica, y tú haces de juez: lees sus posturas, las cuestionas y destacas lo importante. Cada agente es un **magistrado**.

Un caso funciona así:

1. **Apertura ciega.** Cada magistrado da su postura sin ver la de los demás.
2. **Debate.** Cada uno lee a los otros y defiende o ajusta su postura (1 ronda por defecto, hasta 5).
3. **Caso dormido.** El acta queda guardada en disco (JSON + Markdown) sin procesos en memoria.
4. **Cuestionar o redebatir.** Cuando quieras, despiertas el caso con una objeción o una ronda más de debate.

## Privacidad, seguridad y costes

- **Carpetas y proveedores.** El tribunal solicita el modo de solo lectura de cada CLI. Los permisos y el aislamiento dependen de ese CLI. Si indicas una carpeta, los agentes con acceso a archivos pueden leer el código y otros datos, incluidos secretos. El contenido que un agente lee, el contexto y los adjuntos pueden llegar al proveedor que procesa su respuesta. Los resúmenes y los fragmentos destacados también se comparten con los participantes de rondas posteriores. Para la demo, usa una carpeta sin credenciales ni datos privados.
- **Actas.** Los casos se guardan en JSON y Markdown sin cifrar. Pueden incluir rutas, objeciones y extractos de código. El visor también guarda en disco las imágenes que subes. Revisa el acta antes de compartirla.
- **Costes.** Cada magistrado recibe una consulta en la apertura y otra en cada ronda en la que participa. Por ejemplo, dos agentes remotos con una ronda de debate hacen cuatro consultas, que pueden consumir cuota o generar cargos según tu plan. Los simuladores funcionan sin conexión y consultar un acta guardada no llama a ningún proveedor.
- **Visor web.** Úsalo en `127.0.0.1`. Con `HOST=0.0.0.0` escucha en todas las interfaces IPv4, desactiva el filtro de `Host` y queda accesible sin autenticación. Quien pueda acceder podría abrir casos, consumir tu cuota y solicitar la inspección de carpetas con los permisos de tu usuario.

Para reportar un problema en privado, consulta [SECURITY.md](SECURITY.md).

## Requisitos

- **Node.js 20 o superior.**
- Los CLIs de los agentes que quieras usar (`claude`, `codex`, `agy`, `opencode`) o un servidor de Ollama, ya instalados y con sesión iniciada. Son opcionales: la configuración inicial trae tres simuladores (`mock`) para probar sin gastar tokens.

## ¿Cómo lo quieres usar?

| Quiero… | Usa | Sección |
|---|---|---|
| Pedirle a Claude Code (o Codex, Antigravity) que convoque al tribunal mientras trabajo | Servidor MCP | [Como MCP en Claude Code, Codex y Antigravity](#como-mcp-en-claude-code-codex-y-antigravity) |
| Abrir y cuestionar casos desde la terminal | CLI | [Desde la terminal](#desde-la-terminal) |
| Leer las actas y destacar fragmentos en el navegador | Visor web | [Visor web](#visor-web) |
| Modificar el código del tribunal | Repositorio clonado | [Desarrollo](#desarrollo) |

Las tres formas comparten los mismos casos y la misma configuración: puedes abrir un caso por MCP y cuestionarlo después desde la terminal o la web.

> Los comandos `npx` instalan la versión `v0.1.2` directamente desde GitHub. La primera vez tardan un poco más porque descargan el paquete.

## Como MCP en Claude Code, Codex y Antigravity

Regístralo automáticamente en Claude Code, Codex o Antigravity con el asistente:

```bash
npx -y github:RobertC1006/tribunal-agents#v0.1.2 mcp instalar todos --npx
```

O manualmente en Claude Code:

```bash
claude mcp add --scope user agent-tribunal -- npx -y -p github:RobertC1006/tribunal-agents#v0.1.2 agent-tribunal-mcp
```

Comprueba que aparece con `/mcp` dentro de Claude Code. Después basta con pedirlo en lenguaje natural, por ejemplo:

- *«Abre un caso en el tribunal: ¿SQLite o PostgreSQL para este proyecto? Que lo investiguen en esta carpeta.»*
- *«Cuestiona el último caso: ¿y si hay 500 usuarios a la vez?»*
- *«Lista los agentes del tribunal.»*

Herramientas que expone:

| Herramienta | Qué hace |
|---|---|
| `abrir_caso` | Abre un caso: tema, contexto, carpeta del proyecto, imágenes, magistrados, rondas de debate y tiempo límite. |
| `cuestionar_caso` | Despierta un caso con una objeción tuya. |
| `debatir_caso` | Lanza otra ronda de debate sobre un caso. |
| `destacar_fragmento` / `quitar_destacado` | Fija (o quita) una frase de un magistrado para que todos la aborden en las rondas siguientes. |
| `proponer_sentencia` / `registrar_sentencia` | Pide a un magistrado una propuesta de sentencia (sin guardar) y registra la decisión final del juez (cierra el caso). |
| `reabrir_caso` | Reabre un caso cerrado tras una sentencia para seguir debatiendo o cuestionando. |
| `inspeccionar_caso` / `listar_casos` | Lee actas guardadas sin llamar a ninguna IA. |
| `inspeccionar_traza` | Lee la traza de deliberación guardada aparte en `sessions/traces/` (0 tokens). |
| `listar_agentes` | Muestra los perfiles configurados. |

Para Codex y Antigravity, y el detalle de cada herramienta, consulta [src/mcp/README.md](src/mcp/README.md).

## Desde la terminal

```bash
npx -y github:RobertC1006/tribunal-agents#v0.1.2
```

Sin argumentos abre un menú interactivo para crear casos, ver o cuestionar los guardados, instalar MCP y configurar tus agentes. También acepta comandos directos (los mismos de la [referencia de la CLI](#referencia-de-la-cli)):

```bash
npx -y github:RobertC1006/tribunal-agents#v0.1.2 configurar   # elige agentes, modelos, tiempos y modo en vivo
npx -y github:RobertC1006/tribunal-agents#v0.1.2 abrir        # asistente para abrir un caso
```

Al abrir un caso con el asistente puedes continuar sin carpeta, pegar su ruta o explorar las carpetas con las flechas desde el directorio donde ejecutaste el comando. También puedes guardar un borrador persistente (`.borrador-cli.json`) y retomarlo más tarde desde otra terminal. Con `--vivo` (o activando `liveThinking` en `configurar`), la terminal muestra paneles desplazables en tiempo real por magistrado y guarda las trazas aparte en `sessions/traces/`.

Si lo vas a usar a menudo, instálalo una vez y usa el comando `agent-tribunal`:

```bash
npm install -g github:RobertC1006/tribunal-agents#v0.1.2
agent-tribunal
```

## Visor web

```bash
npx -y -p github:RobertC1006/tribunal-agents#v0.1.2 agent-tribunal-ui
```

Abre `http://127.0.0.1:3000`. Ahí puedes leer las actas, abrir y cuestionar casos, activar **`💭 Vivo`** para ver tarjetas con scroll en tiempo real por SSE, desplegar las trazas guardadas aparte, adjuntar imágenes y seleccionar texto de un magistrado para pulsar «📌 Destacar». Cambia la dirección con las variables `HOST` y `PORT`.

Consulta los límites de acceso del visor en [Privacidad, seguridad y costes](#privacidad-seguridad-y-costes).

## Configurar los agentes

La forma más fácil es el menú: `agent-tribunal configurar` (o `pnpm start configurar` en el repositorio). Desde ahí añades perfiles, cambias modelos, razonamiento y tiempos, y eliges los magistrados predeterminados.

**Dónde se guarda todo:**

| Cómo lo usas | Configuración y casos |
|---|---|
| Con `npx` o instalado con `npm install -g` | `~/.agent-tribunal/` |
| Desde el repositorio clonado | La carpeta del repositorio (`tribunal.config.json` y `sessions/`, ignorados por Git) |

Puedes cambiarlo con `TRIBUNAL_HOME` (carpeta de datos) o `TRIBUNAL_CONFIG` (ruta exacta del archivo de configuración). Mientras no exista una configuración personal, se usa la plantilla [`tribunal.config.default.json`](tribunal.config.default.json).

**Un perfil se ve así:**

```json
{
  "defaultAgents": ["claude", "codex"],
  "agents": {
    "claude": { "type": "claude", "model": "opus", "reasoningEffort": "high", "timeoutMs": 300000 },
    "codex": { "type": "codex", "reasoningEffort": "medium", "role": "Revisa sobre todo la seguridad." },
    "ollama-local": { "type": "ollama", "baseUrl": "http://localhost:11434", "model": "qwen3:1.7b" }
  }
}
```

| Campo | Para qué sirve |
|---|---|
| `type` | `claude`, `codex`, `agy`, `opencode`, `ollama` o `mock`. |
| `command` | Ejecutable del CLI, si no está en el `PATH` con su nombre normal. |
| `model`, `reasoningEffort` | Modelo y nivel de razonamiento (`low`, `medium`, `high`, `xhigh`) para Claude y Codex. En agy el nivel va en el nombre del modelo (`gemini-4-neon-high`) y en OpenCode como variante (`proveedor/modelo#high`). |
| `timeoutMs` | Tiempo límite del magistrado en cada ronda. |
| `role` | Instrucción extra para ese magistrado (por ejemplo, la postura que debe defender). |
| `extraArgs` | Argumentos adicionales para su CLI. No pueden quitar el modo de solo lectura: si lo intentan, ese magistrado responde con un error. |

Los cambios se aplican en el siguiente caso o ronda, sin reiniciar nada, también en el visor web y el MCP.

> El tribunal le pide a **agy (Antigravity)** que revise el proyecto con sus herramientas de búsqueda y lectura. Si intenta ejecutar un comando que requiere permiso, el modo no interactivo lo bloquea. Si el debate necesita el resultado de un comando, como la salida de las pruebas, puedes ejecutarlo y pegar el resultado en el contexto del caso. [Modo no interactivo de Antigravity](https://antigravity.google/docs/cli/headless/)

## Tiempos y rondas

- El tiempo límite es **por magistrado y por ronda**: todos corren en paralelo, cada uno con su propio reloj, y el reloj vuelve a cero en cada ronda.
- Funciona como un mínimo: se usa el mayor entre el tiempo del caso, el del perfil, 180 s con razonamiento `high`, 300 s con `xhigh` y 300 s cuando hay carpeta de proyecto. Como máximo, una hora.
- Si un magistrado se pasa del tiempo, su respuesta de esa ronda se pierde (los CLIs entregan la respuesta al final). Con encargos largos, sube el tiempo o pide respuestas más acotadas.
- «2 rondas de debate» producen 3 rondas en total: la apertura más los 2 debates.
- Al cuestionar o redebatir solo puedes elegir magistrados que ya participan en el caso.

## Desarrollo

```bash
git clone https://github.com/RobertC1006/tribunal-agents.git
cd tribunal-agents
pnpm install --frozen-lockfile
pnpm test
pnpm start          # CLI
pnpm run server     # visor web
pnpm run mcp        # servidor MCP
```

Para registrar en Claude Code tu copia local en lugar de la de GitHub:

```bash
claude mcp add --scope user agent-tribunal -- node /ruta/a/tribunal-agents/src/mcp/server.js
```

## Referencia de la CLI

En el repositorio usa `pnpm start <comando>`; instalado, `agent-tribunal <comando>`.

```bash
agent-tribunal                                   # Menú interactivo
agent-tribunal abrir                             # Asistente para abrir un caso
agent-tribunal abrir "<tema>" "[contexto]" "[agente1,agente2]" [rondas] [rutaCodigo] [timeoutSeg]
agent-tribunal listar                            # Casos guardados (0 tokens)
agent-tribunal ver [sessionId]                   # Lee un acta (0 tokens)
agent-tribunal traza [sessionId]                 # Inspecciona la traza de deliberación aparte (0 tokens)
agent-tribunal cuestionar [sessionId] "<objeción>" "[agentes]"
agent-tribunal debatir [sessionId] "[agentes]"   # Otra ronda de debate
agent-tribunal destacar                          # Fija un fragmento de un magistrado
agent-tribunal quitar-destacado [sessionId] [id] # Quita un fragmento destacado
agent-tribunal sentencia [sessionId]             # Pide propuesta o redacta sentencia (cierra el caso)
agent-tribunal reabrir [sessionId]               # Reabre un caso cerrado tras la sentencia
agent-tribunal agentes                           # Perfiles, modelos y tiempos
agent-tribunal configurar                        # Añadir, cambiar perfiles o activar modo en vivo
agent-tribunal mcp instalar [claude,codex,agy|todos] [--local|--npx]
```

Añade `--vivo` o `--sin-vivo` a `abrir`, `cuestionar` o `debatir` para activar o desactivar la deliberación en vivo en esa ejecución.

## Referencia de la API HTTP

Disponible cuando corre el visor web:

- `GET /health`
- `GET /api/agentes`
- `GET /api/casos`
- `POST /api/casos` — `{ "topic": "¿SQLite o JSON?", "context": "App local", "debateRounds": 1, "liveThinking": false }` (soporta SSE con `Accept: text/event-stream` / `"stream": true`)
- `GET /api/casos/:sessionId`
- `GET /api/casos/:sessionId/traza` — devuelve la traza de deliberación guardada aparte (`null` si no existe)
- `POST /api/casos/:sessionId/cuestionar` — `{ "objection": "¿Y si hay 500 sesiones?" }` (soporta SSE)
- `POST /api/casos/:sessionId/debatir` — `{ "targetAgents": ["claude", "codex"] }` (soporta SSE)
- `POST /api/casos/:sessionId/destacados` — `{ "round": 1, "agent": "claude", "text": "fragmento", "note": "opcional" }`
- `DELETE /api/casos/:sessionId/destacados/:highlightId`
- `POST /api/casos/:sessionId/sentencia/proponer` — `{ "agent": "claude" }`
- `POST /api/casos/:sessionId/sentencia` — `{ "round": 1, "summary": "Decisión final", "reasoning": "opcional", "dissents": "opcional" }`
- `POST /api/casos/:sessionId/reabrir` — reabre un caso cerrado tras la sentencia

## Estabilidad (`0.x`)

En la serie `0.x` se consideran contratos estables los comandos de la CLI (`abrir`, `listar`, `ver`, `cuestionar`, `debatir`, `destacar`, `quitar-destacado`, `sentencia`, `agentes`, `configurar`), las herramientas MCP, las rutas `/api/casos` y `/api/agentes`, y el formato de actas en JSON/Markdown (con migración automática de campos antiguos). Los cambios internos del visor o de mensajes de consola pueden evolucionar entre versiones menores.

## Arquitectura

```text
src/
├── agents/                     # Conectores: claude, codex, agy, opencode, ollama y mock
├── sessions/                   # Actas en disco (JSON + Markdown) y armado de prompts
├── engine/tribunalEngine.js    # Motor central compartido por CLI, web y MCP
├── api/                        # Visor web (index.html, app.css, app.js) y API Express
├── config/                     # Configuración, catálogo de modelos y editor interactivo
├── mcp/server.js               # Servidor MCP por stdio, sin dependencias extra
├── openCaseWizard.js           # Asistente interactivo de apertura con borrador persistente
├── terminal.js                 # Menús, spinner y formato de la terminal
└── index.js                    # Entrada de la CLI
```

## Licencia

[MIT](LICENSE)
