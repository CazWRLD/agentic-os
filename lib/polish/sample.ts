/** The example that ships with Polish: a made-up pottery studio's bookings screen, rough to finished in six steps. */
import type { Step } from "./types";

export const SAMPLE_TITLE = "Example: pottery studio bookings";

const ICON: Record<string, string> = {
  week: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  classes: '<path d="M7 4h10M8 4c0 4-4 5-4 10a7 7 0 0 0 7 7h2a7 7 0 0 0 7-7c0-5-4-6-4-10"/>',
  people: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0M16 5a3.5 3.5 0 0 1 0 6.5M18 14.5a6.5 6.5 0 0 1 3.5 5.5"/>',
  kiln: '<path d="M4 21V10a8 8 0 0 1 16 0v11zM9 21v-5a3 3 0 0 1 6 0v5"/>',
  money: '<rect x="3" y="6" width="18" height="13" rx="2"/><path d="M3 11h18M7 15h4"/>',
};
const DAYS: [string, number][] = [["Mon", 14], ["Tue", 22], ["Wed", 18], ["Thu", 31], ["Fri", 27], ["Sat", 40], ["Sun", 33]];
const ROOM = 40;

const BASE = `*{box-sizing:border-box;margin:0}body{font-family:Arial,sans-serif;width:1200px;height:780px;overflow:hidden;display:flex;background:linear-gradient(135deg,#3b0a8f,#7a1fd1 55%,#c026d3);color:#fff}
aside{width:236px;padding:19px 11px;background:rgba(20,4,60,.55)}.brand{font-size:23px;font-weight:800;padding:3px 9px 21px;background:linear-gradient(90deg,#ff8ad4,#8ad4ff);-webkit-background-clip:text;color:transparent}
nav a{display:flex;align-items:center;gap:7px;padding:9px 13px;margin-bottom:5px;border-radius:14px;font-size:15px;font-weight:700;color:#d9c7ff}nav a.on{background:linear-gradient(90deg,#ff4fa3,#8b5cf6);color:#fff;box-shadow:0 6px 22px rgba(255,79,163,.6)}nav svg{width:18px;height:18px;fill:none;stroke:currentColor;stroke-width:1.7;stroke-linecap:round;stroke-linejoin:round}
main{flex:1;padding:27px 33px 15px 21px}h1{font-size:33px;font-weight:800;margin-bottom:5px}.sub{font-size:14px;color:#c9a9ff;margin-bottom:17px}
.stats{display:flex;gap:11px;margin-bottom:23px}.stat{flex:1;padding:13px 19px 17px 15px;border-radius:22px;box-shadow:0 10px 34px rgba(0,0,0,.4)}.stat:nth-child(1){background:linear-gradient(135deg,#ff7a18,#ff3d77)}.stat:nth-child(2){background:linear-gradient(135deg,#00c6ff,#0072ff)}.stat:nth-child(3){background:linear-gradient(135deg,#1fd18a,#0b9e8e)}
.stat span{font-size:13px;font-weight:700;display:block}.stat b{font-size:31px;display:block;margin:3px 0 2px}.stat em{font-size:12px;font-style:normal;color:rgba(255,255,255,.75)}
.row{display:flex;gap:17px}.card{border-radius:18px;padding:21px 17px;background:rgba(255,255,255,.12);border:2px solid rgba(255,255,255,.25);box-shadow:0 14px 40px rgba(0,0,0,.35)}.chart{flex:1.55}.next{flex:1}
h2{font-size:19px;font-weight:800;margin-bottom:13px}.bars{display:flex;align-items:flex-end;gap:9px;height:300px}.bar{flex:1;height:100%;display:flex;flex-direction:column;justify-content:flex-end;text-align:center}.bar i{display:block;border-radius:12px 12px 0 0;background:linear-gradient(#ff8ad4,#8b5cf6)}.bar small{font-size:11px;color:#c9a9ff;margin-top:6px}.bar u{display:none;text-decoration:none}
li{list-style:none;display:flex;align-items:center;gap:9px;padding:11px 7px;border-bottom:1px solid rgba(255,255,255,.2);font-size:14px}ul{padding:0}li div{flex:1}li b{display:block;font-size:16px}li span{font-size:12px;color:#c9a9ff}li s{text-decoration:none;font-size:11px;font-weight:700;padding:4px 9px;border-radius:99px;background:#ff4fa3}
button{border:0;font:inherit;font-size:17px;font-weight:800;color:#fff;padding:13px;width:100%;margin-top:15px;border-radius:99px;background:linear-gradient(90deg,#ff4fa3,#8b5cf6);box-shadow:0 8px 26px rgba(255,79,163,.6)}`;

const LAYERS = [
  // 1 Spacing: everything sits on steps of 8
  `aside{padding:24px 16px}.brand{padding:0 8px 24px}nav a{padding:8px;gap:8px;margin-bottom:8px}main{padding:32px}h1{margin-bottom:8px}.sub{margin-bottom:24px}.stats{gap:16px;margin-bottom:16px}.stat{padding:16px}.stat b{margin:8px 0}.row{gap:16px}.card{padding:24px}h2{margin-bottom:16px}.bars{gap:16px;height:304px}.bar small{margin-top:8px}li{padding:8px 0;gap:8px}li s{padding:4px 8px}button{padding:8px;margin-top:16px}`,
  // 2 Colour: paper, ink, one green
  `body{background:#f6f5f1;color:#1d1f1c}aside{background:#eceae3}.brand{background:none;color:#1d1f1c}nav a{color:#55584f}nav a.on{background:#fff;color:#1d1f1c;box-shadow:none}.sub,.stat em,.bar small,li span{color:#64675d}.stat:nth-child(n),.card{background:#fff;border:1px solid #e0ded5}.bar i{background:#1f6b53}li{border-color:#eceae3}li s{background:#eceae3;color:#1d1f1c}button{background:#1f6b53;box-shadow:none}`,
  // 3 Type: one face, four sizes, weight only where it earns it
  `body{font-family:"Segoe UI",system-ui,sans-serif}.brand{font-size:16px;font-weight:600}nav a{font-size:14px;font-weight:400}nav a.on{font-weight:600}h1{font-size:28px;font-weight:600;letter-spacing:-.02em}.sub,li,button{font-size:14px}.stat span{font-size:14px;font-weight:400}.stat b{font-size:28px;font-weight:600;letter-spacing:-.02em;font-variant-numeric:tabular-nums}.stat em,.bar small,li span,li s{font-size:12px}h2,li b{font-size:16px;font-weight:600}li b{font-size:14px}li s{font-weight:400}button{font-weight:600}`,
  // 4 Shape: two corners, no shadows, drawn icons
  `.stat,.card{border-radius:12px;box-shadow:none}nav a,button,li s{border-radius:8px}.bar i{border-radius:8px 8px 0 0}`,
  // 5 Words
  ``,
  // 6 The chart answers a question: which days have room left?
  `.bar{position:relative}.bar i{position:relative;background:#b9cfc4}.bar::before{content:"";position:absolute;left:0;right:0;bottom:24px;height:256px;border-radius:8px 8px 0 0;background:#f6f5f1}.bar.full i{background:#1f6b53}.bar u{display:block;position:relative;font-size:12px;margin-bottom:8px;color:#1d1f1c;font-variant-numeric:tabular-nums}.bar.full u{color:#1f6b53;font-weight:600}`,
];

function page(n: number): string {
  const drawn = n >= 4, plain = n >= 5, room = n >= 6;
  const icon = (k: string, e: string) => (drawn ? `<svg viewBox="0 0 24 24">${ICON[k]}</svg>` : `<span>${e}</span>`);
  const e = (s: string) => (drawn ? "" : s);
  const nav: [string, string, string][] = [["week", "📅", plain ? "This week" : "Dashboard"], ["classes", "🏺", "Classes"], ["people", "👥", plain ? "Students" : "Customers"], ["kiln", "🔥", plain ? "Kiln" : "Kiln Management"], ["money", "💰", plain ? "Payments" : "Revenue"]];
  const next: [string, string, string][] = [["Wheel throwing", "Today, 6:00 pm with Ana", "2 left"], ["Glazing basics", "Thu, 10:00 am with Joel", "5 left"], ["Hand building", "Thu, 6:30 pm with Ana", "Full"], ["Open studio", "Fri, 2:00 pm", "9 left"]];
  return `<title>Bookings</title><style>${BASE}${LAYERS.slice(0, n).join("\n")}</style>
<aside><div class="brand">${e("✨ ")}Claybank</div><nav>${nav.map(([k, m, t], i) => `<a class="${i ? "" : "on"}">${icon(k, m)}${t}</a>`).join("")}</nav></aside>
<main><h1>${plain ? "This week" : `Welcome back, Superstar!${e(" 🎉")}`}</h1><p class="sub">${plain ? "185 of 280 places booked" : `Here's what's happening with your business today${e(" 🚀")}`}</p>
<div class="stats"><div class="stat"><span>${e("🎟️ ")}${plain ? "Places booked" : "Total Bookings"}</span><b>185</b><em>${plain ? "21 more than last week" : `${e("🔥 ")}+12.8% growth!`}</em></div><div class="stat"><span>${e("💸 ")}${plain ? "Taken this week" : "Revenue Generated"}</span><b>$6,475</b><em>${plain ? "$35 a place on average" : `${e("📈 ")}Amazing work!`}</em></div><div class="stat"><span>${e("⭐ ")}${plain ? "First-time students" : "New Customers"}</span><b>23</b><em>${plain ? "1 in 8 of all places" : `${e("💪 ")}Keep it up!`}</em></div></div>
<div class="row"><section class="card chart"><h2>${e("📊 ")}${room ? "Saturday is full, Monday has the most room" : plain ? "Places booked each day" : "Bookings Overview"}</h2><div class="bars">${DAYS.map(([d, v]) => `<div class="bar${v >= ROOM ? " full" : ""}"><u>${v >= ROOM ? "Full" : `${ROOM - v} left`}</u><i style="height:${Math.round((v / ROOM) * 256)}px"></i><small>${room ? d : `${d} ${v}/${ROOM}`}</small></div>`).join("")}</div></section>
<section class="card next"><h2>${e("⏰ ")}${plain ? "Next classes" : "Upcoming Classes"}</h2><ul>${next.map(([a, b, c]) => `<li>${e("<span>🎨</span>")}<div><b>${a}</b><span>${b}</span></div><s>${c}</s></li>`).join("")}</ul><button>${plain ? "Add a class" : `Get Started${e(" 👉")}`}</button></section></div></main>`;
}

const STEPS: Omit<Step, "html">[] = [
  { name: "Before", changes: [] },
  { name: "Spacing", changes: [
    { what: "Page margin is the same on every side", from: "27 33 15 21", to: "32", at: "main", why: "Uneven edges read as a mistake before anyone knows why." },
    { what: "Number cards share one inner margin", from: "13 19 17 15", to: "16", at: ".stat" },
    { what: "Every gap is a step of 8", from: "17", to: "16", at: ".row" },
  ] },
  { name: "Colour", changes: [
    { what: "Background is quiet paper", from: "3-colour gradient", to: "#f6f5f1", at: "main", why: "A loud background competes with every number on it." },
    { what: "One accent, kept for the main action and the data", from: "a colour per card", to: "1 green", at: "button" },
    { what: "Small text is dark enough to read", from: "#c9a9ff", to: "#64675d", at: ".sub" },
  ] },
  { name: "Type", changes: [
    { what: "Four text sizes instead of eleven", to: "28, 16, 14, 12", at: "h1", why: "Fewer sizes make it plain which text matters most." },
    { what: "Bold only marks titles and numbers", at: ".stat b" },
    { what: "Menu text is regular; the open page is bold", from: "700", to: "400", at: "nav" },
  ] },
  { name: "Shape", changes: [
    { what: "One set of drawn icons replaces emoji", from: "21 emoji", to: "5 icons", at: "nav", why: "Emoji bring their own colours and change on every device." },
    { what: "Cards share one corner, controls another", from: "5 shapes", to: "12 and 8", at: ".card" },
    { what: "Shadows are gone; a thin line does the job", at: ".stat" },
  ] },
  { name: "Words", changes: [
    { what: "The title says what this is", from: "Welcome back, Superstar!", to: "This week", at: "h1", why: "A heading should help someone who opened the page in a hurry." },
    { what: "Cheering is replaced by a fact", from: "Amazing work!", to: "$35 a place on average", at: ".stat:nth-child(2) em" },
    { what: "The button names its action", from: "Get Started", to: "Add a class", at: "button" },
  ] },
  { name: "The point", changes: [
    { what: "The chart's title is its answer", from: "Places booked each day", to: "Saturday is full…", at: ".chart h2", why: "The studio needs to know where there is room, so the chart says so." },
    { what: "Each bar shows the places left", from: "14/40", to: "26 left", at: ".bar:nth-child(1)" },
    { what: "Only the full day gets the strong green", at: ".bar.full" },
  ] },
];

export const sampleSteps = (): Step[] => STEPS.map((s, n) => ({ ...s, html: page(n) }));
