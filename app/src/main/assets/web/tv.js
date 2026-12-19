// Mon IPTV — interface TV. Écrit en JavaScript « classique » pour les anciennes Fire TV.
(function () {
  'use strict';
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  var native = window.Android || null; // pont Java (absent dans un navigateur de test)
  var PAGE = 150;

  // ---------- configuration (listes, favoris) ----------
  var cfg = { accounts: [], activeId: '', fav: {} };
  function loadCfg() {
    try {
      var raw = native ? native.load() : localStorage.getItem('moniptv');
      if (raw) cfg = JSON.parse(raw);
    } catch (e) {}
    cfg.accounts = cfg.accounts || []; cfg.fav = cfg.fav || {};
    cfg.catPriority = cfg.catPriority || []; cfg.catHidden = cfg.catHidden || [];
    cfg.media = cfg.media || {}; cfg.liveHist = cfg.liveHist || []; cfg.homeRows = cfg.homeRows || {}; cfg.customRows = cfg.customRows || [];
  }
  // progressions (reprise / vu) lues depuis le lecteur natif : { url: {pos, seen} }
  function loadProgress() {
    try { S.progress = native && native.progressAll ? JSON.parse(native.progressAll()) : (S.progress || {}); }
    catch (e) { S.progress = S.progress || {}; }
  }
  // mémorise les métadonnées d'une lecture (pour « Continuer à regarder ») + l'historique des chaînes
  function remember(entries, chosenIndex, live) {
    var now = Date.now() / 1000;
    entries.forEach(function (e) { if (e.meta) { e.meta.updated = now; cfg.media[e.url] = e.meta; } });
    if (live && entries[chosenIndex] && entries[chosenIndex].meta) {
      var m = entries[chosenIndex].meta;
      cfg.liveHist = [{ id: m.id, name: m.name, icon: m.icon, updated: now }]
        .concat(cfg.liveHist.filter(function (h) { return String(h.id) !== String(m.id); })).slice(0, 20);
    }
    saveCfg();
  }
  function stripList(entries) { return entries.map(function (e) { return { url: e.url, title: e.title }; }); }
  // tri des films / séries
  var SORT_LABEL = { 'default': 'Défaut', az: 'A → Z', recent: 'Récents' };
  function sortItems(list) {
    if (S.sortBy === 'az') return list.slice().sort(function (a, b) { return String(a.name).localeCompare(String(b.name), 'fr', { sensitivity: 'base' }); });
    if (S.sortBy === 'recent') return list.slice().sort(function (a, b) { return (b.added || 0) - (a.added || 0); });
    return list;
  }
  // ---------- tri / masquage des catégories ----------
  function catNorm(s) { return String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, ''); }
  function isHiddenName(name) {
    var n = catNorm(name);
    return (cfg.catHidden || []).some(function (k) { return k && n.indexOf(catNorm(k)) >= 0; });
  }
  function sortCats(cats) {
    var pr = cfg.catPriority || [];
    var list = cats.filter(function (c) { return !isHiddenName(c.category_name); });
    if (!pr.length) return list;
    function rank(name) {
      var n = catNorm(name);
      for (var i = 0; i < pr.length; i++) { if (n.indexOf(catNorm(pr[i])) >= 0) return i; }
      return pr.length;
    }
    return list.map(function (c, i) { return { c: c, i: i, r: rank(c.category_name) }; })
      .sort(function (a, b) { return a.r - b.r || a.i - b.i; })
      .map(function (x) { return x.c; });
  }
  function catNameOf(tab, id) {
    var c = (S.cats[tab] || []).filter(function (x) { return String(x.category_id) === String(id); })[0];
    return c ? c.category_name : '';
  }
  function saveCfg() {
    var raw = JSON.stringify(cfg);
    if (native) native.save(raw); else try { localStorage.setItem('moniptv', raw); } catch (e) {}
  }
  function account() {
    for (var i = 0; i < cfg.accounts.length; i++) if (cfg.accounts[i].id === cfg.activeId) return cfg.accounts[i];
    return null;
  }
  function favs() { return cfg.fav[cfg.activeId] || (cfg.fav[cfg.activeId] = []); }
  function isFav(type, id) { return favs().some(function (f) { return f.type === type && String(f.id) === String(id); }); }
  function toggleFav(it) {
    var list = favs(), i;
    for (i = 0; i < list.length; i++) if (list[i].type === it.type && String(list[i].id) === String(it.id)) break;
    if (i < list.length) { list.splice(i, 1); toast('Retiré des favoris'); }
    else { list.unshift(it); toast('★ Ajouté aux favoris'); }
    saveCfg();
  }

  // ---------- réseau (API Xtream) ----------
  function api(a, params) {
    return new Promise(function (resolve, reject) {
      var q = 'username=' + encodeURIComponent(a.username) + '&password=' + encodeURIComponent(a.password);
      for (var k in (params || {})) q += '&' + k + '=' + encodeURIComponent(params[k]);
      var x = new XMLHttpRequest();
      x.open('GET', a.server + '/player_api.php?' + q, true);
      x.timeout = 30000;
      x.onload = function () {
        if (x.status !== 200) return reject(new Error('Le serveur a répondu ' + x.status));
        try { resolve(JSON.parse(x.responseText)); } catch (e) { reject(new Error('Réponse illisible (vérifie l\'adresse)')); }
      };
      x.onerror = function () { reject(new Error('Serveur injoignable')); };
      x.ontimeout = function () { reject(new Error('Le serveur ne répond pas')); };
      x.send();
    });
  }
  function arr(x) { return Array.isArray(x) ? x : (x && typeof x === 'object' ? Object.keys(x).map(function (k) { return x[k]; }) : []); }
  function streamUrl(type, id, ext) {
    var a = account();
    var base = a.server + '/' + type + '/' + encodeURIComponent(a.username) + '/' + encodeURIComponent(a.password) + '/' + id;
    return type === 'live' ? base + '.ts' : base + '.' + (ext || 'mp4');
  }
  function normServer(s) {
    s = String(s || '').trim().replace(/\/+$/, '');
    if (s && !/^https?:\/\//i.test(s)) s = 'http://' + s;
    return s;
  }

  // ---------- état ----------
  var S = { tab: 'live', cat: null, cats: {}, items: {}, all: {}, shown: [], limit: PAGE, series: null, lastMain: {}, progress: {}, sortBy: 'default', fiche: null, heroT: null };
  var ACT = {
    live: { cats: 'get_live_categories', items: 'get_live_streams' },
    vod: { cats: 'get_vod_categories', items: 'get_vod_streams' },
    series: { cats: 'get_series_categories', items: 'get_series' }
  };
  function norm(tab, r) {
    if (tab === 'live') return { type: 'live', id: r.stream_id, name: r.name, icon: r.stream_icon, num: r.num, cat: r.category_id };
    if (tab === 'vod') return { type: 'vod', id: r.stream_id, name: r.name, icon: r.stream_icon, ext: r.container_extension, cat: r.category_id, added: +r.added || 0 };
    return { type: 'series', id: r.series_id, name: r.name, icon: r.cover, cat: r.category_id, added: +(r.last_modified || r.added) || 0 };
  }
  function loadCats(tab) {
    if (S.cats[tab]) return Promise.resolve(S.cats[tab]);
    return api(account(), { action: ACT[tab].cats }).then(function (c) { S.cats[tab] = arr(c); return S.cats[tab]; });
  }
  function loadItems(tab, cat) {
    var k = tab + ':' + cat;
    if (S.items[k]) return Promise.resolve(S.items[k]);
    var p = { action: ACT[tab].items };
    if (cat !== 'all') p.category_id = cat;
    return api(account(), p).then(function (l) {
      S.items[k] = arr(l).map(function (r) { return norm(tab, r); });
      if (cat === 'all') S.all[tab] = S.items[k];
      return S.items[k];
    });
  }

  // ---------- petits outils d'affichage ----------
  function toast(msg, ms) {
    var t = $('#toast'); t.textContent = msg; t.classList.remove('hidden');
    clearTimeout(toast.t); toast.t = setTimeout(function () { t.classList.add('hidden'); }, ms || 2500);
  }
  window.toast = toast;
  function setHead(title, count) { $('#title').textContent = title; $('#count').textContent = count || ''; }
  function hue(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0; return Math.abs(h) % 360; }

  function chHtml(it, i) {
    return '<div class="f ch" tabindex="-1" data-i="' + i + '">' +
      '<span class="num">' + esc(it.num || '') + '</span>' +
      (it.icon ? '<img src="' + esc(it.icon) + '" loading="lazy" onerror="this.style.visibility=\'hidden\'">' : '<span class="noimg"></span>') +
      '<span class="name">' + esc(it.name) + '</span>' + (isFav(it.type, it.id) ? '<span class="star">★</span>' : '') + '</div>';
  }
  function tileHtml(it, i) {
    return '<div class="f tile" tabindex="-1" data-i="' + i + '">' + posterOpen(it.icon, it.name) +
      (it.icon ? '' : '<span class="t">' + esc(it.name) + '</span>') +
      (isFav(it.type, it.id) ? '<span class="star">★</span>' : '') + '</div><div class="title">' + esc(it.name) + '</div></div>';
  }
  // rangée « Dernières chaînes » (onglet TV)
  function recentRowTv() {
    if (S.tab !== 'live' || !cfg.liveHist.length) return '';
    var chips = cfg.liveHist.slice(0, 15).map(function (h) {
      return '<a class="f recent-chip" tabindex="-1" data-recent="' + esc(h.id) + '">' +
        (h.icon ? '<img src="' + esc(h.icon) + '" onerror="this.style.visibility=\'hidden\'">' : '<span class="ic">📺</span>') +
        '<span class="rn">' + esc(h.name) + '</span></a>';
    }).join('');
    var prev = cfg.liveHist.length > 1 ? '<a class="f recent-prev" tabindex="-1" data-recent="' + esc(cfg.liveHist[1].id) + '">⏮ Précédente</a>' : '';
    return '<div class="recent"><div class="recent-head"><h3>Dernières chaînes</h3>' + prev + '</div><div class="recent-track">' + chips + '</div></div>';
  }
  function renderList() {
    var items = S.shown.slice(0, S.limit);
    var asRows = S.tab === 'live' || S.tab === 'fav' || S.tab === 'search';
    var pre = recentRowTv();
    if ((S.tab === 'vod' || S.tab === 'series') && !S.series) pre += '<div class="home-tools">' + sortChip() + '</div>';
    var html;
    if (!S.shown.length) html = pre + '<div class="empty">Rien ici.</div>';
    else if (asRows && S.tab !== 'search') html = pre + items.map(chHtml).join('');
    else if (S.tab === 'search') {
      html = items.map(function (it, i) { return it.type === 'live' ? chHtml(it, i) : null; }).filter(Boolean).join('') +
        '<div class="grid">' + items.map(function (it, i) { return it.type !== 'live' ? tileHtml(it, i) : ''; }).join('') + '</div>';
    } else html = pre + '<div class="grid">' + items.map(tileHtml).join('') + '</div>';
    if (S.shown.length > S.limit) html += '<div class="f more" tabindex="-1" data-more="1">Afficher plus (' + (S.shown.length - S.limit) + ')</div>';
    $('#content').innerHTML = html;
    S.lastMain.main = null;
  }

  // ---------- onglets ----------
  function setActiveMenu() {
    $$('.menu').forEach(function (m) { m.classList.toggle('active', m.dataset.tab === S.tab); });
  }
  function renderCats() {
    var box = $('#cats');
    if (S.tab === 'fav') {
      var g = [['all', 'Tous'], ['live', 'TV en direct'], ['vod', 'Films'], ['series', 'Séries']];
      box.innerHTML = '<div class="scroll">' + g.map(function (x) {
        return '<a class="f cat' + (S.cat === x[0] ? ' active' : '') + '" tabindex="-1" data-cat="' + x[0] + '">' + x[1] + '</a>';
      }).join('') + '</div>';
      return;
    }
    var all = S.cats[S.tab] || [];
    var cats = sortCats(all);
    var hid = all.filter(function (c) { return isHiddenName(c.category_name); });
    box.innerHTML = '<div class="scroll"><a class="f cat' + (S.cat === 'all' ? ' active' : '') + '" tabindex="-1" data-cat="all">Toutes</a>' +
      cats.map(function (c) {
        return '<a class="f cat' + (String(S.cat) === String(c.category_id) ? ' active' : '') + '" tabindex="-1" data-cat="' + esc(c.category_id) + '">' + esc(c.category_name) + '</a>';
      }).join('') +
      (hid.length ? '<div class="cat-hidden-head">Masqués (' + hid.length + ')</div>' +
        hid.map(function (c) {
          return '<a class="f cat cat-off" tabindex="-1" data-show="' + esc(c.category_name) + '">↩ ' + esc(c.category_name) + '</a>';
        }).join('') : '') + '</div>';
  }
  var TITLES = { home: 'Accueil', live: 'TV en direct', vod: 'Films', series: 'Séries', fav: 'Favoris', search: 'Recherche', lists: 'Mes listes' };

  function selectTab(tab, keepFocus) {
    S.tab = tab; S.series = null; S.fiche = null; S.limit = PAGE;
    setActiveMenu();
    $('#cats').classList.toggle('hidden', tab === 'search' || tab === 'lists' || tab === 'home');
    if (tab === 'home') return renderAccueil();
    if (tab === 'search') return renderSearch();
    if (tab === 'lists') return renderLists();
    if (tab === 'fav') { S.cat = 'all'; renderCats(); return showItems(); }
    setHead(TITLES[tab], ''); $('#cats').innerHTML = '<div class="spinner">Chargement…</div>'; $('#content').innerHTML = '';
    return loadCats(tab).then(function (cats) {
      if (S.tab !== tab) return;
      if (tab === 'vod' || tab === 'series') S.cat = 'all';
      else { var vis = sortCats(cats); S.cat = vis.length ? vis[0].category_id : 'all'; }
      renderCats();
      return showItems();
    }).catch(function (e) { $('#cats').innerHTML = ''; $('#content').innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + '</div>'; });
  }
  function catName() {
    if (S.tab === 'fav') return { all: 'Tous', live: 'TV en direct', vod: 'Films', series: 'Séries' }[S.cat];
    if (S.cat === 'all') return 'Toutes';
    var c = (S.cats[S.tab] || []).filter(function (x) { return String(x.category_id) === String(S.cat); })[0];
    return c ? c.category_name : '';
  }
  function showItems() {
    S.series = null; S.limit = PAGE;
    if (S.tab === 'fav') {
      if (S.cat === 'all') return renderFavGroupedTv();
      S.shown = favs().filter(function (f) { return f.type === S.cat; });
      setHead('Favoris · ' + catName(), S.shown.length + ' élément(s)');
      renderList(); return Promise.resolve();
    }
    var tab = S.tab, cat = S.cat;
    if ((tab === 'vod' || tab === 'series') && cat === 'all') return renderHome(tab);
    setHead(TITLES[tab] + ' · ' + catName(), '');
    $('#content').innerHTML = '<div class="spinner">Chargement…</div>';
    return loadItems(tab, cat).then(function (list) {
      if (S.tab !== tab || S.cat !== cat) return;
      S.shown = (tab === 'vod' || tab === 'series') ? sortItems(list) : list;
      setHead(TITLES[tab] + ' · ' + catName(), list.length + ' élément(s)'); renderList();
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + '</div>'; });
  }

  // favoris groupés par type (façon UHF)
  function renderFavGroupedTv() {
    setHead('Favoris', '');
    var groups = [['live', 'TV en direct'], ['vod', 'Films'], ['series', 'Séries']];
    S.shown = []; var flat = S.shown;
    function push(it) { flat.push(it); return flat.length - 1; }
    var html = '';
    groups.forEach(function (g) {
      var items = favs().filter(function (f) { return f.type === g[0]; });
      if (!items.length) return;
      var body = g[0] === 'live'
        ? items.map(function (it) { return chHtml(it, push(it)); }).join('')
        : '<div class="grid">' + items.map(function (it) { return tileHtml(it, push(it)); }).join('') + '</div>';
      html += '<div class="fav-sec"><h2 class="fiche-h">' + esc(g[1]) + ' <span class="muted">(' + items.length + ')</span></h2>' + body + '</div>';
    });
    $('#content').innerHTML = html || '<div class="empty">Aucun favori. Ajoute-en avec ≡ sur une chaîne, un film ou une série.</div>';
    return Promise.resolve();
  }

  // ---------- chargement paresseux des affiches (fluidité sur gros serveurs) ----------
  var _io = null, _lzT = null;
  function loadBg(el) {
    if (!el) return;
    var u = el.getAttribute('data-bg'); if (!u) return;
    el.style.backgroundImage = "url('" + u.replace(/'/g, '%27') + "')";
    el.removeAttribute('data-bg'); el.classList.remove('lz');
  }
  function ensureIO() {
    if (_io || !('IntersectionObserver' in window)) return;
    _io = new IntersectionObserver(function (es) {
      es.forEach(function (e) { if (e.isIntersecting) { loadBg(e.target); _io.unobserve(e.target); } });
    }, { root: document.getElementById('content'), rootMargin: '500px 900px' });
  }
  function observeLazy() {
    ensureIO();
    var nodes = $$('#content .lz');
    if (!_io) { nodes.forEach(loadBg); return; }   // pas d'IntersectionObserver : on charge tout
    nodes.forEach(function (n) { if (!n._obs) { n._obs = 1; _io.observe(n); } });
  }
  function scheduleLazy() { clearTimeout(_lzT); _lzT = setTimeout(observeLazy, 60); }
  function lazyAround(el) {   // sécurité : charge l'affiche focalisée + ses voisines de rangée
    if (!el) return;
    var tile = (el.classList && (el.classList.contains('tile') || el.classList.contains('rank'))) ? el : (el.closest ? el.closest('.tile,.rank') : null);
    if (!tile) { var one = el.querySelector ? el.querySelector('.lz') : null; if (one) loadBg(one); return; }
    var sibs = tile.parentNode ? tile.parentNode.children : [tile];
    var idx = Array.prototype.indexOf.call(sibs, tile);
    for (var k = Math.max(0, idx - 2); k < Math.min(sibs.length, idx + 9); k++) {
      var s = sibs[k]; if (!s) continue;
      if (s.classList && s.classList.contains('lz')) loadBg(s);
      var p = s.querySelector ? s.querySelector('.lz') : null; if (p) loadBg(p);
    }
  }
  // ouverture d'un poster : image en lazy (data-bg), sinon dégradé coloré
  function posterOpen(icon, name, extra) {
    extra = extra ? ' ' + extra : '';
    if (icon) return '<div class="poster lz' + extra + '" data-bg="' + esc(icon) + '">';
    return '<div class="poster' + extra + '" style="background:linear-gradient(160deg,hsl(' + hue(name) + ',50%,30%),hsl(' + ((hue(name) + 40) % 360) + ',55%,12%))">';
  }

  // ---------- accueil en rangées (façon Netflix) ----------
  var ROW_MAX = 24;
  function rowTile(it, gi) {
    return '<div class="f tile" tabindex="-1" data-i="' + gi + '">' + posterOpen(it.icon, it.name) +
      (it.icon ? '' : '<span class="t">' + esc(it.name) + '</span>') +
      (isFav(it.type, it.id) ? '<span class="star">★</span>' : '') + '</div><div class="title">' + esc(it.name) + '</div></div>';
  }
  // tuile « reprendre »
  function resumeTile(entry) {
    var m = entry.meta;
    return '<div class="f tile resume" tabindex="-1" data-resume="' + esc(entry.url) + '">' + posterOpen(m.icon, m.name) +
      (m.icon ? '' : '<span class="t">' + esc(m.name) + '</span>') + '<span class="rbar"></span></div>' +
      '<div class="title">▶ ' + esc(m.name) + '</div></div>';
  }
  function continueEntries(tab) {
    var prog = S.progress || {}, media = cfg.media || {}, out = [];
    Object.keys(media).forEach(function (url) {
      var m = media[url], pr = prog[url];
      if (!m || m.type !== tab || !pr || pr.seen || !(pr.pos > 30)) return;
      out.push({ url: url, meta: m });
    });
    return out.sort(function (a, b) { return (b.meta.updated || 0) - (a.meta.updated || 0); }).slice(0, ROW_MAX);
  }
  function sortChip() {
    return '<a class="f sortbtn" tabindex="-1" data-sort="1">↕ Tri : ' + SORT_LABEL[S.sortBy] + '</a>';
  }
  function cycleSort() {
    var order = ['default', 'az', 'recent'];
    S.sortBy = order[(order.indexOf(S.sortBy) + 1) % order.length];
    toast('Tri : ' + SORT_LABEL[S.sortBy]);
    showItems().then(function () { focusEl($('.sortbtn') || $('#content .f')); });
  }
  function renderHome(tab) {
    S.series = null;
    setHead(TITLES[tab], 'Accueil');
    $('#content').innerHTML = '<div class="spinner">Chargement…</div>';
    // on ne charge QUE la liste des catégories (léger) — les films sont chargés catégorie par catégorie
    return loadCats(tab).then(function (rawCats) {
      if (S.tab !== tab || S.cat !== 'all') return;
      var cats = sortCats(rawCats);
      S.shown = [];
      var rows = [];
      var cont = continueEntries(tab);
      if (cont.length) rows.push({ type: 'cont', cont: cont });
      // « Ajouté récemment » seulement si le catalogue complet est déjà en cache (sinon ça forcerait un énorme chargement)
      if (S.sortBy !== 'az' && S.all[tab] && S.all[tab].length) {
        var recent = S.all[tab].slice().filter(function (it) { return it.added; }).sort(function (a, b) { return b.added - a.added; }).slice(0, ROW_MAX);
        if (recent.length) rows.push({ type: 'row', title: 'Ajouté récemment', cat: null, list: recent });
      }
      // une rangée PAR catégorie, mais vide au départ : son contenu se charge quand elle s'affiche
      cats.forEach(function (c) { rows.push({ type: 'lazy', title: c.category_name, cat: c.category_id }); });
      if (!rows.length) { $('#content').innerHTML = '<div class="empty">Rien à afficher (tout est peut-être masqué).</div>'; return; }
      S.home = { rows: rows, i: 0, tab: tab };
      $('#content').innerHTML = '<div class="home-tools">' + sortChip() + '</div><div id="rowHost"></div><div id="rowSentinel" style="height:1px"></div>';
      appendHomeRows();
      var f0 = $('#content .f'); if (f0) focusEl(f0);
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + '</div>'; });
  }
  // rend les rangées de l'accueil par paquets ; renvoie true si de nouvelles rangées ont été ajoutées
  var HOME_CHUNK = 8, _rowIO = null;
  function appendHomeRows() {
    var h = S.home; if (!h) return false;
    var host = document.getElementById('rowHost');
    if (!host) { S.home = null; if (_rowIO) _rowIO.disconnect(); return false; }
    if (h.i >= h.rows.length) { var sd = document.getElementById('rowSentinel'); if (sd) sd.remove(); if (_rowIO) _rowIO.disconnect(); return false; }
    var end = Math.min(h.rows.length, h.i + HOME_CHUNK), html = '', toFill = [];
    function push(it) { S.shown.push(it); return S.shown.length - 1; }
    for (; h.i < end; h.i++) {
      var r = h.rows[h.i];
      if (r.type === 'cont') html += '<div class="hrow"><div class="hrow-head"><h2>Continuer à regarder</h2></div><div class="hrow-track">' + r.cont.map(resumeTile).join('') + '</div></div>';
      else if (r.type === 'row') html += rowHtml(r.title, r.list, r.cat, push);
      else { var rid = 'lzrow-' + h.i; toFill.push({ id: rid, cat: r.cat }); html += '<div class="hrow" id="' + rid + '"><div class="hrow-head"><h2>' + esc(r.title) + '</h2><a class="f seeall" tabindex="-1" data-seeall="' + esc(r.cat) + '">Voir tout ›</a></div><div class="hrow-track"><span class="row-wait">Chargement…</span></div></div>'; }
    }
    host.insertAdjacentHTML('beforeend', html);
    toFill.forEach(function (lr) { fillLazyRow(lr.id, lr.cat); });
    observeLazy();
    watchSentinel();
    return true;
  }
  // charge les films d'UNE catégorie et remplit sa rangée (en tâche de fond, sans bloquer la navigation)
  function fillLazyRow(rid, cat) {
    var tab = S.home ? S.home.tab : S.tab;
    loadItems(tab, cat).then(function (items) {
      var row = document.getElementById(rid); if (!row) return;
      var track = row.querySelector('.hrow-track'); if (!track) return;
      var list = sortItems(items || []).slice(0, ROW_MAX);
      if (!list.length) { if (row.parentNode) row.parentNode.removeChild(row); return; }
      track.innerHTML = list.map(function (it) { S.shown.push(it); return rowTile(it, S.shown.length - 1); }).join('');
      observeLazy();
    }).catch(function () {
      var row = document.getElementById(rid); if (!row) return;
      var track = row.querySelector('.hrow-track'); if (track) track.innerHTML = '<span class="row-wait">indisponible</span>';
    });
  }
  function watchSentinel() {
    var h = S.home; if (!h) return;
    var s = document.getElementById('rowSentinel');
    if (!s) return;
    if (h.i >= h.rows.length) { s.remove(); if (_rowIO) _rowIO.disconnect(); return; }
    if (!('IntersectionObserver' in window)) return;
    if (_rowIO) _rowIO.disconnect();
    _rowIO = new IntersectionObserver(function (es) { if (es.some(function (e) { return e.isIntersecting; })) appendHomeRows(); }, { root: document.getElementById('content'), rootMargin: '700px' });
    _rowIO.observe(s);
  }
  function rowHtml(title, list, catId, push) {
    var tiles = list.map(function (it) { return rowTile(it, push(it)); }).join('');
    var seeall = catId != null ? '<a class="f seeall" tabindex="-1" data-seeall="' + esc(catId) + '">Voir tout ›</a>' : '';
    return '<div class="hrow"><div class="hrow-head"><h2>' + esc(title) + '</h2>' + seeall + '</div>' +
      '<div class="hrow-track">' + tiles + '</div></div>';
  }

  // ---------- recherche ----------
  function renderSearch() {
    setHead('Recherche', '');
    S.shown = [];
    $('#content').innerHTML = '<input class="f search-box" id="q" tabindex="-1" placeholder="Nom d\'une chaîne, d\'un film, d\'une série… (OK pour écrire)"><div id="results"></div>';
    $('#q').addEventListener('input', function () { clearTimeout(renderSearch.t); renderSearch.t = setTimeout(doSearch, 400); });
  }
  function doSearch() {
    var q = ($('#q') ? $('#q').value : '').trim().toLowerCase();
    if (q.length < 2) { $('#results').innerHTML = ''; return; }
    $('#results').innerHTML = '<div class="spinner">Recherche…</div>';
    Promise.all(['live', 'vod', 'series'].map(function (t) { return loadItems(t, 'all').catch(function () { return []; }); }))
      .then(function (lists) {
        var out = [];
        lists.forEach(function (l) { l.forEach(function (it) { if (String(it.name).toLowerCase().indexOf(q) >= 0) out.push(it); }); });
        S.shown = out; S.limit = 120;
        setHead('Recherche', out.length + ' résultat(s)');
        var keep = $('#q');
        var items = out.slice(0, S.limit);
        var html = items.map(function (it, i) { return it.type === 'live' ? chHtml(it, i) : null; }).filter(Boolean).join('') +
          '<div class="grid">' + items.map(function (it, i) { return it.type !== 'live' ? tileHtml(it, i) : ''; }).join('') + '</div>';
        $('#results').innerHTML = out.length ? html : '<div class="empty">Aucun résultat.</div>';
        if (keep) keep.focus();
      });
  }

  // ---------- fiche TMDB (film / série) ----------
  var TMDB_KEY = 'c9e20e3d0e2e8f25d762fc1e5b220d98';
  var tmdbCache = {};
  function IMG(p, size) { return p ? 'https://image.tmdb.org/t/p/' + size + p : ''; }
  function tmdbReq(path, params) {
    return new Promise(function (resolve, reject) {
      var q = 'api_key=' + TMDB_KEY + '&language=fr-FR';
      for (var k in (params || {})) q += '&' + k + '=' + encodeURIComponent(params[k]);
      var x = new XMLHttpRequest();
      x.open('GET', 'https://api.themoviedb.org/3' + path + '?' + q, true);
      x.timeout = 12000;
      x.onload = function () { try { resolve(JSON.parse(x.responseText)); } catch (e) { reject(e); } };
      x.onerror = function () { reject(new Error('TMDB injoignable')); };
      x.ontimeout = function () { reject(new Error('TMDB lent')); };
      x.send();
    });
  }
  function cleanTitle(name) {
    var s = String(name || ''), year = '';
    var my = s.match(/((?:19|20)\d{2})/); if (my) year = my[1];
    s = s.replace(/^\s*(?:\[[^\]]*\]|\|[^|]*\||\([^)]*\))\s*/g, '');
    s = s.replace(/\b(4K|UHD|FHD|HD|SD|HEVC|H265|H264|x265|x264|VOSTFR|VOST|MULTI|VF|VFF|VO|TRUEFRENCH|FRENCH)\b/gi, '');
    s = s.replace(/\(?\b(?:19|20)\d{2}\b\)?/g, '');
    s = s.replace(/[._]/g, ' ').replace(/\s{2,}/g, ' ').replace(/\s*[-–]\s*$/, '').trim();
    return { query: s, year: year };
  }
  function ficheStill(it) { return S.fiche && S.fiche.type === it.type && String(S.fiche.id) === String(it.id); }
  function openFiche(it) {
    S.series = null; S.fiche = it;
    var ck = it.type + ':' + it.id;
    if (tmdbCache[ck]) { renderFiche(it, tmdbCache[ck]); return; }
    renderFiche(it, null, true); // instantané
    var isSeries = it.type === 'series', c = cleanTitle(it.name), kind = isSeries ? 'tv' : 'movie';
    var sp = { query: c.query, include_adult: 'false' };
    if (c.year) sp[isSeries ? 'first_air_date_year' : 'year'] = c.year;
    tmdbReq('/search/' + kind, sp).then(function (s) {
      var hit = (s.results || [])[0];
      if (!hit) { if (ficheStill(it)) renderFiche(it, null); return; }
      return tmdbReq('/' + kind + '/' + hit.id, { append_to_response: 'credits,videos,recommendations' }).then(function (d) {
        tmdbCache[ck] = d; if (ficheStill(it)) renderFiche(it, d);
      });
    }).catch(function () { if (ficheStill(it)) renderFiche(it, null); });
  }
  function fichePlayBtn(it) {
    return it.type === 'series'
      ? '<a class="f play-btn" tabindex="-1" data-feps="1">▶ Voir les épisodes</a>'
      : '<a class="f play-btn" tabindex="-1" data-fplay="1">▶ Lecture</a>';
  }
  function renderFiche(it, d, loading) {
    setHead(it.name, '');
    var favTxt = isFav(it.type, it.id) ? '★ Favori' : '☆ Favori';
    if (!d) {
      var bg = it.icon ? 'background-image:url(\'' + esc(it.icon) + '\')' :
        'background:linear-gradient(160deg,hsl(' + hue(it.name) + ',50%,30%),hsl(' + ((hue(it.name) + 40) % 360) + ',55%,12%))';
      $('#content').innerHTML = '<div class="fiche"><div class="fiche-top"><div class="fiche-poster" style="' + bg + '"></div>' +
        '<div class="fiche-meta"><h1>' + esc(it.name) + '</h1>' +
        '<div class="fiche-btns">' + fichePlayBtn(it) + '<a class="f fav-btn" tabindex="-1" data-ffav="1">' + favTxt + '</a><a class="f fav-btn" tabindex="-1" data-fsources="1">⇄ Autres sources</a></div>' +
        '<p class="muted">' + (loading ? 'Chargement des infos…' : 'Pas de fiche TMDB (lecture possible quand même).') + '</p></div></div></div>';
      focusEl($('#content .play-btn'));
      return;
    }
    var title = d.title || d.name || it.name;
    var date = d.release_date || d.first_air_date || '', yr = date ? date.slice(0, 4) : '';
    var note = d.vote_average ? Math.round(d.vote_average * 10) : null;
    var genres = (d.genres || []).map(function (g) { return g.name; }).slice(0, 3).join(' · ');
    var cast = ((d.credits && d.credits.cast) || []).slice(0, 12);
    var vids = (d.videos && d.videos.results) || [];
    var trailer = vids.filter(function (v) { return v.site === 'YouTube' && /Trailer|Teaser|Bande/i.test(v.type + v.name); })[0] || vids.filter(function (v) { return v.site === 'YouTube'; })[0];
    var recs = ((d.recommendations && d.recommendations.results) || []).slice(0, 16);
    var backdrop = IMG(d.backdrop_path, 'w780'), poster = IMG(d.poster_path, 'w342') || it.icon;
    var html = '<div class="fiche"' + (backdrop ? ' style="--bd:url(\'' + backdrop + '\')"' : '') + '>' +
      '<div class="fiche-top">' + (poster ? '<div class="fiche-poster" style="background-image:url(\'' + esc(poster) + '\')"></div>' : '') +
      '<div class="fiche-meta"><h1>' + esc(title) + '</h1>' +
      '<div class="fiche-sub">' + esc(yr) + (note != null ? ' · <span class="fiche-note">★ ' + note + '%</span>' : '') + (genres ? ' · ' + esc(genres) : '') + '</div>' +
      '<div class="fiche-btns">' + fichePlayBtn(it) + '<a class="f fav-btn" tabindex="-1" data-ffav="1">' + favTxt + '</a>' +
      '<a class="f fav-btn" tabindex="-1" data-fsources="1">⇄ Autres sources</a>' +
      (trailer ? '<a class="f ghost-btn" tabindex="-1" data-ftrailer="' + esc(trailer.key) + '">▶ Bande-annonce</a>' : '') + '</div>' +
      '<p class="fiche-overview">' + esc(d.overview || 'Pas de résumé disponible.') + '</p></div></div>';
    if (cast.length) html += '<h3 class="fiche-h">Distribution</h3><div class="cast-row">' + cast.map(function (c) {
      return '<div class="cast">' + (c.profile_path ? '<div class="cast-img" style="background-image:url(\'' + IMG(c.profile_path, 'w185') + '\')"></div>' : '<div class="cast-img noimg">' + esc((c.name || '?')[0]) + '</div>') +
        '<div class="cast-n">' + esc(c.name) + '</div><div class="cast-c">' + esc(c.character || '') + '</div></div>';
    }).join('') + '</div>';
    if (recs.length) html += '<h3 class="fiche-h">Recommandations</h3><div class="rec-row">' + recs.map(function (r) {
      var rp = IMG(r.poster_path, 'w185'), rt = r.title || r.name || '';
      return '<a class="f rec" tabindex="-1" data-frec="' + esc(rt) + '">' + (rp ? '<div class="rec-img" style="background-image:url(\'' + rp + '\')"></div>' : '<div class="rec-img noimg">' + esc(rt) + '</div>') + '<div class="rec-t">' + esc(rt) + '</div></a>';
    }).join('') + '</div>';
    $('#content').innerHTML = html;
    focusEl($('#content .play-btn'));
  }

  // ---------- Accueil (façon UHF) : bandeau + tendances ----------
  var trendCache = {};
  function trendingTv(kind) {
    if (trendCache[kind]) return Promise.resolve(trendCache[kind]);
    return tmdbReq('/trending/' + kind + '/week', {}).then(function (r) {
      trendCache[kind] = (r.results || []).filter(function (x) { return x.poster_path; }).slice(0, 20);
      return trendCache[kind];
    });
  }
  function tTitle(r) { return r.title || r.name || ''; }
  function heroSub(r) {
    var d = r.release_date || r.first_air_date || '', yr = d ? d.slice(0, 4) : '';
    var note = r.vote_average ? '★ ' + Math.round(r.vote_average * 10) + '%' : '';
    return [yr, note].filter(Boolean).join(' · ');
  }
  function heroInnerTv(items, i) {
    var r = items[i];
    return '<div class="hero-bg" id="heroBg" style="background-image:url(\'' + IMG(r.backdrop_path, 'w1280') + '\')"></div>' +
      '<div class="hero-shade"></div>' +
      '<div class="hero-info"><div class="hero-tag">Tendance</div>' +
      '<h1 id="heroTitle">' + esc(tTitle(r)) + '</h1>' +
      '<div class="hero-sub" id="heroSub">' + heroSub(r) + '</div>' +
      '<p class="hero-plot" id="heroPlot">' + esc((r.overview || '').slice(0, 200)) + '</p>' +
      '<a class="f hero-btn" id="heroBtn" tabindex="-1" data-frec="' + esc(tTitle(r)) + '">ⓘ Plus d\'infos</a></div>' +
      '<div class="hero-dots" id="heroDots">' + items.map(function (_, k) { return '<span class="dot ' + (k === i ? 'on' : '') + '"></span>'; }).join('') + '</div>';
  }
  function startHeroTv(items) {
    clearInterval(S.heroT);
    if (items.length < 2) return;
    var i = 0;
    S.heroT = setInterval(function () {
      if (S.tab !== 'home' || !document.getElementById('heroBg')) { clearInterval(S.heroT); return; }
      i = (i + 1) % items.length; var r = items[i];
      document.getElementById('heroBg').style.backgroundImage = "url('" + IMG(r.backdrop_path, 'w1280') + "')";
      document.getElementById('heroTitle').textContent = tTitle(r);
      document.getElementById('heroSub').innerHTML = heroSub(r);
      document.getElementById('heroPlot').textContent = (r.overview || '').slice(0, 200);
      var btn = document.getElementById('heroBtn'); if (btn) btn.setAttribute('data-frec', tTitle(r));
      document.getElementById('heroDots').innerHTML = items.map(function (_, k) { return '<span class="dot ' + (k === i ? 'on' : '') + '"></span>'; }).join('');
    }, 6000);
  }
  function rankRowTv(title, items) {
    if (!items || !items.length) return '';
    var tiles = items.slice(0, 16).map(function (r, i) {
      var t = tTitle(r), p = IMG(r.poster_path, 'w342');
      return '<a class="f rank" tabindex="-1" data-frec="' + esc(t) + '"><span class="rank-n">' + (i + 1) + '</span>' +
        (p ? '<div class="rank-img lz" data-bg="' + p + '"></div>' : '<div class="rank-img noimg">' + esc(t) + '</div>') +
        '<div class="rank-t">' + esc(t) + '</div></a>';
    }).join('');
    return '<div class="hrow"><div class="hrow-head"><h2>' + esc(title) + '</h2></div><div class="hrow-track rank-track">' + tiles + '</div></div>';
  }
  function renderAccueil() {
    S.series = null; S.fiche = null;
    setHead('Accueil', '');
    var R = cfg.homeRows || {};
    // 1) affichage INSTANTANÉ : « Reprendre le visionnage » (local)
    var cont = R.continue !== false ? continueEntries('vod').concat(continueEntries('series'))
      .sort(function (a, b) { return (b.meta.updated || 0) - (a.meta.updated || 0); }).slice(0, 24) : [];
    var contHtml = cont.length ? '<div class="hrow"><div class="hrow-head"><h2>Reprendre le visionnage</h2></div><div class="hrow-track">' + cont.map(resumeTile).join('') + '</div></div>' : '';
    var favItems = R.favorites !== false ? favs().slice(0, 24) : [];
    S.shown = favItems; // pour la navigation des tuiles favorites (data-i)
    var favHtml = favItems.length ? '<div class="hrow"><div class="hrow-head"><h2>Mes favoris</h2></div><div class="hrow-track">' + favItems.map(function (it, i) { return rowTile(it, i); }).join('') + '</div></div>' : '';
    var perso = '<div class="perso-bar"><a class="f ghost-btn" tabindex="-1" data-perso="1">⚙ Personnaliser l\'accueil</a></div>';
    $('#content').innerHTML = '<div id="heroSlot"></div><div id="customSlot"></div>' + contHtml + favHtml + '<div id="trendSlot" class="muted trend-loading">Chargement des tendances…</div>' + perso;
    renderCustomRowsTv();
    var keepMenu = document.activeElement && document.activeElement.classList && document.activeElement.classList.contains('menu');
    if (!keepMenu) { var f0 = $('#content .f'); if (f0) focusEl(f0); }
    // 2) tendances TMDB en arrière-plan
    var needTrend = R.hero !== false || R.trendMovies !== false || R.trendSeries !== false;
    (needTrend ? Promise.all([trendingTv('movie').catch(function () { return []; }), trendingTv('tv').catch(function () { return []; })]) : Promise.resolve([[], []])).then(function (res) {
      if (S.tab !== 'home') return;
      var tm = res[0], tt = res[1];
      var heroItems = R.hero !== false ? tm.concat(tt).filter(function (x) { return x.backdrop_path; }).slice(0, 8) : [];
      var hs = document.getElementById('heroSlot');
      if (hs) hs.outerHTML = heroItems.length ? '<section id="hero">' + heroInnerTv(heroItems, 0) + '</section>' : '';
      var ts = document.getElementById('trendSlot');
      if (ts) {
        var rows = (R.trendMovies !== false ? rankRowTv('Films tendance', tm) : '') + (R.trendSeries !== false ? rankRowTv('Séries tendance', tt) : '');
        ts.outerHTML = rows || (cont.length ? '' : '<div class="empty">Rien ici. Ouvre « Personnaliser l\'accueil » ou choisis TV, Films ou Séries à gauche.</div>');
      }
      startHeroTv(heroItems);
      if (!keepMenu && document.activeElement === document.body) { var f1 = $('#content .f'); if (f1) focusEl(f1); }
    });
  }
  // rangées d'accueil personnalisées
  function renderCustomRowsTv() {
    var rows = cfg.customRows || [];
    var slot = document.getElementById('customSlot'); if (!slot || !rows.length) return;
    var base = S.shown.length; // les favoris occupent déjà le début de S.shown
    var chain = Promise.resolve(); var htmlAll = '';
    rows.forEach(function (r) {
      chain = chain.then(function () {
        return loadItems(r.tab, r.cat).then(function (items) {
          if (S.tab !== 'home' || !items || !items.length) return;
          var start = S.shown.length;
          items.slice(0, 24).forEach(function (it) { S.shown.push(it); });
          var tiles = items.slice(0, 24).map(function (it, i) { return rowTile(it, start + i); }).join('');
          htmlAll += '<div class="hrow"><div class="hrow-head"><h2>' + esc(r.title) + '</h2></div><div class="hrow-track">' + tiles + '</div></div>';
          var s = document.getElementById('customSlot'); if (s) s.innerHTML = htmlAll;
        }).catch(function () {});
      });
    });
  }

  // menu « Personnaliser l'accueil »
  function openHomeMenu() {
    var R = cfg.homeRows || {};
    var row = function (k, lbl) { return '<a class="f mi" tabindex="-1" data-hrow="' + k + '">' + (R[k] !== false ? '☑' : '☐') + ' ' + lbl + '</a>'; };
    $('#homeMenuBox').innerHTML = '<div class="sec-title">Accueil</div><h2>Rangées à afficher</h2>' +
      row('hero', 'Grand bandeau en vedette') + row('continue', 'Reprendre le visionnage') + row('favorites', 'Mes favoris') +
      row('trendMovies', 'Films tendance') + row('trendSeries', 'Séries tendance') +
      ((cfg.customRows || []).length ? '<div class="sec-title" style="margin-top:.8rem">Mes rangées épinglées</div>' +
        cfg.customRows.map(function (r, i) { return '<a class="f mi" tabindex="-1" data-crowdel="' + i + '">✕ ' + esc(r.title) + ' <span class="muted">(' + ({ live: 'TV', vod: 'Films', series: 'Séries' }[r.tab] || r.tab) + ')</span></a>'; }).join('') : '') +
      '<div class="sec-title" style="margin-top:.8rem;font-size:.8rem">Astuce : pour ajouter une rangée, va dans TV/Films/Séries, place-toi sur un groupe et appuie sur ≡ → « Épingler à l\'accueil ».</div>' +
      '<a class="f mi ghost" tabindex="-1" data-hclose="1">Fermer</a>';
    $('#homeMenu').classList.remove('hidden');
    focusEl($('#homeMenuBox .f'));
  }
  function toggleHomeRow(k) {
    cfg.homeRows[k] = cfg.homeRows[k] === false ? true : false;
    saveCfg();
    openHomeMenu();
  }
  // « Autres sources » : même titre ailleurs dans la liste
  function qTagTv(name) { var m = String(name).match(/\b(4K|UHD|FHD|HD|SD)\b/i); return m ? m[1].toUpperCase() : ''; }
  function openSourcesTv(it) {
    var core = catNorm(cleanTitle(it.name).query);
    $('#homeMenuBox').innerHTML = '<h2>Autres sources</h2><p class="muted">Recherche dans ta liste…</p>';
    $('#homeMenu').classList.remove('hidden');
    var found = [], seen = {}, chain = Promise.resolve();
    ['vod', 'series', 'live'].forEach(function (t) {
      chain = chain.then(function () {
        return loadItems(t, 'all').then(function (all) {
          (all || []).forEach(function (x) {
            var n = catNorm(cleanTitle(x.name).query);
            if (core && core.length > 2 && (n === core || n.indexOf(core) >= 0 || core.indexOf(n) >= 0)) {
              var k = x.type + ':' + x.id; if (!seen[k]) { seen[k] = 1; found.push(x); }
            }
          });
        }).catch(function () {});
      });
    });
    chain.then(function () {
      S._sources = found;
      var tl = { live: 'TV', vod: 'Film', series: 'Série' };
      var rows = found.slice(0, 40).map(function (x) {
        var q = qTagTv(x.name);
        return '<a class="f mi" tabindex="-1" data-src="' + esc(x.type + ':' + x.id) + '">' + (q ? '[' + q + '] ' : '') + tl[x.type] + ' · ' + esc(x.name) + '</a>';
      }).join('');
      $('#homeMenuBox').innerHTML = '<h2>Autres sources (' + found.length + ')</h2>' +
        '<p class="muted">Le même titre ailleurs (autres qualités HD/FHD/4K ou catégories). OK pour lire.</p>' +
        (rows || '<p class="muted">Aucune autre source trouvée.</p>') +
        '<a class="f mi ghost" tabindex="-1" data-hclose="1">Fermer</a>';
      focusEl($('#homeMenuBox .f'));
    });
  }
  function playSource(k) {
    $('#homeMenu').classList.add('hidden');
    var x = (S._sources || []).filter(function (i) { return i.type + ':' + i.id === k; })[0]; if (!x) return;
    if (x.type === 'live') { var e = [{ url: streamUrl('live', x.id), title: x.name, meta: { type: 'live', id: x.id, name: x.name, icon: x.icon } }]; remember(e, 0, true); play(stripList(e), 0, true); }
    else if (x.type === 'vod') playVod(x);
    else openSeries(x);
  }

  // ---------- séries ----------
  function openSeries(it) {
    $('#content').innerHTML = '<div class="spinner">Chargement de la série…</div>';
    api(account(), { action: 'get_series_info', series_id: it.id }).then(function (info) {
      var eps = info.episodes || {};
      var seasons = Object.keys(eps).sort(function (a, b) { return a - b; });
      S.series = { it: it, info: info, eps: eps, seasons: seasons, season: seasons[0] };
      renderSeries(true);
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + '</div>'; });
  }
  function renderSeries(focusFirst) {
    var sv = S.series, list = arr(sv.eps[sv.season]);
    var plot = sv.info.info && sv.info.info.plot ? sv.info.info.plot : '';
    setHead(sv.it.name, sv.seasons.length + ' saison(s)');
    $('#content').innerHTML =
      '<div class="s-head"><div class="poster" style="' + (sv.it.icon ? 'background-image:url(\'' + esc(sv.it.icon) + '\')' : '') + '"></div>' +
      '<div><h2>' + esc(sv.it.name) + '</h2><p>' + esc(plot) + '</p></div></div>' +
      '<div class="seasons">' + sv.seasons.map(function (s) {
        return '<a class="f season' + (s === sv.season ? ' active' : '') + '" tabindex="-1" data-season="' + esc(s) + '">Saison ' + esc(s) + '</a>';
      }).join('') + '</div>' +
      (list.length ? list.map(function (ep, i) {
        var pr = S.progress[streamUrl('series', ep.id, ep.container_extension)];
        var mark = pr && pr.seen ? '<span class="epmark seen">✓ Vu</span>'
          : pr && pr.pos > 30 ? '<span class="epmark mid">● Reprendre</span>' : '';
        return '<div class="f ep' + (pr && pr.seen ? ' is-seen' : '') + '" tabindex="-1" data-ep="' + i + '"><span class="n">' + esc(ep.episode_num) + '</span><span class="et">' + esc(ep.title) + '</span>' + mark + '</div>';
      }).join('') : '<div class="empty">Aucun épisode.</div>');
    if (focusFirst) {
      var first = $('.ep') || $('.season');
      if (first) focusEl(first);
    }
  }

  // ---------- lecture ----------
  function play(list, index, live) {
    if (!native) { toast('▶ ' + list[index].title + ' (lecture disponible sur la TV)'); return; }
    native.play(JSON.stringify(list), index, !!live);
  }
  function openItem(it, i) {
    if (it.type === 'live') {
      var lives = S.shown.filter(function (x) { return x.type === 'live'; });
      var idx = Math.max(0, lives.indexOf(it));
      var entries = lives.map(function (x) {
        return { url: streamUrl('live', x.id), title: x.name, meta: { type: 'live', id: x.id, name: x.name, icon: x.icon } };
      });
      remember(entries, idx, true);
      play(stripList(entries), idx, true);
    } else {
      openFiche(it); // film ou série : fiche TMDB d'abord
    }
  }
  function playVod(it) {
    var e = [{ url: streamUrl('movie', it.id, it.ext), title: it.name, meta: { type: 'vod', id: it.id, name: it.name, icon: it.icon, ext: it.ext } }];
    remember(e, 0, false);
    play(stripList(e), 0, false);
  }

  // ---------- listes (comptes) ----------
  function renderLists() {
    setHead('Mes listes', cfg.accounts.length + ' liste(s)');
    $('#content').innerHTML = '<div class="sec-title">Choisis une liste</div>' +
      cfg.accounts.map(function (a) {
        return '<div class="f acc' + (a.id === cfg.activeId ? ' cur' : '') + '" tabindex="-1" data-acc="' + esc(a.id) + '">' +
          '<span class="an">' + esc(a.name) + '</span><span class="au">' + esc(a.username) + ' · ' + esc(a.server.replace(/^https?:\/\//, '')) + '</span></div>';
      }).join('') +
      '<div class="f acc" tabindex="-1" data-acc="__add"><span class="an">＋ Ajouter une liste</span></div>' +
      '<div class="sec-title">Liste en cours</div>' +
      '<div class="f acc danger" tabindex="-1" data-acc="__remove"><span class="an">Retirer « ' + esc(account() ? account().name : '') + ' »</span><span class="au">OK deux fois pour confirmer</span></div>';
  }
  function switchAccount(id) {
    cfg.activeId = id; saveCfg();
    S.cats = {}; S.items = {}; S.all = {};
    $('#listName').textContent = account() ? '📺 ' + account().name : '';
    toast('Liste : ' + (account() ? account().name : ''));
    selectTab('home'); focusEl($('.menu[data-tab="home"]'));
  }

  // ---------- connexion ----------
  function showLogin(canCancel) {
    $('#login').classList.remove('hidden');
    $('#app').classList.add('hidden');
    $('#loginCancel').classList.toggle('hidden', !canCancel);
    ['#inName', '#inServer', '#inUser', '#inPass'].forEach(function (s) { $(s).value = ''; });
    $('#loginError').textContent = '';
    focusEl($('#inServer'));
  }
  function hideLogin() {
    $('#login').classList.add('hidden');
    $('#app').classList.remove('hidden');
  }
  function doLogin() {
    var server = $('#inServer').value.trim(), user = $('#inUser').value.trim(), pass = $('#inPass').value;
    // lien complet collé : on en extrait l'utilisateur et le mot de passe
    var m = server.match(/^(https?:\/\/[^\/?#]+)[^?]*\?(.*)$/i);
    if (m) {
      var qs = {}; m[2].split('&').forEach(function (kv) { var p = kv.split('='); qs[decodeURIComponent(p[0])] = decodeURIComponent(p[1] || ''); });
      if (qs.username) { server = m[1]; user = user || qs.username; pass = pass || qs.password || ''; }
    }
    var a = { server: normServer(server), username: user, password: pass, name: $('#inName').value.trim() };
    if (!a.server || !a.username) { $('#loginError').textContent = 'Remplis au moins l\'adresse et l\'utilisateur.'; return; }
    $('#loginError').textContent = 'Connexion…';
    api(a, {}).then(function (d) {
      if (!d || !d.user_info || String(d.user_info.auth) !== '1') throw new Error('Identifiants refusés par le serveur');
      var ex = cfg.accounts.filter(function (x) { return x.server.toLowerCase() === a.server.toLowerCase() && x.username === a.username; })[0];
      if (ex) { ex.password = a.password; if (a.name) ex.name = a.name; a = ex; }
      else { a.id = String(Date.now()); if (!a.name) a.name = 'Liste ' + (cfg.accounts.length + 1); cfg.accounts.push(a); }
      saveCfg();
      hideLogin();
      switchAccount(a.id);
    }).catch(function (e) { $('#loginError').textContent = e.message; });
  }

  // ---------- navigation à la télécommande ----------
  function visible(el) {
    if (!el.offsetParent && el !== document.body) return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function focusEl(el) {
    if (!el) return;
    el.focus();
    if (el.scrollIntoView) el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    lazyAround(el);
    var zone = zoneOf(el); if (zone) S.lastMain[zone] = el;
  }
  function zoneOf(el) {
    if (el.closest('#side')) return 'side';
    if (el.closest('#cats')) return 'cats';
    if (el.closest('#main')) return 'main';
    return 'other';
  }
  function scope() {
    if (!$('#homeMenu').classList.contains('hidden')) return $('#homeMenu');
    if (!$('#catMenu').classList.contains('hidden')) return $('#catMenu');
    return $('#login').classList.contains('hidden') ? $('#app') : $('#login');
  }
  // ---------- menu d'une catégorie (télécommande) ----------
  function openCatMenu(catId) {
    var name = catNameOf(S.tab, catId);
    S.catMenu = { id: catId, name: name };
    $('#catMenuName').textContent = name;
    $('#catMenu').classList.remove('hidden');
    focusEl($('#catMenu .f'));
  }
  function closeCatMenu(focusBack) {
    $('#catMenu').classList.add('hidden');
    S.catMenu = null;
    if (focusBack) focusEl(focusBack);
  }
  function catAction(act) {
    var cm = S.catMenu; if (!cm) return;
    var name = cm.name;
    if (act === 'up') {
      cfg.catPriority = [name].concat((cfg.catPriority || []).filter(function (k) { return k !== name; }));
      saveCfg(); closeCatMenu(); renderCats();
      focusEl($('#cats .cat[data-cat="' + cm.id + '"]') || $('.cat.active'));
      toast('« ' + name + ' » remonté en haut');
    } else if (act === 'hide') {
      cfg.catHidden = (cfg.catHidden || []).filter(function (k) { return k !== name; }).concat([name]);
      // si on masque la catégorie affichée, basculer
      if (String(S.cat) === String(cm.id)) {
        var vis = sortCats(S.cats[S.tab] || []);
        S.cat = (S.tab === 'vod' || S.tab === 'series') ? 'all' : (vis.length ? vis[0].category_id : 'all');
      }
      saveCfg(); closeCatMenu(); renderCats();
      focusEl($('.cat.active') || $('#cats .cat'));
      showItems();
      toast('« ' + name + ' » masqué');
    } else if (act === 'pin') {
      cfg.customRows = cfg.customRows || [];
      if (!cfg.customRows.some(function (r) { return r.tab === S.tab && String(r.cat) === String(cm.id); })) {
        cfg.customRows.push({ title: name, tab: S.tab, cat: String(cm.id) });
        saveCfg(); toast('« ' + name + ' » épinglé à l\'accueil');
      } else toast('Déjà épinglé à l\'accueil.');
      closeCatMenu($('.cat.active') || $('#cats .cat'));
    } else { closeCatMenu($('.cat.active') || $('#cats .cat')); }
  }
  function move(dir) {
    var cur = document.activeElement;
    var all = $$('.f', scope()).filter(visible);
    if (!cur || all.indexOf(cur) < 0) { focusEl(all[0]); return; }
    var zc = zoneOf(cur);
    // haut/bas : on reste dans la même colonne tant que possible
    if (dir === 'up' || dir === 'down') {
      var same = all.filter(function (el) { return zoneOf(el) === zc; });
      var r = pick(cur, same, dir);
      // en remontant vers les saisons, on arrive sur la saison affichée
      if (r && r.classList.contains('season') && !cur.classList.contains('season')) r = $('.season.active') || r;
      if (r) return focusEl(r);
      // bout de la colonne : sur l'accueil, charger le paquet de rangées suivant puis réessayer
      if (dir === 'down' && zc === 'main' && S.home && S.home.i < S.home.rows.length && appendHomeRows()) {
        var r2 = pick(cur, $$('.f', scope()).filter(visible).filter(function (el) { return zoneOf(el) === zc; }), dir);
        if (r2) return focusEl(r2);
      }
      if (zc !== 'other') return; // bout de la colonne : on ne saute pas ailleurs
    }
    var best = null;
    if (cur.classList.contains('season')) { // gauche/droite entre les saisons seulement
      var sb = pick(cur, $$('.season').filter(visible), dir);
      if (sb) focusEl(sb);
      return;
    }
    if (zc === 'other') best = pick(cur, all, dir);
    else {
      // gauche/droite : d'abord dans la même colonne (grilles), sinon la colonne voisine
      var order = ['side', 'cats', 'main'];
      best = pick(cur, all.filter(function (el) { return zoneOf(el) === zc; }), dir);
      var i = order.indexOf(zc);
      while (!best) {
        i += dir === 'right' ? 1 : -1;
        if (i < 0 || i >= order.length) break;
        var zl = all.filter(function (el) { return zoneOf(el) === order[i]; });
        if (!zl.length) continue;
        best = pick(cur, zl, dir) || zl[0];
      }
    }
    if (!best) return;
    // en changeant de colonne, on arrive sur l'élément actif / celui qu'on avait quitté
    var z = zoneOf(best);
    if (z !== zc && (dir === 'left' || dir === 'right')) {
      if (z === 'cats' && $('.cat.active')) best = $('.cat.active');
      else if (z === 'side' && $('.menu.active')) best = $('.menu.active');
      else if (z === 'main' && S.lastMain.main && document.body.contains(S.lastMain.main) && visible(S.lastMain.main)) best = S.lastMain.main;
    }
    focusEl(best);
  }
  function pick(cur, list, dir) {
    var a = cur.getBoundingClientRect();
    var ax = a.left + a.width / 2, ay = a.top + a.height / 2;
    var best = null, bestScore = Infinity;
    list.forEach(function (el) {
      if (el === cur) return;
      var b = el.getBoundingClientRect();
      var bx = b.left + b.width / 2, by = b.top + b.height / 2;
      var dx = bx - ax, dy = by - ay, main, cross;
      if (dir === 'right') { if (b.left < a.right - 2 && dx <= 1) return; main = dx; cross = Math.abs(dy); }
      else if (dir === 'left') { if (b.right > a.left + 2 && dx >= -1) return; main = -dx; cross = Math.abs(dy); }
      else if (dir === 'down') { if (b.top < a.bottom - 2 && dy <= 1) return; main = dy; cross = Math.abs(dx); }
      else { if (b.bottom > a.top + 2 && dy >= -1) return; main = -dy; cross = Math.abs(dx); }
      if (main <= 0) return;
      var score = main + cross * 2.5;
      if (score < bestScore) { bestScore = score; best = el; }
    });
    return best;
  }
  var exitArmed = 0, removeArmed = 0;
  function back() {
    var cur = document.activeElement, z = cur ? zoneOf(cur) : 'other';
    if (!$('#homeMenu').classList.contains('hidden')) { $('#homeMenu').classList.add('hidden'); if (S.tab === 'home') renderAccueil(); else focusEl($('#content .f') || $('.menu.active')); return; }
    if (!$('#catMenu').classList.contains('hidden')) { closeCatMenu($('.cat.active') || $('#cats .cat')); return; }
    if (S.fiche && z === 'main') {
      var op = S.fiche; S.fiche = null;
      var done = function () { focusEl($('#content .f[data-i="' + S.shown.indexOf(op) + '"]') || $('#content .f') || $('.menu.active')); };
      if ((S.tab === 'vod' || S.tab === 'series') && S.cat === 'all') { renderHome(S.tab).then(done); }
      else { renderList(); done(); }
      return;
    }
    if (!$('#login').classList.contains('hidden')) {
      if (!$('#loginCancel').classList.contains('hidden')) { hideLogin(); focusEl($('.menu.active')); return; }
    } else if (S.series && z === 'main') {
      var opened = S.series.it;
      S.series = null;
      setHead(TITLES[S.tab] + (S.tab === 'search' ? '' : ' · ' + catName()), S.shown.length + ' élément(s)');
      if (S.tab === 'search') { renderSearch(); focusEl($('#q')); return; }
      renderList();
      focusEl($('#content .f[data-i="' + S.shown.indexOf(opened) + '"]') || $('#content .f')); return;
    } else if (z === 'main') {
      focusEl($('.cat.active') || $('.menu.active')); return;
    } else if (z === 'cats') {
      focusEl($('.menu.active')); return;
    }
    if (Date.now() - exitArmed < 2500) { if (native) native.exit(); return; }
    exitArmed = Date.now(); toast('Appuie encore sur Retour pour quitter');
  }
  function enter() {
    var el = document.activeElement;
    if (!el || !el.classList || !el.classList.contains('f')) { move('down'); return; }
    if (el.tagName === 'INPUT') { askText(el); return; }
    if (el.classList.contains('menu')) {
      selectTab(el.dataset.tab);
      if (el.dataset.tab === 'search') setTimeout(function () { var q = $('#q'); focusEl(q); askText(q); }, 50);
      return;
    }
    if (el.dataset.catact) { catAction(el.dataset.catact); return; }
    if (el.dataset.show) {
      var sn = el.dataset.show;
      cfg.catHidden = (cfg.catHidden || []).filter(function (k) { return catNorm(k) !== catNorm(sn) && catNorm(sn).indexOf(catNorm(k)) < 0; });
      saveCfg(); renderCats(); focusEl($('#cats .cat[data-cat]') || $('.cat.active'));
      if ((S.tab === 'vod' || S.tab === 'series') && S.cat === 'all') showItems();
      toast('« ' + sn + ' » réaffiché'); return;
    }
    if (el.dataset.seeall != null) {
      S.cat = el.dataset.seeall; renderCats(); showItems();
      setTimeout(function () { focusEl($('.cat.active') || $('#content .f')); }, 30); return;
    }
    if (el.dataset.cat) {
      S.cat = el.dataset.cat; renderCats(); focusEl($('.cat.active'));
      showItems(); return;
    }
    if (el.dataset.more) { S.limit += PAGE; renderList(); focusEl($$('#content .f')[S.limit - PAGE] || el); return; }
    if (el.dataset.season) { S.series.season = el.dataset.season; renderSeries(false); focusEl($('.season.active')); return; }
    if (el.dataset.ep) {
      var sv = S.series, list = arr(sv.eps[sv.season]);
      var entries = list.map(function (ep) {
        var nm = sv.it.name + ' – S' + sv.season + 'E' + ep.episode_num;
        return { url: streamUrl('series', ep.id, ep.container_extension), title: nm + (ep.title ? ' · ' + ep.title : ''),
          meta: { type: 'series', id: ep.id, name: nm, icon: sv.it.icon, ext: ep.container_extension, season: +sv.season || 0, episode: +ep.episode_num || 0 } };
      });
      remember(entries, Number(el.dataset.ep), false);
      play(stripList(entries), Number(el.dataset.ep), false);
      return;
    }
    if (el.dataset.resume) {
      var url = el.dataset.resume, m = cfg.media[url];
      if (m) play([{ url: url, title: m.name }], 0, false);
      return;
    }
    if (el.dataset.recent) {
      var h = cfg.liveHist.filter(function (x) { return String(x.id) === el.dataset.recent; })[0];
      if (h) { var le = [{ url: streamUrl('live', h.id), title: h.name, meta: { type: 'live', id: h.id, name: h.name, icon: h.icon } }]; remember(le, 0, true); play(stripList(le), 0, true); }
      return;
    }
    if (el.dataset.sort) { cycleSort(); return; }
    if (el.dataset.fplay) { if (S.fiche) playVod(S.fiche); return; }
    if (el.dataset.feps) { if (S.fiche) openSeries(S.fiche); return; }
    if (el.dataset.perso) { openHomeMenu(); return; }
    if (el.dataset.hrow) { toggleHomeRow(el.dataset.hrow); return; }
    if (el.dataset.crowdel) { cfg.customRows.splice(Number(el.dataset.crowdel), 1); saveCfg(); openHomeMenu(); return; }
    if (el.dataset.hclose) { $('#homeMenu').classList.add('hidden'); if (S.tab === 'home') renderAccueil(); else focusEl($('.menu.active')); return; }
    if (el.dataset.fsources) { if (S.fiche) openSourcesTv(S.fiche); return; }
    if (el.dataset.src) { playSource(el.dataset.src); return; }
    if (el.dataset.ftrailer) {
      if (native && native.openUrl) native.openUrl('https://www.youtube.com/watch?v=' + el.dataset.ftrailer);
      else toast('Bande-annonce : ouvre YouTube sur ' + el.dataset.ftrailer);
      return;
    }
    if (el.dataset.frec) {
      var rq = el.dataset.frec; S.fiche = null;
      selectTab('search'); setTimeout(function () { var q = $('#q'); if (q) { q.value = rq; doSearch(); } }, 60);
      return;
    }
    if (el.dataset.ffav) {
      if (S.fiche) { toggleFav({ type: S.fiche.type, id: S.fiche.id, name: S.fiche.name, icon: S.fiche.icon, ext: S.fiche.ext, num: S.fiche.num }); el.textContent = isFav(S.fiche.type, S.fiche.id) ? '★ Favori' : '☆ Favori'; }
      return;
    }
    if (el.dataset.acc) {
      var id = el.dataset.acc;
      if (id === '__add') return showLogin(true);
      if (id === '__remove') {
        if (Date.now() - removeArmed > 3000) { removeArmed = Date.now(); toast('Appuie encore sur OK pour retirer cette liste'); return; }
        cfg.accounts = cfg.accounts.filter(function (a) { return a.id !== cfg.activeId; });
        delete cfg.fav[cfg.activeId];
        cfg.activeId = cfg.accounts.length ? cfg.accounts[0].id : '';
        saveCfg();
        if (!cfg.activeId) return showLogin(false);
        return switchAccount(cfg.activeId);
      }
      return switchAccount(id);
    }
    if (el.id === 'loginBtn') return doLogin();
    if (el.id === 'loginCancel') { hideLogin(); focusEl($('.menu.active')); return; }
    if (el.dataset.i != null) {
      var it = S.shown[Number(el.dataset.i)];
      if (it) openItem(it, Number(el.dataset.i));
    }
  }
  function menuKey() {
    var el = document.activeElement;
    // ≡ sur une catégorie visible : menu Remonter / Masquer
    if (el && el.classList && el.classList.contains('cat') && el.dataset.cat && el.dataset.cat !== 'all' && !el.classList.contains('cat-off')) {
      openCatMenu(el.dataset.cat); return;
    }
    if (el && el.dataset && el.dataset.i != null) {
      var it = S.shown[Number(el.dataset.i)];
      if (!it) return;
      toggleFav({ type: it.type, id: it.id, name: it.name, icon: it.icon, ext: it.ext, num: it.num });
      var i = Number(el.dataset.i);
      var after = function () {
        var target = $('#content .f[data-i="' + i + '"]') || $$('#content .f')[Math.max(0, Math.min(i, $$('#content .f').length - 1))];
        if (target) focusEl(target); else focusEl($('.cat.active') || $('.menu.active'));
      };
      if (S.tab === 'fav') { showItems(); after(); }
      else if (S.tab === 'search') { doSearch(); }
      else { renderList(); after(); }
    } else toast('Place-toi sur une chaîne, un film ou une série, puis appuie sur ≡ pour l\'ajouter aux favoris', 4000);
  }

  // ---------- saisie de texte ----------
  function labelOf(el) {
    var l = el.closest('label');
    var txt = l ? l.childNodes[0].textContent : '';
    return (txt || el.placeholder || 'Saisie').trim();
  }
  function askText(el) {
    if (native && native.askText) native.askText(el.id, labelOf(el), el.value || '', el.type === 'password');
    else el.focus(); // navigateur de test : on tape directement
  }
  window.onTextInput = function (id, value) {
    var el = document.getElementById(id);
    if (!el) return;
    el.value = value;
    el.dispatchEvent(new Event('input'));
    focusEl(el);
    // formulaire : on passe directement à la case suivante
    if (el.closest('#login') && value) setTimeout(function () { move('down'); }, 50);
  };

  // touches envoyées par l'appli Android
  window.tvKey = function (k) {
    var el = document.activeElement;
    var typing = el && el.tagName === 'INPUT';
    if (k === 'up' || k === 'down' || (!typing && (k === 'left' || k === 'right'))) move(k);
    else if (typing && (k === 'left' || k === 'right')) { if (k === 'left' && el.selectionStart === 0) move('left'); else if (k === 'right' && el.selectionEnd === el.value.length) move('right'); }
    else if (k === 'enter') enter();
    else if (k === 'back') back();
    else if (k === 'menu') menuKey();
  };
  window.onTvResume = function () {
    loadProgress();
    if (S.series) { renderSeries(false); focusEl($('#content .ep') || $('.menu.active')); }
    else if (S.tab === 'vod' || S.tab === 'series' || S.tab === 'live') {
      showItems().then(function () { focusEl($('.menu.active') || $('#content .f')); });
    }
  };

  // clavier (pour tester sur ordinateur)
  document.addEventListener('keydown', function (e) {
    var map = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'left', ArrowRight: 'right', Enter: 'enter', Escape: 'back', Backspace: null, ContextMenu: 'menu', F2: 'menu' };
    var k = map[e.key];
    if (e.key === 'Backspace' && document.activeElement.tagName !== 'INPUT') k = 'back';
    if (!k) return;
    if (document.activeElement.tagName === 'INPUT' && (k === 'left' || k === 'right')) {
      var el = document.activeElement;
      if (!((k === 'left' && el.selectionStart === 0) || (k === 'right' && el.selectionEnd === el.value.length))) return;
    }
    e.preventDefault(); window.tvKey(k);
  });
  // souris (test sur ordinateur)
  document.addEventListener('click', function (e) {
    var f = e.target.closest && e.target.closest('.f');
    if (f) { focusEl(f); if (f.tagName !== 'INPUT') enter(); }
  });
  // valider le formulaire avec la touche OK du clavier à l'écran
  ['#inName', '#inServer', '#inUser', '#inPass'].forEach(function (s) {
    $(s).addEventListener('keyup', function (e) { if (e.key === 'Enter') { if (native) native.hideKeyboard(); move('down'); } });
  });

  // ---------- démarrage ----------
  // chargement paresseux : réobserve les affiches à chaque changement de contenu
  if (window.MutationObserver) {
    var _cEl = document.getElementById('content');
    if (_cEl) new MutationObserver(scheduleLazy).observe(_cEl, { childList: true, subtree: true });
  }
  loadCfg();
  loadProgress();
  if (!account()) { if (cfg.accounts.length) cfg.activeId = cfg.accounts[0].id; }
  if (account()) {
    hideLogin();
    $('#listName').textContent = '📺 ' + account().name;
    selectTab('home'); focusEl($('.menu[data-tab="home"]'));
  } else showLogin(false);
})();
