/* Molmentet 2: mappa di OpenStreetMap e frecce. Si cammina solo sugli archi del grafo (grafo.js). */
(function () {
    'use strict';
    const SO = window.stradeOSM, G = window.grafoOSM;
    const $ = (id) => document.getElementById(id);
    const PARTENZA = { lat: 46.0717, lng: 13.2347 };
    const PASSO_M = 20;          // un tocco: 20 m, o fino all'incrocio se è prima
    const VEL = 9, VEL_MAX = 25; // metri al secondo: tenendo premuto si accelera piano
    const RAGGIO_M = 300;        // quanto scarica strade-osm.js attorno a un punto
    const BORDO_M = 285;         // oltre, un nodo può avere archi non ancora scaricati: ci si ferma e si aspetta
    const CHIAVE = 'molmentet2_pos';
    const diff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;

    let g = null, st = null;     // dove sono: un arco del grafo e un punto su di esso. Nient'altro decide la posizione.
    let cam = null;              // camminata in corso { resto, tieni, t }
    let segue = true;            // la mappa segue il punto (finché non la si trascina)
    let raf = 0, ultimoT = 0;
    const centri = new WeakMap();

    function stato(txt, ms) {
        $('stato').textContent = txt || '';
        clearTimeout(stato.t);
        if (ms) stato.t = setTimeout(() => { $('stato').textContent = ''; }, ms);
    }

    /* ---- Strade ---- */
    let coda = Promise.resolve();
    function scarica(p) {        // una richiesta per volta, così so sempre il centro di ogni grafo
        const mio = coda.then(async () => {
            const h = await SO.carica(p.lat, p.lng);
            if (h && !centri.has(h)) centri.set(h, { lat: p.lat, lng: p.lng });
            return h;
        });
        coda = mio.catch(() => null);
        return mio;
    }
    const oltreBordo = (n) => SO.distM(centri.get(g), n) > BORDO_M;
    const dalCentro = () => SO.distM(centri.get(g), G.posizione(g, st));

    // Prepara le strade più avanti prima di arrivarci; se si è fermi al bordo, insiste finché arrivano
    let rinnovo = false, attesaBordo = false, provaDopo = 0;
    async function rinnova() {
        if (rinnovo || !st || dalCentro() < 110 || (!attesaBordo && performance.now() < provaDopo)) return;
        rinnovo = true;
        const partenza = g;
        try {
            for (;;) {
                const h = await scarica(G.posizione(g, st));
                if (g !== partenza) return;                       // nel frattempo si è andati altrove
                const s = h && h !== g ? G.trasferisci(g, st, h) : null;
                if (s) {
                    g = h; st = s; provaDopo = 0;
                    if (attesaBordo) { attesaBordo = false; stato(''); }
                    linee(); if (!cam) disegnaFrecce();
                    return;
                }
                provaDopo = performance.now() + 3000;
                if (!attesaBordo) return;
                stato('Carico le strade…');
                await new Promise((r) => setTimeout(r, 3000));
            }
        } finally { rinnovo = false; }
    }

    let vaiSeq = 0;
    async function vaiA(lat, lng) {
        const mio = ++vaiSeq;
        ferma();
        for (let n = 0; n < 6; n++) {
            stato(n ? 'Le strade non arrivano, riprovo…' : 'Carico le strade…');
            const h = await scarica({ lat, lng });
            if (mio !== vaiSeq) return false;
            if (h) {
                const s = G.aggancia(h, lat, lng, RAGGIO_M);
                if (!s) { stato('Qui vicino non ci sono strade di OpenStreetMap.', 4000); return false; }
                g = h; st = s; attesaBordo = false; provaDopo = 0; segue = true;
                stato('');
                linee(); mostra(); disegnaFrecce(); salva();
                return true;
            }
            await new Promise((r) => setTimeout(r, 4000));
            if (mio !== vaiSeq) return false;
        }
        stato('Le strade di OpenStreetMap ora non rispondono. Tocca la mappa per riprovare.');
        return false;
    }
    function salva() { try { const p = G.posizione(g, st); localStorage.setItem(CHIAVE, JSON.stringify({ lat: p.lat, lng: p.lng })); } catch (e) { /* senza memoria */ } }

    /* ---- Camminare ---- */
    function parti(s) {
        if (!st || cam) return;
        stato('');
        st = s;
        cam = { resto: PASSO_M, tieni: true, t: 0 };
        segue = true;
        document.body.classList.add('cammina');
        ultimoT = 0;
        if (!raf) raf = requestAnimationFrame(quadro);
    }
    function rilascia() { if (cam) cam.tieni = false; }
    function ferma() { cam = null; document.body.classList.remove('cammina'); }
    function quadro(t) {
        raf = 0;
        if (!cam) return;
        const dt = ultimoT ? Math.min(0.1, (t - ultimoT) / 1000) : 0.016;
        ultimoT = t;
        cam.t += dt;
        // I primi 20 m sono un passo e si fermano all'incrocio; se si tiene premuto da più di mezzo secondo si tira dritto
        const corre = cam.tieni && cam.t > 0.5;
        let m = (corre ? Math.min(VEL_MAX, VEL + (cam.t - 0.5) * 4) : VEL) * dt;
        if (!corre) m = Math.min(m, Math.max(0, cam.resto));
        const r = G.avanza(g, st, m, { fermaIncroci: !corre, oltreBordo });
        st = r.st;
        cam.resto -= r.fatti;
        const finito = r.stop || (!cam.tieni && cam.resto <= 1e-6);
        if (finito) {
            ferma();
            if (r.stop === 'fine') stato('La strada finisce qui.', 2500);
            if (r.stop === 'bordo') { attesaBordo = true; stato('Carico le strade…'); }
            salva();
        }
        mostra();
        rinnova();
        if (finito) disegnaFrecce();
        else raf = requestAnimationFrame(quadro);
    }

    /* ---- Mappa ---- */
    let mappa = null, pronta = false, segno = null, lineeQui = null;
    function mostra() {
        const p = G.posizione(g, st), ll = [p.lng, p.lat];
        segno.setLngLat(ll);
        if (segue) mappa.jumpTo({ center: ll });
        document.body.classList.toggle('lontano', !segue);
        const nm = G.nome(g, st.arco);
        if ($('via').textContent !== nm) $('via').textContent = nm;
        if (lineeQui && SO.distM(lineeQui, p) > 100) linee();
    }
    function linee() {           // tutti gli archi scaricati, in verde
        if (!pronta || !g) return;
        const p = G.posizione(g, st);
        lineeQui = p;
        const ls = SO.lineeIntorno(g, p.lat, p.lng, 600);
        mappa.getSource('archi').setData({ type: 'FeatureCollection', features: ls.map((l) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.map((q) => [q.lng, q.lat]) } })) });
    }

    /* ---- Frecce: una per ogni arco che parte da qui, nella sua direzione vera ---- */
    const qui = document.createElement('div');
    qui.className = 'qui';
    qui.innerHTML = '<svg class="punto" viewBox="0 0 30 30"><circle cx="15" cy="15" r="9" fill="#d93025" stroke="#fff" stroke-width="4"/></svg>';
    let elenco = [];
    function disegnaFrecce() {
        if (!st || cam) return;
        for (const el of elenco) el.remove();
        const us = G.uscite(g, st).sort((a, b) => a.dir - b.dir), n = us.length;
        // strade quasi parallele: le frecce si allargano un po' per restare toccabili
        const min = Math.min(48, 340 / n), pos = us.map((u) => u.dir), R = Math.max(66, n * 11);
        for (let k = 0; k < 30; k++) for (let i = 0; n > 1 && i < n; i++) {
            const j = (i + 1) % n, d = (((pos[j] - pos[i]) % 360) + 360) % 360;
            if (d < min - 0.01) { pos[i] -= (min - d) / 2; pos[j] += (min - d) / 2; }
        }
        elenco = us.map((u, i) => {
            const el = document.createElement('button'), r = pos[i] * Math.PI / 180;
            el.type = 'button'; el.className = 'f';
            el.title = u.nome;
            el.setAttribute('aria-label', 'Vai a ' + ['nord', 'nord-est', 'est', 'sud-est', 'sud', 'sud-ovest', 'ovest', 'nord-ovest'][Math.round(u.dir / 45) % 8] + ': ' + u.nome);
            el.style.left = Math.sin(r) * R + 'px';
            el.style.top = -Math.cos(r) * R + 'px';
            el.innerHTML = '<svg viewBox="0 0 76 76"><path d="M38 8 L66 42 L50 42 L50 66 L26 66 L26 42 L10 42 Z"/></svg>';
            el.firstChild.style.transform = 'rotate(' + u.dir + 'deg)';
            el.addEventListener('pointerdown', (e) => {
                e.preventDefault(); e.stopPropagation();
                if (cam) return;
                try { el.setPointerCapture(e.pointerId); } catch (x) { /* ignorato */ }
                el.classList.add('giu');
                parti(u.st);
            });
            for (const nome of ['pointerup', 'pointercancel', 'lostpointercapture']) el.addEventListener(nome, () => { el.classList.remove('giu'); rilascia(); });
            for (const nome of ['mousedown', 'touchstart', 'dblclick']) el.addEventListener(nome, (e) => e.stopPropagation());
            el.addEventListener('contextmenu', (e) => e.preventDefault());
            el.addEventListener('click', (e) => { e.stopPropagation(); if (e.detail === 0 && !cam) { parti(u.st); rilascia(); } });   // tastiera e lettori di schermo
            qui.appendChild(el);
            return el;
        });
    }

    /* ---- Tasti freccia: l'arco che sulla mappa va da quella parte ---- */
    const TASTI = { ArrowUp: 0, w: 0, ArrowRight: 90, d: 90, ArrowDown: 180, s: 180, ArrowLeft: 270, a: 270 };
    addEventListener('keydown', (e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || !(e.key in TASTI)) return;
        e.preventDefault();
        if (e.repeat || !st || cam) return;
        const vuole = TASTI[e.key];
        const u = G.uscite(g, st).map((x) => ({ x, d: Math.abs(diff(x.dir, vuole)) })).sort((a, b) => a.d - b.d)[0];
        if (u && u.d <= 70) parti(u.x.st); else stato('Di là non c\'è una strada.', 1800);
    });
    addEventListener('keyup', (e) => { if (e.key in TASTI) rilascia(); });
    addEventListener('blur', rilascia);
    $('centra').addEventListener('click', () => { if (st) { segue = true; mostra(); } });

    /* ---- Avvio ---- */
    const q = new URLSearchParams(location.search);
    let p = null;
    if (q.has('lat') && q.has('lng')) p = { lat: +q.get('lat'), lng: +q.get('lng') };
    else try { p = JSON.parse(localStorage.getItem(CHIAVE)); } catch (e) { /* ignorato */ }
    if (!p || !isFinite(p.lat) || !isFinite(p.lng)) p = PARTENZA;
    if (!window.maplibregl) { stato('La mappa non si carica: controlla la connessione e ricarica.'); return; }
    try {
        mappa = new maplibregl.Map({
            container: 'mappa', center: [p.lng, p.lat], zoom: 17.5, maxZoom: 20, dragRotate: false, pitchWithRotate: false, touchPitch: false, keyboard: false, attributionControl: { compact: false },
            style: { version: 8, sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>' } }, layers: [{ id: 'osm', type: 'raster', source: 'osm' }] }
        });
    } catch (e) { stato('Questo browser non riesce a mostrare la mappa.'); return; }
    mappa.touchZoomRotate.disableRotation();
    segno = new maplibregl.Marker({ element: qui }).setLngLat([p.lng, p.lat]).addTo(mappa);
    mappa.on('load', () => {
        mappa.addSource('archi', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
        mappa.addLayer({ id: 'archi', type: 'line', source: 'archi', layout: { 'line-cap': 'round' }, paint: { 'line-color': '#1fa85a', 'line-width': 3, 'line-opacity': 0.7 } });
        pronta = true;
        if (st) linee();
    });
    mappa.on('dragstart', () => { if (cam) return; segue = false; document.body.classList.add('lontano'); });
    mappa.on('click', (e) => vaiA(e.lngLat.lat, e.lngLat.lng));
    vaiA(p.lat, p.lng);

    window.m2 = { stato: () => ({ st, cammina: !!cam, pos: st && G.posizione(g, st) }), grafo: () => g, vaiA };
})();
