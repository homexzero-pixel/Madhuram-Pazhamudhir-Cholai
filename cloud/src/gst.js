'use strict';
// GST returns made from the bills.
//
// GSTR-1 (what the shop sold in a month) in the GST portal's own tables and order, every sale and return put where the
// GST rules say; the GSTR-3B figures that follow from it; and the two files the GST system takes:
//   JSON  – GST portal: Returns Dashboard → GSTR-1 → Prepare offline → Upload. Same format as the GST Offline Tool
//           (version GST3.2.4) writes: empty tables left out, buyer names left out, HSN split B2B / B2C (from May 2025).
//   Excel – the Offline Tool's "GSTR1 Excel Workbook Template" V2.2: the same sheets in the same order, the summary in
//           rows 1-3, the column names in row 4 and the data from row 5 (the tool skips three rows and reads row 4).
//
// Where each sale goes:
//   bill of a customer with a GSTIN (kept on the bill) ............ B2B (table 4A), one invoice with a line per GST rate
//   every other bill, taxable lines .................................. B2C Others (table 7), one line per GST rate
//   exempt / nil-rated / non-GST lines (fresh vegetables, fruits…) .. Nil rated, exempted and non-GST (table 8)
//   returns (credit notes) on B2B bills ............................... Credit / debit notes, registered (table 9B)
//   returns on other bills ............................................ taken off table 7 / table 8 (reported net)
//   every line by HSN, GST rate and unit (B2B and B2C apart) ......... HSN summary (table 12)
//   bill numbers and credit note numbers ............................. Documents issued (table 13)
// The shop sells over the counter and delivers within its own state, so every sale is intra-state (CGST + SGST, place of
// supply = the shop's state): B2C (Large), exports, advances and e-commerce operator tables have nothing to report.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const db = require('./db');
const settings = require('./settings');
const xlsx = require('./xlsx');
const { paise, milli, rs, nowIST, todayIST, UserError } = require('./money');

// ------------------------------------------------------------------ the GST system's lists (the Offline Tool's master sheet)
const STATES = {
  '01': 'Jammu & Kashmir', '02': 'Himachal Pradesh', '03': 'Punjab', '04': 'Chandigarh', '05': 'Uttarakhand', '06': 'Haryana', '07': 'Delhi',
  '08': 'Rajasthan', '09': 'Uttar Pradesh', 10: 'Bihar', 11: 'Sikkim', 12: 'Arunachal Pradesh', 13: 'Nagaland', 14: 'Manipur', 15: 'Mizoram',
  16: 'Tripura', 17: 'Meghalaya', 18: 'Assam', 19: 'West Bengal', 20: 'Jharkhand', 21: 'Odisha', 22: 'Chhattisgarh', 23: 'Madhya Pradesh',
  24: 'Gujarat', 25: 'Daman & Diu', 26: 'Dadra & Nagar Haveli & Daman & Diu', 27: 'Maharashtra', 29: 'Karnataka', 30: 'Goa', 31: 'Lakshdweep',
  32: 'Kerala', 33: 'Tamil Nadu', 34: 'Puducherry', 35: 'Andaman & Nicobar Islands', 36: 'Telangana', 37: 'Andhra Pradesh', 38: 'Ladakh',
  97: 'Other Territory',
};
const RATES = [0, 0.1, 0.25, 1, 1.5, 3, 5, 6, 7.5, 12, 18, 28, 40];
const UQC = { kg: 'KGS-KILOGRAMS', pcs: 'PCS-PIECES' };      // our two units; services (HSN 99…) have no quantity: NA
const UQC_LIST = ['BAG-BAGS', 'BAL-BALE', 'BDL-BUNDLES', 'BKL-BUCKLES', 'BOU-BILLION OF UNITS', 'BOX-BOX', 'BTL-BOTTLES', 'BUN-BUNCHES', 'CAN-CANS',
  'CBM-CUBIC METERS', 'CCM-CUBIC CENTIMETERS', 'CMS-CENTIMETERS', 'CTN-CARTONS', 'DOZ-DOZENS', 'DRM-DRUMS', 'GGK-GREAT GROSS', 'GMS-GRAMMES',
  'GRS-GROSS', 'GYD-GROSS YARDS', 'KGS-KILOGRAMS', 'KLR-KILOLITRE', 'KME-KILOMETRE', 'LTR-LITRES', 'MLT-MILILITRE', 'MTR-METERS', 'MTS-METRIC TON',
  'NOS-NUMBERS', 'PAC-PACKS', 'PCS-PIECES', 'PRS-PAIRS', 'QTL-QUINTAL', 'ROL-ROLLS', 'SET-SETS', 'SQF-SQUARE FEET', 'SQM-SQUARE METERS',
  'SQY-SQUARE YARDS', 'TBS-TABLETS', 'TGM-TEN GROSS', 'THD-THOUSANDS', 'TON-TONNES', 'TUB-TUBES', 'UGS-US GALLONS', 'UNT-UNITS', 'YDS-YARDS', 'OTH-OTHERS'];
const DOC_TYPES = ['Invoices for outward supply', 'Invoices for inward supply from unregistered person', 'Revised Invoice', 'Debit Note', 'Credit Note',
  'Receipt Voucher', 'Payment Voucher', 'Refund Voucher', 'Delivery Challan for job work', 'Delivery Challan for supply on approval',
  'Delivery Challan in case of liquid gas', 'Delivery Challan in case other than by way of supply (excluding at S no. 9 to 11)'];
// table 8 rows: JSON code, the Offline Tool's wording (its order), the portal's wording (the portal lists them in PORTAL_NIL order)
const NIL_ROWS = [
  ['INTRB2B', 'Inter-State supplies to registered persons', 'Inter-state supplies to registered person'],
  ['INTRAB2B', 'Intra-State supplies to registered persons', 'Intra-state supplies to registered person'],
  ['INTRB2C', 'Inter-State supplies to unregistered persons', 'Inter-state supplies to unregistered person'],
  ['INTRAB2C', 'Intra-State supplies to unregistered persons', 'Intra-state supplies to unregistered person'],
];
const PORTAL_NIL = ['INTRB2B', 'INTRB2C', 'INTRAB2B', 'INTRAB2C'];
const VERSION = 'GST3.2.4';                                   // the Offline Tool version whose JSON this matches
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MON3 = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const stateCode = (gstin) => String(gstin || '').slice(0, 2);
const posText = (code) => `${code}-${STATES[code] || ''}`;
const num = (p) => Math.round(p) / 100;                       // paise → rupees as a JSON number (1234.5)
const qty2 = (m) => Math.round(m / 10) / 100;                 // grams / thousandths → quantity with 2 decimals (portal rule)
const rateNum = (r) => Number(Number(r).toFixed(2));          // '5.00' → 5
const itemNum = (rt) => Math.round(rt * 100) + 1;             // the Offline Tool numbers a B2B line rate×100+1 (5 % → 501)
const dmy = (d) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;                         // JSON: 05-11-2026
const dMonY = (d) => `${d.slice(8, 10)}-${MON3[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}`;     // Excel: 05-Nov-2026
const ymd = (v) => (v instanceof Date ? v.toISOString() : String(v || '')).slice(0, 10);

// ------------------------------------------------------------------ GSTIN check (as the GST Offline Tool checks it)
const CP = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
function gstinCheckChar(first14) {
  let factor = 2;
  let sum = 0;
  for (let i = first14.length - 1; i >= 0; i -= 1) {
    const d = factor * CP.indexOf(first14[i]);
    factor = factor === 2 ? 1 : 2;
    sum += Math.floor(d / 36) + (d % 36);
  }
  return CP[(36 - (sum % 36)) % 36];
}
const GSTIN_FORMS = [
  /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z][Z1-9A-J][0-9A-Z]$/,     // a registered business
  /^[0-9]{4}[A-Z]{3}[0-9]{5}[UO]N[A-Z0-9]$/,                      // UIN: embassies, UN bodies
  /^[0-9]{2}[A-Z]{4}[A-Z0-9][0-9]{4}[A-Z][1-9A-Z]D[0-9A-Z]$/,      // TDS deductor (government)
  /^[0-9]{4}[A-Z]{3}[0-9]{5}NR[0-9A-Z]$/,                         // non-resident taxable person
];
function gstinProblem(value) {
  const g = String(value || '').replace(/\s/g, '').toUpperCase();
  if (g.length !== 15) return 'A GSTIN has 15 letters and digits.';
  if (!GSTIN_FORMS.some((re) => re.test(g))) return `${g} is not a GSTIN (2-digit state code, then the PAN, …).`;
  if (gstinCheckChar(g.slice(0, 14)) !== g[14]) return `${g} is not a valid GSTIN (its last character does not match). Copy it from the customer's GST bill or certificate.`;
  return null;
}

// ------------------------------------------------------------------ HSN codes: the GST portal's own list (taken from the Offline Tool)
let MASTER = null;
function hsnList() {
  if (!MASTER) MASTER = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'data', 'hsn.json.gz'))).toString('utf8'));
  return MASTER;
}
// the portal's master copies two headings' text from their neighbours; show the tariff's own words for these
const NAME_FIX = {
  3307: 'PRE-SHAVE, SHAVING OR AFTER-SHAVE PREPARATIONS, PERSONAL DEODORANTS, BATH PREPARATIONS, DEPILATORIES AND OTHER PERFUMERY, COSMETIC OR TOILET PREPARATIONS (INCLUDING AGARBATTI), NOT ELSEWHERE SPECIFIED; PREPARED ROOM DEODORISERS',
  8539: 'ELECTRIC FILAMENT OR DISCHARGE LAMPS, INCLUDING SEALED BEAM LAMP UNITS AND ULTRA-VIOLET OR INFRA-RED LAMPS; ARC LAMPS; LIGHT-EMITTING DIODE (LED) LIGHT SOURCES',
};
const hsnName = (code) => (Object.prototype.hasOwnProperty.call(hsnList(), code) ? NAME_FIX[code] || hsnList()[code] : null);
// why the portal would refuse this HSN (null = fine). Up to ₹5 crore turnover a year: at least 4 digits; above: 6.
function hsnProblem(code, minDigits = 4) {
  code = String(code || '').trim();
  if (!code) return 'No HSN code';
  if (!/^\d+$/.test(code)) return 'An HSN code has digits only';
  if (code.length < minDigits) return `HSN needs at least ${minDigits} digits`;
  if (code.length > 8) return 'An HSN code has at most 8 digits';
  if (hsnName(code) === null) return 'Not in the GST portal\'s HSN list';
  return null;
}
// codes starting with these digits, or whose description has all these words (like the portal's HSN box)
function hsnSearch(text, limit = 25) {
  const q = String(text || '').trim().toUpperCase().slice(0, 60);
  if (q.length < 2) return [];
  const m = hsnList();
  let codes;
  if (/^\d+$/.test(q)) codes = Object.keys(m).filter((c) => c.length >= 4 && c.startsWith(q));
  else {
    const words = q.split(/[^A-Z0-9]+/).filter((w) => w.length >= 2).map((w) => new RegExp(`(^|[^A-Z0-9])${w}`));   // word starts: RICE, not liquoRICE
    if (!words.length) return [];
    codes = Object.keys(m).filter((c) => c.length >= 4 && words.every((re) => re.test(hsnName(c).toUpperCase())));
  }
  codes.sort((a, b) => a.length - b.length || a.localeCompare(b));
  return codes.slice(0, limit).map((c) => ({ hsn: c, name: hsnName(c) }));
}

// ------------------------------------------------------------------ suggestions for products without an HSN or GST type
// From the product's name and category: common supermarket goods → the 4-digit HSN heading. Only a suggestion: the owner
// sees the code's description and saves it (GSTR-1 table 12 is the shop's own declaration). The lists are tried in order
// and the first match wins: what the product is (a pickle, a soap) beats what it is made of (mango, coconut), and the
// shelf's category comes in between, because the shop's categories are shelves and hold some odd goods.
const FOOD_HINTS = [
  [/ice ?cream|kulfi/, '2105'],
  [/milk ?shake|\bshake\b|with (boost|horlicks|complan|bournvita)|smoothie|soft drink|\bcola\b|pepsi|sprite|\bfanta\b|thums ?up|7 ?up|maaza|frooti|\bslice\b|\bsoda\b|energy drink|red ?bull|nimbooz|\bappy\b|nannari|rose milk|badam milk|paper ?boat/, '2202'],
  [/bisleri|kinley|aquafina|mineral water|drinking water|packaged water/, '2201'],
  [/juice/, '2009'], [/pickle|oorugai|thokku/, '2001'],
  [/ketchup|sauce|rice paste|ginger garlic|garlic paste|ginger paste|tamarind paste|puli[yo]+gare|gravy mix|chutney/, '2103'],
  [/vinegar/, '2209'], [/\bjam\b/, '2007'], [/peanut butter/, '2008'], [/fresh cream/, '0401'],
  [/jamun mix|dosa mix|idl[iy] mix|vada mix|cake mix|instant mix|ready mix|rava dosa|rava idl[iy]|payasam mix/, '1901'],
  [/noodle|pasta|macaroni|vermicell?i|semiya|seviyan|\bmaggi\b|yippee/, '1902'],
  [/corn ?flakes|chocos|muesli|\bpoha\b|\baval\b|corn puffs?|puffed rice|\bpori\b/, '1904'], [/\boats\b/, '1104'],
  [/biscuit|cookie|cake|rusk|bread|wafer|khari|macaroon|papad|appalam|sandwich|burger|pizza|\bpuffs?\b|bikis|bourbon|\bmarie\b|mari ?gold|dark fantasy|choco ?chips?|good ?day|oreo|hide ?(&|and)? ?seek|parle-?g|sun ?feast|krack ?jack|monaco|\bbuns?\b/, '1905'],
  [/chocolate|cocoa|choco|dairy milk|\bsilk\b|kit ?kat|munch|5 ?star|kinder|\bperk\b|eclairs?|\bgems\b|snickers|bournville/, '1806'],
  [/horlicks|boost|complan|bourn ?vita|\bmilo\b|health drink|\bmalt|cerelac|lactogen|nestum|pediasure|protinex/, '1901'],
  [/candy|lollipop|toffee|chewing gum|bubble gum|\bpolo\b|mentos|center ?fresh|happydent|soan ?papdi/, '1704'],
  [/potato chips|\blays\b|bingo|pringles|\bchips\b/, '2005'],
  [/namkeen|mixture|murukk?u|pakk?oda|bhujia|kurkure|tattai|thattai|chakli|snacks?\b|time ?pass|vadam|vathal|fryums|mithai|sweets?\b|laddu|halwa|mysore ?pak|\bjamun\b|jalebi|jilebi|burfi|peda|\bkova\b|badam mix|badam drink|\btang\b|rasna/, '2106'],
  [/\bghee\b|\bnei\b/, '0405'], [/paneer|cheese/, '0406'],
  [/curd|yog(h)?urt|\bdahi\b|thayir|butter ?milk|\bmor\b|lassi/, '0403'], [/milk powder|dairy whitener|everyday/, '0402'],
  [/honey/, '0409'], [/\btea\b|\bchai\b|tea powder|tea dust/, '0902'], [/coffee|\bbru\b|nescafe/, '0901'],
  [/\bsalt\b|namak|\buppu\b/, '2501'], [/glucose|glucon/, '1702'],
  [/sugar ?cane|karumbu/, '1212'], [/sugar|sarkk?arai|jag+[ae]r+y|vellam|karupatti|kalkandu/, '1701'],
  [/asafoetida|\bhing\b|perungayam|\bkayam\b/, '1301'],
  [/garam masala|masala|curry powder|sambar powder|rasam powder|biri?yani powder|turmeric|haldi|manjal|fenugreek|\bmethi\b|vendhayam/, '0910'],
  [/chil+[iy] powder|red chil+[iy]|dry chil+[iy]|vara milagai|pepper|milagu/, '0904'],
  [/jeera|cumin|seeragam|coriander (seed|powder)|dhania|\bmalli\b|sombu|fennel|saunf/, '0909'], [/cardamom|elaichi|elakkai/, '0908'],
  [/\bcloves?\b|lavang|krambu/, '0907'], [/cinnamon|pattai/, '0906'],
];
const CARE_HINTS = [
  [/harpic|phenyl|lizol|toilet cleaner|floor cleaner|colin|\bvim\b|\bpril\b|\bexo\b|dish ?wash|detergent|\bsurf\b|ariel|\btide\b|\brin\b|\bwheel\b|ghadi|henko|washing (powder|liquid)|fabric|cleaner|odopic/, '3402'],
  [/soap|lifebuoy|\blux\b|santoor|medimix|hamam|cinthol|\bpears\b|hand ?wash|body ?wash|face ?wash|margo|mysore sandal|chandrika/, '3401'],
  [/shampoo|conditioner|hair ?oil|hair dye|hair colou?r|henna|mehendi|hair gel|hair cream|clinic plus|sunsilk|parachute|dabur amla|indulekha|kesh ?king/, '3305'],
  [/tooth ?paste|colgate|pepsodent|close ?up|sensodyne|dabur red|meswak|mouth ?wash|tooth ?powder/, '3306'],
  [/tooth ?brush|oral-?b|\bbrush\b|broom|\bmop\b/, '9603'],
  [/shav(e|ing) (lotion|cream|foam|gel)|\bfoam\b|after ?shave|agarbat+i|incense|dhoop|sambrani|sambarani|dasa?angam|perfume|\bdeo\b|deodorant|body spray|room spray|freshener|odonil|\bveet\b|hair remov/, '3307'],
  [/blade|razor|gillette|shaver|7 ?o.?clock/, '8212'],
  [/sanitary|napkin|diaper|whisper|stayfree|huggies|pampers|mamy ?poko|(\b|\d)pads?\b/, '9619'],
  [/talc|face cream|cold cream|fairness|lotion|\blip ?(balm|stick|gloss|care)|kajal|kumkum|face pack|vaseline|sunscreen|moisturi|pond'?s|fair ?(&|and)? ?lovely|glow ?(&|and)? ?lovely|nivea|boro ?plus|\bcream\b/, '3304'],
  [/\bpaste\b/, '3306'],
  [/camphor|karpooram|karpuram/, '2914'], [/candle/, '3406'], [/match ?box|theepetti|\bmatches\b/, '3605'],
  [/mosquito|all ?out|good ?knight|mortein|repellent|\bcoil\b|\bhit\b|cockroach/, '3808'],
  [/tissue/, '4818'], [/batter(y|ies)|eveready|duracell/, '8506'], [/\bbulb\b|led lamp/, '8539'],
];
// shelves (categories) whose goods are mostly of one kind
const CAT_HINTS = [
  [/soap|hand ?wash|body ?wash|face ?wash/, '3401'], [/shampoo|hair ?oil/, '3305'], [/face cream|talc|\blip|face splash|cream/, '3304'],
  [/paste|mouth ?wash/, '3306'], [/tooth ?brush|shave brush/, '9603'], [/body spray|room spray|spray|shave lotion|shaving lotion|shaving cream|shaving items/, '3307'],
  [/blade|razor/, '8212'], [/match/, '3605'], [/green tea|tea powder|\btea\b/, '0902'], [/coffee/, '0901'], [/biscuit/, '1905'],
  [/horlicks|complan|boost|health drink/, '1901'], [/\bdates\b/, '0804'], [/washing powder|cleaning|cleaner|detergent/, '3402'], [/medicine/, '3004'],
];
// what a food is made of
const BASE_HINTS = [
  [/mustard oil/, '1514'], [/sunflower/, '1512'], [/groundnut oil|kadalai ennai|peanut oil/, '1508'],
  [/gingelly|sesame oil|nallennai|til oil|rice bran oil/, '1515'], [/coconut oil|thengai ennai/, '1513'], [/palm ?oil|palmolein/, '1511'], [/olive oil/, '1509'],
  [/mustard|kadugu/, '1207'],
  [/maida|\batta\b|wheat flour|godhumai maavu/, '1101'], [/besan|gram flour|kadalai maavu|bajji/, '1106'],
  [/rice flour|ragi|jowar|bajra|kambu|cholam|millet|corn flour|kezhvaragu|maavu|flour/, '1102'], [/rava|\brave\b|sooji|semolina/, '1103'],
  [/\bwheat\b|godhumai/, '1001'],
  [/\bdh?all?\b|paruppu|toor|thuvaram|moong|urad|urid|orid|chana|channa|kadalai|rajma|lentil|masoor|green gram|black gram|bengal gram|payaru|kollu|horse gram|\bpeas\b|chick ?peas?/, '0713'],
  [/rice|arisi|basmati|ponni|sona ?masoori|boiled|idly|idli/, '1006'],
  [/dry ?fruits?|mixed nuts|trail mix/, '0813'],
  [/\bdates\b|pericham|kharjoor/, '0804'], [/cashew|munthiri/, '0801'], [/almond|badam|pista|walnut|akhrot/, '0802'], [/raisin|kismis|dry grapes/, '0806'],
  [/\bbutter\b/, '0405'], [/\bmilk\b/, '0401'], [/\beggs?\b|muttai/, '0407'],
];
// fresh vegetables and fruits (exempt goods)
const PRODUCE_HINTS = [
  [/sweet ?potato|tapioca|kappa|\byam\b|senai|chembu|colocasia|arbi/, '0714'], [/potato|urulai/, '0701'], [/tomato|thakkali/, '0702'],
  [/onion|garlic|shallot|\bleek|vengayam|poondu/, '0703'], [/cabbage|cauli|couli|broc+o?l+i|kohlrabi|knol ?kol/, '0704'], [/lettuce/, '0705'],
  [/carrot|beet ?root|radish|turnip|mullangi/, '0706'], [/cucumber|vellari|gherkin/, '0707'], [/beans|avarai|cowpea|\bpeas\b|kothavarai/, '0708'],
  [/coconut|thengai/, '0801'], [/ban+an+a|vala?kkai|vazhakkai|vazhai|plantain|nendran|poovan|rasthali|peyan/, '0803'],
  [/pine ?apple|annachi|avocado|\bfigs?\b|anjeer|mango|guava|koyya|mangosteen/, '0804'],
  [/orange|lemon|\blime|mosambi|sathukudi|elumichai|citrus/, '0805'], [/grape/, '0806'], [/melon|papaya|pappali/, '0807'],
  [/custard apple|seetha/, '0810'], [/apple|\bpears?\b/, '0808'], [/cherr(y|ies)|apricot|peach|plum/, '0809'],
  [/pomegranate|mathulai|kiwi|strawberr|jack ?fruit|\bpala\b|sapota|chikoo|dragon fruit|lychee|passion|rambutan|amla|nellikai|fruit/, '0810'],
  [/ginger|\binji\b/, '0910'],
  [/brinjal|kathiri|okra|ladies ?finger|vendakkai|bhindi|capsicum|chil+i|milagai|drumstick|murungai|gourd|pudalai|pavakkai|peerkangai|suraikkai|pumpkin|poosani|keerai|spinach|palak|coriander|curry ?leaves|\bmint\b|pudina|\bcorn\b|mushroom|kovakkai|vazhaipoo|vazhai ?thandu|banana (stem|flower)|vegetable|\bveg\b/, '0709'],
];
const PRODUCE_CAT = /vegetable|fruit|greens|keerai|flower/;
const PROCESSED = /dry|dried|juice|\bjam\b|pickle|frozen|powder|chips|\bnuts?\b|\boil\b|masala|paste|\bmix|flour|\brice\b|\bdh?all?\b|packet|pack\b|shake|ice ?cream/;
const first = (lists, text) => { for (const list of lists) for (const [re, code] of list) if (re.test(text)) return code; return ''; };
function suggestHsn(name, cat) {
  const n = ` ${String(name || '').toLowerCase()} `;
  const c = String(cat || '').toLowerCase();
  const produce = PRODUCE_CAT.test(c);
  const fresh = produce && !PROCESSED.test(n);
  return (fresh && first([PRODUCE_HINTS], n)) || first([FOOD_HINTS, CARE_HINTS], n) || first([CAT_HINTS], c)
    || first(fresh ? [BASE_HINTS] : [BASE_HINTS, PRODUCE_HINTS], n)
    || (/vegetable/.test(c) ? '0709' : /fruit/.test(c) ? '0810' : '');      // other vegetables / other fruit, fresh
}
// A product billed while its GST type was "Not set yet": fresh vegetables and fruits are exempt (notification 2/2017-CT(Rate));
// anything else is the owner's call, so no suggestion.
const FRESH = new Set(['0701', '0702', '0703', '0704', '0705', '0706', '0707', '0708', '0709', '0714',
  '0801', '0803', '0804', '0805', '0806', '0807', '0808', '0809', '0810', '0910']);
function suggestClass(name, cat) {
  const c = String(cat || '').toLowerCase();
  if (PROCESSED.test(`${String(name || '').toLowerCase()} ${c}`)) return '';
  const code = suggestHsn(name, cat);
  if (!FRESH.has(code)) return '';
  // coconut (0801) and ginger / turmeric (0910) are exempt only fresh: trust that only in a vegetable or fruit category
  return PRODUCE_CAT.test(c) || !['0801', '0910'].includes(code) ? 'exempt' : '';
}

// ------------------------------------------------------------------ the month
// '2026-11' → the return period; no month: the one being filed now (last month)
function period(month) {
  let m = String(month || '').trim();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(m)) {
    const t = todayIST();
    const d = new Date(Date.UTC(Number(t.slice(0, 4)), Number(t.slice(5, 7)) - 2, 1));
    m = d.toISOString().slice(0, 7);
  }
  const y = Number(m.slice(0, 4));
  const mo = Number(m.slice(5, 7));
  const last = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  const next = new Date(Date.UTC(y, mo, 1)).toISOString().slice(0, 7);
  const fyStart = mo >= 4 ? y : y - 1;
  return {
    month: m, from: `${m}-01`, to: `${m}-${String(last).padStart(2, '0')}`, fp: `${m.slice(5, 7)}${m.slice(0, 4)}`,
    label: `${MONTHS[mo - 1]} ${y}`, fy: `${fyStart}-${String(fyStart + 1).slice(2)}`, remind: `${next}-09`, due: `${next}-11`,
  };
}

// ------------------------------------------------------------------ settings for GST (owner only; not sent to staff screens)
async function getMap(key) {
  const r = await db.one('SELECT v FROM settings WHERE k=?', [key]);
  try { const v = JSON.parse(r ? r.v : '{}'); return v && typeof v === 'object' ? v : {}; } catch (_) { return {}; }
}
async function putMap(key, map) {
  await db.query('INSERT INTO settings (k, v) VALUES (?, ?) ON DUPLICATE KEY UPDATE v=VALUES(v)', [key, JSON.stringify(map).slice(0, 60000)]);
}
async function prefs() {
  const p = await getMap('gst_prefs');
  return { hsn_digits: p.hsn_digits === 6 || p.hsn_digits === '6' ? 6 : 4 };
}
async function savePrefs(body) {
  const p = await getMap('gst_prefs');
  if (body.hsn_digits !== undefined) p.hsn_digits = String(body.hsn_digits) === '6' ? 6 : 4;
  await putMap('gst_prefs', p);
  return prefs();
}

// ------------------------------------------------------------------ where a bill line goes
// tax = taxable at its rate · nil = nil-rated · expt = exempt · ngsup = non-GST. Lines billed before GST returns were kept
// on the bill (no type saved) take the product's type now; so does a line billed while the type was "Not set yet".
function treat(l) {
  if (Number(l.gst_rate) > 0) return { kind: 'tax' };
  if (l.line_class === 'taxable') return { kind: 'nil' };          // taxable at 0 % is nil-rated
  const c = l.line_class && l.line_class !== 'unset' ? l.line_class : (l.item_class || 'unset');
  if (c === 'nil') return { kind: 'nil' };
  if (c === 'nongst') return { kind: 'ngsup' };
  if (c === 'exempt') return { kind: 'expt' };
  if (c === 'taxable') return Number(l.item_rate) > 0 ? { kind: 'expt', warn: 'no_gst' } : { kind: 'nil' };
  return { kind: 'expt', warn: 'unset' };
}

const LINE_COLS = `l.item_id, l.name, l.unit, l.gst_rate, l.tax_class line_class, l.hsn line_hsn,
  i.tax_class item_class, i.hsn item_hsn, i.gst_rate item_rate, i.name item_name, cat.name cat_name`;

// ------------------------------------------------------------------ GSTR-1 for a month
async function gstr1(month) {
  const p = period(month);
  const cfg = await settings.load();
  const own = String(cfg.gstin || '').toUpperCase();
  const st = stateCode(own) || '33';
  const pos = st;
  const pref = await prefs();

  const lines = await db.query(`SELECT x.id sale_id, x.bill_no, x.business_date, x.total sale_total, x.buyer_gstin, x.buyer_name,
      l.qty, l.net, l.taxable, l.cgst, l.sgst, ${LINE_COLS}
    FROM sales x JOIN sale_lines l ON l.sale_id=x.id LEFT JOIN items i ON i.id=l.item_id LEFT JOIN categories cat ON cat.id=i.category_id
    WHERE x.business_date BETWEEN ? AND ? ORDER BY x.id, l.id`, [p.from, p.to]);
  const rets = await db.query(`SELECT r.id return_id, r.return_no, r.business_date, r.total return_total, x.id sale_id, x.bill_no,
      x.business_date bill_date, x.buyer_gstin, x.buyer_name, rl.qty, rl.amount net, rl.taxable, rl.cgst, rl.sgst, ${LINE_COLS}
    FROM sale_returns r JOIN return_lines rl ON rl.return_id=r.id JOIN sale_lines l ON l.id=rl.sale_line_id JOIN sales x ON x.id=r.sale_id
    LEFT JOIN items i ON i.id=l.item_id LEFT JOIN categories cat ON cat.id=i.category_id WHERE r.business_date BETWEEN ? AND ? ORDER BY r.id, rl.id`, [p.from, p.to]);
  const billNos = (await db.query('SELECT bill_no FROM sales WHERE business_date BETWEEN ? AND ? ORDER BY id', [p.from, p.to])).map((r) => r.bill_no);
  const noteNos = (await db.query('SELECT return_no FROM sale_returns WHERE business_date BETWEEN ? AND ? ORDER BY id', [p.from, p.to])).map((r) => r.return_no);

  const b2b = new Map();          // sale id → invoice
  const b2cs = new Map();         // rate → { txval, camt, samt } (net of returns on B2C bills)
  const nil = Object.fromEntries(NIL_ROWS.map(([k]) => [k, { nil: 0, expt: 0, ngsup: 0 }]));
  const hsn = { b2b: new Map(), b2c: new Map() };
  const cdnr = new Map();         // return id → credit note
  const warnUnset = new Map();
  const warnNoGst = new Map();
  const hsnBad = new Map();
  const sums = { sales: 0, returns: 0, bills: 0, b2bBills: new Set(), notes: new Set() };

  const hsnOf = (l) => String(l.line_hsn || '') || String(l.item_hsn || '');
  const addHsn = (tab, l, sign, t) => {
    if (t.kind === 'ngsup') return;                                // non-GST supplies have no HSN summary
    const code = hsnOf(l);
    const service = /^99/.test(code);
    const uqc = service ? 'NA' : (UQC[l.unit] || 'OTH-OTHERS');
    const rt = t.kind === 'tax' ? rateNum(l.gst_rate) : 0;
    const key = `${code}|${uqc}|${rt}`;
    const h = tab.get(key) || { hsn: code, uqc, rt, qty: 0, val: 0, txval: 0, camt: 0, samt: 0, names: new Map(), service };
    h.qty += sign * (service ? 0 : milli(l.qty));
    h.val += sign * paise(l.net);
    h.txval += sign * paise(l.taxable);
    h.camt += sign * paise(l.cgst);
    h.samt += sign * paise(l.sgst);
    const nm = String(l.item_name || l.name || '');
    h.names.set(nm, (h.names.get(nm) || 0) + Math.abs(paise(l.net)));
    tab.set(key, h);
    const why = hsnProblem(code, pref.hsn_digits);
    if (why) {
      let w = hsnBad.get(l.item_id);
      if (!w) {
        const sug = suggestHsn(nm, l.cat_name);
        w = { item_id: l.item_id, name: nm, cat: l.cat_name || '', hsn: code, problem: why, amount: 0, lines: 0, suggest: sug, suggest_name: sug ? hsnName(sug) : '' };
      }
      w.amount += Math.abs(paise(l.net)); w.lines += 1;
      hsnBad.set(l.item_id, w);
    }
  };
  const flag = (l, t) => {
    if (!t.warn) return;
    const w = (t.warn === 'unset' ? warnUnset : warnNoGst);
    const nm = String(l.item_name || l.name || '');
    const x = w.get(l.item_id) || { item_id: l.item_id, name: nm, cat: l.cat_name || '', amount: 0, lines: 0, rate: l.item_rate,
      suggest: t.warn === 'unset' ? suggestClass(nm, l.cat_name) : '' };
    x.amount += paise(l.net); x.lines += 1;
    w.set(l.item_id, x);
  };

  for (const l of lines) {
    const t = treat(l);
    const isB2B = !!l.buyer_gstin;
    sums.sales += paise(l.net);
    if (isB2B) {
      sums.b2bBills.add(l.sale_id);
      const inv = b2b.get(l.sale_id) || { ctin: l.buyer_gstin, name: l.buyer_name, inum: l.bill_no, idt: ymd(l.business_date),
        val: paise(l.sale_total), rates: new Map(), exempt: 0 };
      if (t.kind === 'tax') {
        const rt = rateNum(l.gst_rate);
        const r = inv.rates.get(rt) || { rt, txval: 0, camt: 0, samt: 0 };
        r.txval += paise(l.taxable); r.camt += paise(l.cgst); r.samt += paise(l.sgst);
        inv.rates.set(rt, r);
      } else inv.exempt += paise(l.net);
      b2b.set(l.sale_id, inv);
    } else if (t.kind === 'tax') {
      const rt = rateNum(l.gst_rate);
      const r = b2cs.get(rt) || { rt, txval: 0, camt: 0, samt: 0 };
      r.txval += paise(l.taxable); r.camt += paise(l.cgst); r.samt += paise(l.sgst);
      b2cs.set(rt, r);
    }
    if (t.kind !== 'tax') nil[isB2B ? 'INTRAB2B' : 'INTRAB2C'][t.kind] += paise(l.net);
    addHsn(isB2B ? hsn.b2b : hsn.b2c, l, 1, t);
    flag(l, t);
  }

  for (const l of rets) {
    const t = treat(l);
    const isB2B = !!l.buyer_gstin;
    sums.returns += paise(l.net);
    sums.notes.add(l.return_id);
    if (isB2B && t.kind === 'tax') {
      const n = cdnr.get(l.return_id) || { ctin: l.buyer_gstin, name: l.buyer_name, nt_num: l.return_no, nt_dt: ymd(l.business_date),
        val: paise(l.return_total), bill_no: l.bill_no, bill_date: ymd(l.bill_date), rates: new Map() };
      const rt = rateNum(l.gst_rate);
      const r = n.rates.get(rt) || { rt, txval: 0, camt: 0, samt: 0 };
      r.txval += paise(l.taxable); r.camt += paise(l.cgst); r.samt += paise(l.sgst);
      n.rates.set(rt, r);
      cdnr.set(l.return_id, n);
    } else if (t.kind === 'tax') {
      const rt = rateNum(l.gst_rate);
      const r = b2cs.get(rt) || { rt, txval: 0, camt: 0, samt: 0 };
      r.txval -= paise(l.taxable); r.camt -= paise(l.cgst); r.samt -= paise(l.sgst);
      b2cs.set(rt, r);
    }
    if (t.kind !== 'tax') nil[isB2B ? 'INTRAB2B' : 'INTRAB2C'][t.kind] -= paise(l.net);
    addHsn(isB2B ? hsn.b2b : hsn.b2c, l, -1, t);
  }

  // ---- the tables, in the GST portal's order
  const b2bList = [...b2b.values()].filter((inv) => inv.rates.size).map((inv) => ({
    ...inv, rates: [...inv.rates.values()].sort((a, b) => a.rt - b.rt),
  }));
  const b2bExemptOnly = [...b2b.values()].filter((inv) => !inv.rates.size);
  const b2csList = [...b2cs.values()].filter((r) => r.txval || r.camt || r.samt).sort((a, b) => a.rt - b.rt)
    .map((r) => ({ ...r, typ: 'OE', pos, sply_ty: 'INTRA' }));
  const cdnrList = [...cdnr.values()].map((n) => ({ ...n, rates: [...n.rates.values()].sort((a, b) => a.rt - b.rt) }));
  const hsnRows = (tab) => [...tab.values()].filter((h) => h.qty || h.txval || h.camt || h.samt)
    .sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rt - b.rt || a.uqc.localeCompare(b.uqc))
    .map((h, i) => ({ num: i + 1, hsn: h.hsn, desc: hsnName(h.hsn) || '', user_desc: userDesc(h.names), uqc: h.uqc, qty: h.service ? 0 : qty2(h.qty),
      val: h.val, rt: h.rt, txval: h.txval, iamt: 0, camt: h.camt, samt: h.samt, csamt: 0, problem: hsnProblem(h.hsn, pref.hsn_digits) }));
  const docs = [
    ...series(billNos).map((s) => ({ doc_num: 1, doc_typ: DOC_TYPES[0], ...s })),
    ...series(noteNos).map((s) => ({ doc_num: 5, doc_typ: DOC_TYPES[4], ...s })),
  ];

  const out = {
    period: p, gstin: own, name: cfg.name, state: st, pos, pos_text: posText(pos), prefs: pref,
    b2b: b2bList, b2b_exempt_only: b2bExemptOnly.map((inv) => ({ inum: inv.inum, idt: inv.idt, ctin: inv.ctin, name: inv.name, val: inv.val })),
    b2cl: [], exp: [], b2cs: b2csList,
    nil: NIL_ROWS.map(([k, tool, portal]) => ({ sply_ty: k, label: tool, portal_label: portal, ...nil[k] })),
    cdnr: cdnrList, cdnur: [], at: [], atadj: [],
    hsn_b2b: hsnRows(hsn.b2b), hsn_b2c: hsnRows(hsn.b2c),
    docs, eco: [],
    bills: billNos.length, notes: noteNos.length, sales_value: sums.sales, returns_value: sums.returns,
  };
  out.totals = totals(out);
  out.warnings = warnings(out, { warnUnset, warnNoGst, hsnBad });
  out.gstr3b = await gstr3b(out, p, st);
  out.filed = (await getMap('gst_filed'))[p.month] || null;
  return out;
}

// the shop's own words for an HSN line: the best-selling product names, as the portal allows (30 letters, digits, space _ @ . / & -)
function userDesc(names) {
  const list = [...names.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n.replace(/[^ A-Za-z0-9_@./&-]+/g, ' ').replace(/\s+/g, ' ').trim()).filter(Boolean);
  let s = '';
  for (const n of list) {
    const next = s ? `${s} / ${n}` : n;
    if (next.length > 30) { if (!s) s = n.slice(0, 30).trim(); break; }
    s = next;
  }
  return s;
}

// bill numbers → the series of table 13: PREFIX/DDMMYY/COUNTER/001…; one row per series with first, last, count, missing
function series(numbers) {
  const groups = new Map();
  for (const no of numbers) {
    const m = String(no).match(/^(.*?)(\d+)$/);
    const head = m ? m[1] : String(no);
    const g = groups.get(head) || { head, list: [] };
    g.list.push({ no: String(no), n: m ? Number(m[2]) : null });
    groups.set(head, g);
  }
  const rows = [];
  for (const g of groups.values()) {
    const nums = g.list.filter((x) => x.n !== null);
    if (!nums.length) { for (const x of g.list) rows.push({ from: x.no, to: x.no, totnum: 1, cancel: 0 }); continue; }
    nums.sort((a, b) => a.n - b.n);
    const first = nums[0];
    const last = nums[nums.length - 1];
    const totnum = last.n - first.n + 1;
    const distinct = new Set(nums.map((x) => x.n)).size;
    rows.push({ from: first.no, to: last.no, totnum, cancel: totnum - distinct });
  }
  rows.sort((a, b) => a.from.localeCompare(b.from, 'en', { numeric: true }));
  return rows.map((r, i) => ({ num: i + 1, ...r, net_issue: r.totnum - r.cancel }));
}

function totals(r) {
  const sum = (list, k) => list.reduce((s, x) => s + (x[k] || 0), 0);
  const b2bRates = r.b2b.flatMap((inv) => inv.rates);
  const cdnrRates = r.cdnr.flatMap((n) => n.rates);
  const t = {
    b2b: { count: r.b2b.length, recipients: new Set(r.b2b.map((x) => x.ctin)).size, val: sum(r.b2b, 'val'), txval: sum(b2bRates, 'txval'), camt: sum(b2bRates, 'camt'), samt: sum(b2bRates, 'samt') },
    b2cs: { count: r.b2cs.length, txval: sum(r.b2cs, 'txval'), camt: sum(r.b2cs, 'camt'), samt: sum(r.b2cs, 'samt') },
    nil: { nil: sum(r.nil, 'nil'), expt: sum(r.nil, 'expt'), ngsup: sum(r.nil, 'ngsup') },
    cdnr: { count: r.cdnr.length, recipients: new Set(r.cdnr.map((x) => x.ctin)).size, val: sum(r.cdnr, 'val'), txval: sum(cdnrRates, 'txval'), camt: sum(cdnrRates, 'camt'), samt: sum(cdnrRates, 'samt') },
  };
  for (const k of ['hsn_b2b', 'hsn_b2c']) {
    t[k] = { count: r[k].length, val: sum(r[k], 'val'), txval: sum(r[k], 'txval'), camt: sum(r[k], 'camt'), samt: sum(r[k], 'samt') };
  }
  t.docs = { count: r.docs.length, total: sum(r.docs, 'totnum'), cancel: sum(r.docs, 'cancel'), net: sum(r.docs, 'net_issue') };
  // what GSTR-1 says the shop owes (the portal puts these in GSTR-3B table 3.1)
  t.liability = {
    txval: t.b2b.txval + t.b2cs.txval - t.cdnr.txval,
    camt: t.b2b.camt + t.b2cs.camt - t.cdnr.camt,
    samt: t.b2b.samt + t.b2cs.samt - t.cdnr.samt,
  };
  return t;
}

function warnings(r, { warnUnset, warnNoGst, hsnBad }) {
  const list = [];
  const amount = (m) => [...m.values()].reduce((s, x) => s + x.amount, 0);
  if (hsnBad.size) {
    list.push({ kind: 'hsn', level: 'fix', title: `HSN code missing or not accepted by the GST portal: ${hsnBad.size} product${hsnBad.size > 1 ? 's' : ''}`,
      text: 'Table 12 (HSN summary) needs a valid HSN for every product. Set it here; the bills of this month follow.',
      items: [...hsnBad.values()].sort((a, b) => b.amount - a.amount) });
  }
  if (warnUnset.size) {
    list.push({ kind: 'unset', level: 'fix', title: `GST type "Not set yet": ${warnUnset.size} product${warnUnset.size > 1 ? 's' : ''} (₹${rs(amount(warnUnset))})`,
      text: 'They were billed without GST, so they are counted as Exempted (table 8). Choose the right GST type; Exempt, Nil-rated and Non-GST move them at once.',
      items: [...warnUnset.values()].sort((a, b) => b.amount - a.amount) });
  }
  if (warnNoGst.size) {
    list.push({ kind: 'no_gst', level: 'check', title: `Billed without GST, but now set as Taxable: ${warnNoGst.size} product${warnNoGst.size > 1 ? 's' : ''} (₹${rs(amount(warnNoGst))})`,
      text: 'These bills carried no GST because the GST type was not set then. They are shown as billed (Exempted). Ask your accountant whether GST must be paid on them.',
      items: [...warnNoGst.values()].sort((a, b) => b.amount - a.amount) });
  }
  for (const x of r.b2cs) {
    if (x.txval < 0) list.push({ kind: 'negative', level: 'check', title: `B2C Others at ${x.rt} % is below zero (₹${rs(x.txval)})`, text: 'Returns this month were more than sales at this rate. The portal takes the negative value; check the returns.' });
  }
  for (const k of ['hsn_b2b', 'hsn_b2c']) {
    for (const h of r[k]) if (h.txval < 0) list.push({ kind: 'negative', level: 'check', title: `HSN ${h.hsn} (${k === 'hsn_b2b' ? 'B2B' : 'B2C'}) is below zero`, text: 'Returns this month were more than sales of this HSN.' });
  }
  if (!r.gstin || gstinProblem(r.gstin)) list.push({ kind: 'gstin', level: 'fix', title: 'The shop\'s GSTIN in Settings is not valid', text: 'Settings → Shop details → GSTIN.' });
  return list;
}

// ------------------------------------------------------------------ GSTR-3B: from this GSTR-1, and the purchase bills to check against GSTR-2B
async function gstr3b(r, p, st) {
  const t = r.totals;
  const purchases = await db.query(`SELECT pu.id, MAX(pu.grn_no) grn_no, MAX(pu.bill_ref) bill_ref, MAX(COALESCE(pu.bill_date, DATE(pu.created_at))) bill_date,
      MAX(pu.total) total, MAX(s.name) supplier, MAX(s.gstin) gstin,
      SUM(CASE WHEN i.tax_class IN ('exempt','nil') OR (i.tax_class='taxable' AND i.gst_rate=0) THEN pl.amount ELSE 0 END) exempt_amt,
      SUM(CASE WHEN i.tax_class='nongst' THEN pl.amount ELSE 0 END) nongst_amt,
      SUM(CASE WHEN i.tax_class='taxable' AND i.gst_rate>0 THEN pl.amount ELSE 0 END) taxable_amt,
      SUM(CASE WHEN i.tax_class='taxable' AND i.gst_rate>0 THEN pl.amount - pl.amount * 100 / (100 + i.gst_rate) ELSE 0 END) itc_est
    FROM purchases pu JOIN suppliers s ON s.id=pu.supplier_id JOIN purchase_lines pl ON pl.purchase_id=pu.id LEFT JOIN items i ON i.id=pl.item_id
    WHERE COALESCE(pu.bill_date, DATE(pu.created_at)) BETWEEN ? AND ? GROUP BY pu.id ORDER BY bill_date, pu.id`, [p.from, p.to]);
  const inward = { inter_exempt: 0, intra_exempt: 0, inter_nongst: 0, intra_nongst: 0 };
  let itc = 0;
  const registered = [];
  for (const x of purchases) {
    const inter = x.gstin && stateCode(x.gstin) !== st;
    inward[inter ? 'inter_exempt' : 'intra_exempt'] += paise(x.exempt_amt);
    inward[inter ? 'inter_nongst' : 'intra_nongst'] += paise(x.nongst_amt);
    if (x.gstin) {
      itc += Math.round(Number(x.itc_est) * 100);
      registered.push({ supplier: x.supplier, gstin: x.gstin, bill_ref: x.bill_ref, bill_date: ymd(x.bill_date), total: paise(x.total),
        taxable_amt: paise(x.taxable_amt), itc_est: Math.round(Number(x.itc_est) * 100) });
    }
  }
  return {
    t31: [
      { key: 'a', label: '(a) Outward taxable supplies (other than zero rated, nil rated and exempted)', txval: t.liability.txval, iamt: 0, camt: t.liability.camt, samt: t.liability.samt, csamt: 0 },
      { key: 'b', label: '(b) Outward taxable supplies (zero rated)', txval: 0, iamt: 0, camt: null, samt: null, csamt: 0 },
      { key: 'c', label: '(c) Other outward supplies (Nil rated, exempted)', txval: t.nil.nil + t.nil.expt, iamt: null, camt: null, samt: null, csamt: null },
      { key: 'd', label: '(d) Inward supplies (liable to reverse charge)', txval: 0, iamt: 0, camt: 0, samt: 0, csamt: 0, note: 'From GSTR-2B: the shop\'s bills do not show this.' },
      { key: 'e', label: '(e) Non-GST outward supplies', txval: t.nil.ngsup, iamt: null, camt: null, samt: null, csamt: null },
    ],
    t32: { unregistered: 0, composition: 0, uin: 0 },
    t5: inward,
    itc_estimate: { camt: Math.round(itc / 2), samt: itc - Math.round(itc / 2), from_bills: registered.length },
    purchases: registered,
    payable: { camt: t.liability.camt, samt: t.liability.samt },
  };
}

// ------------------------------------------------------------------ JSON for the GST portal (as the Offline Tool writes it)
function toJson(r) {
  const out = { gstin: r.gstin, fp: r.period.fp, version: VERSION, hash: 'hash' };
  // table 4A: one entry per buyer, their invoices, one item per GST rate
  const byBuyer = new Map();
  for (const inv of r.b2b) {
    const list = byBuyer.get(inv.ctin) || [];
    list.push({ inum: inv.inum, idt: dmy(inv.idt), val: num(inv.val), pos: r.pos, rchrg: 'N', inv_typ: 'R',
      itms: inv.rates.map((x) => ({ num: itemNum(x.rt), itm_det: { txval: num(x.txval), rt: x.rt, camt: num(x.camt), samt: num(x.samt), csamt: 0 } })) });
    byBuyer.set(inv.ctin, list);
  }
  if (byBuyer.size) out.b2b = [...byBuyer.entries()].map(([ctin, inv]) => ({ ctin, inv }));
  // table 7
  if (r.b2cs.length) out.b2cs = r.b2cs.map((x) => ({ sply_ty: 'INTRA', rt: x.rt, typ: 'OE', pos: x.pos, txval: num(x.txval), camt: num(x.camt), samt: num(x.samt), csamt: 0 }));
  // table 8: the rows that have something
  const nilInv = r.nil.filter((x) => x.nil || x.expt || x.ngsup).map((x) => ({ sply_ty: x.sply_ty, expt_amt: num(x.expt), nil_amt: num(x.nil), ngsup_amt: num(x.ngsup) }));
  if (nilInv.length) out.nil = { inv: nilInv };
  // table 9B (registered): credit notes per buyer
  const notesBy = new Map();
  for (const n of r.cdnr) {
    const list = notesBy.get(n.ctin) || [];
    list.push({ ntty: 'C', nt_num: n.nt_num, nt_dt: dmy(n.nt_dt), val: num(n.val), pos: r.pos, rchrg: 'N', inv_typ: 'R',
      itms: n.rates.map((x) => ({ num: itemNum(x.rt), itm_det: { txval: num(x.txval), rt: x.rt, camt: num(x.camt), samt: num(x.samt), csamt: 0 } })) });
    notesBy.set(n.ctin, list);
  }
  if (notesBy.size) out.cdnr = [...notesBy.entries()].map(([ctin, nt]) => ({ ctin, nt }));
  // table 12: B2B and B2C apart (return periods from May 2025)
  const hsnJson = (rows) => rows.filter((h) => !h.problem).map((h, i) => {
    const o = { num: i + 1, hsn_sc: h.hsn, desc: h.desc };
    if (h.user_desc) o.user_desc = h.user_desc;
    return Object.assign(o, { uqc: h.uqc === 'NA' ? 'NA' : h.uqc.split('-')[0], qty: h.qty, rt: h.rt, txval: num(h.txval), iamt: 0, camt: num(h.camt), samt: num(h.samt), csamt: 0 });
  });
  const hb = hsnJson(r.hsn_b2b);
  const hc = hsnJson(r.hsn_b2c);
  if (hb.length || hc.length) {
    if (r.period.month >= '2025-05') {
      out.hsn = {};
      if (hb.length) out.hsn.hsn_b2b = hb;
      if (hc.length) out.hsn.hsn_b2c = hc;
    } else out.hsn = { data: [...hb, ...hc].map((h, i) => ({ ...h, num: i + 1 })) };
  }
  // table 13
  const docDet = [];
  for (const [i, typ] of DOC_TYPES.entries()) {
    const rows = r.docs.filter((d) => d.doc_num === i + 1);
    if (rows.length) docDet.push({ doc_num: i + 1, doc_typ: typ, docs: rows.map((d, j) => ({ num: j + 1, from: d.from, to: d.to, totnum: d.totnum, cancel: d.cancel, net_issue: d.net_issue })) });
  }
  if (docDet.length) out.doc_issue = { doc_det: docDet };
  return out;
}

// the file name the Offline Tool gives: returns_<ddmmyyyy>_R1_<gstin>_offline.json
function jsonName(r) {
  const t = todayIST();
  return `returns_${t.slice(8, 10)}${t.slice(5, 7)}${t.slice(0, 4)}_R1_${r.gstin}_offline.json`;
}

// ------------------------------------------------------------------ Excel in the Offline Tool's template layout (V2.2)
// Every sheet of the template, in its order: rows 1-3 the summary (labels in row 2, totals in row 3), row 4 the columns.
// Every sheet of the template, in its order, exactly as the template has them: row 1 the title (and "HELP"), row 2 the
// summary labels, row 3 the summary formulas (0 on the e-commerce sheets, which stay empty here: the template's formulas
// there look through a million rows and would slow Excel down), row 4 the column names.
const SHEETS = [
  ["b2b,sez,de", ["Summary For B2B, SEZ, DE (4A, 4B, 6B, 6C)", null, null, null, null, null, null, null, null, null, null, null, "HELP"], ["No. of Recipients", null, "No. of Invoices", null, "Total Invoice Value", null, null, null, null, null, null, "Total Taxable Value", "Total Cess"], ["SUMPRODUCT((A5:A20004<>\"\")/COUNTIF(A5:A20004,A5:A20004&\"\"))", null, "SUMPRODUCT((C5:C20004<>\"\")/COUNTIF(C5:C20004,C5:C20004&\"\"))", null, "SUM(E5:E1048576)", null, null, null, null, null, null, "SUM(L5:L1048576)", "SUM(M5:M1048576)"], ["GSTIN/UIN of Recipient", "Receiver Name", "Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"]],
  ["b2ba", ["Summary For B2BA", "Original details ", null, null, "Revised Details ", null, null, null, null, null, null, null, null, null, "HELP"], ["No. of Recipients", null, "No. of Invoices", null, null, null, "Total Invoice Value", null, null, null, null, null, null, "Total Taxable Value", "Total Cess"], [0, null, 0, null, null, null, 0, null, null, null, null, null, 0, 0, 0], ["GSTIN/UIN of Recipient", "Receiver Name", "Original Invoice Number", "Original Invoice date", "Revised Invoice Number", "Revised Invoice date", "Invoice Value", "Place Of Supply", "Reverse Charge", "Applicable % of Tax Rate", "Invoice Type", "E-Commerce GSTIN", "Rate", "Taxable Value", "Cess Amount"]],
  ["b2cl", ["Summary For B2CL(5)", null, null, null, null, null, null, null, "HELP"], ["No. of Invoices"], [0, null, 0, null, null, null, 0, 0], ["Invoice Number", "Invoice date", "Invoice Value", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"]],
  ["b2cla", ["Summary For B2CLA", "Original details ", null, null, "Revised Details ", null, null, null, null, null, "HELP"], ["No. of Invoices", null, null, null, null, "Total Inv Value", null, null, "Total Taxable Value", "Total Cess"], [0, null, null, null, null, 0, null, null, 0, 0], ["Original Invoice Number", "Original Invoice date", "Original Place Of Supply", "Revised Invoice Number", "Revised Invoice date", "Invoice Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"]],
  ["b2cs", ["Summary For B2CS(7)", null, null, null, null, null, "HELP"], [null, null, null, null, "Total Taxable  Value", "Total Cess"], [null, null, null, null, "SUM(E5:E1048576)", "SUM(F5:F1048576)"], ["Type", "Place Of Supply", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"]],
  ["b2csa", ["Summary For B2CSA", "Original details ", "Revised details", null, null, null, null, null, "HELP"], [null, null, null, null, null, null, "Total Taxable  Value", "Total Cess"], [null, null, null, null, null, null, 0, 0], ["Financial Year", "Original Month", "Place Of Supply", "Type", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount", "E-Commerce GSTIN"]],
  ["cdnr", ["Summary For CDNR(9B)", null, null, null, null, null, null, null, null, null, null, null, "HELP"], ["No. of Recipients", null, "No. of Notes", null, null, null, null, null, "Total Note Value", null, null, "Total Taxable Value", "Total Cess"], ["SUMPRODUCT((A5:A1001<>\"\")/COUNTIF(A5:A1001,A5:A1001&\"\"))", null, "SUMPRODUCT((C5:C1001<>\"\")/COUNTIF(C5:C1001,C5:C1001&\"\"))", null, null, null, null, null, "SUM(I5:I1048576)", null, null, "SUM(L5:L1048576)", "SUM(M5:M1048576)"], ["GSTIN/UIN of Recipient", "Receiver Name", "Note Number", "Note Date", "Note Type", "Place Of Supply", "Reverse Charge", "Note Supply Type", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"]],
  ["cdnra", ["Summary For CDNRA", "Original details ", null, null, "Revised details", null, null, null, null, null, null, null, null, null, "HELP"], ["No. of Recipients", null, "No. of Notes/Vouchers", null, null, null, null, null, null, null, "Total Note Value", null, null, "Total Taxable Value", "Total Cess"], [0, null, 0, null, null, null, null, null, null, null, 0, null, null, 0, 0], ["GSTIN/UIN of Recipient", "Receiver Name", "Original Note Number", "Original Note Date", "Revised Note Number", "Revised Note Date", "Note Type", "Place Of Supply", "Reverse Charge", "Note Supply Type", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"]],
  ["cdnur", ["Summary For CDNUR(9B)", null, null, null, null, null, null, null, null, "HELP"], [null, "No. of Notes/Vouchers", null, null, null, "Total Note Value", null, null, "Total Taxable Value", "Total Cess"], [null, 0, null, null, null, 0, null, null, 0, 0], ["UR Type", "Note Number", "Note Date", "Note Type", "Place Of Supply", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"]],
  ["cdnura", ["Summary For CDNURA", "Original details ", null, "Revised details", null, null, null, null, null, null, null, "HELP"], [null, "No. of Notes/Vouchers", null, null, null, null, null, "Total Note Value", null, null, "Total Taxable Value", "Total Cess"], [null, 0, null, null, null, null, null, 0, null, null, 0, 0], ["UR Type", "Original Note Number", "Original Note Date", "Revised Note Number", "Revised Note Date", "Note Type", "Place Of Supply", "Note Value", "Applicable % of Tax Rate", "Rate", "Taxable Value", "Cess Amount"]],
  ["exp", ["Summary For EXP(6)", null, null, null, null, null, null, null, null, "HELP"], [null, "No. of Invoices", null, "Total Invoice Value", null, "No. of Shipping Bill", null, null, null, "Total Taxable Value"], [null, 0, null, 0, null, 0, null, null, null, 0], ["Export Type", "Invoice Number", "Invoice date", "Invoice Value", "Port Code", "Shipping Bill Number", "Shipping Bill Date", "Rate", "Taxable Value", "Cess Amount"]],
  ["expa", ["Summary For EXPA", "Original details ", null, "Revised details", null, null, null, null, null, null, null, "HELP"], [null, "No. of Invoices", null, null, null, "Total Invoice Value", null, "No. of Shipping Bill", null, null, "Total Taxable Value", "Total Cess"], [null, 0, null, null, null, 0, null, 0, null, null, 0, 0], ["Export Type", "Original Invoice Number", "Original Invoice date", "Revised Invoice Number", "Revised Invoice date", "Invoice Value", "Port Code", "Shipping Bill Number", "Shipping Bill Date", "Rate", "Taxable Value", "Cess Amount"]],
  ["at", ["Summary For Advance Received (11B) ", null, null, null, "HELP"], [null, null, null, "Total Advance Received", "Total Cess"], [null, null, null, 0, 0], ["Place Of Supply", "Applicable % of Tax Rate", "Rate", "Gross Advance Received", "Cess Amount"]],
  ["ata", ["Summary For Amended Tax Liability(Advance Received) ", "Original details ", null, "Revised details", null, null, "HELP"], [null, null, null, null, null, "Total Advance Received", "Total Cess"], [null, null, null, null, null, 0, 0], ["Financial Year", "Original Month", "Original Place Of Supply", "Applicable % of Tax Rate", "Rate", "Gross Advance Received", "Cess Amount"]],
  ["atadj", ["Summary For Advance Adjusted (11B) ", null, null, null, "HELP"], [null, null, null, "Total Advance Adjusted", "Total Cess"], [null, null, null, 0, 0], ["Place Of Supply", "Applicable % of Tax Rate", "Rate", "Gross Advance Adjusted", "Cess Amount"]],
  ["atadja", ["Summary For Amendement Of Adjustment Advances", "Original details ", null, "Revised details", null, null, "HELP"], [null, null, null, null, null, "Total Advance Adjusted", "Total Cess"], [null, null, null, null, null, 0, 0], ["Financial Year", "Original Month", "Original Place Of Supply", "Applicable % of Tax Rate", "Rate", "Gross Advance Adjusted", "Cess Amount"]],
  ["exemp", ["Summary For Nil rated, exempted and non GST outward supplies (8)", null, null, "HELP"], [null, "Total Nil Rated Supplies", "Total Exempted Supplies", "Total Non-GST Supplies"], [null, "SUM(B5:B1048576)", "SUM(C5:C1048576)", "SUM(D5:D1048576)"], ["Description", "Nil Rated Supplies", "Exempted(other than nil rated/non GST supply)", "Non-GST Supplies"]],
  ["hsn(b2b)", ["Summary For HSN(12)", null, null, null, null, null, null, null, null, null, "HELP"], ["No. of HSN", null, null, null, "Total Value", null, "Total Taxable Value", "Total Integrated Tax", "Total Central Tax", "Total State/UT Tax", "Total Cess"], ["SUMPRODUCT((A5:A2000<>\"\")/COUNTIF(A5:A2000,A5:A2000&\"\"))", null, null, null, "SUM(E5:E2000)", null, "SUM(G5:G2000)", "SUM(H5:H2000)", "SUM(I5:I2000)", "SUM(J5:J2000)", "SUM(K5:K2000)"], ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"]],
  ["hsn(b2c)", ["Summary For HSN(12)", null, null, null, null, null, null, null, null, null, "HELP"], ["No. of HSN", null, null, null, "Total Value", null, "Total Taxable Value", "Total Integrated Tax", "Total Central Tax", "Total State/UT Tax", "Total Cess"], ["SUMPRODUCT((A5:A2000<>\"\")/COUNTIF(A5:A2000,A5:A2000&\"\"))", null, null, null, "SUM(E5:E2000)", null, "SUM(G5:G2000)", "SUM(H5:H2000)", "SUM(I5:I2000)", "SUM(J5:J2000)", "SUM(K5:K2000)"], ["HSN", "Description", "UQC", "Total Quantity", "Total Value", "Rate", "Taxable Value", "Integrated Tax Amount", "Central Tax Amount", "State/UT Tax Amount", "Cess Amount"]],
  ["docs", ["Summary of documents issued during the tax period (13)", null, null, null, "HELP"], [null, null, null, "Total Number", "Total Cancelled"], [null, null, null, "SUM(D5:D1048576)", "SUM(E5:E1048576)"], ["Nature of Document", "Sr. No. From", "Sr. No. To", "Total Number", "Cancelled"]],
  ["eco", ["Summary For Supplies through ECO-14", null, null, null, null, null, null, "HELP"], [null, "No. of E-Commerce Operator", null, "Total Net Value of Supplies", "Total Integrated Tax", "Total Central Tax ", "Total State/UT Tax ", "Total Cess"], [null, 0, null, 0, 0, 0, 0, 0], ["Nature of Supply", "GSTIN of E-Commerce Operator", "E-Commerce Operator Name", "Net value of supplies", "Integrated tax", "Central tax", "State/UT tax", "Cess"]],
  ["ecoa", ["Summary For Amended Supplies through ECO-14A", "Original details ", null, "Revised details", null, null, null, null, null, null, "HELP"], [null, null, null, "No. of E-Commerce Operator", null, null, "Total Net Value of Supplies", "Total Integrated Tax", "Total Central Tax ", "Total State/UT Tax ", "Total Cess"], [null, null, null, 0, null, null, 0, 0, 0, 0, 0], ["Nature of Supply", "Financial Year", "Original Month/Quarter", "Original GSTIN of E-Commerce Operator", "Revised GSTIN of E-Commerce Operator", "E-Commerce Operator Name", "Revised Net value of supplies", "Integrated tax", "Central tax", "State/UT tax", "Cess"]],
  ["ecob2b", ["Summary For Supplies U/s 9(5)-15-B2B", null, null, null, null, null, null, null, null, null, null, "HELP"], ["No. of Supplier", null, "No. of Recipients", null, "No. of Documents", null, "Total value of supplies made", null, null, null, "Total Taxable Value", "Total Cess"], [0, null, 0, null, 0, null, 0, null, null, null, 0, 0], ["Supplier GSTIN/UIN", "Supplier Name", "Recipient GSTIN/UIN", "Recipient Name", "Document Number", "Document Date", "Value of supplies made", "Place Of Supply", "Document type", "Rate", "Taxable Value", "Cess Amount"]],
  ["ecourp2b", ["Summary For Supplies U/s 9(5)-15-URP2B", null, null, null, null, null, null, null, null, "HELP"], ["No. of Recipients", null, "No. of Documents", null, "Total value of supplies made", null, null, null, "Total Taxable Value", "Total Cess"], [0, null, 0, null, 0, null, null, null, 0, 0], ["Recipient GSTIN/UIN", "Recipient Name", "Document Number", "Document Date", "Value of supplies made", "Place Of Supply", "Document type", "Rate", "Taxable Value", "Cess Amount"]],
  ["ecob2c", ["Summary For Supplies U/s 9(5)-15-B2C", null, null, null, null, "HELP"], ["No. of Supplier", null, null, "Total Taxable Value", null, "Total Cess"], [0, null, null, 0, null, 0], ["Supplier GSTIN/UIN", "Supplier Name", "Place Of Supply", "Taxable Value", "Rate", "Cess Amount"]],
  ["ecourp2c", ["Summary For Supplies U/s 9(5)-15-URP2C", null, null, "HELP"], [null, "Total Taxable Value", null, "Total Cess"], [null, 0, null, 0], ["Place Of Supply", "Taxable Value", "Rate", "Cess Amount"]],
  ["ecoab2b", ["Summary For Supplies U/s 9(5) - 15A-B2B", "Original details ", null, null, null, null, "Revised details ", null, null, null, null, null, null, "HELP"], ["No. of Supplier", null, "No. of Recipients", null, "No. of Documents", null, null, null, "Total value of supplies made", null, null, null, "Total Taxable Value", "Total Cess"], [0, null, 0, null, 0, null, null, null, 0, null, null, null, 0, 0], ["Supplier GSTIN/UIN", "Supplier Name", "Recipient GSTIN/UIN", "Recipient Name", "Original Document Number", "Original Document Date", "Revised Document Number", "Revised Document Date", "Value of supplies made", "Place Of Supply", "Document type", "Rate", "Taxable Value", "Cess Amount"]],
  ["ecoab2c", ["Summary For Supplies U/s 9(5)-15A-B2C", "Original details ", null, null, "Revised details ", null, null, "HELP"], [null, null, "No. of Supplier", null, null, null, "Total Taxable Value", "Total Cess"], [null, null, 0, null, null, null, 0, 0], ["Financial Year", "Original Month", "Supplier GSTIN/UIN", "Supplier Name", "Place Of Supply", "Rate", "Taxable Value", "Cess Amount"]],
  ["ecoaurp2b", ["Summary For Supplies U/s 9(5)-15A-URP2B", "Original details ", null, null, "Revised details ", null, null, null, null, null, null, "HELP"], ["No. of Recipients", null, "No. of Documents", null, null, null, "Total value of supplies made", null, null, null, "Total Taxable Value", "Total Cess"], [0, null, 0, null, null, null, 0, null, null, null, 0, 0], ["Recipient GSTIN/UIN", "Recipient Name", "Original Document Number", "Original Document Date", "Revised Document Number", "Revised Document Date", "Value of supplies made", "Document type", "Place Of Supply", "Rate", "Taxable Value", "Cess Amount"]],
  ["ecoaurp2c", ["Summary For Supplies U/s 9(5)-15A-URP2C", "Original details ", "Revised details ", null, null, "HELP"], [null, null, null, null, "Total Taxable Value", "Total Cess"], [null, null, null, null, 0, 0], ["Financial Year", "Original Month", "Place Of Supply", "Rate", "Taxable Value", "Cess Amount"]],
];

// the data rows of each sheet (as in the template: dates 05-Nov-2026, place of supply 33-Tamil Nadu, UQC KGS-KILOGRAMS)
function sheetRows(r) {
  const posT = r.pos_text;
  const m = (p) => ({ v: num(p), s: 'm' });
  return {
    'b2b,sez,de': r.b2b.flatMap((inv) => inv.rates.map((x) => [inv.ctin, inv.name, inv.inum, dMonY(inv.idt), m(inv.val), posT, 'N', null, 'Regular B2B', null, x.rt, m(x.txval), null])),
    b2cs: r.b2cs.map((x) => ['OE', posT, null, x.rt, m(x.txval), null, null]),
    cdnr: r.cdnr.flatMap((n) => n.rates.map((x) => [n.ctin, n.name, n.nt_num, dMonY(n.nt_dt), 'C', posT, 'N', 'Regular B2B', m(n.val), null, x.rt, m(x.txval), null])),
    exemp: r.nil.map((x) => [x.label, m(x.nil), m(x.expt), m(x.ngsup)]),
    'hsn(b2b)': r.hsn_b2b.map((h) => [h.hsn, h.user_desc || null, h.uqc, h.qty, m(h.val), h.rt, m(h.txval), m(0), m(h.camt), m(h.samt), m(0)]),
    'hsn(b2c)': r.hsn_b2c.map((h) => [h.hsn, h.user_desc || null, h.uqc, h.qty, m(h.val), h.rt, m(h.txval), m(0), m(h.camt), m(h.samt), m(0)]),
    docs: r.docs.map((d) => [d.doc_typ, d.from, d.to, d.totnum, d.cancel]),
  };
}

// row 3 of each sheet: the template's formulas, each with its value worked out here (Excel shows it straight away)
function summaryRow(formulas, data) {
  const colIdx = (c) => [...c].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const val = (row, i) => { const c = row[i]; const v = c && typeof c === 'object' ? c.v : c; return v; };
  const sumCol = (i) => data.reduce((t, row) => t + (Number(val(row, i)) || 0), 0);
  const keys = (i) => data.map((row) => val(row, i)).filter((v) => v !== null && v !== undefined && v !== '').map(String);
  const evaluate = (f) => {
    let m = f.match(/^SUM\(([A-Z]+)5:\1\d+\)$/);
    if (m) return Math.round(sumCol(colIdx(m[1])) * 100) / 100;
    m = f.match(/^SUMPRODUCT\(\(([A-Z]+)5:\1\d+<>""\)\/COUNTIF\(\1\d+:\1\d+,\1\d+:\1\d+&""\)\)$/);
    if (m) return new Set(keys(colIdx(m[1]))).size;
    m = f.match(/^SUMPRODUCT\(1\/COUNTIF\(([A-Z]+)5:\1\d+,\1\d+:\1\d+&""\),([A-Z]+)5:\2\d+\)$/);
    if (m) {
      const k = colIdx(m[1]);
      const count = new Map();
      for (const row of data) count.set(String(val(row, k) ?? ''), (count.get(String(val(row, k) ?? '')) || 0) + 1);
      return Math.round(data.reduce((t, row) => t + (Number(val(row, colIdx(m[2]))) || 0) / count.get(String(val(row, k) ?? '')), 0) * 100) / 100;
    }
    return 0;
  };
  return formulas.map((f) => {
    if (f === null || f === undefined) return null;
    if (typeof f !== 'string') return { v: f };
    const v = evaluate(f);
    return /^SUM\(/.test(f) ? { f, v, s: 'm' } : { f, v };
  });
}

function toXlsx(r) {
  const rows = sheetRows(r);
  const help = [
    [{ v: `GSTR-1 for ${r.period.label}: ${r.name}`, s: 't' }],
    [`GSTIN ${r.gstin} · return period ${r.period.fp} · financial year ${r.period.fy} · made ${nowIST().slice(0, 16)}`],
    [],
    ['Made by the shop\'s billing software in the layout of the GST Offline Tool\'s "GSTR1 Excel Workbook Template" (V2.2).'],
    ['Each sheet: summary in rows 1-3, column names in row 4, data from row 5. Sheets with nothing to report are left empty.'],
    [],
    ['To file:'],
    ['1. Easiest: in the billing software, Reports → GST returns → "JSON for the GST portal". On gst.gov.in: Returns Dashboard → GSTR-1 → Prepare offline → Upload.'],
    ['2. Or open the GST Offline Tool → New → GSTR-1 → Import files → Import Excel → choose this file → Generate JSON file to upload.'],
    [],
    ['Where the sales went:'],
    ['b2b,sez,de – bills of customers with a GSTIN (taxable lines, one row per GST rate).'],
    ['b2cs – every other bill: taxable sales by GST rate, after returns.'],
    ['exemp – exempt, nil-rated and non-GST sales (fresh vegetables, fruits…), after returns.'],
    ['cdnr – returns on bills of customers with a GSTIN (credit notes).'],
    ['hsn(b2b), hsn(b2c) – HSN summary, B2B and B2C bills apart.'],
    ['docs – bill numbers and credit note numbers issued in the month.'],
  ];
  const sheets = [{ name: 'Help Instruction', rows: help, widths: [140] }];
  for (const [name, r1, r2, r3, cols] of SHEETS) {
    const data = rows[name] || [];
    sheets.push({ name, freeze: 4, widths: cols.map((c) => Math.min(40, Math.max(12, c.length + 2))),
      rows: [r1.map((v) => (v === null ? null : { v, s: 'b' })), r2.map((v) => (v === null ? null : { v, s: 'h' })), summaryRow(r3, data),
        cols.map((c) => ({ v: c, s: 'h' })), ...data] });
  }
  const master = [['UQC', 'Tax Rate', 'POS', 'Nature  of Document', 'Invoice Type', 'Type', 'Reverse Charge/Provisional Assessment', 'Note Type', 'UR Type']];
  const posList = Object.keys(STATES).sort((a, b) => Number(a) - Number(b)).map((k) => posText(String(k).padStart(2, '0')));
  const invTypes = ['Regular B2B', 'SEZ supplies with payment', 'SEZ supplies without payment', 'Deemed Exp', 'Intra-State supplies attracting IGST'];
  for (let i = 0; i < UQC_LIST.length; i += 1) {
    master.push([UQC_LIST[i], RATES[i] ?? null, posList[i] ?? null, DOC_TYPES[i] ?? null, invTypes[i] ?? null, ['OE', 'E'][i] ?? null, ['N', 'Y'][i] ?? null,
      ['C', 'D'][i] ?? null, ['B2CL', 'EXPWP', 'EXPWOP'][i] ?? null]);
  }
  sheets.push({ name: 'master', rows: master, hidden: true });
  return xlsx.book(sheets, { active: 1 });
}

// rows of one table to paste into the template's sheet (row 5 down): tab-separated, as the screen's "Copy rows" gives.
// Amounts with 2 decimals; rates and quantities as they are.
function pasteRows(r, sheet, rows = sheetRows(r)) {
  return (rows[sheet] || []).map((row) => row.map((c) => {
    const o = c && typeof c === 'object' ? c : { v: c };
    if (o.v === null || o.v === undefined) return '';
    if (typeof o.v === 'number') return o.s === 'm' ? o.v.toFixed(2) : String(o.v);
    return String(o.v).replace(/[\t\r\n]+/g, ' ');
  }).join('\t')).join('\n');
}
const PASTE = { b2b: 'b2b,sez,de', b2cs: 'b2cs', cdnr: 'cdnr', nil: 'exemp', hsn_b2b: 'hsn(b2b)', hsn_b2c: 'hsn(b2c)', docs: 'docs' };
function pasteAll(r) {
  const rows = sheetRows(r);
  return Object.fromEntries(Object.entries(PASTE).map(([k, sheet]) => [k, pasteRows(r, sheet, rows)]));
}

// ------------------------------------------------------------------ fixes from the GST screen (owner)
// Set a product's HSN and/or GST type. The month on screen follows: its bill lines of this product take the new HSN, and
// lines billed while the type was "Not set yet" take an exempt / nil-rated / non-GST type (they were billed at 0 %).
// A taxable type with a rate changes the product for new bills only: bills already printed keep the GST they carried.
const CLASS_NAME = { exempt: 'Exempt', nil: 'Nil-rated', nongst: 'Non-GST' };
function checkFix(x, minDigits) {
  const out = { item_id: Number(x.item_id) };
  if (!out.item_id) throw new UserError('Product not found.', 404);
  if (x.hsn !== undefined) {
    out.hsn = String(x.hsn || '').replace(/\D/g, '');
    const why = hsnProblem(out.hsn, minDigits);
    if (why) throw new UserError(`HSN ${out.hsn || '(empty)'}: ${why}.`);
  }
  if (x.tax_class !== undefined) {
    out.tax_class = String(x.tax_class);
    if (!['exempt', 'nil', 'nongst', 'taxable'].includes(out.tax_class)) throw new UserError('Choose the GST type.');
    if (out.tax_class === 'taxable') {
      out.gst_rate = Number(x.gst_rate);
      if (![0.25, 3, 5, 12, 18, 28, 40].includes(out.gst_rate)) throw new UserError('Choose the GST rate.');
    }
  }
  if (out.hsn === undefined && out.tax_class === undefined) throw new UserError('Nothing to change.');
  return out;
}
async function fixMany(body, user) {
  const p = period(body.month);
  if ((await getMap('gst_filed'))[p.month]) throw new UserError(`GSTR-1 for ${p.label} is marked filed. Mark it "not filed" first to change it.`);
  const list = [].concat(body.items || []).slice(0, 5000);
  if (!list.length) throw new UserError('Nothing to change.');
  const minDigits = (await prefs()).hsn_digits;
  const fixes = list.map((x) => checkFix(x, minDigits));               // every row checked before anything is saved
  const ids = [...new Set(fixes.map((f) => f.item_id))];
  const done = [];
  await db.tx(async (q) => {
    const rows = await q(`SELECT id, name, hsn FROM items WHERE id IN (${ids.map(() => '?').join(',')}) FOR UPDATE`, ids);
    const byId = new Map(rows.map((r) => [Number(r.id), r]));
    if (ids.some((id) => !byId.has(id))) throw new UserError('Product not found.', 404);
    const groups = new Map();                                          // one UPDATE per distinct change, not per product
    const add = (key, id) => groups.set(key, [...(groups.get(key) || []), id]);
    for (const f of fixes) {
      const item = byId.get(f.item_id);
      const what = [];
      if (f.hsn !== undefined) { add(`hsn|${f.hsn}`, f.item_id); what.push(`HSN ${item.hsn || '-'} → ${f.hsn}`); }
      if (f.tax_class === 'taxable') { add(`taxable|${f.gst_rate}`, f.item_id); what.push(`GST type → Taxable ${f.gst_rate} % (new bills)`); }
      else if (f.tax_class) { add(`class|${f.tax_class}`, f.item_id); what.push(`GST type → ${CLASS_NAME[f.tax_class]}`); }
      done.push(`${item.name}: ${what.join(', ')}`);
    }
    for (const [key, list] of groups) {
      const [kind, val] = key.split('|');
      const inIds = list.map(() => '?').join(',');
      if (kind === 'hsn') {
        await q(`UPDATE items SET hsn=? WHERE id IN (${inIds})`, [val, ...list]);
        await q(`UPDATE sale_lines l JOIN sales x ON x.id=l.sale_id SET l.hsn=?
          WHERE l.item_id IN (${inIds}) AND x.business_date BETWEEN ? AND ?`, [val, ...list, p.from, p.to]);
      } else if (kind === 'taxable') {                                 // this month's bills stay as billed
        await q(`UPDATE items SET tax_class='taxable', gst_rate=? WHERE id IN (${inIds})`, [Number(val).toFixed(2), ...list]);
      } else {
        await q(`UPDATE items SET tax_class=?, gst_rate=0 WHERE id IN (${inIds})`, [val, ...list]);
        await q(`UPDATE sale_lines l JOIN sales x ON x.id=l.sale_id SET l.tax_class=?
          WHERE l.item_id IN (${inIds}) AND x.business_date BETWEEN ? AND ? AND l.gst_rate=0 AND (l.tax_class IS NULL OR l.tax_class='unset')`,
        [val, ...list, p.from, p.to]);
      }
    }
    await require('./auth').audit({ user_id: user ? user.id : null, action: 'gst_fix',
      summary: `GSTR-1 ${p.label}: ${done.length === 1 ? done[0] : `${done.length} products (${done.slice(0, 3).join('; ')}…)`}` }, q);
  });
  return { count: done.length, changes: done.length === 1 ? [done[0].split(': ').slice(1).join(': ')] : [`${done.length} products`] };
}
const fixItem = (body, user) => fixMany({ month: body.month, items: [body] }, user);

// ------------------------------------------------------------------ filed or not, and the reminder before the 9th
async function markFiled(month, user, filed = true, arn = '') {
  const p = period(month);
  const map = await getMap('gst_filed');
  if (filed) map[p.month] = { on: todayIST(), by: user ? user.name || '' : '', arn: String(arn || '').replace(/[^A-Za-z0-9]/g, '').slice(0, 20) };
  else delete map[p.month];
  await putMap('gst_filed', map);
  await require('./auth').audit({ user_id: user ? user.id : null, action: 'gstr1_filed', summary: `GSTR-1 ${p.label} ${filed ? 'marked filed' : 'marked not filed'}` });
  return map[p.month] || null;
}

// The return to file now: last month's GSTR-1, from the 1st of this month until it is marked filed.
// stage: soon (1st-8th) · today (9th) · last (10th-11th, due on the 11th) · late (after the 11th)
async function reminder(today = todayIST()) {
  const d = new Date(`${today}T00:00:00Z`);
  const p = period(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - 1, 1)).toISOString().slice(0, 7));
  const filed = (await getMap('gst_filed'))[p.month] || null;
  if (filed) return { ...p, filed, stage: 'filed' };
  const day = d.getUTCDate();
  const stage = day < 9 ? 'soon' : day === 9 ? 'today' : day <= 11 ? 'last' : 'late';
  const days = Math.round((new Date(`${p.remind}T00:00:00Z`) - d) / 86400000);
  return { ...p, filed: null, stage, days_to_9th: days, days_to_due: days + 2 };
}

function reminderText(rm) {
  const dm = (s) => `${Number(s.slice(8, 10))} ${MONTHS[Number(s.slice(5, 7)) - 1].slice(0, 3)}`;
  if (!rm || rm.filed) return '';
  if (rm.stage === 'late') return `GSTR-1 for ${rm.label} is late (last date was ${dm(rm.due)}). File it now: late fee runs every day.`;
  if (rm.stage === 'last') return `GSTR-1 for ${rm.label}: last date ${dm(rm.due)}. File it today.`;
  if (rm.stage === 'today') return `GSTR-1 for ${rm.label}: file today (${dm(rm.remind)}). Last date ${dm(rm.due)}.`;
  return `GSTR-1 for ${rm.label}: file before ${dm(rm.remind)} (last date ${dm(rm.due)}).`;
}

// Email to the shop's mailbox (when email is set up: SMTP in Hostinger) on the 1st, 6th and 9th, from 9 am, until GSTR-1 is
// marked filed. Runs from an hourly timer on the billing site; a failed send is tried again the next hour.
async function remindTick(now = nowIST()) {
  const mail = require('./mail');
  if (!mail.enabled()) return null;
  const cfg = await settings.load();
  const to = String(cfg.shop_email || process.env.SMTP_FROM || process.env.SMTP_USER || '').trim();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(to)) return null;
  const today = now.slice(0, 10);
  const day = Number(today.slice(8, 10));
  const hour = Number(now.slice(11, 13));
  if (day > 11 || hour < 9 || hour >= 21) return null;
  const rm = await reminder(today);
  if (rm.filed) return null;
  const step = day >= 9 ? 9 : day >= 6 ? 6 : 1;
  const key = `${rm.month}:${step}`;
  const sent = await getMap('gst_mail');
  if (sent[key]) return null;
  const text = `${reminderText(rm)}\n\nOpen the billing software: Reports → GST returns. Download "JSON for the GST portal" and upload it on gst.gov.in (Returns Dashboard → GSTR-1 → Prepare offline → Upload), then file with DSC or EVC. After filing, press "Mark as filed" so these reminders stop.\n\n${cfg.name}`;
  try { await mail.send({ to, subject: `GSTR-1 for ${rm.label}: file before ${Number(rm.remind.slice(8, 10))}th`, text }); } catch (_) { return null; }
  const keep = new Date(Date.UTC(Number(rm.month.slice(0, 4)), Number(rm.month.slice(5, 7)) - 7, 1)).toISOString().slice(0, 7);
  for (const k of Object.keys(sent)) if (k.slice(0, 7) < keep) delete sent[k];       // the last six months are enough
  sent[key] = now;
  await putMap('gst_mail', sent);
  return key;
}

module.exports = {
  STATES, RATES, UQC, UQC_LIST, DOC_TYPES, NIL_ROWS, PORTAL_NIL, VERSION, gstinProblem, gstinCheckChar, hsnName, hsnProblem, hsnSearch, period,
  prefs, savePrefs, gstr1, fixItem, fixMany, suggestHsn, suggestClass, toJson, jsonName, toXlsx, pasteRows, pasteAll, series, userDesc, treat, markFiled, reminder, reminderText, remindTick, posText,
};
