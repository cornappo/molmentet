/* ============================================================================
   STRADE DI OPENSTREETMAP: da dove si può andare, indipendentemente dalle foto
   - Scarica le strade attorno a un punto (Overpass, gratis) e le tiene in memoria.
   - Costruisce un grafo (incroci e tratti) e dice, da un punto, le direzioni possibili:
     avanti e indietro lungo la strada e, ai veri incroci, le svolte.
   - Cammina lungo la strada di un tot di metri (scegliendo di proseguire dritto agli incroci).
   Le foto (Mapillary) o il 3D stanno «sotto»: questo modulo non sa nulla di foto.
   Funzioni pure, provate nei test. Disattivabile con window.STRADE_OSM = false.
   ============================================================================ */
(function (radice) {
    'use strict';

    const RAD = Math.PI / 180;
    const R_TERRA = 6371000;

    /* ---------------- Geometria ---------------- */
    function distM(a, b) {
        const dl = (b.lat - a.lat) * RAD;
        const dg = (b.lng - a.lng) * RAD * Math.cos((a.lat + b.lat) / 2 * RAD);
        return Math.sqrt(dl * dl + dg * dg) * R_TERRA;
    }

    function rotta(a, b) {
        const y = Math.sin((b.lng - a.lng) * RAD) * Math.cos(b.lat * RAD);
        const x = Math.cos(a.lat * RAD) * Math.sin(b.lat * RAD) - Math.sin(a.lat * RAD) * Math.cos(b.lat * RAD) * Math.cos((b.lng - a.lng) * RAD);
        return (Math.atan2(y, x) / RAD + 360) % 360;
    }

    function diffAng(a, b) {
        return Math.abs(((a - b + 540) % 360) - 180);
    }

    function lungo(a, b, f) {
        return { lat: a.lat + (b.lat - a.lat) * f, lng: a.lng + (b.lng - a.lng) * f };
    }

    /* ---------------- Dal risultato di Overpass al grafo ---------------- */
    // I «footway» senza nome (passaggi tra i palazzi, linee che attraversano le piazze, vialetti): in centro sono centinaia,
    // si incrociano in tutte le direzioni e fanno fare zig-zag e dietrofront. Si ignorano; dove non resta nessuna strada
    // l'app usa le foto, come sempre. Restano strade con nome, piste ciclabili, sentieri (path) e sterrate (track).
    function daIgnorare(tags) {
        return !!tags && tags.highway === 'footway' && !tags.name;
    }

    // Strada «vera» (per le auto) oppure altro (ciclabili, sentieri, sterrate, vie pedonali). Se si è su una strada si tende a
    // restare sulla strada: lo decide questo modulo solo se chi lo usa lo accende con preferisciStrade(true).
    const NON_STRADA = { pedestrian: 1, track: 1, path: 1, footway: 1, cycleway: 1, bridleway: 1 };
    const MARGINE_STRADA_M = 10;      // una strada entro questa distanza in più del sentiero più vicino vince sul sentiero (aggancio)
    const PENALITA_NON_STRADA = 35;   // gradi: dalla strada, un sentiero dritto batte la strada solo se questa gira di più
    let PREFERISCI_STRADE = false;
    function preferisciStrade(on) { PREFERISCI_STRADE = !!on; }
    function eStrada(g, arco) {
        const v = g.vie[g.archi[arco].w];
        return !(v && NON_STRADA[v.tipo]);
    }

    // json: { elements: [ { type: 'way', id, nodes: [...], geometry: [{lat, lon}], tags } ] }
    function costruisciGrafo(json) {
        const nodi = new Map();       // id -> { id, lat, lng, archi: [indice] }
        const archi = [];             // { a, b, w, len }
        const vie = [];               // { id, nome, tipo }
        const elementi = (json && json.elements) || [];
        for (const el of elementi) {
            if (el.type !== 'way' || !el.geometry || el.geometry.length < 2) continue;
            if (daIgnorare(el.tags)) continue;
            const idNodi = el.nodes && el.nodes.length === el.geometry.length ? el.nodes : null;
            const w = vie.length;
            vie.push({ id: el.id, nome: (el.tags && el.tags.name) || '', tipo: (el.tags && el.tags.highway) || '' });
            let prec = null;
            for (let i = 0; i < el.geometry.length; i++) {
                const g = el.geometry[i];
                if (!g || typeof g.lat !== 'number') { prec = null; continue; }
                const chiave = idNodi ? idNodi[i] : 'c' + g.lat.toFixed(7) + ',' + g.lon.toFixed(7);
                let n = nodi.get(chiave);
                if (!n) { n = { id: chiave, lat: g.lat, lng: g.lon, archi: [] }; nodi.set(chiave, n); }
                if (prec && prec !== n) {
                    const idx = archi.length;
                    archi.push({ a: prec.id, b: n.id, w: w, len: distM(prec, n) });
                    prec.archi.push(idx);
                    n.archi.push(idx);
                }
                prec = n;
            }
        }
        return { nodi: nodi, archi: archi, vie: vie };
    }

    function nodoDi(g, id) { return g.nodi.get(id); }

    function puntoSuArco(g, st) {
        const e = g.archi[st.arco];
        return lungo(nodoDi(g, e.a), nodoDi(g, e.b), st.f);
    }

    // Direzione di marcia (gradi) su un arco nel verso dato
    function rottaArco(g, arco, verso) {
        const e = g.archi[arco];
        const a = nodoDi(g, e.a), b = nodoDi(g, e.b);
        return verso > 0 ? rotta(a, b) : rotta(b, a);
    }

    /* ---------------- Dove sono sulle strade ---------------- */
    // Punto delle strade più vicino a (lat, lng), entro maxM metri. Ritorna { arco, f, lat, lng, d } oppure null.
    // Con opz.preferisciStrada, se il punto più vicino è un sentiero/ciclabile ma una strada vera è lì accanto (entro
    // MARGINE_STRADA_M metri in più), si aggancia alla strada: chi parte da una strada resta sulla strada. Se il punto è a meno di
    // 2 m dal sentiero (un tocco proprio sulla ciclabile) si resta sul sentiero.
    function aggancia(g, lat, lng, maxM, opz) {
        if (!g || !g.archi.length) return null;
        maxM = maxM || 40;
        const sceltaStrada = !!(opz && opz.preferisciStrada);
        const kx = Math.cos(lat * RAD) * R_TERRA * RAD, ky = R_TERRA * RAD;
        let migliore = null, strada = null;
        for (let i = 0; i < g.archi.length; i++) {
            const e = g.archi[i];
            const a = nodoDi(g, e.a), b = nodoDi(g, e.b);
            const ax = (a.lng - lng) * kx, ay = (a.lat - lat) * ky;
            const bx = (b.lng - lng) * kx, by = (b.lat - lat) * ky;
            const dx = bx - ax, dy = by - ay;
            const l2 = dx * dx + dy * dy;
            let f = l2 > 0 ? -(ax * dx + ay * dy) / l2 : 0;
            f = Math.max(0, Math.min(1, f));
            const px = ax + dx * f, py = ay + dy * f;
            const d = Math.sqrt(px * px + py * py);
            if (!migliore || d < migliore.d) migliore = { arco: i, f: f, d: d };
            if (sceltaStrada && (!strada || d < strada.d) && eStrada(g, i)) strada = { arco: i, f: f, d: d };
        }
        if (migliore && strada && strada.arco !== migliore.arco && !eStrada(g, migliore.arco) && migliore.d > 2 && strada.d <= migliore.d + MARGINE_STRADA_M) migliore = strada;   // a meno di 2 m si è proprio sul sentiero
        if (!migliore || migliore.d > maxM) return null;
        const p = puntoSuArco(g, migliore);
        migliore.lat = p.lat;
        migliore.lng = p.lng;
        return migliore;
    }

    /* ---------------- Camminare lungo la strada ---------------- */
    // Stato: { arco, f, verso } (verso +1: verso il nodo b dell'arco; -1: verso il nodo a).
    // Cammina di 'metri'; agli incroci prosegue dritto (o prende la svolta indicata in opz.svolta = { nodo, arco }).
    // Ritorna { lat, lng, st, fine, marcia, punti } (punti: vertici attraversati, per disegnare o campionare il tratto).
    function cammina(g, st0, metri, opz) {
        opz = opz || {};
        let arco = st0.arco, f = st0.f, verso = st0.verso;
        let resto = metri;
        let usata = false;
        const punti = [puntoSuArco(g, { arco: arco, f: f })];
        let marcia = rottaArco(g, arco, verso);
        let fine = false;
        let guardia = 0;
        while (resto > 0 && guardia++ < 400) {
            const e = g.archi[arco];
            const fineArco = verso > 0 ? (1 - f) * e.len : f * e.len;
            if (resto <= fineArco) {
                f += verso * resto / (e.len || 1);
                resto = 0;
                break;
            }
            resto -= fineArco;
            f = verso > 0 ? 1 : 0;
            const idNodo = verso > 0 ? e.b : e.a;
            const N = nodoDi(g, idNodo);
            punti.push({ lat: N.lat, lng: N.lng });
            // quale strada prosegue?
            let scelto = null;
            if (opz.svolta && !usata && opz.svolta.nodo === idNodo) {
                scelto = opz.svolta.arco;
                usata = true;
            } else {
                let minGiro = Infinity;
                const suStrada = PREFERISCI_STRADE && eStrada(g, arco);
                for (const c of N.archi) {
                    if (c === arco) continue;
                    const vc = g.archi[c].a === idNodo ? 1 : -1;
                    // su una strada, un sentiero/ciclabile conta come se girasse di più: la strada che continua (anche se piega) vince
                    const giro = diffAng(rottaArco(g, c, vc), marcia) + (suStrada && !eStrada(g, c) ? PENALITA_NON_STRADA : 0);
                    if (giro < minGiro) { minGiro = giro; scelto = c; }
                }
            }
            if (scelto == null) { fine = true; break; }
            arco = scelto;
            verso = g.archi[arco].a === idNodo ? 1 : -1;
            f = verso > 0 ? 0 : 1;
            marcia = rottaArco(g, arco, verso);
        }
        const p = puntoSuArco(g, { arco: arco, f: f });
        punti.push(p);
        return { lat: p.lat, lng: p.lng, st: { arco: arco, f: f, verso: verso }, fine: fine || (resto > 0), marcia: marcia, punti: punti };
    }

    /* ---------------- Dove si può andare da qui ---------------- */
    const RAGGIO_INCROCIO_M = 18;     // entro questa distanza da un incrocio compare la freccia della svolta
    const PASSO_DIREZIONE_M = 12;     // quanto avanti si guarda per capire la direzione di una strada
    const SEPARAZIONE_GRADI = 30;     // due frecce più vicine di così sono la stessa

    // Distanza (lungo l'arco) fino al nodo in fondo, nel verso dato
    function distAlNodo(g, st) {
        const e = g.archi[st.arco];
        return st.verso > 0 ? (1 - st.f) * e.len : st.f * e.len;
    }

    // Da un punto agganciato (snap = { arco, f, lat, lng }) le direzioni possibili.
    // Ritorna [{ dir, tipo: 'lungo' | 'svolta', st, svolta?, dist, via? }], poche e ben distanziate.
    function direzioni(g, snap, opz) {
        opz = opz || {};
        const max = opz.max || 5;
        const qui = { lat: snap.lat, lng: snap.lng };
        const lista = [];
        for (const verso of [1, -1]) {
            const st = { arco: snap.arco, f: snap.f, verso: verso };
            // lungo la strada: dove si arriva camminando
            const r = cammina(g, st, PASSO_DIREZIONE_M);
            const mosso = distM(qui, r);
            if (mosso >= 3) lista.push({ dir: rotta(qui, r), tipo: 'lungo', st: st, dist: 0, p: 0 });
            // svolte: incrocio vicino davanti
            const dN = distAlNodo(g, st);
            if (dN <= RAGGIO_INCROCIO_M) {
                const e = g.archi[snap.arco];
                const idNodo = verso > 0 ? e.b : e.a;
                const N = nodoDi(g, idNodo);
                const dritto = cammina(g, st, dN + 1).st.arco;
                for (const c of N.archi) {
                    if (c === snap.arco || c === dritto) continue;
                    const vc = g.archi[c].a === idNodo ? 1 : -1;
                    const rr = cammina(g, { arco: c, f: vc > 0 ? 0 : 1, verso: vc }, PASSO_DIREZIONE_M);
                    if (distM(N, rr) < 3) continue;      // strada che finisce lì
                    lista.push({ dir: rotta(N, rr), tipo: 'svolta', st: st, svolta: { nodo: idNodo, arco: c }, dist: dN, p: 1 + dN / 10 });
                }
            }
        }
        // si tengono le migliori, a distanza di almeno SEPARAZIONE_GRADI
        lista.sort((x, y) => x.p - y.p);
        const scelte = [];
        for (const c of lista) {
            if (scelte.every((s) => diffAng(s.dir, c.dir) >= SEPARAZIONE_GRADI)) scelte.push(c);
            if (scelte.length >= max) break;
        }
        return scelte;
    }

    // La direzione possibile più vicina a 'dir' (gradi), entro maxGradi. Ritorna l'elemento di direzioni() o null.
    function scegliDirezione(lista, dir, maxGradi) {
        let migliore = null, scarto = Infinity;
        for (const d of lista) {
            const s = diffAng(d.dir, dir);
            if (s < scarto) { scarto = s; migliore = d; }
        }
        return migliore && scarto <= (maxGradi == null ? 100 : maxGradi) ? migliore : null;
    }

    // Le svolte che si incontrano andando dritti per 'metri' metri nel verso dato (verso +1/-1 dell'arco di snap), anche
    // oltre i nodi intermedi: direzioni() guarda solo il nodo in fondo all'arco in cui si è, qui si guarda tutta la strada davanti.
    // Ritorna [{ dir, tipo: 'svolta', st, svolta: { nodo, arco }, dist }]: st è sempre il punto di partenza (come in direzioni()),
    // quindi si può dare a passo() e tratto(); dist = metri da qui all'incrocio.
    function svolteAvanti(g, snap, verso, metri) {
        const fuori = [];
        if (!g || !snap) return fuori;
        const st0 = { arco: snap.arco, f: snap.f, verso: verso };
        let st = st0, percorsa = 0, guardia = 0;
        while (guardia++ < 60) {
            const dN = distAlNodo(g, st);
            if (percorsa + dN > metri) break;
            const e = g.archi[st.arco];
            const idNodo = st.verso > 0 ? e.b : e.a;
            const N = nodoDi(g, idNodo);
            const oltre = cammina(g, st, dN + 0.05);          // si passa il nodo andando dritti
            const dritto = oltre.st.arco;
            if (dritto !== st.arco) {
                for (const c of N.archi) {
                    if (c === st.arco || c === dritto) continue;
                    const vc = g.archi[c].a === idNodo ? 1 : -1;
                    const rr = cammina(g, { arco: c, f: vc > 0 ? 0 : 1, verso: vc }, PASSO_DIREZIONE_M);
                    if (distM(N, rr) < 3) continue;      // strada che finisce lì
                    fuori.push({ dir: rotta(N, rr), tipo: 'svolta', st: st0, svolta: { nodo: idNodo, arco: c }, dist: percorsa + dN });
                }
            }
            if (oltre.fine || dritto === st.arco) break;
            percorsa += dN;
            st = { arco: dritto, f: oltre.st.verso > 0 ? 0 : 1, verso: oltre.st.verso };
        }
        return fuori;
    }

    // Un passo di 'metri' nella direzione data. Ritorna { lat, lng, marcia, st, fine } oppure null.
    function passo(g, d, metri) {
        const r = cammina(g, d.st, metri, d.svolta ? { svolta: d.svolta } : null);
        return { lat: r.lat, lng: r.lng, marcia: r.marcia, st: r.st, fine: r.fine, punti: r.punti };
    }

    /* ---------------- Un tratto di strada, per camminarci sopra (3D, Play) ---------------- */
    // Punti ogni 'passoM' metri lungo i vertici dati
    function campiona(punti, passoM) {
        if (!punti.length) return [];
        const fuori = [{ lat: punti[0].lat, lng: punti[0].lng }];
        for (let i = 1; i < punti.length; i++) {
            const a = punti[i - 1], b = punti[i];
            const d = distM(a, b);
            const n = Math.max(1, Math.ceil(d / passoM));
            for (let k = 1; k <= n; k++) fuori.push(lungo(a, b, k / n));
        }
        return fuori;
    }

    // Il tratto di strada attorno a un punto: 'dietro' metri indietro e 'avanti' metri avanti nella direzione scelta.
    // Ritorna { punti: [{lat,lng}], i: indice del punto di partenza }.
    function tratto(g, d, avanti, dietro, passoM) {
        passoM = passoM || 8;
        const davanti = cammina(g, d.st, avanti, d.svolta ? { svolta: d.svolta } : null);
        const indietro = cammina(g, { arco: d.st.arco, f: d.st.f, verso: -d.st.verso }, dietro);
        const ptsDietro = indietro.punti.slice().reverse();
        const tutti = ptsDietro.concat(davanti.punti.slice(1));
        // partenza = ultimo punto di ptsDietro (coincide con d.st)
        const campionati = campiona(tutti, passoM);
        const partenza = puntoSuArco(g, d.st);
        let i = 0, min = Infinity;
        for (let k = 0; k < campionati.length; k++) {
            const dd = distM(partenza, campionati[k]);
            if (dd < min) { min = dd; i = k; }
        }
        return { punti: campionati, i: i };
    }

    /* ---------------- Le strade attorno, da disegnare (il «filo verde») ---------------- */
    // Le strade entro raggioM metri da (lat, lng), come linee [[{lat,lng}, ...], ...]. I tratti di una stessa via,
    // uno dopo l'altro, restano in una sola linea.
    function lineeIntorno(g, lat, lng, raggioM) {
        const fuori = [];
        if (!g || !g.archi.length) return fuori;
        const kx = Math.cos(lat * RAD) * R_TERRA * RAD, ky = R_TERRA * RAD;
        let corrente = null, ultimo = -2;
        for (let i = 0; i < g.archi.length; i++) {
            const e = g.archi[i];
            const a = nodoDi(g, e.a), b = nodoDi(g, e.b);
            const ax = (a.lng - lng) * kx, ay = (a.lat - lat) * ky;
            const dx = (b.lng - a.lng) * kx, dy = (b.lat - a.lat) * ky;
            const l2 = dx * dx + dy * dy;
            let f = l2 > 0 ? -(ax * dx + ay * dy) / l2 : 0;
            f = Math.max(0, Math.min(1, f));
            const px = ax + dx * f, py = ay + dy * f;
            if (Math.sqrt(px * px + py * py) > raggioM) continue;
            const prima = ultimo === i - 1 ? g.archi[i - 1] : null;
            if (corrente && prima && prima.w === e.w && prima.b === e.a) {
                corrente.push({ lat: b.lat, lng: b.lng });
            } else {
                corrente = [{ lat: a.lat, lng: a.lng }, { lat: b.lat, lng: b.lng }];
                fuori.push(corrente);
            }
            ultimo = i;
        }
        return fuori;
    }

    /* ---------------- Scaricare le strade (Overpass) ---------------- */
    const SERVER = [
        'https://overpass-api.de/api/interpreter',
        'https://overpass.private.coffee/api/interpreter',
        'https://overpass.kumi.systems/api/interpreter'
    ];
    const TIPI = 'motorway|trunk|primary|secondary|tertiary|unclassified|residential|living_street|service|pedestrian|track|path|footway|cycleway|bridleway|road|motorway_link|trunk_link|primary_link|secondary_link|tertiary_link';
    const RAGGIO_SCARICO_M = 300;
    const RINNOVO_M = 130;            // si riscarica quando ci si allontana tanto dal centro dell'ultimo scarico

    function domanda(lat, lng, raggio) {
        return '[out:json][timeout:12];way(around:' + raggio + ',' + lat.toFixed(6) + ',' + lng.toFixed(6) + ')'
            + '["highway"~"^(' + TIPI + ')$"]'
            + '["footway"!~"^(sidewalk|crossing)$"]'
            + '["service"!~"^(driveway|parking_aisle|drive-through|emergency_access)$"]'
            + '["access"!~"^(no|private)$"]'
            + '["area"!="yes"];out geom;';
    }

    const cache = [];                 // [{ lat, lng, raggio, grafo }]
    let inCorso = null;               // { lat, lng, promessa }
    let fallite = 0;                  // scarichi falliti di fila: si smette di insistere per un po'
    let nonRiprovareFinoA = 0;

    function cacheCheCopre(lat, lng) {
        for (const c of cache) {
            if (distM(c, { lat: lat, lng: lng }) <= c.raggio - RINNOVO_M) return c;
        }
        return null;
    }

    async function scarica(lat, lng, opz) {
        opz = opz || {};
        const chiedi = opz.fetch || (typeof fetch === 'function' ? fetch.bind(radice) : null);
        if (!chiedi) throw new Error('niente fetch');
        const q = domanda(lat, lng, RAGGIO_SCARICO_M);
        let ultimo = null;
        for (const url of (opz.server || SERVER)) {
            const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
            const t = setTimeout(() => { if (ctrl) ctrl.abort(); }, opz.timeoutMs || 9000);
            try {
                const r = await chiedi(url + '?data=' + encodeURIComponent(q), ctrl ? { signal: ctrl.signal } : undefined);
                if (!r.ok) throw new Error('Overpass ' + r.status);
                const json = await r.json();
                if (!json || !Array.isArray(json.elements)) throw new Error('risposta strana');
                return json;
            } catch (e) {
                ultimo = e;
            } finally {
                clearTimeout(t);
            }
        }
        throw ultimo || new Error('Overpass non risponde');
    }

    // Il grafo delle strade attorno a (lat, lng): dalla memoria se c'è, altrimenti si scarica.
    // Ritorna il grafo o null (non disponibile: l'app deve cavarsela senza).
    async function carica(lat, lng, opz) {
        if (radice.STRADE_OSM === false) return null;
        const c = cacheCheCopre(lat, lng);
        if (c) return c.grafo;
        if (Date.now() < nonRiprovareFinoA) return null;
        if (inCorso && distM(inCorso, { lat: lat, lng: lng }) < RAGGIO_SCARICO_M - RINNOVO_M) {
            try { return await inCorso.promessa; } catch (e) { return null; }
        }
        const mio = { lat: lat, lng: lng };
        mio.promessa = (async () => {
            const json = await scarica(lat, lng, opz);
            const grafo = costruisciGrafo(json);
            cache.unshift({ lat: lat, lng: lng, raggio: RAGGIO_SCARICO_M, grafo: grafo });
            if (cache.length > 6) cache.pop();
            fallite = 0;
            return grafo;
        })();
        inCorso = mio;
        try {
            return await mio.promessa;
        } catch (e) {
            fallite++;
            nonRiprovareFinoA = Date.now() + Math.min(60000, 5000 * fallite);
            return null;
        } finally {
            if (inCorso === mio) inCorso = null;
        }
    }

    function svuotaMemoria() { cache.length = 0; inCorso = null; fallite = 0; nonRiprovareFinoA = 0; }

    const API = {
        distM: distM, rotta: rotta, diffAng: diffAng,
        costruisciGrafo: costruisciGrafo, aggancia: aggancia, cammina: cammina, direzioni: direzioni,
        scegliDirezione: scegliDirezione, passo: passo, tratto: tratto, campiona: campiona,
        domanda: domanda, carica: carica, svuotaMemoria: svuotaMemoria,
        RAGGIO_INCROCIO_M: RAGGIO_INCROCIO_M, PASSO_DIREZIONE_M: PASSO_DIREZIONE_M
    };
    API.lineeIntorno = lineeIntorno;
    API.svolteAvanti = svolteAvanti;
    API.preferisciStrade = preferisciStrade;
    API.eStrada = eStrada;
    radice.stradeOSM = API;
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
