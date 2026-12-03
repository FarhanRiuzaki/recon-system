import { createApp } from "./app";
import { startJanitor } from "./db/janitor";
import { API_IDLE_TIMEOUT_SECONDS, config } from "./kernel/config";
import { client } from "./kernel/db";
import { unexpected } from "./kernel/errors";
import { log } from "./kernel/log";
import { closeStaging } from "./modules/imports";
import { callsLogged } from "./modules/integrations";

const { API_HOST, API_PORT, NODE_ENV, MAIL_TRANSPORT } = config();
if (NODE_ENV === "production" && MAIL_TRANSPORT === "log") log.warn("ALLOW_MAIL_LOG: production runs with MAIL_TRANSPORT=log; no mail is sent (trial only)");
const app = createApp();
// `error`: the last resort for anything the app's own handlers let through (Bun's default page would show it).
// `idleTimeout`: past the web's longest wait for a quiet answer (a minute), so Bun never cuts it at its default 10 s.
const server = Bun.serve({ hostname: API_HOST, port: API_PORT, idleTimeout: API_IDLE_TIMEOUT_SECONDS, fetch: (r) => app.handle(r), error: (e) => unexpected(e) });
log.info({ url: server.url.href }, "api listening");
const stopJanitor = startJanitor();

let stopping = false;
/** Stop the janitor and accepting; let its run and the requests in flight (max 10 s) end; close the pool; exit 0. */
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  log.info({ signal }, "shutting down");
  // The janitor's run in flight and the requests in flight both end before the pool closes.
  await Promise.all([stopJanitor(), Promise.race([server.stop(), Bun.sleep(10_000).then(() => server.stop(true))])]);
  await callsLogged(); // the call rows of the last requests are written before the pool closes
  await closeStaging();
  await client.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
