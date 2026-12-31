// Zbiera dane z DartConnecta (mecze + listy uczestników trwających turniejów) i zapisuje je w dane.json.
// Uruchamiane przez GitHub Actions (patrz dane.yml). Odwiedzający stronę czytają tylko gotowy plik.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const ROOT = process.cwd();
const ZAD = [["EU1", "EU", "s1"], ["EUF", "EU", "fs"], ["UK1", "UK", "s1"], ["UKF", "UK", "fs"]];
const POLA = ["i", "r", "ro", "hc", "hcf", "hic", "hs", "ac", "acf", "aic", "as", "ms", "hp5", "ap5", "el"];
const UA = { "User-Agent": "Mozilla/5.0 (laczynasdart.pl dane)" };

const czytaj = (f, def) => { try { return JSON.parse(fs.readFileSync(path.join(ROOT, f), "utf8")); } catch (e) { return def; } };
const lista = x => (!x ? [] : Array.isArray(x) ? x : (x.data || []));
const tNum = r => { const m = /^T(\d+)$/.exec(String(r || "")); return m ? +m[1] : 0; };
const dzien = (el, kod) => { const m = /event\s*(\d+)/i.exec(el || "") || /e(\d+)$/i.exec(kod || ""); return m ? +m[1] : 0; };
const kodZ = v => { const m = /\/event\/([^\/?#\s]+)/i.exec(String(v)); return String(m ? m[1] : v).trim().toLowerCase(); };

async function pobierz(url, typ, proby = 3) {
  let blad;
  for (let i = 0; i < proby; i++) {
    try {
      const r = await fetch(url, { headers: { ...UA, Accept: typ === "json" ? "application/json" : "text/html" }, signal: AbortSignal.timeout(25000) });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return typ === "json" ? await r.json() : await r.text();
    } catch (e) { blad = e; await new Promise(res => setTimeout(res, 1500 * (i + 1))); }
  }
  throw blad;
}

function uczestnicy(html) {
  const re = /"country_code":"([^"]*)","name":"((?:[^"\\]|\\.)*)"[^{}]*?"in_competition":(true|false)/g;
  const widz = new Set(), out = []; let m;
  while ((m = re.exec(html))) {
    if (m[3] !== "true") continue;
    let n; try { n = JSON.parse('"' + m[2] + '"'); } catch (e) { n = m[2]; }
    n = n.replace(/\s+/g, " ").trim();
    const k = n + "|" + m[1]; if (!n || widz.has(k)) continue; widz.add(k);
    out.push({ n, c: m[1] });
  }
  return out.sort((a, b) => a.n.localeCompare(b.n, "en"));
}

(async () => {
  const cfg = czytaj("qschool.json", {});
  const stare = czytaj("dane.json", { ev: {}, ent: {} });
  const kody = [], widz = {};
  ZAD.forEach(([k, z, et]) => (Array.isArray((cfg.linki || {})[k]) ? cfg.linki[k] : String((cfg.linki || {})[k] || "").split(/[\s,;]+/)).map(kodZ).filter(Boolean).forEach(c => { if (!widz[c]) { widz[c] = 1; kody.push({ kod: c, z, et }); } }));

  const ev = {}, ent = {}, kraje = new Set();
  // turniej „zamrożony” tylko wtedy, gdy zaznaczono go ręcznie w panelu (cfg.zakonczone); inaczej jest pobierany przy każdym przebiegu
  const reczne = new Set((Array.isArray(cfg.zakonczone) ? cfg.zakonczone : []).map(kodZ).filter(Boolean));
  const zamrozony = kod => reczne.has(kod) && !!(stare.ev && stare.ev[kod]);
  await Promise.all(kody.map(async ({ kod }) => {
    if (zamrozony(kod)) { ev[kod] = stare.ev[kod]; return; }
    try {
      const j = await pobierz("https://tv.dartconnect.com/event/" + encodeURIComponent(kod) + "/state/matches", "json");
      const s = (j && j.states) || j || {};
      const pr = m => { const o = {}; POLA.forEach(p => { if (m[p] != null) o[p] = m[p]; }); return o; };
      ev[kod] = { zak: lista(s.matches_completed).map(pr), live: lista(s.matches_live).map(pr) };
    } catch (e) {
      console.error("mecze " + kod + ": " + e.message);
      if (stare.ev && stare.ev[kod]) ev[kod] = stare.ev[kod]; // przejściowy błąd: zostaje poprzedni stan
    }
  }));

  // trwający dzień: w każdej strefie i etapie najpóźniejszy turniej z meczami, o ile nie rozegrano w nim ostatniej rundy dnia albo gdy są mecze w grze
  const P = {};
  kody.forEach(({ kod, z, et }) => {
    const x = ev[kod]; if (!x || (!x.zak.length && !x.live.length)) return;
    const el = (x.zak[0] || x.live[0] || {}).el, d = dzien(el, kod), kk = z + "|" + et;
    if (!P[kk] || d > P[kk].d) P[kk] = { d, kod };
  });
  // koniec dnia = rozegrana ostatnia runda: 1. etap – runda awansu (L32, albo L16 przy awansie od QF), finał – runda karty (T4, albo T2 przy karcie za zwycięstwo)
  const rundaKonca = et => et === "s1" ? (cfg.awansOd === "QF" ? 16 : 32) : (cfg.kartaOd === "zwyciestwo" ? 2 : 4);
  const etapDla = Object.fromEntries(kody.map(k => [k.kod, k.et]));
  const aktywne = Object.values(P).map(p => p.kod).filter(kod => { if (reczne.has(kod)) return false; if (ev[kod].live.length > 0) return true; const R = rundaKonca(etapDla[kod]); return ev[kod].zak.filter(m => tNum(m.r) === R).length < R / 2; });
  await Promise.all(aktywne.map(async kod => {
    try {
      const L = uczestnicy(await pobierz("https://tv.dartconnect.com/event/" + encodeURIComponent(kod) + "/entries", "text"));
      if (!L.length) throw new Error("pusta lista");
      ent[kod] = L;
    } catch (e) {
      console.error("uczestnicy " + kod + ": " + e.message);
      if (stare.ent && stare.ent[kod]) ent[kod] = stare.ent[kod];
    }
  }));

  Object.values(ev).forEach(x => x.zak.concat(x.live).forEach(m => { [m.hic, m.aic].forEach(c => { if (c) kraje.add(String(c).toUpperCase()); }); }));
  Object.values(ent).forEach(L => L.forEach(x => { if (x.c) kraje.add(String(x.c).toUpperCase()); }));

  // flagi trzymane w repozytorium (widzowie nie odpytują zewnętrznych serwisów)
  const FLG = { ZE: "gb-eng", ZS: "gb-sct", WL: "gb-wls", ZU: "gb-nir" };
  fs.mkdirSync(path.join(ROOT, "flagi"), { recursive: true });
  for (const c of kraje) {
    const k = FLG[c] || c.toLowerCase();
    if (!/^[a-z]{2}(-[a-z]{3})?$/.test(k)) continue;
    const f = path.join(ROOT, "flagi", k + ".png");
    if (fs.existsSync(f)) continue;
    try {
      const r = await fetch("https://flagcdn.com/w20/" + k + ".png", { signal: AbortSignal.timeout(15000) });
      if (r.ok) fs.writeFileSync(f, Buffer.from(await r.arrayBuffer()));
    } catch (e) { console.error("flaga " + k + ": " + e.message); }
  }

  const tresc = JSON.stringify({ ev, ent });
  const hash = crypto.createHash("sha1").update(tresc).digest("hex");
  if (stare.h === hash && fs.existsSync(path.join(ROOT, "dane.json"))) { console.log("bez zmian"); return; }
  fs.writeFileSync(path.join(ROOT, "dane.json"), JSON.stringify({ t: new Date().toISOString(), h: hash, ev, ent }));
  console.log("zamrożone turnieje: " + kody.filter(k => zamrozony(k.kod)).length + ", pobierane: " + kody.filter(k => !zamrozony(k.kod)).length);
  console.log("zapisano: turniejów " + Object.keys(ev).length + ", list uczestników " + Object.keys(ent).length);
})().catch(e => { console.error(e); process.exit(1); });
