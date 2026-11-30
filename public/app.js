// Configuration Supabase (clé publique, prévue pour être dans le navigateur)
const SUPABASE_URL = "https://ryxvdqlneuzxryzxvgfj.supabase.co";
const SUPABASE_KEY = "sb_publishable_zrB685AkQNi2_xspA-S-DA_0-0n2SqW";
const VAPID_PUBLIC = "BOfeCz_SOmoaCLviwqLW9Tg3kc46ZLh9BomkmNior0lCR2xNe_YcrT4l-dFbpayljtWYY5j-cJhwLz0WHppKl0w";

const TZ = "Europe/Paris";
const SLOTS = 6; // 22:00 → 01:00, 30 min
const NIGHTS_SHOWN = 10;
const DAY_NAMES = ["dim.", "lun.", "mar.", "mer.", "jeu.", "ven.", "sam."];
const DAY_FULL = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

const $ = (s) => document.querySelector(s);
const state = { nights: [], selected: null, taken: new Map(), mine: [] };

/* ---------- Heure de Paris ---------- */
const fmtParts = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function parisParts(date) {
  const p = Object.fromEntries(fmtParts.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute };
}
function parisToDate(y, m, d, h, mi) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const p = parisParts(new Date(guess));
  const offset = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - guess;
  return new Date(guess - offset);
}
const pad = (n) => String(n).padStart(2, "0");
const iso = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;
function slotStart(night, i) {
  return new Date(parisToDate(night.y, night.m, night.d, 22, 0).getTime() + i * 30 * 60000);
}
function slotLabel(i) {
  const a = 22 * 60 + i * 30, b = a + 30;
  const f = (x) => `${pad(Math.floor(x / 60) % 24)}h${pad(x % 60)}`;
  return `${f(a)} – ${f(b)}`;
}

function buildNights() {
  const now = new Date();
  const base = parisParts(new Date(now.getTime() - 60 * 60000)); // après minuit, la nuit de la veille continue
  const nights = [];
  for (let k = 0; nights.length < NIGHTS_SHOWN && k < 21; k++) {
    const dt = new Date(Date.UTC(base.y, base.m - 1, base.d + k));
    const wd = dt.getUTCDay();
    if (wd < 1 || wd > 5) continue;
    const n = { y: dt.getUTCFullYear(), m: dt.getUTCMonth() + 1, d: dt.getUTCDate(), wd };
    n.key = iso(n.y, n.m, n.d);
    if (slotStart(n, SLOTS - 1) <= now) continue; // nuit terminée
    nights.push(n);
  }
  return nights;
}

/* ---------- API ---------- */
async function rpc(fn, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message || "Erreur réseau");
  return data;
}

const tokens = {
  get: () => JSON.parse(localStorage.getItem("icc_tokens") || "[]"),
  set: (t) => localStorage.setItem("icc_tokens", JSON.stringify(t)),
};

async function refresh() {
  if (!state.nights.length) return;
  const from = state.nights[0].key, to = state.nights[state.nights.length - 1].key;
  try {
    const [rows, mine] = await Promise.all([
      rpc("get_slots", { p_from: from, p_to: to }),
      tokens.get().length ? rpc("get_my_bookings", { p_tokens: tokens.get() }) : [],
    ]);
    state.taken = new Map(rows.map((r) => [`${r.night}|${r.slot}`, r.name]));
    // nettoyer les jetons de créneaux supprimés ou passés
    const now = Date.now();
    state.mine = mine.filter((b) => new Date(b.starts_at).getTime() + 30 * 60000 > now);
    tokens.set(mine.filter((b) => new Date(b.starts_at).getTime() > now - 86400000).map((b) => b.cancel_token));
    render();
  } catch (e) {
    console.error(e);
    toast("Connexion impossible, nouvel essai bientôt…");
  }
}

/* ---------- Notifications push ---------- */
const pushSupported = "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
let swReg = null;
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("sw.js").then((r) => (swReg = r)).catch(console.error);
}
function b64ToBytes(b64) {
  const s = (b64 + "=".repeat((4 - (b64.length % 4)) % 4)).replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
}
async function getSubscription() {
  if (!pushSupported) return null;
  const perm = await Notification.requestPermission();
  if (perm !== "granted") return null;
  const reg = swReg || (await navigator.serviceWorker.ready);
  let sub = await reg.pushManager.getSubscription();
  if (!sub) {
    sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(VAPID_PUBLIC) });
  }
  return sub.toJSON();
}

/* ---------- Rendu ---------- */
function render() {
  const now = new Date();
  const mineKeys = new Set(state.mine.map((b) => `${b.night}|${b.slot}`));

  // Jours
  const days = $("#days");
  days.innerHTML = "";
  for (const n of state.nights) {
    let free = 0;
    for (let i = 0; i < SLOTS; i++) if (!state.taken.has(`${n.key}|${i}`) && slotStart(n, i) > now) free++;
    const b = document.createElement("button");
    b.className = "day";
    b.setAttribute("role", "tab");
    b.setAttribute("aria-selected", String(n.key === state.selected));
    b.innerHTML = `<span class="dw">${DAY_NAMES[n.wd]}</span><span class="dd">${n.d}</span><span class="dm">${MONTHS[n.m - 1]}</span><span class="count">${free ? `${free} libre${free > 1 ? "s" : ""}` : "complet"}</span>`;
    b.onclick = () => { state.selected = n.key; render(); };
    days.appendChild(b);
  }

  // Créneaux
  const night = state.nights.find((n) => n.key === state.selected);
  const slots = $("#slots");
  slots.innerHTML = "";
  if (night) {
    for (let i = 0; i < SLOTS; i++) {
      const k = `${night.key}|${i}`;
      const who = state.taken.get(k);
      const past = slotStart(night, i) <= now;
      const el = document.createElement("button");
      el.className = "slot";
      let status = "Libre · réserver";
      if (mineKeys.has(k)) { el.classList.add("me"); status = "✨ Ton créneau"; el.disabled = true; }
      else if (who) { el.classList.add("taken"); status = `Pris par ${escapeHtml(who)}`; el.disabled = true; }
      else if (past) { el.classList.add("past"); status = "Passé"; el.disabled = true; }
      else el.onclick = () => openBooking(night, i);
      el.innerHTML = `<span class="t">${slotLabel(i)}</span><span class="s">${status}</span>`;
      slots.appendChild(el);
    }
  }

  // Mes créneaux
  const list = $("#mine");
  $("#mine-section").hidden = state.mine.length === 0;
  list.innerHTML = "";
  for (const b of state.mine) {
    const [y, m, d] = b.night.split("-").map(Number);
    const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
    const li = document.createElement("li");
    li.innerHTML = `<div class="what">${DAY_FULL[wd]} ${d} ${MONTHS[m - 1]} · ${slotLabel(b.slot)}
      <small>${b.has_push ? "🔔 Rappels activés (1h, 30 min, 5 min)" : "🔕 Rappels non activés"}</small></div>
      <div class="btns"></div>`;
    const btns = li.querySelector(".btns");
    if (!b.has_push && pushSupported) {
      const on = document.createElement("button");
      on.className = "btn small";
      on.textContent = "Activer les rappels";
      on.onclick = () => enablePush(b, on);
      btns.appendChild(on);
    }
    const x = document.createElement("button");
    x.className = "btn small ghost";
    x.textContent = "Libérer";
    x.onclick = () => cancelBooking(b, x);
    btns.appendChild(x);
    list.appendChild(li);
  }
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

/* ---------- Actions ---------- */
let pending = null;
const dlg = $("#book-dialog");
function openBooking(night, i) {
  pending = { night, i };
  $("#book-when").textContent = `${DAY_FULL[night.wd]} ${night.d} ${MONTHS[night.m - 1]} · ${slotLabel(i)}`;
  $("#name").value = localStorage.getItem("icc_name") || "";
  $("#book-err").hidden = true;
  const block = pushBlocker();
  $("#push-blocker").innerHTML = block || "";
  $("#push-blocker").hidden = !block;
  $("#book-ok").disabled = !!block;
  dlg.showModal();
  if (!$("#name").value) $("#name").focus();
}
$("#book-cancel").onclick = () => dlg.close();

$("#book-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = $("#name").value.trim();
  if (!name) return;
  const ok = $("#book-ok");
  ok.disabled = true;
  ok.textContent = "Réservation…";
  try {
    const sub = await getSubscription().catch((err) => { console.error(err); return null; });
    if (!sub) {
      const block = pushBlocker();
      throw new Error(block
        ? block.replace(/<[^>]+>/g, "")
        : "Les rappels sont obligatoires : tu dois autoriser les notifications pour réserver. Réessaie et réponds « Autoriser ».");
    }
    const token = await rpc("book_slot", { p_night: pending.night.key, p_slot: pending.i, p_name: name, p_sub: sub });
    localStorage.setItem("icc_name", name);
    tokens.set([...tokens.get(), token]);
    dlg.close();
    toast("Créneau réservé 🙏 Rappels activés !");
    await refresh();
  } catch (err) {
    const msg = err.message === "DEJA_PRIS" ? "Oups, quelqu'un vient de prendre ce créneau. Choisis-en un autre."
      : err.message === "RAPPELS_OBLIGATOIRES" ? "Les rappels sont obligatoires : autorise les notifications pour réserver."
      : err.message;
    $("#book-err").textContent = msg;
    $("#book-err").hidden = false;
    refresh();
  } finally {
    ok.disabled = false;
    ok.textContent = "Je réserve 🙏";
  }
});

// Renvoie un message (HTML) expliquant pourquoi on ne peut pas activer les rappels, ou null si tout est OK
function pushBlocker() {
  if (!pushSupported) {
    if (isIOS && !standalone) {
      return "📱 <strong>Sur iPhone, installe d'abord l'app</strong> : bouton <em>Partager</em> ⬆︎ → <em>Sur l'écran d'accueil</em>, puis ouvre-la depuis l'icône ICC pour réserver.";
    }
    if (isIOS) {
      return "📱 Ton iPhone doit être à jour (iOS 16.4 ou plus) pour recevoir les rappels. Mets-le à jour pour pouvoir réserver.";
    }
    return "⚠️ Ce navigateur ne gère pas les notifications. Si tu as ouvert le lien depuis WhatsApp, Instagram ou Facebook, ouvre-le plutôt dans <strong>Chrome</strong> (Android) ou <strong>Safari</strong> (iPhone).";
  }
  if (Notification.permission === "denied") {
    return "🔕 Tu as bloqué les notifications pour ce site. Réactive-les (icône 🔒 à côté de l'adresse → <em>Notifications</em> → <em>Autoriser</em>, ou dans les réglages du téléphone), puis recharge la page.";
  }
  return null;
}

async function enablePush(b, btn) {
  btn.disabled = true;
  try {
    const sub = await getSubscription();
    if (!sub) { toast("Autorise les notifications dans les réglages de ton téléphone."); return; }
    await rpc("set_subscription", { p_token: b.cancel_token, p_sub: sub });
    toast("Rappels activés 🔔");
    await refresh();
  } catch (e) {
    toast(e.message);
  } finally {
    btn.disabled = false;
  }
}

async function cancelBooking(b, btn) {
  if (!confirm(`Libérer ton créneau ${slotLabel(b.slot)} ? Il redeviendra disponible pour les autres.`)) return;
  btn.disabled = true;
  try {
    await rpc("cancel_booking", { p_token: b.cancel_token });
    tokens.set(tokens.get().filter((t) => t !== b.cancel_token));
    toast("Créneau libéré.");
    await refresh();
  } catch (e) {
    toast(e.message);
    btn.disabled = false;
  }
}

/* ---------- Démarrage ---------- */
const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
const standalone = window.matchMedia("(display-mode: standalone)").matches || navigator.standalone;
// Mode d'emploi visible pour tous, sauf quand l'app est déjà ouverte depuis l'écran d'accueil
$("#howto").hidden = !!standalone;
if (isIOS) $("#howto").classList.add("is-ios");

function init() {
  state.nights = buildNights();
  if (!state.nights.find((n) => n.key === state.selected)) state.selected = state.nights[0]?.key;
  render();
  refresh();
}
init();
setInterval(() => { state.nights = buildNights(); refresh(); }, 20000);
document.addEventListener("visibilitychange", () => { if (!document.hidden) init(); });
