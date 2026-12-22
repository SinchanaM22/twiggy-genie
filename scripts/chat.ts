import readline from "node:readline/promises";
import { GenieSession, connectMcp } from "../src/agent.js";
import { openAiCompatible } from "../src/llm.js";

const url = process.env.TWIGGY_URL ?? "http://localhost:3000";
const prof = { diet: process.env.DIET ?? "veg", allergens: (process.env.ALLERGENS ?? "peanut").split(",").filter(Boolean), city: process.env.CITY ?? "Bengaluru", budget: 500 };
const { token } = await (await fetch(url + "/api/eval/token", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(prof) })).json() as any;
const session = await new GenieSession(openAiCompatible(), await connectMcp(url, token)).init();
console.log("Profile:", prof, "\nType a request (Ctrl+C to quit)\n");
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
for (;;) {
  const q = await rl.question("you> ");
  const r = await session.send(q, (e) => { if (e.type === "tool_call") console.log(`  ⚙ ${e.name}(${JSON.stringify(e.args)})`); if (e.type === "blocked") console.log(`  ⛔ ${e.name}: ${e.reason}`); });
  console.log("genie> " + r.reply + "\n");
}
