import { buildApp } from "./app.js";
import { createDb } from "./db.js";
import { Service } from "./service.js";

const svc = new Service(createDb(process.env.DB_PATH ?? "./var/twiggy.db"));
const port = Number(process.env.PORT ?? 3000);
buildApp(svc).listen(port, () => console.log(`Twiggy API + MCP listening on :${port}  (MCP endpoint: /mcp)`));
