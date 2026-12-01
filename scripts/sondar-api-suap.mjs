// Sonda a API do SUAP com a sua conta, no seu computador. Não imprime nenhum dado pessoal:
// só códigos de resposta, nomes de campos e quanto tempo o acesso dura.
// Uso: node scripts/sondar-api-suap.mjs
import { createInterface } from "node:readline";

const BASE = "https://suap.ifsp.edu.br";

const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
let muted = false;
const write = rl._writeToOutput.bind(rl);
rl._writeToOutput = (s) => {
  if (!muted) write(s);
};
const lines = rl[Symbol.asyncIterator]();
async function ask(question, hidden = false) {
  process.stdout.write(question);
  muted = hidden;
  const { value } = await lines.next();
  muted = false;
  if (hidden) process.stdout.write("\n");
  return value ?? "";
}

const shape = (v) =>
  Array.isArray(v)
    ? `lista(${v.length})${v[0] && typeof v[0] === "object" ? ` campos: ${Object.keys(v[0]).join(", ")}` : ""}`
    : v && typeof v === "object"
      ? `campos: ${Object.keys(v).join(", ")}${Array.isArray(v.results) && v.results[0] ? ` | results[0]: ${Object.keys(v.results[0]).join(", ")}` : ""}`
      : typeof v;

const username = (await ask("Matrícula do SUAP: ")).trim();
const password = await ask("Senha (não aparece na tela): ", true);
rl.close();
const login = await fetch(`${BASE}/api/v2/autenticacao/token/`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ username, password }),
});
const tokens = await login.json().catch(() => ({}));
console.log(`\nlogin: ${login.status} ${shape(tokens)}`);
const access = tokens.access ?? tokens.token;
if (!access) process.exit(1);
for (const [name, jwt] of Object.entries({ access, refresh: tokens.refresh })) {
  if (!jwt) continue;
  try {
    const p = JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString());
    console.log(`${name}: dura ${Math.round((p.exp - (p.iat ?? Date.now() / 1000)) / 60)} min`);
  } catch {
    console.log(`${name}: não é JWT`);
  }
}

const year = new Date().getFullYear();
const term = new Date().getMonth() >= 6 ? 2 : 1;
const paths = [
  "/api/eu/",
  "/api/v2/autenticacao/token/refresh/",
  "/api/v2/minhas-informacoes/meus-dados/",
  "/api/v2/minhas-informacoes/meus-periodos-letivos/",
  `/api/v2/minhas-informacoes/boletim/${year}/${term}/`,
  `/api/v2/minhas-informacoes/turmas-virtuais/${year}/${term}/`,
  "/api/ensino/meus-dados-aluno/",
  "/api/ensino/meus-periodos-letivos/",
  `/api/ensino/meu-boletim/${year}/${term}/`,
  `/api/ensino/disciplinas/${year}.${term}/`,
  `/api/ensino/diarios/${year}.${term}/`,
  `/api/ensino/minhas-turmas-virtuais/${year}/${term}/`,
  "/api/ensino/minhas-proximas-avaliacoes/",
  "/api/rh/eu/",
  "/api/rh/meus-dados/",
  "/api/edu/meus-dados/",
];
for (const scheme of ["Bearer", "JWT"]) {
  console.log(`\nAuthorization: ${scheme}`);
  for (const path of paths) {
    const res = await fetch(`${BASE}${path}`, {
      headers: { authorization: `${scheme} ${access}` },
    });
    const body = res.headers.get("content-type")?.includes("json")
      ? await res.json().catch(() => null)
      : null;
    console.log(`${res.status}  ${path}${body ? `  ${shape(body)}` : ""}`);
  }
}
const refresh = await fetch(`${BASE}/api/v2/autenticacao/token/refresh/`, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ refresh: tokens.refresh ?? "" }),
});
console.log(`\nrenovar acesso: ${refresh.status}`);
