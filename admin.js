// 1.11.0 – Sebastian, 29.12.: „falls ich irgendwann doch das Passwort vergessen sollte … dass ich es zurücksetzen kann, mit meiner
// E-Mail-Adresse … dann wird an die E-Mail-Adresse ein Code geschickt, den muss ich dann erst eingeben“.
//
// Das Verwaltungs-Passwort der Seite /admin (Promo-Codes erstellen):
//   - ADMIN_TOKEN aus Render gilt wie bisher immer (so kann man sich nie aussperren),
//   - dazu ein eigenes Passwort, das man über „Passwort vergessen?“ neu setzt.
// Zurücksetzen: Die E-Mail für das Zurücksetzen trägt man einmal auf der Seite ein (dafür braucht man das Passwort noch) –
// oder bei Render als ADMIN_EMAIL. „Passwort vergessen?“ schickt an genau diese Adresse einen 6-stelligen Code (10 Minuten gültig,
// höchstens 5 Versuche, höchstens 3 Mails pro Stunde). Mit dem Code setzt man ein neues Passwort (mindestens 12 Zeichen).
// Die Adresse steht nie im Code; die Seite zeigt sie nur gekürzt.
// 1.11.1: Nach dem Ändern kommt eine Bestätigung („Passwort wurde geändert“); ändert jemand die Adresse, erfährt es die alte.
// Gespeichert (Upstash, sonst nur bis zum Neustart): jarvis:admin:pw = scrypt-Hash, jarvis:admin:email, jarvis:admin:reset (Code-Hash, 10 Min.).
"use strict";
const crypto = require("crypto");
const premium = require("./premium.js");
const account = require("./account.js");

const env = process.env;
const KEY_PW = "jarvis:admin:pw", KEY_MAIL = "jarvis:admin:email", KEY_RESET = "jarvis:admin:reset";
const mem = new Map();                                   // (ohne Upstash – und als schneller Zwischenspeicher)
const MIN_PW = 12;

async function get(key) {
  const v = await premium.upstash("GET", key);
  if (typeof v === "string" && v) { mem.set(key, v); return v; }
  return mem.get(key) || "";
}
async function set(key, value, seconds) {
  mem.set(key, value);
  if (seconds) {
    setTimeout(() => { if (mem.get(key) === value) mem.delete(key); }, seconds * 1000).unref?.();
    await premium.upstash("SET", key, value, "EX", String(seconds));
  } else await premium.upstash("SET", key, value);
}
async function del(key) {
  mem.delete(key);
  await premium.upstash("DEL", key);
}

function sameSecret(a, b) {
  const x = crypto.createHash("sha256").update(String(a)).digest();
  const y = crypto.createHash("sha256").update(String(b)).digest();
  return crypto.timingSafeEqual(x, y);
}
function hashPw(pw) {
  const salt = crypto.randomBytes(16);
  const h = crypto.scryptSync(String(pw), salt, 32, { N: 16384, r: 8, p: 1 });
  return `s1$${salt.toString("hex")}$${h.toString("hex")}`;
}
function checkPw(pw, stored) {
  const m = /^s1\$([0-9a-f]{32})\$([0-9a-f]{64})$/.exec(String(stored || ""));
  if (!m) return false;
  const h = crypto.scryptSync(String(pw), Buffer.from(m[1], "hex"), 32, { N: 16384, r: 8, p: 1 });
  return crypto.timingSafeEqual(h, Buffer.from(m[2], "hex"));
}
const envToken = () => String(premium.CFG.admin || "");

/** Gibt es überhaupt ein Verwaltungs-Passwort? */
async function configured() {
  return envToken().length >= MIN_PW || Boolean(await get(KEY_PW));
}
/** Stimmt das Passwort? (ADMIN_TOKEN aus Render oder das zuletzt neu gesetzte) */
async function check(pw) {
  pw = String(pw || "");
  if (!pw) return false;
  const t = envToken();
  if (t.length >= MIN_PW && sameSecret(pw, t)) return true;
  const stored = await get(KEY_PW);
  return Boolean(stored) && checkPw(pw, stored);
}

const EMAIL_RX = /^[^\s@<>"']{1,64}@[^\s@<>"']{1,190}\.[a-z]{2,24}$/i;
const norm = (e) => String(e || "").trim().toLowerCase().slice(0, 254);
async function recoveryEmail() {
  return norm(await get(KEY_MAIL)) || norm(env.ADMIN_EMAIL);
}
/** „s.h…@gmail.com“ – nie die ganze Adresse. */
function masked(e) {
  const [user, dom] = String(e || "").split("@");
  if (!user || !dom) return "";
  return (user.length <= 2 ? user[0] : user.slice(0, 2)) + "…@" + dom;
}
async function info() {
  const e = await recoveryEmail();
  return { email: masked(e), fromRender: !norm(await get(KEY_MAIL)) && Boolean(norm(env.ADMIN_EMAIL)), mail: account.canMail(),
    persistent: account.persistent() };
}
async function setRecovery(email, logFn = () => {}) {
  const e = norm(email);
  if (!EMAIL_RX.test(e)) throw Object.assign(new Error("Das sieht nicht nach einer E-Mail-Adresse aus."), { status: 400 });
  const old = await recoveryEmail();
  await set(KEY_MAIL, e);
  if (old && old !== e) notify(old, "Die E-Mail für deine Jarvis-Verwaltung wurde geändert", [
    `Die E-Mail-Adresse zum Zurücksetzen des Jarvis-Verwaltungs-Passworts wurde am ${when()} auf ${masked(e)} geändert.`,
    "Warst du das nicht, trag deine Adresse auf der Verwaltungsseite wieder ein (dafür brauchst du das Passwort oder das ADMIN_TOKEN aus Render).",
  ], logFn);
  if (old !== e) notify(e, "Diese E-Mail ist jetzt für deine Jarvis-Verwaltung hinterlegt", [
    `Ab jetzt schickt „Passwort vergessen?“ auf der Jarvis-Verwaltungsseite den Code an diese Adresse (eingetragen am ${when()}).`,
    "Warst du das nicht, kannst du diese Mail ignorieren.",
  ], logFn);
  return info();
}

const sentAt = [];                                       // (höchstens 3 Mails pro Stunde – egal von wem)
const SENT_TEXT = "Wenn das deine hinterlegte Adresse ist, ist jetzt ein Code unterwegs. Er gilt 10 Minuten – schau auch im Spam-Ordner.";
async function forgot(email, log = () => {}, send = sendMail) {
  const target = await recoveryEmail();
  if (!target) throw Object.assign(new Error("Für das Zurücksetzen ist noch keine E-Mail hinterlegt. Das Passwort steht bei Render unter Environment → ADMIN_TOKEN."), { status: 409 });
  if (!account.canMail()) throw Object.assign(new Error("Mails verschicken ist auf dem Server nicht eingerichtet (BREVO_API_KEY und MAIL_FROM). Das Passwort steht bei Render unter Environment → ADMIN_TOKEN."), { status: 503 });
  const e = norm(email);
  if (!EMAIL_RX.test(e)) throw Object.assign(new Error("Das sieht nicht nach einer E-Mail-Adresse aus."), { status: 400 });
  while (sentAt.length && Date.now() - sentAt[0] > 3_600_000) sentAt.shift();
  if (sentAt.length >= 3) throw Object.assign(new Error("Schon 3 Codes in der letzten Stunde – nimm den aus der letzten Mail oder warte etwas."), { status: 429 });
  if (!sameSecret(e, target)) {                          // (falsche Adresse: dieselbe Antwort – verrät nicht, welche hinterlegt ist)
    log("Verwaltung: Passwort vergessen mit einer anderen Adresse angefragt");
    return { ok: true, text: SENT_TEXT };
  }
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  sentAt.push(Date.now());
  await set(KEY_RESET, JSON.stringify({ hash: hashPw(code), tries: 0 }), 600);
  const ok = await send(target, code, log);
  if (!ok) {
    await del(KEY_RESET);
    throw Object.assign(new Error("Die Mail konnte gerade nicht verschickt werden. Versuch es gleich nochmal."), { status: 502 });
  }
  log("Verwaltung: Code zum Zurücksetzen verschickt");
  return { ok: true, text: SENT_TEXT };
}

async function reset(code, password, log = () => {}) {
  let r;
  try { r = JSON.parse(await get(KEY_RESET) || "null"); } catch (x) { r = null; }
  if (!r || !r.hash) throw Object.assign(new Error("Der Code ist abgelaufen – lass dir einen neuen schicken."), { status: 400 });
  if (r.tries >= 5) { await del(KEY_RESET); throw Object.assign(new Error("Zu viele falsche Versuche – lass dir einen neuen Code schicken."), { status: 429 }); }
  r.tries++;
  if (!checkPw(String(code || "").replace(/\D/g, ""), r.hash)) {
    if (r.tries >= 5) await del(KEY_RESET);
    else await set(KEY_RESET, JSON.stringify(r), 600);
    throw Object.assign(new Error(r.tries >= 5 ? "Zu viele falsche Versuche – lass dir einen neuen Code schicken." : `Der Code stimmt nicht (noch ${5 - r.tries} Versuche).`), { status: 403 });
  }
  const pw = String(password || "");
  if (pw.length < MIN_PW) {
    await set(KEY_RESET, JSON.stringify({ ...r, tries: r.tries - 1 }), 600);   // (Code war richtig – nur das Passwort zu kurz)
    throw Object.assign(new Error(`Das neue Passwort braucht mindestens ${MIN_PW} Zeichen.`), { status: 400 });
  }
  if (pw.length > 200) throw Object.assign(new Error("Das Passwort ist zu lang."), { status: 400 });
  await set(KEY_PW, hashPw(pw));
  await del(KEY_RESET);
  log("Verwaltung: neues Passwort gesetzt");
  const to = await recoveryEmail();                      // (1.11.1: Bestätigung wie bei den Großen – „Passwort wurde geändert“)
  if (to) notify(to, "Dein Jarvis-Verwaltungs-Passwort wurde geändert", [
    `Das Verwaltungs-Passwort deines Jarvis-Servers wurde am ${when()} geändert.`,
    "Warst du das selbst, ist alles in Ordnung – du musst nichts tun.",
    "Warst du es nicht: Setz es sofort über „Passwort vergessen?“ auf der Verwaltungsseite neu. Das ADMIN_TOKEN bei Render (Environment) gilt außerdem immer.",
  ], log);
  return { ok: true, text: "Neues Passwort gespeichert. Du kannst es jetzt oben eintragen." + (account.persistent() ? "" : " (Achtung: ohne Upstash vergisst der Server es beim nächsten Neustart.)") };
}

/** Uhrzeit in deutscher Zeit, z. B. „29.12.2026 um 02:54 Uhr“. */
function when(d = new Date()) {
  const f = new Intl.DateTimeFormat("de-DE", { timeZone: "Europe/Berlin", day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
  return f.format(d).replace(", ", " um ") + " Uhr";
}
const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
/** Hinweis-Mail (ohne Code) – Fehler nur ins Log, die Änderung selbst gilt trotzdem. */
function notify(to, subject, lines, log = () => {}) {
  if (!account.canMail()) return Promise.resolve(false);
  const c = account.CFG;
  const text = lines.join("\n\n") + "\n\nJarvis – Warpline Games";
  const html = lines.map((l) => `<p>${esc(l)}</p>`).join("") + "<p>Jarvis – Warpline Games</p>";
  return fetch(`${c.brevoBase.replace(/\/+$/, "")}/v3/smtp/email`, {
    method: "POST", signal: AbortSignal.timeout(15_000),
    headers: { "api-key": c.brevo, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender: { name: "Jarvis", email: c.from }, to: [{ email: to }], subject, textContent: text, htmlContent: html }),
  }).then((r) => {
    if (!r.ok) log(`WICHTIG: Hinweis-Mail „${subject}“ ging nicht raus (HTTP ${r.status})`);
    return r.ok;
  }).catch(() => { log(`WICHTIG: Hinweis-Mail „${subject}“ ging nicht raus (keine Verbindung)`); return false; });
}

async function sendMail(to, code, log) {
  const c = account.CFG;
  const text = `Code zum Zurücksetzen des Jarvis-Verwaltungs-Passworts: ${code}\n\nEr gilt 10 Minuten. Hast du das nicht selbst angefordert, ignoriere diese Mail – dein Passwort bleibt, wie es ist.\n\nJarvis – Warpline Games`;
  const html = `<p>Code zum Zurücksetzen des Jarvis-Verwaltungs-Passworts:</p><p style="font:700 30px monospace;letter-spacing:6px">${code}</p>` +
    `<p>Er gilt 10 Minuten. Hast du das nicht selbst angefordert, ignoriere diese Mail – dein Passwort bleibt, wie es ist.</p><p>Jarvis – Warpline Games</p>`;
  const r = await fetch(`${c.brevoBase.replace(/\/+$/, "")}/v3/smtp/email`, {
    method: "POST", signal: AbortSignal.timeout(15_000),
    headers: { "api-key": c.brevo, "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({ sender: { name: "Jarvis", email: c.from }, to: [{ email: to }], subject: `${code} – Jarvis-Verwaltung zurücksetzen`, textContent: text, htmlContent: html }),
  }).catch(() => null);
  if (!r || !r.ok) log(`WICHTIG: Mail zum Zurücksetzen ging nicht raus (${r ? "HTTP " + r.status : "keine Verbindung"})`);
  return Boolean(r && r.ok);
}

const PAGE = `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Jarvis Premium – Codes</title><style>body{font:16px system-ui;background:#0b1220;color:#e6edf7;max-width:520px;margin:32px auto;padding:0 16px}
input,select,button{font:inherit;padding:10px;border-radius:10px;border:1px solid #2b3a55;background:#111c30;color:inherit;width:100%;box-sizing:border-box;margin:6px 0 14px}
button{background:#2f8cff;border:0;font-weight:700;cursor:pointer}#go{font-size:18px;padding:14px}code{display:block;font-size:20px;padding:14px;background:#111c30;border-radius:10px;word-break:break-all;user-select:all}
small{color:#8fa3c2}details{margin:8px 0 14px}summary{cursor:pointer;color:#8fa3c2}#copy{background:#1d2b45;margin-top:8px}.sec{background:#1d2b45}
.box{border:1px solid #2b3a55;border-radius:12px;padding:14px;margin:16px 0}.msg{margin:4px 0 10px}a{color:#7db4ff}</style>
<h2>Jarvis Premium – Promo-Code</h2>
<label>Verwaltungs-Passwort<input id="t" type="password" autocomplete="current-password"></label>
<button id="go">Promo-Code erstellen</button>
<small>Ein Code für einen Freund: 30 Tage Premium, 1 $ KI-Guthaben. Jeder Code gilt nur für <b>ein</b> Handy (und dessen gekoppelten PC) – danach geht er nirgends mehr.</small>
<details><summary>Mehr Optionen</summary>
<label>Abo<select id="p"><option value="test|1" selected>Freund – 1 $ Guthaben</option><option value="test|0.5">Klein – 0,50 $</option><option value="test|3">Groß – 3 $</option><option value="basis">Basis – 4 $</option><option value="plus">Plus – 7 $</option><option value="max">Max – 15 $</option></select></label>
<small>Der Betrag ist das KI-Guthaben im Code (was die starken Modelle dich höchstens kosten) – nicht der Preis.</small>
<label>Laufzeit in Tagen<input id="d" type="number" value="30" min="1" max="400"></label>
<label>Budget in Dollar <small>(leer = wie oben)</small><input id="b" type="number" step="0.5" min="0.1" max="200" placeholder="wie oben"></label></details>
<div id="out"></div>
<details id="rec"><summary>E-Mail fürs Zurücksetzen</summary><div class="box">
<small>Einmal eintragen, solange du das Passwort noch weißt: Vergisst du es, schickt „Passwort vergessen?“ einen Code an diese Adresse.</small>
<div class="msg" id="recNow"></div>
<label>Deine E-Mail-Adresse<input id="re" type="email" autocomplete="email"></label>
<button id="reGo" class="sec">E-Mail speichern</button><div class="msg" id="reOut"></div></div></details>
<p><a href="#" id="fg">Passwort vergessen?</a></p>
<div id="forgot" class="box" hidden>
<b style="display:block;margin-bottom:6px">Passwort zurücksetzen</b>
<label>Deine hinterlegte E-Mail-Adresse<input id="fe" type="email" autocomplete="email"></label>
<button id="fGo" class="sec">Code schicken</button><div class="msg" id="fOut"></div>
<div id="step2" hidden>
<label>Code aus der Mail<input id="fc" inputmode="numeric" autocomplete="one-time-code" maxlength="8"></label>
<label>Neues Passwort <small>(mindestens 12 Zeichen)</small><input id="f1" type="password" autocomplete="new-password"></label>
<label>Neues Passwort wiederholen<input id="f2" type="password" autocomplete="new-password"></label>
<button id="sGo">Neues Passwort speichern</button><div class="msg" id="sOut"></div></div>
<small>Das ADMIN_TOKEN bei Render (Environment) gilt außerdem immer.</small></div>
<script>const $=(i)=>document.getElementById(i);try{const k=sessionStorage.getItem("jt");if(k)$("t").value=k}catch(e){}
async function post(u,b,tok){const h={"content-type":"application/json"};if(tok!==undefined)h["x-admin-token"]=tok;
const r=await fetch(u,{method:"POST",headers:h,body:JSON.stringify(b||{})});return r.json().catch(()=>({error:"Fehler"}))}
$("go").onclick=async()=>{const o=$("out");o.textContent="…";const t=$("t").value;
try{sessionStorage.setItem("jt",t)}catch(e){}
const j=await post("/v1/premium/admin/code",{plan:$("p").value.split("|")[0],days:Number($("d").value),budget:$("b").value||$("p").value.split("|")[1]||""},t);
o.innerHTML="";if(j.code){const c=document.createElement("code");c.textContent=j.code;o.append(c);
const b=document.createElement("button");b.id="copy";b.textContent="Code kopieren";b.onclick=()=>{navigator.clipboard.writeText(j.code);b.textContent="Kopiert ✓"};o.append(b);
const s=document.createElement("small");s.textContent=j.budget+" $ Guthaben · gültig bis "+j.until.split("-").reverse().join(".")+" · nur für ein Gerät";o.append(s)}else o.textContent=j.error||"Fehler"};
$("rec").ontoggle=async()=>{if(!$("rec").open)return;const t=$("t").value;if(!t){$("recNow").textContent="Trag oben zuerst dein Passwort ein.";return}
const j=await post("/v1/premium/admin/info",{},t);$("recNow").textContent=j.error?j.error:(j.email?"Hinterlegt: "+j.email+(j.fromRender?" (aus Render)":""):"Noch keine E-Mail hinterlegt.")};
$("reGo").onclick=async()=>{$("reOut").textContent="…";const j=await post("/v1/premium/admin/recovery",{email:$("re").value},$("t").value);
$("reOut").textContent=j.error?j.error:"Gespeichert: "+j.email;if(!j.error)$("recNow").textContent="Hinterlegt: "+j.email};
$("fg").onclick=(e)=>{e.preventDefault();$("forgot").hidden=!$("forgot").hidden};
$("fGo").onclick=async()=>{$("fOut").textContent="…";const j=await post("/v1/premium/admin/forgot",{email:$("fe").value});
$("fOut").textContent=j.error||j.text;if(!j.error)$("step2").hidden=false};
$("sGo").onclick=async()=>{const o=$("sOut");if($("f1").value!==$("f2").value){o.textContent="Die beiden Passwörter sind nicht gleich.";return}
o.textContent="…";const j=await post("/v1/premium/admin/reset",{code:$("fc").value,password:$("f1").value});o.textContent=j.error||j.text;
if(!j.error){$("t").value="";try{sessionStorage.removeItem("jt")}catch(e){}}};</script></html>`;

module.exports = { configured, check, info, setRecovery, forgot, reset, masked, when, PAGE, MIN_PW, _mem: mem, _sentAt: sentAt };
