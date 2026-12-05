#!/usr/bin/env node
/**
 * TradingView chart control for the assistant. Node 22+, no dependencies.
 *
 * TradingView opens in the browser panel as its own Edge window with a separate profile
 * (~/.hermes/agentic-os/tradingview-browser) and a local debugging port, so this script can
 * drive the chart that's on screen: you watch every change happen. Sign in to TradingView
 * once in that window and it stays signed in.
 *
 *   node tradingview.mjs status                         symbol, timeframe, indicators, drawings, last price
 *   node tradingview.mjs open [symbol]                  open TradingView (in the panel if the app is up)
 *   node tradingview.mjs symbol OANDA:XAUUSD            change the symbol
 *   node tradingview.mjs search gold                    find symbols
 *   node tradingview.mjs timeframe 15m|1h|4h|1D|1W      change the timeframe
 *   node tradingview.mjs type candles|bars|line|area|heikin-ashi|hollow|baseline
 *   node tradingview.mjs indicators                     list indicators on the chart
 *   node tradingview.mjs add-indicator "Relative Strength Index" [--inputs '{"length":21}']
 *   node tradingview.mjs remove-indicator <id|name|all>
 *   node tradingview.mjs values                         indicator values on the latest bar
 *   node tradingview.mjs bars [count]                   OHLCV of the latest bars (default 50, max 2000)
 *   node tradingview.mjs drawings                       list drawings
 *   node tradingview.mjs hline <price> [--text "..."]   horizontal line
 *   node tradingview.mjs draw <shape> <time> <price> [<time2> <price2>] [--text "..."]
 *                                                       shapes: trend_line, rectangle, fib_retracement,
 *                                                       horizontal_ray, vertical_line, arrow_up, arrow_down, text ...
 *                                                       time: unix seconds, ISO date, or "now"
 *   node tradingview.mjs remove-drawing <id|all>
 *   node tradingview.mjs alerts                         list price alerts (needs sign-in)
 *   node tradingview.mjs alert above|below|cross <price> [--message "..."]
 *   node tradingview.mjs delete-alert <id>
 *   node tradingview.mjs screenshot [file.png]          save what the chart shows
 *
 * Prints one JSON object. Exit code 1 on failure.
 *
 * Never places, changes or cancels orders. Trading panels and broker connections are off limits:
 * this script has no command for them and refuses to click anything in TradingView's trading UI.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

export const PORT = Number(process.env.TRADINGVIEW_CDP_PORT || 9333);
const HOME = path.join(os.homedir(), ".hermes", "agentic-os");
export const PROFILE = path.join(HOME, "tradingview-browser");
const CHART_URL = "https://www.tradingview.com/chart/";
const API = "window.TradingViewApi._activeChartWidgetWV.value()";
const BARS = `${API}._chartWidget.model().mainSeries().bars()`;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- CDP ----------

async function targets() {
  try {
    const r = await fetch(`http://127.0.0.1:${PORT}/json/list`, { signal: AbortSignal.timeout(1500) });
    return r.ok ? await r.json() : null;
  } catch { return null; }
}

class Page {
  constructor(ws) { this.ws = ws; this.id = 0; this.wait = new Map(); }
  static open(url) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(url);
      const p = new Page(ws);
      const t = setTimeout(() => reject(new Error("can't reach TradingView's window")), 5000);
      ws.onopen = () => { clearTimeout(t); resolve(p); };
      ws.onerror = () => { clearTimeout(t); reject(new Error("can't reach TradingView's window")); };
      ws.onmessage = (e) => {
        let m; try { m = JSON.parse(String(e.data)); } catch { return; }
        const w = p.wait.get(m.id);
        if (!w) return;
        p.wait.delete(m.id);
        m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result);
      };
    });
  }
  send(method, params = {}, timeout = 15000) {
    const id = ++this.id;
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { this.wait.delete(id); reject(new Error(`${method} timed out`)); }, timeout);
      this.wait.set(id, { resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  /** Run an expression in the page; promises are awaited, the value comes back as JSON. */
  async eval(expr, timeout) {
    const r = await this.send("Runtime.evaluate", { expression: expr, awaitPromise: true, returnByValue: true, userGesture: true }, timeout);
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description?.split("\n")[0] || r.exceptionDetails.text);
    return r.result?.value;
  }
  close() { try { this.ws.close(); } catch { /* closed */ } }
}

function edge() {
  for (const base of [process.env["ProgramFiles(x86)"], process.env.ProgramFiles, process.env.LOCALAPPDATA]) {
    if (!base) continue;
    const p = path.join(base, "Microsoft", "Edge", "Application", "msedge.exe");
    if (fs.existsSync(p)) return p;
  }
  return "msedge.exe";
}

/** The Edge flags for TradingView's own window (shared with scripts/browser_window.py). */
export function launchArgs(url) {
  return [`--user-data-dir=${PROFILE}`, `--remote-debugging-port=${PORT}`, "--no-first-run", "--no-default-browser-check", `--app=${url}`];
}

/** Whether the Dark Horses window is up (its chat opens TradingView over the browser panel by itself). */
async function appUp() {
  try {
    let port = 18443;
    try { port = JSON.parse(fs.readFileSync(path.join(HOME, "config.json"), "utf8")).port || port; } catch { /* default */ }
    const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
    return r.ok;
  } catch { return false; }
}

const isTv = (t) => t.type === "page" && /^https:\/\/([a-z0-9-]+\.)?tradingview\.com\//.test(t.url);
const isChart = (t) => isTv(t) && /\/chart\//.test(t.url);

/** Find (or open) TradingView's chart and wait until the chart API is ready. */
async function chart({ url = CHART_URL, launch = true } = {}) {
  let list = await targets();
  if (!list?.some(isTv) && launch) {
    // When this runs from the chat, the chat sees the command and opens TradingView over the browser
    // panel, where you can watch. Give it a moment; open a window ourselves if it doesn't come.
    const wait = (await appUp()) ? 24 : 0;
    for (let i = 0; i < wait && !(list = await targets())?.some(isTv); i++) await sleep(500);
    if (!list?.some(isTv)) {
      fs.mkdirSync(PROFILE, { recursive: true });
      spawn(edge(), launchArgs(url), { detached: true, stdio: "ignore", windowsHide: false }).unref();
      for (let i = 0; i < 40 && !(list = await targets())?.some(isTv); i++) await sleep(500);
    }
  }
  const t = list?.find(isChart) ?? list?.find(isTv);
  if (!t) throw new Error("TradingView isn't open. Run `open` first.");
  const page = await Page.open(t.webSocketDebuggerUrl);
  if (!isChart(t)) {
    await page.send("Page.navigate", { url });
    await sleep(1500);
  }
  for (let i = 0; i < 120; i++) {
    const ready = await page.eval(`!!(window.TradingViewApi && window.TradingViewApi._activeChartWidgetWV && ${API} && ${API}._chartWidget)`).catch(() => false);
    if (ready) return page;
    await sleep(500);
  }
  page.close();
  throw new Error("TradingView's chart didn't load. It may be asking to sign in or showing a pop-up in its window.");
}

/** Wait until the chart has data for what we asked (symbol or timeframe changes load async). */
async function settle(page, check) {
  for (let i = 0; i < 40; i++) {
    const ok = await page.eval(`(function(){ try { var b = ${BARS}; return b && b.size() > 0 && (${check}); } catch (e) { return false; } })()`).catch(() => false);
    if (ok) return true;
    await sleep(250);
  }
  return false;
}

// ---------- helpers ----------

const TF = { "1m": "1", "3m": "3", "5m": "5", "15m": "15", "30m": "30", "45m": "45", "1h": "60", "2h": "120", "3h": "180", "4h": "240",
  "1d": "D", d: "D", "1day": "D", daily: "D", "1w": "W", w: "W", weekly: "W", "1mo": "M", "1month": "M", monthly: "M", "3mo": "3M", "12mo": "12M", "1y": "12M" };
function timeframe(raw) {
  const s = String(raw).trim();
  if (/^\d+[SDWM]?$/.test(s)) return s;          // TradingView's own form: 15, 240, D, W, 3M, 30S
  if (s === "1M" || s === "M") return "M";        // capital M = month
  const k = s.toLowerCase().replace(/\s+/g, "").replace(/(min|mins|minutes?)$/, "m").replace(/(hrs?|hours?)$/, "h");
  if (TF[k]) return TF[k];
  const m = /^(\d+)m$/.exec(k); if (m) return m[1];
  const h = /^(\d+)h$/.exec(k); if (h) return String(Number(h[1]) * 60);
  throw new Error(`Unknown timeframe "${raw}". Try 5m, 15m, 1h, 4h, 1D, 1W or 1M.`);
}

const ALIASES = { ema: "Exponential Moving Average", sma: "Moving Average", ma: "Moving Average", rsi: "Relative Strength Index",
  bb: "Bollinger Bands", bollinger: "Bollinger Bands", macd: "MACD", vwap: "VWAP", atr: "Average True Range", stoch: "Stochastic",
  stochastic: "Stochastic", "stoch rsi": "Stochastic RSI", adx: "Average Directional Index", obv: "On Balance Volume", volume: "Volume",
  ichimoku: "Ichimoku Cloud", supertrend: "Supertrend", "moving average exponential": "Exponential Moving Average" };

const TYPES = { bars: 0, candles: 1, candle: 1, line: 2, area: 3, renko: 4, kagi: 5, pnf: 6, "line-break": 7, "heikin-ashi": 8, heikinashi: 8, ha: 8, hollow: 9, "hollow-candles": 9, baseline: 10, columns: 13 };

function when(raw) {
  if (raw === "now") return Math.floor(Date.now() / 1000);
  if (/^\d{9,10}$/.test(raw)) return Number(raw);
  if (/^\d{12,13}$/.test(raw)) return Math.floor(Number(raw) / 1000);
  const t = Date.parse(raw);
  if (Number.isNaN(t)) throw new Error(`Can't read the time "${raw}". Use unix seconds, an ISO date, or "now".`);
  return Math.floor(t / 1000);
}
function price(raw) {
  const n = Number(String(raw).replace(/,/g, ""));
  if (!Number.isFinite(n)) throw new Error(`"${raw}" isn't a price.`);
  return n;
}
const js = (v) => JSON.stringify(v);

function flags(argv) {
  const pos = [], opt = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) { const [k, v] = a.slice(2).split("="); opt[k] = v ?? argv[++i]; }
    else pos.push(a);
  }
  return { pos, opt };
}

// ---------- commands ----------

const STATE = `(function(){
  var c = ${API}, out = {};
  try { out.symbol = c.symbol(); } catch (e) {}
  try { var x = c.symbolExt() || {}; out.description = x.description; out.exchange = x.exchange; out.type = x.type; } catch (e) {}
  try { out.timeframe = c.resolution(); } catch (e) {}
  try { out.chart_type = c.chartType(); } catch (e) {}
  try { out.indicators = c.getAllStudies().map(function(s){ return { id: s.id, name: s.name }; }); } catch (e) {}
  try { out.drawings = c.getAllShapes().length; } catch (e) {}
  try { var b = ${BARS}, v = b.valueAt(b.lastIndex()); out.last_bar = { time: new Date(v[0]*1000).toISOString(), open: v[1], high: v[2], low: v[3], close: v[4], volume: v[5] || 0 }; } catch (e) {}
  try { out.signed_in = !!(window.user && window.user.username && window.user.username !== 'Guest'); out.user = (window.user && window.user.username) || null; out.plan = (window.user && (window.user.pro_plan || window.user.plan)) || null; } catch (e) {}
  out.url = location.href;
  return out;
})()`;

const STUDY_VALUES = `(function(){
  var c = ${API}, model = c._chartWidget.model(), out = [];
  var sources = model.model().dataSources();
  for (var i = 0; i < sources.length; i++) {
    var s = sources[i];
    if (!s.metaInfo || s === model.mainSeries()) continue;
    try {
      var meta = s.metaInfo(), name = meta.description || meta.shortDescription;
      if (!name || !meta.plots) continue;
      var d = s.data && s.data(), last = d && d.size && d.size() > 0 && d.last && d.last();
      var row = last && (last.value || last);
      var vals = {};
      if (row) for (var p = 0; p < meta.plots.length; p++) {
        var pid = meta.plots[p].id, sty = meta.styles && meta.styles[pid];
        var v = row[p + 1];
        if (typeof v === 'number' && isFinite(v)) vals[(sty && sty.title) || pid] = v;
      }
      var sid = s.id && s.id();
      if (String(sid).indexOf('ESD$') === 0) continue;  // TradingView's own hidden helpers (dividends, splits ...)
      var st = s.status && s.status();
      out.push(Object.assign({ id: sid, name: name, values: vals }, row ? {} : { note: st && st.type === 0 ? 'still loading' : 'no data' }));
    } catch (e) {}
  }
  return out;
})()`;

async function run(cmd, argv) {
  const { pos, opt } = flags(argv);
  switch (cmd) {
    case "open": {
      const url = pos[0] ? `${CHART_URL}?symbol=${encodeURIComponent(pos[0])}` : CHART_URL;
      const page = await chart({ url });
      try { return { ok: true, ...(await page.eval(STATE)) }; } finally { page.close(); }
    }
    case "status": {
      const page = await chart();
      try { return { ok: true, ...(await page.eval(STATE)) }; } finally { page.close(); }
    }
    case "symbol": {
      if (!pos[0]) throw new Error("Which symbol? e.g. OANDA:XAUUSD, NASDAQ:AAPL, BINANCE:BTCUSDT");
      const page = await chart();
      try {
        await page.eval(`new Promise(function(res){ ${API}.setSymbol(${js(pos[0])}, function(){ res(true); }); setTimeout(function(){ res(false); }, 8000); })`, 12000);
        const want = pos[0].toUpperCase().split(":").pop();
        await settle(page, `${API}.symbol().toUpperCase().split(':').pop() === ${js(want)}`);
        return { ok: true, ...(await page.eval(STATE)) };
      } finally { page.close(); }
    }
    case "search": {
      if (!pos.length) throw new Error("Search for what?");
      const q = pos.join(" ");
      const r = await fetch(`https://symbol-search.tradingview.com/symbol_search/v3/?text=${encodeURIComponent(q)}&hl=0&lang=en&domain=production&search_type=`, {
        headers: { origin: "https://www.tradingview.com", referer: "https://www.tradingview.com/" }, signal: AbortSignal.timeout(8000),
      });
      if (!r.ok) throw new Error(`symbol search answered ${r.status}`);
      const d = await r.json();
      const strip = (s) => String(s ?? "").replace(/<\/?em>/g, "");
      return { ok: true, results: (d.symbols ?? d).slice(0, 12).map((s) => ({ symbol: `${s.prefix || s.exchange}:${strip(s.symbol)}`, name: strip(s.description), type: s.type, exchange: s.exchange })) };
    }
    case "timeframe": case "interval": case "resolution": {
      if (!pos[0]) throw new Error("Which timeframe? e.g. 15m, 1h, 4h, 1D");
      const tf = timeframe(pos[0]);
      const page = await chart();
      try {
        await page.eval(`new Promise(function(res){ ${API}.setResolution(${js(tf)}, function(){ res(true); }); setTimeout(function(){ res(false); }, 8000); })`, 12000);
        await settle(page, `${API}.resolution() === ${js(tf)}`);
        return { ok: true, ...(await page.eval(STATE)) };
      } finally { page.close(); }
    }
    case "type": case "chart-type": {
      const n = TYPES[String(pos[0] ?? "").toLowerCase()];
      if (n === undefined) throw new Error(`Chart types: ${Object.keys(TYPES).join(", ")}`);
      const page = await chart();
      try { await page.eval(`${API}.setChartType(${n})`); return { ok: true, chart_type: await page.eval(`${API}.chartType()`) }; } finally { page.close(); }
    }
    case "indicators": {
      const page = await chart();
      try { return { ok: true, indicators: await page.eval(`${API}.getAllStudies()`) }; } finally { page.close(); }
    }
    case "add-indicator": {
      const name = pos.join(" ");
      if (!name) throw new Error(`Which indicator? e.g. "Relative Strength Index", "MACD", "Bollinger Bands", "Moving Average Exponential", "Volume"`);
      const inputs = opt.inputs ? JSON.parse(opt.inputs) : null;
      const page = await chart();
      try {
        const before = await page.eval(`${API}.getAllStudies().map(function(s){return s.id;})`);
        // createStudy's promise can hang until the study's data loads, so start it and watch the list instead.
        const err = await page.eval(`new Promise(function(res){
          try { ${API}.createStudy(${js(ALIASES[name.toLowerCase()] ?? name)}, false, false).then(function(){ res(null); }, function(e){ res(String(e && e.message || e)); }); }
          catch (e) { res(String(e && e.message || e)); }
          setTimeout(function(){ res(null); }, 1500);
        })`);
        if (err) throw new Error(`TradingView didn't add "${name}" (${err}). Use its full name as the Indicators list shows it, e.g. "Exponential Moving Average".`);
        let added = null;
        for (let i = 0; i < 120 && !added; i++) {
          const now = await page.eval(`${API}.getAllStudies()`);
          added = now.find((s) => !before.includes(s.id)) ?? null;
          if (!added) await sleep(250);
        }
        if (!added) throw new Error(`TradingView didn't add "${name}". Use its full name as it appears in the Indicators list.`);
        let applied;
        if (inputs) {
          applied = await page.eval(`(function(){
            var st = ${API}.getStudyById(${js(added.id)}), cur = st.getInputValues(), want = ${js(inputs)}, done = {}, unknown = [];
            var norm = function(s){ return String(s).toLowerCase().replace(/[^a-z0-9]/g,''); };
            for (var k in want) {
              var hit = null;
              for (var i = 0; i < cur.length; i++) if (cur[i].id === k || norm(cur[i].id) === norm(k)) hit = cur[i];
              if (hit) { hit.value = want[k]; done[hit.id] = want[k]; } else unknown.push(k);
            }
            st.setInputValues(cur);
            return { applied: done, unknown: unknown, inputs: st.getInputValues() };
          })()`);
        }
        return { ok: true, added, ...(applied && { inputs: applied }) };
      } finally { page.close(); }
    }
    case "remove-indicator": {
      const which = pos.join(" ");
      if (!which) throw new Error("Which indicator? Give its id or name, or `all`.");
      const page = await chart();
      try {
        const removed = await page.eval(`(function(){
          var c = ${API}, w = ${js(which)}.toLowerCase(), gone = [];
          c.getAllStudies().forEach(function(s){
            if (w === 'all' ? !/^volume$/i.test(s.name) : (s.id.toLowerCase() === w || s.name.toLowerCase() === w)) { c.removeEntity(s.id); gone.push(s); }
          });
          return gone;
        })()`);
        return { ok: removed.length > 0, removed, ...(removed.length ? {} : { error: `No indicator matches "${which}".` }) };
      } finally { page.close(); }
    }
    case "values": {
      const page = await chart();
      try { return { ok: true, symbol: await page.eval(`${API}.symbol()`), timeframe: await page.eval(`${API}.resolution()`), indicators: await page.eval(STUDY_VALUES) }; } finally { page.close(); }
    }
    case "bars": case "ohlcv": {
      const n = Math.min(Math.max(Number(pos[0]) || 50, 1), 2000);
      const page = await chart();
      try {
        const bars = await page.eval(`(function(){
          var b = ${BARS}, end = b.lastIndex(), start = Math.max(b.firstIndex(), end - ${n} + 1), out = [];
          for (var i = start; i <= end; i++) { var v = b.valueAt(i); if (v) out.push([new Date(v[0]*1000).toISOString(), v[1], v[2], v[3], v[4], v[5] || 0]); }
          return out;
        })()`);
        return { ok: true, symbol: await page.eval(`${API}.symbol()`), timeframe: await page.eval(`${API}.resolution()`), columns: ["time", "open", "high", "low", "close", "volume"], bars };
      } finally { page.close(); }
    }
    case "drawings": {
      const page = await chart();
      try { return { ok: true, drawings: await page.eval(`${API}.getAllShapes()`) }; } finally { page.close(); }
    }
    case "hline": {
      const p = price(pos[0]);
      const page = await chart();
      try {
        const id = await page.eval(`(function(){ var c = ${API}, b = ${BARS}, t = b.valueAt(b.lastIndex())[0];
          return c.createShape({ time: t, price: ${p} }, { shape: 'horizontal_line', text: ${js(opt.text ?? "")}, overrides: ${opt.text ? "{ showLabel: true }" : "{}"} }); })()`);
        return { ok: true, id: await Promise.resolve(id), price: p };
      } finally { page.close(); }
    }
    case "draw": {
      const [shape, t1, p1, t2, p2] = pos;
      if (!shape || !t1 || !p1) throw new Error("draw <shape> <time> <price> [<time2> <price2>]");
      const pts = [{ time: when(t1), price: price(p1) }];
      if (t2 && p2) pts.push({ time: when(t2), price: price(p2) });
      const page = await chart();
      try {
        const options = js({ shape, text: opt.text ?? "", ...(opt.text && { overrides: { showLabel: true } }) });
        const id = await page.eval(pts.length > 1
          ? `Promise.resolve(${API}.createMultipointShape(${js(pts)}, ${options}))`
          : `Promise.resolve(${API}.createShape(${js(pts[0])}, ${options}))`);
        if (!id) throw new Error(`TradingView didn't draw "${shape}". Check the shape name.`);
        return { ok: true, id, shape, points: pts };
      } finally { page.close(); }
    }
    case "remove-drawing": {
      const which = pos[0];
      if (!which) throw new Error("Which drawing? Give its id, or `all`.");
      const page = await chart();
      try {
        if (which === "all") { const n = await page.eval(`${API}.getAllShapes().length`); await page.eval(`${API}.removeAllShapes()`); return { ok: true, removed: n }; }
        await page.eval(`${API}.removeEntity(${js(which)})`);
        return { ok: true, removed: which };
      } finally { page.close(); }
    }
    case "alerts": {
      const page = await chart();
      try {
        const d = await page.eval(`fetch('https://pricealerts.tradingview.com/list_alerts', { credentials: 'include' }).then(function(r){ return r.json(); })`);
        if (d?.s !== "ok") throw new Error(d?.errmsg || "TradingView didn't list alerts. Is the TradingView window signed in?");
        return { ok: true, alerts: (d.r ?? []).map((a) => {
          let sym = a.symbol; try { sym = JSON.parse(String(a.symbol).replace(/^=/, "")).symbol; } catch { /* keep */ }
          return { id: a.alert_id, symbol: sym, message: a.message, active: a.active, condition: a.condition, created: a.create_time, last_fired: a.last_fire_time, expires: a.expiration };
        }) };
      } finally { page.close(); }
    }
    case "alert": {
      const kinds = { above: "greater", greater: "greater", below: "less", less: "less", cross: "cross", crossing: "cross" };
      const kind = kinds[String(pos[0] ?? "").toLowerCase()];
      if (!kind || pos[1] === undefined) throw new Error("alert above|below|cross <price> [--message ...]");
      const p = price(pos[1]);
      const page = await chart();
      try {
        const d = await page.eval(`(function(){
          var ms = ${API}._chartWidget.model().mainSeries();
          var sym = (ms.proSymbol && ms.proSymbol()) || ${API}.symbol();
          var verb = ${js(kind)} === 'greater' ? 'above' : ${js(kind)} === 'less' ? 'below' : 'crossing';
          var msg = ${js(opt.message ?? "")} || (sym.split(':').pop() + ' ' + verb + ' ' + ${p});
          var payload = { conditions: [{ type: ${js(kind)}, frequency: 'on_first_fire', series: [{ type: 'barset' }, { type: 'value', value: ${p} }], resolution: '1' }],
            symbol: '={"symbol":"' + sym + '"}', resolution: '1', message: msg, sound_file: 'alert/fired', sound_duration: 0,
            popup: true, auto_deactivate: true, email: false, sms_over_email: false, mobile_push: true, web_hook: null, name: null,
            expiration: new Date(Date.now() + 30*24*3600*1000).toISOString(), active: true, ignore_warnings: true };
          return fetch('https://pricealerts.tradingview.com/create_alert', { method: 'POST', credentials: 'include',
            headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: JSON.stringify({ payload: payload }) })
            .then(function(r){ return r.json(); }).then(function(d){ d.symbol = sym; d.message = msg; return d; });
        })()`);
        if (d?.s !== "ok") throw new Error((d?.err && d.err.code) || d?.errmsg || "TradingView refused the alert. Is the TradingView window signed in?");
        return { ok: true, id: d.r?.alert_id ?? null, symbol: d.symbol, condition: pos[0], price: p, message: d.message };
      } finally { page.close(); }
    }
    case "delete-alert": {
      const ids = pos.map(Number).filter(Number.isFinite);
      if (!ids.length) throw new Error("Which alert id? See `alerts`.");
      const page = await chart();
      try {
        const d = await page.eval(`fetch('https://pricealerts.tradingview.com/delete_alerts', { method: 'POST', credentials: 'include',
          headers: { 'content-type': 'text/plain;charset=UTF-8' }, body: ${js(JSON.stringify({ payload: { alert_ids: ids } }))} }).then(function(r){ return r.json(); })`);
        if (d?.s !== "ok") throw new Error(d?.errmsg || "TradingView didn't delete it.");
        return { ok: true, deleted: ids };
      } finally { page.close(); }
    }
    case "screenshot": {
      const file = path.resolve(pos[0] || path.join(HOME, "tradingview", `chart-${Date.now()}.png`));
      const page = await chart();
      try {
        const shot = await page.send("Page.captureScreenshot", { format: "png" });
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, Buffer.from(shot.data, "base64"));
        return { ok: true, file };
      } finally { page.close(); }
    }
    default:
      throw new Error(`Unknown command "${cmd ?? ""}". Run with --help for the list.`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1"));
if (isMain) {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "--help" || cmd === "-h" || cmd === "help") {
    const src = fs.readFileSync(new URL(import.meta.url), "utf8");
    console.log(src.split("*/")[0].replace(/^#!.*\n\/\*\*\n/, "").replace(/^ \* ?/gm, ""));
    process.exit(0);
  }
  run(cmd, rest).then(
    (out) => { console.log(JSON.stringify(out)); process.exit(out.ok === false ? 1 : 0); },
    (e) => { console.log(JSON.stringify({ ok: false, error: e.message })); process.exit(1); },
  );
}
