// TaraPDF gömülü liste çözücüsü. Liste adresin # kısmında durur; tarayıcı bu kısmı
// sunucuya göndermez, çözme telefonda yapılır. Biçim lib/biz/qr_embed.dart ile aynıdır:
// {"v":1,"n":ad,"c":para birimi,"l":dil,"e":"YYYY-AA-GG","p":telefon,"a":adres,
//  "s":[[bölüm,[[kalem,fiyat,alerjen bitleri,işaret bitleri,gramaj,açıklama],…]],…]}
// Güvenlik: içerik yalnız textContent ile basılır (HTML/bağlantı yok); dış betik yok.
'use strict';

/* global I18N */

const FROM_BIT = 1 << 15;
const SUFFIX = { TRY: 'TL', AED: 'AED', EGP: 'EGP', SAR: 'SAR', AZN: 'AZN', MAD: 'MAD' };

function b64urlToBytes(s) {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Küçük raw-deflate çözücü (RFC 1951, zlib'in puff.c yapısı): DecompressionStream
// olmayan eski tarayıcılar için.
function inflateRaw(data) {
  let pos = 0;
  let bit = 0;
  const out = [];
  const bits = (n) => {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (pos >= data.length) throw new Error('eof');
      v |= ((data[pos] >> bit) & 1) << i;
      if (++bit === 8) {
        bit = 0;
        pos++;
      }
    }
    return v;
  };
  const build = (lengths) => {
    const counts = new Uint16Array(16);
    const offs = new Uint16Array(16);
    for (const l of lengths) counts[l]++;
    counts[0] = 0;
    for (let i = 1; i < 16; i++) offs[i] = offs[i - 1] + counts[i - 1];
    const symbols = new Uint16Array(lengths.length);
    for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
    return { counts, symbols };
  };
  const decode = (t) => {
    let code = 0;
    let first = 0;
    let index = 0;
    for (let len = 1; len < 16; len++) {
      code |= bits(1);
      const count = t.counts[len];
      if (code - count < first) return t.symbols[index + (code - first)];
      index += count;
      first = (first + count) << 1;
      code <<= 1;
    }
    throw new Error('code');
  };
  const LBASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEXT = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DBASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DEXT = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const codes = (lt, dt) => {
    for (;;) {
      let sym = decode(lt);
      if (sym < 256) {
        out.push(sym);
      } else if (sym === 256) {
        return;
      } else {
        sym -= 257;
        if (sym >= 29) throw new Error('len');
        const len = LBASE[sym] + bits(LEXT[sym]);
        const ds = decode(dt);
        if (ds >= 30) throw new Error('dist');
        const dist = DBASE[ds] + bits(DEXT[ds]);
        if (dist > out.length) throw new Error('far');
        for (let i = 0; i < len; i++) out.push(out[out.length - dist]);
      }
      if (out.length > MAX_JSON) throw new Error('big');
    }
  };
  let fixed = null;
  for (;;) {
    const last = bits(1);
    const type = bits(2);
    if (type === 0) {
      if (bit) {
        bit = 0;
        pos++;
      }
      if (pos + 4 > data.length) throw new Error('eof');
      const len = data[pos] | (data[pos + 1] << 8);
      const nlen = data[pos + 2] | (data[pos + 3] << 8);
      pos += 4;
      if ((len ^ 0xffff) !== nlen || pos + len > data.length) throw new Error('stored');
      for (let i = 0; i < len; i++) out.push(data[pos++]);
    } else if (type === 1) {
      if (!fixed) {
        const l = new Array(288).fill(8, 0, 144).fill(9, 144, 256).fill(7, 256, 280).fill(8, 280, 288);
        fixed = [build(l), build(new Array(30).fill(5))];
      }
      codes(fixed[0], fixed[1]);
    } else if (type === 2) {
      const nlen = bits(5) + 257;
      const ndist = bits(5) + 1;
      const ncode = bits(4) + 4;
      const ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];
      const cl = new Array(19).fill(0);
      for (let i = 0; i < ncode; i++) cl[ORDER[i]] = bits(3);
      const ct = build(cl);
      const lens = [];
      while (lens.length < nlen + ndist) {
        const sym = decode(ct);
        if (sym < 16) {
          lens.push(sym);
        } else if (sym === 16) {
          if (!lens.length) throw new Error('repeat');
          const prev = lens[lens.length - 1];
          for (let r = 3 + bits(2); r > 0; r--) lens.push(prev);
        } else if (sym === 17) {
          for (let r = 3 + bits(3); r > 0; r--) lens.push(0);
        } else {
          for (let r = 11 + bits(7); r > 0; r--) lens.push(0);
        }
      }
      codes(build(lens.slice(0, nlen)), build(lens.slice(nlen, nlen + ndist)));
    } else {
      throw new Error('block');
    }
    if (last) break;
  }
  return new Uint8Array(out);
}

// Sınırlar: QR'ye sığan liste birkaç KB'dir. Elle uzatılmış adres ya da sıkıştırma bombası
// telefondaki tarayıcıyı kilitlemesin.
const MAX_FRAGMENT = 16 * 1024;
const MAX_JSON = 1 << 20;

async function inflate(bytes) {
  if (typeof DecompressionStream === 'function') {
    let reader = null;
    try {
      reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    } catch (_) {
      // Eski motor 'deflate-raw' tanımıyorsa yedek çözücü.
    }
    if (reader) {
      const chunks = [];
      let total = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.length;
        if (total > MAX_JSON) {
          reader.cancel();
          throw new Error('big');
        }
        chunks.push(value);
      }
      const out = new Uint8Array(total);
      let at = 0;
      for (const c of chunks) {
        out.set(c, at);
        at += c.length;
      }
      return out;
    }
  }
  return inflateRaw(bytes);
}

async function decodeList(fragment) {
  if (fragment.length > MAX_FRAGMENT) throw new Error('long');
  const json = new TextDecoder('utf-8').decode(await inflate(b64urlToBytes(fragment)));
  const d = JSON.parse(json);
  if (!d || d.v !== 1 || typeof d.n !== 'string' || !Array.isArray(d.s)) throw new Error('format');
  return d;
}

function pickLang(l) {
  const want = [l, ...(navigator.languages || [navigator.language || 'en'])].filter(Boolean).map((x) => String(x).slice(0, 2).toLowerCase());
  return want.find((x) => I18N[x]) || 'en';
}

function fill(template, key, value) {
  return template.replace('{' + key + '}', value);
}

function money(v, currency, lang) {
  const whole = Number.isInteger(v);
  const code = SUFFIX[currency];
  if (!currency || code) {
    const n = new Intl.NumberFormat(lang, { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(v);
    return code ? n + ' ' + code : n;
  }
  try {
    return new Intl.NumberFormat(lang, { style: 'currency', currency, minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 }).format(v);
  } catch (_) {
    return new Intl.NumberFormat(lang).format(v) + ' ' + currency;
  }
}

function dateText(iso, lang) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m) return '';
  if (lang === 'tr') return m[3] + '.' + m[2] + '.' + m[1];
  try {
    return new Intl.DateTimeFormat(lang, { dateStyle: 'medium' }).format(new Date(+m[1], +m[2] - 1, +m[3]));
  } catch (_) {
    return iso;
  }
}

// Liste düz metin olarak basılır (HTML yorumlanmaz); tek bir metin sayfayı dolduramaz.
function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = String(text).slice(0, 400);
  return e;
}

function render(d) {
  const lang = pickLang(d.l);
  const t = I18N[lang];
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  document.title = d.n.slice(0, 80);
  const root = document.getElementById('list');
  root.textContent = '';

  const head = el('header', 'head');
  head.append(el('h1', null, d.n));
  if (typeof d.a === 'string' && d.a) head.append(el('p', 'contact', d.a));
  if (typeof d.p === 'string' && d.p) {
    const ph = el('p', 'contact');
    ph.append(el('bdi', 'phone', d.p));
    head.append(ph);
  }
  const eff = dateText(d.e, lang);
  if (eff) {
    // Tarih ayrı yalıtılır: Arapça (sağdan sola) satırda rakamlar karışmasın.
    const [before, after = ''] = t.effective.split('{date}');
    const p = el('p', 'effective', before);
    p.append(el('bdi', null, eff), after);
    head.append(p);
  }
  root.append(head);

  const usedAllergens = new Set();
  for (const sec of d.s.slice(0, 80)) {
    if (!Array.isArray(sec) || typeof sec[0] !== 'string' || !Array.isArray(sec[1])) continue;
    const box = el('section', 'sec');
    if (sec[0]) box.append(el('h2', null, sec[0]));
    const list = el('ul', 'items');
    for (const it of sec[1].slice(0, 500)) {
      if (!Array.isArray(it) || typeof it[0] !== 'string') continue;
      const [name, price, al = 0, fl = 0, grams = 0, desc = ''] = it;
      const li = el('li', 'item');
      const top = el('div', 'row');
      const nm = el('span', 'name', name);
      if (Number.isFinite(grams) && grams > 0) nm.append(el('span', 'grams', ' ' + grams + ' g'));
      top.append(nm);
      let priceText = t.askPrice;
      if (typeof price === 'number' && Number.isFinite(price)) {
        const p = money(price, d.c, lang);
        priceText = fl & FROM_BIT ? fill(t.priceFrom, 'price', p) : p;
      }
      top.append(el('span', 'price', priceText));
      li.append(top);
      if (typeof desc === 'string' && desc) li.append(el('p', 'desc', desc));
      const tags = [];
      for (let k = 0; k < t.flags.length; k++) if (fl & (1 << k)) tags.push(t.flags[k]);
      const nums = [];
      for (let k = 0; k < 14; k++) {
        if (al & (1 << k)) {
          nums.push(k + 1);
          usedAllergens.add(k);
        }
      }
      if (tags.length || nums.length) {
        const meta = el('p', 'meta', tags.join(' · '));
        if (nums.length) meta.append(el('span', 'al', (tags.length ? ' · ' : '') + t.allergens + ': ' + nums.join(', ')));
        li.append(meta);
      }
      list.append(li);
    }
    box.append(list);
    root.append(box);
  }

  if (usedAllergens.size) {
    const legend = el('section', 'legend');
    legend.append(el('h2', null, t.allergens));
    const ol = el('ol', null);
    for (let k = 0; k < 14; k++) {
      if (!usedAllergens.has(k)) continue;
      const li = el('li', null, t.allergenNames[k]);
      li.value = k + 1;
      ol.append(li);
    }
    legend.append(ol);
    root.append(legend);
  }

  document.getElementById('notice').textContent = t.notice;
  document.getElementById('made').textContent = t.madeWith;
}

function broken() {
  const lang = pickLang('');
  const t = I18N[lang];
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  const root = document.getElementById('list');
  root.textContent = '';
  root.append(el('p', 'broken', t.broken));
  document.getElementById('notice').textContent = '';
  document.getElementById('made').textContent = t.madeWith;
}

async function main() {
  const frag = location.hash.slice(1);
  if (!frag) return broken();
  try {
    render(await decodeList(frag));
  } catch (_) {
    broken();
  }
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', main);
  main();
}

// Node'da test için (tarayıcıda module yok).
if (typeof module !== 'undefined') module.exports = { inflateRaw, b64urlToBytes, money, dateText };
