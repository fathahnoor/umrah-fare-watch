// Node entry for configuration: resolves filesystem paths, then delegates to
// the runtime-neutral builder in configCore.ts (shared with the Worker).
import path from "node:path";
import { fileURLToPath } from "node:url";
import { buildConfig, type AppConfig } from "./configCore.js";

export { buildConfig, parseOriginList, type AppConfig, type EnvLike } from "./configCore.js";

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return buildConfig(env, {
    dbPath: env.DB_PATH ?? path.resolve(process.cwd(), "data", "umrah-fare-watch.db"),
    publicDir: env.PUBLIC_DIR ?? path.resolve(here, "ui", "public"),
  });
}
