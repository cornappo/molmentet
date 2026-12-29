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
        let st = { arco: st0.arco, f: st0.f, verso: st0.verso }, resto = metri, guardia = 0;
        while (resto > 1e-6 && guardia++ < 5000) {
            const e = g.archi[st.arco];
            const manca = st.verso > 0 ? (1 - st.f) * e.len : st.f * e.len;
            if (resto < manca) { st.f = Math.max(0, Math.min(1, st.f + st.verso * resto / e.len)); resto = 0; break; }
            resto -= manca;
            st.f = st.verso > 0 ? 1 : 0;
            const id = st.verso > 0 ? e.b : e.a;
            if (opz.oltreBordo && opz.oltreBordo(nodo(g, id))) return { st: st, fatti: metri - resto, stop: 'bordo' };
            const n = archiDi(g, id).length;
            if (n < 2) return { st: st, fatti: metri - resto, stop: 'fine' };
            if (n > 2 && opz.fermaIncroci) return { st: st, fatti: metri - resto, stop: 'incrocio' };
            const i = prosegue(g, id, st.arco, rottaDi(g, st));
            if (i == null) return { st: st, fatti: metri - resto, stop: 'incrocio' };
            st = esciDa(g, i, id);
        }
        return { st: st, fatti: metri - resto, stop: null };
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
    const API = { posizione, rottaDi, nodoQui, uscite, avanza, aggancia, trasferisci, direzione, nome, eIncrocio };
    radice.grafoOSM = API;
    if (typeof module !== 'undefined' && module.exports) module.exports = API;
})(typeof window !== 'undefined' ? window : globalThis);
