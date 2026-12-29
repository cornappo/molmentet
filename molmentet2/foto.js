/* Foto di Mapillary sopra la mappa. Seguono chi cammina e basta: non spostano mai la posizione.
   Si scaricano a riquadri, un po' in anticipo; si mostra la foto presa sulla propria strada, guardando avanti. */
(function () {
    'use strict';
    const K = Math.PI / 180, LAT = 0.002, LNG = 0.003, LIMITE = 500, CHIAVE = 'molmentet2_foto';
    const RIDOTTO = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const diff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;
    const token = window.MAPILLARY_TOKEN || '';
    const riquadri = new Map();          // chiave -> { stato: 'arriva' | 'ok' | 'ko', t, foto: [] }
    const immagini = new Map();          // url -> Image (già scaricate o in arrivo)
    let accese = true, corrente = null, cambioT = 0, senzaT = 0, ultimo = null, alCambio = () => {}, bloccate = '';
    try { accese = localStorage.getItem(CHIAVE) !== '0'; } catch (e) { /* senza memoria */ }

    const el = document.createElement('div');
    el.id = 'foto';
    el.innerHTML = '<div class="strato"></div><div class="strato"></div><a target="_blank" rel="noopener"></a>';
    const strati = [el.children[0], el.children[1]], credito = el.children[2];
    const tasto = document.createElement('button');
    tasto.id = 'tasto-foto'; tasto.type = 'button'; tasto.textContent = 'Foto';
    document.body.append(el, tasto);
    let sopra = 0;

    /* ---- Scaricare ---- */
    function leggi(d) {
        const c = (d.computed_geometry || d.geometry || {}).coordinates;
        const dir = d.computed_compass_angle != null ? d.computed_compass_angle : d.compass_angle;
        if (!c || !d.thumb_1024_url || (dir == null && !d.is_pano)) return null;
        return { id: d.id, lng: c[0], lat: c[1], dir: dir || 0, pano: !!d.is_pano, url: d.thumb_1024_url, seq: d.sequence, t: d.captured_at || 0, di: (d.creator && d.creator.username) || '' };
    }
    async function chiedi(s, w, n, e, giri) {
        const u = 'https://graph.mapillary.com/images?access_token=' + encodeURIComponent(token)
            + '&fields=id,computed_geometry,geometry,computed_compass_angle,compass_angle,is_pano,captured_at,sequence,thumb_1024_url,creator'
            + '&limit=' + LIMITE + '&bbox=' + [w, s, e, n].map((x) => x.toFixed(6)).join(',');
        const r = await fetch(u);
        if (r.status === 401 || r.status === 403) bloccate = 'Mapillary non accetta il token.';
        if (!r.ok) throw new Error('Mapillary ' + r.status);
        const l = ((await r.json()).data || []);
        if (l.length < LIMITE || giri <= 0) return l;
        const m = (s + n) / 2, o = (w + e) / 2;       // zona piena: si divide in quattro
        return (await Promise.all([chiedi(s, w, m, o, giri - 1), chiedi(s, o, m, e, giri - 1), chiedi(m, w, n, o, giri - 1), chiedi(m, o, n, e, giri - 1)])).flat();
    }
    function serve(p) {
        const i = Math.floor(p.lat / LAT), j = Math.floor(p.lng / LNG), k = i + ',' + j, q = riquadri.get(k);
        if (q && (q.stato !== 'ko' || performance.now() - q.t < 8000)) return;
        const r = { stato: 'arriva', t: performance.now(), foto: [] };
        riquadri.set(k, r);
        if (riquadri.size > 40) riquadri.delete(riquadri.keys().next().value);
        chiedi(i * LAT, j * LNG, (i + 1) * LAT, (j + 1) * LNG, 2).then((l) => {
            r.foto = l.map(leggi).filter(Boolean); r.stato = 'ok';
            alCambio('punti');
            if (ultimo) aggiorna(...ultimo);
        }).catch(() => { r.stato = 'ko'; r.t = performance.now(); if (bloccate) stato(); });
    }
    const tutte = () => [...riquadri.values()].flatMap((r) => r.foto);

    /* ---- Scegliere ---- */
    // Quanto va bene una foto vista da p guardando verso 'dir' (più basso è meglio; Infinity = no)
    function voto(f, p, dir) {
        const x = (f.lng - p.lng) * 111195 * Math.cos(p.lat * K), y = (f.lat - p.lat) * 111195;
        if (Math.abs(x) > 40 || Math.abs(y) > 40) return Infinity;
        const s = Math.sin(dir * K), c = Math.cos(dir * K), avanti = x * s + y * c, lato = Math.abs(x * c - y * s);
        const giro = f.pano ? 0 : Math.abs(diff(f.dir, dir));
        if (lato > 14 || avanti < -14 || avanti > 26 || giro > 40) return Infinity;
        return Math.abs(avanti - 3) + lato * 1.4 + giro * 0.25 + (Date.now() - f.t) / 3.15e10 * 0.6 - (corrente && f.seq === corrente.seq ? 7 : 0);
    }
    function migliore(p, dir) {
        let m = null, v = Infinity;
        for (const r of riquadri.values()) for (const f of r.foto) { if (f.rotta) continue; const x = voto(f, p, dir); if (x < v) { v = x; m = f; } }
        return m && { f: m, v };
    }
    function carica(f) {
        let im = immagini.get(f.url);
        if (!im) {
            im = new Image(); im.src = f.url;
            im.onload = () => { im.pronta = true; if (ultimo) aggiorna(...ultimo); };
            im.onerror = () => { f.rotta = true; immagini.delete(f.url); };
            immagini.set(f.url, im);
            if (immagini.size > 60) immagini.delete(immagini.keys().next().value);
        }
        return im;
    }

    /* ---- Mostrare ---- */
    const visibile = () => document.body.classList.contains('con-foto');
    function stato() {
        tasto.setAttribute('aria-pressed', accese && !bloccate ? 'true' : 'false');
        tasto.title = bloccate || (accese ? 'Spegni le foto' : 'Accendi le foto');
    }
    function nascondi() {
        if (!visibile()) return;
        corrente = null;
        document.body.classList.remove('con-foto');
        alCambio('area');
    }
    function mostra(f) {
        corrente = f; cambioT = performance.now();
        const nuovo = strati[1 - sopra], vecchio = strati[sopra];
        nuovo.style.backgroundImage = 'url("' + f.url + '")';
        nuovo.foto = f;
        nuovo.classList.add('si'); vecchio.classList.remove('si');
        sopra = 1 - sopra;
        credito.href = 'https://www.mapillary.com/app/?pKey=' + encodeURIComponent(f.id);
        credito.textContent = (f.di ? '© ' + f.di + ' · ' : '') + 'Mapillary CC BY-SA' + (f.t ? ' · ' + new Date(f.t).getFullYear() : '');
        if (!visibile()) { document.body.classList.add('con-foto'); alCambio('area'); }
    }
    // La foto si ingrandisce piano mentre ci si avvicina al punto in cui è stata presa: dà l'idea di andare avanti
    function muovi(p, dir) {
        for (const s of strati) {
            const f = s.foto;
            if (!f) continue;
            const x = (f.lng - p.lng) * 111195 * Math.cos(p.lat * K), y = (f.lat - p.lat) * 111195;
            const avanti = x * Math.sin(dir * K) + y * Math.cos(dir * K);
            s.style.transform = RIDOTTO ? '' : 'scale(' + (1 + Math.max(0, Math.min(0.4, (14 - avanti) * 0.014))).toFixed(4) + ')';
            if (f.pano) {                                   // a 360°: si mostra la parte verso cui si va
                const H = el.clientHeight * 1.8, W = H * 2;
                s.style.backgroundSize = W + 'px ' + H + 'px';
                s.style.backgroundPosition = -(((diff(dir, f.dir) / 360) + 0.5) * W - el.clientWidth / 2) + 'px 50%';
            } else { s.style.backgroundSize = 'cover'; s.style.backgroundPosition = '50% 60%'; }
        }
    }
    // p: dove si è; dir: verso di marcia; vel: m/s; strada: punti della strada davanti [{lat,lng}]
    function aggiorna(p, dir, vel, strada) {
        ultimo = [p, dir, vel, strada];
        if (!token || !accese || bloccate) return;
        serve(p);
        const ora = performance.now(), m = migliore(p, dir);
        // le prossime, lungo la strada che si sta per fare
        let prima = p, fatti = 0;
        const mete = [Math.max(8, vel), Math.max(16, vel * 2), 70, Math.max(120, vel * 6)];
        for (const q of strada || []) {
            const d = Math.hypot((q.lng - prima.lng) * Math.cos(p.lat * K), q.lat - prima.lat) * 111195;
            while (mete.length && fatti + d >= mete[0]) {
                const k = (mete.shift() - fatti) / d, a = { lat: prima.lat + (q.lat - prima.lat) * k, lng: prima.lng + (q.lng - prima.lng) * k };
                serve(a);
                if (mete.length >= 2) { const y = Math.sin((q.lng - prima.lng) * K) * Math.cos(q.lat * K), h = Math.atan2(y, (q.lat - prima.lat) * K) / K, b = migliore(a, h); if (b) carica(b.f); }
            }
            fatti += d; prima = q;
        }
        if (m) {
            senzaT = 0;
            const pronta = carica(m.f).pronta, ora1 = corrente ? voto(corrente, p, dir) : Infinity;
            if (pronta && m.f !== corrente && (!corrente || (m.v < ora1 - 1.5 && ora - cambioT > 300))) mostra(m.f);
        } else if (corrente) {
            if (!senzaT) senzaT = ora;
            const lontano = Math.hypot((corrente.lng - p.lng) * Math.cos(p.lat * K), corrente.lat - p.lat) * 111195;
            if (lontano > 32 || Math.abs(diff(corrente.dir, dir)) > 60 && !corrente.pano) nascondi();
        }
        muovi(p, dir);
    }
    tasto.addEventListener('click', () => {
        accese = !accese;
        try { localStorage.setItem(CHIAVE, accese ? '1' : '0'); } catch (e) { /* senza memoria */ }
        stato();
        if (!accese) nascondi(); else if (ultimo) aggiorna(...ultimo);
        alCambio('punti');
    });
    strati.forEach((s) => s.addEventListener('click', () => { document.body.classList.toggle('foto-grande'); alCambio('area'); }));
    stato();
    if (!token) tasto.style.display = 'none';

    window.foto = {
        aggiorna, corrente: () => corrente, visibile,
        punti: () => (accese ? tutte() : []),
        alCambio: (f) => { alCambio = f; }
    };
})();
