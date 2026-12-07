/* Madhuram online shop: home delivery and takeaway, on phones and PCs. */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
const LS = {
  get(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v ?? d; } catch (_) { return d; } },
  set(k, v) { localStorage.setItem(k, JSON.stringify(v)); },
};
const S = {
  info: null, items: new Map(), cart: LS.get('mpc_cart', {}), mode: localStorage.getItem('mpc_mode') || '', dayIdx: 0, slot: '',
  me: null, sms: false, after: '', fav: new Set(LS.get('mpc_fav', [])), sort: 'popular', only: '', instock: false,
  recent: LS.get('mpc_recent', []), active: 0, page: 'home', tok: 0, rtok: 0, hist: [], addresses: null, addrId: Number(LS.get('mpc_addr', 0)) || 0, pay: LS.get('mpc_pay', 'cash'),
  sub: LS.get('mpc_sub', 'call'), drop: LS.get('mpc_drop', []), note: '', liveOrd: null, rateOrd: null,
};
// the signed-in customer, also kept on this phone so the next visit opens at once (the shop's answer replaces it a moment later)
const INFO_KEY = 'mpc_info_v2';
const HOME_KEY = 'mpc_home_v2';
const ME_KEY = 'mpc_me_v1';
let meNow = null;
Object.defineProperty(S, 'me', {
  enumerable: true,
  get: () => meNow,
  set: (v) => { meNow = v || null; try { if (meNow) LS.set(ME_KEY, meNow); else localStorage.removeItem(ME_KEY); } catch (_) { /* private mode */ } },
});

// The shop's server may be starting (a few seconds after an update): ask again quietly, behind the opening screen.
async function ask(path, opts) {
  for (let i = 0; ; i++) {
    const r = await fetch(`/api/shop${path}`, opts).catch(() => null);
    const d = r ? await r.json().catch(() => null) : null;
    // the server said it is starting (nothing was done), or a page load could not connect: try again; a sent order is never sent twice
    const again = r ? r.status === 503 && d && d.starting : !(opts && opts.method === 'POST');
    if (again && i < 45) {
      if (window.Splash && Splash.keep) Splash.keep();
      await new Promise((ok) => setTimeout(ok, i < 5 ? 1000 : 2000));
      continue;
    }
    if (!d || !d.ok) { const e = new Error((d && d.error) || 'Please check the internet and try again.'); e.status = r ? r.status : 0; throw e; }
    return d;
  }
}
const get = (path) => ask(path);
const post = (path, body) => ask(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
const remember = (list) => { for (const it of list) S.items.set(it.id, it); return list; };

// ------------------------------------------------------------------ money and quantities
const paise = (v) => Math.round(Number(v || 0) * 100);
const rs = (p) => `₹${(p / 100).toFixed(p % 100 ? 2 : 0)}`;
const step = (it) => (it.unit === 'kg' ? 0.25 : 1);
const fmtQ = (q, it) => (it.unit === 'kg' ? (q < 1 ? `${Math.round(q * 1000)} g` : `${+q.toFixed(3)} kg`) : `${q}`);
const lineP = (it, q) => Math.round(paise(it.price) * q);
const unitLine = (it) => (it.unit === 'kg' ? '1 kg' : '1 pc');
const fmtDate = (d) => new Date(`${String(d).slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
// product names as typed in the shop's list ("carrot .", "Cabbage...") shown neatly
const nice = (n) => { const t = String(n || '').replace(/[\s.]+$/, '').replace(/\s+/g, ' ').trim(); return t.charAt(0).toUpperCase() + t.slice(1); };
// a real saving only: below the printed MRP, or an offer below the shop's normal price
function saving(it) {
  const p = Number(it.price);
  const was = Math.max(Number(it.regular) || 0, Number(it.mrp) || 0);
  return was > p ? { was, pct: Math.round((1 - p / was) * 100), off: paise(was) - paise(p) } : null;
}
function toast(m) { const t = $('#toast'); t.textContent = m; t.className = 'show'; clearTimeout(toast.t); toast.t = setTimeout(() => { t.className = ''; }, 2400); }

// ------------------------------------------------------------------ pictures: the shop's photo, a real produce photo, else a 3D picture from the name
const FE = (slug) => `/fe/${slug}.webp`;
const ART = [
  [/juice|shake|lassi|smoothie|mojito|soda|frooti|maaza|slice|coke|cola|pepsi|fanta|sprite|7 ?up|bovonto|mirinda|limca|thums|\btang\b|rasna|nannari|sherbet|drink|rose ?milk/, 'cup-with-straw'],
  [/ice ?cream|\bcone\b|kulfi|\btub\b|cornetto|sundae|cassata/, 'soft-ice-cream'],
  [/sandwich|burger|omlet|omelette|pizza/, 'sandwich'],
  [/corn ?flakes|flakes|chocos|muesli|\boats\b|cereal|kellog|kellgg/, 'bowl-with-spoon'],
  [/biscuit|cookie|marie|oreo|bourbon|good ?day|bikis|jim ?jam|digestive|cracker|monaco|krack|50-50|treat/, 'cookie'],
  [/chocolate|choco|dairy ?milk|\bcdm\b|kit ?kat|5 ?star|\bperk\b|munch|\bsilk\b|bournville|bounty|snickers|kinder|galaxy|\bfuse\b|eclair/, 'chocolate-bar'],
  [/cake|muffin|swiss roll|brownie|pastry/, 'cupcake'],
  [/bread|\bbun\b|\bpav\b|rusk|toast|\bbred\b/, 'bread'],
  [/popcorn|chips|lays|bingo|kurkure|cheetos|pringles|act ?ii|act ?2|nachos|crisps|puffs|snack|mixture|muruk|pakoda|bhujia|namkeen|haldiram|chakli|\bsev\b|boondi|\bpori\b|time ?pass/, 'popcorn'],
  [/pasta|macaroni|spaghetti|pazzta/, 'spaghetti'],
  [/noodle|maggi|ramen|vermicelli|semiya|idiyappam|\bnood/, 'steaming-bowl'],
  [/soup/, 'pot-of-food'],
  [/cerelac|nan ?pro|lactogen|nestogen|\bbaby\b/, 'baby-bottle'],
  [/horlicks|boost|complan|bournvita|pediasure|protinex|ensure|\bmalt/, 'glass-of-milk'],
  [/coffee|\bbru\b|nescafe|narasu|chicory|decoction/, 'hot-beverage'],
  [/\btea\b|chai|red label|3 roses|taj mahal/, 'teacup-without-handle'],
  [/masala|chill?i powder|chilly|turmeric|haldi|jeera|cumin|mustard|\bhing\b|asafoetida|sambar|rasam|garam|dhaniya|fenugreek|cardamom|elaichi|clove|cinnamon|spice|vathal|vadam|pepper powder/, 'hot-pepper'],
  [/pickle|thokku|achar|\bjam\b|ketchup|sauce|mayo|spread|vinegar|\bpaste\b/, 'jar'],
  [/honey/, 'honey-pot'],
  [/\bghee\b|butter(?! ?(beans|fruit|scot|scit|milk))/, 'butter'],
  [/paneer|cheese/, 'cheese-wedge'],
  [/milk|curd|yogh?urt|dahi|aavin|heritage/, 'glass-of-milk'],
  [/\beggs?\b/, 'egg'],
  [/sunflower|sundrop|saffola|gold ?winner|fortune/, 'sunflower'],
  [/groundnut|peanut|\bgn oil|kadalai|chikki/, 'peanuts'],
  [/\boil\b|gingelly|sesame|idhayam/, 'olive'],
  [/\brava\b|atta|maida|flour|sooji|semolina|ragi|wheat|besan|bajji|bonda|batter|dosa|idly|idli|puttu|millet|varagu|samai|thinai/, 'sheaf-of-rice'],
  [/rice|boiled|ponni|basmati|samba|biriyani|biryani/, 'cooked-rice'],
  [/\bdal\b|dhal|toor|moong|urad|\borid|chana|chenna|\bgram\b|rajma|lentil/, 'beans'],
  [/\bsalt\b/, 'salt'],
  [/sugar|jaggery|karuppatti|vellam|candy|toffee|lollipop|poppins|\bgems\b|mentos|tic ?tac|chewing|\bgum\b|center fresh|\bsweets\b|soan|laddu|halwa|mysore pak|jalebi/, 'candy'],
  [/badam|almond|cashew|pista|pistachio|walnut|raisin|kismis|dry ?fruit|anjeer|\bnuts?\b|\bdates?\b/, 'chestnut'],
  [/camphor|agarbatti|incense|kumkum|vibhuti|kovil|pooja|\bdiya\b|wick|sambrani/, 'diya-lamp'],
  [/paper ?plate|\bplates?\b|tissue|\bfoil\b|napkin/, 'roll-of-paper'],
  [/match ?box|matches/, 'fire'],
  [/banana ?(leaf|flower|steem|stem)|valai ?(ilai|poo|thandu)|vazhai ?maram/, 'leafy-green'],
  [/green apple/, 'green-apple'],
  [/(?<!custard )apple/, 'red-apple'],
  [/banana|bannana|nendram|rasthali|karpuram|karpooram|yelakki|poovan|valakkai/, 'banana'],
  [/grape/, 'grapes'],
  [/mango/, 'mango'],
  [/orange|sweet ?lime|mosambi|sathukudi|kamala|malta|kinnow|tangerine/, 'tangerine'],
  [/lemon|\blime\b|elumichai/, 'lemon'],
  [/water ?melon/, 'watermelon'],
  [/melon|kirni/, 'melon'],
  [/pineapple/, 'pineapple'],
  [/strawberry/, 'strawberry'],
  [/blue ?berr/, 'blueberries'],
  [/cherr/, 'cherries'],
  [/kiwi/, 'kiwi-fruit'],
  [/\bpears?\b|pears/, 'pear'],
  [/peach/, 'peach'],
  [/coconut|thengai|coconat/, 'coconut'],
  [/avocado|butter ?fruit/, 'avocado'],
  [/tomato|tomsato/, 'tomato'],
  [/onion/, 'onion'],
  [/sweet ?potato|sakkaraivalli|vethalavalli/, 'roasted-sweet-potato'],
  [/potato|urulai/, 'potato'],
  [/carrot/, 'carrot'],
  [/brinjal|eggplant|kathiri/, 'eggplant'],
  [/capsicum|bell pepper/, 'bell-pepper'],
  [/chill?i|milagai|chille/, 'hot-pepper'],
  [/cucumber|vellari|kakdi/, 'cucumber'],
  [/\bcorn\b|sweetcorn|sweet corn|baby ?corn/, 'ear-of-corn'],
  [/mushroom/, 'mushroom'],
  [/garlic|poondu/, 'garlic'],
  [/ginger(?! leaf)|\binji\b/, 'ginger-root'],
  [/brocc|brocli/, 'broccoli'],
  [/\bpeas\b|piese|green ?peas|pattani|beans|avarai|cluster|mochai|payar/, 'pea-pod'],
  [/cabbage|cabbge|lettuce|lettisce|celery|chellery|keerai|spinach|greens?\b|methi|coriander|\bmint\b|pudina|curry ?leaf|leaf|leaves|sprouts|drum ?stick|gourd|guard|pagarkai|peerkangai|pudalangai|kovakkai|chow ?chow|nookal|radish|beetroot|turnip|pumpkin|poosani|\byaa?m\b|kizhanghu|karunai|karanai|sembu|sempu|lad(y|ies) ?finger|okra|vendakkai|tinda|sundakkai|dosakkai|cauliflower|couliflower|vizhangai|sukkuni|zucchini|coorkan|paruval/, 'leafy-green'],
];
const CAT_ART = [
  [/vegetable|\bveg|greens/, 'leafy-green'], [/fruit/, 'red-apple'], [/biscuit/, 'cookie'], [/green tea|\btea\b/, 'teacup-without-handle'],
  [/coffee/, 'hot-beverage'], [/horlicks|complan|boost|health drink/, 'glass-of-milk'], [/flour|atta/, 'sheaf-of-rice'],
  [/dates|dry ?fruit|nuts/, 'chestnut'], [/rice/, 'cooked-rice'], [/oil|ghee/, 'olive'], [/dairy|milk/, 'glass-of-milk'], [/bakery|bread/, 'bread'],
  [/snack/, 'popcorn'], [/drink|juice|beverage/, 'cup-with-straw'], [/chocolate|sweet/, 'chocolate-bar'], [/food|grocery|provision/, 'fork-and-knife-with-plate'],
  [/washing|detergent/, 'bubbles'], [/glass cleaner|cleaner|clean/, 'sponge'], [/hand ?wash|body ?wash|face ?wash|face ?splash|soap/, 'soap'],
  [/paste/, 'tooth'], [/tooth ?brush/, 'toothbrush'], [/blade|razor|shav/, 'razor'], [/lip/, 'lipstick'],
  [/shampoo|hair|spray|talc|cream|lotion|mouth|care|perfume|deo/, 'lotion-bottle'], [/baby/, 'baby-bottle'], [/child|toy/, 'teddy-bear'],
  [/medicine|pharma/, 'pill'], [/match/, 'fire'], [/pooja|puja/, 'diya-lamp'],
];
const FOODISH = /food|vegetable|\bveg|fruit|grocery|provision|biscuit|tea|coffee|horlicks|complan|boost|flour|dates|rice|oil|dairy|bakery|snack|drink|juice|chocolate|sweet/;
function artFor(name, cat) {
  const n = String(name || '').toLowerCase();
  const c = String(cat || '').toLowerCase();
  const byName = () => (ART.find(([re]) => re.test(n)) || [])[1];
  const byCat = () => (CAT_ART.find(([re]) => re.test(c)) || [])[1];
  return (!c || FOODISH.test(c) ? byName() || byCat() : byCat() || byName()) || 'shopping-bags';
}
const SEC_ART = { veg: 'leafy-green', fruits: 'red-apple', exotics: 'avocado', dairy: 'glass-of-milk', staples: 'cooked-rice', masala: 'hot-pepper',
  breakfast: 'bowl-with-spoon', packaged: 'steaming-bowl', tea: 'hot-beverage', icecream: 'soft-ice-cream', drinks: 'cup-with-straw', juicebar: 'cup-with-straw',
  munchies: 'popcorn', biscuits: 'cookie', sweets: 'chocolate-bar', bath: 'soap', hair: 'lotion-bottle', skin: 'lotion-bottle', oral: 'toothbrush',
  fragrance: 'lotion-bottle', shaving: 'razor', baby: 'baby-bottle', pharma: 'pill', cleaning: 'sponge', laundry: 'bubbles', fresheners: 'bubbles',
  pooja: 'diya-lamp', disposables: 'roll-of-paper', kids: 'teddy-bear' };
const has = (kind, key) => !!(S.info && S.info.photos && (S.info.photos[kind] || []).includes(key));
const PV = 1;                                   // picture version: raise it when the pictures in public/photos change
function secImg(key) {
  if (has('s', key)) return `<img class="ph cut" src="/photos/s/${key}.webp?v=${PV}" alt="" loading="lazy" decoding="async" width="224" height="224">`;
  const sec = S.info && S.info.sections.find((x) => x.key === key);
  if (sec && sec.img) return `<img class="ph prod" src="${esc(sec.img)}" alt="" loading="lazy" decoding="async" data-fb="${FE(SEC_ART[key] || 'shopping-bags')}">`;
  return `<img class="art" src="${FE(SEC_ART[key] || 'shopping-bags')}" alt="" loading="lazy">`;
}
function pic(it, cls = '') {
  const art = artFor(it.name, it.cat);
  if (it.image) return `<img class="ph ${cls}" src="${esc(it.image)}" alt="" loading="lazy" decoding="async" data-fb="${FE(art)}">`;
  if (has('p', art)) return `<img class="ph real ${cls}" src="/photos/p/${art}.webp" alt="" loading="lazy">`;
  return `<img class="art ${cls}" src="${FE(art)}" alt="" loading="lazy">`;
}
const VF = '<svg class="vf" viewBox="0 0 24 24" aria-label="Verified"><path fill="#3b82f6" d="M12 1.6l2.5 1.8 3.1-.1 1 2.9 2.5 1.9-.9 3 .9 3-2.5 1.9-1 2.9-3.1-.1L12 22.4l-2.5-1.8-3.1.1-1-2.9-2.5-1.9.9-3-.9-3 2.5-1.9 1-2.9 3.1.1z"/><path d="m8 12.2 2.7 2.7L16.3 9" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// ------------------------------------------------------------------ basket
function saveCart() { LS.set('mpc_cart', S.cart); drawBars(); }
function cartSums() {
  let total = 0; let mrp = 0; let n = 0;
  for (const [id, q] of Object.entries(S.cart)) {
    const it = S.items.get(Number(id));
    if (!it) continue;
    const sv = saving(it);
    n += 1; total += lineP(it, q);
    mrp += sv ? Math.round(paise(sv.was) * q) : lineP(it, q);
  }
  return { n, total, saved: mrp - total };
}
// Home delivery: the shop books a Rapido parcel rider; the customer pays the Rapido fee to the rider on delivery (it is not on
// the shop's bill). The basket shows an estimate of that fee from the distance to the delivery pin and the shop's rates.
const freeAbove = () => 0;
const flatCharge = () => null;
const deliveryCharge = () => 0;
function rapidoEst(pin) {
  const s = S.info.shop;
  const a = { lat: Number(s.shop_lat), lng: Number(s.shop_lng) };
  const b = { lat: Number(pin.lat), lng: Number(pin.lng) };
  if (![a.lat, a.lng, b.lat, b.lng].every(Number.isFinite)) return null;
  const r = (x) => (x * Math.PI) / 180;
  const h = Math.sin(r(b.lat - a.lat) / 2) ** 2 + Math.cos(r(a.lat)) * Math.cos(r(b.lat)) * Math.sin(r(b.lng - a.lng) / 2) ** 2;
  const km = Math.round(2 * 6371 * Math.asin(Math.sqrt(h)) * 1.3 * 10) / 10;
  const fee = Math.ceil(((Number(s.rapido_min_fare) || 0) + Math.max(0, km - (Number(s.rapido_min_km) || 0)) * (Number(s.rapido_per_km) || 0)) / 5) * 5;
  return { km, fee, maxKg: Number(s.rapido_max_kg) || 20 };
}
// about how heavy the basket is (loose items by their weight, packets about 250 g each), for the Rapido 20 kg limit
const basketKg = () => Object.entries(S.cart).reduce((t, [id, q]) => { const it = S.items.get(Number(id)); return t + (it ? (it.unit === 'kg' ? Number(q) : Number(q) * 0.25) : 0); }, 0);
function setQty(it, q) {
  q = +Math.max(0, q).toFixed(3);
  if (q > Number(it.available)) { q = Number(it.available); toast(`Only ${fmtQ(q, it)}${it.unit === 'kg' ? '' : ' left'} available now`); }
  if (q <= 0) delete S.cart[it.id]; else S.cart[it.id] = q;
  saveCart();
  refreshItem(it);
  if (S.page === 'cart') { const y = window.scrollY; cartView(); window.scrollTo(0, y); }
  if (S.page === 'detail' && S.detBar) S.detBar();
}
function refreshItem(it) {
  $$(`.pc[data-pid="${it.id}"]`).forEach((el) => { const a = $('.act', el); a.innerHTML = actHtml(it, el.classList.contains('sm')); a.classList.toggle('q', !!S.cart[it.id]); });
}
function toggleFav(id) {
  if (S.fav.has(id)) { S.fav.delete(id); toast('Removed from your wishlist'); } else { S.fav.add(id); toast('Added to your wishlist'); }
  LS.set('mpc_fav', [...S.fav]);
  $$(`[data-fav="${id}"]`).forEach((b) => b.classList.toggle('on', S.fav.has(id)));
}

// ------------------------------------------------------------------ product card: picture with heart and ADD, green price, real saving, name, size
// The ADD button sits on the corner of the picture; in the basket it becomes a green − 1 + stepper. Cards in a row use a small + button.
function actHtml(it, small = false) {
  if (!it.in_stock) return '<span class="so">Sold out</span>';
  const q = S.cart[it.id] || 0;
  if (q) return `<span class="qp"><button data-d="-1" aria-label="Less">${ico('minus')}</button><b>${fmtQ(q, it)}</b><button data-d="1" aria-label="More">${ico('plus')}</button></span>`;
  return small ? `<button class="add sq" data-d="1" aria-label="Add ${esc(nice(it.name))}">${ico('plus')}</button>`
    : `<button class="add" data-d="1" aria-label="Add ${esc(nice(it.name))}">ADD</button>`;
}
// "Only 3 left" from the real stock (never invented): pieces at 5 or fewer, loose items at 2 kg or less
function lowLeft(it) {
  const a = Number(it.available);
  if (!(a > 0)) return '';
  if (it.unit === 'kg') return a <= 2 ? `Only ${fmtQ(a, it)} left` : '';
  return a <= 5 ? `Only ${a} left` : '';
}
// v: '' a card in a grid (ADD), 'sm' a card in a row (+), 'dk' on the dark festival panel
function card(it, v = '') {
  const sv = saving(it);
  const low = lowLeft(it);
  const small = /\bsm\b/.test(v);
  return `<div class="pc${v ? ` ${v}` : ''}${it.in_stock ? '' : ' out'}" data-pid="${it.id}">
    <div class="pc-img"><a href="#p=${it.id}" aria-label="${esc(nice(it.name))}">${pic(it)}</a>
      <button class="fav ${S.fav.has(it.id) ? 'on' : ''}" data-fav="${it.id}" aria-label="Wishlist">${ico('heart')}</button>
      <div class="act${S.cart[it.id] ? ' q' : ''}">${actHtml(it, small)}</div></div>
    <a class="pc-t" href="#p=${it.id}"><div class="pc-pr"><span class="pill-p">${rs(paise(it.price))}${it.unit === 'kg' ? '<small>/kg</small>' : ''}</span>${sv ? `<s>${rs(paise(sv.was))}</s>` : ''}</div>
      ${sv && sv.off >= 100 ? `<div class="pc-off">${rs(sv.off)} OFF</div>` : ''}
      <div class="pc-n">${esc(nice(it.name))}</div><div class="pc-u">${unitLine(it)}</div>
      ${it.name_ta ? `<div class="pc-tg"><span class="ta">${esc(it.name_ta)}</span></div>` : ''}${low ? `<div class="pc-low">${esc(low)}</div>` : ''}</a></div>`;
}

// ------------------------------------------------------------------ header bits, bottom bars
const avatar = () => `<span class="av">${S.me ? esc(S.me.name.trim().slice(0, 1).toUpperCase()) : '<img src="/img/shop-icon-192.png?v=3" alt="">'}</span>`;
function locText() {
  const s = S.info.shop;
  if (S.mode === 'delivery') return S.me && S.me.address ? `Deliver to ${noPin(S.me.address)}` : `Home delivery · ${s.online_area || 'near the shop'}`;
  return `Takeaway · ${s.address || s.name}`;
}
const PAGE_H1 = document.getElementById('pageH1');
function syncH1() {
  const v = document.getElementById('view');
  if (!PAGE_H1 || !v) return;
  const own = v.querySelector('h1');
  if (own && PAGE_H1.isConnected) PAGE_H1.remove();
  else if (!own && !PAGE_H1.isConnected) v.before(PAGE_H1);
}
// the floating bar above the menu (Zepto): how far to the delivery minimum, or takeaway, and the green Cart button
const CB_PAGES = ['home', 'cats', 'list', 'search', 'fresh', 'deals'];
function drawBars() {
  const c = cartSums();
  $$('[data-cartn]').forEach((b) => { b.hidden = !c.n; b.textContent = c.n; });
  $$('[data-ordn]').forEach((b) => { b.hidden = !S.active; b.textContent = S.active; });
  $$('[data-orddot]').forEach((b) => { b.hidden = !S.active; });
  const bar = $('#cartbar');
  const show = !!c.n && CB_PAGES.includes(S.page);
  bar.hidden = !show;
  document.body.classList.toggle('has-cb', show);
  if (S.info && c.n) {
    const s = S.info.shop;
    const min = S.mode === 'delivery' ? paise(s.online_min_order) : 0;
    const need = min - c.total;
    const ns = nextSlot();
    const when = ns ? `${ns.day.toLowerCase()}, ${ns.time}` : '';
    $('#cbIc').className = `cb-ic${need > 0 ? '' : ' ok'}`;
    $('#cbIc').innerHTML = ico(need > 0 ? 'scooter' : 'check');
    $('#cbLine').innerHTML = S.mode === 'delivery'
      ? (need > 0 ? `Add <b>${rs(need)}</b> more for delivery`
        : min ? '<b>Home delivery unlocked!</b>' : `<b>Home delivery</b>${when ? ` ${esc(when)}` : ''}`)
      : `<b>Takeaway</b>${when ? ` · ready ${esc(when)}` : ' · collect at the counter'}`;
    $('#cbBar').style.width = `${min ? Math.min(100, Math.round(c.total * 100 / min)) : 100}%`;
    $('#cbN').textContent = c.n;
  }
  const nav = { home: 'home', cats: 'cats', list: 'cats', search: 'home', fresh: 'fresh', deals: 'deals', help: 'help' }[S.page] || '';
  $$('[data-nav]').forEach((a) => a.classList.toggle('on', a.dataset.nav === nav));
  document.body.dataset.page = S.page;
  const tc = $('meta[name=theme-color]');
  if (tc) tc.content = S.page === 'home' ? '#a9e2ae' : S.page === 'welcome' ? '#d6efd4' : '#ffffff';
  syncH1();
  drawNudge();
  if (!S.info) return;
  const acct = $('#pcAcct');
  acct.className = `pc-acct${S.me ? '' : ' login'}`;
  acct.innerHTML = S.me ? `${avatar()}<span>${esc(S.me.name.split(' ')[0])}</span>${S.active ? '<i class="dot"></i>' : ''}` : 'Login';
  const ns = nextSlot();
  $('#pcLoc').innerHTML = `<b>${ico('bolt')}${S.mode === 'delivery' ? 'Delivery' : 'Takeaway'}${ns ? ` ${esc(`${ns.day.toLowerCase()}, ${ns.time}`)}` : ''}</b>
    <span><span>${esc(addrShort())}</span>${ico('down')}</span>`;
  $('#pcCart').innerHTML = `${ico('cart')}<span>${c.n ? `<b>${c.n} item${c.n === 1 ? '' : 's'}</b><small>${rs(c.total)}</small>` : '<b>My Cart</b>'}</span>`;
}
// The earliest time the customer can get the order: "Today, 7–8 am"
const istDay = (ms = Date.now()) => new Date(ms + 330 * 60000).toISOString().slice(0, 10);
function shortTime(l) {
  const [a, b] = String(l || '').replace(/:00/g, '').split('–');
  if (!b) return a || '';
  const sa = (a.match(/\s?[ap]m$/i) || [''])[0];
  const sb = (b.match(/\s?[ap]m$/i) || [''])[0];
  return sa && sa.trim() === sb.trim() ? `${a.slice(0, -sa.length)}–${b}` : `${a}–${b}`;
}
const dayName = (d) => (d.date === istDay() ? 'Today' : d.date === istDay(Date.now() + 86400000) ? 'Tomorrow' : d.label);
function slotText(v) {
  for (const d of S.info.slots || []) for (const x of d.slots) if (x.v === v) return `${dayName(d)}, ${shortTime(x.l)}`;
  return '';
}
function nextSlot() {
  const d = (S.info.slots || [])[0];
  return d && d.slots.length ? { day: dayName(d), time: shortTime(d.slots[0].l), v: d.slots[0].v } : null;
}
// where the order goes: the chosen saved address (else the default one), the customer's address, or the shop for takeaway
function addrParts() {
  const s = S.info.shop;
  if (S.mode !== 'delivery') return { label: 'Takeaway', text: s.address || s.name };
  const list = S.addresses || [];
  const a = list.find((x) => x.id === S.addrId) || list.find((x) => x.is_default) || list[0];
  if (a) return { label: a.label || 'Home', text: noPin(a.address) || addrLine(a) };
  if (S.me && S.me.address) return { label: 'Home', text: noPin(S.me.address) };
  return { label: 'Delivery', text: S.me ? 'Add your delivery address' : s.online_area || 'near the shop' };
}
const addrShort = () => { const p = addrParts(); return `${p.label} - ${p.text}`; };
// the line under "Cart": where the order goes
function cartWhere(t) {
  const p = addrParts();
  if (!t) return `Takeaway at <b>${esc(p.text)}</b>`;
  if (p.label !== 'Delivery') return `Delivering to <b>${esc(`${p.label} - ${p.text}`)}</b>`;
  return S.me ? '<b>Add your delivery address</b>' : `Delivery <b>${esc(p.text)}</b>`;
}
const heroAddr = () => { const p = addrParts(); return `<b>${esc(p.label)}</b><span>&nbsp;-&nbsp;${esc(p.text)}</span>${ico('down')}`; };
function drawHeroAddr() { const el = $('.zh-a'); if (el) el.innerHTML = heroAddr(); }
const shortSec = (n) => String(n).replace(/^Fresh /, '').replace(/ & .*$/, '').replace(/,.*$/, '');
const canVoice = () => 'webkitSpeechRecognition' in window || 'SpeechRecognition' in window;
function voiceSearch() {
  const R = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!R) { toast('Voice search works in Chrome. Please type the name.'); return; }
  const r = new R();
  r.lang = 'en-IN';
  r.interimResults = false;
  r.maxAlternatives = 1;
  toast('Listening… say a product name');
  r.onresult = (e) => { const t = e.results[0][0].transcript; if (t) location.hash = `#q=${encodeURIComponent(t)}`; };
  r.onerror = () => toast('Could not hear that. Please type it.');
  try { r.start(); } catch (_) { toast('Voice search is busy. Try again.'); }
}
// the open order, on top of the home page
const ORDER_STEP = { new: 'Order placed', accepted: 'Order accepted', packing: 'Billed and packed', ready: 'Ready for pickup', out: 'Out for delivery' };
function drawLive() {
  const el = $('#liveOrd');
  if (!el) return;
  const o = S.liveOrd;
  if (!o) { el.innerHTML = ''; return; }
  el.innerHTML = `<a class="live-ord" href="#o=${esc(o.token)}"><span class="lo-i">${ico(o.status === 'out' ? 'scooter' : 'bag')}</span>
    <span class="lo-t"><b>${esc(ORDER_STEP[o.status] || 'In progress')}</b><span>Order ${esc(o.number)} · ${esc(o.slot_label)}</span></span><span class="lo-go">Track ${ico('right')}</span></a>`;
}
// "How was your order?" above the cart bar on the home page: the last order the customer got and has not rated yet
function drawNudge() {
  const el = $('#nudge');
  if (!el) return;
  const o = S.rateOrd;
  if (!o || S.page !== 'home' || LS.get('mpc_rate_x', []).includes(o.token)) { el.hidden = true; return; }
  el.hidden = false;
  if (el.dataset.t === o.token) return;
  el.dataset.t = o.token;
  el.innerHTML = `<span class="nd-i">${ico('star')}</span><span class="nd-t"><b>Rate order ${esc(o.number)}</b><span>The shop reads every review</span></span>
    <span class="nd-s">${[1, 2, 3, 4, 5].map((n) => `<button type="button" data-rate="${esc(o.token)}" data-stars="${n}" aria-label="${n} star${n === 1 ? '' : 's'}">${ico('star')}</button>`).join('')}</span>
    <button type="button" class="nd-x" data-nudge-x aria-label="Not now">${ico('x')}</button>`;
}

const view = () => $('#view');
const appbar = (title, right = '', sub = '') => `<div class="appbar"><button class="ab-back" data-back aria-label="Back">${ico('left')}</button>
  <div class="ab-t"><h1>${esc(title)}</h1>${sub ? `<small>${sub}</small>` : ''}</div><div class="ab-r">${right}</div></div>`;
const closedNote = () => (S.info.shop.online_enabled === '1' ? '' : `<div class="notice">We are not taking online orders right now. Please call the shop${
  S.info.shop.phone ? `: <a href="tel:${esc(S.info.shop.phone)}"><b>${esc(S.info.shop.phone)}</b></a>` : ''}.</div>`);
const emptyState = (art, title, text, btn = '') => `<div class="empty-state"><img src="${FE(art)}" alt=""><h2>${esc(title)}</h2><p>${esc(text)}</p>${btn}</div>`;
const seeAll = (href, label = 'See All') => `<a class="see-all" href="${href}">${esc(label)} ${ico('right')}</a>`;
const secH = (title, href = '', sub = '') => `<div class="sec-h"><div class="sh-t"><h2>${esc(title)}</h2>${sub ? `<span>${esc(sub)}</span>` : ''}</div>${href ? `<a href="${href}">See all ${ico('right')}</a>` : ''}</div>`;
const needLogin = () => { S.after = location.hash; location.hash = '#login'; };

// ------------------------------------------------------------------ sheets (bottom on phones, centred on PCs)
function sheet(html) {
  $('#sheetCard').className = 'sheet-card';
  $('#sheetCard').innerHTML = `<div class="grab"></div>${html}`;
  $('#sheet').hidden = false;
  document.body.style.overflow = 'hidden';
  return $('#sheetCard');
}
function closeSheet() {
  $('#sheet').hidden = true;
  document.body.style.overflow = '';
  if (S.stopScan) { S.stopScan(); S.stopScan = null; }
}
$('#sheet').addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeSheet(); });

// Select location (Zepto): home delivery or takeaway, the saved addresses with how far each is from the shop and the Rapido fee,
// this phone's location, a new address, or a friend's address asked for on WhatsApp
async function modeSheet() {
  const s = S.info.shop;
  const both = s.online_delivery === '1' && s.online_pickup === '1';
  if (S.me && S.addresses === null) { try { await loadAddresses(); } catch (_) { S.addresses = []; } }
  const addrs = S.addresses || [];
  const pinned = (a) => a && a.lat !== null && a.lat !== undefined && a.lat !== '';
  const ask = `Hi! Please send me your full address and your location pin (WhatsApp: Attach, Location) for a delivery from ${s.name}.`;
  const c = sheet(`<div class="ls"><div class="sh-hd"><h2>Select location</h2><button type="button" class="sh-x" data-close aria-label="Close">${ico('x')}</button></div>
    ${both ? `<div class="seg2" role="group" aria-label="Delivery or takeaway">
      <button type="button" data-m="delivery" class="${S.mode === 'delivery' ? 'on' : ''}" aria-pressed="${S.mode === 'delivery'}">${ico('scooter')}Home delivery</button>
      <button type="button" data-m="pickup" class="${S.mode === 'pickup' ? 'on' : ''}" aria-pressed="${S.mode === 'pickup'}">${ico('bag')}Takeaway</button></div>` : ''}
    ${S.mode === 'pickup' ? `<div class="ls-card ls-shop">${ico('store')}<span><b>Collect at the counter</b><small>${esc(s.address || s.name)}</small>
        <small>Your order is packed and kept ready for you: no queue.</small></span></div>`
    : `<div class="ls-card">
        <button type="button" class="ls-row" id="lsHere">${ico('locate')}<span><b>Use my current location</b><small>Set the delivery pin where you are now</small></span>${ico('right')}</button>
        <button type="button" class="ls-row" id="lsNew">${ico('plus')}<span><b>Add new address</b><small>With the map pin for the rider</small></span>${ico('right')}</button>
        <a class="ls-row" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(ask)}">${ico('chat')}<span><b>Request address from a friend</b><small>Ask on WhatsApp for their address and pin</small></span>${ico('right')}</a></div>
      ${!S.me ? `<p class="ls-login small mut"><a class="okc" href="#login" data-after="${esc(location.hash || '#')}">Log in</a> to see your saved addresses.</p>`
        : addrs.length ? `<h3 class="ls-h">Saved addresses</h3><div class="ls-card">${addrs.map((a) => {
          const est = pinned(a) ? rapidoEst(a) : null;
          return `<button type="button" class="ls-addr${a.id === S.addrId ? ' on' : ''}" data-aid="${a.id}"><span class="ai">${ico(addrIcon(a.label))}</span>
            <span class="at"><b>${esc(a.label)}${est ? `<i> · ${esc(est.km)} km</i>` : ''}${a.id === S.addrId ? ' <span class="pill">Selected</span>' : ''}</b><span>${esc(addrLine(a))}</span>
            ${est ? `<small>Rapido fee about ${rs(est.fee * 100)}, paid to the rider</small>` : '<small class="bad">No map pin yet: set it in Saved addresses</small>'}</span></button>`;
        }).join('')}</div>` : ''}
      <p class="small mut ls-note">Home delivery by a Rapido rider: about ${rs(paise(s.rapido_min_fare))} up to ${Number(s.rapido_min_km) || 0} km, paid to the rider. Orders are paid online by UPI.</p>`}</div>`);
  $$('[data-m]', c).forEach((b) => b.addEventListener('click', () => { setMode(b.dataset.m); modeSheet(); }));
  $$('[data-aid]', c).forEach((b) => b.addEventListener('click', () => { closeSheet(); setAddr(Number(b.dataset.aid)); toast('Delivery address changed'); }));
  if ($('#lsNew', c)) $('#lsNew', c).addEventListener('click', () => { if (!S.me) { closeSheet(); needLogin(); return; } addressSheet({}, (id) => setAddr(id)); });
  if ($('#lsHere', c)) {
    $('#lsHere', c).addEventListener('click', async (e) => {
      try {
        const g = await locateMe(e.currentTarget);
        if (!S.me) {
          S.pin = { lat: g.lat, lng: g.lng, pincode: g.pincode || '' };
          S.typedAddr = withPin(g.address ? `House no. , ${g.address}` : '', g).slice(0, 250);
          closeSheet(); toast('Location set. Add your house number in the basket.'); return;
        }
        addressSheet({ address: g.address ? `House no. , ${g.address}` : '', lat: g.lat, lng: g.lng, pincode: g.pincode || '' }, (id) => setAddr(id));
      } catch (ex) { toast(ex.message); }
    });
  }
}
// the address the order goes to (kept on this phone for the next visit)
function setAddr(id) {
  S.addrId = id;
  LS.set('mpc_addr', id);
  if (S.page === 'cart') cartView(); else if (S.page === 'home') homeView(); else drawBars();
}
function setMode(m, quiet = false) {
  const s = S.info.shop;
  if (m === 'delivery' && s.online_delivery !== '1') m = 'pickup';
  if (m === 'pickup' && s.online_pickup !== '1') m = 'delivery';
  S.mode = m;
  localStorage.setItem('mpc_mode', m);
  if (quiet) return;
  if (S.page === 'cart') cartView();
  if (S.page === 'home') homeView();
  drawBars();
}

const SORTS = { popular: 'Popular', price_asc: 'Price: low to high', price_desc: 'Price: high to low', offers: 'Biggest saving', name: 'Name A to Z' };
function sortSheet(onDone, { offersFixed = false } = {}) {
  const c = sheet(`<h2>Sort and filter</h2>
    ${Object.entries(SORTS).map(([k, l]) => `<button class="opt ${S.sort === k ? 'on' : ''}" data-s="${k}"><span><b>${l}</b></span><i class="rad"></i></button>`).join('')}
    <h2 style="margin-top:16px">Show</h2>
    ${offersFixed ? '' : `<button class="opt ${S.only === 'offers' ? 'on' : ''}" data-t="only"><span><b>Only offers</b><span>Below MRP or on offer</span></span><i class="rad"></i></button>`}
    <button class="btn-g wide" id="sApply" style="margin-top:8px">Show products</button>`);
  $$('[data-s]', c).forEach((b) => b.addEventListener('click', () => { S.sort = b.dataset.s; $$('[data-s]', c).forEach((x) => x.classList.toggle('on', x === b)); }));
  $$('[data-t]', c).forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.t === 'only') S.only = S.only ? '' : 'offers'; else S.instock = !S.instock;
    b.classList.toggle('on');
  }));
  $('#sApply', c).addEventListener('click', () => { closeSheet(); onDone(); });
}

// ------------------------------------------------------------------ taps that work on every page
document.addEventListener('click', (e) => {
  const d = e.target.closest('[data-d]');
  if (d) {
    const el = d.closest('[data-pid]');
    const it = el && S.items.get(Number(el.dataset.pid));
    e.preventDefault(); e.stopPropagation();
    if (it && it.in_stock) setQty(it, +((S.cart[it.id] || 0) + Number(d.dataset.d) * step(it)).toFixed(3));
    return;
  }
  const f = e.target.closest('[data-fav]');
  if (f) { e.preventDefault(); e.stopPropagation(); toggleFav(Number(f.dataset.fav)); return; }
  if (e.target.closest('[data-back]')) { e.preventDefault(); goBack(); return; }
  if (e.target.closest('[data-loc]')) { e.preventDefault(); modeSheet().catch((x) => toast(x.message)); return; }
  const rt = e.target.closest('[data-rate]');
  if (rt) { e.preventDefault(); rateSheet(rt.dataset.rate, Number(rt.dataset.stars) || 0); return; }
  if (e.target.closest('[data-nudge-x]')) {
    e.preventDefault();
    const t = $('#nudge').dataset.t;
    if (t) LS.set('mpc_rate_x', [...LS.get('mpc_rate_x', []).filter((x) => x !== t), t].slice(-30));
    drawNudge();
    return;
  }
  if (e.target.closest('[data-suggest]')) { e.preventDefault(); suggestSheet(); return; }
  if (e.target.closest('#toTop')) { e.preventDefault(); window.scrollTo({ top: 0, behavior: 'smooth' }); return; }
  if (e.target.closest('[data-ask]')) { e.preventDefault(); askSheet(); return; }
  if (e.target.closest('[data-mic]')) { e.preventDefault(); voiceSearch(); return; }
  const a = e.target.closest('[data-after]');
  if (a) S.after = a.dataset.after;
});
function goBack() { if (S.hist.length > 1) history.back(); else location.hash = '#'; }

// ------------------------------------------------------------------ product grids that load more by themselves near the end
const skelCards = (n) => Array.from({ length: n }, () => '<div class="pc sk-pc" aria-hidden="true"><div class="sk sk-img"></div><div class="sk sk-t"></div><div class="sk sk-t short"></div></div>').join('');
async function results(el, params, { auto = true, limit = 30, seed = null } = {}) {
  const tok = ++S.rtok;                   // a newer grid (other filters, another page) replaces this one
  let offset = 0;
  let count = 0;
  let busy = false;
  let done = false;
  el.innerHTML = `<div class="grid">${seed ? '' : skelCards(window.innerWidth > 760 ? 8 : 6)}</div><div class="more"></div>`;
  const show = (items) => {
    remember(items);
    if (!count) $('.grid', el).innerHTML = '';
    offset += items.length; count += items.length;
    $('.grid', el).insertAdjacentHTML('beforeend', items.map((it) => card(it)).join(''));
  };
  const load = async () => {
    if (busy || done || tok !== S.rtok) return [];
    busy = true;
    const more = $('.more', el);
    if (count) more.innerHTML = '<div class="sk-more" aria-label="Loading more"><i></i><i></i><i></i></div>';
    try {
      const q = new URLSearchParams({ ...params, sort: params.sort || S.sort, limit, offset });
      if (S.only && !params.only) q.set('only', S.only);
      if (S.instock) q.set('instock', '1');
      const { items } = await get(`/items?${q}`);
      if (tok !== S.rtok) return [];
      show(items);
      done = items.length < limit;
      if (!count) $('.grid', el).outerHTML = emptyState('shopping-cart', 'Nothing here yet', 'Try another word, or look in the categories.', '<a class="btn-o" href="#cats">See categories</a>');
      more.innerHTML = done ? (count > 8 ? '<div class="end-note">That\'s all for now</div>' : '') : '<button class="more-btn">Show more</button>';
      const b = $('button', more);
      if (b) b.addEventListener('click', () => load());
      $$('[data-count]').forEach((c) => { c.textContent = `${count}${done ? '' : '+'} item${count === 1 ? '' : 's'}`; });
      return items;
    } catch (err) { more.innerHTML = `<div class="err">${esc(err.message)}</div>`; return []; } finally { busy = false; }
  };
  let first;
  if (seed) {
    show(seed);
    done = seed.length < limit;
    const more = $('.more', el);
    more.innerHTML = done ? '' : '<button class="more-btn">Show more</button>';
    const b = $('button', more);
    if (b) b.addEventListener('click', () => load());
    first = seed;
  } else first = await load();
  if (auto && 'IntersectionObserver' in window) {
    const io = new IntersectionObserver((ents) => {
      if (!document.body.contains(el) || tok !== S.rtok || done) { io.disconnect(); return; }
      if (ents.some((x) => x.isIntersecting)) load();
    }, { rootMargin: '600px 0px' });
    io.observe($('.more', el));
  }
  return first;
}

// ------------------------------------------------------------------ home (the Zepto layout, in the shop's green)
// The shop's own slides (public/photos/b/slide-N.webp). The second one is about home delivery: shown only while delivery is on.
const SLIDES = [
  { k: 'slide-1', go: '#trending', alt: 'Good food. Smart shop. Your weekly grocery essentials. Shop essentials' },
  { k: 'slide-2', go: '#cats', alt: 'Groceries to your door. Shop Madhuram home delivery. Order groceries', delivery: true },
  { k: 'slide-3', go: 'veg', alt: 'Fresh by nature. Fruit and veg for every meal. Shop produce' },
  { k: 'slide-4', go: 'staples', alt: 'Stock the good stuff. Rice, dals and spices for everyday cooking. Shop pantry' },
];
function banners() {
  const s = S.info.shop;
  const f = S.info.festival || {};
  const o = S.info.offers || {};
  const count = (k) => (S.info.sections.find((x) => x.key === k) || {}).count || 0;
  const list = SLIDES.filter((x) => has('b', x.k) && (!x.delivery || s.online_delivery === '1')).map((x) => ({ art: true, photo: `/photos/b/${x.k}.webp?v=${PV}`,
    small: has('b', `${x.k}-640`) ? `/photos/b/${x.k}-640.webp?v=${PV}` : '', alt: x.alt, href: x.go.startsWith('#') ? x.go : count(x.go) ? `#sec=${x.go}` : '#cats' }));
  // the owner's banner photos (Settings) and, while offers run, the festival offers
  for (const b of S.info.banners || []) list.push({ photo: b.img, tone: 'light', k: b.kicker, b: b.title, d: b.sub, href: b.link ? `#${b.link}` : '', go: b.link ? 'Shop Now' : '' });
  if (o.count) list.push({ fest: true, theme: 'fest', deco: 'gift', pics: 'offers', badge: `Up to ${o.pct}% OFF`, b: f.name || 'Festival offers', d: f.line || (f.to ? `Till ${fmtDate(f.to)}` : ''), href: '#offers', go: 'Shop Now' });
  if (!list.length) {
    if (count('veg')) list.push({ theme: 'veg', deco: 'veg', pics: 'veg', k: 'Picked fresh every morning', b: 'Fresh Vegetables', href: '#sec=veg', go: 'Order Now' });
    if (count('fruits')) list.push({ theme: 'fruits', deco: 'fruit', pics: 'fruits', k: 'Sweet and juicy', b: 'Fresh Fruits', href: '#sec=fruits', go: 'Shop Fruits' });
  }
  return list.slice(0, 8);
}
// a banner on a photo, or a colour design that gets real product photos once they load, or one of the shop's slides (picture only)
const bnrHtml = (b, i) => (b.art ? `<a class="bnr art" href="${b.href}" aria-label="${esc(b.alt)}"><img class="bnr-img" src="${esc(b.photo)}"${b.small
  ? ` srcset="${esc(b.small)} 640w, ${esc(b.photo)} 1280w" sizes="(min-width: 1000px) 50vw, 100vw"` : ''} alt="${esc(b.alt)}" width="1280" height="588" decoding="async"${i ? ' loading="lazy"' : ' fetchpriority="high"'}></a>`
  : `<a class="bnr ${b.photo ? `photo ${b.tone === 'light' ? 'light' : 'dark'}` : `type t-${b.theme}`}${b.fest ? ' fest' : ''}" ${b.href ? `href="${b.href}"` : ''} ${b.pics ? `data-pics="${b.pics}"` : ''}>
  ${b.photo ? `<img class="bnr-img" src="${esc(b.photo)}" alt="">` : `<div class="bnr-deco">${ico(b.deco || 'bag')}</div><div class="bnr-pics"></div>`}
  <div class="bnr-t">${b.badge ? `<span class="badge">${esc(b.badge)}</span>` : ''}${b.k ? `<span class="k">${esc(b.k)}</span>` : ''}${b.b ? `<b>${esc(b.b)}</b>` : ''}
    ${b.d ? `<span class="d">${esc(b.d)}</span>` : ''}${b.go ? `<span class="go">${esc(b.go)} ${ico('right')}</span>` : ''}</div></a>`);
// real product photos for a colour banner (packaged goods photographed by the shop or found by barcode)
function bannerPics(key, items) {
  const el = $(`.bnr.type[data-pics="${key}"]`);
  const pics = items.filter((i) => i.image).slice(0, 3);
  if (!el || pics.length < 2) return;
  $('.bnr-pics', el).innerHTML = pics.map((i) => `<img src="${esc(i.image)}" alt="">`).join('');
  el.classList.add('has-pics');
}
function carousel() {
  const el = $('#bnrs');
  clearInterval(S.bnrTimer);
  if (!el || el.children.length < 2) return;
  const dots = $$('.dots-tab i');
  const stepW = () => el.children[1].offsetLeft - el.children[0].offsetLeft;
  const idx = () => Math.round(el.scrollLeft / stepW());
  el.addEventListener('scroll', () => { const i = idx(); dots.forEach((d, k) => d.classList.toggle('on', k === i)); }, { passive: true });
  let hold = 0;
  el.addEventListener('pointerdown', () => { hold = Date.now(); });
  S.bnrTimer = setInterval(() => {
    if (!document.body.contains(el)) { clearInterval(S.bnrTimer); return; }
    if (Date.now() - hold < 8000) return;
    const visible = Math.max(1, Math.round(el.clientWidth / stepW()));
    const n = idx() + 1 > el.children.length - visible ? 0 : idx() + 1;
    el.scrollTo({ left: n * stepW(), behavior: 'smooth' });
  }, 5000);
}
// "Search "Milk"" — the word changes every few seconds
const HINTS = ['Milk', 'Tomato', 'Onion', 'Banana', 'Bread', 'Rice', 'Atta', 'Oil', 'Biscuits', 'Soap', 'Eggs', 'Chips'];
function rotateHint() {
  clearInterval(S.hintTimer);
  let i = 0;
  S.hintTimer = setInterval(() => {
    const el = $('.zsrch .ph-t');
    if (!el) { clearInterval(S.hintTimer); return; }
    i = (i + 1) % HINTS.length;
    el.classList.add('fade');
    setTimeout(() => { el.textContent = `Search "${HINTS[i]}"`; el.classList.remove('fade'); }, 180);
  }, 2600);
}
// the category pictures in groups (Grocery & Kitchen, Snacks & Drinks…): four in a row, the first one wide when it fits
const tile = (sec, wide) => `<a class="tile${wide ? ' wide' : ''}" href="#sec=${sec.key}"><span class="ti">${secImg(sec.key)}</span><span class="tn">${esc(sec.name)}</span></a>`;
const groupTiles = (g) => {
  const list = S.info.sections.filter((s) => s.group === g.key);
  return list.length ? `<section class="grp"><h2 class="grp-h">${esc(g.name)}</h2><div class="tiles">${list.map((s, i) => tile(s, i === 0 && list.length % 4 === 3)).join('')}</div></section>` : '';
};
const secName = (k) => (S.info.sections.find((x) => x.key === k) || {}).name || '';
// chips over a row of products: All, then each section in it (Buy again, the festival picks)
const secChips = (items, id) => {
  const keys = [...new Set(items.map((x) => x.sec).filter((k) => k && secName(k)))].slice(0, 8);
  return keys.length > 1 ? `<div class="zchips" data-for="${id}"><button type="button" class="on" data-k="">All</button>${keys.map((k) => `<button type="button" data-k="${k}">${esc(shortSec(secName(k)))}</button>`).join('')}</div>` : '';
};
// the search bar's chip: the festival offers while they run, else the fresh store
function storeChip() {
  const o = S.info.offers || {};
  const f = S.info.festival || {};
  if (o.count) return `<span class="zs-chip" data-go="#offers"><img src="${FE('wrapped-gift')}" alt=""><span>${esc(shortSec(f.name || 'Festival'))}<br>Offers</span></span>`;
  return `<span class="zs-chip" data-go="#fresh">${has('s', 'veg') ? `<img class="cut" src="/photos/s/veg.webp?v=${PV}" alt="">` : `<img src="${FE('leafy-green')}" alt="">`}<span>Fresh<br>Store</span></span>`;
}
// Explore: big picture tiles to the shop's stores
function exploreHtml() {
  const o = S.info.offers || {};
  const f = S.info.festival || {};
  const s = S.info.shop;
  const n = (k) => (S.info.sections.find((x) => x.key === k) || {}).count || 0;
  const pic2 = (k, art) => (has('s', k) ? `<img class="cut" src="/photos/s/${k}.webp?v=${PV}" alt="" loading="lazy">` : `<img src="${FE(art)}" alt="" loading="lazy">`);
  const t = [];
  if (o.count) t.push(`<a class="xp xp-fest" href="#offers"><b>${esc(f.name || 'Festival offers')}</b><span>Up to ${o.pct}% OFF</span><img src="${FE('wrapped-gift')}" alt="" loading="lazy"></a>`);
  if (n('veg') || n('fruits')) t.push(`<a class="xp xp-fresh" href="#fresh"><b>Fresh</b><span>Fruits and vegetables, every day</span><i class="xp-pics">${pic2('fruits', 'red-apple')}${pic2('veg', 'leafy-green')}</i></a>`);
  if (n('juicebar')) t.push(`<a class="xp xp-juice" href="#sec=juicebar"><b>Juice Bar</b><span>Fresh juices</span>${pic2('juicebar', 'cup-with-straw')}</a>`);
  if (n('exotics')) t.push(`<a class="xp xp-exo" href="#sec=exotics"><b>Exotics</b><span>Try something new</span>${pic2('exotics', 'avocado')}</a>`);
  if ((S.info.stores || []).length) t.push(`<a class="xp xp-deal" href="#deals"><b>Deal Zone</b><span>From ₹${Math.min(...S.info.stores)}</span><img src="${FE('label')}" alt="" loading="lazy"></a>`);
  t.push(`<a class="xp xp-new" href="#new"><b>New in the shop</b><span>Just arrived</span><img src="${FE('shopping-bags')}" alt="" loading="lazy"></a>`);
  if (s.online_pickup === '1') t.push(`<button type="button" class="xp xp-take" data-loc><b>Takeaway</b><span>Collect at the counter</span><img src="${FE('shopping-bags')}" alt="" loading="lazy"></button>`);
  // fill every row of the 6-column grid: Fresh (4) beside one tile (2), then three a row (2 each), two a row (3 each) for what is left, one alone full width
  const fi = t.findIndex((x) => x.includes('xp-fresh'));
  if (fi > 0) t.unshift(t.splice(fi, 1)[0]);
  const span = t.map(() => 2);
  let k = 0;
  if (fi >= 0) { if (t.length === 1) span[0] = 6; else { span[0] = 4; k = 2; } }
  const r = t.length - k;
  if (r === 1) span[k] = 6;
  else if (r % 3 === 2) { span[t.length - 1] = 3; span[t.length - 2] = 3; }
  else if (r % 3 === 1) for (let i = t.length - 4; i < t.length; i++) span[i] = 3;
  const tiles = t.map((x, i) => x.replace('class="xp ', `class="xp s${span[i]} `));
  return `<section class="zsec xpl"><h2 class="zh2">Explore</h2><div class="xp-row">${tiles.join('')}</div></section>`;
}
// Offers for you: what the shop really gives (points, referral, festival offers, UPI, takeaway, Rapido delivery)
function offersHtml() {
  const s = S.info.shop;
  const o = S.info.offers || {};
  const f = S.info.festival || {};
  const per = Number(s.loyalty_points_per_100) || 0;
  const loyal = s.loyalty_enabled === '1' && per;
  const c = [];
  const oc = (href, art, title, sub, attr = '') => `<${href ? `a href="${href}"` : `button type="button" ${attr}`} class="ofc"><img src="${FE(art)}" alt="" loading="lazy">
    <span><b>${esc(title)}</b><small>${esc(sub)}</small></span>${ico('right')}</${href ? 'a' : 'button'}>`;
  if (o.count) c.push(oc('#offers', 'wrapped-gift', `${f.name || 'Festival offers'}: up to ${o.pct}% OFF`, `${o.count} product${o.count === 1 ? '' : 's'} on offer${f.to ? ` till ${fmtDate(f.to)}` : ''}`));
  if (loyal) c.push(oc('#rewards', 'coin', `Earn ${per} point${per === 1 ? '' : 's'} on every ₹100`, 'In the shop and online. Use them on a later bill'));
  if (loyal && Number(s.referral_points)) c.push(oc(S.me ? '#refer' : '#signup', 'party-popper', `Refer a friend, get ${Number(s.referral_points)} points`, 'When your friend makes their first purchase'));
  if (s.online_delivery === '1') c.push(oc('', 'motor-scooter', `Home delivery from ${rs(paise(s.rapido_min_fare))}`, `By a Rapido rider, up to ${Number(s.rapido_min_km) || 0} km. Pay the rider`, 'data-loc'));
  if (s.online_pickup === '1') c.push(oc('', 'shopping-bags', 'Takeaway: no queue', 'Order now, collect it packed at the counter', 'data-loc'));
  if (s.upi_id || S.info.upi_qr) c.push(oc('#help', 'money-bag', 'Pay by UPI', 'GPay, PhonePe, Paytm or any UPI app'));
  return c.length ? `<section class="zsec"><h2 class="zh2">Offers for you</h2><div class="ofc-row">${c.join('')}</div></section>` : '';
}
// the shop's stamp at the end of the home page
const endStamp = () => `<div class="zend"><div class="zend-st"><b>FRESH</b><span>EVERY DAY</span></div><p>${esc(S.info.shop.name)}</p></div>`;

async function homeView() {
  S.page = 'home';
  const tok = ++S.tok;
  const live = () => tok === S.tok && S.page === 'home';
  const s = S.info.shop;
  const f = S.info.festival || {};
  const o = S.info.offers || {};
  const bl = banners();
  const stores = S.info.stores || [];
  const ns = nextSlot();
  const secs = (S.info.sections || []).filter((x) => x.count > 0);
  const loyal = s.loyalty_enabled === '1';
  const tabs = [{ key: '', name: 'Top Picks', img: `<img class="art" src="${FE('party-popper')}" alt="">` },
    ...secs.slice(0, 16).map((x) => ({ key: x.key, name: shortSec(x.name), img: secImg(x.key) }))];
  view().innerHTML = `<div class="zhome">
    <div class="zhero">
      <div class="zh-top"><button class="zh-eta" type="button" data-loc aria-label="Delivery or takeaway, and where">
          <b class="zh-t">${ico('bolt')}<span>${ns ? esc(`${ns.day}, ${ns.time}`) : 'Online orders closed now'}</span></b>
          <span class="zh-a">${heroAddr()}</span></button>
        ${loyal ? `<a class="zh-pts" href="#rewards" aria-label="Your loyalty points"><img src="${FE('coin')}" alt="">${S.me ? Number(S.me.points || 0) : 0}</a>` : ''}
        <a class="zh-me" href="#account" aria-label="Profile">${ico('user')}${S.active ? '<i class="dot"></i>' : ''}</a></div></div>
      <div class="zsrch-w"><a class="zsrch" href="#search">${ico('search')}<span class="ph-t">Search "${HINTS[0]}"</span><i class="zs-div"></i>${storeChip()}</a></div>
      ${bl.length ? `<div class="bnr-wrap"><div class="bnrs${bl.some((b) => b.art) ? ' slides' : ''}" id="bnrs">${bl.map(bnrHtml).join('')}</div>
        ${bl.length > 1 ? `<div class="dots-tab">${bl.map((_, i) => `<i class="${i ? '' : 'on'}"></i>`).join('')}</div>` : ''}</div>` : ''}
      <div class="ztabs" role="tablist" aria-label="Shop by section">${tabs.map((t, i) => `<button type="button" role="tab" class="zt${i ? '' : ' on'}" data-tab="${t.key}" aria-selected="${!i}">
        <span class="zt-i">${t.img}</span><span class="zt-n">${esc(t.name)}</span></button>`).join('')}</div>
      <div class="zpanel"><div class="rail" id="tabRail">${skelCards(4)}</div>${seeAll('#trending').replace('class="see-all"', 'class="see-all" id="tabAll"')}</div>
    <div id="liveOrd"></div>
    ${instCard()}
    ${closedNote()}
    ${exploreHtml()}
    ${offersHtml()}
    <section class="zsec" id="secAgain" hidden><h2 class="zh2">Buy again</h2><div class="zchips-w"></div><div class="rail"></div></section>
    <section class="zfresh" id="secFresh" hidden><div class="zf-hd"><span class="zf-logo">${ico('leafF')}<b>Fresh</b></span><span class="zf-sub">Fruits and vegetables, every day</span></div>
      <div class="zf-tabs" role="tablist"></div><div class="rail"></div>${seeAll('#fresh', 'See all fresh')}</section>
    <section class="zfest" id="secFest" hidden><div class="zfe-hd"><span class="zfe-k">${esc(o.count ? `Up to ${o.pct}% OFF` : 'Offers')}</span><h2>${esc(f.name || 'Festival offers')}</h2>
      <span class="zfe-s">${esc(f.line || 'Curated picks for everyone')}</span></div><div class="zchips-w"></div><div class="rail"></div>${seeAll('#offers')}</section>
    <section class="zsec zsel" id="secSuggest" hidden><div class="zsel-hd"><div><h2 class="zh2">Picked for you</h2><span>${S.me ? 'From what you buy at the shop' : 'Popular with our customers'}</span></div>
      <img src="${FE('basket')}" alt=""></div><div class="rail"></div></section>
    ${stores.length ? `<section class="zsec zsteal"><div class="zst-hd"><h2 class="zh2">Steal Deals</h2><span>Everything at a low price</span></div>
      <div class="st-tabs" role="tablist"><button class="on" data-st="0">${ico('flame')}<b>Trending</b></button>
      ${stores.map((n) => `<button data-st="${n}"><b>₹${n}</b><span>Store</span></button>`).join('')}</div>
      <div class="grid g3" id="stGrid"></div>${seeAll('#trending', 'See all trending').replace('class="see-all"', 'class="see-all" id="stAll"')}</section>` : ''}
    <section class="zsec" id="secNew" hidden>${secH('New in the shop', '#new', 'Just arrived')}<div class="rail"></div></section>
    <div class="groups">${(S.info.groups || []).map(groupTiles).join('')}</div>
    <section class="zsec"><h2 class="zh2">Curated for you</h2><div class="feed3" id="feed"></div></section>
    ${endStamp()}</div>`;
  carousel();
  rotateHint();
  drawBars();
  drawLive();
  bindInstall(view());
  $$('.zs-chip').forEach((c) => c.addEventListener('click', (e) => { e.preventDefault(); e.stopPropagation(); location.hash = c.dataset.go; }));
  let R = null;
  // the tabs on top: Top Picks, then each section
  const tabCache = new Map();
  const tabRail = (key, items) => {
    if (!live() || ($('.zt.on') || {}).dataset.tab !== key) return;
    $('#tabRail').innerHTML = remember(items).map((it) => card(it, 'sm')).join('') || '<p class="mut small rail-empty">Nothing here right now.</p>';
    $('#tabRail').scrollLeft = 0;
  };
  const showTab = async (key) => {
    $$('.zt').forEach((b) => { const on = b.dataset.tab === key; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    $('#tabAll').href = key ? `#sec=${key}` : '#trending';
    if (!key) { if (R) tabRail('', R.feed.slice(0, 12)); return; }
    if (tabCache.has(key)) { tabRail(key, tabCache.get(key)); return; }
    $('#tabRail').innerHTML = skelCards(4);
    let items = [];
    try { items = (await get(`/items?${new URLSearchParams({ sec: key, sort: 'popular', limit: 12 })}`)).items; } catch (_) { /* empty */ }
    tabCache.set(key, items);
    tabRail(key, items);
  };
  $$('.zt').forEach((b) => b.addEventListener('click', () => {
    b.scrollIntoView({ inline: 'center', block: 'nearest', behavior: 'smooth' });
    showTab(b.dataset.tab).catch(() => {});
  }));
  // a row of products with section chips over it
  const chipRail = (id, items, v = 'sm') => {
    const sec = live() && $(`#${id}`);
    if (!sec) return;
    sec.hidden = !items.length;
    if (!items.length) return;
    remember(items);
    $('.zchips-w', sec).innerHTML = secChips(items, id);
    const draw = (k) => { $('.rail', sec).innerHTML = items.filter((x) => !k || x.sec === k).map((it) => card(it, v)).join(''); $('.rail', sec).scrollLeft = 0; };
    draw('');
    $$('.zchips button', sec).forEach((b) => b.addEventListener('click', () => { $$('.zchips button', sec).forEach((x) => x.classList.toggle('on', x === b)); draw(b.dataset.k); }));
  };
  const plainRail = (id, items) => {
    const sec = live() && $(`#${id}`);
    if (!sec) return;
    sec.hidden = !items.length;
    if (items.length) $('.rail', sec).innerHTML = remember(items).map((it) => card(it, 'sm')).join('');
  };
  // Fresh: fruits, vegetables, exotics
  const freshBlock = (r) => {
    const sec = live() && $('#secFresh');
    if (!sec) return;
    const t = [['fruits', 'Fruits', r.fruits || []], ['veg', 'Vegetables', r.veg || []], ['exotics', 'Exotics', r.exotics || []]].filter((x) => x[2].length);
    sec.hidden = !t.length;
    if (!t.length) return;
    const draw = (i) => {
      $$('.zf-tabs button', sec).forEach((b, k) => { b.classList.toggle('on', k === i); b.setAttribute('aria-selected', String(k === i)); });
      $('.rail', sec).innerHTML = remember(t[i][2]).map((it) => card(it, 'sm')).join('');
      $('.rail', sec).scrollLeft = 0;
      $('.see-all', sec).href = `#sec=${t[i][0]}`;
    };
    $('.zf-tabs', sec).innerHTML = t.map(([k, n]) => `<button type="button" role="tab" data-fk="${k}"><span class="zf-i">${secImg(k)}</span>${esc(n)}</button>`).join('');
    $$('.zf-tabs button', sec).forEach((b, i) => b.addEventListener('click', () => draw(i)));
    draw(0);
  };
  let store = 0;
  const storeGrid = (items) => {
    if (live() && $('#stGrid')) $('#stGrid').innerHTML = remember(items).map((it) => card(it)).join('') || '<p class="mut small">Nothing in this store right now.</p>';
  };
  let feedFirst = true;
  const fill = (d, fresh) => {
    if (!live() || !d || !d.rails) return;
    const r = d.rails;
    R = { feed: r.feed || [], trend: r.trend || [] };
    if (!($('.zt.on') || {}).dataset.tab) tabRail('', R.feed.slice(0, 12));
    freshBlock(r);
    chipRail('secFest', r.offers || [], 'sm dk');
    if ((r.offers || []).length) bannerPics('offers', r.offers);
    plainRail('secNew', r.fresh || []);
    if (fresh) { plainRail('secSuggest', d.suggest || []); chipRail('secAgain', d.again || []); }
    if (stores.length && !store) storeGrid((r.trend || []).slice(0, 6));
    // the "Curated for you" grid: started from this first page; a fresher first page replaces it until the customer loads more
    const feed = $('#feed');
    if (feed && r.feed && (feedFirst || $$('.pc', feed).length <= 20)) {
      feedFirst = false;
      results(feed, { sort: 'popular' }, { limit: 20, seed: r.feed });
    }
    if (fresh) promoSheet(r.offers || []);
  };
  if (stores.length) {
    const showStore = async (n) => {
      store = n;
      $$('.st-tabs button').forEach((b) => b.classList.toggle('on', Number(b.dataset.st) === n));
      $('#stAll').href = n ? `#store=${n}` : '#trending';
      $('#stAll').innerHTML = `${n ? `See all in ₹${n} Store` : 'See all trending'} ${ico('right')}`;
      if (!n && R) { storeGrid(R.trend.slice(0, 6)); return; }
      const { items } = await get(`/items?${new URLSearchParams({ sort: 'popular', limit: 6, instock: '1', ...(n ? { max_price: n } : {}) })}`);
      if (store === n) storeGrid(items);
    };
    $$('.st-tabs button').forEach((b) => b.addEventListener('click', () => showStore(Number(b.dataset.st)).catch(() => {})));
  }
  const saved = LS.get(HOME_KEY, null);
  if (saved && saved.rails) fill(saved, false);
  else if ($('#stGrid')) $('#stGrid').innerHTML = skelCards(3);
  try {
    const d = await get('/home');
    if (!live()) return;
    try { LS.set(HOME_KEY, { rails: d.rails, at: Date.now() }); } catch (_) { /* storage full */ }
    fill(d, true);
  } catch (_) {
    if (!saved && $('#tabRail') && $('.sk-pc', $('#tabRail'))) $('#tabRail').innerHTML = '<p class="mut small rail-empty">Could not load the products. Pull down to try again.</p>';
  }
}
// once a day, while the festival offers run: a card with the offers (Zepto's launch card), closed with the cross
function promoSheet(items) {
  const o = S.info.offers || {};
  const f = S.info.festival || {};
  const today = istDay();
  if (!o.count || S.page !== 'home' || !$('#sheet').hidden || LS.get('mpc_promo_day', '') === today || !LS.get('mpc_guest', 0) && !S.me) return;
  LS.set('mpc_promo_day', today);
  const pics = items.filter((x) => x.image).slice(0, 3);
  const c = sheet(`<div class="promo"><button type="button" class="promo-x" data-close aria-label="Close">${ico('x')}</button>
    <div class="promo-card"><span class="promo-k">${esc(S.info.shop.name)}</span><b class="promo-b">${esc(f.name || 'Festival offers')}</b>
      <span class="promo-p">Up to <b>${o.pct}% OFF</b></span><span class="promo-d">${esc(f.line || `${o.count} products on offer${f.to ? ` till ${fmtDate(f.to)}` : ''}`)}</span>
      ${pics.length >= 2 ? `<div class="promo-pics">${pics.map((x) => `<img src="${esc(x.image)}" alt="">`).join('')}</div>` : `<img class="promo-art" src="${FE('wrapped-gift')}" alt="">`}</div>
    <button type="button" class="btn-k wide" id="promoGo">Order Now</button></div>`);
  c.classList.add('promo-sheet');
  $('#promoGo', c).addEventListener('click', () => { closeSheet(); location.hash = '#offers'; });
}

// ------------------------------------------------------------------ categories, sections, price stores, lists, search
function catsView() {
  S.page = 'cats';
  ++S.tok;
  view().innerHTML = `${appbar('All Categories', `<a class="ab-btn" href="#saved" aria-label="Wishlist">${ico('heart')}</a><a class="ab-btn" href="#search" aria-label="Search">${ico('search')}</a>`)}${closedNote()}
    <div class="groups">${(S.info.groups || []).map(groupTiles).join('')}</div>`;
}

function chipsHtml({ sec = '', offersFixed = false, rail = false } = {}) {
  const here = S.info.sections.find((x) => x.key === sec);
  const sibs = rail ? [] : S.info.sections.filter((x) => (here ? x.group === here.group : true) && x.key !== sec && x.count > 0).slice(0, 14);
  return `<div class="chips"><button class="chip ic" data-sort aria-label="Sort and filter">${ico('sliders')}Filters</button>
    <button class="chip" data-sort>${esc(S.sort === 'popular' ? 'Sort' : SORTS[S.sort])}${ico('down')}</button>
    ${offersFixed ? '' : `<button class="chip ${S.only === 'offers' ? 'on' : ''}" data-tog="only">${ico('percent')}Offers</button>`}
    ${sibs.map((x) => `<a class="chip" href="#sec=${x.key}">${esc(shortSec(x.name))}</a>`).join('')}</div>`;
}
function bindChips(rerun, opts = {}) {
  $$('[data-sort]').forEach((b) => b.addEventListener('click', () => sortSheet(rerun, opts)));
  $$('[data-tog]').forEach((b) => b.addEventListener('click', () => {
    if (b.dataset.tog === 'only') S.only = S.only ? '' : 'offers'; else S.instock = !S.instock;
    rerun();
  }));
}
function redrawChips(opts) { const old = $('.chips'); if (old) old.outerHTML = chipsHtml(opts); }

// one page for a section, a price store, offers, new products, trending, the wishlist or an old shop category
async function listView({ sec = '', cat = '', only = '', saved = false, store = 0, fresh = false, trending = false }) {
  S.page = 'list';
  const section = S.info.sections.find((x) => x.key === sec);
  const c = S.info.cats.find((x) => String(x.id) === String(cat));
  const f = S.info.festival || {};
  const title = section ? section.name : c ? c.name : store ? `₹${store} Store` : only ? (f.name || 'Offers') : saved ? 'Your Wishlist' : fresh ? 'New in the Shop' : trending ? 'Top Picks' : 'Products';
  const sibs = section ? S.info.sections.filter((x) => x.group === section.group && (x.count > 0 || x.key === sec)) : [];
  const rail = sibs.length > 1;
  const opts = { sec, offersFixed: !!only, rail };
  const params = { ...(sec ? { sec } : {}), ...(cat ? { cat } : {}), ...(only ? { only, sort: 'offers' } : {}), ...(store ? { max_price: store } : {}),
    ...(fresh ? { fresh: 1, sort: 'new' } : {}) };
  const right = `${saved ? '' : `<a class="ab-btn" href="#saved" aria-label="Wishlist">${ico('heart')}</a>`}<a class="ab-btn" href="#search" aria-label="Search">${ico('search')}</a>`;
  view().innerHTML = `${appbar(title, right, section ? '' : '<span data-count></span>')}${closedNote()}
    ${saved ? `<div class="wl-hero"><img src="${FE('red-heart')}" alt=""><div><b>Your Wishlist</b><span>Products you keep, to order any time</span></div></div>` : ''}
    ${rail ? `<div class="sec-split"><nav class="sec-rail" aria-label="More in this group">${sibs.map((x) => `<a href="#sec=${x.key}" class="${x.key === sec ? 'on' : ''}"${x.key === sec ? ' aria-current="page"' : ''}>
        <span class="sr-i">${secImg(x.key)}</span><span class="sr-n">${esc(shortSec(x.name))}</span></a>`).join('')}</nav>
      <div class="sec-main">${chipsHtml(opts)}<div id="res"></div></div></div>`
    : `<div class="page">${saved ? '' : chipsHtml(opts)}${store ? `<div class="res-h"><span class="mut small">Everything up to ₹${store}</span></div>` : ''}<div id="res"></div></div>`}`;
  drawBars();
  if (rail) { const on = $('.sec-rail a.on'); if (on) on.scrollIntoView({ block: 'center' }); window.scrollTo(0, 0); }
  if (saved) {
    const ids = [...S.fav].slice(0, 60);
    if (!ids.length) { $('#res').innerHTML = emptyState('red-heart', 'Your wishlist is empty', 'Tap the heart on any product to keep it here.', '<a class="btn-o" href="#">Start shopping</a>'); return; }
    await results($('#res'), { ids: ids.join(',') }, { auto: false, limit: 60 });
    return;
  }
  const rerun = () => { redrawChips(opts); bindChips(rerun, opts); results($('#res'), params).catch((e) => toast(e.message)); };
  bindChips(rerun, opts);
  await results($('#res'), params);
}

// Fresh (Zepto's Cafe tab): fruits, vegetables, exotics, the juice bar and dairy, in tabs
const FRESH = [['fruits', 'Fruits'], ['veg', 'Vegetables'], ['exotics', 'Exotics'], ['juicebar', 'Juice Bar'], ['dairy', 'Dairy & Eggs']];
async function freshView(key = '') {
  S.page = 'fresh';
  const n = (k) => (S.info.sections.find((x) => x.key === k) || {}).count || 0;
  const tabs = FRESH.filter(([k]) => n(k));
  if (!tabs.length) { await listView({ trending: true }); return; }
  const cur = tabs.some(([k]) => k === key) ? key : tabs[0][0];
  view().innerHTML = `${appbar('Fresh', `<a class="ab-btn" href="#search" aria-label="Search">${ico('search')}</a>`)}${closedNote()}
    <div class="fr-hero"><div class="fr-t"><span class="zf-logo">${ico('leafF')}<b>Fresh</b></span><span>Fruits and vegetables every day. Loose items are weighed when your order is packed: you pay for the exact weight.</span></div>
      <span class="fr-pic">${secImg(cur)}</span></div>
    <div class="fr-tabs" role="tablist">${tabs.map(([k, l]) => `<button type="button" role="tab" data-fr="${k}" class="${k === cur ? 'on' : ''}" aria-selected="${k === cur}"><span class="fr-i">${secImg(k)}</span><span>${esc(l)}</span></button>`).join('')}</div>
    <div class="page">${chipsHtml({ sec: cur, rail: true })}<div id="res" class="feed3"></div></div>`;
  drawBars();
  $$('[data-fr]').forEach((b) => b.addEventListener('click', () => {
    history.replaceState(null, '', `#fresh=${b.dataset.fr}`);
    S.hist[S.hist.length - 1] = location.hash;
    freshView(b.dataset.fr).catch((e) => toast(e.message));
  }));
  const opts = { sec: cur, rail: true };
  const rerun = () => { redrawChips(opts); bindChips(rerun, opts); results($('#res'), { sec: cur }).catch((e) => toast(e.message)); };
  bindChips(rerun, opts);
  await results($('#res'), { sec: cur });
}

// Deal Zone: the festival offers and the price stores (₹49 Store, ₹99 Store…)
async function dealsView(n = 0) {
  S.page = 'deals';
  const o = S.info.offers || {};
  const f = S.info.festival || {};
  const tabs = [...(o.count ? [0] : []), ...(S.info.stores || [])];
  const cur = tabs.includes(n) ? n : tabs.length ? tabs[0] : -1;
  view().innerHTML = `${appbar('Deal Zone', `<a class="ab-btn" href="#search" aria-label="Search">${ico('search')}</a>`)}${closedNote()}
    <div class="dz-hero"><span class="dz-k">${esc(o.count ? (f.name || 'Festival offers') : S.info.shop.name)}</span><b>DEAL ZONE</b>
      <span class="dz-s">${o.count ? `Up to ${o.pct}% OFF on ${o.count} product${o.count === 1 ? '' : 's'}` : 'Everyday needs at small prices'}</span><img src="${FE('label')}" alt=""></div>
    ${tabs.length > 1 ? `<div class="st-tabs dz-tabs" role="tablist">${tabs.map((k) => `<button type="button" role="tab" data-dz="${k}" class="${k === cur ? 'on' : ''}">
      ${k ? `<b>₹${k}</b><span>Store</span>` : `${ico('percent')}<b>Offers</b>`}</button>`).join('')}</div>` : ''}
    <div class="page"><div class="res-h"><span class="mut small">${cur > 0 ? `Everything up to ₹${cur}` : cur === 0 ? 'Below MRP or on offer' : 'Popular right now'}</span></div><div id="res" class="feed3"></div></div>`;
  drawBars();
  $$('[data-dz]').forEach((b) => b.addEventListener('click', () => {
    history.replaceState(null, '', `#deals=${b.dataset.dz}`);
    S.hist[S.hist.length - 1] = location.hash;
    dealsView(Number(b.dataset.dz)).catch((e) => toast(e.message));
  }));
  await results($('#res'), cur > 0 ? { max_price: cur, instock: '1' } : cur === 0 ? { only: 'offers', sort: 'offers' } : { sort: 'popular' });
}

function addRecent(v) {
  v = v.trim();
  if (v.length < 2) return;
  S.recent = [v, ...S.recent.filter((x) => x.toLowerCase() !== v.toLowerCase())].slice(0, 8);
  LS.set('mpc_recent', S.recent);
}
// "Can't find it?": ask the shop, or suggest a product for the shop to keep
const helpRows = () => `<div class="sr-help"><button class="ask-row" type="button" data-ask>${ico('chat')}<span><b>Can't find it? Ask the shop</b>
  <span>Tamil or English · answers from today's stock</span></span>${ico('right')}</button>
  <button class="ask-row" type="button" data-suggest>${ico('star')}<span><b>Suggest a product</b><span>Tell the shop what to keep for you</span></span>${ico('right')}</button></div>`;
async function searchView(q = '', code = '') {
  S.page = 'search';
  view().innerHTML = `<div class="sbar"><button class="ab-back" data-back aria-label="Back">${ico('left')}</button>
      <label class="zsrch zs-in">${ico('search')}<input id="sq" type="search" placeholder="Search for &quot;Milk&quot;" value="${esc(q)}" autocomplete="off" enterkeyhint="search" aria-label="Search the shop">
      ${canVoice() ? `<button type="button" class="srch-f" data-mic aria-label="Search by voice">${ico('mic')}</button>` : ''}
      ${'BarcodeDetector' in window ? `<button type="button" class="srch-f" id="scanB" aria-label="Scan a barcode">${ico('scan')}</button>` : ''}</label></div>
    <div class="appbar pc-only"><div class="ab-t"><h1 id="sTitle">Search</h1></div></div>${closedNote()}
    <div class="page"><div id="sres"></div></div>`;
  drawBars();
  const run = async (v) => {
    v = String(v || '').trim();
    const box = $('#sres');
    if (!box) return;
    if ($('#sTitle')) $('#sTitle').textContent = code ? 'Scanned product' : v ? `Results for “${v}”` : 'Search';
    if (!v && !code) {
      box.innerHTML = `${S.recent.length ? `<div class="res-h"><h2>Recent searches</h2><button class="link sm" id="clr" type="button">Clear</button></div>
        <div class="recent">${S.recent.map((r) => `<a href="#q=${encodeURIComponent(r)}">${ico('clock')}${esc(r)}</a>`).join('')}</div>` : ''}
        <div class="res-h"><h2>Popular categories</h2></div><div class="circ-row">${S.info.sections.filter((x) => x.count > 0).slice(0, 12).map((x) => `<a class="circ" href="#sec=${x.key}"><span class="circ-i">${secImg(x.key)}</span><span class="circ-n">${esc(shortSec(x.name))}</span></a>`).join('')}</div>
        ${helpRows()}
        <div class="res-h"><h2>Trending near you</h2></div><div id="sgrid" class="feed3"></div>`;
      if ($('#clr')) $('#clr').addEventListener('click', () => { S.recent = []; LS.set('mpc_recent', []); run(''); });
      await results($('#sgrid'), { sort: 'popular' });
      return;
    }
    box.innerHTML = `${code ? '' : chipsHtml()}<div class="res-h"><h2>${code ? 'Scanned product' : `Results for “${esc(v)}”`}</h2><span data-count></span></div><div id="sgrid" class="feed3"></div>${helpRows()}`;
    const rerun = () => { redrawChips(); bindChips(rerun); S.runSearch(inp.value); };
    bindChips(rerun);
    const items = await results($('#sgrid'), code ? { code } : { q: v });
    if (code && items.length === 1) location.replace(`#p=${items[0].id}`);
  };
  S.runSearch = (v) => { run(v).catch((e) => toast(e.message)); };
  const inp = $('#sq');
  let t;
  inp.addEventListener('input', () => {
    clearTimeout(t);
    t = setTimeout(() => {
      const v = inp.value.trim();
      history.replaceState(null, '', v ? `#q=${encodeURIComponent(v)}` : '#search');
      S.hist[S.hist.length - 1] = location.hash;
      S.runSearch(v);
    }, 300);
  });
  inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { addRecent(inp.value); inp.blur(); } });
  if ($('#scanB')) $('#scanB').addEventListener('click', scan);
  if (!q && !code && window.innerWidth < 1000) setTimeout(() => inp.focus(), 60);
  if (q) addRecent(q);
  await run(q);
}

// ------------------------------------------------------------------ product details
function detailText(it) {
  if (it.unit === 'kg') return 'Fresh and loose. Choose the weight you need; it is weighed when your order is packed and the bill shows the exact weight.';
  return `${it.mrp ? `MRP ${rs(paise(it.mrp))}, inclusive of all taxes. ` : ''}Please check the pack for ingredients, use-by date and storage. The picture is for illustration.`;
}
// The product page (Zepto): a big picture, the name, price and saving, the weight to choose, when it comes, details,
// similar products, and the Add to Cart bar at the bottom (a − 1 + stepper once it is in the cart).
async function detailView(id) {
  S.page = 'detail';
  const tok = ++S.tok;
  let it = S.items.get(id);
  if (!it) { const { items } = await get(`/items?ids=${id}`); remember(items); it = items[0]; }
  if (tok !== S.tok) return;
  if (!it) {
    view().innerHTML = `${appbar('Product')}<div class="page">${emptyState('package', 'Sold out right now', 'This product is not available at the moment. Please check again later.', '<a class="btn-g" href="#">Continue shopping</a>')}</div>`;
    drawBars();
    return;
  }
  const s = S.info.shop;
  const sv = saving(it);
  let q = S.cart[it.id] || step(it);
  const sec = S.info.sections.find((x) => x.key === it.sec);
  const attrs = [
    sec ? ['Category', `<a class="okc" href="#sec=${sec.key}">${esc(sec.name)}</a>`] : it.cat ? ['Category', esc(it.cat)] : null,
    ['Unit', it.unit === 'kg' ? 'By weight (price per kg)' : 'Per piece'],
    it.name_ta ? ['Tamil name', `<span class="ta">${esc(it.name_ta)}</span>`] : null,
    it.mrp && Number(it.mrp) > Number(it.price) ? ['MRP', `${rs(paise(it.mrp))} (incl. of all taxes)`] : null,
    sv ? ['You save', `${rs(sv.off)} (${sv.pct}%)`] : null,
    it.offer_to ? ['Offer price till', fmtDate(it.offer_to)] : null,
    ['Sold by', esc(s.name)],
  ].filter(Boolean);
  const low = lowLeft(it);
  const ns = nextSlot();
  const W = it.unit === 'kg' ? [0.25, 0.5, 1, 2].filter((w) => w <= Number(it.available)) : [];
  view().innerHTML = `<div class="det">
    <div class="det-nav"><button class="ab-back" data-back aria-label="Back">${ico('left')}</button><span class="sp"></span>
      <a class="ab-btn" href="#search" aria-label="Search">${ico('search')}</a>
      <button class="ab-btn ab-fav ${S.fav.has(it.id) ? 'on' : ''}" data-fav="${it.id}" aria-label="Wishlist">${ico('heart')}</button>
      <button class="ab-btn" id="shareB" aria-label="Share">${ico('share')}</button></div>
    <div class="det-cols"><div class="det-img">${pic(it)}${sv ? `<span class="det-badge">${sv.pct}% OFF</span>` : ''}</div>
    <div class="det-sheet">
      <h1 class="det-name">${esc(nice(it.name))}</h1>
      <div class="det-u">${it.unit === 'kg' ? 'Price per kg · loose, weighed when packed' : '1 pc'}</div>
      <div class="det-pr"><b>${rs(paise(it.price))}${it.unit === 'kg' ? '<small>/kg</small>' : ''}</b>${sv ? `<s>MRP ${rs(paise(sv.was))}</s><span class="det-pct">${rs(sv.off)} OFF</span>` : ''}</div>
      <div class="det-tax">Inclusive of all taxes</div>
      ${low || !it.in_stock ? `<div class="det-stock ${it.in_stock ? 'lowt' : 'bad'}">${it.in_stock ? esc(low) : 'Sold out right now'}</div>` : ''}
      ${W.length > 1 ? `<h3 class="det-h">Choose the weight</h3><div class="wchips" role="group" aria-label="Choose the weight">${W.map((w) => `<button type="button" data-w="${w}" class="${q === w ? 'on' : ''}" aria-pressed="${q === w}">
        <b>${fmtQ(w, it)}</b><span>${rs(lineP(it, w))}</span></button>`).join('')}</div>` : ''}
      <div class="det-bar" id="detBar" data-pid="${it.id}"></div>
      <button type="button" class="det-dl" data-loc><span class="dd-i">${ico(S.mode === 'delivery' ? 'bolt' : 'store')}</span>
        <span class="dd-t"><b>${S.mode === 'delivery' ? 'Delivery' : 'Takeaway'} ${ns ? `${esc(ns.day.toLowerCase())}, ${esc(ns.time)}` : 'when the shop opens'}</b>
        <small>${S.mode === 'delivery' ? 'By a Rapido rider · the fee estimate is in the cart' : `Collect at the counter${s.address ? ` · ${esc(s.address)}` : ''}`}</small></span>${ico('right')}</button>
      <div class="det-perks">${it.unit === 'kg' ? `<span>${ico('check')}<b>Exact weight</b><small>Billed at the weight packed</small></span>` : `<span>${ico('check')}<b>Fresh stock</b><small>From the shop's shelves</small></span>`}
        <span>${ico('undo')}<b>Not available?</b><small>Never charged</small></span><span>${ico('qr')}<b>Pay by UPI</b><small>GPay, PhonePe, Paytm</small></span></div>
      <details class="det-more" open><summary>Product details ${ico('down')}</summary>
        <p class="det-desc">${esc(detailText(it))}</p>
        <dl class="det-attr">${attrs.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></details>
      <section class="zsec det-rail" hidden>${secH('Similar products', sec ? `#sec=${sec.key}` : it.cat_id ? `#cat=${it.cat_id}` : '')}<div class="rail" id="similar"></div></section>
      <section class="zsec det-rail" hidden>${secH('Popular in the shop', '#trending')}<div class="rail" id="also"></div></section>
    </div></div></div>`;
  drawBars();
  // a weight chip chooses how much to add; in the cart it changes the cart at once
  $$('[data-w]').forEach((b) => b.addEventListener('click', () => {
    q = Number(b.dataset.w);
    if (S.cart[it.id]) setQty(it, q); else S.detBar();
  }));
  S.detBar = () => {
    const bar = $('#detBar');
    if (!bar) return;
    const inCart = S.cart[it.id] || 0;
    if (inCart) q = inCart;
    $$('[data-w]').forEach((b) => { const on = Number(b.dataset.w) === q; b.classList.toggle('on', on); b.setAttribute('aria-pressed', String(on)); });
    if (!it.in_stock) { bar.innerHTML = '<button class="btn-g wide" disabled>Sold out right now</button>'; return; }
    bar.innerHTML = `<div class="db-p"><b>${rs(lineP(it, q))}</b>${sv ? `<s>${rs(Math.round(paise(sv.was) * q))}</s>` : ''}
        <small>${esc(fmtQ(q, it))}${it.unit === 'kg' ? '' : ` × ${rs(paise(it.price))}`}${sv ? ` · ${sv.pct}% OFF` : ''}</small></div>
      ${inCart ? `<div class="act q">${actHtml(it)}</div><a class="btn-g db-go" href="#cart">View Cart ${ico('right')}</a>`
    : `<button class="btn-g db-go" id="addB" type="button">Add to Cart</button>`}`;
    if ($('#addB')) $('#addB').addEventListener('click', () => { setQty(it, q); toast('Added to the cart'); });
  };
  S.detBar();
  $('#shareB').addEventListener('click', async () => {
    const url = `${location.origin}/#p=${it.id}`;
    try {
      if (navigator.share) await navigator.share({ title: nice(it.name), text: `${nice(it.name)}: ${rs(paise(it.price))}${it.unit === 'kg' ? '/kg' : ''} at ${s.name}`, url });
      else { await navigator.clipboard.writeText(url); toast('Link copied'); }
    } catch (_) { /* closed */ }
  });
  const rail = async (sel, params) => {
    try {
      const { items } = await get(`/items?${new URLSearchParams({ sort: 'popular', limit: 10, exclude: it.id, ...params })}`);
      const el = tok === S.tok && $(sel);
      if (!el || !items.length) return;
      el.innerHTML = remember(items).map((x) => card(x, 'sm')).join('');
      el.closest('section').hidden = false;
    } catch (_) { /* the row stays hidden */ }
  };
  await rail('#similar', it.sec ? { sec: it.sec } : { cat: it.cat_id || '' });
  rail('#also', { instock: '1' });
}

// ------------------------------------------------------------------ addresses (used by the cart and the profile)
const addrLine = (a) => [a.address, a.landmark && `Landmark: ${a.landmark}`, a.pincode].filter(Boolean).join(', ');
const addrIcon = (l) => (l === 'Work' ? 'briefcase' : l === 'Other' ? 'pin' : 'home');
async function loadAddresses(force = false) {
  if (!S.me) { S.addresses = []; return []; }
  if (!S.addresses || force) S.addresses = (await get('/account/addresses')).addresses;
  return S.addresses;
}
// Set the delivery pin: search an address, use the phone's location, or drag the map so the pin is on the house.
// Map © OpenStreetMap contributors (tiles from tile.openstreetmap.org, light use, with credit).
const SHOP_PIN = { lat: 13.0167807, lng: 80.1763917 };
function pinSheet(start, onPick, title = 'Set the delivery pin') {
  const st = { lat: Number(start && start.lat) || SHOP_PIN.lat, lng: Number(start && start.lng) || SHOP_PIN.lng, z: start && start.lat ? 17 : 13 };
  const c = sheet(`<h2>${esc(title)}</h2>
    <form class="pin-s" id="pinS"><input name="q" placeholder="Search street, area or landmark" autocomplete="off"><button class="btn-o sm">${ico('search')}</button></form>
    <div id="pinR" class="pin-r"></div>
    <div class="pin-map" id="pinMap" aria-label="Map: drag so the pin is on the house"><div class="pin-tiles"></div><span class="pin-mk">${ico('pin')}</span>
      <div class="pin-z"><button type="button" data-z="1" aria-label="Zoom in">+</button><button type="button" data-z="-1" aria-label="Zoom out">−</button></div>
      <small class="pin-c">© OpenStreetMap contributors</small></div>
    <p class="small mut" style="margin:8px 0">Drag the map so the pin is on your house or gate.</p>
    ${locBtn('locP')}<div class="perr"></div>
    <button type="button" class="btn-g wide" id="pinOk" style="margin-top:12px">Use this pin</button>`);
  const box = $('#pinMap', c); const layer = $('.pin-tiles', box);
  const W = () => 256 * 2 ** st.z;
  const proj = () => ({ x: ((st.lng + 180) / 360) * W(), y: ((1 - Math.log(Math.tan((st.lat * Math.PI) / 180) + 1 / Math.cos((st.lat * Math.PI) / 180)) / Math.PI) / 2) * W() });
  const unproj = (x, y) => { st.lng = (x / W()) * 360 - 180; const n = Math.PI - (2 * Math.PI * y) / W(); st.lat = (180 / Math.PI) * Math.atan(Math.sinh(n)); };
  const draw = () => {
    const w = box.clientWidth; const h = box.clientHeight; const p = proj(); const n = 2 ** st.z;
    const x0 = Math.floor((p.x - w / 2) / 256); const x1 = Math.floor((p.x + w / 2) / 256);
    const y0 = Math.floor((p.y - h / 2) / 256); const y1 = Math.floor((p.y + h / 2) / 256);
    let html = '';
    for (let x = x0; x <= x1; x += 1) for (let y = y0; y <= y1; y += 1) {
      if (y < 0 || y >= n) continue;
      html += `<img alt="" draggable="false" src="https://tile.openstreetmap.org/${st.z}/${((x % n) + n) % n}/${y}.png" style="left:${Math.round(x * 256 - p.x + w / 2)}px;top:${Math.round(y * 256 - p.y + h / 2)}px">`;
    }
    layer.innerHTML = html;
  };
  let drag = null; let raf = 0;
  box.addEventListener('pointerdown', (e) => { if (e.target.closest('button')) return; drag = { x: e.clientX, y: e.clientY, p: proj() }; box.setPointerCapture(e.pointerId); });
  box.addEventListener('pointermove', (e) => {
    if (!drag) return;
    unproj(drag.p.x - (e.clientX - drag.x), drag.p.y - (e.clientY - drag.y));
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); });
  });
  box.addEventListener('pointerup', () => { drag = null; });
  $$('[data-z]', box).forEach((b) => b.addEventListener('click', () => { st.z = Math.min(19, Math.max(11, st.z + Number(b.dataset.z))); draw(); }));
  $('#pinS', c).addEventListener('submit', async (e) => {
    e.preventDefault();
    const q = e.target.q.value.trim();
    if (q.length < 3) return;
    $('#pinR', c).innerHTML = '<p class="small mut">Searching…</p>';
    try {
      const { places } = await get(`/geo/search?q=${encodeURIComponent(q)}`);
      $('#pinR', c).innerHTML = places.length ? places.map((x, i) => `<button type="button" class="pin-hit" data-i="${i}">${ico('pin')}${esc(x.name)}</button>`).join('')
        : '<p class="small mut">Not found. Try the area name, or drag the map.</p>';
      $$('.pin-hit', c).forEach((b) => b.addEventListener('click', () => { const x = places[Number(b.dataset.i)]; st.lat = x.lat; st.lng = x.lng; st.z = 17; $('#pinR', c).innerHTML = ''; draw(); }));
    } catch (ex) { $('#pinR', c).innerHTML = `<p class="small bad">${esc(ex.message)}</p>`; }
  });
  $('#locP', c).addEventListener('click', async (e) => {
    try {
      if (!navigator.geolocation) throw new Error('This phone or browser cannot share its location.');
      const b = e.currentTarget; const old = b.innerHTML; b.disabled = true; b.innerHTML = `${ico('locate')}Finding your location…`;
      const pos = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }))
        .finally(() => { b.disabled = false; b.innerHTML = old; });
      st.lat = pos.coords.latitude; st.lng = pos.coords.longitude; st.z = 18; draw();
    } catch (ex) { $('.perr', c).innerHTML = `<div class="err">${esc(ex.code === 1 ? 'Location is blocked. Allow location for this site, or search the address.' : ex.message || 'Could not find your location.')}</div>`; }
  });
  $('#pinOk', c).addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true; b.textContent = 'Saving the pin…';
    const pick = { lat: Math.round(st.lat * 1e6) / 1e6, lng: Math.round(st.lng * 1e6) / 1e6, pincode: '', address: '' };
    try { const g = await get(`/geo?lat=${pick.lat}&lng=${pick.lng}`); pick.pincode = g.pincode || ''; pick.address = g.address || ''; } catch (_) { /* the pin alone is enough */ }
    onPick(pick);
  });
  requestAnimationFrame(draw);
}

// "Use my current location": the phone's GPS point, then the street address for it (looked up by the shop's server).
// The map link stays with the address so the delivery person finds the house even when the street name is missing.
async function locateMe(btn) {
  if (!navigator.geolocation) throw new Error('This phone or browser cannot share its location. Please type the address.');
  const old = btn.innerHTML;
  btn.disabled = true; btn.innerHTML = `${ico('locate')}Finding your location…`;
  try {
    const pos = await new Promise((ok, no) => navigator.geolocation.getCurrentPosition(ok, no, { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }))
      .catch((e) => { throw new Error(e && e.code === 1 ? 'Location is blocked. Allow location for this site in the browser settings, or type the address.' : 'Could not find your location. Please type the address.'); });
    return await get(`/geo?lat=${pos.coords.latitude}&lng=${pos.coords.longitude}`);
  } finally { btn.disabled = false; btn.innerHTML = old; }
}
const noPin = (t) => String(t || '').replace(/\s*Map: \S+$/, '').trim();
const withPin = (text, g) => `${noPin(text)} Map: ${g.map}`.trim();
const locBtn = (id) => `<button type="button" class="btn-o sm loc-btn" id="${id}">${ico('locate')}Use my current location</button>`;

function addressSheet(a = {}, onSaved = () => {}) {
  const c = sheet(`<h2>${a.id ? 'Edit address' : 'Add a new address'}</h2><form>
    <div class="seg3">${['Home', 'Work', 'Other'].map((l) => `<label class="${(a.label || 'Home') === l ? 'on' : ''}"><input type="radio" name="label" value="${l}" ${(a.label || 'Home') === l ? 'checked' : ''}>${ico(addrIcon(l))}${l}</label>`).join('')}</div>
    <div class="field"><label>House / flat number, street and area</label><textarea name="address" rows="3" required>${esc(a.address || '')}</textarea>${locBtn('locA')}</div>
    <input type="hidden" name="lat" value="${a.lat ?? ''}"><input type="hidden" name="lng" value="${a.lng ?? ''}">
    <div class="row-line pin-row">${ico('pin')}<span class="rl-t"><b id="pinTxt">${a.lat !== null && a.lat !== undefined && a.lat !== '' ? 'Map pin set' : 'No map pin yet'}</b>
      <small>Needed for home delivery: the Rapido rider goes to this pin.</small></span>
      <button type="button" class="link" id="pinA">${a.lat !== null && a.lat !== undefined && a.lat !== '' ? 'Move pin' : 'Set pin'}</button></div>
    <div class="field"><label>Landmark (optional)</label><input name="landmark" value="${esc(a.landmark || '')}" placeholder="Near the temple, opposite the school…"></div>
    <div class="field"><label>PIN code (optional)</label><input name="pincode" inputmode="numeric" maxlength="6" value="${esc(a.pincode || '')}"></div>
    <div class="grid2f"><div class="field"><label>Receiver's name (if someone else)</label><input name="recipient" value="${esc(a.recipient || '')}" maxlength="80"></div>
      <div class="field"><label>Receiver's mobile</label><input name="recipient_phone" inputmode="tel" value="${esc(a.recipient_phone || '')}" maxlength="13"></div></div>
    <label class="show"><input type="checkbox" name="make_default" ${a.is_default || !(S.addresses || []).length ? 'checked' : ''}> Use as my default address</label>
    <div class="perr"></div><button class="btn-g wide" style="margin-top:12px">Save address</button></form>`);
  $$('.seg3 input', c).forEach((r) => r.addEventListener('change', () => $$('.seg3 label', c).forEach((l) => l.classList.toggle('on', $('input', l).checked))));
  const form = $('form', c);
  const setPin = (g) => { form.lat.value = g.lat; form.lng.value = g.lng; $('#pinTxt', c).textContent = 'Map pin set'; $('#pinA', c).textContent = 'Move pin'; };
  $('#pinA', c).addEventListener('click', () => {
    const now = { id: a.id, label: form.label.value, address: form.address.value, landmark: form.landmark.value, pincode: form.pincode.value, recipient: form.recipient.value,
      recipient_phone: form.recipient_phone.value, is_default: form.make_default.checked, lat: form.lat.value, lng: form.lng.value };
    pinSheet(now.lat ? now : null, (g) => addressSheet({ ...now, lat: g.lat, lng: g.lng, pincode: now.pincode || g.pincode,
      address: now.address || (g.address ? `House no. , ${g.address}` : '') }, onSaved));
  });
  $('#locA', c).addEventListener('click', async (e) => {
    const f = $('form', c);
    try {
      const g = await locateMe(e.currentTarget);
      setPin(g);
      f.address.value = withPin(noPin(f.address.value) || (g.address ? `House no. , ${g.address}` : ''), g).slice(0, 250);
      if (g.pincode && !f.pincode.value) f.pincode.value = g.pincode;
      toast('Location added. Please add your house or flat number.');
      f.address.focus();
    } catch (ex) { $('.perr', c).innerHTML = `<div class="err">${esc(ex.message)}</div>`; }
  });
  $('form', c).addEventListener('submit', async (e) => {
    e.preventDefault();
    const f = e.target;
    try {
      if (!f.lat.value) throw new Error('Set the map pin for this address (Set pin), so the Rapido rider finds the house.');
      const r = await post('/account/addresses', { id: a.id, label: f.label.value, address: f.address.value, landmark: f.landmark.value, pincode: f.pincode.value, make_default: f.make_default.checked,
        lat: f.lat.value, lng: f.lng.value, recipient: f.recipient.value, recipient_phone: f.recipient_phone.value });
      S.addresses = r.addresses;
      const acct = await get('/account'); S.me = acct.me;
      closeSheet(); toast('Address saved'); onSaved(r.id);
    } catch (ex) { $('.perr', c).innerHTML = `<div class="err">${esc(ex.message)}</div>`; }
  });
}

// ------------------------------------------------------------------ cart and checkout
// Prices and availability of the basket always come from the shop. Products that sold out meanwhile leave the basket.
async function refreshCart() {
  const ids = Object.keys(S.cart);
  if (!ids.length) return [];
  let gone = [];
  try {
    const { items } = await get(`/items?ids=${ids.join(',')}`);
    for (const id of ids) S.items.delete(Number(id));
    remember(items);
    gone = ids.filter((id) => !S.items.has(Number(id)));
    for (const id of gone) delete S.cart[id];
    for (const it of items) if (S.cart[it.id] > Number(it.available)) S.cart[it.id] = Number(it.available);
    saveCart();
    if (gone.length) toast(`${gone.length} item${gone.length === 1 ? ' is' : 's are'} sold out and left your cart`);
  } catch (_) { /* shown later */ }
  return gone;
}
const SUBS = { call: 'Call me', replace: 'Replace with similar', remove: 'Remove it' };
const DROPS = ['Call when you arrive', 'Leave at the gate', 'Leave with security', 'Do not ring the bell'];
const DROP_ICO = { 'Call when you arrive': 'phone', 'Leave at the gate': 'home', 'Leave with security': 'user', 'Do not ring the bell': 'bell' };
function timeSheet() {
  const days = S.info.slots || [];
  if (!days.length) return;
  let di = Math.max(0, days.findIndex((d) => d.slots.some((x) => x.v === S.slot)));
  const draw = () => {
    const c = sheet(`<div class="sh-hd"><h2>Schedule your ${S.mode === 'delivery' ? 'delivery' : 'pickup'}</h2><button type="button" class="sh-x" data-close aria-label="Close">${ico('x')}</button></div>
      <div class="days">${days.map((d, i) => `<button type="button" data-day="${i}" class="${i === di ? 'on' : ''}">${esc(dayName(d))}</button>`).join('')}</div>
      <div class="slots">${days[di].slots.map((x) => `<button type="button" data-slot="${x.v}" class="${x.v === S.slot ? 'on' : ''}">${ico('clock')}${esc(x.l)}</button>`).join('')}</div>`);
    $$('[data-day]', c).forEach((b) => b.addEventListener('click', () => { di = Number(b.dataset.day); draw(); }));
    $$('[data-slot]', c).forEach((b) => b.addEventListener('click', () => { S.slot = b.dataset.slot; closeSheet(); cartView(); }));
  };
  draw();
}
const hasPin = (a) => !!a && a.lat !== null && a.lat !== undefined && a.lat !== '';
// The cart (Zepto): where it goes and when, the savings, the items with − 1 + steppers, products to add before checkout, what to do
// if an item is out, notes for the rider, the bill summary with the Rapido fee paid to the rider, payment, and Place Order at the bottom.
async function cartView() {
  S.page = 'cart';
  if (!S.cartChecked || Date.now() - S.cartChecked > 15000) { S.cartChecked = Date.now(); await refreshCart(); if (S.page !== 'cart') return; }
  const s = S.info.shop;
  const lines = Object.entries(S.cart).map(([id, q]) => [S.items.get(Number(id)), q]).filter(([it]) => it);
  if (!lines.length) {
    view().innerHTML = `${appbar('Cart')}<div class="page">${emptyState('shopping-cart', 'Your cart is empty', 'Add fruits, vegetables and daily needs.', '<a class="btn-g" href="#">Start shopping</a>')}</div>`;
    drawBars();
    return;
  }
  if (S.me && S.addresses === null) { try { await loadAddresses(); } catch (_) { S.addresses = []; } if (S.page !== 'cart') return; }
  const addrs = S.addresses || [];
  if (!addrs.some((a) => a.id === S.addrId)) S.addrId = (addrs.find((a) => a.is_default) || addrs[0] || {}).id || 0;
  const sel = addrs.find((a) => a.id === S.addrId);
  const c = cartSums();
  const t = S.mode === 'delivery';
  // home delivery: the delivery pin, the estimated Rapido fee for it, and payment online by UPI only (no cash on delivery)
  const rp = t && !!S.me;
  const pin = !rp ? null : sel ? (hasPin(sel) ? sel : null) : S.pin || null;
  const est = pin ? rapidoEst(pin) : null;
  if (t && S.pay !== 'upi') { S.pay = 'upi'; LS.set('mpc_pay', 'upi'); }
  const minOrder = paise(s.online_min_order);
  const days = S.info.slots || [];
  const all = days.flatMap((d) => d.slots.map((x) => x.v));
  if (!all.includes(S.slot)) S.slot = all[0] || '';          // the earliest time is chosen; the customer can change it
  const per = Number(s.loyalty_points_per_100) || 0;
  const earn = s.loyalty_enabled === '1' ? Math.floor(Math.floor(c.total / 10000) * per) : 0;
  const short = t && c.total < minOrder ? minOrder - c.total : 0;   // below the delivery minimum
  const placeLabel = !S.me ? 'Log in to order' : short ? `Add ${rs(short)} more for delivery` : 'Place Order';
  const closed = s.online_enabled !== '1' || (!!S.me && !!short) || !S.slot || (rp && !pin);
  const heavy = est && basketKg() > est.maxKg;
  const qkLine = !rp ? '' : !pin ? `<div class="qk-note">${ico('pin')}<span>Set the delivery pin on the map, so the Rapido rider finds your house.</span>
      <button type="button" class="btn-o sm" id="setPin">Set pin</button></div>`
    : `<div class="qk-note ok">${ico('scooter')}<span><b>Delivery by Rapido</b> · about ${est ? est.km : '?'} km<br>
        Estimated Rapido fee <b>${est ? rs(est.fee * 100) : '–'}</b>: pay it to the Rapido rider on delivery. It may vary a little.
        ${heavy ? `<br><b class="bad">Your cart may be over ${est.maxKg} kg: the shop will call you about delivery.</b>` : `<br><small>For orders up to ${est ? est.maxKg : 20} kg.</small>`}</span></div>`;
  const both = s.online_delivery === '1' && s.online_pickup === '1';
  const where = t
    ? (!S.me ? '<p class="small mut" style="margin:0 0 8px">Log in to choose your delivery address.</p>'
      : sel ? `<div class="row-line">${ico(addrIcon(sel.label))}<span class="rl-t"><b>${esc(sel.label)}</b><small>${esc(addrLine(sel))}</small></span>
          <button type="button" class="link" data-loc>Change</button></div>`
        : `<div class="field"><label for="addrText">Delivery address with landmark <span class="req">(required)</span></label><textarea id="addrText" rows="3" required
            placeholder="House / flat no., street, area, landmark">${esc(S.typedAddr ?? S.me.address ?? '')}</textarea>${locBtn('locC')}</div>`)
    : `<div class="row-line">${ico('store')}<span class="rl-t"><b>Collect at the counter</b><small>${esc(s.address || s.name)}</small></span></div>`;
  const total = `<span class="cbp-t"><b>${rs(c.total)}</b><small>${t ? 'TOTAL + RIDER FEE' : 'TOTAL'}</small></span>`;
  view().innerHTML = `${appbar('Cart', `<button class="ab-btn" id="clearB" aria-label="Empty the cart">${ico('trash')}</button>`,
      `<button type="button" class="ab-loc" data-loc>${cartWhere(t)}${ico('down')}</button>`)}${closedNote()}
    <div class="page cart-pg"><div class="cart-cols"><div class="main-col">
    ${both ? `<div class="seg2" role="group" aria-label="Delivery or takeaway">
      <button type="button" data-mode="delivery" class="${t ? 'on' : ''}" aria-pressed="${t}">${ico('scooter')}Home delivery</button>
      <button type="button" data-mode="pickup" class="${t ? '' : 'on'}" aria-pressed="${!t}">${ico('bag')}Takeaway</button></div>` : ''}
    ${c.saved > 0 ? `<div class="yay"><span class="yay-i">${ico('percent')}</span><span>Yay! You saved <b>${rs(c.saved)}</b> on this order</span></div>` : ''}
    ${short ? `<div class="min-bar"><div>${ico('scooter')}<span>Add <b>${rs(short)}</b> more to unlock home delivery</span></div>
      <i><u style="width:${Math.min(100, Math.round(c.total * 100 / minOrder))}%"></u></i></div>` : ''}
    <div class="box ship">
      <div class="ship-h"><span class="sh-i">${ico(t ? 'bolt' : 'store')}</span><span class="sh-t"><b>${S.slot ? `${t ? 'Delivery' : 'Takeaway'} ${esc(slotText(S.slot))}` : 'No time slots open now'}</b>
        <small>Shipment of ${c.n} item${c.n === 1 ? '' : 's'}</small></span>${days.length ? `<button type="button" class="ship-sch" id="chTime">${ico('calendar')}Schedule</button>` : ''}</div>
      ${lines.map(([it, q]) => {
    const sv = saving(it);
    return `<div class="cl" data-pid="${it.id}"><a class="ce" href="#p=${it.id}">${pic(it)}</a>
        <div class="cm"><a href="#p=${it.id}"><b>${esc(nice(it.name))}</b></a><span>${it.unit === 'kg' ? `${rs(paise(it.price))}/kg · weighed when packed` : `${rs(paise(it.price))} each`}</span></div>
        <div class="cr"><div class="act q">${actHtml(it)}</div><span class="lt">${sv ? `<s>${rs(Math.round(paise(sv.was) * q))}</s>` : ''}<b>${rs(lineP(it, q))}</b></span></div></div>`;
  }).join('')}
      <a class="add-more" href="#">${ico('plus')}<span><b>Missed something?</b> Add more items</span>${ico('right')}</a></div>
    <section class="zsec cart-recs" id="recs" hidden><h2 class="zh2">Before you checkout</h2><div class="rail"></div></section>
    <div class="box"><h3>${t ? 'Delivery address' : 'Takeaway'}</h3>${where}${qkLine}</div>
    <div class="box"><h3>If an item is not available</h3>
      <div class="pref" role="radiogroup" aria-label="If an item is not available">${Object.entries(SUBS).map(([k, l]) => `<label class="${S.sub === k ? 'on' : ''}">
        <input type="radio" name="sub" value="${k}" ${S.sub === k ? 'checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <p class="small mut" style="margin:10px 0 0">The shop does this while packing. You never pay for an item you did not get.</p></div>
    ${t ? `<div class="box"><h3>Delivery instructions</h3><div class="drop">${DROPS.map((d) => `<button type="button" data-drop="${esc(d)}"
      class="${S.drop.includes(d) ? 'on' : ''}" aria-pressed="${S.drop.includes(d)}">${ico(DROP_ICO[d] || 'check')}<span>${esc(d)}</span></button>`).join('')}</div></div>` : ''}
    <div class="box"><div class="field" style="margin:0"><label for="noteF">Note for the shop (optional)</label>
      <input id="noteF" placeholder="e.g. ripe bananas, small tomatoes" value="${esc(S.note)}" maxlength="300"></div>
      <input id="hpF" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true"><div id="oerr"></div></div>
    </div><div class="side">
    <div class="box bill"><h3>Bill Summary</h3>
      <div class="bill-row"><span>Item total</span><span>${c.saved > 0 ? `<s>${rs(c.total + c.saved)}</s> ` : ''}${rs(c.total)}</span></div>
      ${t ? `<div class="bill-row"><span>Rapido delivery fee<small>Paid to the rider on delivery</small></span><span>${est ? `about ${rs(est.fee * 100)}` : '–'}</span></div>` : ''}
      <div class="bill-row total"><span>To Pay</span><span>${rs(c.total)}</span></div>
      ${c.saved > 0 ? `<div class="save-box">${ico('percent')}<span><b>${rs(c.saved)}</b> total savings on this order</span></div>` : ''}
      ${earn > 0 ? `<p class="small okc" style="margin:10px 0 0">You earn about ${earn} loyalty point${earn === 1 ? '' : 's'}${S.me && Number(S.me.points) ? ` (you have ${Number(S.me.points)})` : ''}.</p>` : ''}
      ${short && S.me ? `<div class="err">Minimum order for delivery is ${rs(minOrder)}. Add ${rs(short)} more, or choose takeaway.</div>` : ''}
      <p class="small mut" style="margin:10px 0 0">Weighed items are billed at the exact weight. The shop confirms on WhatsApp.</p>
      <div class="place pc-only"><button class="btn-g wide cb-place" data-confirm ${closed ? 'disabled' : ''}>${S.me && !short ? total : ''}<span class="cbp-l">${placeLabel}${ico('right')}</span></button></div></div>
    <div class="box" id="payBox"><h3>Payment</h3>
      <div class="paych" role="radiogroup" aria-label="Payment">
      ${t ? '' : `<label class="pch pch-cash ${S.pay === 'cash' ? 'on' : ''}"><input type="radio" name="pay" value="cash" ${S.pay === 'cash' ? 'checked' : ''}><span class="pci">${ico('cash')}</span>
        <b>Pay at pickup</b><span>Cash or UPI when you collect it</span><i class="pck">${ico('check')}</i></label>`}
      <label class="pch pch-upi ${S.pay === 'upi' ? 'on' : ''}"><input type="radio" name="pay" value="upi" ${S.pay === 'upi' ? 'checked' : ''}><span class="pci">${ico('qr')}</span>
        <b>Pay online by UPI</b><span>GPay, PhonePe, Paytm${s.upi_id ? ` · ${esc(s.upi_id)}` : ''}${t ? '<br>Home delivery is paid online: no cash on delivery' : ''}</span><i class="pck">${ico('check')}</i></label></div>
      <div class="upi-pre" id="upiPre" ${S.pay === 'upi' ? '' : 'hidden'}>
        ${S.info.upi_qr ? `<img class="qr" src="${esc(S.info.upi_qr)}" alt="The shop's UPI QR code" loading="lazy">` : ''}
        <div>${s.upi_id ? `<div class="upi-id">UPI ID: <b>${esc(s.upi_id)}</b> <button class="link" id="copyUpi2" type="button">${ico('copy')}Copy</button></div>` : ''}
        <p class="small mut" style="margin:6px 0 0">Place the order first. The next page has a <b>Pay in a UPI app</b> button with the exact amount filled in,
        or scan this QR in any UPI app. Then type the UPI reference number there.</p></div></div></div>
    <div class="box policy"><h3>Cancellation policy</h3><p class="small mut">You can cancel your order until the shop bills it. After that, please call the shop.
      Items that are not available are never charged.</p></div>
    ${S.me ? '' : `<div class="box"><h3>Log in to place your order</h3><p class="small mut" style="margin-top:-6px">Your mobile number is your login. New here? Sign up in a minute.</p>
      <div style="display:flex;gap:10px"><a class="btn-g" href="#login" data-after="#cart">Log in</a><a class="btn-o" href="#signup" data-after="#cart" style="flex:1">Sign up</a></div></div>`}
    </div></div></div>
    <div class="cart-bar">${S.me ? `<button type="button" class="cbp" id="payPick"><small>PAY USING ${ico('up')}</small><b>${S.pay === 'upi' ? 'UPI' : 'At pickup'}</b></button>` : ''}
      <button class="btn-g cb-place" data-confirm ${closed ? 'disabled' : ''}>${S.me && !short ? total : ''}<span class="cbp-l">${placeLabel}${ico('right')}</span></button></div>`;
  $$('[data-mode]').forEach((b) => b.addEventListener('click', () => setMode(b.dataset.mode)));
  if ($('#chTime')) $('#chTime').addEventListener('click', timeSheet);
  if ($('#addrText')) $('#addrText').addEventListener('input', (e) => { S.typedAddr = e.target.value; });
  if ($('#setPin')) $('#setPin').addEventListener('click', () => {
    if (sel) addressSheet(sel, () => cartView());
    else pinSheet(S.pin, (g) => { S.pin = g; if (!(S.typedAddr || '').trim() && g.address) S.typedAddr = `House no. , ${g.address}${g.pincode ? ` - ${g.pincode}` : ''}`; closeSheet(); cartView(); });
  });
  if ($('#locC')) $('#locC').addEventListener('click', async (e) => {
    const ta = $('#addrText');
    try {
      const g = await locateMe(e.currentTarget);
      ta.value = withPin(noPin(ta.value) || [g.address ? `House no. , ${g.address}` : '', g.pincode].filter(Boolean).join(' - '), g).slice(0, 250);
      S.typedAddr = ta.value;
      S.pin = { lat: g.lat, lng: g.lng, pincode: g.pincode || '' };
      toast('Location added. Please add your house or flat number.');
      cartView();
    } catch (ex) { if ($('#oerr')) $('#oerr').innerHTML = `<div class="err">${esc(ex.message)}</div>`; else toast(ex.message); }
  });
  $$('[name=sub]').forEach((r) => r.addEventListener('change', () => { S.sub = r.value; LS.set('mpc_sub', S.sub); $$('.pref label').forEach((l) => l.classList.toggle('on', $('input', l).checked)); }));
  $$('[data-drop]').forEach((b) => b.addEventListener('click', () => {
    const d = b.dataset.drop;
    S.drop = S.drop.includes(d) ? S.drop.filter((x) => x !== d) : [...S.drop, d];
    LS.set('mpc_drop', S.drop);
    b.classList.toggle('on'); b.setAttribute('aria-pressed', String(S.drop.includes(d)));
  }));
  $('#noteF').addEventListener('input', (e) => { S.note = e.target.value; });
  $$('[name=pay]').forEach((r) => r.addEventListener('change', () => {
    S.pay = r.value; LS.set('mpc_pay', S.pay); $$('label.pch').forEach((l) => l.classList.toggle('on', $('input', l).checked));
    if ($('#upiPre')) $('#upiPre').hidden = S.pay !== 'upi';
    if ($('#payPick')) $('b', $('#payPick')).textContent = S.pay === 'upi' ? 'UPI' : 'At pickup';
  }));
  if ($('#payPick')) $('#payPick').addEventListener('click', () => $('#payBox').scrollIntoView({ behavior: 'smooth', block: 'center' }));
  if ($('#copyUpi2')) $('#copyUpi2').addEventListener('click', async () => { try { await navigator.clipboard.writeText(s.upi_id); toast('UPI ID copied'); } catch (_) { /* ignore */ } });
  $$('[data-confirm]').forEach((b) => b.addEventListener('click', confirmOrder));
  $('#clearB').addEventListener('click', () => { if (confirm('Remove everything from the cart?')) { S.cart = {}; saveCart(); cartView(); } });
  drawBars();
  cartRecs();
}
// "Before you checkout": popular products that are not in the cart yet
async function cartRecs() {
  try {
    if (!S.recs || Date.now() - S.recs.at > 120000) S.recs = { at: Date.now(), items: (await get('/items?sort=popular&limit=16&instock=1')).items };
    const el = S.page === 'cart' && $('#recs');
    if (!el) return;
    const list = remember(S.recs.items).filter((x) => !S.cart[x.id]).slice(0, 10);
    if (!list.length) return;
    $('.rail', el).innerHTML = list.map((x) => card(x, 'sm')).join('');
    el.hidden = false;
  } catch (_) { /* the row stays hidden */ }
}

// what is still missing before the order can go (shown in the cart, above the note)
function orderProblem(typed) {
  if (!S.slot) return `No ${S.mode === 'delivery' ? 'delivery' : 'pickup'} times are open now. Please try again later.`;
  if (S.mode === 'delivery' && !S.addrId) {
    if (typed.length < 10) return 'Please enter the full delivery address with a landmark.';
    if (!S.pin) return 'Set the delivery pin on the map, so the Rapido rider finds your house.';
  }
  return '';
}
function orderFail(m) {
  closeSheet();
  const err = $('#oerr');
  if (err) { err.innerHTML = `<div class="err">${esc(m)}</div>`; err.scrollIntoView({ behavior: 'smooth', block: 'center' }); } else toast(m);
}
const typedAddr = () => ($('#addrText') ? $('#addrText').value.replace(/\s+/g, ' ').trim() : '');
// Place Order: one last look (where, when, payment, total), then Place Order Now
function confirmOrder() {
  if (!S.me) { S.after = '#cart'; location.hash = '#login'; return; }
  if ($('#oerr')) $('#oerr').innerHTML = '';
  const typed = typedAddr();
  const bad = orderProblem(typed);
  if (bad) { orderFail(bad); return; }
  const s = S.info.shop;
  const c = cartSums();
  const t = S.mode === 'delivery';
  const sel = (S.addresses || []).find((a) => a.id === S.addrId);
  const pin = t ? (sel ? (hasPin(sel) ? sel : null) : S.pin) : null;
  const est = pin ? rapidoEst(pin) : null;
  const cs = sheet(`<div class="sh-hd"><h2>Confirm your order</h2><button type="button" class="sh-x" data-close aria-label="Close">${ico('x')}</button></div>
    <div class="cf">
      <div class="cf-r">${ico(t ? 'pin' : 'store')}<span><small>${t ? 'Delivering to' : 'Takeaway at the counter'}</small><b>${esc(t ? (sel ? `${sel.label} - ${addrLine(sel)}` : noPin(typed)) : (s.address || s.name))}</b></span></div>
      <div class="cf-r">${ico('clock')}<span><small>${t ? 'Delivery time' : 'Pickup time'}</small><b>${esc(slotText(S.slot))}</b></span></div>
      <div class="cf-r">${ico(S.pay === 'upi' ? 'qr' : 'cash')}<span><small>Payment</small><b>${S.pay === 'upi' ? 'Online by UPI: pay on the next page' : 'Pay at pickup: cash or UPI'}</b></span></div>
      <div class="cf-r">${ico('cart')}<span><small>${c.n} item${c.n === 1 ? '' : 's'}${c.saved > 0 ? ` · you save ${rs(c.saved)}` : ''}</small><b>${rs(c.total)}${t && est ? ` + about ${rs(est.fee * 100)} Rapido fee to the rider` : ''}</b></span></div>
    </div>
    <button type="button" class="btn-g wide" data-place>Place Order Now · ${rs(c.total)}</button>
    <p class="small mut cf-n">Weighed items are billed at the exact weight. You can cancel until the shop bills your order.</p>`);
  $('[data-place]', cs).addEventListener('click', placeOrder);
}

async function placeOrder() {
  if (!S.me) { S.after = '#cart'; location.hash = '#login'; return; }
  const typed = typedAddr();
  const bad = orderProblem(typed);
  if (bad) { orderFail(bad); return; }
  const lines = Object.entries(S.cart).map(([id, q]) => ({ id: Number(id), qty: String(q) }));
  const body = { mode: S.mode, slot: S.slot, name: S.me.name, address: typed, address_id: S.mode === 'delivery' ? S.addrId || 0 : 0,
    notes: S.note, pay: S.pay, website: ($('#hpF') || {}).value || '', lines, sub_pref: S.sub, drop_note: S.mode === 'delivery' ? S.drop.join('; ') : '' };
  if (S.mode === 'delivery') {                          // home delivery: online by UPI, and the pin for the Rapido rider
    body.pay = 'upi';
    if (!S.addrId && S.pin) Object.assign(body, { lat: S.pin.lat, lng: S.pin.lng, pincode: S.pin.pincode || '' });
  }
  const btns = $$('[data-place], [data-confirm]');
  btns.forEach((b) => { b.disabled = true; });
  const pb = $('#sheet [data-place]');
  if (pb) pb.textContent = 'Placing your order…';
  try {
    const r = await fetch('/api/shop/order', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const d = await r.json();
    if (r.status === 401) { closeSheet(); S.me = null; S.after = '#cart'; location.hash = '#login'; return; }
    if (r.status === 409) {                         // something sold out a moment ago: show the cart as it is now
      closeSheet();
      toast(d.error);
      S.cartChecked = 0;
      await cartView();
      if ($('#oerr')) $('#oerr').innerHTML = `<div class="err">${esc(d.error)}</div>`;
      return;
    }
    if (!d.ok) throw new Error(d.error);
    if (typed && !body.address_id) {               // the first address typed here is kept for next time
      try { S.addresses = (await post('/account/addresses', { address: typed, make_default: true, ...(S.pin ? { lat: S.pin.lat, lng: S.pin.lng, pincode: S.pin.pincode || '' } : {}) })).addresses; } catch (_) { /* kept on the order anyway */ }
      S.typedAddr = undefined; S.pin = null;
    }
    const mine = LS.get('mpc_orders', []);
    mine.unshift({ n: d.number, t: d.token, at: new Date().toISOString() });
    LS.set('mpc_orders', mine.slice(0, 15));
    S.cart = {}; S.slot = ''; S.note = ''; S.active += 1; saveCart();
    closeSheet();
    location.hash = `#o=${d.token}`;
    loadActive();
  } catch (e) {
    btns.forEach((b) => { b.disabled = false; });
    orderFail(e.message || 'Please try again.');
  }
}

// ------------------------------------------------------------------ your orders and tracking
const OPEN = ['new', 'accepted', 'packing', 'ready', 'out'];
const ORDER_ART = { new: 'package', accepted: 'shopping-bags', packing: 'shopping-bags', ready: 'shopping-bags', out: 'motor-scooter', done: 'party-popper', cancelled: 'package' };
const when = (v) => (v ? new Date(`${String(v).replace(' ', 'T')}+05:30`).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');
const orderTitle = (o) => (o.status === 'done' ? (o.mode === 'delivery' ? 'Order delivered' : 'Order collected') : o.status === 'cancelled' ? 'Order cancelled' : ORDER_STEP[o.status] || 'In progress');
const starsHtml = (n) => `<span class="stars" aria-label="${n} of 5 stars">${[1, 2, 3, 4, 5].map((k) => `<i class="${k <= n ? 'on' : ''}">${ico('star')}</i>`).join('')}</span>`;
// an order in Your Orders (Zepto): what happened and when, the amount, the products, then Rate order | Order again (or Track)
const orderCard = (o) => {
  const open = OPEN.includes(o.status);
  const rated = o.rating !== null && o.rating !== undefined;
  const left = open ? `<a class="oc-b" href="#o=${o.token}">${ico('scooter')}Track order</a>`
    : o.status === 'done' && o.token && S.me ? (rated ? `<button type="button" class="oc-b rated" data-rate="${o.token}" data-stars="${o.rating}">${starsHtml(Number(o.rating))}<span>Rated</span></button>`
      : `<button type="button" class="oc-b" data-rate="${o.token}" data-stars="0">${ico('star')}Rate order</button>`)
      : `<a class="oc-b" href="#o=${o.token}">${ico('info')}Details</a>`;
  return `<div class="ocard st-${o.status}"><a class="oc-top" href="#o=${o.token}"><span class="oc-st">${ico(o.status === 'done' ? 'check' : o.status === 'cancelled' ? 'x' : o.status === 'out' ? 'scooter' : 'bag')}</span>
    <span class="oc-t"><b>${esc(orderTitle(o))}</b><span>${o.created_at ? `Placed at ${esc(when(o.created_at))}` : `Order ${esc(o.number)}`}</span></span>
    <span class="oc-a">${rs(paise(o.bill_total || o.est_total))}${ico('right')}</span></a>
  ${o.items && o.items.length ? `<a class="oc-items" href="#o=${o.token}">${o.items.map((l) => `<span class="ce">${pic(l)}</span>`).join('')}${o.count > o.items.length ? `<span class="oc-more">+${o.count - o.items.length}</span>` : ''}</a>` : ''}
  ${o.token ? `<div class="oc-btns">${left}<button type="button" class="oc-b" data-reorder="${o.token}">${ico('undo')}Order again</button></div>` : ''}</div>`;
};
async function reorder(token) {
  const { order: o } = await get(`/track/${token}`);
  const ids = o.lines.map((l) => l.id).filter(Boolean);
  if (!ids.length) { toast('These items are not available now'); return; }
  const { items } = await get(`/items?ids=${ids.join(',')}`);
  remember(items);
  let added = 0;
  for (const l of o.lines) {
    const it = S.items.get(l.id);
    if (!it || !it.in_stock) continue;
    S.cart[it.id] = Math.min(Number(l.ordered || l.qty) || step(it), Number(it.available));
    added += 1;
  }
  saveCart();
  toast(added ? `${added} item${added === 1 ? '' : 's'} added to the cart` : 'These items are not available now');
  if (added) location.hash = '#cart';
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-reorder]'); if (b) { e.preventDefault(); reorder(b.dataset.reorder).catch((x) => toast(x.message)); } });

// Rate an order you got: stars and a few words for the shop (they can be changed later)
function rateSheet(token, stars = 0) {
  if (!S.me) { needLogin(); return; }
  let n = Math.min(5, Math.max(0, Number(stars) || 0));
  const known = S.rateOrd && S.rateOrd.token === token ? S.rateOrd : null;
  const words = ['', 'Very poor', 'Poor', 'Okay', 'Good', 'Excellent'];
  const c = sheet(`<div class="sh-hd"><h2>Rate your order</h2><button type="button" class="sh-x" data-close aria-label="Close">${ico('x')}</button></div>
    <p class="small mut rt-s">${known ? `Order ${esc(known.number)} · ` : ''}How was the freshness, the packing and the delivery? The shop reads every review.</p>
    <div class="rt-stars" role="radiogroup" aria-label="Stars">${[1, 2, 3, 4, 5].map((k) => `<button type="button" data-rs="${k}" role="radio" aria-checked="${k === n}" aria-label="${k} star${k === 1 ? '' : 's'}">${ico('star')}</button>`).join('')}</div>
    <div class="rt-w" id="rtW">${esc(words[n] || 'Tap a star')}</div>
    <div class="field"><label for="rtT">Tell the shop more (optional)</label><textarea id="rtT" rows="3" maxlength="300" placeholder="What did you like? What can be better?"></textarea></div>
    <div class="perr"></div><button type="button" class="btn-g wide" id="rtGo" ${n ? '' : 'disabled'}>Submit</button>`);
  const draw = () => {
    $$('[data-rs]', c).forEach((b) => { const k = Number(b.dataset.rs); b.classList.toggle('on', k <= n); b.setAttribute('aria-checked', String(k === n)); });
    $('#rtW', c).textContent = words[n] || 'Tap a star';
    $('#rtGo', c).disabled = !n;
  };
  $$('[data-rs]', c).forEach((b) => b.addEventListener('click', () => { n = Number(b.dataset.rs); draw(); }));
  draw();
  $('#rtGo', c).addEventListener('click', async (e) => {
    const b = e.currentTarget; b.disabled = true;
    try {
      await post(`/track/${token}/rate`, { rating: n, review: $('#rtT', c).value });
      closeSheet();
      toast('Thank you for rating your order');
      LS.set('mpc_rate_x', [...LS.get('mpc_rate_x', []).filter((x) => x !== token), token].slice(-30));
      if (S.rateOrd && S.rateOrd.token === token) S.rateOrd = null;
      drawNudge();
      if (S.page === 'orders') ordersView(true).catch(() => {});
      if (S.page === 'track' && location.hash === `#o=${token}`) trackView(token).catch(() => {});
    } catch (ex) { b.disabled = false; $('.perr', c).innerHTML = `<div class="err">${esc(ex.message)}</div>`; }
  });
}

let olTimer;
async function ordersView(quiet = false) {
  if (quiet && (S.page !== 'orders' || !$('#olist'))) return;
  if (!quiet) {
    S.page = 'orders';
    view().innerHTML = `${appbar('Your Orders')}<div class="page narrow"><div id="olist"><div class="loading">Loading…</div></div>
      <section class="zsec" id="olFeat" hidden><h2 class="zh2">Featured for you</h2><div class="rail"></div></section></div>`;
    drawBars();
  }
  let orders;
  if (S.me) orders = (await get('/account/orders')).orders;
  else {
    const mine = LS.get('mpc_orders', []);
    orders = (await Promise.all(mine.map((m) => get(`/track/${m.t}`).then((r) => ({ ...r.order, token: m.t, items: r.order.lines.slice(0, 5), count: r.order.lines.length }))
      .catch(() => null)))).filter(Boolean);
  }
  if (S.page !== 'orders' || !$('#olist')) return;
  S.active = orders.filter((o) => OPEN.includes(o.status)).length;
  drawBars();
  const html = (orders.map(orderCard).join('') || emptyState('package', 'No orders yet', 'Your orders and their status show here.', '<a class="btn-g" href="#">Start shopping</a>'))
    + (S.me ? '' : '<p class="small mut" style="text-align:center">Log in to see orders placed on other phones. <a class="okc" href="#login">Log in</a></p>');
  if (!quiet || S.olHtml !== html) { $('#olist').innerHTML = html; S.olHtml = html; }
  clearTimeout(olTimer);
  if (S.active) olTimer = setTimeout(() => { if (document.visibilityState === 'visible') ordersView(true).catch(() => {}); }, 15000);
  if (!quiet) {
    try {
      const { items } = await get('/items?sort=popular&limit=10&instock=1');
      const el = S.page === 'orders' && $('#olFeat');
      if (el && items.length) { $('.rail', el).innerHTML = remember(items).map((x) => card(x, 'sm')).join(''); el.hidden = false; }
    } catch (_) { /* the row stays hidden */ }
  }
}

let trackTimer;
async function trackView(token, quiet = false) {
  if (!quiet) S.page = 'track';
  const { order: o } = await get(`/track/${token}`);
  const again = () => {
    clearTimeout(trackTimer);
    if (OPEN.includes(o.status)) {
      trackTimer = setTimeout(() => {
        if (location.hash === `#o=${token}` && document.visibilityState === 'visible' && !(document.activeElement && document.activeElement.name === 'ref')) trackView(token, true).catch(() => {});
      }, 10000);
    }
  };
  if (quiet && (S.page !== 'track' || location.hash !== `#o=${token}`)) return;
  const sig = `${token}|${JSON.stringify([o.status, o.status_label, o.steps, o.agent, o.bill_no, o.bill_total, o.pay_ref, o.cod_due, o.can_cancel, o.invoice, o.rapido, o.rating,
    o.lines.map((l) => [l.qty, l.note])])}`;
  if (quiet && S.trackSig === sig) { again(); return; }
  if (quiet && S.trackStatus && S.trackStatus !== `${token}|${o.status}`) { toast(`Order ${o.number}: ${o.status_label}`); if (!OPEN.includes(o.status)) loadActive(); }
  S.trackSig = sig;
  S.trackStatus = `${token}|${o.status}`;
  S.page = 'track';
  const s = S.info.shop;
  const amount = paise(o.bill_total || o.est_total);
  const upi = s.upi_id ? `upi://pay?${new URLSearchParams({ pa: s.upi_id, pn: s.name, am: (amount / 100).toFixed(2), cu: 'INR', tn: `Order ${o.number}` })}` : '';
  const payBox = o.mine && o.pay_pref === 'upi' && !['cancelled', 'done'].includes(o.status) ? `<div class="box paybox"><h3>${ico('qr')} Pay ${rs(amount)} by UPI</h3>
      ${S.info.upi_qr ? `<img class="qr" src="${esc(S.info.upi_qr)}" alt="Shop UPI QR code">` : ''}
      ${s.upi_id ? `<div class="upi-id">UPI ID: <b>${esc(s.upi_id)}</b> <button class="link" id="copyUpi" type="button">${ico('copy')}Copy</button></div>` : ''}
      ${upi ? `<a class="btn-g wide" href="${esc(upi)}">Pay in a UPI app</a>` : ''}
      ${!S.info.upi_qr && !s.upi_id ? '<p class="small mut">Please pay the shop by UPI when the order arrives.</p>' : ''}
      ${o.pay_ref ? `<p class="okc"><b>Payment number received: ${esc(o.pay_ref)}</b>. The shop checks it before packing.</p>`
    : `<form id="refF" class="field"><label>After paying, type the UPI transaction number (UTR) from your app</label>
        <div style="display:flex;gap:8px"><input name="ref" inputmode="text" placeholder="e.g. 431256789012" required><button class="btn-g sm">Send</button></div></form>`}
      <p class="small mut">Weighed items are billed at the exact weight; the shop settles any small difference.</p></div>` : '';
  const steps = (o.steps || []).map((st) => `<li class="${st.done ? 'done' : ''} ${st.current ? 'now' : ''}"><b>${esc(st.label)}</b>${st.at && st.done ? `<span>${esc(when(st.at))}</span>` : st.current ? '<span>In progress</span>' : ''}</li>`).join('');
  const dlv = o.rapido ? `<div class="box dlv"><h3>${ico('scooter')} Delivery by Rapido</h3>
      <p class="small" style="margin:4px 0 0">The shop books a Rapido rider when your order is packed. About ${esc(o.rapido.km)} km.
      Estimated Rapido fee <b>${rs(paise(o.rapido.fee))}</b>: pay it to the rider on delivery (it may vary a little).</p></div>` : '';
  const agent = o.agent && o.agent.name && o.status === 'out' ? `<div class="box agent"><span class="ag-i">${ico('scooter')}</span><div class="ag-t"><small>Your delivery person</small>
      <b>${esc(o.agent.name)}</b>${o.agent.at ? `<span class="small mut">Left the shop ${esc(when(o.agent.at))}</span>` : ''}
      ${o.agent.tracking ? `<span class="small">${o.agent.tracking_url ? `<a class="okc" href="${esc(o.agent.tracking_url)}" target="_blank" rel="noopener">Track the delivery</a>` : `Tracking: ${esc(o.agent.tracking)}`}</span>` : ''}</div>
      ${o.agent.phone ? `<a class="btn-o sm" href="tel:${esc(o.agent.phone)}">${ico('phone')}Call</a>` : ''}</div>` : '';
  const cod = o.cod_due && Number(o.cod_due) ? `<div class="notice">Cash on delivery: please keep <b>${rs(paise(o.cod_due))}</b> ready (cash or UPI).</div>` : '';
  const choices = o.mine && o.sub_label ? `<div class="box small choices"><div><b>If an item is not available:</b> ${esc(o.sub_label)}</div>
    ${o.drop_note ? `<div><b>Delivery instructions:</b> ${esc(o.drop_note)}</div>` : ''}${o.notes ? `<div><b>Note for the shop:</b> ${esc(o.notes)}</div>` : ''}</div>` : '';
  const cancel = o.can_cancel ? `<button class="btn-o wide cancel-o" id="cancelO" type="button">Cancel this order</button>
    <p class="small mut" style="text-align:center;margin:6px 0 14px">You can cancel until the shop bills your order.</p>` : '';
  const invoice = o.invoice ? `<a class="btn-o wide" href="/api/shop/account/orders/${encodeURIComponent(o.number)}/invoice" target="_blank" rel="noopener">${ico('download')}Download GST invoice</a>`
    : o.status === 'done' && !o.mine ? '<p class="small mut" style="text-align:center"><a class="okc" href="#login">Log in</a> to download the invoice.</p>' : '';
  const rated = o.rating !== null && o.rating !== undefined;
  const rate = o.mine && o.can_rate ? `<div class="box rate-box"><h3>${rated ? 'Your rating' : 'How was your order?'}</h3>
      <div class="rb-stars">${[1, 2, 3, 4, 5].map((k) => `<button type="button" class="${rated && k <= o.rating ? 'on' : ''}" data-rate="${esc(token)}" data-stars="${k}" aria-label="${k} star${k === 1 ? '' : 's'}">${ico('star')}</button>`).join('')}</div>
      ${rated && o.review ? `<p class="small mut rb-r">“${esc(o.review)}”</p>` : ''}<p class="small mut">${rated ? 'Tap the stars to change your rating.' : 'Tap a star to rate. The shop reads every review.'}</p></div>` : '';
  const wa = String(s.support_whatsapp || s.phone || '').replace(/\D/g, '').slice(-10);
  view().innerHTML = `${appbar(`Order ${o.number}`, '', esc(o.created_at ? `Placed at ${when(o.created_at)}` : ''))}<div class="page narrow">
    <div class="status-card st-${o.status}"><img src="${FE(ORDER_ART[o.status] || 'package')}" alt="">
      <div><div class="st">${esc(o.status === 'done' || o.status === 'cancelled' ? orderTitle(o) : o.status_label)}</div><div class="small">${o.mode === 'delivery' ? 'Home delivery' : 'Takeaway'} · ${esc(o.slot_label)}</div>
      ${o.status === 'cancelled' && o.note ? `<div class="small">Reason: ${esc(o.note)}</div>` : ''}</div></div>
    ${payBox}${agent}${cod}
    ${o.status !== 'cancelled' && steps ? `<div class="box"><ol class="steps">${steps}</ol></div>` : ''}${dlv}${rate}
    ${o.lines.some((l) => l.note) ? '<div class="notice">Some items were not available. They are not charged, and anything already paid for them is refunded.</div>' : ''}
    <div class="box"><h3>${o.lines.length} item${o.lines.length === 1 ? '' : 's'} in this order</h3>${o.lines.map((l) => `<div class="cl" ${l.note && !Number(l.qty) ? 'style="opacity:.55"' : ''}><span class="ce">${pic({ ...l })}</span>
      <div class="cm"><b>${esc(nice(l.name))}</b><span>${esc(l.qty)} ${l.unit === 'kg' ? 'kg' : 'pc'} × ${rs(paise(l.price))}</span>
      ${l.note ? `<span class="bad">${esc(l.note)}${l.ordered ? ` (you ordered ${esc(l.ordered)})` : ''}</span>` : ''}</div>
      <b>${rs(Math.round(paise(l.price) * Number(l.qty)))}</b></div>`).join('')}</div>
    <div class="box bill"><h3>Bill Summary</h3>
      ${Number(o.delivery_charge) ? `<div class="bill-row"><span>Delivery charge</span><span>${rs(paise(o.delivery_charge))}</span></div>` : ''}
      ${o.rapido ? `<div class="bill-row"><span>Rapido delivery fee<small>Paid to the rider</small></span><span>about ${rs(paise(o.rapido.fee))}</span></div>` : ''}
      <div class="bill-row total"><span>${o.bill_no ? `Bill ${esc(o.bill_no)}` : 'Approx. total'}</span><span>${rs(amount)}</span></div>${invoice}</div>
    <div class="box odet"><h3>Order details</h3>
      <div class="od-r"><small>Order number</small><b>${esc(o.number)}</b></div>
      <div class="od-r"><small>Payment</small><b>${o.pay_pref === 'upi' ? `Online by UPI${o.pay_ref ? ` · ${esc(o.pay_ref)}` : ''}` : o.pay_pref === 'cod' ? 'Cash on delivery' : 'Pay at pickup'}</b></div>
      ${o.address ? `<div class="od-r"><small>Deliver to</small><b>${esc(noPin(o.address))}</b></div>` : ''}
      ${o.created_at ? `<div class="od-r"><small>Order placed</small><b>${esc(when(o.created_at))}</b></div>` : ''}
      ${!o.mine ? '<p class="small mut">Log in with the mobile number of this order to see the address and payment details.</p>' : ''}</div>
    ${choices}
    <div class="box ohelp"><h3>Need help with your order?</h3><div class="oh-btns">
      ${o.shop.phone ? `<a class="btn-o sm" href="tel:${esc(o.shop.phone)}">${ico('phone')}Call the shop</a>` : ''}
      ${wa ? `<a class="btn-o sm" target="_blank" rel="noopener" href="https://wa.me/91${esc(wa)}?text=${encodeURIComponent(`Hello ${s.name}, about my order ${o.number}: `)}">${ico('chat')}WhatsApp</a>` : ''}
      <button type="button" class="btn-o sm" data-ask>${ico('help')}Ask the shop</button></div></div>
    <button class="btn-g wide" data-reorder="${esc(token)}">${ico('undo')}Order these items again</button>${cancel}</div>`;
  drawBars();
  if ($('#cancelO')) {
    $('#cancelO').addEventListener('click', async () => {
      if (!confirm(`Cancel order ${o.number}?`)) return;
      try { await post(`/track/${token}/cancel`, {}); toast('Your order is cancelled'); loadActive(); trackView(token); } catch (ex) { toast(ex.message); }
    });
  }
  if ($('#copyUpi')) $('#copyUpi').addEventListener('click', async () => { try { await navigator.clipboard.writeText(s.upi_id); toast('UPI ID copied'); } catch (_) { /* ignore */ } });
  if ($('#refF')) {
    $('#refF').addEventListener('submit', async (e) => {
      e.preventDefault();
      try { await post(`/track/${token}/payref`, { ref: e.target.ref.value }); toast('Thank you! The shop will check the payment.'); trackView(token); } catch (ex) { toast(ex.message); }
    });
  }
  again();
}
// back on the page (phone unlocked, tab opened again): the latest status at once
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible') return;
  const h = location.hash;
  if (h.startsWith('#o=') && S.page === 'track' && !(document.activeElement && document.activeElement.name === 'ref')) trackView(h.slice(3), true).catch(() => {});
  else if (S.page === 'orders') ordersView(true).catch(() => {});
});

// ------------------------------------------------------------------ "Ask the shop": answers from what is in stock now and your own orders
function askSheet(prefill = '') {
  const ai = !!(S.info && S.info.assistant && S.info.assistant.ai);
  const c = sheet(`<div class="ask-h"><h2>Ask the shop</h2><span class="ai-badge ${ai ? '' : 'off'}" title="Answers come from the shop's stock list and your orders">${ai ? 'AI helper' : 'Shop search'}</span></div>
    <p class="small mut">Ask about products, prices, offers or your orders. Only items in stock right now are suggested.</p>
    <div id="askLog" class="ask-log"></div>
    <form id="askF" class="ask-f"><input name="q" maxlength="300" placeholder="e.g. Do you have ripe bananas?" autocomplete="off" value="${esc(prefill)}" required>
      <button class="btn-g sm" aria-label="Ask">${ico('right')}</button></form>
    <div class="ask-chips">${['Fresh fruits today', 'Offers on rice', 'Where is my order?'].map((x) => `<button type="button" class="chip" data-askq="${esc(x)}">${esc(x)}</button>`).join('')}</div>`);
  const log = $('#askLog', c);
  const f = $('#askF', c);
  const ask = async (q) => {
    log.insertAdjacentHTML('beforeend', `<div class="ask-q">${esc(q)}</div><div class="ask-a wait">…</div>`);
    log.scrollTop = log.scrollHeight;
    const box = log.lastElementChild;
    try {
      const r = await post('/assistant', { q });
      remember(r.products);
      const badge = r.source === 'ai' ? '<span class="ai-badge sm">AI</span>' : '<span class="ai-badge sm off">Shop search</span>';
      const sup = r.support || {};
      box.className = 'ask-a';
      box.innerHTML = `${badge}<p>${esc(r.answer)}</p>
        ${r.products.length ? `<div class="rail ask-rail">${r.products.map((p) => card(p, 'sm')).join('')}</div><p class="ask-src">From the shop's stock list: ${r.products.map((p) => esc(nice(p.name))).slice(0, 4).join(', ')}</p>` : ''}
        ${r.orders.length ? r.orders.map((o) => `<a class="btn-o sm" href="#o=${esc(o.token)}">Order ${esc(o.number)} · ${esc(o.status)}</a>`).join(' ') : ''}
        ${r.handoff ? `<div class="ask-human"><b>Talk to the shop</b>${sup.phone ? `<a class="btn-o sm" href="tel:${esc(sup.phone)}">${ico('phone')}Call</a>` : ''}
          ${sup.whatsapp ? `<a class="btn-g sm" target="_blank" rel="noopener" href="https://wa.me/91${esc(String(sup.whatsapp).replace(/\D/g, '').slice(-10))}?text=${encodeURIComponent(`Hello, ${q}`)}">${ico('chat')}WhatsApp</a>` : ''}</div>` : ''}`;
    } catch (e) {
      box.className = 'ask-a';
      box.innerHTML = `<p class="bad">${esc(e.message)}</p>`;
    }
    log.scrollTop = log.scrollHeight;
  };
  f.addEventListener('submit', (e) => { e.preventDefault(); const q = f.q.value.trim(); if (q) { f.q.value = ''; ask(q); } });
  $$('[data-askq]', c).forEach((b) => b.addEventListener('click', () => ask(b.dataset.askq)));
  if (prefill) ask(prefill);
  setTimeout(() => f.q.focus(), 50);
}

// ------------------------------------------------------------------ account: log in, sign up (SMS code), forgot password
function authView(kind) {
  S.page = 'auth';
  const ref = LS.get('mpc_ref', '');
  const tabs = `<div class="auth-tabs"><a href="#login" class="${kind === 'login' ? 'on' : ''}">Log in</a><a href="#signup" class="${kind === 'signup' ? 'on' : ''}">Sign up</a></div>`;
  const forms = {
    login: `<form id="af"><div class="field"><label>Mobile number</label><input name="phone" inputmode="tel" autocomplete="tel" required placeholder="10-digit mobile number"></div>
      <div class="field"><label>Password</label><input name="password" type="password" autocomplete="current-password" required></div>
      <label class="show"><input type="checkbox" id="showpw"> Show password</label><div id="aerr"></div>
      <button class="btn-g">Log in</button><p class="small" style="text-align:center;margin-top:16px"><a href="#forgot" class="okc">Forgot password?</a></p>
      ${S.emailCodes ? `<a class="btn-o wide" href="#emaillogin">${ico('mail')}Log in with a code sent to your email ID</a>` : ''}</form>`,
    emaillogin: `<form id="af"><p class="small mut">Type the <b>email ID</b> saved in your account. We send a <b>6-digit login code to that email ID</b>.</p>
      <div class="field"><label for="emF">Email ID for the login code</label><input id="emF" name="email" type="email" inputmode="email" autocomplete="email" required placeholder="yourname@gmail.com"></div>
      <div class="field" id="otpBox" hidden><label for="ecF">6-digit code sent to your email ID</label><input id="ecF" name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6">
        <p class="small mut" style="margin:6px 0 0">Not in your inbox? Look in Spam or Promotions. <button type="button" class="link" id="resend">Send the code again</button></p></div>
      <div id="aerr"></div><button class="btn-g" id="abtn">Send code to my email ID</button>
      <p class="small" style="text-align:center;margin-top:16px"><a href="#login" class="okc">Log in with mobile number and password</a></p></form>`,
    signup: `<form id="af"><div class="field"><label>Your name</label><input name="name" autocomplete="name" required></div>
      <div class="field"><label>Mobile number</label><input name="phone" inputmode="tel" autocomplete="tel" required placeholder="10-digit mobile number"></div>
      <div class="field"><label>Create a password (at least 6 letters or numbers)</label><input name="password" type="password" autocomplete="new-password" required minlength="6"></div>
      <div class="field"><label>Email ID (optional): to log in later with a code sent to your email ID</label><input name="email" type="email" inputmode="email" autocomplete="email" placeholder="yourname@gmail.com"></div>
      <div class="field"><label>Referral code from a friend (optional)</label><input name="ref" value="${esc(ref)}" maxlength="12" autocapitalize="characters"></div>
      <label class="show"><input type="checkbox" id="showpw"> Show password</label>
      ${S.sms ? `<div class="field" id="otpBox" hidden><label>6-digit code sent by SMS</label><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6">
        <button type="button" class="link" id="resend">Send the code again</button></div>` : ''}
      <div id="aerr"></div><button class="btn-g" id="abtn">${S.sms ? 'Send code by SMS' : 'Create account'}</button>
      ${S.sms ? '<p class="small mut" style="text-align:center">A 6-digit code is sent to your mobile.</p>' : ''}</form>`,
    forgot: S.sms ? `<form id="af"><p class="small mut">We send a code to your mobile number. Then choose a new password.</p>
      <div class="field"><label>Mobile number</label><input name="phone" inputmode="tel" autocomplete="tel" required></div>
      <div class="field" id="otpBox" hidden><label>6-digit code sent by SMS</label><input name="code" inputmode="numeric" autocomplete="one-time-code" maxlength="6"></div>
      <div class="field" id="pwBox" hidden><label>New password</label><input name="password" type="password" autocomplete="new-password" minlength="6"></div>
      <div id="aerr"></div><button class="btn-g" id="abtn">Send code by SMS</button></form>`
      : `<p style="text-align:center">To set a new password, please call the shop${S.info.shop.phone ? ` on <a href="tel:${esc(S.info.shop.phone)}" class="okc"><b>${esc(S.info.shop.phone)}</b></a>` : ''}.
      The shop sets a new password for your mobile number.</p><a class="btn-o wide" href="#login">Back to log in</a>`,
  };
  view().innerHTML = `${appbar(kind === 'forgot' ? 'Forgot password' : kind === 'signup' ? 'Sign up' : kind === 'emaillogin' ? 'Log in with email code' : 'Log in')}<div class="page"><div class="auth">
    <div class="auth-head"><img src="/img/shop-icon-192.png?v=3" alt=""><h1>${kind === 'forgot' ? 'Forgot password' : kind === 'signup' ? 'Create your account' : 'Welcome back'}</h1>
    <p>${esc(S.info.shop.name)}</p></div>${kind === 'forgot' || kind === 'emaillogin' ? '' : tabs}${forms[kind]}</div></div>`;
  drawBars();
  const f = $('#af');
  if (!f) return;
  const err = (m) => { $('#aerr').innerHTML = m ? `<div class="err">${esc(m)}</div>` : ''; };
  if ($('#showpw')) $('#showpw').addEventListener('change', (e) => { $$('[type=password],[data-pw]', f).forEach((i) => { i.dataset.pw = 1; i.type = e.target.checked ? 'text' : 'password'; }); });
  const done = async (me, msg) => {
    S.me = me; S.addresses = null; toast(msg);
    const to = S.after || '#'; S.after = '';
    location.hash = to;
    loadActive();
  };
  let codeSent = false;
  const sendCode = async (purpose) => {
    await post('/account/otp', { phone: f.phone.value, purpose });
    codeSent = true; $('#otpBox').hidden = false; f.code.focus();
    toast('Code sent by SMS');
  };
  const sendMail = async () => {
    const r = await post('/account/email-code', { email: f.email.value });
    codeSent = true; $('#otpBox').hidden = false; f.code.focus();
    $('#abtn').textContent = 'Log in';
    toast(`Code sent to ${r.email}`);
  };
  if ($('#resend')) $('#resend').addEventListener('click', () => (kind === 'emaillogin' ? sendMail() : sendCode('signup')).catch((e) => err(e.message)));
  f.addEventListener('submit', async (e) => {
    e.preventDefault(); err('');
    const btn = $('button.btn-g', f); btn.disabled = true;
    try {
      if (kind === 'emaillogin') {
        if (!codeSent) { await sendMail(); return; }
        const r = await post('/account/email-login', { email: f.email.value, code: f.code.value });
        await done(r.me, `Welcome, ${r.me.name}!`);
      } else if (kind === 'login') {
        const r = await post('/account/login', { phone: f.phone.value, password: f.password.value });
        await done(r.me, `Welcome, ${r.me.name}!`);
      } else if (kind === 'signup') {
        if (S.sms && !codeSent) { await sendCode('signup'); btn.textContent = 'Create account'; return; }
        const r = await post('/account/signup', { name: f.name.value, phone: f.phone.value, password: f.password.value, code: f.code ? f.code.value : '', ref: f.ref.value, email: f.email.value });
        localStorage.removeItem('mpc_ref');
        await done(r.me, 'Account created');
      } else {
        if (!codeSent) { await sendCode('reset'); $('#pwBox').hidden = false; btn.textContent = 'Set new password'; return; }
        const r = await post('/account/reset', { phone: f.phone.value, code: f.code.value, password: f.password.value });
        await done(r.me, 'Password changed');
      }
    } catch (ex) { err(ex.message); } finally { btn.disabled = false; }
  });
  setTimeout(() => { const first = $('input', f); if (first && window.innerWidth > 760) first.focus(); }, 50);
}

// ------------------------------------------------------------------ profile, help, rewards, referral, address book
const menuRow = (attr, icon, title, sub = '', cls = '') => `<${attr.startsWith('href') ? 'a' : 'button type="button"'} ${attr} class="${cls}"><span class="mi">${ico(icon)}</span>
    <span class="mt">${title}${sub ? `<small>${sub}</small>` : ''}</span>${cls ? '' : ico('right', 'chev')}</${attr.startsWith('href') ? 'a' : 'button'}>`;
// Profile (Zepto): the customer's card, three tiles, the points banner, Your information, Other information, Log out, the app version
function accountView() {
  S.page = 'account';
  const m = S.me;
  const s = S.info.shop;
  const loyal = s.loyalty_enabled === '1';
  const pts = Number(m.points || 0);
  const naddr = (S.addresses || []).length;
  view().innerHTML = `${appbar('Profile')}<div class="page narrow prof-pg">
    <a class="prof" href="#editprofile">${avatar()}<span class="pf-t"><b>${esc(m.name)}${m.verified ? VF : ''}</b><span>${esc(m.phone)}</span>${m.email ? `<span>${esc(m.email)}</span>` : ''}</span>${ico('right', 'chev')}</a>
    <div class="quick"><a href="#orders"><span class="q-i">${ico('bag')}${S.active ? `<b class="bdg">${S.active}</b>` : ''}</span>Your Orders</a>
      <a href="#help"><span class="q-i">${ico('headset')}</span>Help &amp; Support</a>
      <a href="#saved"><span class="q-i">${ico('heart')}</span>Your Wishlist</a></div>
    ${loyal ? `<a class="rw-ban" href="#rewards"><img src="${FE('coin')}" alt=""><span><b>${pts} loyalty point${pts === 1 ? '' : 's'}</b>
      <small>${pts ? `Worth ${rs(Math.round(pts * Number(s.loyalty_point_value) * 100))} off a later bill` : `Earn ${Number(s.loyalty_points_per_100) || 0} points on every ₹100`}</small></span>${ico('right')}</a>` : ''}
    ${UPD.ready ? `<button type="button" class="upd-row" data-upd-now><span class="mi">${ico('download')}</span><span class="mt">App update available<small>Tap to load the newest version</small></span><b>Update</b></button>` : ''}
    <h3 class="menu-h">Your information</h3>
    <div class="box menu">
      ${menuRow('href="#orders"', 'star', 'Rate your orders', S.rateOrd ? `Order ${esc(S.rateOrd.number)} is waiting for your rating` : 'Tell the shop how it went')}
      ${menuRow('href="#saved"', 'heart', 'Your Wishlist', `${S.fav.size} product${S.fav.size === 1 ? '' : 's'}`)}
      ${menuRow('href="#addresses"', 'pin', 'Saved Addresses', naddr ? `${naddr} address${naddr === 1 ? '' : 'es'}` : m.address ? esc(noPin(m.address)) : 'Add your delivery addresses')}
      ${menuRow('href="#refer"', 'gift', 'Refer a Friend', loyal && Number(s.referral_points) ? `Get ${Number(s.referral_points)} points when your friend shops` : 'Share the shop with friends')}
      ${loyal ? menuRow('href="#rewards"', 'wallet', 'Rewards', 'Your points and how to use them') : ''}
      ${menuRow('href="#editprofile"', 'user', 'Edit Profile', 'Name, mobile number and email')}
      ${menuRow('data-pw', 'lock', 'Change password')}
      ${menuRow('data-install hidden', 'download', 'Install the app', 'Order faster, right from your home screen')}
    </div>
    <h3 class="menu-h">Other information</h3>
    <div class="box menu">
      ${menuRow('data-suggest', 'edit', 'Suggest Products', 'Tell the shop what to keep for you')}
      ${menuRow('data-ask', 'chat', 'Ask the shop', 'Products, prices, offers and your orders')}
      ${menuRow('data-share-app', 'share', 'Share the app', 'Send the shop to family and friends')}
      ${menuRow('href="/about"', 'store', 'About us')}
      ${menuRow('href="/terms"', 'info', 'Terms of sale')}
      ${menuRow('href="/privacy"', 'lock', 'Privacy policy')}
      ${menuRow('href="/contact"', 'phone', 'Contact')}
    </div>
    <button type="button" class="logout" data-out>${ico('logout')}Log Out</button>
    <div class="appver" id="shopver"></div></div>`;
  drawBars();
  shopCheckUpdate();
  $$('[data-install]').forEach((b) => b.addEventListener('click', install));
  drawInstall();
  if ($('[data-upd-now]')) $('[data-upd-now]').addEventListener('click', shopUpdateNow);
  $('[data-pw]').addEventListener('click', pwSheet);
  $('[data-share-app]').addEventListener('click', async () => {
    const msg = `Order fruits, vegetables and groceries from ${s.name}: ${location.origin}/`;
    try { if (navigator.share) await navigator.share({ title: s.name, text: msg, url: `${location.origin}/` }); else { await navigator.clipboard.writeText(msg); toast('Link copied'); } } catch (_) { /* closed */ }
  });
  $('[data-out]').addEventListener('click', async () => {
    if (!confirm('Log out on this device?')) return;
    await post('/account/logout'); S.me = null; S.active = 0; S.addresses = null; S.liveOrd = null; S.rateOrd = null; toast('Logged out'); location.hash = '#';
  });
  if (S.addresses === null) loadAddresses().then(() => { if (S.page === 'account' && (S.addresses || []).length) accountView(); }).catch(() => {});
}
function pwSheet() {
  const m = S.me;
  const c = sheet(`<div class="sh-hd"><h2>Change password</h2><button type="button" class="sh-x" data-close aria-label="Close">${ico('x')}</button></div>
    <form><div class="field"><label>Current password</label><input name="password" type="password" autocomplete="current-password" required></div>
    <div class="field"><label>New password (at least 6 letters or numbers)</label><input name="new_password" type="password" autocomplete="new-password" minlength="6" required></div>
    <div class="perr"></div><button class="btn-g wide" style="margin-top:16px">Change password</button></form>`);
  $('form', c).addEventListener('submit', async (e) => {
    e.preventDefault();
    try { const r = await post('/account/update', { name: m.name, password: e.target.password.value, new_password: e.target.new_password.value }); S.me = r.me; closeSheet(); toast('Password changed'); } catch (ex) { $('.perr', c).innerHTML = `<div class="err">${esc(ex.message)}</div>`; }
  });
}
// Edit Profile, as its own page (Zepto): name, mobile number (needs the password, and an SMS code when SMS is on), email
function editProfileView() {
  S.page = 'editprofile';
  const m = S.me;
  const s = S.info.shop;
  const wa = String(s.support_whatsapp || s.phone || '').replace(/\D/g, '').slice(-10);
  view().innerHTML = `${appbar('Edit Profile')}<div class="page narrow"><form class="ep" id="epF">
    <div class="ep-av">${avatar()}</div>
    <div class="fl"><input id="epN" name="name" value="${esc(m.name)}" placeholder=" " required autocomplete="name"><label for="epN">Name</label></div>
    <div class="fl"><input id="epP" name="phone" value="${esc(m.phone)}" placeholder=" " inputmode="tel" autocomplete="tel"><label for="epP">Mobile number</label></div>
    <div class="fl" id="pwRow" hidden><input id="epW" name="password" type="password" placeholder=" " autocomplete="current-password"><label for="epW">Your password (needed to change the number)</label></div>
    ${S.sms ? `<div class="fl fl-btn" id="codeRow" hidden><input id="epC" name="code" inputmode="numeric" maxlength="6" placeholder=" "><label for="epC">6-digit code sent to the new number</label>
      <button type="button" class="btn-o sm" id="sendC">Send code</button></div>` : ''}
    <div class="fl"><input id="epE" name="email" type="email" value="${esc(m.email || '')}" placeholder=" " autocomplete="email"><label for="epE">Email ID (optional)</label></div>
    <p class="small mut ep-n">With an email ID you can log in with a code sent by email, and get your bills.</p>
    <div class="perr"></div><button class="btn-g wide">Update Profile</button></form>
    <div class="box ep-del"><h3>Delete account</h3><p class="small mut">To delete your account and the details kept with it, please ask the shop. The shop deletes it for you.</p>
      <div class="oh-btns">${s.phone ? `<a class="btn-o sm" href="tel:${esc(s.phone)}">${ico('phone')}Call the shop</a>` : ''}
      ${wa ? `<a class="btn-o sm" target="_blank" rel="noopener" href="https://wa.me/91${esc(wa)}?text=${encodeURIComponent(`Hello ${s.name}, please delete my account (${m.phone}).`)}">${ico('chat')}WhatsApp</a>` : ''}</div></div></div>`;
  drawBars();
  const f = $('#epF');
  f.phone.addEventListener('input', () => {
    const changed = f.phone.value.replace(/\D/g, '').slice(-10) !== m.phone;
    $('#pwRow').hidden = !changed;
    if ($('#codeRow')) $('#codeRow').hidden = !changed;
  });
  if ($('#sendC')) $('#sendC').addEventListener('click', async () => { try { await post('/account/otp', { phone: f.phone.value, purpose: 'change' }); toast('Code sent by SMS'); } catch (ex) { toast(ex.message); } });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const b = $('button.btn-g', f); b.disabled = true;
    try {
      const r = await post('/account/update', { name: f.name.value, email: f.email.value, phone: f.phone.value, password: f.password.value, code: f.code ? f.code.value : '' });
      S.me = r.me; toast('Profile saved'); location.hash = '#account';
    } catch (ex) { $('.perr', f).innerHTML = `<div class="err">${esc(ex.message)}</div>`; } finally { b.disabled = false; }
  });
}

// Rewards: the loyalty points and how they work (the shop's own scheme)
function rewardsView() {
  S.page = 'rewards';
  const s = S.info.shop;
  const per = Number(s.loyalty_points_per_100) || 0;
  const val = Number(s.loyalty_point_value) || 0;
  const min = Number(s.loyalty_min_redeem) || 0;
  const ref = Number(s.referral_points) || 0;
  const pts = S.me ? Number(S.me.points || 0) : 0;
  if (s.loyalty_enabled !== '1') {
    view().innerHTML = `${appbar('Rewards')}<div class="page narrow">${emptyState('coin', 'Rewards are not running now', 'The shop will tell you when loyalty points start again.', '<a class="btn-g" href="#">Start shopping</a>')}</div>`;
    drawBars();
    return;
  }
  view().innerHTML = `${appbar('Rewards')}<div class="page narrow">
    <div class="rw-hero"><img src="${FE('coin')}" alt=""><div>${S.me ? `<small>Your loyalty points</small><b>${pts}</b><span>${pts ? `Worth ${rs(Math.round(pts * val * 100))} off a later bill` : 'Shop to start earning'}</span>`
    : '<small>Loyalty points</small><b>Earn on every bill</b><span><a class="okc" href="#login" data-after="#rewards">Log in</a> to see your points</span>'}</div></div>
    <div class="box rw-how"><h3>How it works</h3>
      <div class="rw-st"><i>1</i><span><b>Earn ${per} point${per === 1 ? '' : 's'} on every ₹100</b><small>In the shop and online, on your mobile number</small></span></div>
      <div class="rw-st"><i>2</i><span><b>1 point = ${rs(Math.round(val * 100))} off</b><small>${min ? `Use them from ${min} points` : 'Use them on a later bill'}</small></span></div>
      <div class="rw-st"><i>3</i><span><b>Use them at the counter</b><small>Ask the cashier to take your points off the bill</small></span></div></div>
    ${ref ? `<a class="rw-ban ref" href="${S.me ? '#refer' : '#signup'}"><img src="${FE('party-popper')}" alt=""><span><b>Refer a friend, get ${ref} points</b>
      <small>When your friend makes their first purchase</small></span>${ico('right')}</a>` : ''}</div>`;
  drawBars();
}

// Suggest Products: the customer tells the shop which product to keep (read by the staff on the Online orders page)
function suggestSheet() {
  if (!S.me) { needLogin(); return; }
  const c = sheet(`<div class="sh-hd"><h2>Suggest a product</h2><button type="button" class="sh-x" data-close aria-label="Close">${ico('x')}</button></div>
    <p class="small mut">Can't find something? Tell the shop which product to keep for you. The brand and size help.</p>
    <div class="field sg-f"><textarea id="sgT" rows="4" maxlength="300" placeholder="e.g. Multigrain atta 5 kg, Greek yogurt"></textarea><small id="sgN">0/300</small></div>
    <div class="perr"></div><button type="button" class="btn-g wide" id="sgGo" disabled>Send to the shop</button>`);
  const ta = $('#sgT', c);
  const go = $('#sgGo', c);
  ta.addEventListener('input', () => { go.disabled = ta.value.trim().length < 2; $('#sgN', c).textContent = `${ta.value.length}/300`; });
  go.addEventListener('click', async () => {
    go.disabled = true;
    try { await post('/request', { text: ta.value }); closeSheet(); toast('Thank you! The shop will look at it.'); } catch (ex) { go.disabled = false; $('.perr', c).innerHTML = `<div class="err">${esc(ex.message)}</div>`; }
  });
  setTimeout(() => ta.focus(), 60);
}

// Help & Support (the Help tab): call, WhatsApp, Ask the shop, suggest a product, the current order, common questions
function helpView() {
  S.page = 'help';
  const s = S.info.shop;
  const wa = (s.support_whatsapp || s.phone || '').replace(/\D/g, '');
  const waNum = wa.length === 10 ? `91${wa}` : wa;
  const faq = [
    ['When will my order come?', `You choose the time when you order. Slots run from ${s.online_open || '8:00'} to ${s.online_close || '21:00'}. Your order page (Your Orders) shows each step as the shop does it: accepted, packed, ready or on the way, delivered.`],
    ['What does delivery cost?', `The shop sends your order with a Rapido parcel rider, and you pay the Rapido fee to the rider. Your cart shows an estimate before you order: about ${rs(paise(s.rapido_min_fare) || 0)} up to ${Number(s.rapido_min_km) || 0} km, then about ${rs(paise(s.rapido_per_km) || 0)} for every km more (Rapido's own price can vary a little). For orders up to ${Number(s.rapido_max_kg) || 20} kg. Minimum order for delivery: ${rs(paise(s.online_min_order))}.`],
    ['How do I pay?', `Home delivery orders are paid online by UPI${s.upi_id ? ` (UPI ID ${s.upi_id})` : ''}: there is no cash on delivery. Takeaway orders can also be paid at the counter.`],
    ['Fruits and vegetables are sold by weight. What will I pay?', 'They are weighed when your order is packed. The bill shows the exact weight and price; it can be a little more or less than the cart.'],
    ['Can I cancel my order?', 'Yes, until the shop bills your order: open the order in Your Orders and tap Cancel this order. After that, please call the shop.'],
    ['Something is missing or not fresh', 'Call or WhatsApp the shop. Items not available are not charged; anything already paid for them is refunded.'],
  ];
  const o = S.liveOrd;
  view().innerHTML = `${appbar('Help & Support')}<div class="page narrow">
    <div class="hp-hero"><div><b>How can we help you?</b><span>${esc(s.name)}${s.online_open ? ` · ${esc(s.online_open)} to ${esc(s.online_close || '')}` : ''}</span></div><span class="hp-i">${ico('headsetF')}</span></div>
    ${o ? `<a class="box hp-ord" href="#o=${esc(o.token)}"><span class="mi">${ico(o.status === 'out' ? 'scooter' : 'bag')}</span><span class="mt"><b>Help with order ${esc(o.number)}</b>
      <small>${esc(ORDER_STEP[o.status] || 'In progress')} · ${esc(o.slot_label)}</small></span>${ico('right', 'chev')}</a>` : ''}
    <div class="help-cards">
      ${s.phone ? `<a class="hc" href="tel:${esc(s.phone)}"><span class="mi">${ico('phone')}</span><b>Call the shop</b><span>${esc(s.phone)}</span></a>` : ''}
      ${waNum ? `<a class="hc wa" target="_blank" rel="noopener" href="https://wa.me/${esc(waNum)}?text=${encodeURIComponent(`Hello ${s.name}, I need help with my order.`)}"><span class="mi">${ico('chat')}</span><b>WhatsApp us</b><span>${esc(s.support_whatsapp || s.phone)}</span></a>` : ''}
      <button type="button" class="hc" data-ask><span class="mi">${ico('help')}</span><b>Ask the shop</b><span>Answers from today's stock</span></button>
      <button type="button" class="hc" data-suggest><span class="mi">${ico('edit')}</span><b>Suggest a product</b><span>Tell the shop what to keep</span></button>
    </div>
    <div class="box menu">
      ${menuRow('href="#orders"', 'bag', 'Your Orders', 'Track, rate or order again')}
      ${menuRow('href="#addresses"', 'pin', 'Saved Addresses', 'Where your orders go')}
      ${menuRow('href="/contact"', 'store', 'Shop address and hours', s.address ? esc(s.address) : '')}
    </div>
    <h3 class="menu-h">Common questions</h3>
    <div class="box faq">${faq.map(([q, a]) => `<details><summary>${esc(q)}${ico('down')}</summary><p>${esc(a)}</p></details>`).join('')}</div>
    <p class="credit">Some product photos: <a href="https://world.openfoodfacts.org" target="_blank" rel="noopener">Open Food Facts</a> (CC BY-SA).</p>
    <div class="appver" id="shopver"></div>
    <div class="zv-w"><a class="zv" href="https://zeravista.com/" target="_blank" rel="noopener">Powered by <b>ZeraVista</b></a></div></div>`;
  drawBars();
  shopCheckUpdate();
}

async function referView() {
  S.page = 'refer';
  const s = S.info.shop;
  view().innerHTML = `${appbar('Refer a Friend')}<div class="page narrow"><div class="loading">Loading…</div></div>`;
  drawBars();
  const r = await get('/account/refer');
  if (S.page !== 'refer') return;
  const link = `${location.origin}/?ref=${r.code}#signup`;
  const pts = s.loyalty_enabled === '1' ? Number(s.referral_points) || 0 : 0;
  const msg = `I order fruits, vegetables and groceries from ${s.name}. Join with my code ${r.code}: ${link}`;
  view().innerHTML = `${appbar('Refer a Friend')}<div class="page narrow">
    <div class="box refer"><img src="${FE('wrapped-gift')}" alt=""><h2>${pts ? `Get ${pts} points for every friend` : 'Share the shop with friends'}</h2>
      <p class="mut">${pts ? `Your friend signs up with your code. When they make their first purchase, ${pts} loyalty points are added to your account.` : 'Your friend signs up with your code and starts ordering.'}</p>
      <div class="code-box"><span>Your code</span><b>${esc(r.code)}</b><button class="link" id="copyC" type="button">${ico('copy')}Copy</button></div>
      <a class="btn-g wide" target="_blank" rel="noopener" href="https://wa.me/?text=${encodeURIComponent(msg)}">${ico('chat')}Share on WhatsApp</a>
      <button class="btn-o wide" id="shareL" type="button" style="margin-top:10px">${ico('share')}Share link</button>
      <div class="ref-stats"><div><b>${r.joined}</b><span>Friends joined</span></div><div><b>${r.bought}</b><span>Made a purchase</span></div></div></div></div>`;
  $('#copyC').addEventListener('click', async () => { try { await navigator.clipboard.writeText(r.code); toast('Code copied'); } catch (_) { /* ignore */ } });
  $('#shareL').addEventListener('click', async () => {
    try { if (navigator.share) await navigator.share({ title: s.name, text: msg, url: link }); else { await navigator.clipboard.writeText(msg); toast('Message copied'); } } catch (_) { /* closed */ }
  });
}

async function addressesView() {
  S.page = 'addresses';
  view().innerHTML = `${appbar('Saved Addresses')}<div class="page narrow" id="abox"><div class="loading">Loading…</div></div>`;
  drawBars();
  const list = await loadAddresses(true);
  if (S.page !== 'addresses') return;
  $('#abox').innerHTML = `<button class="add-addr" id="newA" type="button">${ico('plus')}Add a new address${ico('right')}</button>
    ${list.length ? `<h3 class="menu-h">Your saved addresses</h3>` : ''}
    ${list.map((a) => `<div class="box adr"><span class="ai">${ico(addrIcon(a.label))}</span><div class="at"><b>${esc(a.label)}${a.is_default ? ' <span class="pill">Default</span>' : ''}${hasPin(a) ? '' : ' <span class="pill red">No map pin</span>'}</b>
      <span>${esc(addrLine(a))}</span><div class="adr-btns">${a.is_default ? '' : `<button class="link" data-def="${a.id}" type="button">Make default</button>`}
      <button class="link" data-ed="${a.id}" type="button">${ico('edit')}Edit</button><button class="link bad" data-del="${a.id}" type="button">${ico('trash')}Delete</button></div></div></div>`).join('')
    || emptyState('package', 'No saved addresses', 'Add your home or work address for faster checkout.')}`;
  $('#newA').addEventListener('click', () => addressSheet({}, () => addressesView()));
  $$('[data-ed]').forEach((b) => b.addEventListener('click', () => addressSheet(list.find((a) => a.id === Number(b.dataset.ed)), () => addressesView())));
  $$('[data-def]').forEach((b) => b.addEventListener('click', async () => { S.addresses = (await post(`/account/addresses/${b.dataset.def}/default`)).addresses; S.me = (await get('/account')).me; toast('Default address changed'); addressesView(); }));
  $$('[data-del]').forEach((b) => b.addEventListener('click', async () => {
    if (!confirm('Delete this address?')) return;
    S.addresses = (await post(`/account/addresses/${b.dataset.del}/delete`)).addresses; S.me = (await get('/account')).me; toast('Address deleted'); addressesView();
  }));
}

// ------------------------------------------------------------------ scan a pack's barcode with the phone camera
async function scan() {
  if (!('BarcodeDetector' in window)) { toast('Scanning works in Chrome on Android. Please type the name.'); return; }
  const c = sheet(`<h2>Scan a barcode</h2><p class="mut small">Point the camera at the barcode on the pack.</p><video autoplay playsinline muted></video>
    <button class="btn-o wide" data-close style="margin-top:14px">Cancel</button>`);
  let stream;
  S.stopScan = () => { if (stream) stream.getTracks().forEach((t) => t.stop()); };
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
    const v = $('video', c);
    v.srcObject = stream;
    const det = new window.BarcodeDetector({ formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128'] });
    const loop = async () => {
      if ($('#sheet').hidden) return;
      const codes = await det.detect(v).catch(() => []);
      if (codes.length) { closeSheet(); location.hash = `#code=${encodeURIComponent(codes[0].rawValue)}`; return; }
      requestAnimationFrame(loop);
    };
    loop();
  } catch (_) { closeSheet(); toast('Camera not available. Please type the name.'); }
}

// ------------------------------------------------------------------ routing
async function loadActive() {
  if (!S.me) { S.active = 0; S.liveOrd = null; S.rateOrd = null; drawBars(); drawLive(); drawHeroAddr(); return; }
  try {
    const [{ orders }] = await Promise.all([get('/account/orders'), S.addresses === null ? loadAddresses().catch(() => []) : null]);
    S.active = orders.filter((o) => OPEN.includes(o.status)).length;
    S.liveOrd = orders.find((o) => OPEN.includes(o.status)) || null;
    // the last order the customer got, while it is not rated (asked on the home page, for two weeks)
    const last = orders.find((o) => o.status === 'done');
    const age = last ? Date.now() - new Date(`${String(last.created_at).replace(' ', 'T')}+05:30`).getTime() : Infinity;
    S.rateOrd = last && (last.rating === null || last.rating === undefined) && age < 14 * 86400000 ? last : null;
  } catch (_) { /* later */ }
  drawBars();
  drawLive();
  drawHeroAddr();
}
// ------------------------------------------------------------------ first visit: log in with one tap, or look around as a guest
// Nobody has to log in to look around; logging in is asked only when the order is placed.
const WELCOME_SKIP = /^#(o=|p=|cart|login|signup|forgot|q=|code=|sec=|cat=|offers|store=|help|orders|new|trending|saved|search|fresh|deals|rewards|account|refer|addresses|editprofile|emaillogin)/;
function welcomeFirst() {
  if (S.me || LS.get('mpc_guest', 0) || WELCOME_SKIP.test(location.hash)) return;
  history.replaceState(null, '', '#welcome');
}
function leaveWelcome(to = '') {
  S.hist = [];
  history.replaceState(null, '', to || location.pathname + location.search);
  route();
}
function welcomeView() {
  S.page = 'welcome';
  ++S.tok;
  const s = S.info.shop;
  view().innerHTML = `<div class="wel">
    <div class="wel-art" aria-hidden="true">${['fruits', 'veg', 'dairy', 'munchies', 'drinks', 'staples', 'exotics', 'biscuits'].filter((k) => has('s', k))
    .map((k) => `<img src="/photos/s/${k}.webp?v=${PV}" alt="" decoding="async">`).join('')}</div>
    <div class="wel-hd"><img class="wel-logo" src="/img/shop-logo.webp?v=3" alt="Madhuram Super Market">
      <h2 class="wel-name">${esc(s.name)}</h2>
      <p>${esc(String(s.tagline || 'Fresh fruits, vegetables and daily needs').replace(/^Supermarket\s*·\s*/i, ''))}</p></div>
    <div class="wel-card">
      <h1>Welcome</h1>
      <p class="mut small">Log in with your mobile number, or look around first. You only need to log in when you place an order.</p>
      <form id="wf" class="wel-form">
        <div class="field"><label>Mobile number</label><input name="phone" inputmode="tel" autocomplete="tel" required placeholder="10-digit mobile number"></div>
        <div class="field"><label>Password</label><input name="password" type="password" autocomplete="current-password" required></div>
        <div id="werr"></div>
        <button class="btn-g wide">Log in</button>
      </form>
      <div class="wel-or"><span>or</span></div>
      <button class="btn-o wide wel-guest" type="button" id="wguest">${ico('user')}Continue as guest</button>
      <p class="wel-new small">New here? <a href="#signup" class="okc" id="wsign">Create an account</a> · <a href="#forgot" class="okc" id="wforgot">Forgot password?</a></p>
    </div></div>`;
  drawBars();
  const f = $('#wf');
  $('#wguest').addEventListener('click', () => { LS.set('mpc_guest', Date.now()); leaveWelcome(); });
  $('#wsign').addEventListener('click', () => { LS.set('mpc_guest', Date.now()); S.after = '#'; });
  $('#wforgot').addEventListener('click', () => { LS.set('mpc_guest', Date.now()); });
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = $('button', f); btn.disabled = true;
    $('#werr').innerHTML = '';
    try {
      const r = await post('/account/login', { phone: f.phone.value, password: f.password.value });
      S.me = r.me; S.addresses = null;
      toast(`Welcome, ${r.me.name}!`);
      leaveWelcome();
      loadActive();
    } catch (ex) { $('#werr').innerHTML = `<div class="err">${esc(ex.message)}</div>`; } finally { btn.disabled = false; }
  });
}

// ------------------------------------------------------------------ tools for AI agents in the browser (WebMCP)
// An agent working in this page (with the customer) can search the products available now, read the sections and the shop's
// details, put products in the basket and read the basket. Placing the order stays with the customer (Place order).
// Registered on page load with document.modelContext / navigator.modelContext when the browser offers it.
(function agentTools() {
  const hosts = [...new Set([document.modelContext, navigator.modelContext].filter((m) => m && typeof m.registerTool === 'function'))];
  if (!hosts.length) return;
  const reply = (data) => ({ content: [{ type: 'text', text: typeof data === 'string' ? data : JSON.stringify(data) }] });
  const info = async () => S.info || get('/info');
  const item = (it) => ({ id: it.id, name: it.name, price_inr: Number(it.price), unit: it.unit === 'kg' ? 'per kg' : 'each',
    mrp_inr: it.mrp && Number(it.mrp) > Number(it.price) ? Number(it.mrp) : undefined, in_stock: !!it.in_stock, url: `${location.origin}/#p=${it.id}` });
  const RO = { readOnlyHint: true };
  const tools = [
    { name: 'search_products', description: 'Search the products this shop can sell online now (vegetables, fruits, dairy, groceries, household items), in English or Tamil. '
      + 'Returns id, name, current price in Indian rupees (per kg for loose items, else each), MRP and a link.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'What to look for, e.g. "tomato", "toor dal", "milk"' },
      limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many products (default 20)' } }, required: ['query'] },
    annotations: RO,
    async execute({ query = '', limit = 20 } = {}) {
      const q = String(query).trim().slice(0, 80);
      if (!q) return reply('Give a product name to search for.');
      const { items } = await get(`/items?q=${encodeURIComponent(q)}&limit=${Math.min(Math.max(Math.trunc(Number(limit)) || 20, 1), 50)}`);
      return reply({ products: remember(items).filter((i) => i.in_stock).map(item) });
    } },
    { name: 'list_categories', description: 'List the shop\'s sections that have products available online now, with how many products each has.',
      inputSchema: { type: 'object', properties: {} }, annotations: RO,
      async execute() {
        const i = await info();
        return reply({ sections: (i.sections || []).map((x) => ({ key: x.key, name: x.name, products: x.count, url: `${location.origin}/#sec=${x.key}` })) });
      } },
    { name: 'get_shop_info', description: 'The shop\'s name, address, phone, online order hours, the next time slots, delivery charge and minimum order.',
      inputSchema: { type: 'object', properties: {} }, annotations: RO,
      async execute() {
        const i = await info();
        const s = i.shop || {};
        return reply({ name: s.name, address: s.address, phone: s.phone, online_orders: s.online_enabled === '1', slots_from: s.online_open, slots_to: s.online_close,
          home_delivery: s.online_delivery === '1' ? { by: 'Rapido parcel rider; pay the Rapido fee to the rider', minimum_fare_inr: Number(s.rapido_min_fare) || 0,
            minimum_fare_km: Number(s.rapido_min_km) || 0, per_km_after_inr: Number(s.rapido_per_km) || 0, max_kg: Number(s.rapido_max_kg) || 20,
            payment: 'UPI after ordering', minimum_order_inr: Number(s.online_min_order) || 0 } : null,
          next_slots: (i.slots || []).flatMap((d) => d.slots.map((x) => `${d.label} ${x.l}`)).slice(0, 6),
          pages: { about: `${location.origin}/about`, contact: `${location.origin}/contact`, terms: `${location.origin}/terms`, privacy: `${location.origin}/privacy` } });
      } },
    { name: 'add_to_basket', description: 'Put a product in the customer\'s basket on this page (it does not place the order). '
      + 'quantity: pieces, or kilograms for products sold by weight (e.g. 0.5). Use an id from search_products.',
    inputSchema: { type: 'object', properties: { product_id: { type: 'integer', description: 'The product id from search_products' },
      quantity: { type: 'number', exclusiveMinimum: 0, description: 'Pieces, or kg for loose items (default: one piece or 250 g)' } }, required: ['product_id'] },
    async execute({ product_id: id, quantity } = {}) {
      let it = S.items.get(Number(id));
      if (!it) { const r = await get(`/items?ids=${Number(id) || 0}`); remember(r.items || []); it = S.items.get(Number(id)); }
      if (!it || !it.in_stock) return reply('That product cannot be ordered now.');
      const q = Number(quantity) > 0 ? Number(quantity) : step(it);
      if (it.unit !== 'kg' && q % 1) return reply(`${it.name} is sold by the piece: use a whole number.`);
      setQty(it, (S.cart[it.id] || 0) + q);
      const c = cartSums();
      return reply(`${it.name}: ${fmtQ(S.cart[it.id] || 0, it)} in the basket. The basket has ${c.n} item(s), about ${rs(c.total)}. `
        + `The customer places the order on the basket page: ${location.origin}/#cart`);
    } },
    { name: 'view_basket', description: 'Read the customer\'s basket on this page: the products, quantities and the approximate total.',
      inputSchema: { type: 'object', properties: {} }, annotations: RO,
      async execute() {
        const lines = Object.entries(S.cart).map(([id, q]) => { const it = S.items.get(Number(id)); return it ? { id: it.id, name: it.name, quantity: fmtQ(q, it), amount_inr: lineP(it, q) / 100 } : null; }).filter(Boolean);
        return reply({ items: lines, total_inr: cartSums().total / 100, place_order: `${location.origin}/#cart` });
      } },
  ];
  for (const mc of hosts) {
    for (const t of tools) {
      try { const r = mc.registerTool(t); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch (_) { /* this browser does not allow it here */ }
    }
  }
}());

// ------------------------------------------------------------------ updates: the installed app and open pages load a new version
// by themselves. They ask the server which version it has (every 5 minutes and when the customer comes back to the app). The new
// version loads while the customer is away from the app, when they come back, or when they move to another page; never in the
// middle of the basket, signing in, an address or an open sheet. The basket is kept on the phone, so nothing is lost.
const SHOP_V = (document.currentScript && new URL(document.currentScript.src, location.href).searchParams.get('v')) || '';
const UPD = { ready: '', state: '' };
function updQuiet() {
  const a = document.activeElement;
  return !['cart', 'auth', 'welcome', 'addresses', 'account', 'editprofile'].includes(S.page) && !(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))
    && !(document.getElementById('sheet') && !document.getElementById('sheet').hidden);
}
async function shopUpdateNow() {
  sessionStorage.setItem('mpc_updated_to', UPD.ready);           // once per version: never a reload loop on a slow line
  try { await fetch('/', { cache: 'no-store' }); } catch (_) { /* load it anyway */ }
  location.reload();
}
async function shopCheckUpdate() {
  if (!SHOP_V || UPD.ready) { drawShopVer(); return; }
  try {
    const r = await fetch('/api/shop/version', { cache: 'no-store' });
    if (r.ok) {
      const { v } = await r.json();
      UPD.state = v && v !== SHOP_V ? 'old' : 'ok';
      if (UPD.state === 'old') {
        UPD.ready = v;
        if (navigator.serviceWorker) navigator.serviceWorker.getRegistration().then((g) => g && g.update()).catch(() => {});
      }
    } else if (!UPD.state) UPD.state = 'off';
  } catch (_) { UPD.state = 'off'; }             // no internet: try again later
  drawShopVer();
}
// the up-to-date check (Profile and Help pages): green = this app has the newest version, red = not up to date (tap to update)
function drawShopVer() {
  const el = document.getElementById('shopver');
  if (!el) return;
  const st = UPD.ready ? 'old' : UPD.state;
  el.innerHTML = `<span>App version ${esc(SHOP_V || '-')}</span>${st === 'old' ? `<button type="button" class="vchip old" data-upd>${ico('alert')}Not up to date · Tap to update</button>`
    : st === 'ok' ? `<span class="vchip ok">${ico('check')}Up to date</span>` : `<span class="vchip">${st === 'off' ? 'Cannot check (no internet)' : 'Checking…'}</span>`}`;
  const b = el.querySelector('[data-upd]');
  if (b) b.addEventListener('click', shopUpdateNow);
}
function shopMaybeUpdate() {
  if (UPD.ready && sessionStorage.getItem('mpc_updated_to') !== UPD.ready && updQuiet()) shopUpdateNow();
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden') shopMaybeUpdate();
  else shopCheckUpdate().then(shopMaybeUpdate);
});
window.addEventListener('hashchange', shopMaybeUpdate);
setTimeout(shopCheckUpdate, 10000);
setInterval(() => { if (document.visibilityState === 'visible') shopCheckUpdate(); }, 300000);

// ------------------------------------------------------------------ the shop as an app on the phone or PC ("Get the app")
const INST = { ev: null };
const standalone = () => (window.matchMedia && matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true;
const isIOS = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const canInstall = () => !standalone() && !!(INST.ev || isIOS());
function installSetup() {
  if ('serviceWorker' in navigator && location.pathname === '/' && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('/shop-sw.js').catch(() => {});
  }
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); INST.ev = e; drawInstall(); });
  window.addEventListener('appinstalled', () => { INST.ev = null; drawInstall(); toast('Installed. Open Madhuram from your home screen.'); });
}
async function install() {
  if (INST.ev) {
    const ev = INST.ev;
    INST.ev = null;
    ev.prompt();
    await ev.userChoice.catch(() => null);
    drawInstall();
    return;
  }
  if (isIOS()) {
    sheet(`<h2>Add Madhuram to your iPhone</h2><ol class="ios-steps">
      <li>Tap the <b>Share</b> button <span class="ios-i">${ico('share')}</span> at the bottom of Safari.</li>
      <li>Scroll and tap <b>Add to Home Screen</b>.</li><li>Tap <b>Add</b>. Madhuram opens like an app from your home screen.</li></ol>
      <button class="btn-g wide" data-close>OK</button>`);
    return;
  }
  toast('Open this page in Chrome or Edge to install the app.');
}
function drawInstall() {
  const on = canInstall();
  const pc = $('#pcInst');
  if (pc) pc.hidden = !on;
  const c = $('#instCard');
  if (c) c.hidden = !on || Date.now() - Number(LS.get('mpc_inst_x', 0)) < 14 * 86400000;
  $$('[data-install]').forEach((b) => { b.hidden = !on; });
}
const instCard = () => `<div class="inst-card" id="instCard" hidden><img src="/img/shop-icon-192.png?v=3" alt="" width="44" height="44">
  <div class="ic-t"><b>Get the Madhuram app</b><span>Order faster, right from your home screen</span></div>
  <button class="ic-go" type="button" data-install-go>Install</button><button class="ic-x" type="button" aria-label="Not now" data-install-x>${ico('x')}</button></div>`;
function bindInstall(root = document) {
  $$('[data-install-go]', root).forEach((b) => b.addEventListener('click', install));
  $$('[data-install-x]', root).forEach((b) => b.addEventListener('click', () => { LS.set('mpc_inst_x', Date.now()); drawInstall(); }));
  drawInstall();
}

const NEEDS_LOGIN = ['#refer', '#addresses', '#editprofile'];
async function route() {
  const h = decodeURIComponent(location.hash);
  if (S.hist.length > 1 && S.hist[S.hist.length - 2] === location.hash) S.hist.pop();
  else if (S.hist[S.hist.length - 1] !== location.hash) S.hist.push(location.hash);
  if (!$('#sheet').hidden) closeSheet();
  ++S.tok; ++S.rtok;
  clearInterval(S.bnrTimer);
  clearInterval(S.hintTimer);
  S.detBar = null;
  window.scrollTo(0, 0);
  if ($('#toTop')) $('#toTop').hidden = true;
  if (!h.startsWith('#q=') && document.activeElement !== $('#pcq')) $('#pcq').value = '';
  try {
    if (NEEDS_LOGIN.includes(h) && !S.me) { needLogin(); return; }
    if (h === '#welcome') { if (S.me) leaveWelcome(); else welcomeView(); return; }
    if (h.startsWith('#o=')) await trackView(h.slice(3));
    else if (h === '#orders') await ordersView();
    else if (h === '#account') (S.me ? accountView() : authView('login'));
    else if (['#login', '#signup', '#forgot', '#emaillogin'].includes(h)) (S.me && h !== '#forgot' ? accountView() : authView(h.slice(1)));
    else if (h === '#help') helpView();
    else if (h === '#rewards') rewardsView();
    else if (h === '#editprofile') editProfileView();
    else if (h === '#fresh' || h.startsWith('#fresh=')) await freshView(h.slice(7));
    else if (h === '#deals' || h.startsWith('#deals=')) await dealsView(Number(h.slice(7)) || 0);
    else if (h === '#refer') await referView();
    else if (h === '#addresses') await addressesView();
    else if (h === '#cart') await cartView();
    else if (h === '#cats') catsView();
    else if (h === '#offers') await listView({ only: 'offers' });
    else if (h === '#saved') await listView({ saved: true });
    else if (h === '#new') await listView({ fresh: true });
    else if (h === '#trending') await listView({ trending: true });
    else if (h.startsWith('#store=')) await listView({ store: Number(h.slice(7)) || 0 });
    else if (h.startsWith('#sec=')) await listView({ sec: h.slice(5) });
    else if (h.startsWith('#cat=')) await listView({ cat: h.slice(5) });
    else if (h.startsWith('#p=')) await detailView(Number(h.slice(3)));
    else if (h === '#search') await searchView('');
    else if (h.startsWith('#q=')) await searchView(h.slice(3));
    else if (h.startsWith('#code=')) await searchView('', h.slice(6));
    else await homeView();
  } catch (e) {
    if (e.status === 401) { S.me = null; needLogin(); return; }
    view().innerHTML = `${appbar('')}<div class="page">${emptyState('package', 'Something went wrong', e.message, '<a class="btn-o" href="#">Go to home</a>')}</div>`;
  }
  drawBars();
}

// ------------------------------------------------------------------ start
// The shop opens at once from what this phone saw last time; the shop's newest details replace it a moment later (usually
// while the opening screen is still showing). A first visit waits for the shop's answer: everything is asked at the same time.
function applyInfo() {
  const s = S.info.shop;
  document.title = `${s.name} | Order online`;
  $('#pcName').textContent = s.name;
}
let begun = false;
async function begin() {
  applyInfo();
  fillIcons();
  if (!S.mode) S.mode = S.info.shop.online_delivery === '1' ? 'delivery' : 'pickup';
  setMode(S.mode, true);
  if (!begun) { begun = true; listen(); }
  welcomeFirst();
  await route();
  drawInstall();
  if (window.Splash) Splash.done();
}
(async () => {
  const ref = new URLSearchParams(location.search).get('ref');
  if (ref && /^[A-Za-z0-9]{4,12}$/.test(ref)) LS.set('mpc_ref', ref.toUpperCase());
  installSetup();
  const saved = LS.get(INFO_KEY, null);
  const infoP = get('/info');
  const acctP = get('/account').catch(() => null);
  // prices in the basket always come from the shop, never from what was saved on the phone
  const cartP = refreshCart();
  if (saved && saved.shop && saved.sections) {
    S.info = saved;
    try { meNow = LS.get(ME_KEY, null); } catch (_) { meNow = null; }
    await begin();
    const [fresh, acct] = await Promise.all([infoP.catch(() => null), acctP]);
    let redo = false;
    let meChanged = false;
    if (fresh) {
      try { LS.set(INFO_KEY, fresh); } catch (_) { /* storage full */ }
      if (JSON.stringify(fresh) !== JSON.stringify(saved)) { S.info = fresh; applyInfo(); redo = true; }
    }
    if (acct) {
      if (JSON.stringify(acct.me || null) !== JSON.stringify(S.me)) { redo = true; meChanged = true; }
      S.me = acct.me; S.sms = acct.sms; S.emailCodes = !!acct.email_codes;
    }
    if (redo && (['home', 'cats', 'account', 'welcome', 'rewards', 'fresh', 'deals'].includes(S.page) || (meChanged && ['auth', 'orders', 'help'].includes(S.page)))) route();
    else drawBars();
  } else {
    try {
      const [fresh, acct] = await Promise.all([infoP, acctP]);
      S.info = fresh;
      try { LS.set(INFO_KEY, fresh); } catch (_) { /* storage full */ }
      if (acct) { S.me = acct.me; S.sms = acct.sms; S.emailCodes = !!acct.email_codes; }
    } catch (e) {
      view().innerHTML = `<div class="page">${emptyState('package', 'Could not open the shop', e.message, '<a class="btn-o" href="/">Try again</a>')}</div>`;
      if (window.Splash) Splash.done();
      return;
    }
    await begin();
  }
  await cartP;
  if (S.page === 'cart') cartView(); else drawBars();
  loadActive();
})();
function listen() {
  $('#pcLoc').addEventListener('click', () => modeSheet().catch((x) => toast(x.message)));
  $('#pcInst').addEventListener('click', install);
  let t;
  $('#pcq').addEventListener('input', (e) => {
    clearTimeout(t);
    const v = e.target.value.trim();
    t = setTimeout(() => {
      if (S.page === 'search' && S.runSearch) { history.replaceState(null, '', v ? `#q=${encodeURIComponent(v)}` : '#search'); S.hist[S.hist.length - 1] = location.hash; S.runSearch(v); }
      else if (v.length >= 2) location.hash = `#q=${encodeURIComponent(v)}`;
    }, 300);
  });
  $('#pcq').addEventListener('keydown', (e) => { if (e.key === 'Enter') addRecent(e.target.value); });
  window.addEventListener('hashchange', route);
  let lastY = 0;
  window.addEventListener('scroll', () => {
    const y = window.scrollY;
    document.body.classList.toggle('scrolled', y > 70);
    const b = $('#toTop');
    if (b) {
      if (y < 900 || !CB_PAGES.includes(S.page)) b.hidden = true;
      else if (y < lastY - 6) b.hidden = false;
      else if (y > lastY + 6) b.hidden = true;
    }
    lastY = y;
  }, { passive: true });
  // a photo that cannot be loaded (missing on the server) shows the product's picture instead of a broken image
  document.addEventListener('error', (e) => {
    const t = e.target;
    if (!t || t.tagName !== 'IMG' || !t.dataset.fb || t.dataset.fbDone) return;
    t.dataset.fbDone = '1';
    t.classList.remove('ph', 'prod', 'real');
    t.classList.add('art');
    t.src = t.dataset.fb;
  }, true);
}
