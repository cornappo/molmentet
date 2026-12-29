/* Camminare SOLO dentro il grafo di OpenStreetMap.
   La posizione non è una coppia di coordinate: è uno stato { arco, f, verso } (quale arco, a che frazione, in che verso).
   Le coordinate si ricavano da lì, quindi non esiste un modo di trovarsi fuori da un arco. */
(function (radice) {
    'use strict';
    const SO = radice.stradeOSM || require('./strade-osm.js');
    const EPS_M = 0.05;
    const NOMI = { track: 'Sterrata', path: 'Sentiero', footway: 'Pedonale', cycleway: 'Ciclabile', pedestrian: 'Pedonale', bridleway: 'Sentiero', service: 'Strada di servizio', steps: 'Scale', motorway: 'Autostrada', motorway_link: 'Svincolo', trunk_link: 'Svincolo', primary_link: 'Svincolo', secondary_link: 'Svincolo', tertiary_link: 'Svincolo', corridor: 'Passaggio interno' };

    const nodo = (g, id) => g.nodi.get(id);
    function posizione(g, st) {
        const e = g.archi[st.arco], a = nodo(g, e.a), b = nodo(g, e.b);
        return { lat: a.lat + (b.lat - a.lat) * st.f, lng: a.lng + (b.lng - a.lng) * st.f };
    }
    function rottaDi(g, st) {
        const e = g.archi[st.arco], a = nodo(g, e.a), b = nodo(g, e.b);
        return st.verso > 0 ? SO.rotta(a, b) : SO.rotta(b, a);
    }
    // Il nodo su cui si è esattamente (o null se si è a metà di un arco)
    function nodoQui(g, st) {
        const e = g.archi[st.arco];
        if (st.f * e.len <= EPS_M) return e.a;
        if ((1 - st.f) * e.len <= EPS_M) return e.b;
        return null;
    }
    // Stato all'inizio dell'arco 'i', uscendo dal nodo 'id'
    function esciDa(g, i, id) {
        const v = g.archi[i].a === id ? 1 : -1;
        return { arco: i, f: v > 0 ? 0 : 1, verso: v };
    }
    const archiDi = (g, id) => nodo(g, id).archi.filter((i) => g.archi[i].a !== g.archi[i].b && g.archi[i].len > 0);
    const eIncrocio = (g, id) => archiDi(g, id).length > 2;

    // Direzione di una strada guardando un po' avanti (12 m), senza passare gli incroci
    function direzione(g, st, metri) {
        const r = avanza(g, st, metri || 12, { fermaIncroci: true });
        const p = posizione(g, st), q = posizione(g, r.st);
        return SO.distM(p, q) > 0.5 ? SO.rotta(p, q) : rottaDi(g, st);
    }
    function nome(g, arco) {
        const v = g.vie[g.archi[arco].w];
        return v.nome || NOMI[v.tipo] || 'Strada senza nome';
    }
    // Tutte le strade che si possono prendere da qui: a metà arco due (avanti e indietro), su un nodo una per ogni arco collegato
    function uscite(g, st) {
        const id = nodoQui(g, st);
        const stati = id == null
            ? [{ arco: st.arco, f: st.f, verso: 1 }, { arco: st.arco, f: st.f, verso: -1 }]
            : archiDi(g, id).map((i) => esciDa(g, i, id));
        return stati.map((s) => ({ st: s, dir: direzione(g, s), nome: nome(g, s.arco) }));
    }
    // Quale arco continua dopo il nodo 'id' arrivando dall'arco 'da'. Null = non c'è un «dritto»: si sceglie con le frecce.
    function prosegue(g, id, da, rotta) {
        const altri = archiDi(g, id).filter((i) => i !== da);
        if (!altri.length) return null;
        if (altri.length === 1) return altri[0];
        let meglio = null, min = 60;
        for (const i of altri) {
            const giro = SO.diffAng(rottaDi(g, esciDa(g, i, id)), rotta) + (SO.eStrada(g, da) && !SO.eStrada(g, i) ? 35 : 0);
            if (giro < min) { min = giro; meglio = i; }
        }
        return meglio;
    }
    // Avanza di 'metri' sugli archi. Ritorna { st, fatti, stop }: stop = null | 'incrocio' | 'fine' | 'bordo'.
    // opz.fermaIncroci: ci si ferma esattamente sul primo incrocio. opz.oltreBordo(nodo): true se lì le strade non sono ancora scaricate.
    function avanza(g, st0, metri, opz) {
        opz = opz || {};
        let st = { arco: st0.arco, f: st0.f, verso: st0.verso }, resto = metri, guardia = 0, svoltato = false;
        while (resto > 1e-6 && guardia++ < 5000) {
            if (opz.archi) opz.archi.add(st.arco);
            const e = g.archi[st.arco];
            const manca = st.verso > 0 ? (1 - st.f) * e.len : st.f * e.len;
            if (resto < manca) { st.f = Math.max(0, Math.min(1, st.f + st.verso * resto / e.len)); resto = 0; break; }
            resto -= manca;
            st.f = st.verso > 0 ? 1 : 0;
            const id = st.verso > 0 ? e.b : e.a;
            if (opz.punti) opz.punti.push({ lat: nodo(g, id).lat, lng: nodo(g, id).lng });
            if (opz.oltreBordo && opz.oltreBordo(nodo(g, id))) return { st: st, fatti: metri - resto, stop: 'bordo' };
            const n = archiDi(g, id).length;
            if (n < 2) return { st: st, fatti: metri - resto, stop: 'fine' };
            if (n > 2 && opz.fermaIncroci) return { st: st, fatti: metri - resto, stop: 'incrocio' };
            let i;
            if (opz.svolta && !svoltato && opz.svolta.nodo === id && opz.svolta.arco !== st.arco) { i = opz.svolta.arco; svoltato = true; }
            else i = prosegue(g, id, st.arco, rottaDi(g, st));
            if (i == null) return { st: st, fatti: metri - resto, stop: 'incrocio', svoltato: svoltato };
            st = esciDa(g, i, id);
        }
        return { st: st, fatti: metri - resto, stop: null, svoltato: svoltato };
    }
    // Gli incroci che si incontrano nei prossimi 'metri' tirando dritto: [{ nodo, dist, rotta, da, dritto, altri: [archi] }]
    function incroci(g, st0, metri, oltreBordo) {
        const fuori = [];
        let st = st0, dist = 0, guardia = 0;
        while (dist < metri && guardia++ < 100) {
            const r = avanza(g, st, metri - dist, { fermaIncroci: true, oltreBordo: oltreBordo });
            dist += r.fatti;
            if (r.stop !== 'incrocio') break;
            const id = r.st.verso > 0 ? g.archi[r.st.arco].b : g.archi[r.st.arco].a;
            const h = rottaDi(g, r.st), dritto = prosegue(g, id, r.st.arco, h);
            fuori.push({ nodo: id, dist: dist, rotta: h, da: r.st.arco, dritto: dritto, altri: archiDi(g, id).filter((i) => i !== r.st.arco && i !== dritto) });
            if (dritto == null) break;
            st = esciDa(g, dritto, id);
        }
        return fuori;
    }
    // La prossima svolta da un lato (1 = destra, -1 = sinistra) tra quegli incroci: { nodo, arco } o null.
    // Da una strada si preferisce un'altra strada, se è vicina, all'attraversamento pedonale che la precede.
    function svoltaDa(g, lista, lato) {
        let ripiego = null;
        for (const x of lista) {
            const c = x.altri.map((i) => ({ i: i, a: lato * ((((direzione(g, esciDa(g, i, x.nodo)) - x.rotta) % 360) + 540) % 360 - 180) }))
                .filter((k) => k.a > 15 && k.a < 170).sort((p, q) => Math.abs(p.a - 80) - Math.abs(q.a - 80));
            if (!c.length) continue;
            const buona = SO.eStrada(g, x.da) ? c.find((k) => SO.eStrada(g, k.i)) : c[0];
            if (buona) return { nodo: x.nodo, arco: buona.i };
            if (!ripiego) ripiego = { nodo: x.nodo, arco: c[0].i };
        }
        return ripiego;
    }
    // La strada accanto, da un lato (1 = destra, -1 = sinistra) di chi guarda verso 'dir': quella su cui si può saltare.
    // Sempre quella subito accanto, di qualunque tipo: se ce ne sono tre in fila, un salto alla volta si passano tutte.
    // Dev'essere di fianco (non davanti), entro 80 m, non la prosecuzione della propria, e andare più o meno nello stesso senso.
    // Ritorna lo stato già su quell'arco, rivolto come prima, o null.
    function vicina(g, st, dir, lato) {
        const p = posizione(g, st), K = Math.PI / 180, ky = 6371000 * K, kx = ky * Math.cos(p.lat * K);
        const fx = Math.sin(dir * K), fy = Math.cos(dir * K), mia = new Set();
        avanza(g, st, 40, { archi: mia });
        avanza(g, { arco: st.arco, f: st.f, verso: -st.verso }, 40, { archi: mia });
        let meglio = null, min = Infinity;
        for (let i = 0; i < g.archi.length; i++) {
            const e = g.archi[i];
            if (mia.has(i) || e.len < 1) continue;
            const a = nodo(g, e.a), b = nodo(g, e.b);
            const ax = (a.lng - p.lng) * kx, ay = (a.lat - p.lat) * ky, dx = (b.lng - a.lng) * kx, dy = (b.lat - a.lat) * ky;
            const f = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / (dx * dx + dy * dy)));
            const x = ax + dx * f, y = ay + dy * f;
            const fianco = lato * (x * fy - y * fx), avanti = x * fx + y * fy;
            if (fianco < 1.5 || fianco > 80 || Math.abs(avanti) > fianco * 0.5 + 2) continue;
            const cos = (dx * fx + dy * fy) / Math.hypot(dx, dy);
            if (Math.abs(cos) < 0.7) continue;                               // di traverso: non è una strada accanto
            const voto = fianco + Math.abs(avanti) * 0.3;
            if (voto < min) { min = voto; meglio = { arco: i, f: f, verso: cos > 0 ? 1 : -1 }; }
        }
        return meglio;
    }
    // La linea da percorrere per 'metri' (per disegnarla)
    function tratto(g, st, metri, svolta) {
        const punti = [posizione(g, st)];
        const r = avanza(g, st, metri, { punti: punti, svolta: svolta });
        punti.push(posizione(g, r.st));
        return punti;
    }
    // Un punto qualsiasi (tocco sulla mappa) -> stato sull'arco più vicino, entro maxM. A meno di 3 m da un incrocio si va sull'incrocio.
    function aggancia(g, lat, lng, maxM) {
        const s = SO.aggancia(g, lat, lng, maxM, { preferisciStrada: true });
        if (!s) return null;
        const e = g.archi[s.arco], st = { arco: s.arco, f: s.f, verso: 1 };
        if (s.f * e.len < 3 && eIncrocio(g, e.a)) st.f = 0;
        else if ((1 - s.f) * e.len < 3 && eIncrocio(g, e.b)) st.f = 1;
        return st;
    }
    // Lo stesso stato in un grafo scaricato dopo: stesso arco (stessa via, stessi nodi). Null se lì non c'è.
    function trasferisci(g, st, h) {
        if (g === h) return st;
        const e = g.archi[st.arco], w = g.vie[e.w].id, n = h.nodi.get(e.a);
        if (!n) return null;
        for (const i of n.archi) {
            const x = h.archi[i];
            if (h.vie[x.w].id !== w) continue;
            if (x.a === e.a && x.b === e.b) return { arco: i, f: st.f, verso: st.verso };
            if (x.a === e.b && x.b === e.a) return { arco: i, f: 1 - st.f, verso: -st.verso };
        }
        return null;
    }
    const API = { posizione, rottaDi, nodoQui, uscite, avanza, aggancia, trasferisci, direzione, nome, eIncrocio, esciDa, incroci, svoltaDa, tratto, vicina };
    radice.grafoOSM = API;
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
