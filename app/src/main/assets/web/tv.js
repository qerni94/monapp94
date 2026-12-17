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
  var S = { tab: 'live', cat: null, cats: {}, items: {}, all: {}, shown: [], limit: PAGE, series: null, lastMain: {} };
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
    var bg = it.icon ? 'background-image:url(\'' + esc(it.icon) + '\')' :
      'background:linear-gradient(160deg,hsl(' + hue(it.name) + ',50%,30%),hsl(' + ((hue(it.name) + 40) % 360) + ',55%,12%))';
    return '<div class="f tile" tabindex="-1" data-i="' + i + '"><div class="poster" style="' + bg + '">' +
      (it.icon ? '' : '<span class="t">' + esc(it.name) + '</span>') +
      (isFav(it.type, it.id) ? '<span class="star">★</span>' : '') + '</div><div class="title">' + esc(it.name) + '</div></div>';
  }
  function renderList() {
    var items = S.shown.slice(0, S.limit);
    var asRows = S.tab === 'live' || S.tab === 'fav' || S.tab === 'search';
    var html;
    if (!S.shown.length) html = '<div class="empty">Rien ici.</div>';
    else if (asRows && S.tab !== 'search') html = items.map(chHtml).join('');
    else if (S.tab === 'search') {
      html = items.map(function (it, i) { return it.type === 'live' ? chHtml(it, i) : null; }).filter(Boolean).join('') +
        '<div class="grid">' + items.map(function (it, i) { return it.type !== 'live' ? tileHtml(it, i) : ''; }).join('') + '</div>';
    } else html = '<div class="grid">' + items.map(tileHtml).join('') + '</div>';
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
  var TITLES = { live: 'TV en direct', vod: 'Films', series: 'Séries', fav: 'Favoris', search: 'Recherche', lists: 'Mes listes' };

  function selectTab(tab, keepFocus) {
    S.tab = tab; S.series = null; S.limit = PAGE;
    setActiveMenu();
    $('#cats').classList.toggle('hidden', tab === 'search' || tab === 'lists');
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
      S.shown = S.cat === 'all' ? favs().slice() : favs().filter(function (f) { return f.type === S.cat; });
      setHead('Favoris · ' + catName(), S.shown.length + ' élément(s)');
      renderList(); return Promise.resolve();
    }
    var tab = S.tab, cat = S.cat;
    if ((tab === 'vod' || tab === 'series') && cat === 'all') return renderHome(tab);
    setHead(TITLES[tab] + ' · ' + catName(), '');
    $('#content').innerHTML = '<div class="spinner">Chargement…</div>';
    return loadItems(tab, cat).then(function (list) {
      if (S.tab !== tab || S.cat !== cat) return;
      S.shown = list; setHead(TITLES[tab] + ' · ' + catName(), list.length + ' élément(s)'); renderList();
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + '</div>'; });
  }

  // ---------- accueil en rangées (façon Netflix) ----------
  var ROW_MAX = 24;
  function rowTile(it, gi) {
    var bg = it.icon ? 'background-image:url(\'' + esc(it.icon) + '\')' :
      'background:linear-gradient(160deg,hsl(' + hue(it.name) + ',50%,30%),hsl(' + ((hue(it.name) + 40) % 360) + ',55%,12%))';
    return '<div class="f tile" tabindex="-1" data-i="' + gi + '"><div class="poster" style="' + bg + '">' +
      (it.icon ? '' : '<span class="t">' + esc(it.name) + '</span>') +
      (isFav(it.type, it.id) ? '<span class="star">★</span>' : '') + '</div><div class="title">' + esc(it.name) + '</div></div>';
  }
  function renderHome(tab) {
    S.series = null;
    setHead(TITLES[tab], 'Accueil');
    $('#content').innerHTML = '<div class="spinner">Chargement…</div>';
    return Promise.all([loadCats(tab), loadItems(tab, 'all')]).then(function (res) {
      if (S.tab !== tab || S.cat !== 'all') return;
      var cats = sortCats(res[0]), items = res[1] || [];
      var byCat = {}; items.forEach(function (it) { (byCat[it.cat] = byCat[it.cat] || []).push(it); });
      // tableau à plat = ordre d'affichage, pour data-i
      S.shown = []; var flat = S.shown;
      function push(it) { flat.push(it); return flat.length - 1; }
      var html = '';
      // rangée "Ajouté récemment"
      var recent = items.slice().filter(function (it) { return it.added; }).sort(function (a, b) { return b.added - a.added; }).slice(0, ROW_MAX);
      if (recent.length) html += rowHtml('Ajouté récemment', recent, null, push);
      // une rangée par catégorie visible
      cats.forEach(function (c) {
        var list = byCat[c.category_id] || [];
        if (list.length) html += rowHtml(c.category_name, list.slice(0, ROW_MAX), c.category_id, push);
      });
      $('#content').innerHTML = html || '<div class="empty">Rien à afficher (tout est peut-être masqué).</div>';
    }).catch(function (e) { $('#content').innerHTML = '<div class="empty">Erreur : ' + esc(e.message) + '</div>'; });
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
        return '<div class="f ep" tabindex="-1" data-ep="' + i + '"><span class="n">' + esc(ep.episode_num) + '</span><span class="et">' + esc(ep.title) + '</span></div>';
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
      var idx = lives.indexOf(it);
      play(lives.map(function (x) { return { url: streamUrl('live', x.id), title: x.name }; }), Math.max(0, idx), true);
    } else if (it.type === 'vod') {
      play([{ url: streamUrl('movie', it.id, it.ext), title: it.name }], 0, false);
    } else {
      openSeries(it);
    }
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
    selectTab('live').then(function () { focusEl($('.menu[data-tab="live"]')); });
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
    var zone = zoneOf(el); if (zone) S.lastMain[zone] = el;
  }
  function zoneOf(el) {
    if (el.closest('#side')) return 'side';
    if (el.closest('#cats')) return 'cats';
    if (el.closest('#main')) return 'main';
    return 'other';
  }
  function scope() {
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
    if (!$('#catMenu').classList.contains('hidden')) { closeCatMenu($('.cat.active') || $('#cats .cat')); return; }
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
      play(list.map(function (ep) {
        return { url: streamUrl('series', ep.id, ep.container_extension), title: sv.it.name + ' – S' + sv.season + 'E' + ep.episode_num + (ep.title ? ' · ' + ep.title : '') };
      }), Number(el.dataset.ep), false);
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
  window.onTvResume = function () {};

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
  loadCfg();
  if (!account()) { if (cfg.accounts.length) cfg.activeId = cfg.accounts[0].id; }
  if (account()) {
    hideLogin();
    $('#listName').textContent = '📺 ' + account().name;
    selectTab('live').then(function () { focusEl($('.menu[data-tab="live"]')); });
  } else showLogin(false);
})();
