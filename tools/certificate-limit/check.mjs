// Opens each page of make.cs in a real browser and checks which ones it takes. A browser that refuses a certificate
// never sends the request, so what reaches these servers is what the device took.
// node check.mjs <folder> <command that opens a page; {url} is the address>
import { spawn } from "node:child_process";
import fs from "node:fs";
import https from "node:https";
import path from "node:path";

const [folder, ...command] = process.argv.slice(2);
const cases = JSON.parse(fs.readFileSync(path.join(folder, "cases.json"), "utf8")), taken = new Set();
const servers = cases.map(c => https.createServer({ cert: c.cert, key: c.key }, (request, response) => { taken.add(c.name); response.end("<title>taken</title>taken"); }).listen(c.port, "0.0.0.0"));
let said = "";
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const open = url => new Promise(resolve => {
  const child = spawn(command[0], command.slice(1).map(a => a.replace("{url}", url)), { stdio: ["ignore", "pipe", "pipe"], timeout: 60000 });
  said = ""; for (const from of [child.stdout, child.stderr]) from.on("data", d => { said = (said + d).slice(-1500); });
  child.on("close", resolve); child.on("error", error => { console.error(error.message); resolve(); });
});
let bad = 0;
for (const c of cases) {
  // One that is refused gets more time than any that was taken needs.
  for (let tries = 0; tries < (c.taken ? 4 : 2) && !taken.has(c.name); tries++) { await open(`https://${c.host}:${c.port}/`); for (let i = 0; i < 16 && !taken.has(c.name); i++) await sleep(500); }
  const right = taken.has(c.name) === c.taken;
  if (!right) { bad++; console.log(said); }
  console.log(`${right ? "PASS" : "FAIL"} ${c.name}: ${taken.has(c.name) ? "taken" : "refused"}`);
}
for (const server of servers) { server.close(); server.closeAllConnections(); }
process.exit(bad ? 1 : 0);
