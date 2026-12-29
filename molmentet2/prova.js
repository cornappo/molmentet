// Cammina a caso su reti di strade a caso e fallisce se la posizione si stacca da un arco o salta tra archi non collegati.
const SO = require('./strade-osm.js'); globalThis.stradeOSM = SO;
const G = require('./grafo.js');
let seme = 7; const caso = () => (seme = (seme * 1103515245 + 12345) % 2147483648) / 2147483648;
const ll = (x, y) => ({ lat: 46 + y / 111195, lon: 13.2 + x / (111195 * Math.cos(46 * Math.PI / 180)) });
function rete() {
    const nodi = Array.from({ length: 60 }, () => [caso() * 500 - 250, caso() * 500 - 250]), el = [];
    for (let w = 0; w < 45; w++) {
        const ids = [Math.floor(caso() * 60)];
        for (let k = 0; k < 1 + caso() * 4; k++) { const n = Math.floor(caso() * 60); if (n !== ids[ids.length - 1]) ids.push(n); }
        if (ids.length > 1) el.push({ type: 'way', id: w + 1, nodes: ids, geometry: ids.map((i) => ll(...nodi[i])), tags: { highway: caso() < .3 ? 'path' : 'residential', name: 'v' + w } });
    }
    return { elements: el };
}
let passi = 0, max = 0, stop = {};
const ok = (c, t) => { if (!c) { console.error('ERRORE:', t); process.exit(1); } };
for (let r = 0; r < 200; r++) {
    const json = rete(), g = SO.costruisciGrafo(json), h = SO.costruisciGrafo({ elements: json.elements.slice().reverse() });
    let st = G.aggancia(g, 46, 13.2, 300);
    if (!st) continue;
    for (let k = 0; k < 300; k++) {
        const us = G.uscite(g, st);
        ok(us.length >= 1, 'nessuna uscita');
        const id = G.nodoQui(g, st);
        ok(us.length === (id == null ? 2 : g.nodi.get(id).archi.length), 'manca una freccia');
        const u = us[Math.floor(caso() * us.length)];
        const p0 = G.posizione(g, st);
        ok(SO.distM(p0, G.posizione(g, u.st)) < .06, 'la freccia sposta la posizione');
        let resto = caso() * 40; const tieni = caso() < .4; st = u.st;
        while (resto > 0) {
            const m = Math.min(resto, .05 + caso() * (caso() < .5 ? .9 : 30)), p = G.posizione(g, st);
            const a = G.avanza(g, st, m, { fermaIncroci: !tieni });
            const q = G.posizione(g, a.st);
            ok(a.st.f >= 0 && a.st.f <= 1, 'fuori dall\'arco');
            ok(SO.distM(p, q) <= m * 1.001 + .001, 'salto');
            max = Math.max(max, SO.aggancia(g, q.lat, q.lng, 1e6).d);
            if (!tieni && a.st.arco !== st.arco) {
                const x = g.archi[st.arco], y = g.archi[a.st.arco], n = [x.a, x.b].find((i) => i === y.a || i === y.b);
                ok(!G.eIncrocio(g, n), 'incrocio saltato');
            }
            st = a.st; resto -= m; passi++;
            if (a.stop) { stop[a.stop] = (stop[a.stop] || 0) + 1; break; }
        }
        const s = G.trasferisci(g, st, h);
        ok(s && SO.distM(G.posizione(h, s), G.posizione(g, st)) < .001, 'cambio di grafo sposta la posizione');
    }
}
ok(max < .001, 'staccato di ' + max + ' m');
console.log('OK:', passi, 'spostamenti, distanza massima dagli archi', max.toFixed(6), 'm, fermate', JSON.stringify(stop));
