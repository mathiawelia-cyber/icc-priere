const SUPABASE_URL = "https://ryxvdqlneuzxryzxvgfj.supabase.co";
const SUPABASE_KEY = "sb_publishable_zrB685AkQNi2_xspA-S-DA_0-0n2SqW";
const TZ = "Europe/Paris";
const SLOTS = 6;
const NIGHTS_SHOWN = 10;
const DAY_FULL = ["dimanche", "lundi", "mardi", "mercredi", "jeudi", "vendredi", "samedi"];
const MONTHS = ["janv.", "févr.", "mars", "avr.", "mai", "juin", "juil.", "août", "sept.", "oct.", "nov.", "déc."];

const $ = (s) => document.querySelector(s);
const state = { rows: [], view: "upcoming", q: "" };

/* ---------- utilitaires heure de Paris ---------- */
const fmtParts = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function parisParts(date) {
  const p = Object.fromEntries(fmtParts.formatToParts(date).map((x) => [x.type, x.value]));
  return { y: +p.year, m: +p.month, d: +p.day, h: +p.hour, mi: +p.minute };
}
function parisToDate(y, m, d, h, mi) {
  const guess = Date.UTC(y, m - 1, d, h, mi);
  const p = parisParts(new Date(guess));
  return new Date(guess - (Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi) - guess));
}
const pad = (n) => String(n).padStart(2, "0");
function slotLabel(i) {
  const a = 22 * 60 + i * 30, b = a + 30;
  const f = (x) => `${pad(Math.floor(x / 60) % 24)}h${pad(x % 60)}`;
  return `${f(a)} – ${f(b)}`;
}
function nightTitle(key) {
  const [y, m, d] = key.split("-").map(Number);
  const wd = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return `${DAY_FULL[wd]} ${d} ${MONTHS[m - 1]} ${y}`;
}
function upcomingNights() {
  const now = new Date();
  const base = parisParts(new Date(now.getTime() - 60 * 60000));
  const out = [];
  for (let k = 0; out.length < NIGHTS_SHOWN && k < 21; k++) {
    const dt = new Date(Date.UTC(base.y, base.m - 1, base.d + k));
    const wd = dt.getUTCDay();
    if (wd < 1 || wd > 5) continue;
    const y = dt.getUTCFullYear(), m = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    const lastStart = new Date(parisToDate(y, m, d, 22, 0).getTime() + (SLOTS - 1) * 30 * 60000);
    if (lastStart <= now) continue;
    out.push(`${y}-${pad(m)}-${pad(d)}`);
  }
  return out;
}
const fmtDateTime = new Intl.DateTimeFormat("fr-FR", { timeZone: TZ, day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/* ---------- API ---------- */
async function rpc(fn, args) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: "POST",
    headers: { apikey: SUPABASE_KEY, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.message || "Erreur réseau");
  if (data?.error) throw new Error(data.error === "CODE_INVALIDE" ? "Code incorrect." : data.error);
  return data;
}
const code = {
  get: () => sessionStorage.getItem("icc_admin") || "",
  set: (c) => sessionStorage.setItem("icc_admin", c),
  clear: () => sessionStorage.removeItem("icc_admin"),
};

async function load() {
  const data = await rpc("admin_bookings", { p_code: code.get() });
  state.rows = data.rows;
  render();
}

/* ---------- rendu ---------- */
function render() {
  const now = Date.now();
  const q = state.q.trim().toLowerCase();
  const match = (r) => !q || r.name.toLowerCase().includes(q);
  const upcoming = state.rows.filter((r) => new Date(r.starts_at).getTime() + 30 * 60000 > now);
  const byKey = new Map(state.rows.map((r) => [`${r.night}|${r.slot}`, r]));

  // statistiques
  const nights = upcomingNights();
  let free = 0;
  for (const n of nights) for (let i = 0; i < SLOTS; i++) {
    const start = parisToDate(...n.split("-").map(Number), 22, 0).getTime() + i * 30 * 60000;
    if (!byKey.has(`${n}|${i}`) && start > now) free++;
  }
  $("#st-upcoming").textContent = upcoming.length;
  $("#st-free").textContent = free;
  $("#st-people").textContent = new Set(upcoming.map((r) => r.name.trim().toLowerCase())).size;

  const list = $("#list");
  let html = "";
  if (state.view === "upcoming") {
    const keys = [...new Set([...nights, ...upcoming.map((r) => r.night)])].sort();
    for (const n of keys) {
      const rows = [];
      let booked = 0;
      for (let i = 0; i < SLOTS; i++) {
        const r = byKey.get(`${n}|${i}`);
        if (r) booked++;
        if (q && !(r && match(r))) continue;
        rows.push(rowHtml(i, r));
      }
      if (!rows.length) continue;
      html += nightHtml(n, `${booked}/${SLOTS} réservés`, rows.join(""));
    }
  } else {
    const past = state.rows.filter((r) => new Date(r.starts_at).getTime() + 30 * 60000 <= now && match(r));
    const groups = new Map();
    for (const r of past) (groups.get(r.night) || groups.set(r.night, []).get(r.night)).push(r);
    for (const n of [...groups.keys()].sort().reverse()) {
      const rs = groups.get(n);
      html += nightHtml(n, `${rs.length} créneau${rs.length > 1 ? "x" : ""}`, rs.map((r) => rowHtml(r.slot, r)).join(""));
    }
  }
  list.innerHTML = html || `<p class="empty">${q ? "Aucun résultat pour cette recherche." : "Aucune réservation pour l'instant."}</p>`;
  list.querySelectorAll(".del").forEach((b) => (b.onclick = () => remove(b.dataset.id, b.dataset.label)));
}
function nightHtml(n, info, rows) {
  return `<div class="night"><h3>${nightTitle(n)} <small>${info}</small></h3>
    <table><thead><tr><th>Créneau</th><th>Nom</th><th class="col-when">Réservé le</th><th title="Rappels activés">🔔</th><th class="col-act"></th></tr></thead>
    <tbody>${rows}</tbody></table></div>`;
}
function rowHtml(i, r) {
  if (!r) return `<tr><td class="time">${slotLabel(i)}</td><td class="free" colspan="4">— libre —</td></tr>`;
  return `<tr><td class="time">${slotLabel(i)}</td><td class="name">${esc(r.name)}</td>
    <td class="when col-when">${fmtDateTime.format(new Date(r.created_at))}</td>
    <td class="bell">${r.has_push ? "✅" : "—"}</td>
    <td class="act"><button class="del" data-id="${r.id}" data-label="${esc(r.name)} · ${slotLabel(i)}">Supprimer</button></td></tr>`;
}

/* ---------- actions ---------- */
async function remove(id, label) {
  if (!confirm(`Supprimer la réservation de ${label} ? Le créneau redeviendra libre.`)) return;
  try {
    await rpc("admin_delete", { p_code: code.get(), p_id: id });
    toast("Réservation supprimée.");
    await load();
  } catch (e) { toast(e.message); }
}

function exportCsv() {
  const lines = [["Soir", "Créneau", "Nom", "Réservé le", "Rappels activés"]];
  for (const r of state.rows) {
    lines.push([nightTitle(r.night), slotLabel(r.slot), r.name, fmtDateTime.format(new Date(r.created_at)), r.has_push ? "oui" : "non"]);
  }
  const csv = "﻿" + lines.map((l) => l.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(";")).join("\r\n");
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  a.download = `chaine-de-priere-${new Date().toISOString().slice(0, 10)}.csv`;
  a.click();
  URL.revokeObjectURL(a.href);
}

let toastTimer;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3500);
}

function showDash(on) {
  $("#login").hidden = on;
  $("#dash").hidden = !on;
}

$("#login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const btn = $("#login-btn");
  btn.disabled = true;
  $("#login-err").hidden = true;
  code.set($("#code").value.trim().toUpperCase());
  try {
    await load();
    showDash(true);
  } catch (err) {
    code.clear();
    $("#login-err").textContent = err.message;
    $("#login-err").hidden = false;
  } finally {
    btn.disabled = false;
  }
});

document.querySelectorAll(".seg button").forEach((b) => (b.onclick = () => {
  state.view = b.dataset.view;
  document.querySelectorAll(".seg button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
  render();
}));
$("#search").addEventListener("input", (e) => { state.q = e.target.value; render(); });
$("#csv").onclick = exportCsv;
$("#print").onclick = () => window.print();
$("#logout").onclick = () => { code.clear(); state.rows = []; showDash(false); $("#code").value = ""; };

if (code.get()) {
  load().then(() => showDash(true)).catch(() => code.clear());
}
setInterval(() => { if (!$("#dash").hidden) load().catch(() => {}); }, 30000);
