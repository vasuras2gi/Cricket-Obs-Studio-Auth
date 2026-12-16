// ─────────────────────────────────────────────────────────────────────────
// Cricket OBS Studio — Offline License Guard
// ─────────────────────────────────────────────────────────────────────────
// How it works (fully offline, no internet/server calls needed):
//  1. First time the app runs on a machine, a 3-day trial starts.
//  2. The app shows the user's unique "Machine ID" on the /license page.
//     The user sends that Machine ID to the developer.
//  3. The developer runs the (developer-only, NOT shipped) key-generator
//     tool with that Machine ID and sends back a permanent License Key.
//  4. The user pastes that key into the /license page. The key is signed
//     with a private key the developer alone holds (ECDSA), so nobody can
//     forge a valid key for a machine without that private key — even
//     though this file (with only the PUBLIC key) is fully visible.
//
// IMPORTANT: this file contains only the PUBLIC key. Never put the private
// key (generated separately) inside this project folder before handing the
// project to a client.
// ─────────────────────────────────────────────────────────────────────────

const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Public key only — safe to ship. Matching private key stays with the developer.
const PUBLIC_KEY_PEM = `-----BEGIN PUBLIC KEY-----
MFYwEAYHKoZIzj0CAQYFK4EEAAoDQgAEtGjnn/fOEjuwoPxLZUnWOz16Mr51M90h
XT1xxlaM7MbrRKDExXTtAtMTtcq6YLowN1S+XueEyZB5FpFJtXVszg==
-----END PUBLIC KEY-----`;

const TRIAL_DAYS = 3;

// State is stored OUTSIDE the project folder (in the user's home directory)
// so that re-copying / reinstalling the project files does not reset the
// trial clock.
const STATE_DIR = path.join(os.homedir(), ".cricket-obs-license");
const STATE_FILE = path.join(STATE_DIR, "state.json");

function getMachineId() {
  const parts = [
    os.hostname(),
    os.platform(),
    os.arch(),
    (os.cpus()[0] || {}).model || "",
    os.homedir(),
  ].join("|");
  return crypto
    .createHash("sha256")
    .update(parts)
    .digest("hex")
    .slice(0, 20)
    .toUpperCase();
}

function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object") return parsed;
    return null;
  } catch (_) {
    return null;
  }
}

function saveState(state) {
  try {
    if (!fs.existsSync(STATE_DIR)) fs.mkdirSync(STATE_DIR, { recursive: true });
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  } catch (e) {
    console.error("⚠️  Could not save license state:", e.message);
  }
}

// Key format: "<base64url payload>.<base64url signature>"
// payload = JSON { machineId, clientName, issuedAt }
function verifyKey(keyString, machineId) {
  try {
    const trimmed = String(keyString || "").trim();
    const dot = trimmed.lastIndexOf(".");
    if (dot <= 0) return null;
    const payloadB64 = trimmed.slice(0, dot);
    const sigB64 = trimmed.slice(dot + 1);

    const payloadJson = Buffer.from(payloadB64, "base64url").toString("utf8");
    const payload = JSON.parse(payloadJson);
    const sig = Buffer.from(sigB64, "base64url");

    const verifier = crypto.createVerify("SHA256");
    verifier.update(payloadJson);
    verifier.end();
    const ok = verifier.verify(PUBLIC_KEY_PEM, sig);
    if (!ok) return null;

    if (!payload || payload.machineId !== machineId) return null;
    return payload;
  } catch (_) {
    return null;
  }
}

/**
 * Returns the current license status. Call this fresh each time —
 * it re-reads state from disk so activation takes effect immediately.
 */
function getStatus() {
  const machineId = getMachineId();
  const now = Date.now();

  let state = loadState();
  if (!state) {
    state = { machineId, firstRun: now, lastSeen: now, license: null };
    saveState(state);
  }

  // Anti clock-rollback: time is never allowed to move backwards for the
  // purposes of the trial countdown. If the system clock is turned back,
  // the trial does not get any "extra" time.
  const effectiveNow = Math.max(now, state.lastSeen || now);
  if (effectiveNow !== state.lastSeen) {
    state.lastSeen = effectiveNow;
    saveState(state);
  }

  if (state.license) {
    const payload = verifyKey(state.license, machineId);
    if (payload) {
      return {
        licensed: true,
        trial: false,
        expired: false,
        machineId,
        clientName: payload.clientName || null,
        daysLeft: null,
      };
    }
  }

  const daysElapsed = (effectiveNow - state.firstRun) / 86400000;
  const daysLeft = TRIAL_DAYS - daysElapsed;

  if (daysLeft > 0) {
    return {
      licensed: false,
      trial: true,
      expired: false,
      machineId,
      daysLeft: Math.max(1, Math.ceil(daysLeft)),
    };
  }

  return {
    licensed: false,
    trial: false,
    expired: true,
    machineId,
    daysLeft: 0,
  };
}

function activate(keyString) {
  const machineId = getMachineId();
  const payload = verifyKey(keyString, machineId);
  if (!payload) {
    return {
      ok: false,
      error:
        "Invalid license key, or this key was issued for a different computer.",
    };
  }
  const state =
    loadState() || { machineId, firstRun: Date.now(), lastSeen: Date.now() };
  state.license = String(keyString).trim();
  saveState(state);
  return { ok: true };
}

module.exports = { getStatus, activate, getMachineId, TRIAL_DAYS };
