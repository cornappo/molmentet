/* =====================================================================
   VISTA 3D RICOSTRUITA: prende il posto delle foto dove Mapillary non ne ha (non è una scelta a parte).
   Non è una foto: terreno e edifici sono ricostruiti, così si può "andare" anche dove le foto mancano.

   - Terreno: tessere Mapterhorn (Copernicus 30 m ovunque; in Italia il modello INGV a 10 m e,
     dove la regione ce l'ha, uno più preciso). Edifici e strade: OpenStreetMap tramite OpenFreeMap.
   - Colori: foto aerea Sentinel-2 (EOX) stesa sul terreno. È a 10 m per pixel: da vicino è sfocata.
   - La navigazione segue la mappa: con un percorso si va lungo il percorso (avanti e indietro);
     senza percorso si va dritti nella direzione in cui si guarda.
   - MapLibre si carica solo quando si sceglie «3D»: chi non lo usa non scarica niente.
   - Si usa con gli stessi comandi di sempre (comandi.js) e con la stessa pausa dopo tot strada.
   ===================================================================== */
(function () {
    'use strict';

    const LIB_JS = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.2/dist/maplibre-gl.js';
    const LIB_CSS = 'https://cdn.jsdelivr.net/npm/maplibre-gl@5.24.2/dist/maplibre-gl.css';
    const stile = () => window.VISTA3D_STILE || 'https://tiles.openfreemap.org/styles/liberty';
    const urlDem = () => window.VISTA3D_DEM || 'https://tiles.mapterhorn.com/tilejson.json';
    const CREDITI_DEM = '<a href="https://mapterhorn.com/attribution" target="_blank" rel="noopener">© Mapterhorn</a>'
        + ' · Copernicus WorldDEM-30 © DLR e.V. e © Airbus Defence and Space GmbH · INGV TINITALY';
    // Foto aerea stesa sul terreno. EOX la dà solo per uso NON commerciale: prima di vendere l'app va sostituita.
    // window.VISTA3D_SAT = false la spegne; con un indirizzo diverso si cambia fonte (anche nei test).
    const SAT_URL = 'https://tiles.maps.eox.at/wmts/1.0.0/s2cloudless-2020_3857/default/g/{z}/{y}/{x}.jpg';
    const CREDITI_SAT = 'Sentinel-2 cloudless © <a href="https://s2maps.eu" target="_blank" rel="noopener">EOX IT Services GmbH</a>'
        + ' (contiene dati Copernicus Sentinel 2020), solo uso non commerciale';
    const ALTEZZA_OCCHI = 1.7;      // metri sopra il terreno
    const DISTANZA_MIRA = 120;      // metri davanti a cui guarda la camera
    const R = 6371000;
    const rad = Math.PI / 180;

    /* ---------------- Funzioni pure (provate nei test) ---------------- */
    function pt(p) {
        return { lat: typeof p.lat === 'function' ? p.lat() : p.lat, lng: typeof p.lng === 'function' ? p.lng() : p.lng };
    }

    function distM(a, b) {
        const dl = (b.lat - a.lat) * rad;
        const dg = (b.lng - a.lng) * rad * Math.cos((a.lat + b.lat) / 2 * rad);
        return Math.sqrt(dl * dl + dg * dg) * R;
    }

    // Direzione da a verso b, in gradi dal nord (0-360)
    function rotta(a, b) {
        const dy = b.lat - a.lat;
        const dx = (b.lng - a.lng) * Math.cos((a.lat + b.lat) / 2 * rad);
        return (Math.atan2(dx, dy) / rad + 360) % 360;
    }

    function destinazione(lat, lng, gradi, metri) {
        const r = gradi * rad;
        return {
            lat: lat + metri * Math.cos(r) / 111320,
            lng: lng + metri * Math.sin(r) / (111320 * Math.cos(lat * rad))
        };
    }

    // Differenza d'angolo a - b, in gradi, tra -180 e 180
    function diffAng(a, b) {
        const d = (((a - b) % 360) + 540) % 360 - 180;
        return d === -180 ? 180 : d;
    }

    // Punto del percorso più vicino a (lat, lng): { i, f, lat, lng }. Il punto sta sul tratto tra i e i+1, a una
    // frazione f. Il percorso è una lista di punti con lat/lng (anche funzioni, come quelli di Google Maps).
    function proietta(path, lat, lng) {
        if (!path || path.length < 2) return null;
        const c = Math.cos(lat * rad);
        let migliore = null;
        for (let i = 0; i < path.length - 1; i++) {
            const a = pt(path[i]), b = pt(path[i + 1]);
            const ax = (a.lng - lng) * c, ay = a.lat - lat, bx = (b.lng - lng) * c, by = b.lat - lat;
            const dx = bx - ax, dy = by - ay, l2 = dx * dx + dy * dy;
            let f = l2 > 0 ? -(ax * dx + ay * dy) / l2 : 0;
            f = Math.max(0, Math.min(1, f));
            const px = ax + dx * f, py = ay + dy * f, d2 = px * px + py * py;
            if (!migliore || d2 < migliore.d2) migliore = { i: i, f: f, d2: d2 };
        }
        const a = pt(path[migliore.i]), b = pt(path[migliore.i + 1]);
        return { i: migliore.i, f: migliore.f, lat: a.lat + (b.lat - a.lat) * migliore.f, lng: a.lng + (b.lng - a.lng) * migliore.f };
    }

    // Cammina lungo il percorso di 'metri' (+ avanti, - indietro) a partire da { i, f }.
    // Ritorna { i, f, lat, lng, rotta, fine }: fine = true se si è arrivati a un'estremità.
    function avanzaPercorso(path, pos, metri) {
        const n = path.length;
        let i = Math.max(0, Math.min(n - 2, pos.i));
        let f = Math.max(0, Math.min(1, pos.f));
        let resto = Math.abs(metri);
        const avanti = metri >= 0;
        let fine = false, guardia = 0;
        while (resto > 0 && guardia++ < 100000) {
            const a = pt(path[i]), b = pt(path[i + 1]);
            const lung = distM(a, b);
            if (avanti) {
                const rimasto = lung * (1 - f);
                if (resto < rimasto) { f += resto / lung; resto = 0; }
                else if (i + 1 >= n - 1) { f = 1; fine = true; resto = 0; }
                else { resto -= rimasto; i++; f = 0; }
            } else {
                const rimasto = lung * f;
                if (resto < rimasto) { f -= resto / lung; resto = 0; }
                else if (i <= 0) { f = 0; fine = true; resto = 0; }
                else { resto -= rimasto; i--; f = 1; }
            }
        }
        const a = pt(path[i]), b = pt(path[i + 1]);
        // Tratto di lunghezza zero (punti uguali): si cerca la direzione nel tratto vicino
        let dir = rotta(a, b);
        if (distM(a, b) < 0.01) {
            for (let k = 1; k < n - 1; k++) {
                const j = Math.min(n - 2, i + k);
                if (distM(pt(path[j]), pt(path[j + 1])) >= 0.01) { dir = rotta(pt(path[j]), pt(path[j + 1])); break; }
            }
        }
        return { i: i, f: f, lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f, rotta: dir, fine: fine };
    }

    /* ---------------- Stato ---------------- */
    // S = dove si vuole stare (obiettivo); V = ciò che si vede: segue S in modo morbido, così niente scatti.
    // dir è sempre «continua» (non si riporta a 0-360): la rotazione prende la strada più corta.
    const S = { lat: null, lng: null, base: 0, fuori: 0, alza: 2 };   // direzione = base + fuori (sguardo girato)
    const V = { lat: null, lng: null, dir: 0, alza: 2 };
    let fuoriTenutoFinoA = 0;       // lo sguardo girato torna al centro solo dopo questo istante
    let sguardoLibero = false;      // sguardo girato a mano (giraSguardo): resta dove lo si lascia, come in Street View
    let lentoFinoA = 0;             // mezzo giro: rotazione più lenta
    let percorso = null;            // { path, i, f }: dove siamo sul percorso, se lo stiamo seguendo
let senso = 1;                  // 1 = si guarda verso la fine del percorso, -1 = verso l'inizio (dopo un mezzo giro)
    let mappa = null, pronta = false, attiva = false, caricamento = null;
    let quota = 0, raf = 0, ultimoT = 0, ultimaDirInviata = null;

    const dirS = () => S.base + S.fuori;
    const dirMod = () => ((dirS() % 360) + 360) % 360;

    function avvisa(txt) { if (typeof mostraMessaggio === 'function') mostraMessaggio(txt, 4000); }

    /* ---------------- Caricamento di MapLibre ---------------- */
    function carica() {
        if (window.maplibregl) return Promise.resolve();
        if (caricamento) return caricamento;
        caricamento = new Promise((ok, no) => {
            const css = document.createElement('link');
            css.rel = 'stylesheet'; css.href = LIB_CSS;
            document.head.appendChild(css);
            const s = document.createElement('script');
            s.src = LIB_JS;
            s.onload = () => ok();
            s.onerror = () => { caricamento = null; no(new Error('MapLibre non si carica')); };
            document.head.appendChild(s);
        });
        return caricamento;
    }

    /* ---------------- Mappa 3D ---------------- */
    function aggiungiEdifici() {
        const st = mappa.getStyle();
        if (st.layers.some((l) => l.type === 'fill-extrusion')) return;
        let sorgente = Object.keys(st.sources).find((k) => st.sources[k].type === 'vector');
        if (!sorgente) {
            sorgente = 'ofm';
            mappa.addSource(sorgente, { type: 'vector', url: 'https://tiles.openfreemap.org/planet' });
        }
        mappa.addLayer({
            id: 'edifici-3d', type: 'fill-extrusion', source: sorgente, 'source-layer': 'building', minzoom: 13,
            filter: ['!=', ['get', 'hide_3d'], true],
            paint: {
                'fill-extrusion-color': '#d9d3c7',
                // Dove l'altezza non è scritta si stima 9 m
                'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 9],
                'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
                'fill-extrusion-opacity': 1
            }
        });
    }

    // Foto aerea sul terreno. I colori piatti della mappa (prati, boschi, acqua) la coprirebbero: si nascondono
    // solo quando la foto aerea è arrivata davvero, così se non arriva si vede comunque qualcosa.
    let coloriPiattiNascosti = false;
    function aggiungiFotoAerea() {
        const url = window.VISTA3D_SAT === false ? null : (window.VISTA3D_SAT || SAT_URL);
        if (!url || mappa.getSource('sat')) return;
        mappa.addSource('sat', { type: 'raster', tileSize: 256, maxzoom: 14, tiles: [url], attribution: CREDITI_SAT });
        const primo = mappa.getStyle().layers.find((l) => l.type !== 'background' && l.type !== 'fill');
        mappa.addLayer({ id: 'suolo-sat', type: 'raster', source: 'sat', paint: { 'raster-fade-duration': 0 } }, primo && primo.id);
    }
    function nascondiColoriPiatti() {
        if (coloriPiattiNascosti || !mappa.getSource('sat')) return;
        coloriPiattiNascosti = true;
        for (const l of mappa.getStyle().layers) {
            if (l.type === 'fill') mappa.setLayoutProperty(l.id, 'visibility', 'none');
        }
    }

    // I crediti stanno chiusi dietro la «i» (la mappa non si trascina, quindi da soli non si chiuderebbero mai).
    // MapLibre li apre quando arrivano le fonti: si chiudono una volta sola, poi decide chi li tocca.
    let creditiSistemati = false;
    function chiudiCrediti() {
        if (creditiSistemati) return;
        try {
            const c = document.querySelector('#vista3d .maplibregl-ctrl-attrib');
            if (!c || !c.classList.contains('maplibregl-compact')) return;
            c.removeAttribute('open');
            creditiSistemati = true;
        } catch (e) { /* ignorato */ }
    }

    function creaMappa() {
        const cont = document.getElementById('vista3d');
        mappa = new maplibregl.Map({
            container: cont, style: stile(), center: [V.lng != null ? V.lng : 13.2347, V.lat != null ? V.lat : 46.0717], zoom: 17, pitch: 80,
            minPitch: 0, maxPitch: 120, interactive: false, attributionControl: { compact: true }
        });
        mappa.on('load', () => {
            try {
                if (!mappa.getSource('dem-mh')) {
                    mappa.addSource('dem-mh', { type: 'raster-dem', url: urlDem(), encoding: 'terrarium', tileSize: 512, attribution: CREDITI_DEM });
                }
                mappa.setTerrain({ source: 'dem-mh', exaggeration: 1 });
            } catch (e) { console.warn('terreno 3D', e); }
            // Senza questo la camera si abbassa fino al terreno del punto che guarda e finisce sotto il suolo
            try { mappa.setCenterClampedToGround(false); } catch (e) { console.warn('altezza camera', e); }
            try { aggiungiEdifici(); } catch (e) { console.warn('edifici 3D', e); }
            try { aggiungiFotoAerea(); } catch (e) { console.warn('foto aerea 3D', e); }
            try {
                mappa.setSky({
                    'sky-color': '#8fc1ee', 'horizon-color': '#eaf2f8', 'fog-color': '#eaf2f8',
                    'sky-horizon-blend': 0.5, 'horizon-fog-blend': 0.6, 'fog-ground-blend': 0.55, 'atmosphere-blend': 0.8
                });
            } catch (e) { /* cielo semplice */ }
            chiudiCrediti();
            pronta = true;
            applicaFilo();
            if (typeof nascondiMessaggioFoto === 'function') nascondiMessaggioFoto();
            avvia();
        });
        // Quando arriva il terreno si corregge l'altezza della camera
        let rinvio = null;
        mappa.on('sourcedata', (e) => {
            chiudiCrediti();
            // 'e.tile' c'è solo quando una tessera della foto aerea è arrivata davvero
            if (e.sourceId === 'sat' && e.tile) { try { nascondiColoriPiatti(); } catch (x) { /* ignorato */ } }
            if (e.sourceId === 'dem-mh' && e.isSourceLoaded) {
                clearTimeout(rinvio);
                rinvio = setTimeout(avvia, 150);
            }
        });
        mappa.on('error', (e) => { console.warn('vista 3D:', e && e.error && e.error.message); });
        window.addEventListener('resize', () => { if (mappa) mappa.resize(); });
        collegaTrascinamento(cont);
    }

    // Trascinando sulla vista si gira la testa (destra/sinistra) e si guarda su o giù
    function collegaTrascinamento(cont) {
        let drag = null;
        cont.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY }; });
        addEventListener('pointermove', (e) => {
            if (!drag || !attiva) return;
            const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
            drag = { x: e.clientX, y: e.clientY };
            ruota(-dx * 0.25);
            S.alza = Math.max(-30, Math.min(45, S.alza + dy * 0.15));
            avvia();
        });
        const fine = () => { drag = null; };
        addEventListener('pointerup', fine);
        addEventListener('pointercancel', fine);
    }

    function posiziona() {
        if (!mappa || !pronta || V.lat == null) return;
        let el = null;
        try { el = mappa.queryTerrainElevation([V.lng, V.lat]); } catch (e) { /* terreno non ancora pronto */ }
        if (typeof el === 'number' && isFinite(el)) quota = el;
        const mira = destinazione(V.lat, V.lng, V.dir, DISTANZA_MIRA);
        const altMira = quota + ALTEZZA_OCCHI + DISTANZA_MIRA * Math.tan(V.alza * rad);
        const o = mappa.calculateCameraOptionsFromTo(
            new maplibregl.LngLat(V.lng, V.lat), quota + ALTEZZA_OCCHI,
            new maplibregl.LngLat(mira.lng, mira.lat), altMira);
        mappa.jumpTo(o);
    }

    /* ---------------- Ciclo di disegno: V segue S ---------------- */
    function avvia() {
        if (!raf && attiva) raf = requestAnimationFrame(ciclo);
    }

    function ciclo(t) {
        raf = 0;
        if (!attiva || !pronta || S.lat == null) return;
        const dt = Math.min(0.1, ultimoT ? Math.max(0.001, (t - ultimoT) / 1000) : 0.016);
        ultimoT = t;
        const ora = performance.now();
        // Lo sguardo girato (con lo sterzo) torna piano al centro, ma solo se si sta guidando lungo un percorso
        if (percorso && S.fuori !== 0 && !sguardoLibero && ora > fuoriTenutoFinoA) {
            S.fuori *= Math.exp(-dt / 2.5);
            if (Math.abs(S.fuori) < 0.3) S.fuori = 0;
        }
        const kp = 1 - Math.exp(-dt / 0.15);
        const lento = ora < lentoFinoA;
        const kd = 1 - Math.exp(-dt / (lento ? 0.5 : 0.18));
        V.lat += (S.lat - V.lat) * kp;
        V.lng += (S.lng - V.lng) * kp;
        // Si gira piano: al massimo 150° al secondo (100° al secondo nel mezzo giro), così una curva a gomito
        // o un'inversione non fanno girare la testa
        const maxGiro = (lento ? 100 : 150) * dt;
        V.dir += Math.max(-maxGiro, Math.min(maxGiro, diffAng(dirS(), V.dir) * kd));
        V.alza += (S.alza - V.alza) * kd;
        posiziona();
        if (ultimaDirInviata === null || Math.abs(diffAng(V.dir, ultimaDirInviata)) > 0.5) {
            ultimaDirInviata = V.dir;
            document.dispatchEvent(new CustomEvent('vista3d-direzione', { detail: ((V.dir % 360) + 360) % 360 }));
        }
        const fermo = distM(V, S) < 0.02 && Math.abs(diffAng(dirS(), V.dir)) < 0.05 && Math.abs(S.alza - V.alza) < 0.05 && !(percorso && S.fuori !== 0 && !sguardoLibero);
        if (fermo) {
            V.lat = S.lat; V.lng = S.lng; V.dir += diffAng(dirS(), V.dir); V.alza = S.alza;
            posiziona();
            ultimoT = 0;
            return;
        }
        raf = requestAnimationFrame(ciclo);
    }

    /* ---------------- Comandi verso la vista ---------------- */
    // Porta la vista in un punto (da fuori: scelta sulla mappa, pallino trascinato, cambio di fonte...). Se c'è un
    // percorso, la direzione è quella del percorso in quel punto; senza percorso resta quella di prima.
    // dir: direzione in gradi, se la si conosce. opz.subito: senza scivolare.
    function vaiA(lat, lng, dir, opz) {
        opz = opz || {};
        const primo = S.lat == null;
        S.lat = lat; S.lng = lng;
        if (typeof dir === 'number') {
            // opz.tieniSguardo: la direzione verso cui si guarda non cambia (si cambia solo la strada su cui si sta)
            const guardato = S.base + S.fuori;
            S.base = dir; senso = 1;
            S.fuori = opz.tieniSguardo && !primo ? diffAng(guardato, dir) : 0;
            if (primo) V.dir = dir;
        }
        percorso = null;                                  // posizione decisa da fuori: si ricalcola sul percorso
        if (primo || opz.subito) { V.lat = lat; V.lng = lng; if (typeof dir === 'number') V.dir = dir; }
        if (!pronta && !mappa) apri();
        avvia();
    }

    // Si comincia a seguire un percorso (path = lista di punti) dal punto più vicino a dove si è.
    function assicuraPercorso(path) {
        if (!path || path.length < 2) return false;
        if (!percorso || percorso.path !== path) {
            const p = S.lat != null ? proietta(path, S.lat, S.lng) : { i: 0, f: 0 };
            percorso = { path: path, i: p.i, f: p.f };
        }
        return true;
    }

    // Si va avanti o indietro lungo il percorso. Ritorna la nuova posizione.
    function muoviSuPercorso(path, metri) {
        if (!assicuraPercorso(path)) return null;
        // Dopo un mezzo giro «avanti» vuol dire verso l'inizio del percorso
        const r = avanzaPercorso(path, percorso, metri * senso);
        percorso.i = r.i; percorso.f = r.f;
        S.lat = r.lat; S.lng = r.lng;
        // Lo sguardo segue il percorso; andando indietro si continua a guardare dalla stessa parte
        const guarda = senso > 0 ? r.rotta : (r.rotta + 180) % 360;
        S.base += diffAng(guarda, S.base);
        avvia();
        return { lat: r.lat, lng: r.lng, i: r.i, f: r.f, fine: r.fine, rotta: r.rotta };
    }

    // Senza percorso: si va dritti dove si guarda (indietro se metri < 0)
    function muoviLibero(metri) {
        if (S.lat == null) return null;
        percorso = null;
        const d = destinazione(S.lat, S.lng, dirS(), metri);
        S.lat = d.lat; S.lng = d.lng;
        avvia();
        return { lat: S.lat, lng: S.lng };
    }

    // Gira lo sguardo di 'gradi' (+ destra). Con un percorso lo sguardo poi torna da solo in avanti.
    function ruota(gradi, path) {
        if (path) assicuraPercorso(path);
        if (percorso) { S.fuori = Math.max(-150, Math.min(150, S.fuori + gradi)); fuoriTenutoFinoA = performance.now() + 1200; }
        else S.base += gradi;
        avvia();
    }

    // Come in Street View: gira lo sguardo di 'gradi' (+ destra) senza limiti, e lo sguardo resta dove lo si lascia
    // (non torna da solo sul percorso). Con un percorso si gira rispetto al percorso.
    function giraSguardo(gradi, path) {
        if (path) assicuraPercorso(path);
        if (percorso) {
            S.fuori = diffAng(S.fuori + gradi, 0);
            sguardoLibero = true;
        } else S.base += gradi;
        avvia();
    }
    // Se on = false, lo sguardo girato a mano torna piano sul percorso (come fa con ruota())
    function sguardoALibera(on) {
        sguardoLibero = !!on;
        fuoriTenutoFinoA = performance.now() + 1200;
        avvia();
    }

    // Mezzo giro: rotazione lenta, per non far girare la testa
    // Con un percorso ci si volta e si torna indietro lungo lo stesso percorso.
    function mezzoGiro(path) {
        if (path) assicuraPercorso(path);
        S.base += 180;
        if (percorso) senso = -senso;
        lentoFinoA = performance.now() + 1800;
        avvia();
    }

    /* ---------------- Mostrare e nascondere ---------------- */
    function apri() {
        if (mappa || !attiva) return;
        if (typeof mostraMessaggioFoto === 'function') mostraMessaggioFoto('Carico la vista 3D…');
        carica().then(() => {
            if (!mappa) creaMappa();
        }).catch(() => {
            avvisa('Non riesco a caricare la vista 3D: controlla la connessione.');
            if (typeof nascondiMessaggioFoto === 'function') nascondiMessaggioFoto();
        });
    }

    function attivaVista(on) {
        attiva = !!on;
        if (attiva) {
            apri();
            if (mappa) { mappa.resize(); avvia(); }
        } else if (raf) {
            cancelAnimationFrame(raf); raf = 0; ultimoT = 0;
        }
    }

    // Il 3D può partire? Serve WebGL e che MapLibre si carichi. Chi vuole passare al 3D lo chiede prima:
    // se risponde di no, l'app resta com'è e non si ritrova senza vista.
    let webglSi = null;
    function prepara() {
        if (webglSi === null) {
            try {
                const c = document.createElement('canvas');
                webglSi = !!(c.getContext('webgl2') || c.getContext('webgl'));
            } catch (e) { webglSi = false; }
        }
        if (!webglSi) return Promise.reject(new Error('WebGL non disponibile'));
        return carica();
    }

    /* ---------------- Il filo verde: le strade di OpenStreetMap, appoggiate al terreno ---------------- */
    // geo: { tutte: [[{lat, lng}, ...], ...], avanti: [{lat, lng}, ...] } oppure null (si nasconde).
    let filoDati = null;
    // Larghezza di una linea appoggiata al terreno, in metri veri (non in pixel): sul terreno i pixel diventano metri e
    // da vicino la linea sarebbe larga come la strada. In MapLibre (tessere da 512 px) 1 px vale 54370 / 2^zoom metri a 46° di latitudine.
    function larghezzaMetri(m) {
        return ['interpolate', ['exponential', 2], ['zoom'], 10, m / (54370 / 1024), 22, m / (54370 / 4194304)];
    }
    function applicaFilo() {
        if (!mappa || !pronta) return;
        try {
            const sorg = mappa.getSource('filo-osm');
            const linee = filoDati ? (filoDati.tutte || []).filter((l) => l.length > 1) : [];
            const avanti = filoDati && filoDati.avanti && filoDati.avanti.length > 1 ? filoDati.avanti : null;
            if (!linee.length && !avanti) {
                // niente da disegnare: lo strato si toglie del tutto (sul terreno ogni strato costa a ogni immagine)
                if (mappa.getLayer('filo-osm-forte')) mappa.removeLayer('filo-osm-forte');
                if (mappa.getLayer('filo-osm')) mappa.removeLayer('filo-osm');
                if (sorg) mappa.removeSource('filo-osm');
                return;
            }
            const features = [];
            const linea = (punti, forte) => ({ type: 'Feature', properties: { forte: forte }, geometry: { type: 'LineString', coordinates: punti.map((p) => [p.lng, p.lat]) } });
            for (const l of linee) features.push(linea(l, 0));
            if (avanti) features.push(linea(avanti, 1));
            const dati = { type: 'FeatureCollection', features: features };
            if (sorg) {
                sorg.setData(dati);
            } else {
                mappa.addSource('filo-osm', { type: 'geojson', data: dati });
                // due strati con paint costante e filtro (più leggeri delle espressioni per-elemento, sul terreno)
                mappa.addLayer({
                    id: 'filo-osm', type: 'line', source: 'filo-osm', filter: ['!=', ['get', 'forte'], 1],
                    paint: { 'line-color': '#2ecc71', 'line-width': larghezzaMetri(0.15), 'line-opacity': 0.75 }
                });
                mappa.addLayer({
                    id: 'filo-osm-forte', type: 'line', source: 'filo-osm', filter: ['==', ['get', 'forte'], 1],
                    paint: { 'line-color': '#2ecc71', 'line-width': larghezzaMetri(0.3), 'line-opacity': 0.95 }
                });
            }
        } catch (e) { console.warn('filo verde 3D', e); }
    }
    function filo(geo) { filoDati = geo || null; applicaFilo(); }

    window.vista3d = {
        filo: filo,
        prepara: prepara,
        attiva: attivaVista,
        vaiA: vaiA,
        muoviSuPercorso: muoviSuPercorso,
        muoviLibero: muoviLibero,
        ruota: ruota,
        giraSguardo: giraSguardo,
        sguardoLibero: sguardoALibera,
        mezzoGiro: mezzoGiro,
        direzione: dirMod,                                   // dove si vuole guardare
        direzioneVista: () => ((V.dir % 360) + 360) % 360,   // dove si sta guardando davvero (segue piano)
        senso: () => senso,
        posizione: () => (S.lat == null ? null : { lat: S.lat, lng: S.lng }),
        isAttiva: () => attiva,
        mappa: () => mappa,
        // Per i test
        _pure: { proietta: proietta, avanzaPercorso: avanzaPercorso, distM: distM, rotta: rotta, diffAng: diffAng }
    };
})();
