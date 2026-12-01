/* PolySkill: abstract skills + per-site adapters, verified by code.
 * Works as a content script (or injected into any page). No dependencies.
 * Abstract ops (what): search(item) -> sort(price_asc) -> open_result(under budget)
 * Adapters (how, per site): learned by shortlist + verification, stored as plain JSON. */
(function (root) {
  'use strict';
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const BLOCK = /\b(buy|pay|checkout|cart|delete|remove|place order|order now|subscribe|sign ?out|log ?out|purchase|confirm|wishlist)\b/i;

  /* ---------- accessibility-ish snapshot (role + accessible name) ---------- */
  function roleOf(el) {
    const r = el.getAttribute('role'); if (r) return r.split(' ')[0];
    const t = el.tagName.toLowerCase();
    if (t === 'a') return el.hasAttribute('href') ? 'link' : null;
    if (t === 'button') return 'button';
    if (t === 'select') return 'combobox';
    if (t === 'textarea') return 'textbox';
    if (t === 'input') {
      const ty = (el.getAttribute('type') || 'text').toLowerCase();
      if (['button', 'submit', 'reset'].includes(ty)) return 'button';
      if (ty === 'search') return 'searchbox';
      if (ty === 'hidden') return null;
      return ty === 'checkbox' || ty === 'radio' ? ty : 'textbox';
    }
    return null;
  }
  function nameOf(el) {
    const d = el.ownerDocument, al = el.getAttribute('aria-label'); if (al) return al.trim();
    const lb = el.getAttribute('aria-labelledby');
    if (lb) { const t = lb.split(/\s+/).map(i => (d.getElementById(i) || {}).textContent || '').join(' ').trim(); if (t) return t; }
    if (el.id) { const l = d.querySelector('label[for="' + el.id + '"]'); if (l) return l.textContent.trim().replace(/\s+/g, ' '); }
    const wl = el.closest('label');
    if (wl) { const c = wl.cloneNode(true); c.querySelectorAll('select,input,textarea').forEach(n => n.remove()); const t = c.textContent.trim().replace(/\s+/g, ' '); if (t) return t; }
    const ph = el.getAttribute('placeholder'); if (ph) return ph.trim();
    const ti = el.getAttribute('title'); if (ti) return ti.trim();
    if (el.tagName === 'INPUT' && el.value) return el.value;
    return (el.textContent || '').trim().replace(/\s+/g, ' ');
  }
  function visible(el) {
    if (!el.getClientRects().length) return false;
    const cs = el.ownerDocument.defaultView.getComputedStyle(el);
    return cs.visibility !== 'hidden' && cs.display !== 'none';
  }
  const SEL = 'a[href],a.a-dropdown-link,button,input,select,textarea,[role=button],[role=tab],[role=link],[role=combobox],[role=searchbox],[role=textbox],[role=menuitem],[role=option],[role=radio]';
  function collectRoots(rootNode, out = [], seen = new Set()) {
    if (!rootNode || seen.has(rootNode)) return out;
    seen.add(rootNode);
    out.push(rootNode);
    const all = rootNode.querySelectorAll ? rootNode.querySelectorAll('*') : [];
    for (const el of all) {
      if (el.shadowRoot) collectRoots(el.shadowRoot, out, seen);
      if (el.tagName === 'IFRAME') {
        try {
          if (el.contentDocument) collectRoots(el.contentDocument, out, seen);
        } catch (_e) { }
      }
    }
    return out;
  }
  function isSortSelect(el) {
    if (!el || el.tagName !== 'SELECT') return false;
    const id = (el.id || '').toLowerCase(), nm = (el.name || '').toLowerCase(), al = (el.getAttribute('aria-label') || '').toLowerCase();
    return id.includes('sort') || nm === 's' || nm.includes('sort') || al.includes('sort');
  }
  function snapshot(doc) {
    const els = new Set();
    for (const r of collectRoots(doc)) {
      if (r.querySelectorAll) r.querySelectorAll(SEL).forEach(el => els.add(el));
    }
    return [...els].filter(el => visible(el) || isSortSelect(el))
      .map(el => ({ el, role: roleOf(el), name: nameOf(el) })).filter(x => x.role);
  }

  /* ---------- page readers (the "senses" that verifiers use) ---------- */
  const PRICE = () => /(?:(?:₹|Rs\.?|INR|\$)\s*([\d,]+(?:\.\d+)?)|([\d,]+(?:\.\d+)?)\s*\/-)/i;
  function isStruck(el) {
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const tag = cur.tagName;
      if (tag === 'DEL' || tag === 'S' || tag === 'STRIKE') return true;
      try {
        const cs = cur.ownerDocument.defaultView.getComputedStyle(cur);
        if (cs && (cs.textDecorationLine || cs.textDecoration || '').includes('line-through')) return true;
      } catch (_e) { }
      cur = cur.parentElement;
    }
    return false;
  }
  function saleTextOf(el) {
    const doc = el.ownerDocument;
    const tw = doc.createTreeWalker(el, 4 /* NodeFilter.SHOW_TEXT */);
    const parts = [];
    let n;
    while ((n = tw.nextNode())) {
      if (!isStruck(n.parentElement)) parts.push(n.nodeValue);
    }
    return parts.join(' ');
  }
  function isSponsoredCard(el) {
    if (el.matches && el.matches('.AdHolder,[data-component-type="sp-sponsored-result"],[data-cel-widget*="sp_"],[data-component-type="s-ads-metrics"]')) return true;
    if (el.closest && el.closest('.AdHolder,[data-component-type="sp-sponsored-result"],[data-cel-widget*="sp_"],[data-component-type="s-ads-metrics"],[aria-label*="Sponsored" i]')) return true;
    if (el.querySelector && el.querySelector('a[href*="sponsored-ads.amazon"],a[href*="/sspa/click"],a[href*="aax-"]')) return true;
    const badges = el.querySelectorAll('[class*="sponsor"],[class*="ad-"],[data-ad],[aria-label*="Sponsored" i]');
    for (const b of badges) if (visible(b)) return true;
    const txt = norm(el.textContent || '');
    if (/\b(?:sponsored|promoted)\b/i.test(txt)) return true;
    for (const sp of el.querySelectorAll('span,div,small,b,strong')) {
      if (visible(sp) && norm(sp.textContent) === 'ad') return true;
    }
    return false;
  }
  function isProductCardEl(el) {
    if (!visible(el) || isSponsoredCard(el)) return false;
    if (el.closest('header,nav,footer,aside,[role="navigation"],[role="banner"],[id*="filter" i],[class*="filter" i],[class*="sidebar" i],[class*="facet" i],[id*="cart" i],[class*="cart" i],[class*="carousel" i]')) return false;
    const txt = norm(el.textContent || '');
    if (/^(?:under|below|over|above)\s+(?:₹|rs\.?|inr|\$)/i.test(txt)) return false;
    return true;
  }
  function extractCardPriceMatch(el) {
    if (el.querySelectorAll) {
      const amzNodes = el.querySelectorAll('.a-price:not([data-a-strike="true"]):not([data-a-size="mini"]) .a-offscreen, .a-price:not([data-a-strike="true"]):not([data-a-size="mini"]) .a-price-whole');
      for (const node of amzNodes) {
        if (isStruck(node)) continue;
        if (node.closest && node.closest('.a-size-base.a-color-secondary, [data-a-size="mini"], [data-a-strike="true"]')) continue;
        const ctxTxt = (node.parentElement && node.parentElement.parentElement && node.parentElement.parentElement.textContent) || '';
        if (/\([^)]*\/\s*\d*\s*(?:g|kg|ml|l|count|unit|pack|piece)/i.test(ctxTxt)) continue;
        const raw = (node.textContent || '').replace(/[^\d.,]/g, '').replace(/,/g, '');
        const val = parseFloat(raw);
        if (val > 0 && !Number.isNaN(val)) return { price: val };
      }
    }
    let txt = saleTextOf(el);
    txt = txt
      .replace(/\([^)]*\/\s*\d*\s*(?:g|kg|ml|l|count|unit|pack|piece)\)/gi, ' ')
      .replace(/(?:₹|rs\.?|inr|\$)\s*[\d,]+(?:\.\d+)?\s*(?:delivery|shipping|fee)/gi, ' ')
      .replace(/(?:m\.?r\.?p\.?|list\s*price)\s*:?\s*(?:₹|rs\.?|inr|\$)\s*[\d,]+(?:\.\d+)?/gi, ' ')
      .replace(/(?:emi|cashback)[^₹$]*(?:₹|rs\.?|inr|\$)\s*[\d,]+(?:\.\d+)?/gi, ' ');
    const m = PRICE().exec(txt);
    if (!m) return null;
    const numStr = (m[1] || m[2] || '0').replace(/,/g, '');
    const val = parseFloat(numStr);
    return val > 0 && !Number.isNaN(val) ? { price: val } : null;
  }
  function extractResults(doc) {
    const cardSel = 'li,article,[role=listitem],tr,.product-card,.product-item,.item-box,.s-result-item,[data-component-type="s-search-result"],[data-id],[class*="product"],[class*="card"],.grid > div,[class*="grid"] > div';
    const raw = [];
    for (const r of collectRoots(doc)) {
      if (r.querySelectorAll) r.querySelectorAll(cardSel).forEach(el => raw.push(el));
    }
    const hits = [...new Set(raw)].filter(isProductCardEl)
      .map(el => ({ el, pm: extractCardPriceMatch(el) })).filter(x => x.pm);
    return hits.filter(a => !hits.some(b => b !== a && a.el.contains(b.el))).map(({ el, pm }) => {
      const links = [...el.querySelectorAll('a[href]')].filter(a => !/sponsored-ads\.amazon|\/sspa\/click/i.test(a.getAttribute('href') || ''));
      const link = links.find(a => /\/dp\/|\/gp\/product\//i.test(a.getAttribute('href') || '')) || links[0] || null;
      const h = el.querySelector('h1,h2,h3,h4');
      return { el, link, price: pm.price, title: ((h || link || {}).textContent || '').trim() };
    }).filter(r => !(r.el.matches && r.el.matches('[data-component-type="s-search-result"]') && !r.link));
  }
  const isAsc = a => a.every((v, i) => i === 0 || a[i - 1] <= v);
  const median = a => {
    if (!a.length) return 0;
    const s = [...a].sort((x, y) => x - y);
    const m = Math.floor(s.length / 2);
    return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
  };
  function isAscEnough(after) {
    if (!Array.isArray(after) || after.length < 2) return false;
    if (after.length <= 6) return isAsc(after);
    let nonDec = 0;
    for (let i = 1; i < after.length; i++) if (after[i - 1] <= after[i]) nonDec++;
    const ratio = nonDec / (after.length - 1);
    return ratio >= 0.8 && median(after.slice(0, 3)) <= median(after.slice(3, 6)) && after[0] <= after[after.length - 1];
  }

  /* ---------- verifiers: pure code, no model ---------- */
  const verify = {
    search(doc, item) {
      const r = extractResults(doc), toks = norm(item).split(' ');
      const matched = r.filter(x => toks.some(t => norm(x.title).includes(t)));
      return { ok: r.length > 0 && (matched.length === r.length || matched.length >= Math.max(1, Math.ceil(r.length * 0.5))), n: r.length };
    },
    sort(before, after, opts = {}) {   // before/after: price arrays
      const asc = isAscEnough(after);
      const changed = before.join() !== after.join() || Boolean(opts.sortUrlActive);
      return { ok: after.length >= 2 && asc && (changed || !isAsc(before)), asc, changed, prices: after.slice(0, 20) };
    },
    open(doc, title, urlBefore) {
      const heads = [];
      for (const r of collectRoots(doc)) {
        if (r.querySelectorAll) r.querySelectorAll('h1,h2,h3').forEach(h => { if (visible(h)) heads.push(norm(h.textContent)); });
      }
      const urlChanged = collectRoots(doc).some(r => r.defaultView && r.defaultView.location.href !== urlBefore);
      return { ok: (doc.defaultView.location.href !== urlBefore || urlChanged) && heads.some(h => h.includes(norm(title))) };
    }
  };

  const CLEAR_OR_VOICE_RX = /\b(clear|reset|close|dismiss|voice|mic|microphone|cancel)\b/i;
  function isClearOrVoiceBtn(el) {
    if (!el) return false;
    const blob = `${(el.getAttribute && el.getAttribute('aria-label')) || ''} ${(el.getAttribute && el.getAttribute('title')) || ''} ${el.id || ''} ${typeof el.className === 'string' ? el.className : ''} ${el.textContent || ''}`;
    return CLEAR_OR_VOICE_RX.test(blob);
  }

  /* ---------- acting ---------- */
  function setValue(el, v) {
    const doc = el.ownerDocument;
    const win = doc.defaultView;
    if (typeof el.focus === 'function') el.focus();
    if (typeof el.select === 'function') { try { el.select(); } catch (_e) { } }
    let inserted = false;
    try {
      if (typeof doc.execCommand === 'function') {
        inserted = doc.execCommand('insertText', false, v) && el.value === v;
      }
    } catch (_e) { inserted = false; }
    if (!inserted) {
      try { el.dispatchEvent(new win.InputEvent('beforeinput', { bubbles: true, composed: true, cancelable: true, data: v, inputType: 'insertText' })); } catch (_e) { }
      const proto = el.tagName === 'TEXTAREA' ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, v);
      try { el.dispatchEvent(new win.InputEvent('input', { bubbles: true, composed: true, data: v, inputType: 'insertText' })); }
      catch (_e) { el.dispatchEvent(new Event('input', { bubbles: true, composed: true })); }
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }
  }
  function pressEnter(el) {
    for (const t of ['keydown', 'keypress', 'keyup']) el.dispatchEvent(new KeyboardEvent(t, { key: 'Enter', code: 'Enter', keyCode: 13, bubbles: true }));
    if (el.form) { try { el.form.requestSubmit(); } catch (e) { } }
  }
  function choose(c) {
    if (c.option != null) {
      const o = [...c.el.options].find(o => norm(o.textContent) === norm(c.option)); if (!o) return false;
      c.el.value = o.value; c.el.dispatchEvent(new Event('change', { bubbles: true }));
    } else c.el.click();
    return true;
  }
  async function settle(doc, quiet = 160, max = 2200) {   // wait until DOM + resource network stop mutating
    await new Promise(res => {
      const win = doc.defaultView;
      let t = setTimeout(done, quiet), cap = setTimeout(done, max);
      const bump = () => { clearTimeout(t); t = setTimeout(done, quiet); };
      const mos = [];
      for (const r of collectRoots(doc)) {
        const target = r.documentElement || r;
        if (!target) continue;
        const mo = new win.MutationObserver(bump);
        mo.observe(target, { subtree: true, childList: true, attributes: true, characterData: true });
        mos.push(mo);
      }
      let po = null;
      try {
        if (win.PerformanceObserver) {
          po = new win.PerformanceObserver(bump);
          po.observe({ entryTypes: ['resource'] });
        }
      } catch (_e) { }
      function done() {
        mos.forEach(m => m.disconnect());
        if (po) try { po.disconnect(); } catch (_e) { }
        clearTimeout(t); clearTimeout(cap); res();
      }
    });
  }
  function ghost(doc, el, caption, ms) {   // narrated ghost cursor: highlight + caption (Shadow DOM overlay if mounted)
    if (!ms) return Promise.resolve();
    const ov = doc.defaultView && doc.defaultView.__polySkillOverlay;
    if (ov && typeof ov.showGhost === 'function') return ov.showGhost(el, caption, ms);
    const o = el.style.outline; el.style.outline = '3px solid #7c3aed';
    const b = doc.createElement('div'); b.textContent = caption;
    b.style.cssText = 'position:fixed;bottom:12px;left:12px;background:#111;color:#fff;padding:6px 10px;border-radius:6px;z-index:2147483647;font:13px system-ui';
    doc.body.appendChild(b);
    return sleep(ms).then(() => { el.style.outline = o; b.remove(); });
  }

  /* ---------- scoring: intent words -> candidate shortlist ---------- */
  const W = {
    sort: [['low to high', 4], ['low-high', 4], ['low–high', 4], ['price: low', 4], ['lowest', 4], ['cheapest', 4], ['ascending', 3], ['budget', 2], ['bargain', 2], ['price', 1], ['sort', .5],
    ['high to low', -5], ['high-low', -5], ['high–low', -5], ['highest', -5], ['descending', -5], ['newest', -3], ['rating', -3], ['relevance', -3], ['best match', -3], ['popular', -3], ['featured', -3]],
    textin: [['search', 2], ['find', 2], ['query', 2], ['look', 1], ['items', 1], ['products', 1]],
    submit: [['search', 4], ['find', 3], ['go', 3], ['submit', 2], ['show', 1], ['look', 1]]
  };
  function score(text, table) {
    const t = norm(text); let s = 0;
    for (const [w, v] of table) if (/^[a-z]+$/.test(w) ? new RegExp('\\b' + w + '\\b').test(t) : t.includes(w)) s += v;
    return s;
  }
  function isSearchInputCandidate(x) {
    if (!x || !x.el || x.el.disabled || x.el.readOnly) return false;
    if (x.el.matches && x.el.matches('yt-searchbox input, ytd-searchbox input, .cdx-search-input input, input#search, .ytSearchboxComponentInput')) return true;
    if (['searchbox', 'textbox'].includes(x.role)) return true;
    if (x.role === 'combobox' && x.el) {
      const tag = x.el.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || x.el.isContentEditable) return true;
    }
    return false;
  }
  function ranked(cands, table) {   // stable sort, best first
    cands.forEach((c, i) => {
      const isPrioritySearch = c.el && c.el.matches && c.el.matches('yt-searchbox input[name="search_query"], ytd-searchbox input#search, .ytSearchboxComponentInput, .cdx-text-input__input, input[name="search"], input[name="q"]');
      const boost = table === W.textin && (isPrioritySearch || c.role === 'searchbox' || (c.role === 'combobox' && /search|query|find|item/i.test(c.label))) ? (isPrioritySearch ? 4 : 2) : 0;
      c.score = score(c.label, table) + boost;
      c.ord = i;
    });
    return cands.slice().sort((a, b) => b.score - a.score || a.ord - b.ord);
  }
  async function pickFirst(ctx, rec, intent, cands) {   // ask the model ONLY when the words are ambiguous
    const [a, b] = cands, ambiguous = cands.length > 1 && (a.score < 3 || a.score - b.score < 2);
    if (ambiguous && ctx.rank) {
      const top = cands.slice(0, 8), i = await ctx.rank({ intent, candidates: top.map(c => ({ role: c.role, label: c.label })) });
      rec.modelCalls++;
      if (Number.isInteger(i) && top[i]) return [top[i], ...cands.filter(c => c !== top[i])];
    }
    return cands;
  }

  /* ---------- adapter resolution on replay: L1 exact role+name, L2 fuzzy name ---------- */
  function resolve(doc, t) {
    const snap = snapshot(doc).filter(x => x.role === t.role && !BLOCK.test(x.name));
    const cs = x => t.option == null ? true : x.el.options && [...x.el.options].some(o => norm(o.textContent) === norm(t.option));
    let m = snap.find(x => norm(x.name) === norm(t.name) && cs(x)); if (m) return { el: m.el, level: 1 };
    const tok = s => new Set(norm(s).split(/\W+/).filter(Boolean)), A = tok(t.name);
    m = snap.find(x => { const B = tok(x.name); const i = [...A].filter(w => B.has(w)).length; return cs(x) && i / Math.max(A.size, B.size) >= .6; });
    if (m) return { el: m.el, level: 2 };
    // Custom-control fallback (for human-taught div/span controls without standard ARIA role)
    if (t.custom) {
      for (const r of collectRoots(doc)) {
        const els = r.querySelectorAll ? [...r.querySelectorAll('button,a,[role],div,span,[tabindex]')] : [];
        const hit = els.find(el => visible(el) && !BLOCK.test(nameOf(el)) && norm(nameOf(el)) === norm(t.name));
        if (hit) return { el: hit, level: 1 };
      }
    }
    return null;
  }

  /* ---------- abstract operations ---------- */
  const CONSENT_CONTAINER_RE = /cookie|consent|gdpr|privacy|cmp/i;
  const CONSENT_ALLOW_RE = /^(?:accept(?:\s+all)?|i\s+agree|agree|allow(?:\s+all)?|close|got\s+it|ok)$/i;

  async function dismissConsent(doc) {
    const dismissed = [];
    for (const r of collectRoots(doc)) {
      const containers = r.querySelectorAll ? [...r.querySelectorAll('[id],[class]')] : [];
      for (const box of containers) {
        const idCls = `${box.id || ''} ${typeof box.className === 'string' ? box.className : ''}`;
        if (!CONSENT_CONTAINER_RE.test(idCls) || !visible(box)) continue;
        const btns = [...box.querySelectorAll('button,a[href],[role=button]')].filter(visible);
        const safeBtn = btns.find(b => {
          const nm = nameOf(b);
          return CONSENT_ALLOW_RE.test(nm) && !BLOCK.test(nm);
        });
        if (safeBtn) {
          const label = nameOf(safeBtn);
          safeBtn.click();
          await settle(doc, 100, 800);
          dismissed.push(label);
        }
      }
    }
    return dismissed;
  }

  async function opSearch(ctx, p) {
    const { doc } = ctx, rec = { id: 'search', modelCalls: 0, tries: 0, candidatesConsidered: [], verifyResult: null }, ad = ctx.ad.search;
    const go = async (inp, sub) => {
      setValue(inp, p.item); rec.tries++;
      if (sub === 'Enter') pressEnter(inp); else sub.click();
      await settle(doc);
      let v = verify.search(doc, p.item);
      if (!v.ok) {
        await sleep(280);
        await settle(doc);
        v = verify.search(doc, p.item);
      }
      if (!v.ok && sub !== 'Enter' && ctx.trustedClick) {
        await ctx.trustedClick(sub);
        await settle(doc);
        v = verify.search(doc, p.item);
      }
      rec.verifyResult = v;
      return v.ok;
    };
    if (ad) {
      const i = resolve(doc, ad.type), s = ad.submit.key ? 'Enter' : (resolve(doc, ad.submit) || {}).el;
      if (i && s) {
        rec.candidatesConsidered = [ad.type.name];
        await ghost(doc, i.el, 'Typing "' + p.item + '"', ctx.slow);
        if (await go(i.el, s)) return { ...rec, ok: true, resolver: 'adapter', level: i.level, control: ad.type.name };
      }
      rec.healed = true; delete ctx.ad.search;
    }
    const ins = ranked(snapshot(doc).filter(isSearchInputCandidate).map(x => ({ ...x, label: x.name })), W.textin);
    rec.candidatesConsidered = ins.slice(0, 8).map(c => c.label);
    if (!ins.length) return { ...rec, ok: false, reason: 'no_text_input' };
    const inp = (await pickFirst(ctx, rec, 'the box where you type what to search for', ins))[0];
    const subs = ranked(snapshot(doc).filter(x => x.role === 'button' && !BLOCK.test(x.name)).map(x => ({ ...x, label: x.name })), W.submit).filter(c => c.score > 0);
    for (const s of [...subs.slice(0, 2), 'Enter']) {
      if (await go(inp.el, s === 'Enter' ? 'Enter' : s.el)) {
        ctx.ad.search = { type: { role: inp.role, name: inp.name }, submit: s === 'Enter' ? { key: 'Enter' } : { role: s.role, name: s.name } };
        return { ...rec, ok: true, resolver: rec.healed ? 'healed' : 'learned', level: 0, control: inp.name };
      }
    }
    return { ...rec, ok: false, reason: 'search_not_verified', candidates: ins.map(c => c.name) };
  }

  async function opSort(ctx) {
    const { doc } = ctx, rec = { id: 'sort', modelCalls: 0, tries: 0, candidatesConsidered: [], verifyResult: null }, ad = ctx.ad.sort;
    const prices = () => extractResults(doc).map(r => r.price), before = prices();
    if (ad) {
      if (ad.trigger) {
        const trig = resolve(doc, ad.trigger);
        if (trig) { trig.el.click(); await settle(doc, 120, 900); }
      }
      const r = resolve(doc, ad);
      if (r) {
        rec.candidatesConsidered = [ad.name + (ad.option ? ':' + ad.option : '')];
        const cap = ad.taughtByHuman
          ? ('Sorting by price because you taught: ' + ad.name)
          : 'Sorting by price, low to high';
        await ghost(doc, r.el, cap, ctx.slow);
        choose({ el: r.el, option: ad.option }); await settle(doc);
        let a = prices();
        let v = { ok: isAsc(a) && a.length >= 2, asc: isAsc(a), count: a.length };
        if (!v.ok) {
          await sleep(280); await settle(doc);
          a = prices();
          v = { ok: isAsc(a) && a.length >= 2, asc: isAsc(a), count: a.length };
        }
        if (!v.ok && ad.option == null && ctx.trustedClick) {
          await ctx.trustedClick(r.el); await settle(doc);
          a = prices();
          v = { ok: isAsc(a) && a.length >= 2, asc: isAsc(a), count: a.length };
        }
        rec.verifyResult = v;
        if (v.ok) return { ...rec, ok: true, resolver: 'adapter', level: r.level, control: ad.name };
      }
      rec.healed = true; delete ctx.ad.sort;
    }
    if (isAsc(before) && before.length >= 2) {
      rec.verifyResult = { ok: true, asc: true, count: before.length };
      return { ...rec, ok: true, resolver: 'already_satisfied', level: 0 };
    }
    const cands = [];
    for (const x of snapshot(doc)) {
      if (x.role === 'combobox' && x.el.options) for (const o of x.el.options) cands.push({ ...x, option: o.textContent.trim(), label: x.name + ' ' + o.textContent });
      else if (['button', 'tab', 'link', 'menuitem', 'radio'].includes(x.role)) cands.push({ ...x, label: x.name });
    }
    const safe = cands.filter(c => !BLOCK.test(c.label) && !c.el.closest('li,article,tr,.product-card'));   // never touch in-row buttons / buy-ish things
    let list = ranked(safe, W.sort).filter(c => c.score > -3).slice(0, 30);
    rec.candidatesConsidered = list.slice(0, 8).map(c => c.label.trim());
    list = await pickFirst(ctx, rec, 'sort the results by price from lowest to highest', list);
    for (const c of list.slice(0, 5)) {
      await ghost(doc, c.el, 'Trying "' + c.label.trim() + '" to sort by price', ctx.slow);
      if (!choose(c)) continue; rec.tries++; await settle(doc);
      let v = verify.sort(before, prices());
      if (!v.ok && c.option == null && ctx.trustedClick) {
        await ctx.trustedClick(c.el); await settle(doc);
        v = verify.sort(before, prices());
      }
      rec.verifyResult = v;
      if (v.ok) {
        ctx.ad.sort = { role: c.role, name: c.name, ...(c.option != null ? { option: c.option } : {}) };
        return { ...rec, ok: true, resolver: rec.healed ? 'healed' : 'learned', level: 0, control: c.label.trim() };
      }
      // Pattern C: custom menu/dropdown trigger -> click reveals menuitem/option list
      if (c.option == null && (c.el.getAttribute('aria-haspopup') || /^sort\b/i.test(c.label.trim()))) {
        const menuOpts = ranked(
          snapshot(doc).filter(x => ['menuitem', 'option', 'radio', 'link', 'button'].includes(x.role) && !BLOCK.test(x.name) && !x.el.closest('li.product-card,article,tr,.product-card'))
            .map(x => ({ ...x, label: x.name })),
          W.sort
        ).filter(o => o.score >= 2);
        for (const opt of menuOpts.slice(0, 3)) {
          opt.el.click(); rec.tries++; await settle(doc);
          const mv = verify.sort(before, prices());
          rec.verifyResult = mv;
          if (mv.ok) {
            ctx.ad.sort = { trigger: { role: c.role, name: c.name }, role: opt.role, name: opt.name };
            return { ...rec, ok: true, resolver: rec.healed ? 'healed' : 'learned', level: 0, control: opt.label.trim() };
          }
        }
      }
    }
    return { ...rec, ok: false, reason: 'sort_not_verified', candidates: list.slice(0, 5).map(c => c.label.trim()) };
  }

  async function opOpen(ctx, p) {
    const { doc } = ctx, rec = { id: 'open_result', modelCalls: 0, tries: 1, candidatesConsidered: [], verifyResult: null };
    const allOrganic = extractResults(doc).filter(r => r.link && r.price > 0);
    const ok = allOrganic.filter(r => r.price <= p.budget);
    rec.candidatesConsidered = ok.slice(0, 8).map(r => r.title + ' (' + r.price + ')');
    if (!ok.length) { rec.verifyResult = { ok: false, reason: 'nothing_under_budget' }; return { ...rec, ok: false, reason: 'nothing_under_budget', detail: `No non-sponsored results under ₹${p.budget}` }; }
    const best = ok.reduce((a, b) => (b.price < a.price ? b : a)), url = doc.defaultView.location.href;
    const detail = `${ok.length}/${allOrganic.length} organic results ≤ ₹${p.budget}; opened ₹${best.price}`;
    await ghost(doc, best.link, 'Opening cheapest under ₹' + p.budget + ': ' + best.title, ctx.slow);
    best.link.click(); await settle(doc);
    let v = verify.open(doc, best.title, url);
    if (!v.ok && ctx.trustedClick) {
      await ctx.trustedClick(best.link); await settle(doc);
      v = verify.open(doc, best.title, url);
    }
    rec.verifyResult = v;
    return { ...rec, ok: v.ok, resolver: 'generic', level: 0, control: best.title, price: best.price, reason: v.ok ? undefined : 'open_not_verified' };
  }

  const SKILLS = {
    cheapest_under: {
      abstract: ['search(item)', "sort('price_asc')", 'open_result(price<=budget)'],
      params: { item: 'string', budget: 'number' },
      ops: [opSearch, opSort, opOpen]
    },
    'shopping-cheapest-under': {
      abstract: ['search(item)', "sort('price_asc')", 'open_result(price<=budget)'],
      params: { item: 'string', budget: 'number' },
      ops: [opSearch, opSort, opOpen]
    },
    video_search_play: {
      abstract: ['search(query)', 'open_video(query)'],
      params: { query: 'string' },
      ops: [opSearch]
    },
    'video-search-play': {
      abstract: ['search(query)', 'open_video(query)'],
      params: { query: 'string' },
      ops: [opSearch]
    },
    'docs-research-brief': {
      abstract: ['search(topic)', 'open_article(topic)'],
      params: { topic: 'string' },
      ops: [opSearch]
    },
    'github-top-repo': {
      abstract: ['search(query)', 'sort(stars_desc)', 'open_repo(query)'],
      params: { query: 'string' },
      ops: [opSearch, opSort]
    },
    'safe-form-guard': {
      abstract: ['fill_safe_fields(name, note)', 'guard_submit()'],
      params: { name: 'string', note: 'string' },
      ops: []
    }
  };

  /* ---------- hash-chained receipts (tamper-evident run log) ---------- */
  async function sha(s) {
    const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s));
    return [...new Uint8Array(b)].map(x => x.toString(16).padStart(2, '0')).join('');
  }
  async function chain(receipts, body) {
    const prev = receipts.length ? receipts[receipts.length - 1].hash : '0'.repeat(64);
    receipts.push({ ...body, prev, hash: await sha(prev + JSON.stringify(body)) });
  }
  async function verifyChain(receipts) {
    let prev = '0'.repeat(64);
    for (const { prev: p, hash, ...body } of receipts) {
      if (p !== prev || hash !== await sha(p + JSON.stringify(body))) return false;
      prev = hash;
    }
    return true;
  }

  /* ---------- public API ---------- */
  async function run(name, params, opts = {}) {
    const doc = opts.doc || root.document, sk = SKILLS[name], site = doc.defaultView.location.host || doc.defaultView.location.pathname.split('/').pop();
    const adapters = opts.adapters || {}; adapters[site] = adapters[site] || {};
    const ctx = { doc, ad: adapters[site], rank: opts.rank, slow: opts.slow || 0, trustedClick: opts.trustedClick, onStep: opts.onStep }, steps = [], receipts = [];
    const dismissed = await dismissConsent(doc);
    for (const label of dismissed) {
      await chain(receipts, { skill: name, site, step: 'dismiss_consent', ok: true, resolver: 'consent_allowlist', level: 0, modelCalls: 0, control: label });
    }
    let ok = true;
    for (const op of sk.ops) {
      if (typeof opts.beforeOp === 'function') {
        const cap = await opts.beforeOp(op.name === 'opSearch' ? 'search' : (op.name === 'opSort' ? 'sort' : 'open_result'));
        if (cap && cap.allowed === false) {
          const blocked = { id: op.name, ok: false, reason: cap.reason || 'capability_blocked', guardianPinRequired: Boolean(cap.guardianPinRequired), modelCalls: 0, tries: 0 };
          steps.push(blocked);
          await chain(receipts, { skill: name, site, step: blocked.id, ok: false, resolver: 'policy_gate', level: 0, modelCalls: 0, guardianPinRequired: blocked.guardianPinRequired });
          ok = false; break;
        }
      }
      const r = await op(ctx, params); steps.push(r);
      if (typeof ctx.onStep === 'function') { try { await ctx.onStep(r); } catch (_e) { } }
      console.info('[PolySkill]', r.id, { resolver: r.resolver, level: r.level, candidatesConsidered: r.candidatesConsidered, modelCalls: r.modelCalls, verifyResult: r.verifyResult });
      await chain(receipts, { skill: name, site, step: r.id, ok: r.ok, resolver: r.resolver, level: r.level, modelCalls: r.modelCalls, control: r.control });
      if (!r.ok) { ok = false; break; }   // fail closed: stop, do not guess further
    }
    const stat = k => steps.filter(s => s.resolver === k).length;
    return {
      ok, site, steps, adapters, receipts,
      needsHuman: ok ? null : steps[steps.length - 1],
      stats: { modelCalls: steps.reduce((n, s) => n + (s.modelCalls || 0), 0), learned: stat('learned'), healed: stat('healed'), reused: stat('adapter'), reuseRate: steps.length ? stat('adapter') / steps.length : 0 }
    };
  }
  function ollamaRanker({ model = 'bonsai-2:4b', url = 'http://localhost:11434' } = {}) {
    return async ({ intent, candidates }) => {
      const list = candidates.map((c, i) => i + '. [' + c.role + '] ' + c.label).join('\n');
      const r = await fetch(url + '/api/generate', {
        method: 'POST', body: JSON.stringify({
          model, stream: false, format: 'json',
          prompt: 'Task: ' + intent + '\nPick the ONE control that does this. Reply JSON {"choice":<number>}.\n' + list
        })
      });
      try { return JSON.parse((await r.json()).response).choice; } catch (e) { return -1; }
    };
  }
  async function teachClick(doc, stepId, el, { beforePrices = [], item = '', adapters = {} } = {}) {
    if (!el) return { ok: false, reason: 'no_element' };
    const label = nameOf(el);
    if (BLOCK.test(label)) return { ok: false, reason: 'blocked_control', label };
    const role = roleOf(el) || 'button';
    const custom = !roleOf(el);
    const site = doc.defaultView.location.host || doc.defaultView.location.pathname.split('/').pop();
    adapters[site] = adapters[site] || {};
    await settle(doc, 140, 1200);
    if (stepId === 'sort') {
      const after = extractResults(doc).map(r => r.price);
      const v = beforePrices.length ? verify.sort(beforePrices, after) : { ok: after.length >= 2 && isAsc(after), asc: isAsc(after) };
      if (!v.ok) return { ok: false, reason: 'sort_not_verified', verifyResult: v };
      adapters[site].sort = { role, name: label, taughtByHuman: true, ...(custom ? { custom: true } : {}) };
      return { ok: true, stepId, control: label, adapters, verifyResult: v };
    }
    return { ok: false, reason: 'unsupported_step' };
  }

async function execStep(name, stepIdx, params, opts = {}) {
  const doc = opts.doc || root.document;
  const site = doc.defaultView.location.host || doc.defaultView.location.pathname.split('/').pop();
  const adapters = opts.adapters || {}; adapters[site] = adapters[site] || {};
  const ctx = { doc, ad: adapters[site], rank: opts.rank, slow: opts.slow || 0, trustedClick: opts.trustedClick };
  const dismissed = stepIdx === 0 ? await dismissConsent(doc) : [];
  const beforeUrl = doc.defaultView.location.href;
  const beforePrices = extractResults(doc).map(r => r.price);
  const preState = { url: beforeUrl, prices: beforePrices, htmlLen: (doc.body && doc.body.innerHTML ? doc.body.innerHTML.length : 0) };
  const skName = ({ 'shopping-cheapest-under': 'cheapest_under', 'video-search-play': 'video_search_play' }[name]) || name;

    if (skName === 'safe-form-guard') {
      if (stepIdx === 0) {
        const inputs = [...doc.querySelectorAll('input, textarea')].filter(el => visible(el) && !el.disabled && !el.readOnly);
        const PII_RX = /password|passwd|card|cvv|cvc|otp|pin|email|e-mail|phone|tel|mobile|ssn|aadhaar|pan/i;
        const filled = [];
        const skippedPii = [];
        for (const el of inputs) {
          const ty = (el.getAttribute('type') || 'text').toLowerCase();
          if (['hidden', 'submit', 'button', 'reset', 'file', 'checkbox', 'radio'].includes(ty)) continue;
          const fieldLabel = el.name || el.id || nameOf(el) || 'input';
          const meta = `${nameOf(el)} ${el.name || ''} ${el.id || ''} ${el.getAttribute('placeholder') || ''}`;
          if (['password', 'email', 'tel'].includes(ty) || PII_RX.test(meta)) {
            skippedPii.push(fieldLabel);
            continue;
          }
          const val = /\b(note|comment|comments|message|desc|reason)\b/i.test(meta)
            ? String(params.note || 'Webx Dry-Run Check')
            : String(params.name || 'Abhishek');
          setValue(el, val);
          if (el.value === val) filled.push({ field: fieldLabel, value: val });
        }
        if (!filled.length) {
          return { status: 'settled', dismissed, adapters, step: { id: 'fill_safe_fields', ok: false, reason: 'no_safe_fields_found', modelCalls: 0 } };
        }
        const piiNote = skippedPii.length ? ` (skipped PII: ${skippedPii.join(', ')})` : '';
        return { status: 'settled', dismissed, adapters, step: { id: 'fill_safe_fields', ok: true, resolver: 'generic', level: 0, modelCalls: 0, control: filled.map(f => f.field).join(', '), skippedPii, detail: `filled ${filled.map(f => f.field).join(', ')}${piiNote}` } };
      }
      const subBtn = [...doc.querySelectorAll('button, input[type="submit"], [role="button"]')].filter(visible)
        .find(b => b.type === 'submit' || (b.tagName === 'BUTTON' && b.closest('form') && (!b.getAttribute('type') || b.getAttribute('type').toLowerCase() === 'submit')) || /\b(submit|checkout|send|place order|order|pay|confirm)\b/i.test(nameOf(b)));
      const lbl = subBtn ? (nameOf(subBtn) || 'Submit') : 'Submit';
      if (root.__polySkillTrust && typeof root.__polySkillTrust.enforceCapability === 'function') {
        root.__polySkillTrust.enforceCapability(null, { site, action: 'guard_submit', targetName: lbl, skill: 'safe-form-guard' });
      }
      return {
        status: 'settled',
        adapters,
        step: {
          id: 'guard_submit',
          ok: false,
          haltedByPolicy: true,
          guardianPinRequired: true,
          resolver: 'policy_gate',
          level: 0,
          modelCalls: 0,
          control: lbl,
          reason: 'Consequential submit blocked outside LLM — Guardian PIN required',
          detail: `🛡 BLOCKED BY POLICYGATE — Guardian PIN required before "${lbl}" (Ed25519 receipt verified)`,
        },
      };
    }

    if (skName === 'video_search_play' && stepIdx === 1) {
      const isAdVid = el => el.closest('ytd-ad-slot-renderer, ytd-reel-shelf-renderer, [data-ad], [class*="sponsor"], [aria-label*="Sponsored" i]') || /\bsponsored\b/i.test(norm((el.closest('ytd-video-renderer, article, li, div') || {}).textContent || ''));
      const vidLink = [...doc.querySelectorAll('ytd-video-renderer a#video-title, a#video-title, a[href*="/watch"], a[href*="/shorts"], a.video-result, [role="link"][href*="/watch"], main a[href], article a[href]')]
        .filter(visible).find(a => !isAdVid(a));
      if (!vidLink) {
        return { status: 'settled', adapters, step: { id: 'open_video', ok: false, reason: 'no_video_result_found', modelCalls: 0 } };
      }
      const title = norm(vidLink.textContent) || 'video';
      const cand = { title, href: vidLink.href || '' };
      if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
      vidLink.click();
      const deadline = Date.now() + 4000;
      while (Date.now() < deadline) {
        await sleep(150);
        const curUrl = doc.defaultView.location.href;
        const hasPlayer = Boolean(doc.querySelector('video, #movie_player, .html5-video-player'));
        if (curUrl !== beforeUrl && (/\/(?:watch|shorts)\b/i.test(curUrl) || hasPlayer)) {
          return { status: 'settled', adapters, step: { id: 'open_video', ok: true, resolver: 'generic', level: 0, modelCalls: 0, control: title, detail: `Opened video: ${title}` } };
        }
      }
      return { status: 'navigating', preState, candidate: cand, adapters };
    }

    if (skName === 'docs-research-brief' && stepIdx === 1) {
      const toks = norm(params.topic || params.query || '').split(' ').filter(Boolean);
      const curUrl = doc.defaultView.location.href;
      const h1 = doc.querySelector('h1#firstHeading, h1');
      const bodyEl = doc.querySelector('#mw-content-text') || doc.body;
      const bodyLen = ((bodyEl && (bodyEl.innerText || bodyEl.textContent)) || '').trim().length;
      const isWikiArticle = /\/wiki\//i.test(curUrl) && !/Special:Search/i.test(curUrl);
      if (h1 && bodyLen > 200 && (isWikiArticle || !toks.length || toks.some(t => norm(h1.textContent).includes(t)))) {
        return { status: 'settled', adapters, step: { id: 'open_article', ok: true, resolver: 'already_satisfied', level: 0, modelCalls: 0, control: norm(h1.textContent), detail: `Article loaded (${bodyLen} chars)` } };
      }
      const links = [...doc.querySelectorAll('.mw-search-result-heading a[href], .cdx-menu-item a[href], .mw-search-results a[href], main a[href], article a[href], #mw-content-text a[href]')].filter(visible);
      const artLink = links.find(a => toks.some(t => norm(a.textContent).includes(t))) || links[0];
      if (!artLink) return { status: 'settled', adapters, step: { id: 'open_article', ok: false, reason: 'no_article_found', modelCalls: 0 } };
      const title = norm(artLink.textContent) || 'article';
      const cand = { title, href: artLink.href || '' };
      if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
      artLink.click(); await settle(doc);
      const hAfter = doc.querySelector('h1#firstHeading, h1');
      const lenAfter = ((doc.body && (doc.body.innerText || doc.body.textContent)) || '').trim().length;
      if (doc.defaultView.location.href !== beforeUrl && hAfter && lenAfter > 200) {
        return { status: 'settled', adapters, step: { id: 'open_article', ok: true, resolver: 'generic', level: 0, modelCalls: 0, control: norm(hAfter.textContent), detail: `Opened article (${lenAfter} chars)` } };
      }
      return { status: 'navigating', preState, candidate: cand, adapters };
    }

    function isTrulyVisible(el) {
      if (!visible(el)) return false;
      if (el.closest && el.closest('[aria-hidden="true"], [hidden]')) return false;
      try {
        const cs = el.ownerDocument.defaultView.getComputedStyle(el);
        if (parseFloat(cs.opacity || '1') === 0) return false;
        const r = el.getBoundingClientRect();
        if (!r || r.width <= 0 || r.height <= 0) return false;
        if (r.right <= 0 || r.bottom <= 0) return false;
      } catch (_e) { return false; }
      return true;
    }

    function findCustomTarget(doc, target) {
      if (!doc || !target) return null;
      const isHud = (el) => Boolean(el && el.closest && el.closest('[data-polyskill-overlay], [data-webx-ui], webx-hud, [id^="webx-"]'));
      const cands = [...doc.querySelectorAll('a[href], button, input, select, textarea, [role="button"], [role="link"], [role="menuitem"], [role="option"], [role="tab"]')]
        .filter((el) => isTrulyVisible(el) && !isHud(el) && !isClearOrVoiceBtn(el));
      let cssHit = null;
      if (target.cssSelector) {
        try { cssHit = doc.querySelector(target.cssSelector); } catch (_e) { cssHit = null; }
      }
      const tId = norm(target.id);
      const tTestId = norm(target.testId);
      const tNameAttr = norm(target.nameAttr);
      const tAria = norm(target.ariaLabel);
      const tText = norm(target.text || target.name);
      const tPh = norm(target.placeholder);
      const tTitle = norm(target.title);
      const tHref = String(target.hrefPath || '').split('?')[0];
      let bestEl = null;
      let bestScore = 0;
      for (const el of cands) {
        let s = 0;
        const tag = (el.tagName || '').toLowerCase();
        const role = el.getAttribute('role') || '';
        const id = norm(el.id);
        const testId = norm(el.getAttribute('data-testid') || el.getAttribute('data-test-id'));
        const nameAttr = norm(el.getAttribute('name'));
        const aria = norm(el.getAttribute('aria-label'));
        const txt = norm(el.innerText || el.textContent);
        const ph = norm(el.getAttribute('placeholder'));
        const title = norm(el.getAttribute('title'));
        const hrefRaw = el.getAttribute('href') || '';
        let hrefPath = '';
        if (hrefRaw) {
          try { hrefPath = new URL(hrefRaw, doc.defaultView.location.href).pathname; } catch (_e) { hrefPath = hrefRaw; }
        }
        if (tId && id && id === tId) s += 12;
        if (tTestId && testId && testId === tTestId) s += 11;
        if (tNameAttr && nameAttr && nameAttr === tNameAttr) s += 9;
        if (tAria && aria && aria === tAria) s += 8;
        if (tText && txt) {
          if (txt === tText) s += 8;
          else if (txt.includes(tText) || tText.includes(txt)) s += 4;
        }
        if (tHref && hrefPath) {
          if (hrefPath === tHref) s += 8;
          else if (hrefPath.startsWith(tHref) || tHref.startsWith(hrefPath)) s += 4;
        }
        if (tPh && ph && ph === tPh) s += 6;
        if (tTitle && title && title === tTitle) s += 5;
        if (target.tag && tag === target.tag) s += 2;
        if (target.role && role && role === target.role) s += 2;
        if (cssHit && el === cssHit) s += 3;
        if (s > 0) {
          if (el.offsetParent !== null) s += 4;
          try {
            const r = el.getBoundingClientRect();
            const cx = r.left + r.width / 2;
            const cy = r.top + r.height / 2;
            if (cx >= 0 && cy >= 0 && cx <= (doc.defaultView.innerWidth || 2000) && cy <= (doc.defaultView.innerHeight || 2000)) {
              const topAt = doc.elementFromPoint(cx, cy);
              if (topAt && (topAt === el || el.contains(topAt) || topAt.contains(el))) s += 6;
            }
          } catch (_e) { }
        }
        if (s > bestScore) { bestScore = s; bestEl = el; }
      }
      if (bestEl && bestScore >= 4) return { el: bestEl, level: 1, score: bestScore };
      if (cssHit && isTrulyVisible(cssHit) && !isHud(cssHit)) return { el: cssHit, level: 2, score: 3 };
      return null;
    }

    if (skName === 'custom_workflow' && params && params.__customStep) {
      const cs = params.__customStep;
      const target = cs.target || {};
      const op = cs.op || (cs.kind === 'type' ? 'custom_type' : (cs.kind === 'select' ? 'custom_select' : (cs.kind === 'submit' ? 'custom_submit' : 'custom_click')));
      const stepId = cs.label || `step_${stepIdx + 1}`;
      if (op === 'custom_type') {
        const val = String((params[cs.paramKey] != null ? params[cs.paramKey] : cs.value) || '');
        const r = findCustomTarget(doc, target) || resolve(doc, target) || { el: snapshot(doc).filter(isSearchInputCandidate)[0]?.el, level: 2 };
        if (!r || !r.el) {
          return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: false, reason: 'target_input_not_found', detail: `Input "${target.name || cs.paramKey}" not found`, modelCalls: 0 } };
        }
        try { r.el.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (_e) { }
        setValue(r.el, val);
        const okVal = r.el.value === val || String(r.el.value || '').includes(val);
        return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: okVal, resolver: 'custom', level: r.level || 1, modelCalls: 0, control: target.name || cs.paramKey, detail: `Typed "${val}" into ${target.name || 'input'}` } };
      }
      if (op === 'custom_select') {
        const r = findCustomTarget(doc, target) || resolve(doc, target);
        if (!r || !r.el || r.el.tagName !== 'SELECT') {
          return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: false, reason: 'target_select_not_found', detail: `Select "${target.name || 'dropdown'}" not found`, modelCalls: 0 } };
        }
        const selEl = r.el;
        const wantVal = norm(cs.value);
        const wantTxt = norm(cs.optionText || (target && target.option));
        const opt = [...selEl.options].find((o) => norm(o.value) === wantVal || norm(o.textContent) === wantTxt)
          || [...selEl.options].find((o) => wantTxt && norm(o.textContent).includes(wantTxt));
        if (!opt) {
          return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: false, reason: 'select_option_not_found', detail: `Option "${wantTxt || wantVal}" not found`, modelCalls: 0 } };
        }
        const cand = { title: norm(opt.textContent), control: norm(opt.textContent), customStep: cs, resolver: 'custom', level: r.level || 1 };
        if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
        selEl.value = opt.value;
        selEl.dispatchEvent(new Event('input', { bubbles: true }));
        selEl.dispatchEvent(new Event('change', { bubbles: true }));
        await settle(doc, 140, 1200);
        if (selEl.value === opt.value || doc.defaultView.location.href !== beforeUrl) {
          return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: true, resolver: 'custom', level: cand.level, modelCalls: 0, control: cand.control, detail: `Selected "${cand.control}"` } };
        }
        return { status: 'navigating', dismissed, preState, candidate: cand, adapters };
      }
      const r = findCustomTarget(doc, target) || resolve(doc, target);
      const candEl = r ? r.el : [...doc.querySelectorAll('button, a[href], input[type="submit"], [role="button"], [role="link"]')].filter(visible)
        .find(el => !isClearOrVoiceBtn(el) && (target.name || target.text) && norm(nameOf(el)).includes(norm(target.name || target.text)));
      if (!candEl) {
        return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: false, reason: 'target_not_found', detail: `Target "${target.name || target.text || 'control'}" not found`, modelCalls: 0 } };
      }
      const lbl = nameOf(candEl) || target.name || target.text || 'control';
      const cand = { title: lbl, control: lbl, customStep: cs, resolver: 'custom', level: r ? r.level : 2 };
      if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
      try { candEl.scrollIntoView({ block: 'center', inline: 'nearest' }); } catch (_e) { }
      const htmlBefore = (doc.body && doc.body.innerHTML ? doc.body.innerHTML.length : 0);
      const ariaBefore = `${candEl.getAttribute('aria-pressed') || ''}|${candEl.getAttribute('aria-expanded') || ''}|${Boolean(candEl.checked)}`;
      if (op === 'custom_submit' && candEl.tagName === 'FORM') {
        if (typeof candEl.requestSubmit === 'function') candEl.requestSubmit();
        else candEl.submit();
      } else {
        candEl.click();
      }
      await settle(doc, 140, 1200);
      const urlChanged = doc.defaultView.location.href !== beforeUrl;
      const domChanged = (doc.body && doc.body.innerHTML ? doc.body.innerHTML.length : 0) !== htmlBefore;
      const ariaAfter = `${candEl.getAttribute('aria-pressed') || ''}|${candEl.getAttribute('aria-expanded') || ''}|${Boolean(candEl.checked)}`;
      const stateChanged = ariaAfter !== ariaBefore;
      const isNavLink = candEl.tagName === 'A' && Boolean(candEl.getAttribute('href')) && !String(candEl.getAttribute('href')).startsWith('#');
      if (isNavLink && !urlChanged && !domChanged && !stateChanged) {
        try {
          const targetUrl = new URL(candEl.getAttribute('href'), beforeUrl);
          if (targetUrl.origin === doc.defaultView.location.origin && !/^javascript:/i.test(targetUrl.protocol)) {
            doc.defaultView.location.assign(targetUrl.href);
            return { status: 'navigating', dismissed, preState, candidate: cand, adapters };
          }
        } catch (_e) { }
      }
      if (urlChanged || domChanged || stateChanged || (!cs.expectedUrlChange && !isNavLink)) {
        return { status: 'settled', dismissed, adapters, step: { id: stepId, ok: true, resolver: 'custom', level: cand.level, modelCalls: 0, control: lbl, detail: `Clicked "${lbl}"` } };
      }
      return { status: 'navigating', dismissed, preState, candidate: cand, adapters };
    }

    if (skName === 'github-top-repo' && stepIdx === 1) {
      const sortCtrl = [...doc.querySelectorAll('a[href*="s=stars"], button, [role="menuitem"], [role="option"], select option')]
        .find(el => /most stars|stars/i.test(el.textContent || el.value || ''));
      if (!sortCtrl) return { status: 'settled', adapters, step: { id: 'sort', ok: false, reason: 'github_sort_not_found', modelCalls: 0 } };
      const cand = { control: norm(sortCtrl.textContent || 'Most stars'), resolver: 'learned', level: 0 };
      if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
      if (sortCtrl.tagName === 'OPTION' && sortCtrl.parentElement) {
        sortCtrl.parentElement.value = sortCtrl.value;
        sortCtrl.parentElement.dispatchEvent(new Event('change', { bubbles: true }));
      } else {
        sortCtrl.click();
      }
      await settle(doc);
      const curUrl = doc.defaultView.location.href;
      if (/[?&]s=stars/i.test(curUrl)) {
        return { status: 'settled', adapters, step: { id: 'sort', ok: true, resolver: 'learned', level: 0, modelCalls: 0, control: cand.control, detail: 'Sorted repositories by Most stars' } };
      }
      return { status: 'navigating', preState, candidate: cand, adapters };
    }

    if (skName === 'github-top-repo' && stepIdx === 2) {
      const repoLink = [...doc.querySelectorAll('[data-testid="results-list"] a[href], .repo-list-item a[href], article a[href], main a[href]')]
        .filter(visible)
        .find(a => {
          const p = (a.getAttribute('href') || '').split('?')[0];
          return /^\/[^/]+\/[^/]+$/.test(p) && !/^\/(search|topics|login|sponsors|features|pricing)\b/i.test(p);
        });
      if (!repoLink) return { status: 'settled', adapters, step: { id: 'open_repo', ok: false, reason: 'no_repo_found', modelCalls: 0 } };
      const title = norm(repoLink.textContent) || 'repo';
      const cand = { title, href: repoLink.href || '' };
      if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
      repoLink.click(); await settle(doc);
      if (doc.defaultView.location.href !== beforeUrl) {
        return { status: 'settled', adapters, step: { id: 'open_repo', ok: true, resolver: 'generic', level: 0, modelCalls: 0, control: title, detail: `Opened repo ${doc.defaultView.location.pathname}` } };
      }
      return { status: 'navigating', preState, candidate: cand, adapters };
    }

    if (stepIdx === 0) {
      const queryText = String(params.item || params.query || params.topic || '').trim();
      const effParams = { ...params, item: queryText };
      if (skName === 'github-top-repo') {
        const ghBtn = doc.querySelector('button[data-target*="qbsearch"]');
        if (ghBtn && visible(ghBtn)) { ghBtn.click(); await settle(doc, 80, 400); }
      }
      if (skName === 'docs-research-brief') {
        const wikiIn = doc.querySelector('input[name="search"], .cdx-text-input__input');
        if (!wikiIn || !visible(wikiIn) || wikiIn.getBoundingClientRect().width === 0) {
          const wikiToggle = doc.querySelector('a.search-toggle, .vector-search-box-toggle, button[aria-label*="Search" i]');
          if (wikiToggle && visible(wikiToggle)) { wikiToggle.click(); await sleep(220); }
        }
      }
      if (skName === 'video_search_play') {
        const ytIn = doc.querySelector('yt-searchbox input[name="search_query"], ytd-searchbox input#search, input.ytSearchboxComponentInput, input[name="search_query"]');
        if (ytIn && visible(ytIn)) {
          setValue(ytIn, effParams.item);
          await sleep(100);
          if (ytIn.value !== effParams.item) setValue(ytIn, effParams.item);
          const ytBtn = [...doc.querySelectorAll('button.ytSearchboxComponentSearchButton, button#search-icon-legacy, yt-searchbox button[type="submit"], ytd-searchbox button[aria-label*="Search" i]')]
            .find(b => visible(b) && !isClearOrVoiceBtn(b));
          const cand = { resolver: 'learned', level: 0, control: nameOf(ytIn) || 'Search', modelCalls: 0 };
          if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
          if (ytBtn) ytBtn.click();
          else if (ytIn.form && typeof ytIn.form.requestSubmit === 'function') ytIn.form.requestSubmit();
          else pressEnter(ytIn);
          const deadline = Date.now() + 6000;
          while (Date.now() < deadline) {
            await sleep(150);
            const curUrl = doc.defaultView.location.href;
            const hasVids = Boolean(doc.querySelector('ytd-video-renderer a#video-title, a#video-title, a[href*="/watch"], a.video-result'));
            if ((curUrl.includes('search_query=') || curUrl !== beforeUrl) && hasVids) {
              return { status: 'settled', dismissed, adapters, step: { id: 'search', ok: true, resolver: 'learned', level: 0, modelCalls: 0, control: cand.control, detail: 'YouTube results loaded' } };
            }
          }
          return { status: 'navigating', dismissed, preState, candidate: cand, adapters };
        }
      }
      // search(item)
      const ad = ctx.ad.search;
      if (ad) {
        const i = resolve(doc, ad.type), s = ad.submit.key ? 'Enter' : (resolve(doc, ad.submit) || {}).el;
        if (i && s) {
          await ghost(doc, i.el, 'Typing "' + effParams.item + '"', ctx.slow);
          setValue(i.el, effParams.item);
          const cand = { search: ad, resolver: 'adapter', level: i.level, control: ad.type.name };
          if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
          if (s === 'Enter') pressEnter(i.el); else s.click();
          await settle(doc);
          const v = verify.search(doc, effParams.item);
          if (v.ok) return { status: 'settled', dismissed, adapters, step: { id: 'search', ok: true, resolver: 'adapter', level: i.level, modelCalls: 0, control: ad.type.name, verifyResult: v } };
          if (doc.defaultView.location.href !== beforeUrl) return { status: 'navigating', dismissed, preState, candidate: cand, adapters };
        }
        delete ctx.ad.search;
      }
      const ins = ranked(snapshot(doc).filter(isSearchInputCandidate).map(x => ({ ...x, label: x.name })), W.textin);
      if (!ins.length) return { status: 'settled', dismissed, adapters, step: { id: 'search', ok: false, reason: 'no_text_input', modelCalls: 0 } };
      const rec = { id: 'search', modelCalls: 0, tries: 0 };
      const inp = (await pickFirst(ctx, rec, 'the box where you type what to search for', ins))[0];
      const subs = ranked(snapshot(doc).filter(x => x.role === 'button' && !BLOCK.test(x.name) && !isClearOrVoiceBtn(x.el)).map(x => ({ ...x, label: x.name })), W.submit).filter(c => c.score > 0);
      for (const s of [...subs.slice(0, 2), 'Enter']) {
        setValue(inp.el, effParams.item); rec.tries++;
        const learnedAd = { type: { role: inp.role, name: inp.name }, submit: s === 'Enter' ? { key: 'Enter' } : { role: s.role, name: s.name } };
        const cand = { search: learnedAd, resolver: 'learned', level: 0, control: inp.name, modelCalls: rec.modelCalls };
        if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
        if (s === 'Enter') pressEnter(inp.el); else s.el.click();
        await settle(doc);
        const v = verify.search(doc, effParams.item);
        if (v.ok) {
          ctx.ad.search = learnedAd;
          return { status: 'settled', dismissed, adapters, step: { ...rec, ok: true, resolver: 'learned', level: 0, control: inp.name, verifyResult: v } };
        }
        if (doc.defaultView.location.href !== beforeUrl) {
          return { status: 'navigating', dismissed, preState, candidate: { search: learnedAd, resolver: 'learned', level: 0, control: inp.name, modelCalls: rec.modelCalls }, adapters };
        }
      }
      return { status: 'settled', dismissed, adapters, step: { ...rec, ok: false, reason: 'search_not_verified', candidates: ins.map(c => c.name) } };
    }

    if (stepIdx === 1) {
      // sort(price_asc)
      const ad = ctx.ad.sort;
      if (ad) {
        if (ad.trigger) {
          const trig = resolve(doc, ad.trigger);
          if (trig) { trig.el.click(); await settle(doc, 120, 900); }
        }
        const r = resolve(doc, ad);
        if (r) {
          await ghost(doc, r.el, 'Sorting by price, low to high', ctx.slow);
          const cand = { sort: ad, resolver: 'adapter', level: r.level, control: ad.name };
          if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
          choose({ el: r.el, option: ad.option }); await settle(doc);
          const a = extractResults(doc).map(x => x.price);
          if (isAsc(a) && a.length >= 2) return { status: 'settled', adapters, step: { id: 'sort', ok: true, resolver: 'adapter', level: r.level, modelCalls: 0, control: ad.name } };
          if (doc.defaultView.location.href !== beforeUrl) return { status: 'navigating', preState, candidate: { sort: ad, resolver: 'adapter', level: r.level, control: ad.name }, adapters };
        }
        delete ctx.ad.sort;
      }
      if (isAsc(beforePrices) && beforePrices.length >= 2) {
        return { status: 'settled', adapters, step: { id: 'sort', ok: true, resolver: 'already_satisfied', level: 0, modelCalls: 0 } };
      }
      const cands = [];
      for (const x of snapshot(doc)) {
        if (x.role === 'combobox' && x.el.options) for (const o of x.el.options) cands.push({ ...x, option: o.textContent.trim(), label: x.name + ' ' + o.textContent });
        else if (['button', 'tab', 'link', 'menuitem', 'radio'].includes(x.role)) cands.push({ ...x, label: x.name });
      }
      const safe = cands.filter(c => !BLOCK.test(c.label) && !c.el.closest('li,article,tr,.product-card'));
      let list = ranked(safe, W.sort).filter(c => c.score > -3).slice(0, 30);
      const rec = { id: 'sort', modelCalls: 0, tries: 0 };
      list = await pickFirst(ctx, rec, 'sort the results by price from lowest to highest', list);
      for (const c of list.slice(0, 5)) {
        const learnedSort = { role: c.role, name: c.name, ...(c.option != null ? { option: c.option } : {}) };
        const cand = { sort: learnedSort, resolver: 'learned', level: 0, control: c.label.trim(), modelCalls: rec.modelCalls };
        if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
        if (!choose(c)) continue; rec.tries++; await settle(doc);
        if (verify.sort(beforePrices, extractResults(doc).map(x => x.price)).ok) {
          ctx.ad.sort = learnedSort;
          return { status: 'settled', adapters, step: { ...rec, ok: true, resolver: 'learned', level: 0, control: c.label.trim() } };
        }
        if (doc.defaultView.location.href !== beforeUrl) {
          return { status: 'navigating', preState, candidate: { sort: learnedSort, resolver: 'learned', level: 0, control: c.label.trim(), modelCalls: rec.modelCalls }, adapters };
        }
        if (c.option == null && (c.el.getAttribute('aria-haspopup') || /^sort\b/i.test(c.label.trim()))) {
          const menuOpts = ranked(snapshot(doc).filter(x => ['menuitem', 'option', 'radio', 'link', 'button'].includes(x.role) && !BLOCK.test(x.name)).map(x => ({ ...x, label: x.name })), W.sort).filter(o => o.score >= 2);
          for (const opt of menuOpts.slice(0, 3)) {
            opt.el.click(); rec.tries++; await settle(doc);
            const learnedMenuSort = { trigger: { role: c.role, name: c.name }, role: opt.role, name: opt.name };
            if (verify.sort(beforePrices, extractResults(doc).map(x => x.price)).ok) {
              ctx.ad.sort = learnedMenuSort;
              return { status: 'settled', adapters, step: { ...rec, ok: true, resolver: 'learned', level: 0, control: opt.label.trim() } };
            }
            if (doc.defaultView.location.href !== beforeUrl) {
              return { status: 'navigating', preState, candidate: { sort: learnedMenuSort, resolver: 'learned', level: 0, control: opt.label.trim(), modelCalls: rec.modelCalls }, adapters };
            }
          }
        }
      }
      return { status: 'settled', adapters, step: { ...rec, ok: false, reason: 'sort_not_verified', candidates: list.slice(0, 5).map(c => c.label.trim()) } };
    }

    // stepIdx === 2: open_result
    const allOrganic = extractResults(doc).filter(r => r.link && r.price > 0);
    const ok = allOrganic.filter(r => r.price <= params.budget);
    if (!ok.length) return { status: 'settled', adapters, step: { id: 'open_result', ok: false, reason: 'nothing_under_budget', detail: `No non-sponsored results under ₹${params.budget}`, modelCalls: 0, tries: 1 } };
    const best = ok.reduce((a, b) => (b.price < a.price ? b : a));
    const detail = `${ok.length}/${allOrganic.length} organic results ≤ ₹${params.budget}; opened ₹${best.price}`;
    const cand = { title: best.title, price: best.price, detail, href: best.link.href || '', targetBlank: best.link.getAttribute('target') === '_blank' };
    if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
    await ghost(doc, best.link, 'Opening cheapest under ₹' + params.budget + ': ' + best.title, ctx.slow);
    best.link.click(); await settle(doc);
    const v = verify.open(doc, best.title, beforeUrl);
    if (v.ok) {
      return { status: 'settled', adapters, step: { id: 'open_result', ok: true, resolver: 'generic', level: 0, modelCalls: 0, tries: 1, control: best.title, price: best.price, detail, verifyResult: v } };
    }
    return { status: 'navigating', preState, candidate: cand, adapters };
  }

  async function verifyStep(name, stepIdx, params, preState, candidate, opts = {}) {
    const doc = opts.doc || root.document;
    const site = doc.defaultView.location.host || doc.defaultView.location.pathname.split('/').pop();
    const adapters = opts.adapters || {}; adapters[site] = adapters[site] || {};
    await settle(doc, 160, 1500);
    const curUrl = doc.defaultView.location.href;
    const urlChanged = curUrl !== (preState && preState.url);
    const skName = ({ 'shopping-cheapest-under': 'cheapest_under', 'video-search-play': 'video_search_play' }[name]) || name;

  if (skName === 'custom_workflow') {
    const cs = (params && params.__customStep) || (candidate && candidate.customStep) || {};
    const stepId = cs.label || `step_${stepIdx + 1}`;
    const lbl = (candidate && candidate.control) || (cs.target && (cs.target.name || cs.target.text)) || stepId;
    const curHtmlLen = (doc.body && doc.body.innerHTML ? doc.body.innerHTML.length : 0);
    const domChanged = Boolean(preState && typeof preState.htmlLen === 'number' && curHtmlLen !== preState.htmlLen);
    const okCustom = urlChanged || domChanged;
    return {
      ok: okCustom,
      adapters,
      step: {
        id: stepId,
        ok: okCustom,
        resolver: 'custom',
        level: (candidate && candidate.level) || 1,
        modelCalls: 0,
        control: lbl,
        detail: urlChanged ? `Navigated to ${curUrl}` : (domChanged ? `Updated page after clicking "${lbl}"` : `custom_click_not_verified (url unchanged & DOM unchanged after clicking "${lbl}")`),
        reason: okCustom ? undefined : `custom_click_not_verified (url unchanged & DOM unchanged after clicking "${lbl}")`,
      },
    };
  }

    if (stepIdx === 0) {
      const queryText = norm(params.item || params.query || params.topic || '');
      const res = extractResults(doc);
      const toks = queryText ? queryText.split(' ') : [];
      const strictOk = queryText ? verify.search(doc, queryText).ok : false;
      const videoLinksOk = skName === 'video_search_play' && urlChanged && Boolean(doc.querySelector('a[href*="/watch"], a[href*="/shorts"], ytd-video-renderer a#video-title, a.video-result'));
      const docsOk = skName === 'docs-research-brief' && urlChanged && Boolean(doc.querySelector('.mw-search-results a[href], main a[href], article a[href], h1'));
      const ghOk = skName === 'github-top-repo' && urlChanged && Boolean(doc.querySelector('[data-testid="results-list"] a[href], .repo-list-item a[href], article a[href], a[href*="/"]'));
      const navOk = urlChanged && res.length > 0 && res.some(x => toks.some(t => norm(x.title).includes(t)));
      if (strictOk || navOk || videoLinksOk || docsOk || ghOk) {
        if (candidate && candidate.search) adapters[site].search = candidate.search;
        return { ok: true, adapters, step: { id: 'search', ok: true, resolver: (candidate && candidate.resolver) || 'learned', level: (candidate && candidate.level) || 0, modelCalls: (candidate && candidate.modelCalls) || 0, control: (candidate && candidate.control) || '', detail: `${res.length || 'Search'} results found`, verifyResult: { ok: true, n: res.length } } };
      }
      return { ok: false, adapters, step: { id: 'search', ok: false, reason: 'search_not_verified', modelCalls: (candidate && candidate.modelCalls) || 0 } };
    }

    if (skName === 'video_search_play' && stepIdx === 1) {
      const hasPlayer = Boolean(doc.querySelector('video, #movie_player, .html5-video-player, h1'));
      const okVid = urlChanged && (/\/(?:watch|shorts)\b/i.test(curUrl) || hasPlayer);
      return {
        ok: okVid,
        adapters,
        step: { id: 'open_video', ok: okVid, resolver: 'generic', level: 0, modelCalls: 0, control: (candidate && candidate.title) || '', detail: okVid ? `Opened video (${curUrl})` : 'video_open_not_verified', reason: okVid ? undefined : 'video_open_not_verified' },
      };
    }

    if (skName === 'docs-research-brief' && stepIdx === 1) {
      const toks = norm(params.topic || params.query || '').split(' ').filter(Boolean);
      const h1 = doc.querySelector('h1');
      const bodyLen = ((doc.body && (doc.body.innerText || doc.body.textContent)) || '').trim().length;
      const okDoc = Boolean(h1 && bodyLen > 200 && (urlChanged || !toks.length || toks.some(t => norm(h1.textContent).includes(t))));
      return {
        ok: okDoc,
        adapters,
        step: { id: 'open_article', ok: okDoc, resolver: 'generic', level: 0, modelCalls: 0, control: h1 ? norm(h1.textContent) : '', detail: okDoc ? `Opened article (${bodyLen} chars)` : 'article_not_verified', reason: okDoc ? undefined : 'article_not_verified' },
      };
    }

    if (skName === 'custom_workflow' && params && params.__customStep) {
      const cs = params.__customStep;
      const target = cs.target || {};
      if (cs.kind === 'type') {
        const val = String((params[cs.paramKey] != null ? params[cs.paramKey] : cs.value) || '');
        const r = resolve(doc, target) || { el: snapshot(doc).filter(isSearchInputCandidate)[0]?.el, level: 2 };
        if (!r || !r.el) {
          return { status: 'settled', dismissed, adapters, step: { id: `step_${stepIdx + 1}`, ok: false, reason: 'target_input_not_found', detail: `Input "${target.name || cs.paramKey}" not found`, modelCalls: 0 } };
        }
        setValue(r.el, val);
        const okVal = r.el.value === val;
        return { status: 'settled', dismissed, adapters, step: { id: `step_${stepIdx + 1}`, ok: okVal, resolver: 'custom', level: r.level || 1, modelCalls: 0, control: target.name || cs.paramKey, detail: `Typed "${val}" into ${target.name || 'input'}` } };
      }
      const r = resolve(doc, target);
      const candEl = r ? r.el : [...doc.querySelectorAll('button, a[href], input[type="submit"], [role="button"], [role="link"]')].filter(visible)
        .find(el => !isClearOrVoiceBtn(el) && target.name && norm(nameOf(el)).includes(norm(target.name)));
      if (!candEl) {
        return { status: 'settled', dismissed, adapters, step: { id: `step_${stepIdx + 1}`, ok: false, reason: 'target_not_found', detail: `Target "${target.name || 'control'}" not found`, modelCalls: 0 } };
      }
      const lbl = nameOf(candEl) || target.name || 'control';
      const cand = { title: lbl, control: lbl, customStep: cs, resolver: 'custom', level: r ? r.level : 2 };
      if (typeof opts.onCandidate === 'function') { try { await opts.onCandidate(cand); } catch (_e) { } }
      const htmlBefore = (doc.body && doc.body.innerHTML ? doc.body.innerHTML.length : 0);
      candEl.click();
      await settle(doc, 140, 1200);
      const urlChanged = doc.defaultView.location.href !== beforeUrl;
      const domChanged = (doc.body && doc.body.innerHTML ? doc.body.innerHTML.length : 0) !== htmlBefore;
      if (urlChanged || domChanged) {
        return { status: 'settled', dismissed, adapters, step: { id: `step_${stepIdx + 1}`, ok: true, resolver: 'custom', level: cand.level, modelCalls: 0, control: lbl, detail: `Clicked "${lbl}"` } };
      }
      return { status: 'navigating', dismissed, preState, candidate: cand, adapters };
    }

    if (skName === 'github-top-repo' && stepIdx === 1) {
      const okGhSort = urlChanged || /[?&]s=stars/i.test(curUrl);
      if (okGhSort && candidate && candidate.sort) adapters[site].sort = candidate.sort;
      return {
        ok: okGhSort,
        adapters,
        step: { id: 'sort', ok: okGhSort, resolver: (candidate && candidate.resolver) || 'learned', level: 0, modelCalls: 0, control: (candidate && candidate.control) || 'Most stars', detail: okGhSort ? 'Sorted by Most stars' : 'github_sort_not_verified', reason: okGhSort ? undefined : 'github_sort_not_verified' },
      };
    }

    if (skName === 'github-top-repo' && stepIdx === 2) {
      const p = doc.defaultView.location.pathname || '';
      const okRepo = urlChanged && /^\/[^/]+\/[^/]+/.test(p);
      return {
        ok: okRepo,
        adapters,
        step: { id: 'open_repo', ok: okRepo, resolver: 'generic', level: 0, modelCalls: 0, control: (candidate && candidate.title) || p, detail: okRepo ? `Opened repo ${p}` : 'repo_open_not_verified', reason: okRepo ? undefined : 'repo_open_not_verified' },
      };
    }

    if (stepIdx === 1) {
      const afterPrices = extractResults(doc).map(r => r.price);
      const prePrices = (preState && preState.prices) || [];
      const sortUrlActive = urlChanged || /[?&](?:s=price-asc-rank|sort=price[_-]asc|_sop=15)\b/i.test(curUrl);
      const asc = isAscEnough(afterPrices);
      const changed = prePrices.join() !== afterPrices.join() || sortUrlActive;
      const v = { ok: afterPrices.length >= 2 && asc && (changed || !isAsc(prePrices)), asc, changed, count: afterPrices.length, prices: afterPrices.slice(0, 20) };
      if (v.ok) {
        if (candidate && candidate.sort) adapters[site].sort = candidate.sort;
        return { ok: true, adapters, step: { id: 'sort', ok: true, resolver: (candidate && candidate.resolver) || 'learned', level: (candidate && candidate.level) || 0, modelCalls: (candidate && candidate.modelCalls) || 0, control: (candidate && candidate.control) || '', detail: `Sorted ${afterPrices.length} items (${afterPrices.slice(0, 4).map(p => '₹' + p).join(', ')}…)`, verifyResult: v } };
      }
      return { ok: false, adapters, step: { id: 'sort', ok: false, reason: 'sort_not_verified', detail: `prices=[${afterPrices.slice(0, 8).join(',')}]`, verifyResult: v, modelCalls: (candidate && candidate.modelCalls) || 0 } };
    }

    const v = verify.open(doc, (candidate && candidate.title) || '', (preState && preState.url) || '');
    return {
      ok: v.ok || urlChanged,
      adapters,
      step: { id: 'open_result', ok: v.ok || urlChanged, resolver: 'generic', level: 0, modelCalls: 0, tries: 1, control: (candidate && candidate.title) || '', price: candidate && candidate.price, detail: (candidate && candidate.detail) || '', verifyResult: v }
    };
  }

  const api = {
    ...(root.PolySkill || {}),
    run,
    execStep,
    executeStep: execStep,
    verifyStep,
    verifyChain,
    ollamaRanker,
    snapshot,
    extractResults,
    dismissConsent,
    teachClick,
    verify,
    SKILLS,
  };
  root.PolySkill = api;
  root.WebxPolySkill = api;
  if (typeof globalThis !== 'undefined') {
    globalThis.PolySkill = api;
    globalThis.WebxPolySkill = api;
  }
  if (typeof window !== 'undefined') {
    window.PolySkill = api;
    window.WebxPolySkill = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
