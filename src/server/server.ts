import http from "node:http";
import next from "next";
import { createApp } from "./index.js";
import { attachWebSocketHub } from "./modules/ws/index.js";

const dev = process.env.NODE_ENV !== "production";
const port = Number(process.env.PORT ?? 3000);

async function main() {
  const nextApp = next({ dev });
  const handle = nextApp.getRequestHandler();
  await nextApp.prepare();

  const app = createApp();

  // Delegate non-API, non-WS HTTP requests to Next.js
  app.all("*splat", (req, res) => {
    return handle(req, res);
  });

  const server = http.createServer(app);
  attachWebSocketHub(server);

  server.listen(port, () => {
    console.log(`Krikbuzz Live listening on http://localhost:${port}`);
  });
}

main().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
