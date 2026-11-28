import { TribunalEngine } from "../engine/tribunalEngine.js";
import { SessionStore } from "../sessions/sessionStore.js";
import { loadConfig } from "./loadConfig.js";

export async function loadRuntime() {
  const config = await loadConfig();
  const store = new SessionStore(config.sessionsDir);
  return { config, store, engine: new TribunalEngine({ config, store }) };
}
