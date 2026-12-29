/* =====================================================================
   MOLMENTET LEGGERO
   Solo OpenStreetMap: lo schermo grande è la vista 3D ricostruita (vista3d.js), con il «filo verde»
   (la strada di OpenStreetMap che si sta percorrendo, più forte davanti, e le altre strade e svolte, leggere).
   Il cerchietto in alto a sinistra è la mappa di OpenStreetMap; toccandolo si ingrandisce e toccando un punto
   ci si va (sulla strada più vicina). Si cammina inclinando il telefono (o con tastiera / tasti sullo schermo)
   e SOLO sulle strade di OpenStreetMap. Niente Mapillary, Google o Street View: potranno tornare come moduli.
   ===================================================================== */
(function () {
    'use strict';

    const SO = window.stradeOSM;
    if (SO && SO.preferisciStrade) SO.preferisciStrade(true);   // su una strada si resta sulla strada, se c'è anche una ciclabile accanto
    const V3 = window.vista3d;
    const $ = (id) => document.getElementById(id);
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
    const RAD = Math.PI / 180;
    const lsGet = (k) => { try { return localStorage.getItem(k); } catch (e) { return null; } };
    const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch (e) { /* ignorato */ } };

    const PARTENZA = { lat: 46.0717, lng: 13.2347 };      // viale Volontari della Libertà, Udine (una strada dritta)
    const VELOCITA_BASE = 3;                              // metri al secondo con l'inclinazione normale
    const FILO_RAGGIO_M = 170;                            // strade leggere attorno
    const FILO_AVANTI_M = 60;                             // tratto forte davanti
    const FILO_3D_AGGIORNA_M = 10;                        // nel 3D il filo si rifà ogni tanto: ogni cambio costa una nuova immagine del terreno
    const FILO_TUTTE_RIFAI_M = 25;                        // le strade leggere si ricalcolano dopo tanta strada
    // Interruttore: nel 3D il filo verde è uno strato in più appoggiato al terreno e sui telefoni lenti può pesare.
    // Con ?filo3d=0 nell'indirizzo (o localStorage leggero_filo3d = 0) nel 3D non si disegna; resta sul cerchietto.
    const FILO_3D = !(new URLSearchParams(location.search).get('filo3d') === '0' || lsGet('leggero_filo3d') === '0');
    const RAGGIO_PUNTO_M = 300;                           // toccando la mappa si va sulla strada più vicina entro questa distanza
    const ANTICIPO_SVOLTA_M = SO.RAGGIO_INCROCIO_M;       // come nell'app: un incrocio conta se è entro questa distanza davanti
    const RITORNO_ATTESA_S = 1.2;                         // mentre si cammina, la vista girata aspetta un po' dall'ultima girata...
    const RITORNO_TAU_S = 2.5;                            // ...e poi torna piano sulla direzione di marcia (costante di tempo)
    const ACCEL_TAU_S = 0.35;                             // l'andatura segue l'inclinazione in due passi, ognuno con questa costante: partenza e frenata dolci
    const VEL_MIN = 0.08;                                 // sotto questa andatura (1 = 3 m/s) si è fermi

    /* ---------------- Funzioni pure (provate nei test) ---------------- */
    // Sterzo: zona morta di 6°, poi sale fino a 1 a 28°.
    function curvaSterzo(d) {
        const a = Math.abs(d);
        if (a < 6) return 0;
        const v = Math.min(1, (a - 6) / 22);
        return d < 0 ? -v : v;
    }
    // Avanti/indietro: zona morta di 7°, poi la velocità sale in modo continuo e sempre più forte (senza scalini):
    // è 1 (3 m/s) a 25° e 3 (9 m/s) a 50° e oltre. Indietro al massimo -1.
    function curvaAvanti(d) {
        const a = Math.abs(d);
        if (a < 7) return 0;
        if (d < 0) return -Math.min(1, (a - 7) / 18);
        return 3 * Math.pow(Math.min(1, (a - 7) / 43), 1.262);
    }
    // Andatura (1 = 3 m/s): segue l'inclinazione 'v' in due passi, ognuno con costante di tempo ACCEL_TAU_S, così la partenza e la
    // frenata sono dolci (la velocità non fa scalini e nemmeno la sua variazione). Ritorna la nuova { vel, velObj } dopo 'dt' secondi.
    function passoAndatura(vel, velObj, v, dt) {
        const k = 1 - Math.exp(-dt / ACCEL_TAU_S);
        const o = velObj + (v - velObj) * k;
        return { vel: vel + (o - vel) * k, velObj: o };
    }
    // Differenza d'angolo a - b con il segno, tra -180 e 180 (+ = a è a destra di b)
    function diffFirmata(a, b) {
        const d = (((a - b) % 360) + 540) % 360 - 180;
        return d === -180 ? 180 : d;
    }
    // Come in Street View: «avanti» va lungo la strada che è più vicina a dove si guarda. candidati = [{ dir, tipo: 'lungo' |
    // 'svolta', ... }], guardo = direzione in cui si vuole andare (gradi dal nord). A parità si resta dritti ('lungo').
    // bonus(c) (facoltativo) = gradi di vantaggio dati a un candidato, per non cambiare idea per un niente.
    function viaPiuVicina(candidati, guardo, bonus) {
        let migliore = null, punti = Infinity;
        for (const c of candidati || []) {
            const s2 = Math.abs(diffFirmata(c.dir, guardo)) - (bonus ? bonus(c) : 0);
            const pari = Math.abs(s2 - punti) < 1e-9;
            if (s2 < punti - 1e-9 || (pari && migliore && migliore.tipo !== 'lungo' && c.tipo === 'lungo')) { punti = s2; migliore = c; }
        }
        return migliore;
    }
    // Le strade che si possono prendere da qui andando nel verso 'viaggio' (gradi): proseguire dritti, e le svolte degli incroci
    // entro ANTICIPO_SVOLTA_M metri davanti (anche se non sono nell'arco in cui si è).
    function candidatiVia(gr, snap, viaggio) {
        if (!gr || !snap) return [];
        const lunghi = SO.direzioni(gr, snap).filter((x) => x.tipo === 'lungo');
        const avanti = SO.scegliDirezione(lunghi, viaggio, 100);
        if (!avanti) return [];
        return [avanti].concat(SO.svolteAvanti(gr, snap, avanti.st.verso, ANTICIPO_SVOLTA_M));
    }
    // I punti della guida da (i, f) in avanti per 'metri', nel senso dato (1: indici che crescono, -1: che calano)
    function trattoAvanti(guida, i, f, senso, metri) {
        if (!guida || guida.length < 2) return [];
        i = clamp(i, 0, guida.length - 2);
        const a = guida[i], b = guida[i + 1];
        let prec = { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
        const fuori = [prec];
        let resto = metri;
        let k = senso > 0 ? i + 1 : i;
        while (resto > 0 && k >= 0 && k < guida.length) {
            const p = guida[k];
            const d = SO.distM(prec, p);
            if (d >= resto && d > 0) {
                const q = resto / d;
                fuori.push({ lat: prec.lat + (p.lat - prec.lat) * q, lng: prec.lng + (p.lng - prec.lng) * q });
                break;
            }
            fuori.push({ lat: p.lat, lng: p.lng });
            resto -= d;
            prec = p;
            k += senso > 0 ? 1 : -1;
        }
        return fuori;
    }

    /* ---------------- Messaggi (vista3d.js li usa se ci sono) ---------------- */
    let toastTimer = null, ultimoMsg = '', ultimoMsgT = 0;
    window.mostraMessaggio = function (txt, ms) {
        const ora = Date.now();
        if (txt === ultimoMsg && ora - ultimoMsgT < 6000) return;
        ultimoMsg = txt; ultimoMsgT = ora;
        const t = $('toast');
        t.textContent = txt;
        t.style.display = 'block';
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { t.style.display = 'none'; }, ms || 4000);
    };
    window.mostraMessaggioFoto = function (txt) { const c = $('caricamento'); c.textContent = txt; c.classList.add('si'); };
    window.nascondiMessaggioFoto = function () { $('caricamento').classList.remove('si'); };
    const avviso = (txt) => window.mostraMessaggio(txt, 3500);

    /* ---------------- Stato della navigazione ---------------- */
    let g = null;                    // le strade attorno (grafo di OpenStreetMap)
    let guida = [];                  // il tratto di strada su cui si cammina: punti ogni 8 m, 200 m dietro e 400 m davanti
    let guidaAvantiM = 0;
    let guidaSeq = 0;
    let ultimaGuida = 0;
    let marcia = 0;                  // direzione in cui si cammina (gradi dal nord)
    let ultimaPos = null;            // { lat, lng, i, f } sulla guida
    let ultimaSvolta = null;
    let pronto = false;

    // Le strade attorno a un punto e il punto delle strade più vicino (entro maxM): { g, snap }; g null = non si scaricano
    async function stradeQui(pos, maxM, opz) {
        let gr = null;
        try { gr = await SO.carica(pos.lat, pos.lng); } catch (e) { gr = null; }
        if (!gr) return { g: null, snap: null };
        g = gr;
        return { g: gr, snap: SO.aggancia(gr, pos.lat, pos.lng, maxM || 40, opz) };
    }

    // Prepara il tratto di strada attorno a pos, nella direzione scelta da 'scelta(lista)' (o quella più vicina a 'dir'),
    // e rimette la vista sulla strada. Ritorna true se la guida è cambiata.
    async function ricostruisci(pos, dir, scelta, opz) {
        opz = opz || {};
        const mio = ++guidaSeq;
        ultimaGuida = Date.now();
        const q = await stradeQui(pos, opz.maxM || 40);
        if (mio !== guidaSeq) return false;
        if (!q.g || !q.snap) { if (opz.perforza) guida = []; return false; }
        const lista = SO.direzioni(q.g, q.snap);
        if (!lista.length) { if (opz.perforza) guida = []; return false; }
        let d = null;
        if (opz.scegli) d = opz.scegli(q.g, q.snap);
        else if (scelta) d = scelta(lista);
        else {
            const lunghe = lista.filter((x) => x.tipo === 'lungo');
            d = SO.scegliDirezione(lunghe.length ? lunghe : lista, typeof dir === 'number' ? dir : marcia, opz.maxScarto == null ? 100 : opz.maxScarto);
        }
        // In fondo a una strada che finisce, guardando oltre: si resta sul tratto che c'è
        if (!d) { if (!opz.scegli) guidaAvantiM = 0; return false; }
        if (!d.svolta) ultimaSvolta = null;
        const tr = SO.tratto(q.g, d, 400, 200, 8);
        if (tr.punti.length < 2) { if (opz.perforza) guida = []; return false; }
        guida = tr.punti;
        const i = Math.min(tr.i, tr.punti.length - 2);
        const a = tr.punti[i], b = tr.punti[i + 1];
        guidaAvantiM = 0;
        for (let k = i; k < tr.punti.length - 1; k++) guidaAvantiM += SO.distM(tr.punti[k], tr.punti[k + 1]);
        marcia = SO.rotta(a, b);
        ultimaPos = { lat: a.lat, lng: a.lng, i: i, f: 0 };
        V3.vaiA(a.lat, a.lng, marcia, { subito: !!opz.subito, tieniSguardo: !!opz.tieniSguardo });
        if (opz.testo) avviso(opz.testo);
        filoTutteCentro = null;
        aggiornaFilo(true);
        return true;
    }

    // Va in un punto: sulla strada di OpenStreetMap più vicina (entro maxM). Ritorna true se ci è andato.
    async function vaiAlPunto(lat, lng, opz) {
        opz = opz || {};
        // Un punto dato da fuori (partenza, tocco sulla mappa): se è vicino a una strada vera si parte dalla strada, non da una ciclabile accanto
        const q = await stradeQui({ lat: lat, lng: lng }, opz.maxM || RAGGIO_PUNTO_M, { preferisciStrada: true });
        if (!q.g) { avviso('Non riesco a scaricare le strade: riprova fra poco.'); return false; }
        if (!q.snap) { avviso('Qui non ci sono strade di OpenStreetMap.'); return false; }
        const dir = typeof opz.dir === 'number' ? opz.dir : marcia;
        const fatto = await ricostruisci({ lat: q.snap.lat, lng: q.snap.lng }, dir, null, { subito: opz.subito !== false, perforza: true, maxScarto: 360 });
        if (!fatto) avviso('Da qui non si può andare da nessuna parte.');
        return fatto;
    }

    // Cammina di 'metri' (+ avanti, - indietro) lungo la guida. Ritorna { lat, lng, fine } o null.
    function muovi(metri) {
        if (guida.length < 2 || !isFinite(metri)) return null;
        const r = V3.muoviSuPercorso(guida, metri);
        if (!r) return null;
        const senso = V3.senso();
        marcia = senso > 0 ? r.rotta : (r.rotta + 180) % 360;
        ultimaPos = { lat: r.lat, lng: r.lng, i: r.i, f: r.f };
        // vicino a un'estremità del tratto (o in fondo) se ne prepara uno nuovo, prima di restare senza
        const verso = senso * (metri >= 0 ? 1 : -1);
        const rimasti = verso > 0 ? guida.length - 1 - r.i : r.i;
        if ((rimasti < 8 || r.fine) && Date.now() - ultimaGuida > 1500) ricostruisci({ lat: r.lat, lng: r.lng }, marcia, null, { tieniSguardo: true });
        if (r.fine && guidaAvantiM > 30 && Date.now() - ultimaGuida < 1500) r.fine = false;   // si sta preparando il tratto dopo
        aggiornaFilo(false);
        return r;
    }

    // Come in Street View: si guarda verso una stradina e si va avanti, e si prende quella. 'viaggio' = direzione in cui ci si muove
    // lungo la strada adesso; 'intento' = direzione in cui si vuole andare (dove si guarda, o l'opposto se si va indietro).
    // La posizione resta sempre sulle strade di OpenStreetMap: cambia solo la strada su cui si cammina.
    let svoltaInCorso = false, ultimaProvaT = 0;
    let pianoBloccato = false;        // una scelta fatta resta così finché non si gira di nuovo la vista (lo sguardo che torna da solo non conta)
    const chiaveSvolta = (c) => c.svolta.nodo + ':' + c.svolta.arco;
    const VANTAGGIO_GRADI = 10;       // per cambiare strada bisogna guardare almeno così più vicino all'altra
    async function provaSvolta(viaggio, intento) {
        if (svoltaInCorso || !g || !ultimaPos || performance.now() - ultimaProvaT < 350) return false;
        svoltaInCorso = true;
        ultimaProvaT = performance.now();
        try {
            const snap = SO.aggancia(g, ultimaPos.lat, ultimaPos.lng, 40);
            if (!snap) return false;
            const cand = candidatiVia(g, snap, viaggio);
            // Una svolta già decisa che non è più davanti (passata) non conta più
            if (ultimaSvolta && !cand.some((c) => c.tipo === 'svolta' && chiaveSvolta(c) === ultimaSvolta)) ultimaSvolta = null;
            const decisa = ultimaSvolta;
            // Chi c'è già ha un piccolo vantaggio: la dritta, o la svolta già decisa
            const bonus = (c) => ((decisa ? c.tipo === 'svolta' && chiaveSvolta(c) === decisa : c.tipo === 'lungo') ? VANTAGGIO_GRADI : 0);
            const via = viaPiuVicina(cand, intento, bonus);
            if (!via) return false;
            let testo;
            if (via.tipo === 'svolta') {
                if (chiaveSvolta(via) === decisa) return false;
                testo = diffFirmata(via.dir, viaggio) > 0 ? 'Giro a destra' : 'Giro a sinistra';
            } else {
                if (!decisa) return false;
                testo = 'Dritto';
            }
            // La guida si rifà subito (con la svolta all'incrocio, o dritta se si cambia idea): si cammina fin lì e poi si gira.
            // Lo sguardo resta dov'è e poi torna piano sulla strada.
            const fatto = await ricostruisci({ lat: snap.lat, lng: snap.lng }, viaggio, null, {
                scegli: (gr, sn) => {
                    const v = viaPiuVicina(candidatiVia(gr, sn, viaggio), intento, bonus);
                    return v && (v.tipo === 'svolta') === (via.tipo === 'svolta') ? v : null;
                },
                tieniSguardo: true, testo: testo
            });
            if (fatto) { ultimaSvolta = via.tipo === 'svolta' ? chiaveSvolta(via) : null; pianoBloccato = true; }
            return fatto;
        } finally { svoltaInCorso = false; }
    }

    /* ---------------- Il filo verde ---------------- */
    let filoDati = null;             // { tutte, avanti, firma }
    let filoTutte = [], filoFirma = '';
    let filoTutteCentro = null;
    let filo3DInviato = null;        // { firma, lat, lng }

    function aggiornaFilo(forza) {
        if (!ultimaPos || guida.length < 2) return;
        const senso = V3.senso();
        const avanti = trattoAvanti(guida, ultimaPos.i, ultimaPos.f, senso, FILO_AVANTI_M);
        // le strade leggere si rifanno solo dopo un po' di strada (o se cambia la guida)
        if (g && (forza || !filoTutteCentro || SO.distM(filoTutteCentro, ultimaPos) > FILO_TUTTE_RIFAI_M)) {
            filoTutte = SO.lineeIntorno(g, ultimaPos.lat, ultimaPos.lng, FILO_RAGGIO_M);
            filoFirma = filoTutte.length + ':' + filoTutte.map((l) => l.length + ',' + l[0].lat.toFixed(6) + ',' + l[0].lng.toFixed(6)).join('|');
            filoTutteCentro = { lat: ultimaPos.lat, lng: ultimaPos.lng };
        }
        filoDati = { tutte: filoTutte, avanti: avanti, firma: filoFirma };
        // nel 3D solo se cambiano le strade o ci si è mossi abbastanza dall'ultimo invio
        if (FILO_3D && (forza || !filo3DInviato || filo3DInviato.firma !== filoFirma || SO.distM(filo3DInviato, ultimaPos) >= FILO_3D_AGGIORNA_M)) {
            V3.filo(filoDati);
            filo3DInviato = { firma: filoFirma, lat: ultimaPos.lat, lng: ultimaPos.lng };
        }
        richiediMini();
    }

    /* ---------------- Il cerchietto con la mappa ---------------- */
    let mini = null, miniPronta = false, miniGrande = false, miniMarker = null, miniFrecciaEl = null;
    let miniCambiaFirma = null, miniRaf = 0, apertoAlle = 0;
    const OSM_TESSERE = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
    const GESTI = ['scrollZoom', 'boxZoom', 'dragRotate', 'dragPan', 'keyboard', 'doubleClickZoom', 'touchZoomRotate', 'touchPitch'];

    function creaMini() {
        if (mini || !window.maplibregl) return;
        const el = document.createElement('div');
        el.className = 'freccia-mini';
        miniFrecciaEl = document.createElement('div');
        el.appendChild(miniFrecciaEl);
        mini = new maplibregl.Map({
            container: 'mini-mappa',
            style: {
                version: 8,
                sources: { osm: { type: 'raster', tiles: [OSM_TESSERE], tileSize: 256, maxzoom: 19, attribution: '© OpenStreetMap' } },
                layers: [{ id: 'osm', type: 'raster', source: 'osm', paint: { 'raster-fade-duration': 0 } }]
            },
            center: [PARTENZA.lng, PARTENZA.lat], zoom: 16.5, attributionControl: false
        });
        for (const gesto of GESTI) { try { mini[gesto].disable(); } catch (e) { /* ignorato */ } }
        miniMarker = new maplibregl.Marker({ element: el, rotationAlignment: 'viewport', pitchAlignment: 'viewport' }).setLngLat([PARTENZA.lng, PARTENZA.lat]).addTo(mini);
        mini.on('load', () => {
            mini.addSource('filo-tutte', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
            mini.addSource('filo-avanti', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } });
            mini.addLayer({ id: 'filo-tutte', type: 'line', source: 'filo-tutte', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2ecc71', 'line-width': 2.2, 'line-opacity': 0.6 } });
            mini.addLayer({ id: 'filo-avanti', type: 'line', source: 'filo-avanti', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': '#2ecc71', 'line-width': 4.5, 'line-opacity': 0.95 } });
            miniPronta = true;
            miniCambiaFirma = null;
            richiediMini();
        });
        mini.on('error', (e) => { console.warn('mappa:', e && e.error && e.error.message); });
        mini.on('click', (e) => {
            if (!miniGrande || performance.now() - apertoAlle < 400) return;
            vaiDaMappa(e.lngLat.lat, e.lngLat.lng);
        });
        window.addEventListener('resize', () => { if (mini) mini.resize(); });
        document.addEventListener('vista3d-direzione', () => richiediMini());
    }

    function richiediMini() {
        if (miniRaf || !mini) return;
        miniRaf = requestAnimationFrame(() => { miniRaf = 0; disegnaMini(); });
    }

    const linee = (ls) => ({ type: 'FeatureCollection', features: ls.filter((l) => l.length > 1).map((l) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: l.map((p) => [p.lng, p.lat]) } })) });

    function disegnaMini() {
        if (!mini || !ultimaPos) return;
        const dir = V3.direzioneVista();
        miniMarker.setLngLat([ultimaPos.lng, ultimaPos.lat]);
        // nel cerchietto la mappa gira con chi guarda (la freccia sta ferma, in su); a mappa grande il nord è in alto e gira la freccia
        const bearing = miniGrande ? mini.getBearing() : dir;
        if (miniFrecciaEl) miniFrecciaEl.style.transform = 'rotate(' + (dir - bearing) + 'deg)';
        if (!miniGrande) mini.jumpTo({ center: [ultimaPos.lng, ultimaPos.lat], bearing: dir });
        if (miniPronta && filoDati) {
            if (miniCambiaFirma !== filoDati.firma) {
                miniCambiaFirma = filoDati.firma;
                const s = mini.getSource('filo-tutte');
                if (s) s.setData(linee(filoDati.tutte));
            }
            const a = mini.getSource('filo-avanti');
            if (a) a.setData(linee([filoDati.avanti]));
        }
    }

    function apriGrande() {
        if (miniGrande || !mini) return;
        miniGrande = true;
        apertoAlle = performance.now();
        $('mini').classList.add('grande');
        document.body.classList.add('mini-grande');
        $('mini').removeAttribute('aria-label');
        for (const gesto of ['scrollZoom', 'dragPan', 'doubleClickZoom', 'touchZoomRotate']) { try { mini[gesto].enable(); } catch (e) { /* ignorato */ } }
        try { mini.touchZoomRotate.disableRotation(); } catch (e) { /* ignorato */ }
        mini.resize();
        if (ultimaPos) mini.jumpTo({ center: [ultimaPos.lng, ultimaPos.lat], bearing: 0, zoom: 16 });
        richiediMini();
    }

    function chiudiGrande() {
        if (!miniGrande) return;
        miniGrande = false;
        $('mini').classList.remove('grande');
        document.body.classList.remove('mini-grande');
        $('mini').setAttribute('aria-label', 'Mappa: tocca per ingrandire');
        for (const gesto of GESTI) { try { mini[gesto].disable(); } catch (e) { /* ignorato */ } }
        mini.resize();
        mini.jumpTo({ zoom: 16.5 });
        richiediMini();
    }

    async function vaiDaMappa(lat, lng) {
        const ok = await vaiAlPunto(lat, lng, { subito: true });
        if (ok) chiudiGrande();
    }

    /* ---------------- Comandi: tastiera, tasti sullo schermo, inclinazione ---------------- */
    const ing = { su: false, giu: false, sx: false, dx: false, shift: false, tilt: 0, tiltF: 0 };
    let vel = 0, velObj = 0, timer = null, ultimoT = 0;
    let navFerma = false;            // toccato il pallino: non si cammina più (la vista si può ancora girare)
    let ultimaGirataT = 0;           // quando si è girata la vista l'ultima volta

    function lettura() {
        let f = 0, t = 0;
        if (ing.su && !ing.giu) f = 1; else if (ing.giu && !ing.su) f = -1;
        if (ing.sx && !ing.dx) t = -1; else if (ing.dx && !ing.sx) t = 1;
        t = clamp(t + ing.tilt, -1, 1);
        let v = f * (ing.shift ? 1.8 : 1);
        if (Math.abs(ing.tiltF) > Math.abs(v)) v = ing.tiltF;
        if (navFerma) v = 0;
        return { v: v, t: t };
    }

    function avviaTick() {
        if (timer || !pronto) return;
        ultimoT = performance.now();
        timer = setInterval(tick, 50);
        tick();
    }
    function fermaTick() {
        if (timer) { clearInterval(timer); timer = null; }
        vel = 0; velObj = 0; ultimoT = 0;
    }
    // «Avanti» va verso dove si guarda (come in Street View): se lo sguardo è girato oltre 90° dalla strada, avanti è all'indietro
    let versoViaggio = 1;
    function tick() {
        const L = lettura();
        const ora = performance.now();
        const dt = ultimoT ? clamp((ora - ultimoT) / 1000, 0.02, 0.25) : 0.05;
        // Sinistra e destra girano la vista, liberamente: resta girata finché la si tiene girata
        const giro = Math.abs(L.t) >= 0.12;
        if (giro) { V3.giraSguardo(L.t * 95 * dt, guida.length > 1 ? guida : null); pianoBloccato = false; ultimaGirataT = ora; }
        const fuori = diffFirmata(V3.direzione(), marcia);
        if (versoViaggio > 0 && Math.abs(fuori) > 100) versoViaggio = -1;
        else if (versoViaggio < 0 && Math.abs(fuori) < 80) versoViaggio = 1;
        const v = L.v * versoViaggio;
        // Partenza e frenata dolci: l'andatura segue l'inclinazione in due passi (senza strappi)
        const eraFermo = Math.abs(vel) < VEL_MIN;
        const an = passoAndatura(vel, velObj, v, dt);
        vel = an.vel; velObj = an.velObj;
        if (Math.abs(v) < VEL_MIN && Math.abs(velObj) < VEL_MIN && Math.abs(vel) < VEL_MIN * 0.75) vel = velObj = 0;
        if (vel === 0 && !giro && Math.abs(v) < VEL_MIN) { fermaTick(); return; }
        ultimoT = ora;
        // Quando si parte da fermi la vista aspetta un po' prima di tornare sulla marcia: il tempo di capire se si sta guardando una stradina
        if (eraFermo && Math.abs(vel) >= VEL_MIN) ultimaGirataT = ora;
        // Mentre si cammina la vista torna piano sulla direzione di marcia (la strada, nel verso in cui si guarda), dopo un po' che non
        // la si gira e non prima di aver capito se si sta guardando una stradina. Da fermi resta dove la si è lasciata.
        if (Math.abs(vel) >= VEL_MIN && !giro && !svoltaInCorso && ora - ultimaGirataT > RITORNO_ATTESA_S * 1000) {
            const bers = versoViaggio > 0 ? 0 : 180;          // la strada, nel verso in cui si guarda
            const delta = diffFirmata(bers, fuori) * (1 - Math.exp(-dt / RITORNO_TAU_S));
            if (Math.abs(delta) > 0.001) V3.giraSguardo(delta, guida.length > 1 ? guida : null);
        }
        if (Math.abs(vel) >= VEL_MIN) {
            // Si va verso dove si guarda: se è una stradina più vicina che la dritta, si prende quella
            const viaggio = vel > 0 ? marcia : (marcia + 180) % 360;
            const guardo = V3.direzione();
            const intento = L.v >= 0 ? guardo : (guardo + 180) % 360;
            if (!pianoBloccato && (ultimaSvolta || Math.abs(diffFirmata(intento, viaggio)) > 20)) provaSvolta(viaggio, intento);
            const r = muovi(vel * VELOCITA_BASE * dt);
            if (r && r.fine) { avviso('La strada finisce qui.'); vel *= 0.4; }
        }
    }

    const TASTI = { w: 'su', arrowup: 'su', s: 'giu', arrowdown: 'giu', a: 'sx', arrowleft: 'sx', d: 'dx', arrowright: 'dx' };
    function collegaTastiera() {
        addEventListener('keydown', (e) => {
            if (e.ctrlKey || e.metaKey || e.altKey) return;
            const k = e.key.toLowerCase();
            if (k === 'escape') { chiudiGrande(); return; }
            if (k === 'shift') { ing.shift = true; return; }
            if (miniGrande || !TASTI[k]) return;
            ing[TASTI[k]] = true;
            e.preventDefault();
            avviaTick();
        });
        addEventListener('keyup', (e) => {
            const k = e.key.toLowerCase();
            if (k === 'shift') { ing.shift = false; return; }
            if (TASTI[k]) ing[TASTI[k]] = false;
        });
        addEventListener('blur', () => { ing.su = ing.giu = ing.sx = ing.dx = ing.shift = false; });
    }
    function collegaTasti() {
        const coppie = [['t-su', 'su'], ['t-giu', 'giu'], ['t-sx', 'sx'], ['t-dx', 'dx']];
        for (const [id, nome] of coppie) {
            const b = $(id);
            const su = () => { ing[nome] = false; b.classList.remove('giu'); };
            b.addEventListener('pointerdown', (e) => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (x) { /* ignorato */ } ing[nome] = true; b.classList.add('giu'); avviaTick(); });
            b.addEventListener('pointerup', su);
            b.addEventListener('pointercancel', su);
            b.addEventListener('lostpointercapture', su);
        }
    }

    /* ---- Inclinazione del telefono (come nei giochi di corse) ---- */
    // La posizione di «riposo» è quella in cui si tiene il telefono quando si accende o si tocca «Ricentra»: da lì,
    // avanti = si cammina (più in là si corre), indietro = si torna indietro, ai lati si gira.
    // Non si ricentra mai da solo mentre lo si tiene in mano, nemmeno se è fermissimo: solo se è appoggiato piatto.
    const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const TOCCO = !!(window.matchMedia && matchMedia('(pointer: coarse)').matches);
    let tiltAttivo = false, riceviEventi = false;
    let neutro = null, campioni = [], filtro = null;
    let appoggiato = false;
    let finestra = [];
    let avvisoNeutroFatto = false;
    const CAMPIONI_NEUTRO = 20;

    function testoInd(txt) { $('ind-testo').textContent = navFerma ? 'Fermo: tocca per ripartire' : (txt || ''); }
    // Toccando il pallino la navigazione si ferma (la vista si può ancora girare); un altro tocco la fa ripartire
    function impostaFermo(on) {
        on = !!on;
        if (on === navFerma) return;
        navFerma = on;
        $('indicatore').classList.toggle('ferma', on);
        $('ind-cerchio').setAttribute('aria-pressed', on ? 'true' : 'false');
        testoInd('');
        avviso(on ? 'Navigazione ferma: puoi solo girare la vista.' : 'Si riparte.');
        if (!on) avviaTick();
    }
    function aggiornaIndicatore() {
        $('ind-pallino').style.transform = 'translate(' + (ing.tilt * 30) + 'px,' + (-clamp(ing.tiltF, -1, 1) * 30) + 'px)';
    }
    function aggiornaClassi() {
        const attivo = tiltAttivo && riceviEventi;
        document.body.classList.toggle('con-tilt', attivo);
        document.body.classList.toggle('con-tasti', TOCCO && !attivo);
        $('b-tilt').classList.toggle('acceso', tiltAttivo);
        $('b-tilt').setAttribute('aria-pressed', tiltAttivo ? 'true' : 'false');
    }

    function ricentra() {
        neutro = null; campioni = []; filtro = null;
        ing.tilt = 0; ing.tiltF = 0;
        aggiornaIndicatore();
        if (tiltAttivo) testoInd('Tieni il telefono fermo un attimo…');
    }

    function onMovimento(e) {
        const a = e.accelerationIncludingGravity;
        if (!a || a.x == null || a.y == null || a.z == null) return;
        if (!riceviEventi) { riceviEventi = true; aggiornaClassi(); }
        const ora = performance.now();
        finestra.push({ t: ora, x: a.x, y: a.y, z: a.z });
        while (finestra.length && ora - finestra[0].t > 2000) finestra.shift();
        const k = IOS ? -1 : 1;                       // su iOS i segni sono opposti
        const gx = k * a.x, gy = k * a.y, gz = k * a.z;
        // Telefono appoggiato: piatto (schermo in su o in giù) e del tutto immobile da quasi 2 secondi.
        // Allora non si guida, e quando lo si riprende la posizione di riposo si prende di nuovo.
        const modulo = Math.sqrt(gx * gx + gy * gy + gz * gz) || 9.81;
        const piatto = Math.abs(gz) / modulo > 0.97;
        let fermo = false;
        if (piatto && ora - finestra[0].t > 1800) {
            let r = 0;
            for (const kk of ['x', 'y', 'z']) {
                let mn = Infinity, mx = -Infinity;
                for (const f of finestra) { if (f[kk] < mn) mn = f[kk]; if (f[kk] > mx) mx = f[kk]; }
                r = Math.max(r, mx - mn);
            }
            fermo = r < 0.15;
        }
        if (fermo) {
            if (!appoggiato) { appoggiato = true; ricentra(); testoInd('Telefono appoggiato: sollevalo'); }
            return;
        }
        if (appoggiato && !piatto) { appoggiato = false; testoInd('Tieni il telefono fermo un attimo…'); }
        if (appoggiato) return;
        const ang = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0);
        const o = ((ang % 360) + 360) % 360;
        let sx, sy;                                   // gravità secondo lo schermo: destra e alto
        if (o === 90) { sx = -gy; sy = gx; }
        else if (o === 180) { sx = -gx; sy = -gy; }
        else if (o === 270) { sx = gy; sy = -gx; }
        else { sx = gx; sy = gy; }
        let roll = -Math.asin(clamp(sx / 9.81, -1, 1)) * 180 / Math.PI;     // + = destra
        if (lsGet('leggero_tilt_inv') === '1') roll = -roll;
        const pitch = Math.atan2(gz, sy) * 180 / Math.PI;                    // + = parte alta lontana da chi guarda
        if (!filtro) filtro = { r: roll, p: pitch };
        else { filtro.r += (roll - filtro.r) * 0.3; filtro.p += (pitch - filtro.p) * 0.3; }
        if (neutro === null) {
            // La posizione di riposo si prende solo con il telefono in mano e fermo (non mentre lo si prende o lo si muove)
            if (campioni.length && (Math.abs(filtro.r - campioni[0].r) > 4 || Math.abs(filtro.p - campioni[0].p) > 4)) campioni = [];
            campioni.push({ r: filtro.r, p: filtro.p });
            if (campioni.length >= CAMPIONI_NEUTRO) {
                neutro = { r: campioni.reduce((x, c) => x + c.r, 0) / campioni.length, p: campioni.reduce((x, c) => x + c.p, 0) / campioni.length };
                testoInd('');
                if (!avvisoNeutroFatto) { avvisoNeutroFatto = true; avviso('Pronto: inclina in avanti per camminare.'); }
            }
            return;
        }
        ing.tilt = curvaSterzo(filtro.r - neutro.r);
        ing.tiltF = curvaAvanti(filtro.p - neutro.p);
        aggiornaIndicatore();
        if (ing.tilt || ing.tiltF) avviaTick();
    }

    // Su iPhone i sensori chiedono il permesso, e solo dopo un tocco
    async function chiediPermesso() {
        if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
            try { return (await DeviceMotionEvent.requestPermission()) === 'granted'; } catch (e) { return false; }
        }
        return true;
    }

    async function impostaTilt(on, senzaPermesso) {
        if (on === tiltAttivo) return true;
        if (on) {
            if (!senzaPermesso && !(await chiediPermesso())) { avviso('Il telefono non ha dato il permesso per i sensori.'); return false; }
            ricentra();
            window.addEventListener('devicemotion', onMovimento);
            tiltAttivo = true;
        } else {
            window.removeEventListener('devicemotion', onMovimento);
            tiltAttivo = false;
            if (navFerma) { navFerma = false; $('indicatore').classList.remove('ferma'); $('ind-cerchio').setAttribute('aria-pressed', 'false'); }   // senza pallino non si potrebbe più ripartire
            ing.tilt = 0; ing.tiltF = 0;
            neutro = null; campioni = []; filtro = null; appoggiato = false;
            testoInd('');
            aggiornaIndicatore();
        }
        aggiornaClassi();
        return true;
    }

    /* ---------------- Avvio ---------------- */
    function collegaPulsanti() {
        $('b-tilt').addEventListener('click', async () => {
            // Acceso ma senza dati dai sensori: serve il permesso (un tocco): lo si chiede senza spegnere
            if (tiltAttivo && !riceviEventi && window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
                if (await chiediPermesso()) { window.removeEventListener('devicemotion', onMovimento); window.addEventListener('devicemotion', onMovimento); }
                else avviso('Il telefono non ha dato il permesso per i sensori.');
                return;
            }
            const ok = await impostaTilt(!tiltAttivo);
            if (ok) lsSet('leggero_tilt', tiltAttivo ? '1' : '0');
        });
        $('b-ricentra').addEventListener('click', () => { ricentra(); avviso('Tieni il telefono fermo come lo vuoi tenere.'); });
        $('ind-cerchio').addEventListener('click', (e) => { e.stopPropagation(); impostaFermo(!navFerma); });
        $('ind-cerchio').addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); impostaFermo(!navFerma); } });
        $('b-senso').addEventListener('click', () => {
            if (guida.length > 1) V3.mezzoGiro(guida);
            marcia = (marcia + 180) % 360;
            avviso('Mezzo giro: vai nell\'altro senso.');
        });
        // Il tocco che sceglie un punto sulla mappa grande la richiude prima che arrivi il «click» del browser:
        // quel click non deve riaprirla (si guarda com'era la mappa quando il dito si è appoggiato)
        let eraGrandeAlTocco = false;
        $('mini').addEventListener('pointerdown', () => { eraGrandeAlTocco = miniGrande; }, true);
        $('mini').addEventListener('click', (e) => {
            const era = eraGrandeAlTocco;
            eraGrandeAlTocco = false;
            if (!miniGrande && !era) { e.preventDefault(); apriGrande(); }
        });
        $('mini').addEventListener('keydown', (e) => { if ((e.key === 'Enter' || e.key === ' ') && !miniGrande) { e.preventDefault(); apriGrande(); } });
        $('mini-chiudi').addEventListener('click', (e) => { e.stopPropagation(); chiudiGrande(); });
    }

    async function avvia() {
        const q = new URLSearchParams(location.search);
        const lat = parseFloat(q.get('lat')), lng = parseFloat(q.get('lng')), dir = parseFloat(q.get('dir'));
        const inizio = isFinite(lat) && isFinite(lng) ? { lat: lat, lng: lng } : PARTENZA;
        window.mostraMessaggioFoto('Carico la vista 3D…');
        try {
            await V3.prepara();
        } catch (e) {
            window.nascondiMessaggioFoto();
            avviso('Questo telefono o browser non riesce a fare il 3D (serve WebGL).');
            return;
        }
        creaMini();
        V3.attiva(true);
        pronto = true;
        let ok = false;
        for (let tentativo = 0; tentativo < 3 && !ok; tentativo++) {
            window.mostraMessaggioFoto(tentativo ? 'Riprovo a scaricare le strade…' : 'Carico le strade…');
            ok = await vaiAlPunto(inizio.lat, inizio.lng, { dir: isFinite(dir) ? dir : undefined, subito: true });
            if (!ok && tentativo < 2) await new Promise((r) => setTimeout(r, 6000));
        }
        window.nascondiMessaggioFoto();
    }

    function inizia() {
        collegaTastiera();
        collegaTasti();
        collegaPulsanti();
        aggiornaClassi();
        avvia();
        // Inclinazione: di base accesa (su iPhone parte dal tocco su «Comincia», per il permesso dei sensori)
        if (lsGet('leggero_tilt') !== '0') impostaTilt(true, true);
        // Se i sensori non mandano niente ma il browser li chiede con un permesso, si invita a toccare «Inclina»
        setTimeout(() => {
            if (tiltAttivo && !riceviEventi && window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') avviso('Tocca «Inclina» per far funzionare i sensori del telefono.');
        }, 2500);
    }

    // Solo su iPhone i sensori chiedono il permesso con un tocco: si comincia dal pulsante. Altrove si parte subito.
    const serveTocco = IOS && !!(window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') && lsGet('leggero_tilt') !== '0';
    if (serveTocco) {
        $('avvio').classList.add('si');
        $('avvio-btn').addEventListener('click', async () => {
            $('avvio').classList.remove('si');
            collegaTastiera(); collegaTasti(); collegaPulsanti(); aggiornaClassi();
            avvia();
            const ok = await impostaTilt(true);
            lsSet('leggero_tilt', ok ? '1' : '0');
        });
    } else {
        inizia();
    }

    // Per i test
    window.leggero = {
        stato: () => ({ pos: ultimaPos, marcia: marcia, guida: guida.length, avantiM: guidaAvantiM, senso: V3.senso(), tiltAttivo: tiltAttivo, riceviEventi: riceviEventi, neutro: !!neutro, appoggiato: appoggiato, vel: vel, miniGrande: miniGrande, ferma: navFerma }),
        vaiAlPunto: vaiAlPunto, vaiDaMappa: vaiDaMappa, muovi: muovi, ricentra: ricentra,
        apriGrande: apriGrande, chiudiGrande: chiudiGrande, filo: () => filoDati, mini: () => mini, ing: ing,
        guida: () => guida, impostaTilt: impostaTilt, impostaFermo: impostaFermo, candidatiVia: candidatiVia, provaSvolta: provaSvolta,
        _pure: { curvaSterzo: curvaSterzo, curvaAvanti: curvaAvanti, passoAndatura: passoAndatura, diffFirmata: diffFirmata, viaPiuVicina: viaPiuVicina, trattoAvanti: trattoAvanti }
    };
})();
