try {
  require("dotenv").config();
} catch (_) {}

const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const cors = require("cors");
const path = require("path");
const os = require("os");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" } });

app.use(cors());
app.use(express.json({ limit: "5mb" }));

// ── License guard ──────────────────────────────────────────────────────
const license = require("./license");

function licenseBlockedPage(status) {
  return `<!doctype html>
<html><head><meta charset="utf-8" /><title>License Required</title>
<style>
  body{background:#0f172a;color:#e2e8f0;font-family:system-ui,Segoe UI,Arial,sans-serif;
       display:flex;align-items:center;justify-content:center;height:100vh;margin:0}
  .card{background:#1e293b;padding:32px 40px;border-radius:14px;max-width:460px;
        box-shadow:0 10px 40px rgba(0,0,0,.4)}
  h1{font-size:20px;margin:0 0 12px}
  code{background:#0f172a;padding:6px 10px;border-radius:6px;display:inline-block;
       margin:8px 0;font-size:15px;letter-spacing:1px;color:#38bdf8}
  input{width:100%;padding:10px;border-radius:8px;border:1px solid #334155;
        background:#0f172a;color:#e2e8f0;margin-top:10px;box-sizing:border-box}
  button{margin-top:12px;padding:10px 16px;border:0;border-radius:8px;background:#2563eb;
         color:#fff;cursor:pointer;font-weight:600}
  button:hover{background:#1d4ed8}
  p{line-height:1.5;color:#94a3b8;font-size:14px}
  #msg{margin-top:10px;font-size:13px}
</style></head>
<body>
  <div class="card">
    <h1>🔒 Trial period has ended</h1>
    <p>This is a trial copy of Cricket OBS Studio. The 3-day free trial for this
    computer has expired. Please send the Machine ID below to the developer to
    receive your permanent license key.</p>
    <code>${status.machineId}</code>
    <p>Already have a license key? Paste it below:</p>
    <input id="key" placeholder="Paste license key here" />
    <button onclick="activate()">Activate</button>
    <div id="msg"></div>
  </div>
  <script>
    async function activate() {
      const key = document.getElementById('key').value.trim();
      const msg = document.getElementById('msg');
      msg.textContent = 'Checking...';
      const res = await fetch('/api/license/activate', {
        method: 'POST', headers: {'Content-Type': 'application/json'},
        body: JSON.stringify({ key })
      });
      const data = await res.json();
      if (data.ok) {
        msg.style.color = '#4ade80';
        msg.textContent = 'Activated! Reloading...';
        setTimeout(() => location.reload(), 800);
      } else {
        msg.style.color = '#f87171';
        msg.textContent = data.error || 'Activation failed.';
      }
    }
  </script>
</body></html>`;
}

app.get("/license", (req, res) => {
  const status = license.getStatus();
  res.send(licenseBlockedPage(status));
});

app.get("/api/license/status", (req, res) => {
  res.json(license.getStatus());
});

app.post("/api/license/activate", (req, res) => {
  const { key } = req.body || {};
  res.json(license.activate(key));
});

app.use((req, res, next) => {
  if (req.path.startsWith("/license") || req.path.startsWith("/api/license")) {
    return next();
  }
  const status = license.getStatus();
  if (status.licensed || status.trial) return next();
  res.status(403).send(licenseBlockedPage(status));
});
// ───────────────────────────────────────────────────────────────────────

app.use(express.static(path.join(__dirname, "public")));

const ZONE_ANGLES = [
  { regex: /straight|down the ground|bowler/i, angle: 0 },
  { regex: /long off/i, angle: 25 },
  { regex: /mid off/i, angle: 35 },
  { regex: /extra cover/i, angle: 55 },
  { regex: /cover point|deep cover|cover/i, angle: 75 },
  { regex: /backward point|point/i, angle: 100 },
  { regex: /third man|gully|slip/i, angle: 135 },
  { regex: /fine leg|behind square|wicketkeeper|keeper/i, angle: 215 },
  { regex: /backward square/i, angle: 245 },
  { regex: /square leg/i, angle: 265 },
  { regex: /midwicket|mid-wicket/i, angle: 300 },
  { regex: /long on|cow corner/i, angle: 330 },
  { regex: /mid on/i, angle: 342 },
];

function getShotAngle(commentary = "") {
  for (const z of ZONE_ANGLES) {
    if (z.regex.test(commentary)) {
      return z.angle + Math.floor(Math.random() * 12 - 6);
    }
  }
  return Math.floor(Math.random() * 360);
}

function getLocalIp() {
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === "IPv4" && !net.internal) {
        return net.address;
      }
    }
  }
  return "localhost";
}

function cleanDisplayName(raw = "") {
  return String(raw || "")
    .replace(/\|?\s*\b(IMPACT|SUB|BATTING)\b/gi, "")
    .replace(/\s+/g, " ")
    .trim();
}

function normalizePlayerKey(raw = "") {
  return cleanDisplayName(raw)
    .replace(/\*|\(c\)|\(wk\)/gi, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function detectWicketAction(text = "") {
  const s = String(text).toLowerCase();
  if (/hit\s*wicket|hit\s*wkt/.test(s))
    return { action: "HIT_WICKET", label: "HIT WICKET!" };
  if (/run\s*out|runout/.test(s))
    return { action: "RUN_OUT", label: "RUN OUT!" };
  if (/caught|catch|c\s+&|c\s+[a-z]/.test(s))
    return { action: "CAUGHT", label: "CAUGHT OUT!" };
  if (/lbw/.test(s)) return { action: "LBW", label: "OUT! LBW" };
  if (/stump/.test(s)) return { action: "STUMPED", label: "STUMPED OUT!" };
  return { action: "BOWLED", label: "WICKET!" };
}

function parseOversToBalls(oversStr = "0.0") {
  const clean = String(oversStr || "0.0").replace(/[()]/g, "").trim();
  const [ov, b] = clean.split(".").map((n) => Number(n) || 0);
  return ov * 6 + b;
}

function extractMatchKey(incoming = {}) {
  if (incoming.matchKey) return String(incoming.matchKey).trim().toLowerCase();
  const title = String(incoming.title || "");
  const m = title.match(/\b([A-Z0-9-]{2,8})\s+vs\.?\s+([A-Z0-9-]{2,8})\b/i);
  if (m) return [m[1].toUpperCase(), m[2].toUpperCase()].sort().join("_VS_");
  return "";
}

function computeProjectedScore(
  runs,
  oversStr,
  crrStr,
  title = "",
  status = "",
) {
  const cleanOv = String(oversStr || "0.0").replace(/[()]/g, "");
  const [ovPart, ballPart] = cleanOv.split(".");
  const bowledOvers = (Number(ovPart) || 0) + (Number(ballPart) || 0) / 6;
  const curRuns = Number(runs) || 0;
  const crr = Number(crrStr) || (bowledOvers > 0 ? curRuns / bowledOvers : 0);
  if (bowledOvers <= 0 || crr <= 0) return null;

  const isMultiDay =
    /test|day \d|trail|lead|session|stumps|trophy|first class/i.test(
      `${title} ${status}`,
    );
  const isODI =
    !isMultiDay && (bowledOvers > 20 || /odi|one day|list a|50/i.test(title));

  let targetOvers = 20;
  let label = "20 Overs";
  if (isMultiDay) {
    targetOvers = Math.ceil((bowledOvers + 15) / 5) * 5;
    label = `${targetOvers} Overs`;
  } else if (isODI) {
    targetOvers = 50;
    label = "50 Overs";
  }

  const rem = Math.max(targetOvers - bowledOvers, 0);
  const rates = [crr, crr + 1, crr + 2, crr + 3];
  const headers = rates.map((r, i) =>
    i === 0 ? `${r.toFixed(2)}*` : r.toFixed(2),
  );
  const values = rates.map((r) => String(Math.round(curRuns + rem * r)));

  return { headers, rows: [{ overs: label, values }] };
}

function upsertLiveBowler(bowlingCard, liveBowler) {
  if (!liveBowler || !liveBowler.name || liveBowler.name === "Bowler")
    return bowlingCard;
  const fig = String(liveBowler.figures || "");
  const m = fig.match(/(\d+)\s*[-/]\s*(\d+)\s*\(([\d.]+)\)/);
  if (!m) return bowlingCard;

  const entry = {
    name: cleanDisplayName(liveBowler.fullName || liveBowler.name),
    wickets: m[1],
    runs: m[2],
    overs: m[3],
    maidens: "0",
    econ: liveBowler.econ || "0.00",
    photo: liveBowler.photo || "",
    jersey: liveBowler.jersey || "",
  };

  const list = [...(bowlingCard || [])];
  const lastWord = entry.name.toLowerCase().split(" ").pop();
  const idx = list.findIndex((b) => b.name.toLowerCase().includes(lastWord));
  if (idx >= 0) {
    list[idx] = {
      ...list[idx],
      ...entry,
      maidens: list[idx].maidens || "0",
      photo: entry.photo || list[idx].photo || "",
      jersey: entry.jersey || list[idx].jersey || "",
    };
  } else {
    list.unshift(entry);
  }
  return list.slice(0, 11);
}

let autoPopupTimers = [];
let isAutoPopup = false;
let baseBoard = "none";
let lastOverAutoTriggered = "";
let activeMatchKey = "";
let lastEmittedHash = "";

function clearAutoTimers() {
  autoPopupTimers.forEach((t) => clearTimeout(t));
  autoPopupTimers = [];
  isAutoPopup = false;
}

function emitState(force = false) {
  const { lastUpdated, liveSyncedAt, scorecardSyncedAt, ...stableState } = state;
  const hash = JSON.stringify(stableState);
  if (!force && hash === lastEmittedHash) return;
  lastEmittedHash = hash;
  io.emit("state_update", state);
}

const playerProfileCache = new Map();

function stripTags(html = "") {
  return html
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
}

function parseCrexPlayerHtml(html) {
  const cleanHtml = html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ");

  const text = stripTags(cleanHtml);

  const age = text.match(/\b(\d{2}\s*yrs)\b/i)?.[1] || "";
  const style =
    text.match(
      /\b(?:Left|Right)\s*Handed\s*(?:Batter|Batsman|Bowler|All[- ]?Rounder)\b/i,
    )?.[0] || "";
  const ranking =
    text.match(
      /#\d+\s+(?:Batter|Bowler|All[- ]?Rounder)\s+in\s+(?:Test|ODI|T20I?)/i,
    )?.[0] || "";

  const recentBatting = [];
  const batFormRegex =
    /(\d+\s*\(\d+\)\s*\*?)\s+(vs\s+[A-Za-z0-9\- ]+,\s*[A-Za-z0-9 \-]{2,18})/gi;
  let m;
  while ((m = batFormRegex.exec(text)) !== null && recentBatting.length < 6) {
    recentBatting.push({ score: m[1].trim(), vs: m[2].trim() });
  }

  const recentBowling = [];
  const bowlFormRegex =
    /(\d+-\d+)\s+(vs\s+[A-Za-z0-9\- ]+,\s*[A-Za-z0-9 \-]{2,18})/gi;
  while ((m = bowlFormRegex.exec(text)) !== null && recentBowling.length < 6) {
    recentBowling.push({ fig: m[1].trim(), vs: m[2].trim() });
  }

  const careerBatting = [];
  const careerBowling = [];
  const tableMatches = cleanHtml.match(/<table[\s\S]*?<\/table>/gi) || [];

  tableMatches.forEach((tbl) => {
    const rows = (tbl.match(/<tr[\s\S]*?<\/tr>/gi) || []).map((tr) =>
      (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map((cell) =>
        stripTags(cell),
      ),
    );
    if (rows.length < 2) return;

    const headStr = rows[0].join(" ");
    const isBatTable = /Format/i.test(headStr) && /100s|HS/i.test(headStr);
    const isBowlTable = /Format/i.test(headStr) && /Econ|Best|5W/i.test(headStr);

    if (isBatTable && !careerBatting.length) {
      rows.slice(1).forEach((c) => {
        if (c.length >= 8 && c[0]) {
          careerBatting.push({
            format: c[0],
            mat: c[1],
            inn: c[2],
            r: c[3],
            hundreds: c[4],
            fifties: c[5],
            hs: c[6],
            sr: c[7],
            avg: c[8] || "-",
          });
        }
      });
    } else if (isBowlTable && !careerBowling.length) {
      rows.slice(1).forEach((c) => {
        if (c.length >= 7 && c[0]) {
          careerBowling.push({
            format: c[0],
            mat: c[1],
            inn: c[2],
            w: c[3],
            econ: c[4],
            avg: c[5],
            best: c[6],
            w3: c[7] || "0",
            w5: c[8] || "0",
            sr: c[9] || "-",
          });
        }
      });
    }
  });

  return {
    age,
    style,
    ranking,
    recentBatting,
    recentBowling,
    careerBatting,
    careerBowling,
  };
}

async function fetchCrexCareer(profileUrl) {
  if (!profileUrl) return null;
  const fullUrl = profileUrl.startsWith("http")
    ? profileUrl
    : `https://crex.com${profileUrl}`;
  if (playerProfileCache.has(fullUrl)) return playerProfileCache.get(fullUrl);

  try {
    const res = await fetch(fullUrl, {
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        Accept: "text/html,application/xhtml+xml",
      },
    });
    if (!res.ok) return null;
    const html = await res.text();
    const parsed = parseCrexPlayerHtml(html);
    if (
      parsed.careerBatting.length ||
      parsed.careerBowling.length ||
      parsed.recentBatting.length ||
      parsed.recentBowling.length
    ) {
      playerProfileCache.set(fullUrl, parsed);
    }
    return parsed;
  } catch (err) {
    console.log("[Profile Fetch Error]", err.message);
    return null;
  }
}

let state = {
  customFlags: { team1: "", team2: "" },
  customColors: { bat: "", bowl: "" },
  customGradient: { enabled: false, c1: "#1d4ed8", c2: "#0f172a" },
  playerPhotos: {},
  theme: "fullscreen",
  activePopup: "none",
  spotlightPlayer: null,
  opponentInfo: { name: "OPP", score: "BOWL", prevScore: "" },
  prediction: {
    title: "MATCH PREDICTION",
    text: "Who will win today? Vote in Live Chat!",
  },
  autoDirector: true,
  autoPlayerPopup: true,
  showWagonWheel: true,
  channelName: "LIVE CRICKET",
  ticker: "Subscribe for Ball-by-Ball Live Coverage & Analysis!",
  lastUpdated: null,
  liveSyncedAt: null,
  scorecardSyncedAt: null,
  matchInfo: {
    allowedTeams: [],
    venue: "",
    toss: "",
    weather: "",
    pitch: "",
    headToHead: null,
    h2hMatches: [],
    teamComparison: [],
    teamForm: [],
    playingXI: {},
  },
  pointsTable: {
    seriesTitle: "",
    headers: ["TEAM", "P", "W", "L", "NR", "NRR", "PTS"],
    rows: [],
    keyStats: [],
    updatedAt: "",
  },
  match: {
    title: "LIVE CRICKET MATCH",
    battingTeam: "LIVE",
    teamLogo: "",
    isPowerplay: false,
    runs: 0,
    wickets: 0,
    overs: "0.0",
    crr: "0.00",
    target: "",
    status: "Waiting for CREX data...",
    ballEvent: "",
    partnership: "",
    lastWicket: "",
    winProb: null,
    commentary: "",
    batsmen: [
      { name: "Batsman 1*", runs: "0", balls: "0", fours: "0", sixes: "0", sr: "0.00" },
      { name: "Batsman 2", runs: "0", balls: "0", fours: "0", sixes: "0", sr: "0.00" },
    ],
    bowler: { name: "Bowler", figures: "0-0 (0.0)", econ: "" },
    recentBalls: [],
    oversTimeline: [],
    projectedScore: null,
    shots: [],
    inningsSummary: [],
    battingCard: [],
    bowlingCard: [],
    fow: [],
    extras: "",
    yetToBat: [],
    teamCards: {},
  },
};

function cachePlayerPhoto(p) {
  if (!p || !p.photo) return;
  const keys = [p.fullName, p.name]
    .filter(Boolean)
    .map((n) => normalizePlayerKey(n));
  keys.forEach((k) => {
    if (k) state.playerPhotos[k] = { photo: p.photo, jersey: p.jersey || "" };
  });
}

function syncAllowedTeams(incoming = {}) {
  const detected = new Set(state.matchInfo.allowedTeams || []);

  if (Array.isArray(incoming.matchTeams)) {
    incoming.matchTeams.forEach((t) => {
      const code = String(t || "").trim().toUpperCase();
      if (code && /^[A-Z0-9-]{2,8}$/.test(code) && code !== "OPP" && code !== "LIVE") {
        detected.add(code);
      }
    });
  }

  const slugSrc = `${incoming.matchKey || ""} ${incoming.title || ""}`;
  const vsMatch = slugSrc.match(/\b([A-Z0-9]{2,8})[\s-]+vs\.?[\s-]+([A-Z0-9]{2,8})\b/i);
  if (vsMatch) {
    detected.add(vsMatch[1].toUpperCase());
    detected.add(vsMatch[2].toUpperCase());
  }

  if (detected.size >= 2) {
    const finalTeams = Array.from(detected).slice(0, 2);
    state.matchInfo.allowedTeams = finalTeams;

    // Immediately prune stale/placeholder keys like "IND" or "TEAM1"
    Object.keys(state.matchInfo.playingXI).forEach((k) => {
      if (!finalTeams.includes(k)) {
        delete state.matchInfo.playingXI[k];
      }
    });
  }
}

// Safely merge Playing XI: cleans names, deduplicates, locks to active 2 teams, never downgrades 11 -> 3
function mergePlayingXIForTeam(teamKeyRaw, incomingList) {
  if (!Array.isArray(incomingList) || !incomingList.length) return;
  const key = String(teamKeyRaw || "").trim().toUpperCase();
  if (!key || key === "OPP" || key === "LIVE" || key === "TEAM1") return;

  const allowed = state.matchInfo.allowedTeams || [];
  if (allowed.length >= 2 && !allowed.includes(key)) return;

  const uniqueIncoming = [];
  const seen = new Set();

  for (const p of incomingList) {
    const cleanName = cleanDisplayName(p?.name || "").replace(/\*/g, "").trim();
    const norm = normalizePlayerKey(cleanName);
    if (!cleanName || !norm || seen.has(norm)) continue;
    seen.add(norm);
    uniqueIncoming.push({
      ...p,
      name: cleanName,
      role: p?.role || "",
      photo: p?.photo || "",
      jersey: p?.jersey || "",
      profileUrl: p?.profileUrl || "",
    });
  }

  if (!uniqueIncoming.length) return;

  const existing = state.matchInfo.playingXI[key] || [];
  if (uniqueIncoming.length >= existing.length || existing.length < 11) {
    const merged = uniqueIncoming.slice(0, 11).map((p) => {
      const pNorm = normalizePlayerKey(p.name);
      const old = existing.find((e) => {
        const eNorm = normalizePlayerKey(e.name);
        if (eNorm === pNorm) return true;
        const ep = eNorm.split(" ");
        const pp = pNorm.split(" ");
        return (
          ep[ep.length - 1] === pp[pp.length - 1] &&
          ep[ep.length - 1].length >= 3 &&
          ep[0]?.[0] === pp[0]?.[0]
        );
      });
      return {
        ...old,
        ...p,
        photo: p.photo || old?.photo || "",
        jersey: p.jersey || old?.jersey || "",
        profileUrl: p.profileUrl || old?.profileUrl || "",
      };
    });
    state.matchInfo.playingXI[key] = merged;
  }

  uniqueIncoming.forEach(cachePlayerPhoto);
}

function resetMatchDataForNewMatch(nextKey) {
  console.log(`[MATCH SWITCH] ${activeMatchKey || "NONE"} -> ${nextKey}`);
  activeMatchKey = nextKey;
  lastOverAutoTriggered = "";
  state.match.inningsSummary = [];
  state.match.battingCard = [];
  state.match.bowlingCard = [];
  state.match.fow = [];
  state.match.yetToBat = [];
  state.match.shots = [];
  state.match.teamCards = {};
  state.matchInfo = {
    allowedTeams: [],
    venue: "",
    toss: "",
    weather: "",
    pitch: "",
    headToHead: null,
    h2hMatches: [],
    teamComparison: [],
    teamForm: [],
    playingXI: {},
  };
}

async function openSpotlight(playerObj, autoCloseMs = 0, popupMode = "player") {
  if (!playerObj) return;
  const cleanName = cleanDisplayName(playerObj.fullName || playerObj.name || "")
    .replace("*", "")
    .trim();
  const cachedPic = state.playerPhotos[normalizePlayerKey(cleanName)] || {};

  clearAutoTimers();
  isAutoPopup = autoCloseMs > 0;

  state.spotlightPlayer = {
    ...playerObj,
    name: cleanName,
    photo: playerObj.photo || cachedPic.photo || "",
    jersey: playerObj.jersey || cachedPic.jersey || "",
    careerLoading: Boolean(playerObj.profileUrl),
    career: null,
  };
  state.activePopup = popupMode;
  emitState(true);

  if (autoCloseMs > 0) {
    const closeTimer = setTimeout(() => {
      if (isAutoPopup && state.activePopup === popupMode) {
        state.activePopup = baseBoard;
        isAutoPopup = false;
        emitState(true);
      }
    }, autoCloseMs);
    autoPopupTimers.push(closeTimer);
  }

  if (playerObj.profileUrl) {
    const career = await fetchCrexCareer(playerObj.profileUrl);
    if (
      (state.activePopup === "player" || state.activePopup === "player_history") &&
      cleanDisplayName(
        state.spotlightPlayer?.fullName || state.spotlightPlayer?.name || "",
      )
        .replace("*", "")
        .trim() === cleanName
    ) {
      state.spotlightPlayer = {
        ...state.spotlightPlayer,
        careerLoading: false,
        career,
      };
      emitState(true);
    }
  }
}

app.get("/", (req, res) => res.redirect("/admin"));
app.get("/overlay", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "overlay.html")),
);
app.get("/pro", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "pro-overlay.html")),
);
app.get("/admin", (req, res) =>
  res.sendFile(path.join(__dirname, "public", "admin.html")),
);
app.get("/api/state", (req, res) => res.json(state));

app.post("/api/points-table", (req, res) => {
  const incoming = req.body || {};
  if (
    (Array.isArray(incoming.rows) && incoming.rows.length) ||
    (Array.isArray(incoming.keyStats) && incoming.keyStats.length)
  ) {
    state.pointsTable = {
      seriesTitle:
        incoming.seriesTitle ||
        state.pointsTable.seriesTitle ||
        state.match.title ||
        "POINTS TABLE",
      headers: incoming.headers?.length
        ? incoming.headers
        : state.pointsTable.headers,
      rows: incoming.rows?.length ? incoming.rows : state.pointsTable.rows,
      keyStats: incoming.keyStats?.length
        ? incoming.keyStats
        : state.pointsTable.keyStats,
      updatedAt: incoming.updatedAt || new Date().toISOString(),
    };
    state.lastUpdated = Date.now();
    emitState();
  }
  res.json({ ok: true });
});

app.post("/api/score", (req, res) => {
  const incoming = req.body;
  if (!incoming) return res.status(400).json({ error: "No data" });

  let eventPayload = null;
  let ballAction = null;

  // 0. POINTS TABLE TAB (/stats) — Routed via Extension Background Worker (Zero CORS Block)
  if (incoming.source === "points_table") {
    if (
      (Array.isArray(incoming.rows) && incoming.rows.length) ||
      (Array.isArray(incoming.keyStats) && incoming.keyStats.length)
    ) {
      state.pointsTable = {
        seriesTitle:
          incoming.seriesTitle ||
          state.pointsTable.seriesTitle ||
          state.match.title ||
          "POINTS TABLE",
        headers: incoming.headers?.length
          ? incoming.headers
          : state.pointsTable.headers,
        rows: incoming.rows?.length ? incoming.rows : state.pointsTable.rows,
        keyStats: incoming.keyStats?.length
          ? incoming.keyStats
          : state.pointsTable.keyStats,
        updatedAt: incoming.updatedAt || new Date().toISOString(),
      };
      state.lastUpdated = Date.now();
      emitState();
    }
    return res.json({ ok: true, source: "points_table" });
  }

  // Only reset when the ACTUAL match URL key changes (never on live score title fluctuations!)
  const incomingKey = extractMatchKey(incoming);
  if (incomingKey) {
    if (!activeMatchKey) {
      activeMatchKey = incomingKey;
    } else if (incomingKey !== activeMatchKey && incoming.source === "live") {
      resetMatchDataForNewMatch(incomingKey);
    }
  }

  // Lock active 2 teams from URL slug / title / matchTeams before merging XI
  syncAllowedTeams(incoming);

  // 1. MATCH INFO + PLAYING XI TAB (/match-details or /info)
  if (incoming.source === "info") {
    if (incoming.venue) state.matchInfo.venue = incoming.venue;
    if (incoming.toss) state.matchInfo.toss = incoming.toss;
    if (incoming.weather) state.matchInfo.weather = incoming.weather;
    if (incoming.pitch) state.matchInfo.pitch = incoming.pitch;
    if (incoming.headToHead) state.matchInfo.headToHead = incoming.headToHead;
    if (incoming.h2hMatches?.length)
      state.matchInfo.h2hMatches = incoming.h2hMatches;
    if (incoming.teamComparison?.length)
      state.matchInfo.teamComparison = incoming.teamComparison;
    if (incoming.teamForm?.length) state.matchInfo.teamForm = incoming.teamForm;

    if (Array.isArray(incoming.playingXI) && incoming.playingXI.length) {
      const fallbackTeam = state.liveSyncedAt ? state.match.battingTeam : "";
      const key = String(incoming.squadTeam || fallbackTeam || "").toUpperCase();
      if (key) mergePlayingXIForTeam(key, incoming.playingXI);
    } else if (
      incoming.playingXIs &&
      typeof incoming.playingXIs === "object"
    ) {
      Object.entries(incoming.playingXIs).forEach(([k, list]) =>
        mergePlayingXIForTeam(k, list),
      );
    }

    state.lastUpdated = Date.now();
    emitState();
    return res.json({ ok: true, source: "info" });
  }

  // 2. SCORECARD TAB
  if (incoming.source === "scorecard") {
    if (incoming.inningsSummary?.length)
      state.match.inningsSummary = incoming.inningsSummary;
    if (incoming.battingCard?.length) {
      state.match.battingCard = incoming.battingCard.map((p) => ({
        ...p,
        name: cleanDisplayName(p.name),
      }));
    }
    if (incoming.bowlingCard?.length) {
      state.match.bowlingCard = incoming.bowlingCard.map((p) => ({
        ...p,
        name: cleanDisplayName(p.name),
      }));
    }
    if (incoming.fow?.length) state.match.fow = incoming.fow;
    if (incoming.extras) state.match.extras = incoming.extras;
    if (incoming.yetToBat?.length) {
      state.match.yetToBat = incoming.yetToBat.map((p) => ({
        ...p,
        name: cleanDisplayName(p.name),
      }));
    }

    const fallbackTeam = state.liveSyncedAt ? state.match.battingTeam : "";
    const teamKey = String(
      incoming.scorecardTeam || fallbackTeam || "",
    ).toUpperCase();

    if (teamKey && teamKey !== "LIVE") {
      const prevCard = state.match.teamCards[teamKey] || {};
      state.match.teamCards[teamKey] = {
        team: teamKey,
        battingCard: state.match.battingCard.length
          ? state.match.battingCard
          : prevCard.battingCard || [],
        bowlingCard: state.match.bowlingCard.length
          ? state.match.bowlingCard
          : prevCard.bowlingCard || [],
        fow: incoming.fow?.length ? incoming.fow : prevCard.fow || [],
        yetToBat: state.match.yetToBat.length
          ? state.match.yetToBat
          : prevCard.yetToBat || [],
        extras: incoming.extras || prevCard.extras || "",
      };

      // Harvest into Playing XI only if we have a valid team key and solid squad list
      const combinedSquad = [
        ...(state.match.battingCard || []).map((p) => ({
          name: p.name,
          role: p.dismissal || "BATTER",
          photo: p.photo || "",
          jersey: p.jersey || "",
          profileUrl: p.profileUrl || "",
        })),
        ...(state.match.yetToBat || []).map((p) => ({
          name: p.name,
          role: p.avg || "BATTER",
          photo: p.photo || "",
          jersey: p.jersey || "",
          profileUrl: p.profileUrl || "",
        })),
      ];
      if (combinedSquad.length >= 6) {
        mergePlayingXIForTeam(teamKey, combinedSquad.slice(0, 11));
      }
    }

    state.scorecardSyncedAt = Date.now();
  } else {
    // 3. LIVE TAB — Stale Background-Tab Protection
    const prevRuns = Number(state.match.runs) || 0;
    const prevWickets = Number(state.match.wickets) || 0;
    const prevBalls = parseOversToBalls(state.match.overs);
    const prevTeam = String(state.match.battingTeam || "").toUpperCase();

    const newRuns = Number(incoming.runs) || 0;
    const newWickets = Number(incoming.wickets) || 0;
    const newOvers = String(incoming.overs || "");
    const newBalls = parseOversToBalls(newOvers);
    const newTeam = String(incoming.battingTeam || "").toUpperCase();

    if (
      state.liveSyncedAt &&
      prevTeam &&
      newTeam === prevTeam &&
      prevBalls > 0 &&
      newBalls < prevBalls &&
      newRuns <= prevRuns &&
      newBalls > 0
    ) {
      return res.json({ ok: true, ignored: "stale_tab" });
    }

    const prevBatsmen = state.match.batsmen || [];
    const prevBowlerName = String(
      state.match.bowler?.fullName || state.match.bowler?.name || "",
    ).trim();
    const prevOvers = String(state.match.overs || "");
    const prevBallEvent = String(state.match.ballEvent || "");
    const newBallEvent = String(incoming.ballEvent || "").trim();
    const runDiff = newTeam === prevTeam ? newRuns - prevRuns : 0;
    const angle = getShotAngle(incoming.commentary);

    let newArrival = null;

    if (state.liveSyncedAt && newTeam === prevTeam) {
      if (newWickets > prevWickets) {
        const wkt = detectWicketAction(
          `${newBallEvent} ${incoming.lastWicket || ""} ${incoming.commentary || ""}`,
        );
        eventPayload = {
          type: "WICKET",
          title: wkt.label,
          subtitle: newBallEvent || incoming.lastWicket || "BATTER OUT",
        };
        ballAction = { action: wkt.action, runs: 0, angle, label: wkt.label };
      } else if (runDiff === 6) {
        eventPayload = {
          type: "SIX",
          title: "MAXIMUM SIX!",
          subtitle: "MASSIVE HIT INTO THE CROWD",
        };
        ballAction = { action: "SIX", runs: 6, angle, label: "SIX!" };
      } else if (runDiff === 4) {
        eventPayload = {
          type: "FOUR",
          title: "CRACKING FOUR!",
          subtitle: "BULLET TO THE BOUNDARY",
        };
        ballAction = { action: "FOUR", runs: 4, angle, label: "FOUR!" };
      } else if (
        /wide|wd/i.test(newBallEvent) &&
        newBallEvent !== prevBallEvent
      ) {
        ballAction = {
          action: "WIDE",
          runs: runDiff || 1,
          angle,
          label: "WIDE BALL",
        };
      } else if (
        /no ball|nb|free hit/i.test(newBallEvent) &&
        newBallEvent !== prevBallEvent
      ) {
        eventPayload = {
          type: "FREEHIT",
          title: "FREE HIT!",
          subtitle: "NO BALL — EXTRA DELIVERY",
        };
        ballAction = {
          action: "NOBALL",
          runs: runDiff || 1,
          angle,
          label: "NO BALL",
        };
      } else if (runDiff > 0 && runDiff <= 3) {
        ballAction = {
          action: `RUN_${runDiff}`,
          runs: runDiff,
          angle,
          label: `+${runDiff} RUN${runDiff > 1 ? "S" : ""}`,
        };
      } else if (prevOvers && newOvers !== prevOvers) {
        ballAction = { action: "DOT", runs: 0, angle, label: "DOT BALL • 0" };
      } else if (
        (newBallEvent === "0" || /^dot$/i.test(newBallEvent)) &&
        newBallEvent !== prevBallEvent
      ) {
        ballAction = { action: "DOT", runs: 0, angle, label: "DOT BALL • 0" };
      } else if (newBallEvent && newBallEvent !== prevBallEvent) {
        const ev = newBallEvent.toUpperCase();
        if (/STOP|ABORT|DEAD/.test(ev)) {
          ballAction = {
            action: "BOWLER_STOPPED",
            runs: 0,
            angle,
            label: "BOWLER STOPPED",
          };
        } else if (/^BALL$|BALL CHALU|IN PLAY/.test(ev)) {
          ballAction = {
            action: "BALL_LIVE",
            runs: 0,
            angle,
            label: "BALL IN PLAY!",
          };
        } else if (/BOUNCER/.test(ev)) {
          ballAction = { action: "BOUNCER", runs: 0, angle, label: "BOUNCER!" };
        } else if (/UMPIRE|REVIEW|DRS|CHECK/.test(ev)) {
          ballAction = {
            action: "THIRD_UMPIRE",
            runs: 0,
            angle,
            label: "THIRD UMPIRE",
          };
        } else if (/^OVER/.test(ev)) {
          ballAction = {
            action: "OVER_END",
            runs: 0,
            angle,
            label: "OVER COMPLETE",
          };
        }
      }

      // 50 / 100 Milestone
      (incoming.batsmen || []).forEach((b) => {
        const cleanName = cleanDisplayName(b.name || "").replace("*", "").trim();
        const oldB = prevBatsmen.find(
          (p) => cleanDisplayName(p.name || "").replace("*", "").trim() === cleanName,
        );
        const oldR = Number(oldB?.runs || 0);
        const curR = Number(b.runs || 0);
        if (oldR < 50 && curR >= 50) {
          eventPayload = {
            type: "MILESTONE",
            title: "HALF CENTURY!",
            subtitle: `${b.fullName || b.name} • ${curR} (${b.balls})`,
          };
        } else if (oldR < 100 && curR >= 100) {
          eventPayload = {
            type: "MILESTONE",
            title: "CENTURY!",
            subtitle: `${b.fullName || b.name} • ${curR} (${b.balls})`,
          };
        }
      });

      // Wagon Wheel Shot Auto-Record
      if (runDiff > 0 && runDiff <= 6) {
        state.match.shots.push({
          runs: runDiff,
          angle,
          batter: incoming.batsmen?.find((b) => b.onStrike)?.name || "",
        });
        if (state.match.shots.length > 60) state.match.shots.shift();
      }

      const isLiveBoardActive =
        state.activePopup === "none" || state.activePopup === "cric_live";
      const cleanNewOvers = newOvers.replace(/[()]/g, "").trim();
      const cleanPrevOvers = prevOvers.replace(/[()]/g, "").trim();

      // Auto New Batsman / New Bowler Intro Card
      if (state.autoPlayerPopup && isLiveBoardActive) {
        const oldBatNames = prevBatsmen
          .map((b) => cleanDisplayName(b.fullName || b.name || "").replace("*", "").trim())
          .filter((n) => n && !/^Batsman \d$/i.test(n));

        if (oldBatNames.length && incoming.batsmen?.length) {
          const arrivedBat = incoming.batsmen.find(
            (b) =>
              !oldBatNames.includes(
                cleanDisplayName(b.fullName || b.name || "").replace("*", "").trim(),
              ),
          );
          if (arrivedBat) {
            newArrival = {
              ...arrivedBat,
              role: "NEW BATTER AT CREASE",
              isBowler: false,
            };
          }
        }

        const curBowlerName = cleanDisplayName(
          incoming.bowler?.fullName || incoming.bowler?.name || "",
        );
        if (
          !newArrival &&
          prevBowlerName &&
          prevBowlerName !== "Bowler" &&
          curBowlerName &&
          curBowlerName !== "Bowler" &&
          curBowlerName !== prevBowlerName
        ) {
          newArrival = {
            ...incoming.bowler,
            role: "NEW BOWLER INTO ATTACK",
            isBowler: true,
          };
        }
      }

      // Auto-Director (Innings End & Over-End Slides)
      if (state.autoDirector && !newArrival) {
        const isInningsEnd =
          (newWickets === 10 && prevWickets < 10) ||
          /innings break|won by|match tied|stumps|lunch|tea/i.test(
            incoming.status || "",
          );

        const isOverComplete =
          (cleanNewOvers.endsWith(".0") &&
            cleanNewOvers !== "0.0" &&
            cleanPrevOvers &&
            cleanPrevOvers !== cleanNewOvers) ||
          (/^OVER$/i.test(newBallEvent) &&
            cleanNewOvers &&
            cleanNewOvers !== lastOverAutoTriggered);

        if (isInningsEnd && state.activePopup !== "innings_summary") {
          clearAutoTimers();
          state.activePopup = "innings_summary";
        } else if (isLiveBoardActive && isOverComplete) {
          lastOverAutoTriggered = cleanNewOvers;
          clearAutoTimers();
          isAutoPopup = true;
          state.activePopup = "partnership";

          const t1 = setTimeout(() => {
            if (isAutoPopup && state.activePopup === "partnership") {
              state.activePopup = "innings_summary";
              emitState(true);
            }
          }, 10000);

          const t2 = setTimeout(() => {
            if (isAutoPopup && state.activePopup === "innings_summary") {
              state.activePopup = baseBoard;
              isAutoPopup = false;
              emitState(true);
            }
          }, 22000);

          autoPopupTimers.push(t1, t2);
        } else if (
          isAutoPopup &&
          cleanPrevOvers &&
          cleanNewOvers !== cleanPrevOvers &&
          !cleanNewOvers.endsWith(".0")
        ) {
          clearAutoTimers();
          state.activePopup = baseBoard;
        }
      }
    }

    const { source, matchKey, matchTeams, ...liveFields } = incoming;
    Object.keys(liveFields).forEach((k) => {
      if (liveFields[k] === undefined) delete liveFields[k];
    });

    if (Array.isArray(liveFields.batsmen)) {
      liveFields.batsmen = liveFields.batsmen.map((b) => ({
        ...b,
        name: cleanDisplayName(b.name),
        fullName: cleanDisplayName(b.fullName || b.name),
      }));
    }
    if (liveFields.bowler) {
      liveFields.bowler = {
        ...liveFields.bowler,
        name: cleanDisplayName(liveFields.bowler.name),
        fullName: cleanDisplayName(
          liveFields.bowler.fullName || liveFields.bowler.name,
        ),
      };
    }

    if (!liveFields.projectedScore) {
      liveFields.projectedScore = computeProjectedScore(
        liveFields.runs,
        liveFields.overs,
        liveFields.crr,
        liveFields.title,
        liveFields.status,
      );
    }

    state.match = { ...state.match, ...liveFields };

    if (liveFields.bowler) {
      state.match.bowlingCard = upsertLiveBowler(
        state.match.bowlingCard,
        liveFields.bowler,
      );
    }

    state.liveSyncedAt = Date.now();

    if (newArrival) {
      (state.match.batsmen || []).forEach(cachePlayerPhoto);
      if (state.match.bowler) cachePlayerPhoto(state.match.bowler);
      state.lastUpdated = Date.now();
      openSpotlight(newArrival, 10000, "player");
      if (ballAction) io.emit("ball_update", ballAction);
      if (eventPayload) io.emit("trigger_event", eventPayload);
      return res.json({
        ok: true,
        autoEvent: eventPayload?.type || null,
        ballAction: ballAction?.action || null,
      });
    }
  }

  // Auto-cache every player's photo & jersey across all tabs
  (state.match.batsmen || []).forEach(cachePlayerPhoto);
  if (state.match.bowler) cachePlayerPhoto(state.match.bowler);
  (state.match.yetToBat || []).forEach(cachePlayerPhoto);
  (state.match.battingCard || []).forEach(cachePlayerPhoto);
  (state.match.bowlingCard || []).forEach(cachePlayerPhoto);

  state.lastUpdated = Date.now();
  emitState();
  if (ballAction) io.emit("ball_update", ballAction);
  if (eventPayload) io.emit("trigger_event", eventPayload);

  res.json({
    ok: true,
    autoEvent: eventPayload?.type || null,
    ballAction: ballAction?.action || null,
  });
});

io.on("connection", (socket) => {
  const licStatus = license.getStatus();
  if (!licStatus.licensed && !licStatus.trial) {
    socket.emit("license_blocked", licStatus);
    socket.disconnect(true);
    return;
  }

  socket.emit("state_update", state);

  socket.on("update_flags", (flags) => {
    state.customFlags = { ...state.customFlags, ...flags };
    emitState(true);
  });

  socket.on("change_theme", (theme) => {
    state.theme = theme;
    emitState(true);
  });

  socket.on("update_branding", ({ channelName, ticker }) => {
    if (channelName !== undefined) state.channelName = channelName;
    if (ticker !== undefined) state.ticker = ticker;
    emitState(true);
  });

  socket.on("manual_update", (partialMatch) => {
    state.match = { ...state.match, ...partialMatch };
    state.lastUpdated = Date.now();
    emitState(true);
  });

  socket.on("manual_event", (payload) => {
    const normalized =
      typeof payload === "string" ? { type: payload } : payload;
    const rawType = normalized.type || "DOT";
    const isDismissal = [
      "WICKET",
      "CAUGHT",
      "HIT_WICKET",
      "RUN_OUT",
      "LBW",
      "BOWLED",
      "STUMPED",
    ].includes(rawType);

    if (rawType !== "DOT") {
      io.emit("trigger_event", {
        ...normalized,
        type: isDismissal ? "WICKET" : rawType,
      });
    }

    io.emit("ball_update", {
      action: rawType,
      runs: rawType === "SIX" ? 6 : rawType === "FOUR" ? 4 : 0,
      angle: Math.floor(Math.random() * 360),
      label: normalized.title || rawType,
    });
  });

  socket.on("toggle_wagon_wheel", (show) => {
    state.showWagonWheel = Boolean(show);
    emitState(true);
  });

  socket.on("clear_wagon_wheel", () => {
    state.match.shots = [];
    emitState(true);
  });

  socket.on("add_manual_shot", ({ runs, angle }) => {
    const a = Number(angle) || Math.floor(Math.random() * 360);
    const r = Number(runs) || 4;
    state.match.shots.push({ runs: r, angle: a });
    if (state.match.shots.length > 60) state.match.shots.shift();
    emitState(true);
    io.emit("ball_update", {
      action: r >= 6 ? "SIX" : r === 4 ? "FOUR" : `RUN_${r}`,
      runs: r,
      angle: a,
      label: `+${r} RUN${r > 1 ? "S" : ""}`,
    });
  });

  socket.on("set_popup", (popupName) => {
    clearAutoTimers();
    const next = popupName || "none";
    if (next === "none" || next === "cric_live") baseBoard = next;
    state.activePopup = next;
    emitState(true);
  });

  socket.on("show_player_spotlight", (playerObj) => {
    openSpotlight(playerObj, 0, "player");
  });

  socket.on("show_player_history", (playerObj) => {
    openSpotlight(playerObj, 0, "player_history");
  });

  socket.on("update_opponent", (opp) => {
    state.opponentInfo = { ...state.opponentInfo, ...opp };
    emitState(true);
  });

  socket.on("update_prediction", (pred) => {
    clearAutoTimers();
    state.prediction = { ...state.prediction, ...pred };
    state.activePopup = "prediction";
    emitState(true);
  });

  socket.on("toggle_auto_director", (enabled) => {
    clearAutoTimers();
    state.autoDirector = Boolean(enabled);
    emitState(true);
  });

  socket.on("set_auto_popup", (enabled) => {
    state.autoPlayerPopup = Boolean(enabled);
    emitState(true);
  });

  socket.on("update_colors", (colors) => {
    state.customColors = { ...state.customColors, ...colors };
    emitState(true);
  });

  socket.on("set_gradient", ({ enabled, c1, c2 }) => {
    state.customGradient = {
      enabled: Boolean(enabled),
      c1: c1 || "#1d4ed8",
      c2: c2 || "#0f172a",
    };
    emitState(true);
  });
});

const PORT = process.env.PORT || 5000;
const LOCAL_IP = getLocalIp();
const BASE_URL = process.env.SERVER_URL || `http://localhost:${PORT}`;

server.listen(PORT, "0.0.0.0", () => {
  console.log(`\n🚀 Broadcast Server Running!`);
  console.log(`🔥 Master Pro Board : ${BASE_URL}/pro`);
  console.log(`📺 Standard Overlay : ${BASE_URL}/overlay`);
  console.log(`🎛️  Admin Controller : ${BASE_URL}/admin`);
  console.log(
    `📱 PHONE ADMIN URL  : http://${LOCAL_IP}:${PORT}/admin  <-- Phone me ye kholein\n`,
  );

  const licStatus = license.getStatus();
  console.log(`🔑 Machine ID       : ${licStatus.machineId}`);
  if (licStatus.licensed) {
    console.log(`✅ License          : ACTIVATED (permanent)\n`);
  } else if (licStatus.trial) {
    console.log(`⏳ License          : TRIAL — ${licStatus.daysLeft} day(s) left\n`);
  } else {
    console.log(`❌ License          : TRIAL EXPIRED — visit ${BASE_URL}/license to activate\n`);
  }
});







// const express = require("express");
// const http = require("http");
// const { Server } = require("socket.io");
// const cors = require("cors");
// const path = require("path");
// const os = require("os");

// const app = express();
// const server = http.createServer(app);
// const io = new Server(server, { cors: { origin: "*" } });

// app.use(cors());
// app.use(express.json({ limit: "2mb" }));
// app.use(express.static(path.join(__dirname, "public")));

// const ZONE_ANGLES = [
//   { regex: /straight|down the ground|bowler/i, angle: 0 },
//   { regex: /long off/i, angle: 25 },
//   { regex: /mid off/i, angle: 35 },
//   { regex: /extra cover/i, angle: 55 },
//   { regex: /cover point|deep cover|cover/i, angle: 75 },
//   { regex: /backward point|point/i, angle: 100 },
//   { regex: /third man|gully|slip/i, angle: 135 },
//   { regex: /fine leg|behind square|wicketkeeper|keeper/i, angle: 215 },
//   { regex: /backward square/i, angle: 245 },
//   { regex: /square leg/i, angle: 265 },
//   { regex: /midwicket|mid-wicket/i, angle: 300 },
//   { regex: /long on|cow corner/i, angle: 330 },
//   { regex: /mid on/i, angle: 342 },
// ];

// function getShotAngle(commentary = "") {
//   for (const z of ZONE_ANGLES) {
//     if (z.regex.test(commentary)) {
//       return z.angle + Math.floor(Math.random() * 12 - 6);
//     }
//   }
//   return Math.floor(Math.random() * 360);
// }

// function getLocalIp() {
//   const nets = os.networkInterfaces();
//   for (const name of Object.keys(nets)) {
//     for (const net of nets[name]) {
//       if (net.family === "IPv4" && !net.internal) {
//         return net.address;
//       }
//     }
//   }
//   return "localhost";
// }

// function detectWicketAction(text = "") {
//   const s = String(text).toLowerCase();
//   if (/hit\s*wicket|hit\s*wkt/.test(s))
//     return { action: "HIT_WICKET", label: "HIT WICKET!" };
//   if (/run\s*out|runout/.test(s))
//     return { action: "RUN_OUT", label: "RUN OUT!" };
//   if (/caught|catch|c\s+&|c\s+[a-z]/.test(s))
//     return { action: "CAUGHT", label: "CAUGHT OUT!" };
//   if (/lbw/.test(s)) return { action: "LBW", label: "OUT! LBW" };
//   if (/stump/.test(s)) return { action: "STUMPED", label: "STUMPED OUT!" };
//   return { action: "BOWLED", label: "WICKET!" };
// }

// // Auto-calculates Projected Score when CREX doesn't provide it (e.g. Test / First-Class)
// function computeProjectedScore(
//   runs,
//   oversStr,
//   crrStr,
//   title = "",
//   status = "",
// ) {
//   const [ovPart, ballPart] = String(oversStr || "0.0").split(".");
//   const bowledOvers = (Number(ovPart) || 0) + (Number(ballPart) || 0) / 6;
//   const curRuns = Number(runs) || 0;
//   const crr = Number(crrStr) || (bowledOvers > 0 ? curRuns / bowledOvers : 0);
//   if (bowledOvers <= 0 || crr <= 0) return null;

//   const isMultiDay =
//     /test|day \d|trail|lead|session|stumps|trophy|first class/i.test(
//       `${title} ${status}`,
//     );
//   const isODI =
//     !isMultiDay && (bowledOvers > 20 || /odi|one day|list a|50/i.test(title));

//   let targetOvers = 20;
//   let label = "20 Overs";
//   if (isMultiDay) {
//     targetOvers = Math.ceil((bowledOvers + 15) / 5) * 5;
//     label = `${targetOvers} Overs`;
//   } else if (isODI) {
//     targetOvers = 50;
//     label = "50 Overs";
//   }

//   const rem = Math.max(targetOvers - bowledOvers, 0);
//   const rates = [crr, crr + 1, crr + 2, crr + 3];
//   const headers = rates.map((r, i) =>
//     i === 0 ? `${r.toFixed(2)}*` : r.toFixed(2),
//   );
//   const values = rates.map((r) => String(Math.round(curRuns + rem * r)));

//   return { headers, rows: [{ overs: label, values }] };
// }

// // Upserts live bowler into bowlingCard so Bowling Scorecard is never blank
// function upsertLiveBowler(bowlingCard, liveBowler) {
//   if (!liveBowler || !liveBowler.name || liveBowler.name === "Bowler")
//     return bowlingCard;
//   const fig = String(liveBowler.figures || "");
//   const m = fig.match(/(\d+)\s*[-/]\s*(\d+)\s*\(([\d.]+)\)/);
//   if (!m) return bowlingCard;

//   const entry = {
//     name: liveBowler.fullName || liveBowler.name,
//     wickets: m[1],
//     runs: m[2],
//     overs: m[3],
//     maidens: "0",
//     econ: liveBowler.econ || "0.00",
//   };

//   const list = [...(bowlingCard || [])];
//   const idx = list.findIndex((b) =>
//     b.name
//       .toLowerCase()
//       .includes(liveBowler.name.toLowerCase().split(" ").pop()),
//   );
//   if (idx >= 0) {
//     list[idx] = { ...list[idx], ...entry, maidens: list[idx].maidens || "0" };
//   } else {
//     list.unshift(entry);
//   }
//   return list.slice(0, 8);
// }

// let autoPopupTimers = [];
// let isAutoPopup = false;

// function clearAutoTimers() {
//   autoPopupTimers.forEach((t) => clearTimeout(t));
//   autoPopupTimers = [];
//   isAutoPopup = false;
// }

// const playerProfileCache = new Map();

// function stripTags(html = '') {
//   return html
//     .replace(/<[^>]+>/g, ' ')
//     .replace(/&nbsp;/gi, ' ')
//     .replace(/&amp;/gi, '&')
//     .replace(/\s+/g, ' ')
//     .trim();
// }

// function parseCrexPlayerHtml(html) {
//   const cleanHtml = html
//     .replace(/<script[\s\S]*?<\/script>/gi, ' ')
//     .replace(/<style[\s\S]*?<\/style>/gi, ' ');

//   const text = stripTags(cleanHtml);

//   // 1. Basic Meta (Age, Batting/Bowling Style, Ranking)
//   const age = text.match(/\b(\d{2}\s*yrs)\b/i)?.[1] || '';
//   const style =
//     text.match(/\b(?:Left|Right)\s*Handed\s*(?:Batter|Batsman|Bowler|All[- ]?Rounder)\b/i)?.[0] || '';
//   const ranking =
//     text.match(/#\d+\s+(?:Batter|Bowler|All[- ]?Rounder)\s+in\s+(?:Test|ODI|T20I?)/i)?.[0] || '';

//   // 2. Recent Form (Last 6 Batting & Bowling)
//   const recentBatting = [];
//   const batFormRegex = /(\d+\s*\(\d+\)\s*\*?)\s+(vs\s+[A-Za-z0-9\- ]+,\s*(?:Test|ODI|T20I?|Multi Day|List A|IPL|T20))/gi;
//   let m;
//   while ((m = batFormRegex.exec(text)) !== null && recentBatting.length < 6) {
//     recentBatting.push({ score: m[1].trim(), vs: m[2].trim() });
//   }

//   const recentBowling = [];
//   const bowlFormRegex = /(\d+-\d+)\s+(vs\s+[A-Za-z0-9\- ]+,\s*(?:Test|ODI|T20I?|Multi Day|List A|IPL|T20))/gi;
//   while ((m = bowlFormRegex.exec(text)) !== null && recentBowling.length < 6) {
//     recentBowling.push({ fig: m[1].trim(), vs: m[2].trim() });
//   }

//   // 3. Career Batting & Bowling Tables
//   const careerBatting = [];
//   const careerBowling = [];
//   const tableMatches = cleanHtml.match(/<table[\s\S]*?<\/table>/gi) || [];

//   tableMatches.forEach((tbl) => {
//     const rows = (tbl.match(/<tr[\s\S]*?<\/tr>/gi) || []).map((tr) =>
//       (tr.match(/<t[hd][\s\S]*?<\/t[hd]>/gi) || []).map((cell) => stripTags(cell))
//     );
//     if (rows.length < 2) return;

//     const headStr = rows[0].join(' ');
//     const isBatTable = /Format/i.test(headStr) && /100s|HS/i.test(headStr);
//     const isBowlTable = /Format/i.test(headStr) && /Econ|Best|5W/i.test(headStr);

//     if (isBatTable && !careerBatting.length) {
//       rows.slice(1).forEach((c) => {
//         if (c.length >= 8 && c[0]) {
//           careerBatting.push({
//             format: c[0], mat: c[1], inn: c[2], r: c[3],
//             hundreds: c[4], fifties: c[5], hs: c[6], sr: c[7], avg: c[8] || '-'
//           });
//         }
//       });
//     } else if (isBowlTable && !careerBowling.length) {
//       rows.slice(1).forEach((c) => {
//         if (c.length >= 7 && c[0]) {
//           careerBowling.push({
//             format: c[0], mat: c[1], inn: c[2], w: c[3],
//             econ: c[4], avg: c[5], best: c[6], w3: c[7] || '0', w5: c[8] || '0', sr: c[9] || '-'
//           });
//         }
//       });
//     }
//   });

//   return { age, style, ranking, recentBatting, recentBowling, careerBatting, careerBowling };
// }

// async function fetchCrexCareer(profileUrl) {
//   if (!profileUrl) return null;
//   const fullUrl = profileUrl.startsWith('http') ? profileUrl : `https://crex.com${profileUrl}`;
//   if (playerProfileCache.has(fullUrl)) return playerProfileCache.get(fullUrl);

//   try {
//     const res = await fetch(fullUrl, {
//       headers: {
//         'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
//         Accept: 'text/html,application/xhtml+xml'
//       }
//     });
//     if (!res.ok) return null;
//     const html = await res.text();
//     const parsed = parseCrexPlayerHtml(html);
//     if (parsed.careerBatting.length || parsed.careerBowling.length || parsed.recentBatting.length) {
//       playerProfileCache.set(fullUrl, parsed);
//     }
//     return parsed;
//   } catch (err) {
//     console.log('[Profile Fetch Error]', err.message);
//     return null;
//   }
// }

// let state = {
//   customFlags: { team1: '', team2: '' },
//   customColors: { bat: '', bowl: '' },
//   playerPhotos: {},
//   theme: "fullscreen",
//   activePopup: "none",
//   spotlightPlayer: null,
//   opponentInfo: { name: "OPP", score: "BOWL", prevScore: "" },
//   prediction: {
//     title: "MATCH PREDICTION",
//     text: "Who will win today? Vote in Live Chat!",
//   },
//   autoDirector: true,
//   showWagonWheel: true,
//   channelName: "LIVE CRICKET",
//   ticker: "Subscribe for Ball-by-Ball Live Coverage & Analysis!",
//   lastUpdated: null,
//   liveSyncedAt: null,
//   scorecardSyncedAt: null,
//   match: {
//     title: "LIVE CRICKET MATCH",
//     battingTeam: "IND",
//     teamLogo: "",
//     isPowerplay: false,
//     runs: 0,
//     wickets: 0,
//     overs: "0.0",
//     crr: "0.00",
//     target: "",
//     status: "Waiting for CREX data...",
//     ballEvent: "",
//     partnership: "",
//     lastWicket: "",
//     winProb: null,
//     commentary: "",
//     batsmen: [
//       {
//         name: "Batsman 1*",
//         runs: "0",
//         balls: "0",
//         fours: "0",
//         sixes: "0",
//         sr: "0.00",
//       },
//       {
//         name: "Batsman 2",
//         runs: "0",
//         balls: "0",
//         fours: "0",
//         sixes: "0",
//         sr: "0.00",
//       },
//     ],
//     bowler: { name: "Bowler", figures: "0-0 (0.0)", econ: "" },
//     recentBalls: [],
//     oversTimeline: [],
//     projectedScore: null,
//     shots: [],
//     inningsSummary: [],
//     battingCard: [],
//     bowlingCard: [],
//     extras: "",
//     yetToBat: [],
//     teamCards: {}, // Har team ka batting + bowling + YTB alag cache hoga
//   },
// };

// app.get("/overlay", (req, res) =>
//   res.sendFile(path.join(__dirname, "public", "overlay.html")),
// );
// app.get("/pro", (req, res) =>
//   res.sendFile(path.join(__dirname, "public", "pro-overlay.html")),
// );
// app.get("/admin", (req, res) =>
//   res.sendFile(path.join(__dirname, "public", "admin.html")),
// );

// app.post("/api/score", (req, res) => {
//   const incoming = req.body;
//   if (!incoming) return res.status(400).json({ error: "No data" });

//   let eventPayload = null;
//   let ballAction = null;

//   if (incoming.source === "scorecard") {
//     if (incoming.inningsSummary?.length)
//       state.match.inningsSummary = incoming.inningsSummary;
//     if (incoming.battingCard?.length)
//       state.match.battingCard = incoming.battingCard;
//     if (incoming.bowlingCard?.length)
//       state.match.bowlingCard = incoming.bowlingCard;
//     if (incoming.extras) state.match.extras = incoming.extras;
//     if (incoming.yetToBat?.length) state.match.yetToBat = incoming.yetToBat;
//     const teamKey = (incoming.scorecardTeam || state.match.battingTeam || 'TEAM1').toUpperCase();
//     state.match.teamCards[teamKey] = {
//       team: teamKey,
//       battingCard: incoming.battingCard?.length ? incoming.battingCard : (state.match.teamCards[teamKey]?.battingCard || []),
//       bowlingCard: incoming.bowlingCard?.length ? incoming.bowlingCard : (state.match.teamCards[teamKey]?.bowlingCard || []),
//       yetToBat: incoming.yetToBat?.length ? incoming.yetToBat : (state.match.teamCards[teamKey]?.yetToBat || []),
//       extras: incoming.extras || state.match.teamCards[teamKey]?.extras || ''
//     };
//     state.scorecardSyncedAt = Date.now();
//   } else {
//     const prevRuns = Number(state.match.runs) || 0;
//     const prevWickets = Number(state.match.wickets) || 0;
//     const prevBatsmen = state.match.batsmen || [];
//     const prevOvers = String(state.match.overs || "");
//     const prevBallEvent = String(state.match.ballEvent || "");

//     const newRuns = Number(incoming.runs) || 0;
//     const newWickets = Number(incoming.wickets) || 0;
//     const newOvers = String(incoming.overs || "");
//     const newBallEvent = String(incoming.ballEvent || "").trim();
//     const runDiff = newRuns - prevRuns;
//     const angle = getShotAngle(incoming.commentary);

//     if (state.liveSyncedAt) {
//       // Detect EVERY ball outcome for Dynamic Stadium & Pitch Preview
//       if (newWickets > prevWickets) {
//         const wkt = detectWicketAction(
//           `${newBallEvent} ${incoming.lastWicket || ""} ${incoming.commentary || ""}`,
//         );
//         eventPayload = {
//           type: "WICKET",
//           title: wkt.label,
//           subtitle: newBallEvent || incoming.lastWicket || "BATTER OUT",
//         };
//         ballAction = { action: wkt.action, runs: 0, angle, label: wkt.label };
//       } else if (runDiff === 6) {
//         eventPayload = {
//           type: "SIX",
//           title: "MAXIMUM SIX!",
//           subtitle: "MASSIVE HIT INTO THE CROWD",
//         };
//         ballAction = { action: "SIX", runs: 6, angle, label: "SIX!" };
//       } else if (runDiff === 4) {
//         eventPayload = {
//           type: "FOUR",
//           title: "CRACKING FOUR!",
//           subtitle: "BULLET TO THE BOUNDARY",
//         };
//         ballAction = { action: "FOUR", runs: 4, angle, label: "FOUR!" };
//       } else if (
//         /wide|wd/i.test(newBallEvent) &&
//         newBallEvent !== prevBallEvent
//       ) {
//         ballAction = {
//           action: "WIDE",
//           runs: runDiff || 1,
//           angle,
//           label: "WIDE BALL",
//         };
//       } else if (
//         /no ball|nb|free hit/i.test(newBallEvent) &&
//         newBallEvent !== prevBallEvent
//       ) {
//         eventPayload = {
//           type: "FREEHIT",
//           title: "FREE HIT!",
//           subtitle: "NO BALL — EXTRA DELIVERY",
//         };
//         ballAction = {
//           action: "NOBALL",
//           runs: runDiff || 1,
//           angle,
//           label: "NO BALL",
//         };
//       } else if (runDiff > 0 && runDiff <= 3) {
//         ballAction = {
//           action: `RUN_${runDiff}`,
//           runs: runDiff,
//           angle,
//           label: `+${runDiff} RUN${runDiff > 1 ? "S" : ""}`,
//         };
//       } else if (prevOvers && newOvers !== prevOvers) {
//         ballAction = { action: "DOT", runs: 0, angle, label: "DOT BALL • 0" };
//       } else if (
//         (newBallEvent === "0" || /^dot$/i.test(newBallEvent)) &&
//         newBallEvent !== prevBallEvent
//       ) {
//         ballAction = { action: "DOT", runs: 0, angle, label: "DOT BALL • 0" };
//       } else if (newBallEvent && newBallEvent !== prevBallEvent) {
//         const ev = newBallEvent.toUpperCase();
//         if (/STOP|ABORT|DEAD/.test(ev)) {
//           ballAction = {
//             action: "BOWLER_STOPPED",
//             runs: 0,
//             angle,
//             label: "BOWLER STOPPED",
//           };
//         } else if (/^BALL$|BALL CHALU|IN PLAY/.test(ev)) {
//           ballAction = {
//             action: "BALL_LIVE",
//             runs: 0,
//             angle,
//             label: "BALL IN PLAY!",
//           };
//         } else if (/BOUNCER/.test(ev)) {
//           ballAction = { action: "BOUNCER", runs: 0, angle, label: "BOUNCER!" };
//         } else if (/UMPIRE|REVIEW|DRS|CHECK/.test(ev)) {
//           ballAction = {
//             action: "THIRD_UMPIRE",
//             runs: 0,
//             angle,
//             label: "THIRD UMPIRE",
//           };
//         } else if (/^OVER/.test(ev)) {
//           ballAction = {
//             action: "OVER_END",
//             runs: 0,
//             angle,
//             label: "OVER COMPLETE",
//           };
//         }
//       }

//       // 50 / 100 Milestone
//       (incoming.batsmen || []).forEach((b) => {
//         const cleanName = String(b.name || "")
//           .replace("*", "")
//           .trim();
//         const oldB = prevBatsmen.find(
//           (p) =>
//             String(p.name || "")
//               .replace("*", "")
//               .trim() === cleanName,
//         );
//         const oldR = Number(oldB?.runs || 0);
//         const curR = Number(b.runs || 0);
//         if (oldR < 50 && curR >= 50) {
//           eventPayload = {
//             type: "MILESTONE",
//             title: "HALF CENTURY!",
//             subtitle: `${b.fullName || b.name} • ${curR} (${b.balls})`,
//           };
//         } else if (oldR < 100 && curR >= 100) {
//           eventPayload = {
//             type: "MILESTONE",
//             title: "CENTURY!",
//             subtitle: `${b.fullName || b.name} • ${curR} (${b.balls})`,
//           };
//         }
//       });

//       // Wagon Wheel Shot Auto-Record
//       if (runDiff > 0 && runDiff <= 6) {
//         state.match.shots.push({
//           runs: runDiff,
//           angle,
//           batter: incoming.batsmen?.find((b) => b.onStrike)?.name || "",
//         });
//         if (state.match.shots.length > 60) state.match.shots.shift();
//       }

//       // Auto-Director (Innings End & Chained Over-End Sequence)
//       if (state.autoDirector) {
//         const isInningsEnd =
//           (newWickets === 10 && prevWickets < 10) ||
//           /innings break|won by|match tied|stumps|lunch|tea/i.test(
//             incoming.status || "",
//           );

//         if (isInningsEnd && state.activePopup !== "innings_summary") {
//           clearAutoTimers();
//           state.activePopup = "innings_summary";
//         } else if (
//           state.activePopup === "none" &&
//           prevOvers &&
//           newOvers.endsWith(".0") &&
//           prevOvers !== newOvers &&
//           newOvers !== "0.0"
//         ) {
//           // Step 1: 6 sec Over / Partnership Ring
//           clearAutoTimers();
//           isAutoPopup = true;
//           state.activePopup = "partnership";

//           // Step 2: 6 sec baad Innings Summary (7 sec ke liye)
//           const t1 = setTimeout(() => {
//             if (isAutoPopup && state.activePopup === "partnership") {
//               state.activePopup = "innings_summary";
//               io.emit("state_update", state);
//             }
//           }, 6000);

//           // Step 3: Total 13 sec baad wapas Main Master Board
//           const t2 = setTimeout(() => {
//             if (isAutoPopup && state.activePopup === "innings_summary") {
//               state.activePopup = "none";
//               isAutoPopup = false;
//               io.emit("state_update", state);
//             }
//           }, 13000);

//           autoPopupTimers.push(t1, t2);
//         } else if (
//           isAutoPopup &&
//           prevOvers &&
//           newOvers !== prevOvers &&
//           !newOvers.endsWith(".0")
//         ) {
//           // Next over ki 1st ball (.1) aate hi turant Main Board par wapas
//           clearAutoTimers();
//           state.activePopup = "none";
//         }
//       }
//     }

//     const { source, ...liveFields } = incoming;
//     Object.keys(liveFields).forEach((k) => {
//       if (liveFields[k] === undefined) delete liveFields[k];
//     });

//     if (!liveFields.projectedScore) {
//       liveFields.projectedScore = computeProjectedScore(
//         liveFields.runs,
//         liveFields.overs,
//         liveFields.crr,
//         liveFields.title,
//         liveFields.status,
//       );
//     }

//     state.match = { ...state.match, ...liveFields };

//     if (liveFields.bowler) {
//       state.match.bowlingCard = upsertLiveBowler(
//         state.match.bowlingCard,
//         liveFields.bowler,
//       );
//     }

//     state.liveSyncedAt = Date.now();
//   }

//   // Auto-cache every player's photo & jersey across Live & Scorecard tabs
//   const cachePlayerPhoto = (p) => {
//     if (!p || !p.photo) return;
//     const keys = [p.fullName, p.name]
//       .filter(Boolean)
//       .map((n) => String(n).replace(/\*|\(c\)|\(wk\)/gi, '').trim().toLowerCase());
//     keys.forEach((k) => {
//       if (k) state.playerPhotos[k] = { photo: p.photo, jersey: p.jersey || '' };
//     });
//   };
//   (state.match.batsmen || []).forEach(cachePlayerPhoto);
//   if (state.match.bowler) cachePlayerPhoto(state.match.bowler);
//   (state.match.yetToBat || []).forEach(cachePlayerPhoto);
//   (state.match.battingCard || []).forEach(cachePlayerPhoto);
//   (state.match.bowlingCard || []).forEach(cachePlayerPhoto);

//   state.lastUpdated = Date.now();
//   io.emit("state_update", state);
//   if (ballAction) io.emit("ball_update", ballAction);
//   if (eventPayload) io.emit("trigger_event", eventPayload);

//   res.json({
//     ok: true,
//     autoEvent: eventPayload?.type || null,
//     ballAction: ballAction?.action || null,
//   });
// });

// io.on("connection", (socket) => {
//   socket.emit("state_update", state);

//   socket.on('update_flags', (flags) => {
//     state.customFlags = { ...state.customFlags, ...flags };
//     io.emit('state_update', state);
//   });

//   socket.on("change_theme", (theme) => {
//     state.theme = theme;
//     io.emit("state_update", state);
//   });

//   socket.on("update_branding", ({ channelName, ticker }) => {
//     if (channelName !== undefined) state.channelName = channelName;
//     if (ticker !== undefined) state.ticker = ticker;
//     io.emit("state_update", state);
//   });

//   socket.on("manual_update", (partialMatch) => {
//     state.match = { ...state.match, ...partialMatch };
//     state.lastUpdated = Date.now();
//     io.emit("state_update", state);
//   });

//   socket.on("manual_event", (payload) => {
//     const normalized =
//       typeof payload === "string" ? { type: payload } : payload;
//     const rawType = normalized.type || "DOT";
//     const isDismissal = [
//       "WICKET",
//       "CAUGHT",
//       "HIT_WICKET",
//       "RUN_OUT",
//       "LBW",
//       "BOWLED",
//       "STUMPED",
//     ].includes(rawType);

//     // Trigger full-screen stinger for major events (skip giant stinger for DOT ball)
//     if (rawType !== "DOT") {
//       io.emit("trigger_event", {
//         ...normalized,
//         type: isDismissal ? "WICKET" : rawType,
//       });
//     }

//     // Trigger exact animation on Full Stadium & Mini Pitch Cam
//     io.emit("ball_update", {
//       action: rawType,
//       runs: rawType === "SIX" ? 6 : rawType === "FOUR" ? 4 : 0,
//       angle: Math.floor(Math.random() * 360),
//       label: normalized.title || rawType,
//     });
//   });

//   socket.on("toggle_wagon_wheel", (show) => {
//     state.showWagonWheel = Boolean(show);
//     io.emit("state_update", state);
//   });

//   socket.on("clear_wagon_wheel", () => {
//     state.match.shots = [];
//     io.emit("state_update", state);
//   });

//   socket.on("add_manual_shot", ({ runs, angle }) => {
//     const a = Number(angle) || Math.floor(Math.random() * 360);
//     const r = Number(runs) || 4;
//     state.match.shots.push({ runs: r, angle: a });
//     if (state.match.shots.length > 60) state.match.shots.shift();
//     io.emit("state_update", state);
//     io.emit("ball_update", {
//       action: r >= 6 ? "SIX" : r === 4 ? "FOUR" : `RUN_${r}`,
//       runs: r,
//       angle: a,
//       label: `+${r} RUN${r > 1 ? "S" : ""}`,
//     });
//   });

//   socket.on("set_popup", (popupName) => {
//     clearAutoTimers();
//     state.activePopup = popupName || "none";
//     io.emit("state_update", state);
//   });

//   socket.on('show_player_spotlight', async (playerObj) => {
//     clearAutoTimers();
//     const cleanName = String(playerObj?.fullName || playerObj?.name || '').replace('*', '').trim();

//     // Immediately show card with loading indicator so OBS responds with zero delay
//     state.spotlightPlayer = {
//       ...playerObj,
//       careerLoading: Boolean(playerObj?.profileUrl),
//       career: null
//     };
//     state.activePopup = 'player';
//     io.emit('state_update', state);

//     // Dynamically fetch full CREX Career Stats & Recent Form
//     if (playerObj?.profileUrl) {
//       const career = await fetchCrexCareer(playerObj.profileUrl);
//       if (
//         state.activePopup === 'player' &&
//         String(state.spotlightPlayer?.fullName || state.spotlightPlayer?.name || '').replace('*', '').trim() === cleanName
//       ) {
//         state.spotlightPlayer = {
//           ...state.spotlightPlayer,
//           careerLoading: false,
//           career
//         };
//         io.emit('state_update', state);
//       }
//     }
//   });

//   socket.on("update_opponent", (opp) => {
//     state.opponentInfo = { ...state.opponentInfo, ...opp };
//     io.emit("state_update", state);
//   });

//   socket.on("update_prediction", (pred) => {
//     clearAutoTimers();
//     state.prediction = { ...state.prediction, ...pred };
//     state.activePopup = "prediction";
//     io.emit("state_update", state);
//   });

//   socket.on("toggle_auto_director", (enabled) => {
//     clearAutoTimers();
//     state.autoDirector = Boolean(enabled);
//     io.emit("state_update", state);
//   });

//   socket.on('update_colors', (colors) => {
//     state.customColors = { ...state.customColors, ...colors };
//     io.emit('state_update', state);
//   });
// });

// const PORT = 5000;
// const LOCAL_IP = getLocalIp();
// server.listen(PORT, () => {
//   console.log(`\n🚀 Broadcast Server Running!`);
//   console.log(`🔥 Master Pro Board : http://localhost:${PORT}/pro`);
//   console.log(`📺 Standard Overlay : http://localhost:${PORT}/overlay`);
//   console.log(`🎛️  Admin Controller : http://localhost:${PORT}/admin\n`);
//   console.log(`📱 PHONE ADMIN URL  : http://${LOCAL_IP}:${PORT}/admin  <-- Phone me ye kholein\n`);
// });
