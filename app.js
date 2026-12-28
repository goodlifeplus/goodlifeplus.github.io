"use strict";
const shekel = new Intl.NumberFormat("he-IL", { style: "currency", currency: "ILS" });
const plain = new Intl.NumberFormat("he-IL", { maximumFractionDigits: 3 });
const money = v => "\u2068" + shekel.format(v) + "\u2069";
const percent = v => "\u2068" + v.toFixed(1) + "%\u2069";
const iso = d => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
const shift = (day, n) => { const d = new Date(day + "T12:00:00"); d.setDate(d.getDate() + n); return iso(d); };
const short = day => `${day.slice(8, 10)}.${day.slice(5, 7)}`;
const WEEKDAYS = ["ראשון", "שני", "שלישי", "רביעי", "חמישי", "שישי", "שבת"];
const TITLES = { basket: "סל", today: "מכירות", receipts: "קבלות", items: "מוצרים", order: "הזמנות", unsold: "מוצרים תקועים", costs: "עלויות לבדיקה", stock: "מלאי", workers: "צוות", taken: "נלקח מהחנות", count: "ספירת מלאי", log: "תנועות מלאי", more: "עוד" };
const HISTORY = "2026-11-23", VAT = 1.18, MARKUP = 1.3;  // first day of saved sales; prices include VAT, costs do not; the cost of the general department is estimated as price before VAT / MARKUP
let grouped = false, orderFrom = null; const orderQty = new Map();  // typed order quantities by barcode
const daily = t => t === "today" || t === "receipts";  // screens that show one day
let access = "", expires = 0, refreshing = null, tab = "today", turn = 0;

// ---- sign in ----
let era = 0;  // goes up at every sign-out, so an answer that arrives late cannot sign in again
function keep(s) { access = s.access_token; expires = Date.now() + (s.expires_in - 60) * 1000; session.set("refresh", s.refresh_token); if (!session.get("used")) session.set("used", String(Date.now())); }
function signedOut(text) { turn++; era++; refreshing = null; orderFrom = null; orderQty.clear(); $("search").value = ""; clearPicked(); $("receive").reset(); scanner.stop(); access = ""; expires = 0; session.set("refresh", ""); session.set("used", ""); $("logout").hidden = true; $("login").reset(); $("title").textContent = "כניסה"; $("app").hidden = $("nav").hidden = true; $("login").hidden = false; $("view").textContent = ""; dispatchEvent(new Event("signedout")); message(text || ""); }
async function token() {
  if (access && Date.now() < expires) return access;
  const mine = era, gone = () => Object.assign(new Error(""), { quiet: true });
  if (!session.get("refresh")) throw gone();
  refreshing ??= request("/auth/v1/token?grant_type=refresh_token", { refresh_token: session.get("refresh") }).then(s => { if (mine === era) keep(s); }).finally(() => { if (mine === era) refreshing = null; });
  try { await refreshing; if (mine !== era) throw gone(); } catch (e) { if (mine !== era) throw gone(); if (e.status) { signedOut("צריך להיכנס שוב."); e.quiet = true; } throw e; }
  return access;
}
const rpc = async (name, args = {}) => request("/rest/v1/rpc/" + name, args, await token());

/** Reads rows from a table. */
async function read(path) { const r = await timed(CONFIG.url + "/rest/v1/" + path, { headers: { apikey: CONFIG.key, Authorization: "Bearer " + await token() } }); if (!r.ok) throw new Error("הייתה תקלה. כדאי לנסות שוב."); return r.data; }

/** What is wrong with the update from the register, in plain words. Nothing when all is well. */
function health(h) {
  const at = t => `${short(t)} ${t.slice(11, 16)}`, out = [], minutes = h.ok_at ? (new Date(h.now) - new Date(h.ok_at)) / 60000 : Infinity;
  const why = !h.error ? "" : /^(E[A-Z]+|PROTOCOL|HANDSHAKE)/.test(h.error) && !/^ER_/.test(h.error) ? "אין חיבור לאביב." : /^ER_ACCESS/.test(h.error) ? "אביב לא מקבל את הכניסה." : /^APP_/.test(h.error) ? "הנתונים הגיעו מאביב, אבל השמירה נכשלה." : "אביב החזיר תקלה.";
  if (minutes > 20) out.push(`העדכון מהקופה נעצר. ${h.ok_at ? `המכירות והמלאי כאן נכונים רק עד ${at(h.ok_at)}.` : "עוד לא היה עדכון."} ${why}`.trim());
  else if (h.error) out.push(`העדכון האחרון מהקופה נכשל. ${why} יהיה ניסיון נוסף לבד בעוד כמה דקות.`);
  if (h.late?.deals) out.push(`${h.late.deals === 1 ? "עסקה אחת" : `${plain.format(h.late.deals)} עסקאות`}${hidden ? "" : ` (${money(h.late.total)})`} מ-${short(h.late.from)}${short(h.late.from) === short(h.late.to) ? "" : ` עד ${short(h.late.to)}`} עוד מחכות לסגירת Z מאביב. הן נשארות במכירות ובמלאי. אם הייתה סגירת Z, כדאי לבדוק עם אביב.`);
  if (h.skipped) out.push(`${h.skipped === 1 ? "שורה אחת" : `${plain.format(h.skipped)} שורות`} מאביב לא נקראו, ולכן לא נכנסו: ${h.skipped_rows.join(" ; ")}`);
  return out;
}

// ---- small building blocks ----
const weekday = day => WEEKDAYS[new Date(day + "T12:00:00").getDay()];
const change = p => el("em", { className: p < -0.5 ? "down" : p > 0.5 ? "up" : "", textContent: `${p < -0.5 ? "▼" : p > 0.5 ? "▲" : "="} \u2068${Math.abs(p).toFixed(0)}%\u2069` });
const count = n => n === 1 ? "מוצר אחד" : `${plain.format(n)} מוצרים`;
const runningOut = r => Boolean(r.low);  // decided on the server: at the minimum or below it, or few days left when no minimum was set
const hasMin = r => r.min !== null && r.min !== undefined;
/** What to order: enough for the chosen days, and still at the minimum after them. */
const suggested = (r, days) => { const base = hasMin(r) ? Math.max(r.daily * days + r.min, r.min * 2) : r.daily * Math.max(days, r.cover); return Math.max(1, Math.ceil(base - Math.max(r.stock, 0) - 1e-9)); };
/** A button that opens the minimum of one item for editing. */
function minimum(r) {
  const button = el("button", { type: "button", className: "second small" }), qty = el("input", { type: "number", inputMode: "decimal", min: 0, max: 100000, step: "any", className: "order", ariaLabel: `מינימום: ${r.name}` });
  const label = () => { button.textContent = hasMin(r) ? `מינימום: ${plain.format(r.min)}. לשינוי` : "לקבוע מינימום"; };
  const save = async value => { try { await rpc("item_min", { p_barcode: r.barcode, p_min: value }); r.min = value; label(); box.hidden = true; button.textContent = value === null ? "המינימום הוסר" : `נשמר. מינימום: ${plain.format(value)}`; } catch (err) { if (!err.quiet) button.textContent = "לא נשמר. לנסות שוב"; } };
  const box = el("div", { className: "minbox", hidden: true }, qty, el("button", { type: "button", textContent: "שמירה", onclick() { if (qty.value !== "" && qty.reportValidity()) save(Number(qty.value)); } }), el("button", { type: "button", className: "second", textContent: "בלי מינימום", onclick: () => save(null) }));
  qty.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); box.children[1].click(); } };
  button.onclick = () => { box.hidden = !box.hidden; if (!box.hidden) { qty.value = hasMin(r) ? r.min : ""; qty.focus(); } };
  label(); return el("div", {}, button, box);
}
/** A button that corrects the count of one item: what is typed is all there is now, and replaces what was counted. Only the owner can do it; the server checks.
 *  The number is read again before saving, so nothing that came in meanwhile is replaced without being seen. done: updates the screen. said: the text of the button. */
function recount(r, done = () => {}, said = "עריכה") {
  const button = el("button", { type: "button", className: "second small", textContent: said, ariaLabel: `עריכת הכמות: ${r.name}` }), qty = el("input", { type: "number", inputMode: "decimal", min: 0, max: 100000, step: "any", className: "order", ariaLabel: `כמה יש עכשיו: ${r.name}` });
  const inStock = v => v === undefined ? "" : v === null ? "עוד לא נספר" : plain.format(v), REAL = "כמה יש באמת, בכל המקומות ביחד?";
  let sent = null, seen = { stock: r.stock }, opened = 0;  // sent: the same code goes with a second try of the same number, so it is recorded once
  /** Stock and last count as they are now. Nothing when the item is not in the catalog any more. */
  const look = async () => { const [s, all] = await Promise.all([rpc("owner_count_status", { p_barcode: r.barcode }), rpc("stock_now")]); return s.error || s.barcode !== r.barcode ? null : { stock: all.find(x => x.barcode === r.barcode)?.stock ?? null, last: s.seen }; };
  const tell = (text, bad) => { ask.textContent = text; ask.className = bad ? "warn" : "muted"; };
  const save = el("button", { type: "button", textContent: "שמירה", async onclick() {
    if (!qty.reportValidity()) return; if (qty.value === "") return qty.focus();
    const n = Math.round(Number(qty.value) * 1000) / 1000, mine = era;
    if (!confirm(`לשנות את הכמות במלאי?\n${r.name}${codeLine(r.barcode)}\n${seen.stock === undefined ? "" : `היה: ${inStock(seen.stock)}\n`}יהיה: ${plain.format(n)}\nזה מחליף את כל מה שנספר במוצר הזה.`)) return;
    save.disabled = true; opened++;
    try {
      const now = await look(); if (mine !== era) return;
      if (!now) tell("לא נשמר. המוצר כבר לא בקטלוג.", true);
      else {
        const again = sent?.n === n && (now.stock === n || now.stock === seen.stock), moved = seen.stock !== undefined && (now.stock !== seen.stock || (seen.last !== undefined && now.last !== seen.last));
        if (moved && !again) { tell(`המספר השתנה בזמן שהמסך היה פתוח. היה: ${inStock(seen.stock)}, ועכשיו: ${inStock(now.stock)}. עוד לא נשמר. לבדוק את הכמות, וללחוץ שוב על שמירה.`, true); seen = now; sent = null; }
        else {
          if (!again) sent = { n, uid: newCode() };
          const x = await rpc("owner_count", { p_barcode: r.barcode, p_qty: n, p_mode: "replace", p_uid: sent.uid }); if (mine !== era) return;
          if (x.error) { sent = null; tell(x.error === "not_found" ? "לא נשמר. הברקוד לא נמצא בקטלוג." : "לא נשמר. הכמות לא תקינה.", true); }
          else { sent = null; r.stock = n; box.hidden = true; button.textContent = `נשמר. יש עכשיו: ${plain.format(n)}`; await done(n, button.textContent); }
        }
      }
    } catch (err) { if (!err.quiet && mine === era) tell(sent ? "אין תשובה, ולא בטוח שנשמר. ללחוץ שוב על שמירה, וזה לא יירשם פעמיים." : "אין חיבור, ולא נשמר. ללחוץ שוב על שמירה.", true); }
    save.disabled = false;
  } });
  const ask = el("p", { className: "muted", style: "margin:8px 0 0" }), box = el("div", { hidden: true }, ask, el("div", { className: "minbox" }, qty, save, el("button", { type: "button", className: "second", textContent: "ביטול", onclick() { box.hidden = true; } })));
  qty.onkeydown = e => { if (e.key === "Enter") { e.preventDefault(); save.click(); } };
  button.onclick = async () => {
    box.hidden = !box.hidden; if (box.hidden) return;
    const show = () => tell(`${seen.stock === undefined ? "" : seen.stock === null ? "המוצר עוד לא נספר. " : `במלאי עכשיו: ${plain.format(seen.stock)}. `}${REAL}`), mine = ++opened;
    sent = null; seen = { stock: r.stock }; show(); qty.value = ""; qty.focus();
    try { const now = await look(); if (now && mine === opened) { seen = now; show(); } } catch { /* the number of the screen stays, and is checked again before saving */ }
  };
  return el("div", {}, button, box);
}
const withMin = (row, r) => { row.append(minimum(r)); return row; };
const daysLeft = r => { const d = Math.max(r.stock, 0) / r.daily; return d <= 0 ? "אזל" : d < 1 ? "פחות מיום" : Math.floor(d) === 1 ? "יום" : `${plain.format(Math.floor(d))} ימים`; };
function groupBySupplier(rows) { const m = new Map(); for (const r of rows) { const k = r.supplier || "ללא ספק"; m.has(k) ? m.get(k).push(r) : m.set(k, [r]); } return m; }
/** Things that need attention, each opens to its details. */
function alerts(h) {
  const box = (key, kind, title, sub, ...body) => { const d = el("details", { className: "card alert " + kind }, el("summary", {}, el("b", { textContent: title }), el("span", { textContent: sub })), ...body); d.dataset.key = key; return d; }, out = [];
  const jump = (text, to) => el("button", { type: "button", className: "wide second", textContent: text, onclick: () => go(to) });
  if (h.counted < h.items) out.push(box("count", "info", h.counted ? "הספירה עוד לא הושלמה" : "עוד לא נספר מלאי", `${plain.format(h.counted)} מתוך ${plain.format(h.items)} מוצרים נספרו`, el("p", { textContent: "בלי ספירה אין לי איך לדעת מה עומד להיגמר ומה להזמין. הכי משתלם להתחיל מהמוצרים שנמכרים הרבה." }), jump("לספירה", "count")));
  if (h.low_count) out.push(box("low", "bad", "עומדים להיגמר", count(h.low_count), ...h.low.map(r => entry(r.name, r.barcode, r.supplier, [["במלאי", plain.format(r.stock)], ...(hasMin(r) ? [["מינימום", plain.format(r.min)]] : []), ...(r.daily > 0 ? [["מספיק ל:", daysLeft(r)]] : [])])), jump("לרשימת ההזמנות", "order")));
  if (h.loss.length) out.push(box("loss", "bad", "נמכרו בהפסד ב-7 ימים", `${count(h.loss.length)}, ${money(-h.loss.reduce((s, r) => s + r.profit, 0))}`, el("p", { textContent: "המחיר בלי מע״מ היה נמוך מהעלות בקטלוג. כדאי לבדוק מחיר, הנחה או עלות שגויה." }), ...h.loss.slice(0, 30).map(r => entry(r.name, r.barcode, "", [["הפסד", money(-r.profit)], ["כמות", plain.format(r.qty)]]))));
  if (h.general > 0) out.push(box("general", "warnbox", "מכירות בלי ברקוד ב-30 יום", `${money(h.general)}, ${percent(h.general / h.month_total * 100)} מהמכירות`, el("p", { textContent: "אלה מכירות שהוקלדו בקופה כ\"מחלקה כללית\". אין לי איך לדעת איזה מוצר נמכר, אז הן לא יורדות מהמלאי. " + (general ? "הרווח מהן משוער: כאילו הוספת 30% על העלות." : "כרגע הן לא נכללות ברווח.") })));
  return out;
}
let scannedCode = "";  // the search box holds a scanned barcode: show that product only
const byScan = () => scannedCode !== "" && $("search").value === scannedCode;
const searchWords = () => { if (byScan()) return scannedCode; const w = $("search").value.replace(/["\\,()*%_]/g, " ").trim().split(/\s+/).join("*"); return w.length > 1 ? w : ""; };
/** Any item in the catalog, by name or barcode. */
async function search(words) {
  const like = encodeURIComponent(`"*${words}*"`), exact = byScan(), filter = exact ? `barcode=in.(${encodeURIComponent([...new Set([...sameCode(words), ...alike(words)])].map(b => `"${b}"`).join(","))})` : `or=(name.ilike.${like},barcode.like.${like})`, [items, suppliers, plan, sold] = await Promise.all([read(`items?select=barcode,name,supplier_id,cost,sale_price&${filter}&order=name&limit=60`), read("suppliers?select=id,name"), rpc("plan"), extra(averages())]);
  let others = [];
  if (exact || /^\d{8,}$/.test(words)) { const own = items.find(i => i.barcode === sameCode(words)[0]); if (own) { others = items.filter(i => alike(own.barcode).includes(i.barcode)); items.splice(0, items.length, own); } }  // the exact barcode wins over ones that only look like it
  if (!items.length) return [note(exact ? `לא מצאתי מוצר עם הברקוד ${words}. אפשר לסרוק שוב או לחפש לפי שם.` : "לא מצאתי מוצר כזה.")];
  const by = new Map(plan.map(p => [p.barcode, p])), names = new Map(suppliers.map(s => [s.id, s.name]));
  return [...lacking(sold), el("p", { className: "muted", textContent: items.length === 60 ? "60 התוצאות הראשונות. אפשר לדייק את החיפוש." : items.length === 1 ? "תוצאה אחת" : `${plain.format(items.length)} תוצאות` }), list(items, i => { const p = by.get(i.barcode);
    const row = withMin(entry(i.name, i.barcode, names.get(i.supplier_id), [["מחיר", i.sale_price > 0 ? money(i.sale_price) : "לא רשום"], ["עלות", i.cost > 0 ? money(i.cost) : "לא רשומה"], ...gain(i, sold), ["במלאי", p && p.stock !== null ? plain.format(p.stock) : "לא נספר"], ["נמכר ב-30 יום", plain.format(p ? p.sold : 0)]]), { barcode: i.barcode, name: i.name, min: p ? p.min : null }); if (!isGeneral(i)) row.append(recount({ barcode: i.barcode, name: i.name, stock: p ? p.stock : null }, () => draw(true, true))); return row; }), ...choices("יש עוד מוצר עם ברקוד דומה:", others, i => { $("search").value = scannedCode = i.barcode; draw(); })];
}
let hidden = memory.get("hidden") === "on";  // sales, costs and profit are hidden on every screen; kept on this phone
const SECRET = new Set(["", "מכירות", "עלות", "עלות לפני מע״מ", "רווח", "רווח גולמי", "רווח ליחידה", "הפסד ליחידה", "רווח ממוצע אחרי מבצעים", "הפסד ממוצע אחרי מבצעים", "רווח משוער", "אחוז רווח", "מזה רווח משוער", "מזה משוער", "הפסד", "הפסד ב-30 יום", "רווח ב-30 יום", "מכירות ב-30 יום", "שווי", "כסף תקוע", "חסר, לפי עלות", "עודף, לפי עלות"]);
const visible = pairs => hidden ? pairs.filter(([k]) => !SECRET.has(k)) : pairs;
/** The day in the store now, also on a phone that is set to another place. */
const storeDay = () => new Intl.DateTimeFormat("sv-SE", { timeZone: "Asia/Jerusalem", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
/** The first and the last day of a date button. A week is Sunday to Saturday; this week and this month end on the given day. */
function period(name, day) {
  const sunday = shift(day, -new Date(day + "T12:00:00").getDay()), first = day.slice(0, 8) + "01", before = shift(first, -1);
  return { today: [day, day], week: [sunday, day], lastWeek: [shift(sunday, -7), shift(sunday, -1)], month: [first, day], lastMonth: [before.slice(0, 8) + "01", before] }[name];
}
let chosen = null;  // the date button that was pressed, and the day it was pressed: { name, day }
const fits = (name, day) => period(name, day).join() === `${$("from").value},${$("to").value}`;
function choose(name) { const day = storeDay(); [$("from").value, $("to").value] = period(name, day); chosen = { name, day }; }
/** Marks the button that the dates belong to. After midnight the dates of a pressed button move on; dates that were typed by hand stay. */
function markPeriod() {
  if (chosen && !daily(tab)) { if (!fits(chosen.name, chosen.day)) chosen = null; else if (chosen.day !== storeDay()) choose(chosen.name); }
  const day = storeDay(), on = chosen && fits(chosen.name, day) ? chosen.name : ["today", "month", "week", "lastMonth", "lastWeek"].find(n => fits(n, day));
  for (const b of $("range").querySelectorAll("[data-period]")) b.setAttribute("aria-pressed", b.dataset.period === on);
}
/** Says so when the chosen dates begin before the first sale that is kept here. */
async function sinceWhen(from) {
  const [d] = await read("deals?select=at&order=at.asc&limit=1"), day = d?.at.slice(0, 10);
  return day && from < day ? [note(`יש נתוני מכירות רק מ-${short(day)}.${day.slice(0, 4)}.`)] : [];
}
/** The name of the month of a day, with the year when it is not this year. */
const monthName = day => new Date(day + "T12:00:00").toLocaleDateString("he-IL", day.slice(0, 4) === storeDay().slice(0, 4) ? { month: "long" } : { month: "long", year: "numeric" });
/** A profit or a loss of one unit, and its part of the price before VAT. */
const ofPrice = (left, part) => `${money(Math.abs(left))}${part === null ? "" : ` (${percent(Math.abs(part) * 100)} מהמחיר לפני מע״מ)`}`;
/** What one unit leaves by the catalog: the price before VAT less the cost. No row for the general department, or when the prices were not read. */
function unitProfit(i) {
  if (!i || isGeneral(i)) return [];
  if (!(i.cost > 0)) return [["רווח ליחידה", "אין עלות"]];
  if (!(i.sale_price > 0)) return [["רווח ליחידה", "אין מחיר"]];
  const net = i.sale_price / VAT, left = Math.round((net - i.cost) * 1e6) / 1e6;
  return [[left < 0 ? "הפסד ליחידה" : "רווח ליחידה", ofPrice(left, left / net)]];
}
/** What one unit really left on average in one month, after promotions, discounts and returns. sold: from averages(), or null when it was not read. */
function averageProfit(i, sold) {
  if (!i || !sold || isGeneral(i)) return [];
  const s = sold.get(i.barcode), AVERAGE = "ממוצע אחרי מבצעים", since = `ב${monthName(sold.from)}`, none = why => [[`רווח ${AVERAGE}`, why]];
  if (!s) return none(`לא נמכר ${since}`);
  if (Math.abs(s.qty) < 0.0005) return none(`אין, לא נמכר או שהכל הוחזר ${since}`);
  if (s.qty < 0) return none(`אין, הוחזר יותר ממה שנמכר ${since}`);
  if (s.profit === null) return none("אין, יש מכירות בלי עלות");
  return [[`${s.profit < 0 ? "הפסד" : "רווח"} ${AVERAGE}`, `${ofPrice(s.profit / s.qty, s.net > 0 ? s.profit / s.net : null)}, נמכרו ${plain.format(s.qty)} ${since}`]];
}
const gain = (i, sold) => [...unitProfit(i), ...averageProfit(i, sold)];
let soldAsk = null;  // the sums of the month are kept for a minute, so scanning one product after another does not ask again
addEventListener("signedout", () => { soldAsk = null; });
/** Sales by barcode in the month of the given day, up to today; .from is the first of the month. null while profit is hidden. */
async function averages(of = storeDay()) {
  if (hidden) return null;
  const day = storeDay(), from = (of.length === 10 && of < day ? of : day).slice(0, 8) + "01", [, end] = period("lastMonth", shift(from, 31)), to = end < day ? end : day;
  if (!soldAsk || soldAsk.era !== era || soldAsk.day !== day || soldAsk.from !== from || Date.now() - soldAsk.at > 60000) {
    const ask = soldAsk = { era, day, from, at: Date.now(), rows: rpc("sales_by_item", { p_from: from, p_to: to }).then(rows => Object.assign(new Map(rows.map(r => [r.barcode, r])), { from })) };
    ask.rows.catch(() => { if (soldAsk === ask) soldAsk = null; });
  }
  return soldAsk.rows;
}
/** Price and cost of the whole catalog by barcode, for screens whose rows come without a price. Not asked for while profit is hidden, and not kept. */
async function catalogPrices() {
  const all = new Map(); if (hidden) return all;
  for (let n = 0; n < 48; n += 4) {
    const parts = await Promise.all([0, 1, 2, 3].map(k => read(`items?select=barcode,name,cost,sale_price&order=barcode&limit=1000&offset=${(n + k) * 1000}`)));
    for (const i of parts.flat()) all.set(i.barcode, i);
    if (parts.some(p => p.length < 1000)) break;
  }
  return all;
}
/** Profit is an addition to a screen. When it fails, or does not come in 5 seconds, this gives null and the screen opens without it. */
const extra = ask => { let timer; return Promise.race([ask.catch(() => null), new Promise(done => { timer = setTimeout(done, 5000, null); })]).finally(() => clearTimeout(timer)); };
const lacking = (...asked) => !hidden && asked.includes(null) ? [note("הרווח ליחידה לא נטען במלואו. לחיצה על \"רענון\" מנסה שוב.")] : [];
const tiles = pairs => !visible(pairs).length ? "" : el("div", { className: "tiles" }, ...visible(pairs).map(([k, v]) => el("div", { className: "tile" }, el("span", { textContent: k }), el("strong", { textContent: v }))));
const card = (...c) => el("section", { className: "card" }, ...c);
const note = text => el("p", { className: "warn", textContent: text });
const facts = pairs => el("div", { className: "facts" }, ...visible(pairs).map(([k, v]) => el("span", {}, k + " ", el("b", { textContent: v }))));
/** One row of a list. The first pair is the main number, shown large at the end of the row. */
const entry = (name, code, sub, pairs) => { const [main, ...rest] = visible(pairs); return el("div", { className: "item" }, el("div", { className: "top" },
  el("div", {}, el("div", { className: "name", textContent: name }), codeRow(code), sub ? el("div", { className: "muted", textContent: sub }) : ""), main ? el("div", { className: "key" }, el("b", { textContent: main[1] }), el("span", { textContent: main[0] })) : ""), rest.length ? facts(rest) : ""); };
const hero = (label, value) => hidden ? "" : el("div", { className: "hero" }, el("span", { textContent: label }), el("strong", { textContent: value }));

function list(rows, draw) {
  const box = card(); let shown = 0;
  const more = el("button", { type: "button", className: "wide second", onclick: grow });
  function grow() { more.remove(); rows.slice(shown, shown += 100).forEach(r => box.append(draw(r))); if (shown < rows.length) { more.textContent = `להציג עוד (${plain.format(rows.length - shown)})`; box.append(more); } }
  grow(); return box;
}

function chart(title, points) { // points: [axis label, full label, deals, total]; tap a bar for its details
  const top = Math.max(...points.map(p => p[3]), 1), detail = el("p", { className: "muted", textContent: "לחיצה על עמודה מציגה פרטים" });
  const bars = points.map(p => { const text = `${p[1]}: ${money(p[3])}, ${p[2]} עסקאות`;
    const b = el("button", { type: "button", title: text, onclick() { bars.forEach(x => x.setAttribute("aria-pressed", x === b)); detail.textContent = text; } }, el("i"));
    b.setAttribute("aria-label", text); b.firstChild.style.height = Math.max(p[3] / top * 100, 0) + "%"; return b; });
  return card(el("h2", { textContent: title }), el("div", { className: "chart" }, ...bars), el("div", { className: "axis" }, ...points.map((p, i) => el("span", { textContent: points.length > 16 && i % 5 ? "" : p[0] }))), detail);
}

let general = memory.get("general") !== "off";  // whether the estimated profit of the general department is part of the profit; kept on this phone
const isGeneral = r => (r.name || "").startsWith("מחלקה כללית"), codeOf = r => isGeneral(r) ? "" : r.barcode, guessed = r => general && r.cost === null && isGeneral(r), leftOut = r => !general && r.cost === null && isGeneral(r);
function toggle(name, sub, on, save) {
  const box = el("input", { type: "checkbox", checked: on, onchange() { save(box.checked); draw(true).then(() => [...$("view").querySelectorAll(".switch input")].find(i => i.dataset.name === name)?.focus({ preventScroll: true })); } }); box.setAttribute("role", "switch"); box.dataset.name = name;
  return el("label", { className: "card switch" }, el("span", {}, el("b", { textContent: name }), el("span", { textContent: sub })), box);
}
const generalSwitch = () => hidden ? "" : toggle("לכלול מחלקה כללית", general ? "ברווח יש גם 30% משוער על המכירות האלה" : "הרווח בלי המכירות האלה. סך המכירות לא משתנה", general, on => { general = on; memory.set("general", on ? "" : "off"); });
const hiddenSwitch = () => toggle("להציג רווח ומכירות", hidden ? "הכל מוסתר. רואים רק קבלות" : "כיבוי מסתיר אותם מכל המסכים", !hidden, on => { hidden = !on; memory.set("hidden", on ? "" : "on"); });
const estimate = r => r.net - r.net / MARKUP;
/** Sales of items with no cost count as sales only, except the general department, whose profit is estimated. */
function totals(rows) {
  const t = { revenue: 0, cost: 0, profit: 0, costedNet: 0, estimated: 0, missing: false };
  for (const r of rows) {
    t.revenue += r.revenue;
    if (r.cost === null && !guessed(r)) { t.missing ||= !leftOut(r); continue; }
    const e = guessed(r) ? estimate(r) : 0;
    t.costedNet += r.net; t.cost += r.cost ?? r.net - e; t.profit += r.profit ?? e; t.estimated += e;
  }
  return t;
}
const margin = t => t.costedNet > 0 ? percent(t.profit / t.costedNet * 100) : "-";
const MISSING = "יש מוצרים בלי עלות. הם נכללים במכירות אבל לא ברווח.", ESTIMATED = "רווח משוער: במכירות של \"מחלקה כללית\" אין עלות, אז הרווח מחושב כאילו הוספת 30% על העלות.";

const PAID = { 0: "מזומן", 1: "צ׳ק", 2: "כרטיס אשראי" };  // as Aviv numbers them
const paid = p => (PAID[p.kind] || "אחר") + (p.kind === 2 ? p.n > 1 ? `, ${plain.format(p.n)} תשלומים` : ", תשלום אחד" : "");
/** One sale. Each line shows the full price, the discount and what was paid; the profit is shown only here, to the owner. */
function receipt(d, items) {
  const lines = d.sale_lines.sort((a, b) => a.line_no - b.line_no).map(l => { const i = items.get(l.barcode), net = l.amount - l.tax, unit = l.cost ?? (i?.cost > 0 ? i.cost : null), cost = unit === null ? null : unit * l.qty; return { ...l, name: i?.name || "מוצר שלא בקטלוג", revenue: l.amount, net, cost, profit: cost === null ? null : net - cost }; });
  const pair = (name, value, className = "") => el("div", { className: "pair " + className }, el("span", { textContent: name }), el("b", { textContent: value }));
  const gross = l => l.amount + (l.discount || 0), cut = l => Math.abs(l.discount || 0) >= 0.005, saved = lines.reduce((s, l) => s + (l.discount || 0), 0);
  const t = totals(lines), round = d.total - t.revenue, time = d.at.slice(11, 16), known = lines.some(r => r.cost !== null || guessed(r));
  const box = el("details", { className: "card slip" }, el("summary", {}, el("div", { className: "grow" }, el("b", { textContent: time }), el("span", { textContent: `${d.pay ? [...new Set(d.pay.map(p => PAID[p.kind] || "אחר"))].join(" + ") + " · " : ""}${lines.length === 1 ? "שורה אחת" : `${plain.format(lines.length)} שורות`} · עסקה ${d.id_deal}` })), el("strong", { textContent: money(d.total) })),
    el("div", { className: "paper" }, el("div", { className: "shop" }, el("b", { textContent: "החיים הטובים פלוס" }), el("span", { textContent: `יום ${weekday(d.at.slice(0, 10))} ${short(d.at)}.${d.at.slice(0, 4)} · ${time}` }), el("span", { textContent: `עסקה ${d.id_deal}` })),
      ...lines.map(l => el("div", { className: "bought" }, el("div", { className: "line" }, el("div", {}, el("div", { className: "name", textContent: l.name }), codeRow(codeOf(l)), el("span", { textContent: `${l.qty < 0 ? "החזרה: " : ""}${plain.format(Math.abs(l.qty))} × ${money(l.qty ? gross(l) / l.qty : 0)}` })), el("b", { textContent: money(gross(l)) })),
        ...(cut(l) ? [pair("הנחה או מבצע", money(-l.discount), "cut"), pair("שולם", money(l.amount))] : []))),
      ...(Math.abs(round) >= 0.005 ? [pair("עיגול", money(round))] : []), ...(Math.abs(saved) >= 0.005 ? [pair("סה״כ הנחות ומבצעים", money(-saved), "cut")] : []), pair("סה״כ", money(d.total), "sum"), pair("מזה מע״מ", money(lines.reduce((s, l) => s + l.tax, 0)), "soft"),
      el("div", { className: "how" }, ...(d.pay ? d.pay.map(p => pair(paid(p), money(p.sum))) : [pair("איך שולם", d.is_live ? "יופיע אחרי סגירת Z" : "לא ידוע")])),
      hidden ? "" : el("div", { className: "mine" }, pair("רווח גולמי, רק אצלך", known ? money(t.profit) : "אין עלות"), ...(t.estimated ? [pair("מזה רווח משוער", money(t.estimated))] : []), ...(t.missing && known ? [el("span", { textContent: "בלי מוצרים שאין להם עלות" })] : []), ...(lines.some(leftOut) ? [el("span", { textContent: "בלי מחלקה כללית" })] : []))));
  box.dataset.key = `${d.paydesk}-${d.id_deal}`; return box;
}

/** A deal of 0 where everything was cancelled. A gift is still a deal: goods went out. The server counts the same way. */
function cancelled(d) { const left = new Map(); for (const l of d.sale_lines) left.set(l.barcode, (left.get(l.barcode) || 0) + l.qty); return Math.abs(d.total) < 0.005 && [...left.values()].every(q => Math.abs(q) <= 0.0005); }

/** Name and cost of these barcodes. */
async function itemsOf(barcodes) {
  const codes = [...new Set(barcodes)], parts = [];
  for (let n = 0; n < codes.length; n += 100) parts.push(read(`items?select=barcode,name,cost&barcode=in.(${encodeURIComponent(codes.slice(n, n + 100).map(b => `"${b.replace(/["\\]/g, "\\$&")}"`).join(","))})`));
  return new Map((await Promise.all(parts)).flat().map(i => [i.barcode, i]));
}
/** What customers brought back in the last 30 days: items with more returned than sold in the same deal. A line cancelled during a sale is not a return. */
async function returned() {
  const deals = await read(`deals?select=id_deal,sale_lines(barcode,qty,at),back:sale_lines!inner(qty)&back.qty=lt.0&at=gte.${shift(iso(new Date()), -30)}&order=at.desc`), out = [];
  for (const d of deals) {
    const sum = new Map();
    for (const l of d.sale_lines) { const s = sum.get(l.barcode) || { barcode: l.barcode, qty: 0, at: l.at, id_deal: d.id_deal }; s.qty -= l.qty; sum.set(l.barcode, s); }
    out.push(...[...sum.values()].filter(s => s.qty > 0.0005));
  }
  return out;
}

// ---- screens: each returns the elements to show ----
const screens = {
  async today() {
    const slips = n => el("button", { type: "button", className: "menu", onclick: () => go("receipts") }, el("div", { className: "grow" }, el("div", { className: "name", textContent: "קבלות" }), el("div", { className: "muted", textContent: "כל עסקה ומה נקנה בה" })), n ? el("b", { className: "pill low", textContent: plain.format(n) }) : "");
    if (hidden) return [hiddenSwitch(), slips()];
    const day = $("from").value, [h, times] = await Promise.all([rpc("home", { p_day: day }), rpc("sales_by_time", { p_from: shift(day, -30), p_to: day })]);
    for (const k of [h.now, h.before]) { if (!general) k.estimated = 0; k.all = k.profit + (k.estimated ?? 0); }
    const hours = new Map(), days = new Map(), { now, before } = h, avg = k => k.deals ? k.total / k.deals : 0, old = before.deals > 0;
    for (const r of times) { const d = days.get(r.day) || [0, 0]; days.set(r.day, [d[0] + r.deals, d[1] + r.total]); if (r.day === day) hours.set(r.hour, [r.deals, r.total]); }
    const out = [], gain = (a, b) => old && b > 0 && now.deals ? change(a / b * 100 - 100) : "";
    const box = el("div", { className: "hero two" }, el("div", {}, el("span", { textContent: "מכירות כולל מע״מ" }), el("strong", { textContent: money(now.total) }), gain(now.total, before.total)),
      el("div", {}, el("span", { textContent: "רווח גולמי" }), el("strong", { textContent: money(now.all) }), gain(now.all, before.all)));
    if (now.estimated) box.append(el("p", { textContent: `מזה רווח משוער: ${money(now.estimated)}` }));
    if (old && now.deals) box.append(el("p", { textContent: `בהשוואה ליום ${weekday(day)} שעבר${h.partial ? ", עד אותה שעה" : ""}` }));
    const tile = (name, value, mark) => el("div", { className: "tile" }, el("span", { textContent: name }), el("strong", { textContent: value }), mark);
    out.push(box, hiddenSwitch(), generalSwitch(), el("div", { className: "tiles" }, tile("עסקאות", plain.format(now.deals), gain(now.deals, before.deals)), tile("ממוצע לעסקה", now.deals ? money(avg(now)) : "-", gain(avg(now), avg(before)))));
    if (now.deals) out.push(slips(now.deals));
    if (!now.deals) out.push(note("אין מכירות ליום הזה, או שהן עוד לא הגיעו מהקופה."));
    out.push(...alerts(h));
    if (now.deals) {
      const first = Math.min(8, ...hours.keys()), last = Math.max(21, ...hours.keys());
      out.push(chart("לפי שעה", Array.from({ length: last - first + 1 }, (_, i) => { const n = first + i, v = hours.get(n) || [0, 0]; return [String(n), `${String(n).padStart(2, "0")}:00`, ...v]; })));
    }
    if (days.size) out.push(chart(`31 הימים עד ${short(day)}`, Array.from({ length: 31 }, (_, i) => { const d = shift(day, i - 30), v = days.get(d) || [0, 0]; return [String(Number(d.slice(8))), `יום ${weekday(d)} ${short(d)}`, ...v]; })));
    return out;
  },
  /** Every sale of the day as a receipt: tap one to see what was bought. */
  async receipts() {
    const day = $("from").value, deals = await read(`deals?select=paydesk,id_deal,at,total,is_live,pay,sale_lines(line_no,barcode,qty,amount,tax,discount,cost)&at=gte.${day}&at=lt.${shift(day, 1)}&order=at.desc,id_deal.desc`);
    if (!deals.length) return [note("אין מכירות ליום הזה, או שהן עוד לא הגיעו מהקופה.")];
    const items = await itemsOf(deals.flatMap(d => d.sale_lines.map(l => l.barcode))), off = deals.filter(cancelled).length, n = deals.length - off;
    return [el("p", { className: "muted", textContent: `${n === 1 ? "עסקה אחת" : `${plain.format(n)} עסקאות`}${off ? ` ועוד ${plain.format(off)} שבוטלו` : ""}${hidden ? "" : `, ${money(deals.reduce((s, d) => s + d.total, 0))}`}. לחיצה על עסקה פותחת את הקבלה.` }), ...deals.map(d => receipt(d, items))];
  },
  async items() {
    const words = searchWords();
    if (words) return search(words);
    const [rows, prices, sold, since] = await Promise.all([rpc("sales_by_item", { p_from: $("from").value, p_to: $("to").value }), grouped ? new Map() : extra(catalogPrices()), grouped ? new Map() : extra(averages($("to").value)), extra(sinceWhen($("from").value))]);
    if (!rows.length) return [...since || [], note("אין מכירות בתאריכים האלה.")];
    const t = totals(rows), out = [...since || [], hero("מכירות כולל מע״מ", money(t.revenue)), tiles([["עלות", money(t.cost)], ["רווח גולמי", money(t.profit)], ["אחוז רווח", margin(t)], ...(t.estimated ? [["מזה רווח משוער", money(t.estimated)]] : [])]), generalSwitch()];
    if (t.estimated && !hidden) out.push(el("p", { className: "muted", textContent: ESTIMATED }));
    if (t.missing && !hidden) out.push(note(MISSING));
    out.push(...lacking(prices, sold));
    if (!grouped && sold?.from && $("from").value.slice(0, 7) !== sold.from.slice(0, 7)) out.push(el("p", { className: "muted", textContent: `התאריכים הם מיותר מחודש אחד. הרווח הממוצע ליד כל מוצר הוא רק של ${monthName(sold.from)}.` }));
    if (grouped) {
      const groups = [...groupBySupplier(rows)].map(([name, list]) => ({ name, ...totals(list) })).sort((a, b) => b.revenue - a.revenue);
      out.push(list(groups, g => entry(g.name, "", "", [["מכירות", money(g.revenue)], ["עלות", money(g.cost)], ["רווח", money(g.profit)], ...(g.estimated ? [["מזה משוער", money(g.estimated)]] : []), ["", margin(g)]])));
    } else {
      const value = { revenue: r => r.revenue, profit: r => r.profit ?? (guessed(r) ? estimate(r) : -Infinity), qty: r => r.qty }[hidden ? "qty" : $("sort").value];
      rows.sort((a, b) => value(b) - value(a));
      out.push(list(rows, r => entry(r.name || "מוצר שלא בקטלוג", codeOf(r), r.supplier, [["מכירות", money(r.revenue)], ["כמות", plain.format(r.qty)], ...(leftOut(r) ? [["רווח", "לא נכלל"]] : r.cost === null && !guessed(r) ? [["עלות", "לא רשומה"]] : [[guessed(r) ? "רווח משוער" : "רווח", money(r.profit ?? estimate(r))], ["", margin(totals([r]))]]), ...gain(prices?.get(r.barcode), sold)])));
    }
    return out;
  },
  async order() {
    const [plan, prices, sold] = await Promise.all([rpc("plan"), orderFrom ? extra(catalogPrices()) : new Map(), orderFrom ? extra(averages()) : new Map()]), rows = plan.filter(r => runningOut(r) || (r.stock === null && (r.daily > 0 || hasMin(r)))), groups = groupBySupplier(rows);
    if (!rows.length) return [note("אין כרגע מה להזמין.")];
    const split = list => [list.filter(r => r.stock !== null), list.filter(r => r.stock === null)];
    if (!groups.has(orderFrom)) {
      orderFrom = null;
      const all = [...groups].map(([name, list]) => [name, ...split(list).map(l => l.length)]).sort((a, b) => b[1] - a[1] || b[2] - a[2]);
      return [el("p", { className: "muted", textContent: "בוחרים ספק, בודקים את הכמויות ושולחים." }), ...all.map(([name, low, unknown]) => el("button", { type: "button", className: "menu", onclick() { orderFrom = name; scrollTo(0, 0); draw(); } },
        el("div", { className: "grow" }, el("div", { className: "name", textContent: name }), el("div", { className: "muted", textContent: `${plain.format(low)} להזמין · ${plain.format(unknown)} עוד לא נספרו` })), low ? el("b", { className: "pill out", textContent: plain.format(low) }) : ""))];
    }
    const mine = groups.get(orderFrom), [low, unknown] = split(mine), target = Number($("target").value), sum = el("strong");
    const wanted = r => orderQty.has(r.barcode) ? orderQty.get(r.barcode) : r.stock === null ? 0 : suggested(r, target);
    const chosen = () => mine.map(r => [r, wanted(r)]).filter(([, n]) => n > 0);
    const send = el("button", { type: "button", className: "wide whatsapp", textContent: "שליחה בוואטסאפ", onclick() { open("https://wa.me/?text=" + encodeURIComponent(text()), "_blank", "noopener"); } });
    const copy = el("button", { type: "button", className: "wide second", textContent: "העתקת ההזמנה", async onclick() { try { await navigator.clipboard.writeText(text()); message("ההזמנה הועתקה.", true); } catch { message("לא הועתק."); } } });
    const text = () => `שלום, הזמנה מהחנות "החיים הטובים פלוס"\nתאריך: ${short(iso(new Date()))}.${iso(new Date()).slice(0, 4)}\n\n` + chosen().map(([r, n], i) => `${i + 1}. ${r.name}\nברקוד: ${r.barcode}\nכמות: ${n}`).join("\n\n") + "\n\nתודה!";
    const update = () => { const c = chosen(); sum.textContent = hidden ? count(c.length) : `${count(c.length)} · ${money(c.reduce((s, [r, n]) => s + n * (r.cost || 0), 0))}`; send.disabled = copy.disabled = !c.length; };
    const line = r => {
      const qty = el("input", { type: "number", inputMode: "numeric", min: 0, max: 100000, step: 1, value: wanted(r) || "", placeholder: "0", className: "order", ariaLabel: `כמות להזמנה: ${r.name}`, oninput() { orderQty.set(r.barcode, Math.max(0, Math.floor(Number(qty.value) || 0))); update(); } });
      const row = el("div", { className: "item" }, el("div", { className: "top" }, el("div", {}, el("div", { className: "name", textContent: r.name }), codeRow(r.barcode)), qty),
        facts([["במלאי", r.stock === null ? "לא נספר" : plain.format(r.stock)], ...(hasMin(r) ? [["מינימום", plain.format(r.min)]] : []), ...(r.stock === null || !r.daily ? [] : [["מספיק ל:", daysLeft(r)]]), ["נמכר ב-30 יום", plain.format(r.sold)], ...gain(prices?.get(r.barcode), sold)]));
      row.append(minimum(r));
      if (r.stock !== null && !hasMin(r)) row.append(el("label", { className: "inline" }, "להתריע כשנשאר ל ", el("select", { async onchange(e) { try { await rpc("order_cover", { p_barcode: r.barcode, p_days: Number(e.target.value) }); message("נשמר.", true); draw(true); } catch (err) { if (!err.quiet) message(err.message); } } },
        ...[...new Set([3, 7, 14, 21, 30, r.cover])].sort((a, b) => a - b).map(n => el("option", { value: n, textContent: `${n} ימים`, selected: n === r.cover })))));
      return row;
    };
    const out = [el("button", { type: "button", className: "wide second back", textContent: "חזרה לכל הספקים", onclick() { orderFrom = null; draw(); } }), el("h2", { className: "section", textContent: orderFrom }), ...lacking(prices, sold)];
    if (low.length) out.push(card(el("h2", { textContent: "כדאי להזמין" }), ...low.map(line)));
    if (unknown.length) out.push(card(el("h2", { textContent: "נמכרים, אבל עוד לא נספרו" }), el("p", { className: "muted", textContent: "אין לי מלאי שלהם, אז אין הצעה לכמות. אפשר לרשום לבד." }), ...unknown.map(line)));
    out.push(card(el("div", { className: "muted", textContent: "סך ההזמנה, לפי עלות לפני מע״מ", hidden }), sum, send, copy, el("p", { className: "muted", textContent: "העלות לא נשלחת לספק." })));
    update(); return out;
  },
  async unsold() {
    const n = Number($("unsoldDays").value), today = iso(new Date());
    let [rows, stock, prices] = await Promise.all([rpc("unsold_items", { p_from: shift(today, 1 - n), p_to: today }), rpc("stock_now"), extra(catalogPrices())]);
    const have = new Map(stock.map(s => [s.barcode, s.stock])), tied = r => have.has(r.barcode) ? Math.max(have.get(r.barcode), 0) * (r.cost || 0) : null;
    rows = bySupplier(rows).filter(r => have.get(r.barcode) !== 0).sort((a, b) => (tied(b) ?? -1) - (tied(a) ?? -1));
    const out = [hero("כסף תקוע במדף, לפי עלות", money(rows.reduce((s, r) => s + (tied(r) || 0), 0))), tiles([["מוצרים שלא נמכרו", plain.format(rows.length)], ["מהם נספרו", plain.format(rows.filter(r => have.has(r.barcode)).length)]])];
    if (shift(today, 1 - n) < HISTORY) out.push(note(`המכירות שמורות רק מ-${short(HISTORY)}.${HISTORY.slice(0, 4)}, אז עוד אין ${n} ימים מלאים לבדיקה.`));
    out.push(...lacking(prices));
    if (rows.length) out.push(list(rows, r => entry(r.name, r.barcode, r.supplier, [have.has(r.barcode) ? ["כסף תקוע", money(tied(r))] : ["מלאי", "לא נספר"], ...(have.has(r.barcode) ? [["במלאי", plain.format(have.get(r.barcode))]] : []), ["עלות", r.cost > 0 ? money(r.cost) : "לא רשומה"], ...unitProfit(prices?.get(r.barcode)), ["נמכר לאחרונה", r.last_sold ? short(r.last_sold) + "." + r.last_sold.slice(0, 4) : "אין מכירה שמורה"]])));
    return out;
  },
  async stock() {
    let [rows, plan, back, prices, sold] = await Promise.all([rpc("stock_now"), rpc("plan"), returned(), extra(catalogPrices()), extra(averages())]); $("how").open = !rows.length;
    if (!rows.length) return [note("עוד לא נספרו מוצרים. סורקים מוצר, רושמים כמה יש ולוחצים על הכפתור הכחול. מכאן כל מכירה בקופה תוריד מהמלאי לבד.")];
    const by = new Map(plan.map(p => [p.barcode, p])), full = (r, p) => ({ daily: 0, cover: 7, min: null, ...p, ...r, back: back.reduce((s, b) => s + (b.barcode === r.barcode && b.at > r.counted_at ? b.qty : 0), 0) });
    rows = bySupplier(rows.map(r => full(r, by.get(r.barcode))));
    const all = rows, summary = () => [hero("שווי המלאי לפי עלות", money(all.reduce((s, r) => s + Math.max(r.stock, 0) * (r.cost || 0), 0))), tiles([["מוצרים שנספרו", plain.format(all.length)], ["אזלו", plain.format(all.filter(r => r.stock <= 0).length)], ["עומדים להיגמר", plain.format(all.filter(r => r.stock > 0 && runningOut(r)).length)]]), all.some(r => r.stock < 0) ? note("יש מוצרים עם מלאי במינוס. כדאי לספור אותם שוב.") : ""];
    const head = el("div", {}, ...summary()), out = [head, ...lacking(prices, sold)];
    const keep = { out: r => r.stock <= 0, low: r => r.stock > 0 && runningOut(r), minus: r => r.stock < 0 }[$("state").value];
    if (keep) rows = rows.filter(keep);
    const line = (r, said) => { const row = entry(r.name, r.barcode, r.supplier, [["במלאי", plain.format(r.stock)], ["שווי", r.cost > 0 ? money(Math.max(r.stock, 0) * r.cost) : "אין עלות"], ...gain(prices?.get(r.barcode), sold), ...(r.stock > 0 && r.daily > 0 ? [["מספיק ל:", daysLeft(r)]] : []), ["נספר", plain.format(r.counted)], ["הגיע", plain.format(r.received)], ["נמכר", plain.format(r.sold + r.back)], ...(r.taken > 0 ? [["נלקח", plain.format(r.taken)]] : []), ...(r.back ? [["זיכוי, חזר למלאי", plain.format(r.back)]] : []), ["ספירה", `${short(r.counted_at)} ${r.who}`]]);
      if (r.stock <= 0 || runningOut(r)) row.querySelector(".name").append(" ", el("span", { className: "pill " + (r.stock <= 0 ? "out" : "low"), textContent: r.stock <= 0 ? "אזל" : "עומד להיגמר" })); withMin(row, r).append(recount({ barcode: r.barcode, name: r.name, stock: r.stock }, async (n, text) => {
        const mine = era;
        try { const [now, plan] = await Promise.all([rpc("stock_now"), rpc("plan")]), s = now.find(x => x.barcode === r.barcode); if (mine !== era || !s) return; Object.assign(r, full(s, plan.find(p => p.barcode === r.barcode))); row.replaceWith(line(r, text)); head.replaceChildren(...summary()); }
        catch { if (mine !== era) return; row.querySelector(".key b").textContent = plain.format(n); row.querySelector(".pill")?.remove(); row.querySelector(".facts")?.replaceChildren("נספר מחדש עכשיו. שאר המספרים יתעדכנו ברענון."); head.replaceChildren(note("המלאי שונה עכשיו. הסיכום יופיע אחרי רענון.")); }
      }, said)); return row; };
    out.push(rows.length ? list(rows, r => line(r)) : note("אין מוצרים כאלה."));
    return out;
  },
  more: async () => [],
  /** Past sales whose kept cost is not the cost now. The owner decides which were mistakes; every correction can be undone. */
  pastCosts({ changes, fixes }) {
    const sales = n => n === 1 ? "מכירה אחת" : `${plain.format(n)} מכירות`, day = d => `${short(d)}.${d.slice(0, 4)}`, out = [];
    const act = (text, name, args, ask, done) => el("button", { type: "button", className: "wide second", textContent: text, onclick: async e => { if (!confirm(ask)) return; e.target.disabled = true; try { const r = await rpc(name, args).finally(() => { soldAsk = null; }); message(r.error === "later" ? "קודם מבטלים את התיקון החדש יותר של המוצר הזה." : r.error ? "משהו השתנה בינתיים, ולכן לא תוקן כלום. המסך נטען מחדש, ואפשר לנסות שוב." : done, !r.error); draw(true); } catch (err) { e.target.disabled = false; if (!err.quiet) message(err.message); } } });
    const fold = (title, n, why, body) => { const d = el("details", { className: "card alert" }, el("summary", {}, el("b", { textContent: title }), el("span", { textContent: count(n) })), el("p", { textContent: why }), body); d.dataset.key = title; body.classList.remove("card"); return d; };
    if (changes.length) out.push(fold("עלות שהשתנתה", changes.length, "במכירות מהעבר נשמרה עלות אחרת מהעלות של היום. אם העלות הישנה הייתה טעות, אפשר לתקן גם את המכירות האלה. אם הספק פשוט שינה מחיר, לא צריך לעשות כלום.", list(changes, r => { const more = r.diff > 0 ? `הרווח יגדל ב-${money(r.diff)}` : `הרווח יקטן ב-${money(-r.diff)}`;
      const row = entry(r.name || "בלי שם", r.barcode, "", [["עלות היום", money(r.new_cost)], ["עלות במכירות", money(r.old_cost)], ["מכירות", plain.format(r.sales)], ["תאריכים", r.first_day === r.last_day ? day(r.first_day) : `${day(r.first_day)} עד ${day(r.last_day)}`]]);
      row.append(act("לתקן גם מכירות מהעבר", "cost_fix", { p_barcode: r.barcode, p_old: r.old_cost, p_new: r.new_cost, p_sales: r.sales }, `לתקן גם מכירות מהעבר?\n${r.name || "בלי שם"}${codeLine(r.barcode)}\nהעלות תשתנה מ-${money(r.old_cost)} ל-${money(r.new_cost)}, ב${sales(r.sales)}.\n${more}. אפשר לבטל אחר כך.`, `תוקן: ${r.name || "בלי שם"}, ${sales(r.sales)}.${codeLine(r.barcode)}`)); return row; })));
    if (fixes.length) out.push(fold("תיקונים שנעשו", fixes.length, "העלות הקודמת שמורה, ואפשר להחזיר אותה.", list(fixes, r => { const row = entry(r.name, r.barcode, day(r.at), [["מכירות", plain.format(r.sales)], ["הייתה", money(r.old_cost)], ["תוקנה ל:", money(r.new_cost)], ...(r.undone_at ? [["מצב", "בוטל"]] : [])]);
      if (!r.undone_at) row.append(act("לבטל את התיקון", "cost_fix_undo", { p_id: r.id }, `לבטל את התיקון?\n${r.name}${codeLine(r.barcode)}\nהעלות במכירות תחזור ל-${money(r.old_cost)}.`, `התיקון בוטל: ${r.name}.${codeLine(r.barcode)}`)); return row; })));
    return out;
  },
  async costs() {
    if (hidden) return [note("העלויות מוסתרות עכשיו. כדי לראות אותן, מדליקים את המתג במסך \"היום\".")];
    const today = storeDay(), page = n => read(`items?select=barcode,name,supplier_id,cost,sale_price&order=barcode&limit=1000&offset=${n * 1000}`);
    const [sales, suppliers, changed, sold] = await Promise.all([rpc("sales_by_item", { p_from: shift(today, -29), p_to: today }), read("suppliers?select=id,name"), rpc("cost_changes"), extra(averages())]), items = [], past = this.pastCosts(changed);
    for (let n = 0, part; n < 50; n++) { part = await page(n); items.push(...part); if (part.length < 1000) break; }
    const by = new Map(sales.map(s => [s.barcode, s])), names = new Map(suppliers.map(s => [s.id, s.name])), groups = costCheck(items, by);
    const rows = groups.flatMap(g => g.rows);
    if (!rows.length) return [note("לא מצאתי עלויות שנראות לא נכונות."), ...past];
    return [el("p", { className: "muted", textContent: "אלה מוצרים שהעלות שלהם נראית לי חשודה. רק מי שמכיר את מחיר הקנייה יודע אם יש טעות. מתקנים את העלות באביב, והאפליקציה תתעדכן משם למכירות הבאות. הרווח של מכירות שכבר היו נשאר לפי העלות שהייתה אז, אלא אם לוחצים כאן \"לתקן גם מכירות מהעבר\"." }), ...lacking(sold), ...past,
      tiles([["מוצרים לבדיקה", plain.format(rows.length)], ["מהם נמכרו ב-30 יום", plain.format(rows.filter(r => r.qty > 0).length)]]),
      ...groups.filter(g => g.rows.length).map((g, i) => { const body = list(g.rows, r => entry(r.name || "בלי שם", r.barcode, names.get(r.supplier_id), [["עלות לפני מע״מ", r.cost > 0 ? money(r.cost) : "לא רשומה"], ["מחיר כולל מע״מ", r.sale_price > 0 ? money(r.sale_price) : "לא רשום"],
        ...(r.sale_price > 0 ? [["מחיר לפני מע״מ", money(r.net)]] : []), ...(r.cost > 0 && r.sale_price > 0 ? gain(r, sold) : []), ["נמכר ב-30 יום", plain.format(r.qty)], ...(r.qty > 0 && r.cost > 0 ? [[r.profit < 0 ? "הפסד ב-30 יום" : "רווח ב-30 יום", money(Math.abs(r.profit))]] : r.qty > 0 ? [["מכירות ב-30 יום", money(r.revenue)]] : [])]));
        const d = el("details", { className: "card alert", open: i === 0 }, el("summary", {}, el("b", { textContent: g.title }), el("span", { textContent: count(g.rows.length) })), el("p", { textContent: g.why }), body); d.dataset.key = g.title; body.classList.remove("card"); return d; })];
  },
  async count() {
    const c = await rpc("count_review"), again = new Set(c.recount), bar = (n, of) => el("progress", { max: Math.max(of, 1), value: n });
    const act = (text, second, run) => el("button", { type: "button", className: "wide" + (second ? " second" : ""), textContent: text, onclick: async e => { e.target.disabled = true; try { await run(); } catch (err) { if (!err.quiet) message(err.message); } e.target.disabled = false; } });
    const when = t => `${short(t)} ${t.slice(11, 16)}`;
    const top = card(el("h2", { textContent: c.open ? c.counted ? "ספירה פתוחה" : "אפשר להתחיל לספור" : "הספירה הסתיימה" }), el("div", { className: "name", textContent: `${plain.format(c.counted)} מתוך ${plain.format(c.total)} מוצרים` }), bar(c.counted, c.total),
      el("p", { className: "muted", textContent: `מהמוצרים שנמכרו ב-30 יום: ${plain.format(c.sold_counted)} מתוך ${plain.format(c.sold_total)}` }));
    if (c.started_at || c.ended_at) top.append(el("p", { className: "muted", textContent: [c.started_at && `התחילה: ${when(c.started_at)}`, c.ended_at && `הסתיימה: ${when(c.ended_at)}`].filter(Boolean).join(" · ") }));
    if (c.open && c.counted) top.append(act("לסיים את הספירה ולנעול את העובדות", false, async () => { if (!confirm("לסיים את הספירה?\nכל העובדות יינעלו. מה שנספר נשמר, ומוצרים שלא נספרו לא משתנים.")) return; await rpc("count_close"); message("הספירה הסתיימה, והעובדות נעולות.", true); draw(true); }));
    if (!c.open || c.counted) top.append(act("להתחיל ספירה חדשה", true, async () => { if (!confirm("להתחיל ספירה חדשה?\nהמלאי נשאר כמו שהוא, וכל מוצר יתעדכן כשסופרים אותו שוב.")) return; await rpc("count_restart"); message("אפשר להתחיל. אם העובדות נעולות, פותחים להן במסך \"צוות\".", true); draw(true); }));
    const out = [top, el("div", { className: "row", style: "margin-bottom:12px" }, el("button", { type: "button", className: "second", textContent: "צוות", onclick: () => go("workers") }), el("button", { type: "button", className: "second", textContent: "מחיקת ספירה", onclick: () => go("log") }))];
    const ask = r => el("button", { type: "button", className: "second small", textContent: again.has(r.barcode) ? "מחכה לספירה חוזרת. ביטול" : "לבקש ספירה חוזרת", async onclick(e) { e.target.disabled = true; const on = !again.has(r.barcode); try { await rpc("recount_ask", { p_barcode: r.barcode, p_on: on }); message(on ? `${r.name} מופיע עכשיו אצל העובדות ברשימה "לספור שוב".${codeLine(r.barcode)}` : "הבקשה בוטלה.", true); draw(true); } catch (err) { e.target.disabled = false; if (!err.quiet) message(err.message); } } });
    const edit = r => recount({ barcode: r.barcode, name: r.name }, async n => { message(`נשמר: ${r.name}, יש עכשיו ${plain.format(n)}.${c.open ? "" : " הספירה שהסתיימה נשארת כמו שהייתה."}${codeLine(r.barcode)}`, true); await draw(true, true); });
    const fold = (title, sub, open, body) => { const d = el("details", { className: "card alert", open }, el("summary", {}, el("b", { textContent: title }), el("span", { textContent: sub })), body); d.dataset.key = title; body.classList.remove("card"); return d; };
    const signed = v => (v > 0 ? "+" : "") + plain.format(v), worth = r => (r.counted - r.expected) * (r.cost || 0);
    const compared = c.rows.filter(r => r.expected !== null), diff = compared.filter(r => r.counted !== r.expected).sort((a, b) => Math.abs(worth(b)) - Math.abs(worth(a)));
    if (compared.length) {
      const less = diff.reduce((s, r) => s + Math.min(worth(r), 0), 0), more = diff.reduce((s, r) => s + Math.max(worth(r), 0), 0);
      out.push(tiles([["חסר, לפי עלות", money(-less)], ["עודף, לפי עלות", money(more)]]));
      out.push(diff.length ? fold("הפרשים מול המלאי הצפוי", `${count(diff.length)}, מהגדול לקטן`, true, list(diff, r => { const e = entry(r.name, r.barcode, [r.supplier, r.who].filter(Boolean).join(" · "), [["הפרש", signed(r.counted - r.expected)], ["נספר", plain.format(r.counted)], ["צפוי", plain.format(r.expected)], ["שווי", r.cost > 0 ? money(worth(r)) : "אין עלות"]]); e.append(ask(r), edit(r)); return e; })) : note("אין הפרשים. כל מה שנספר מתאים למלאי הצפוי."));
    }
    const fresh = c.rows.filter(r => r.expected === null).sort((a, b) => b.counted * (b.cost || 0) - a.counted * (a.cost || 0));
    if (fresh.length) out.push(fold("נספרו בפעם הראשונה", `${count(fresh.length)}. אין למה להשוות, אז כדאי לבדוק שאין טעות בגדולים`, !compared.length, list(fresh, r => { const e = entry(r.name, r.barcode, [r.supplier, r.who].filter(Boolean).join(" · "), [["נספר", plain.format(r.counted)], ["שווי", r.cost > 0 ? money(r.counted * r.cost) : "אין עלות"]]); e.append(ask(r), edit(r)); return e; })));
    const waiting = c.rows.length ? c.recount.length - c.rows.filter(r => again.has(r.barcode)).length : c.recount.length;
    if (waiting) out.push(note(waiting === 1 ? "מוצר אחד מחכה לספירה חוזרת." : `${plain.format(waiting)} מוצרים מחכים לספירה חוזרת.`));
    if (c.missing.length) out.push(fold("נמכרים ועוד לא נספרו", c.missing.length === 200 ? "200 הראשונים. כדאי להתחיל מהם" : `${count(c.missing.length)}. כדאי להתחיל מהם`, !c.counted, list(c.missing, r => entry(r.name, r.barcode, r.supplier, [["נמכר ב-30 יום", plain.format(r.sold)]]))));
    out.push(fold("התקדמות לפי ספק", `${plain.format(c.suppliers.length)} ספקים`, false, list(c.suppliers.sort((a, b) => b.total - a.total), s => el("div", { className: "item" }, el("div", { className: "top" }, el("div", { className: "name", textContent: s.name || "ללא ספק" }), el("b", { textContent: `${plain.format(s.counted)} / ${plain.format(s.total)}` })), bar(s.counted, s.total)))));
    return out;
  },
  async workers() {
    const workers = await rpc("workers");
    if (!workers.length) return [note("עוד אין צוות. מוסיפים למעלה שם משתמש, סיסמה ותפקיד, ושולחים את הקישור.")];
    const act = (text, second, run) => el("button", { type: "button", className: second ? "second" : "", textContent: text, onclick: async e => { e.target.disabled = true; try { await run(); } catch (err) { if (!err.quiet) message(err.message); } e.target.disabled = false; } });
    const lock = (id, active) => async () => { await rpc("worker_active", { p_id: id, p_active: active }); message(active ? "הכניסה נפתחה." : "הכניסה ננעלה.", true); draw(true); };
    const box = card(el("h2", { textContent: "כניסה לצוות" }), el("div", { className: "row" }, act("לנעול את כל הצוות", false, lock(null, false)), act("לפתוח לכל הצוות", true, lock(null, true))));
    for (const w of workers) {
      const form = el("form", { className: "row", hidden: true, style: "margin-top:8px" }, el("input", { minLength: 6, maxLength: 72, required: true, autocomplete: "off", dir: "ltr", ariaLabel: "סיסמה חדשה", placeholder: "סיסמה חדשה" }), el("button", { textContent: "שמירה" }));
      form.onsubmit = async e => { e.preventDefault(); try { const r = await rpc("worker_password", { p_id: w.id, p_password: form.firstChild.value }); if (r.error) return message("הסיסמה צריכה להיות באורך 6 תווים לפחות."); message(`הסיסמה של ${w.username} הוחלפה.`, true); draw(true); } catch (err) { if (!err.quiet) message(err.message); } };
      box.append(el("div", { className: "item" }, el("div", { className: "name", textContent: w.username }),
        facts([["תפקיד", w.manager ? "אחראית" : "עובדת"], ["מצב", w.active ? "פתוחה" : "נעולה"], ...(w.manager ? [["רישומים", plain.format(w.takes)]] : [["ספירות", plain.format(w.counts)]]), ...(w.last_at ? [["אחרונה", `${short(w.last_at)} ${w.last_at.slice(11, 16)}`]] : [])]),
        el("div", { className: "row", style: "margin-top:8px" }, act(w.active ? "לנעול" : "לפתוח", !w.active, lock(w.id, !w.active)), act("סיסמה חדשה", true, () => { form.hidden = !form.hidden; })), form,
        el("button", { type: "button", className: "second small", textContent: w.manager ? "להפוך לעובדת שסופרת" : "להפוך לאחראית", async onclick(e) { if (!confirm(w.manager ? `להפוך את ${w.username} לעובדת?\nאפשר יהיה רק לספור מלאי.` : `להפוך את ${w.username} לאחראית?\nאפשר יהיה רק לרשום מה נלקח מהחנות, בלי לספור.`)) return; e.target.disabled = true; try { await rpc("worker_manager", { p_id: w.id, p_manager: !w.manager }); message("התפקיד הוחלף. צריך להיכנס שוב.", true); draw(true); } catch (err) { e.target.disabled = false; if (!err.quiet) message(err.message); } } })));
    }
    return [box];
  },
  /** What was taken out of the store, one card for each place. The value is by cost before VAT, as it was when taken. */
  async taken() {
    const rows = await rpc("taken_log", { p_from: $("from").value, p_to: $("to").value }), worth = l => l.reduce((s, r) => s + r.qty * (r.cost || 0), 0), times = n => n === 1 ? "רישום אחד" : `${plain.format(n)} רישומים`;
    const out = [hero("שווי מה שנלקח, לפי עלות", money(worth(rows))), el("p", { className: "muted", textContent: "לפי התאריכים למעלה. לחיצה על כרטסת פותחת את הפירוט. למחיקת רישום יש אפשרות רק כאן, אצלך." })];
    for (const [place, sub] of Object.entries(PLACES)) {
      const mine = rows.filter(r => r.place === place), units = mine.reduce((s, r) => s + r.qty, 0);
      const body = mine.length ? list(mine, r => { const row = entry(r.name, r.barcode, `${r.who} · ${short(r.at)} ${r.at.slice(11, 16)}`, [["נלקח", plain.format(r.qty)], ["שווי", r.cost > 0 ? money(r.qty * r.cost) : "אין עלות"]]);
        row.append(el("button", { type: "button", className: "delete", textContent: "מחיקה", async onclick(e) {
          if (!confirm(`למחוק את הרישום?\n${r.name}, כמות ${plain.format(r.qty)}, ${place}${codeLine(r.barcode)}\nהכמות תחזור למלאי.`)) return;
          e.target.disabled = true;
          try { const x = await rpc("taken_delete", { p_id: r.id }); message(x.error ? "זה כבר נמחק." : `נמחק: ${r.name}, ${plain.format(r.qty)}${codeLine(r.barcode)}`, !x.error); draw(true, true); } catch (err) { e.target.disabled = false; if (!err.quiet) message(err.message); }
        } })); return row; }) : el("p", { textContent: "לא נרשם כלום בתאריכים האלה." });
      const d = el("details", { className: "card alert" }, el("summary", {}, el("b", { textContent: place }), el("span", { textContent: mine.length ? `${times(mine.length)}, ${plain.format(units)} יחידות${hidden ? "" : ` · ${money(worth(mine))}`}` : sub })), body);
      d.dataset.key = place; body.classList.remove("card"); out.push(d);
    }
    return out;
  },
  async log() {
    const today = iso(new Date()), [moves, back, stock, out] = await Promise.all([rpc("stock_log"), returned(), rpc("stock_now"), rpc("taken_log", { p_from: shift(today, -30), p_to: today })]), kinds = { count: "נספר", extra: "נוסף לספירה", receipt: "משלוח" };
    const names = await itemsOf(back.map(b => b.barcode)), counted = new Map(stock.map(s => [s.barcode, s.counted_at])), finished = new Map(stock.map(s => [s.barcode, s.last_at || s.counted_at]));
    const log = [...moves, ...back.map(b => ({ ...b, kind: "back", name: names.get(b.barcode)?.name || "מוצר שלא בקטלוג" })), ...out.map(r => ({ ...r, kind: "taken" }))].sort((a, b) => a.at < b.at ? 1 : a.at > b.at ? -1 : 0);
    if (!log.length) return [note("עוד אין תנועות מלאי.")];
    const where = r => isGeneral(r) ? "בלי ברקוד, לא משפיע על המלאי" : !counted.has(r.barcode) ? "המוצר עוד לא נספר" : r.at > counted.get(r.barcode) ? "נוסף למלאי" : "לפני הספירה, לא משנה את המלאי";
    return [el("p", { className: "muted", textContent: "זיכויים מהקופה מגיעים לבד, מ-30 הימים האחרונים. ספירות ומשלוחים אפשר למחוק רק מכאן, ולצוות אין אפשרות כזאת." }), list(log, r => {
      if (r.kind === "back") return entry(r.name, codeOf(r), `${short(r.at)} ${r.at.slice(11, 16)} · עסקה ${r.id_deal}`, [["זיכוי", "\u2066+" + plain.format(r.qty) + "\u2069"], ["מצב", where(r)]]);
      if (r.kind === "taken") return entry(r.name, r.barcode, `${r.who} · ${short(r.at)} ${r.at.slice(11, 16)}`, [[`נלקח: ${r.place}`, "\u2066-" + plain.format(r.qty) + "\u2069"], ["מצב", !counted.has(r.barcode) ? "המוצר עוד לא נספר" : r.at > finished.get(r.barcode) ? "ירד מהמלאי" : "לפני סוף הספירה, לא משנה את המלאי"]]);
      const row = entry(r.name, r.barcode, [r.who, r.place, `${short(r.at)} ${r.at.slice(11, 16)}`].filter(Boolean).join(" · "), [[kinds[r.kind], plain.format(r.qty)]]);
      row.append(el("button", { type: "button", className: "delete", textContent: "מחיקה", onclick: async e => {
        const what = { count: "הספירה", extra: "התוספת לספירה", receipt: "המשלוח" }[r.kind];
        if (!confirm(`למחוק את ${what}?\n${r.name}, כמות ${plain.format(r.qty)}${codeLine(r.barcode)}${r.kind === "count" ? "\nמה שאחרים הוסיפו לספירה נשאר. אם לא נשארה אף ספירה, צריך לספור את המוצר שוב." : ""}`)) return;
        e.target.disabled = true;
        try { const x = await rpc("stock_delete", { p_id: r.id }); message(x.error ? "זה כבר נמחק." : `נמחק: ${r.name}, ${plain.format(r.qty)}${codeLine(r.barcode)}`, !x.error); draw(true); }
        catch (err) { e.target.disabled = false; if (!err.quiet) message(err.message); }
      } }));
      return row;
    })];
  },
};

/** Items whose cost looks wrong, each in the first group it fits. The ones that move the most money come first. */
function costCheck(items, sold) {
  const groups = [["העלות גבוהה ממחיר המכירה", "העלות גבוהה מהמחיר בלי מע״מ, אז כל מכירה במחיר המלא היא הפסד. או שהעלות לא נכונה, או שהמחיר."],
    ["בלי עלות", "אין עלות רשומה, אז המוצרים האלה לא נכללים ברווח."],
    ["נמכרו בהפסד בפועל", "במחיר המלא יש רווח, אבל במבצע או בהנחה נמכרו בפחות מהעלות. או שהעלות לא נכונה, או שההנחה גדולה מדי."],
    ["רווח נמוך מאוד", "פחות מ-10% רווח. אולי העלות נרשמה גבוהה מדי."],
    ["רווח גבוה מאוד", "יותר מ-70% רווח. אולי העלות נרשמה נמוכה מדי, למשל עלות של יחידה במקום של חבילה."]].map(([title, why]) => ({ title, why, rows: [] }));
  for (const i of items) {
    if (isGeneral(i)) continue;
    const s = sold.get(i.barcode) || { qty: 0, net: 0, revenue: 0, profit: 0 }, net = i.sale_price / VAT, margin = net > 0 ? (net - i.cost) / net * 100 : 0;
    const g = !(i.cost > 0) ? 1 : !(i.sale_price > 0) ? -1 : i.cost > net ? 0 : s.qty > 0 && s.profit < -0.005 ? 2 : margin < 10 ? 3 : margin > 70 ? 4 : -1;
    if (g >= 0) groups[g].rows.push({ ...i, net, margin, qty: s.qty, revenue: s.revenue, profit: s.profit ?? 0 });
  }
  for (const g of groups) g.rows.sort((a, b) => Math.abs(b.profit) - Math.abs(a.profit) || b.revenue - a.revenue || a.name.localeCompare(b.name, "he"));
  return groups;
}

function bySupplier(rows) {
  const chosen = $("supplier").value, names = [...new Set(rows.map(r => r.supplier))].filter(Boolean).sort((a, b) => a.localeCompare(b, "he"));
  if (chosen && !names.includes(chosen)) names.push(chosen);
  $("supplier").replaceChildren(el("option", { value: "", textContent: "כל הספקים" }), ...names.map(n => el("option", { value: n, textContent: n })));
  $("supplier").value = chosen;
  return chosen ? rows.filter(r => r.supplier === chosen) : rows;
}

/** silent: new numbers on the same screen, without "loading" and without touching the camera or messages. */
async function draw(keepMessage, silent) {
  const mine = ++turn;
  markPeriod();
  if (!silent) { scanner.stop(); if (!keepMessage) message(""); }
  $("title").textContent = TITLES[tab];
  for (const b of $("nav").children) b.dataset.tab === (["unsold", "workers", "taken", "log", "count", "costs"].includes(tab) ? "more" : tab === "receipts" ? "today" : tab) ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current");
  $("range").hidden = ["basket", "stock", "workers", "log", "more", "order", "unsold", "count", "costs"].includes(tab) || (tab === "items" && Boolean(searchWords())); $("moreTools").hidden = tab !== "more"; $("range").classList.toggle("one", daily(tab)); $("workerTools").hidden = tab !== "workers"; $("toBox").hidden = daily(tab); $("fromText").textContent = daily(tab) ? `יום ${weekday($("from").value)}` : "מתאריך"; $("stockTools").hidden = tab !== "stock";
  $("range").querySelectorAll("[data-period]").forEach(b => { b.hidden = daily(tab) && b.dataset.period !== "today"; });
  $("prev").hidden = $("next").hidden = !daily(tab); $("next").disabled = $("from").value >= storeDay();
  $("basketTools").hidden = tab !== "basket"; $("itemTools").hidden = tab !== "items"; $("sortBox").hidden = tab !== "items" || hidden || grouped || Boolean(searchWords()); $("groups").hidden = Boolean(searchWords());
  $("filters").hidden = !["unsold", "stock", "order"].includes(tab); $("supplierBox").hidden = tab === "order"; $("stateBox").hidden = tab !== "stock"; $("unsoldBox").hidden = tab !== "unsold"; $("targetBox").hidden = tab !== "order";
  if (!silent) $("view").replaceChildren(el("p", { className: "muted", textContent: "טוען..." }));
  try {
    const parts = await screens[tab]();
    const state = await rpc("sync_health").catch(() => null);
    if (mine !== turn) return;
    const opened = [...$("view").querySelectorAll("details[open]")].map(d => d.dataset.key);
    $("view").replaceChildren(...parts);
    if (silent) $("view").querySelectorAll("details").forEach(d => { d.open = opened.includes(d.dataset.key); });
    $("synced").textContent = state?.ok_at ? `עודכן מהקופה: ${short(state.ok_at)} ${state.ok_at.slice(11, 16)}` : "";
    const wrong = state ? health(state) : ["לא הצלחתי לבדוק אם העדכון מהקופה עובד."];
    $("health").replaceChildren(...wrong.map(note)); $("health").hidden = !wrong.length;
  } catch (e) { if (mine === turn && !e.quiet && !silent) { $("view").textContent = ""; message(e.message || "הייתה תקלה."); } }
}

function start() { const today = storeDay(); chosen = null; $("from").value = $("to").value = today; $("login").hidden = true; $("app").hidden = $("nav").hidden = $("logout").hidden = false; draw(); }

// ---- actions ----
$("login").onsubmit = async e => {
  e.preventDefault(); message("");
  try { keep(await request("/auth/v1/token?grant_type=password", { email: $("email").value.trim(), password: $("password").value })); $("password").value = ""; start(); }
  catch (err) { message(err.status === 400 ? "המייל או הסיסמה לא נכונים." : err.message); }
};
/** Signs out here at once, then tells the server to cancel the sign-in. */
async function signOut(text) {
  let old = Date.now() < expires ? access : ""; const saved = session.get("refresh");
  signedOut(text);
  try {
    if (!old && saved) old = (await request("/auth/v1/token?grant_type=refresh_token", { refresh_token: saved })).access_token;
    if (old) await request("/auth/v1/logout?scope=local", {}, old);
  } catch { /* no connection: this phone is signed out anyway */ }
}
$("logout").onclick = () => signOut();
const expired = autoSignOut(() => session.get("refresh"), signOut, 5);
function go(t) { if (daily(tab) && !daily(t) && $("from").value === $("to").value) choose("month"); if (daily(t) && !daily(tab)) $("from").value = $("to").value = storeDay(); tab = t; orderFrom = null; scrollTo(0, 0); draw(); }
$("nav").onclick = $("moreTools").onclick = $("openLog").onclick = $("openTaken").onclick = $("openCount").onclick = e => { const t = e.target.closest("[data-tab]")?.dataset.tab; if (t) go(t); };
$("prev").onclick = $("next").onclick = e => { $("from").value = $("to").value = shift($("from").value, e.currentTarget.id === "prev" ? -1 : 1); draw(); };
let typing = 0;
$("search").oninput = () => { clearTimeout(typing); typing = setTimeout(() => { if (tab === "items" && session.get("refresh")) draw(); }, 350); };
$("sort").onchange = () => draw();
$("groups").onclick = e => { if (!e.target.dataset.by) return; grouped = e.target.dataset.by === "supplier"; for (const b of $("groups").children) b.setAttribute("aria-pressed", b === e.target); draw(); };
$("range").onsubmit = e => e.preventDefault();
$("range").onchange = () => { if (!$("from").value || !$("to").value) return; if (daily(tab)) $("to").value = $("from").value; if ($("from").value > $("to").value) return message("התאריך הראשון צריך להיות לפני השני."); chosen = null; draw(); };
$("range").onclick = e => { const name = e.target.dataset.period; if (!name) return; choose(name); draw(); };
$("filters").onchange = () => draw();
$("refresh").onclick = () => { soldAsk = null; draw(); };
// The sales screen keeps itself up to date: every 2 minutes, and when coming back to the app.
let lastDay = storeDay();
function refreshSales() {
  const now = storeDay();
  if (document.hidden || !session.get("refresh") || $("app").hidden) return;
  if (!daily(tab)) { if (chosen && chosen.day !== now && !$("range").hidden) draw(true, true); return; }
  if ($("from").value === lastDay) $("from").value = $("to").value = now;
  lastDay = now;
  if ($("from").value === now) draw(true, true);
}
setInterval(refreshSales, 120000);
document.addEventListener("visibilitychange", refreshSales);
let pick = 0, choosing = false, saveCode = null;  // the same code is sent again when the same save is pressed twice, so it is recorded once
function clearPicked() { pick++; choosing = false; saveCode = null; $("picked").classList.remove("missing"); $("picked").hidden = true; $("picked").textContent = ""; countButtons(null); }
/** The blue button counts an item, or adds to it when it was already counted. Replacing is a separate button. */
function countButtons(status) { const had = Boolean(status) && status.counted !== null; $("countButton").value = had ? "add" : "count"; $("countButton").textContent = had ? "ספירה ממקום נוסף: להוסיף" : "ספירה: זה מה שיש לי עכשיו"; $("replaceButton").hidden = !had; }
/** Shows which product the barcode belongs to, with its price, cost and stock. */
async function showPicked(exact) {
  clearPicked();
  const mine = pick, code = $("barcode").value.trim().replace(/["\\]/g, "");
  if (!code) return;
  const show = (...parts) => { if (mine !== pick) return; $("picked").replaceChildren(...parts); $("picked").hidden = false; };
  show(el("div", { className: "muted", textContent: "מחפש את המוצר..." }));
  try {
    const wanted = sameCode(code), all = [...new Set([...wanted, ...wanted.flatMap(alike)])];
    const found = await read(`items?select=barcode,name,supplier_id,cost,sale_price&barcode=in.(${encodeURIComponent(all.map(b => `"${b}"`).join(","))})`);
    const same = exact ? [] : twins(code, b => found.some(i => i.barcode === b));
    if (same.length > 1) { if (mine === pick) choosing = true; return show(el("div", { className: "name", textContent: "יש כמה מוצרים עם הברקוד הזה. מה מהם אצלך ביד?" }), ...same.map(b => el("button", { type: "button", className: "wide second", onclick() { $("barcode").value = b; showPicked(true); } }, found.find(i => i.barcode === b).name, codeRow(b)))); }
    const item = exact ? found.find(i => i.barcode === code) : wanted.map(b => found.find(i => i.barcode === b)).find(Boolean);
    if (!item) return ($("picked").classList.add("missing"), show(el("div", { className: "name big", textContent: "מוצר לא נמצא" }), el("div", { textContent: `הברקוד: ${code}. אפשר לסרוק שוב או להקליד את הברקוד.` })));
    const [supplier, stock, status, rule, sold] = await Promise.all([item.supplier_id === null ? [] : read(`suppliers?select=name&id=eq.${item.supplier_id}`), rpc("stock_now"), rpc("owner_count_status", { p_barcode: item.barcode }), read(`order_rule?select=min_qty&barcode=eq.${encodeURIComponent(item.barcode)}`), extra(averages())]);
    if (mine === pick) { countButtons(status); $("barcode").value = item.barcode; }
    const now = stock.find(s => s.barcode === item.barcode);
    show(el("div", { className: "name big", textContent: item.name }), codeRow(item.barcode), supplier[0]?.name ? el("div", { className: "muted", textContent: supplier[0].name }) : "",
      facts([["מחיר", item.sale_price > 0 ? money(item.sale_price) : "לא רשום"], ["עלות", item.cost > 0 ? money(item.cost) : "לא רשומה"], ...gain(item, sold), ...(sold || hidden || isGeneral(item) ? [] : [["רווח ממוצע אחרי מבצעים", "לא נטען"]]), ["במלאי", now ? plain.format(now.stock) : "עוד לא נספר"], ...(status.counted > 0 ? [["נספר", plain.format(status.counted)]] : [])]), minimum({ barcode: item.barcode, name: item.name, min: rule[0] ? rule[0].min_qty : null }), isGeneral(item) ? "" : recount({ barcode: item.barcode, name: item.name, stock: now ? now.stock : null }, async n => { message(`נשמר: ${item.name}, יש עכשיו ${plain.format(n)}${codeLine(item.barcode)}`, true); await draw(true, true); if (mine === pick) showPicked(true); }),
      ...choices("יש עוד מוצר עם ברקוד דומה. אם הוא זה שביד, ללחוץ עליו:", found.filter(i => alike(item.barcode).includes(i.barcode)), i => { $("barcode").value = i.barcode; showPicked(true); }));
  } catch (err) { if (mine === pick) { clearPicked(); if (!err.quiet) message(err instanceof TypeError ? "אין חיבור לאינטרנט. כדאי לנסות שוב." : err.message); } }
}
$("barcode").onchange = () => showPicked(); $("barcode").oninput = clearPicked;
let codes = null;  // every barcode in the catalog, so the scanner can tell a wrong reading
async function loadCodes() { try { const all = new Set(); for (let n = 0, part; n < 50; n++) { part = await read(`items?select=barcode&order=barcode&limit=1000&offset=${n * 1000}`); part.forEach(i => all.add(i.barcode)); if (part.length < 1000) break; } codes = all; } catch { /* next time */ } }
scanner.known = code => codes ? sameCode(code).some(b => codes.has(b)) : null;
$("findScan").onclick = () => { if (!codes) loadCodes(); scanner.stop(); $("findScan").after($("camera")); scanner.start(c => { $("search").value = scannedCode = c.replace(/["\\]/g, ""); draw(); }); };
$("scan").onclick = () => { if (!codes) loadCodes(); scanner.stop(); $("scan").after($("camera")); scanner.start(c => { $("barcode").value = c; showPicked(); }); };
$("stop").onclick = () => scanner.stop();
const showTake = on => { $("takeBox").hidden = !on; $("takeButton").setAttribute("aria-expanded", String(on)); };
$("takeButton").onclick = () => showTake($("takeBox").hidden);
$("takeTo").append(...Object.entries(PLACES).map(([name, sub]) => el("button", { className: "second", value: "take:" + name }, el("b", { textContent: name }), el("small", { textContent: sub }))));
let takeCode = null;  // the same code is sent again after a lost answer, so nothing is taken twice
async function takeOut(place) {
  const barcode = $("barcode").value.trim(), qty = Number($("qty").value), key = [barcode, qty, place].join("|");
  if (!(qty > 0)) return message("צריך לרשום כמה נלקח.");
  if (takeCode?.key !== key) takeCode = { key, uid: newCode() };
  const r = await rpc("owner_take", { p_uid: takeCode.uid, p_barcode: barcode, p_qty: qty, p_place: place });
  if (r.error) return message(r.error === "not_found" ? "הברקוד לא נמצא בקטלוג." : "לא נשמר.");
  takeCode = null; $("receive").reset(); clearPicked(); showTake(false); message(`נרשם: ${r.name}, ${plain.format(qty)}, ${place}${codeLine(r.barcode || barcode)}`, true); draw(true);
}
$("receive").onsubmit = async e => {
  e.preventDefault(); const button = e.submitter; if (button) button.disabled = true;
  try {
    if (choosing) { if (button) button.disabled = false; return message("צריך לבחור קודם איזה מוצר מהשניים."); }
    if (button?.value.startsWith("take:")) { await takeOut(button.value.slice(5)); button.disabled = false; return; }
    const mode = button ? button.value : $("countButton").value, counting = mode !== "receive";
    if (mode === "replace" && !confirm("להחליף את כל מה שנספר עד עכשיו במוצר הזה בכמות שרשמת?")) { button.disabled = false; return; }
    const qty = Number($("qty").value), key = [mode, $("barcode").value, qty].join("|");
    if (saveCode?.key !== key) saveCode = { key, uid: newCode() };
    const r = await rpc(counting ? "owner_count" : "receive_goods", { p_barcode: $("barcode").value, p_qty: qty, p_uid: saveCode.uid, ...(counting ? { p_mode: mode } : {}) });
    if (r.error === "counted") { await showPicked(true); if (button) button.disabled = false; return message(`${r.name} כבר נספר: ${plain.format(r.counted)}. לבחור למטה: להוסיף או להחליף.${codeLine(r.barcode)}`); }
    const errors = { not_found: "הברקוד לא נמצא בקטלוג.", not_counted: `${r.name || "המוצר"} עוד לא נספר. צריך לרשום כמה יש עכשיו, וללחוץ על הכפתור הכחול "ספירה".${codeLine(r.barcode || $("barcode").value)}`, bad_qty: "הכמות לא תקינה." };
    if (r.error) message(errors[r.error] || "לא נשמר."); else { $("receive").reset(); clearPicked(); message(counting ? `נשמר: ${r.name}, נספרו ביחד ${plain.format(r.counted)}${codeLine(r.barcode)}` : `נוסף למלאי: ${r.name}, ${plain.format(qty)}${codeLine(r.barcode)}`, true); draw(true); }
  } catch (err) { if (!err.quiet) message(err.status ? err.message : "אין חיבור, ולא בטוח שנשמר. אפשר ללחוץ שוב על אותו כפתור, וזה לא יירשם פעמיים."); }
  if (button) button.disabled = false;
};
$("minAll").ontoggle = async () => {
  if (!$("minAll").open || $("minSupplier").options.length) return;
  try { const s = await read("suppliers?select=id,name&order=name"); $("minSupplier").replaceChildren(...s.map(x => el("option", { value: x.id, textContent: x.name }))); } catch (err) { if (!err.quiet) message(err.message); }
};
$("minForm").onsubmit = async e => {
  e.preventDefault(); const clear = e.submitter?.value === "clear", name = $("minSupplier").selectedOptions[0]?.textContent, value = clear ? null : Number($("minQty").value);
  if (!name || (!clear && $("minQty").value === "")) return message("צריך לבחור ספק ולרשום כמות.");
  if (!confirm(clear ? `להסיר את המינימום מכל המוצרים של ${name}?\nגם מינימום שנקבע למוצר אחד יוסר.` : `לקבוע מינימום ${plain.format(value)} לכל המוצרים של ${name}?\nמוצרים שכבר יש להם מינימום לא ישתנו.`)) return;
  try { const n = await rpc("supplier_min", { p_supplier: Number($("minSupplier").value), p_min: value }); $("minQty").value = ""; $("minAll").open = false; await draw(true); message(`${clear ? "המינימום הוסר" : "נקבע מינימום"}: ${count(n)}.`, true); scrollTo(0, 0); } catch (err) { if (!err.quiet) message(err.message); }
};
$("link").textContent = new URL("count.html", location.href).href;
$("addWorker").onsubmit = async e => {
  e.preventDefault();
  try {
    const r = await rpc("worker_add", { p_username: $("workerName").value, p_password: $("workerPass").value, p_manager: $("workerRole").value === "manager" });
    const errors = { taken: "כבר יש בצוות שם משתמש כזה.", bad_password: "הסיסמה צריכה להיות באורך 6 תווים לפחות.", bad_name: "שם המשתמש צריך להיות באורך 2 תווים לפחות." };
    if (r.error) return message(errors[r.error]);
    $("addWorker").reset(); message(`נוספה: ${r.username}`, true); draw(true);
  } catch (err) { if (!err.quiet) message(err.message); }
};
$("copy").onclick = async () => { try { await navigator.clipboard.writeText($("link").textContent); message("הקישור הועתק.", true); } catch { message("לא הועתק. אפשר ללחוץ לחיצה ארוכה על הקישור."); } };

memory.set("refresh", "");  // older versions kept the sign-in after closing
if (expired()) signOut("צריך להיכנס שוב.");
else if (session.get("refresh")) token().then(start, e => { if (!e.quiet) { signedOutKeep(e.message); } }); else signedOut();
function signedOutKeep(text) { message(text); $("view").replaceChildren(el("button", { type: "button", className: "wide", textContent: "לנסות שוב", onclick: () => location.reload() })); $("app").hidden = false; $("range").hidden = true; }
