// Gera github-metrics.svg com dados agregados (repos públicos + privados) da conta.
// Usa apenas a API do GitHub com um token fine-grained somente leitura. Sem dependências.
// Nenhum nome de repositório privado é escrito no SVG: só totais e linguagens.
import { writeFileSync } from "node:fs";

const TOKEN = process.env.METRICS_TOKEN;
const USER = process.env.METRICS_USER || "isacna";
const OUT = process.env.METRICS_OUT || "github-metrics.svg";
const IGNORED = new Set(["HTML", "CSS", "SCSS", "Dockerfile", "Shell", "PowerShell", "Batchfile", "Makefile"]);
const MAX_LANGS = 8;

if (!TOKEN) {
  console.error("METRICS_TOKEN não definido");
  process.exit(1);
}

const headers = {
  Authorization: `Bearer ${TOKEN}`,
  Accept: "application/vnd.github+json",
  "X-GitHub-Api-Version": "2022-11-28",
  "User-Agent": "profile-metrics",
};

async function rest(url) {
  const res = await fetch(url.startsWith("http") ? url : `https://api.github.com${url}`, { headers });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} em ${url}`);
  return { data: await res.json(), link: res.headers.get("link") };
}

async function paginate(url) {
  const all = [];
  let next = url;
  while (next) {
    const { data, link } = await rest(next);
    all.push(...data);
    next = link?.match(/<([^>]+)>;\s*rel="next"/)?.[1];
  }
  return all;
}

// Contribuições: usa a visão pública do perfil (CONTRIB_TOKEN = GITHUB_TOKEN do Actions),
// que inclui as contribuições privadas anonimizadas, inclusive em organizações.
// O token fine-grained só enxerga a própria conta e subestimaria esse número.
const CONTRIB_TOKEN = process.env.CONTRIB_TOKEN || TOKEN;

async function graphql(query, variables) {
  const res = await fetch("https://api.github.com/graphql", {
    method: "POST",
    headers: { ...headers, Authorization: `Bearer ${CONTRIB_TOKEN}` },
    body: JSON.stringify({ query, variables }),
  });
  const body = await res.json();
  if (!res.ok || body.errors) throw new Error(JSON.stringify(body.errors ?? body));
  return body.data;
}

const repos = (await paginate("/user/repos?affiliation=owner&per_page=100")).filter(
  (r) => !r.fork && !r.archived && r.owner.login.toLowerCase() === USER.toLowerCase(),
);

const langBytes = {};
for (const repo of repos) {
  const { data } = await rest(`/repos/${repo.full_name}/languages`);
  for (const [lang, bytes] of Object.entries(data)) {
    if (!IGNORED.has(lang)) langBytes[lang] = (langBytes[lang] ?? 0) + bytes;
  }
}
const totalBytes = Object.values(langBytes).reduce((a, b) => a + b, 0) || 1;
const langs = Object.entries(langBytes)
  .sort((a, b) => b[1] - a[1])
  .filter(([, bytes]) => bytes / totalBytes >= 0.01)
  .slice(0, MAX_LANGS)
  .map(([name, bytes]) => ({ name, pct: (bytes / totalBytes) * 100 }));

let contributions = null;
try {
  const data = await graphql(
    `query($login: String!) { user(login: $login) { contributionsCollection {
      contributionCalendar { totalContributions }
      totalCommitContributions restrictedContributionsCount totalPullRequestContributions
    } } }`,
    { login: USER },
  );
  const c = data.user.contributionsCollection;
  contributions = {
    total: c.contributionCalendar.totalContributions,
    private: c.restrictedContributionsCount,
    prs: c.totalPullRequestContributions,
  };
} catch (err) {
  console.warn("Contribuições indisponíveis:", err.message);
}

const stats = [
  ["Repositórios", repos.length],
  ["Privados", repos.filter((r) => r.private).length],
  ...(contributions
    ? [
        ["Contribuições/ano", contributions.total],
        ["Privadas/ano", contributions.private],
      ]
    : []),
];

// Cores de linguagens (subset do linguist), demais caem no fallback.
const COLORS = {
  TypeScript: "#3178c6", JavaScript: "#f1e05a", Go: "#00ADD8", Python: "#3572A5", Java: "#b07219",
  "C#": "#178600", PHP: "#4F5D95", Vue: "#41b883", Svelte: "#ff3e00", Dart: "#00B4AB", Kotlin: "#A97BFF",
  Rust: "#dea584", C: "#555555", "C++": "#f34b7d", Lua: "#000080", Ruby: "#701516", Prisma: "#0c344b",
  "Jupyter Notebook": "#DA5B0B", Astro: "#ff5a03", MDX: "#fcb32c", SQL: "#e38c00", PLpgSQL: "#336790",
};
const FALLBACK = ["#bd93f9", "#ff79c6", "#8be9fd", "#50fa7b", "#ffb86c", "#f1fa8c"];
const color = (name, i) => COLORS[name] ?? FALLBACK[i % FALLBACK.length];
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fmt = (n) => n.toLocaleString("pt-BR");

const W = 495;
const PAD = 25;
const BAR_W = W - PAD * 2;
const statsY = 60;
const barY = statsY + 62;
const listY = barY + 32;
const rows = Math.ceil(langs.length / 2);
const H = listY + rows * 24 + 12;

let x = PAD;
const segments = langs
  .map((l, i) => {
    const w = (l.pct / 100) * BAR_W;
    const seg = `<rect x="${x.toFixed(2)}" y="${barY}" width="${w.toFixed(2)}" height="8" fill="${color(l.name, i)}"/>`;
    x += w;
    return seg;
  })
  .join("");

const statCols = stats
  .map(([label, value], i) => {
    const cx = PAD + (i * BAR_W) / stats.length;
    return `<g transform="translate(${cx.toFixed(1)},${statsY})">
      <text class="value" y="0">${fmt(value)}</text>
      <text class="label" y="20">${esc(label)}</text></g>`;
  })
  .join("");

const langList = langs
  .map((l, i) => {
    const col = i % 2;
    const row = Math.floor(i / 2);
    const lx = PAD + col * (BAR_W / 2);
    const ly = listY + row * 24;
    return `<g transform="translate(${lx},${ly})">
      <circle cx="5" cy="-4" r="5" fill="${color(l.name, i)}"/>
      <text class="lang" x="16" y="0">${esc(l.name)} <tspan class="pct">${l.pct.toFixed(1)}%</tspan></text></g>`;
  })
  .join("");

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Métricas do GitHub de ${esc(USER)}">
  <style>
    text { font-family: 'Segoe UI', Ubuntu, 'Helvetica Neue', Sans-Serif; }
    .title { font-size: 18px; font-weight: 600; fill: #ff6e96; }
    .value { font-size: 22px; font-weight: 700; fill: #f8f8f2; }
    .label { font-size: 11.5px; fill: #79dafa; }
    .section { font-size: 13px; font-weight: 600; fill: #ff6e96; }
    .lang { font-size: 13px; fill: #f8f8f2; }
    .pct { fill: #a5a5b7; }
  </style>
  <rect x="0.5" y="0.5" rx="4.5" width="${W - 1}" height="${H - 1}" fill="#282a36" stroke="#e4e2e2" stroke-opacity="0"/>
  <text class="title" x="${PAD}" y="35">Métricas do GitHub (inclui privados)</text>
  ${statCols}
  <text class="section" x="${PAD}" y="${barY - 10}">Linguagens mais usadas</text>
  <clipPath id="bar"><rect x="${PAD}" y="${barY}" width="${BAR_W}" height="8" rx="4"/></clipPath>
  <g clip-path="url(#bar)">${segments}</g>
  ${langList}
</svg>
`;

writeFileSync(OUT, svg);
console.log(`OK: ${repos.length} repositórios, ${langs.length} linguagens, contribuições: ${contributions ? "sim" : "não"}`);
