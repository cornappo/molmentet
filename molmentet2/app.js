/* Molmentet 2: mappa di OpenStreetMap e frecce. Si cammina solo sugli archi del grafo (grafo.js). */
(function () {
    'use strict';
    const SO = window.stradeOSM, G = window.grafoOSM;
    const $ = (id) => document.getElementById(id);
    const cl = document.body.classList;
    const PARTENZA = { lat: 46.0717, lng: 13.2347 };
    const PASSO_M = 20;                 // un tocco: 20 m, o fino all'incrocio se è prima
    const VEL = 9;                      // metri al secondo di un passo
    const VEL_MAX = 25;                 // tenendo premuto si accelera piano fin qui
    const CORSA = [15, 22, 30, 40];         // doppio tocco: si parte da soli; ogni altro tocco, una marcia in più
    const MARCE = [8, 14, 21, 28, 35];  // col telefono: il primo colpetto fa partire, ogni altro è una marcia in più
    const TILT_PIU = 22, MASSIMA = 45;  // inclinando in avanti si aggiungono fino a 22 m/s
    const PIEGA = 14;                   // gradi: la mappa è sempre dritta nel verso di marcia, al più si piega di tanto
    const SCATTO = 18;                  // gradi: un tocco a sinistra o a destra gira solo un po' la vista
    const SOGLIA = 28;                  // gradi: girando più di così si prende la prossima strada da quella parte
    const CERCA_M = 120;                // quanto avanti si cerca la svolta
    const RAGGIO_M = 600;               // quanto scarica strade-osm.js attorno a un punto
    const RINNOVA_M = 310;              // oltre questa distanza dal centro si scaricano le strade più avanti
    const BORDO_M = 580;                // oltre, un nodo può avere archi non ancora scaricati: ci si ferma e si aspetta
    const CHIAVE = 'molmentet2_pos';
    const diff = (a, b) => ((((a - b) % 360) + 540) % 360) - 180;
    const norm = (a) => ((a % 360) + 360) % 360;
    const clamp = (x, a, b) => Math.max(a, Math.min(b, x));

    let g = null, st = null;     // dove sono: un arco del grafo e un punto su di esso. Nient'altro decide la posizione.
    let modo = null;             // come si sta andando: null | { tipo: 'passo'|'tieni'|'corsa'|'tilt', ... }
    let vel = 0;
    let marcia = 0;              // direzione in cui si va, lungo la strada
    let bussola = 0;             // direzione che sulla mappa sta in alto: segue la marcia in modo morbido
    let sgMeta = 0;              // quanto si sta sterzando (gradi, + destra): sceglie la strada e piega appena la mappa
    let svolta = 0;              // -1 / 0 / 1: si vuole girare da quella parte appena c'è una strada
    let armato = true;           // dopo una svolta inclinando bisogna raddrizzare il telefono prima della prossima
    let segue = true;            // la mappa segue il punto (finché non la si trascina)
    let raf = 0, ultimoT = 0, girataT = 0;
    const ing = { lato: 0, latoT: 0 };                 // tasti sinistra/destra
    const tilt = { on: false, va: false, lato: 0, piu: 0, freno: 1, marcia: 0 };   // inclinazione; va: si è partiti con un colpetto
    let tocchi = { v: 0, n: 0, t: 0, dir: 0 };         // tocchi (o oscillazioni) di fila dalla stessa parte
    let scivola = null;                                // dopo un salto la mappa scivola sulla strada nuova { dlat, dlng, t }
    const centri = new WeakMap();
    const vista = () => bussola;
    const punta = () => norm(marcia + sgMeta);          // dove si sta sterzando
    const velTilt = () => (tilt.va ? Math.min(MASSIMA, MARCE[tilt.marcia] + tilt.piu) * tilt.freno : 0);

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
        if (rinnovo || !st || dalCentro() < RINNOVA_M || (!attesaBordo && performance.now() < provaDopo)) return;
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
                    linee(); if (!modo) disegnaFrecce();
                    gira();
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
    async function vaiA(lat, lng, dir) {
        const mio = ++vaiSeq;
        ferma(true);
        for (let n = 0; n < 6; n++) {
            stato(n ? 'Le strade non arrivano, riprovo…' : 'Carico le strade…');
            const h = await scarica({ lat, lng });
            if (mio !== vaiSeq) return false;
            if (h) {
                const s = G.aggancia(h, lat, lng, 300);
                if (!s) { stato('Qui vicino non ci sono strade di OpenStreetMap.', 4000); return false; }
                g = h; st = s; attesaBordo = false; provaDopo = 0; segue = true;
                const u = davanti(typeof dir === 'number' ? dir : marcia, 181);
                st = u.st; marcia = bussola = u.dir; sgMeta = 0; svolta = 0;
                stato('');
                linee(); disegnaFrecce(); mostra(); salva(); accendi(true); gira();
                return true;
            }
            await new Promise((r) => setTimeout(r, 4000));
            if (mio !== vaiSeq) return false;
        }
        stato('Le strade di OpenStreetMap ora non rispondono. Tocca la mappa per riprovare.');
        return false;
    }
    function salva() { try { const p = G.posizione(g, st); localStorage.setItem(CHIAVE, JSON.stringify({ lat: p.lat, lng: p.lng, dir: Math.round(marcia) })); } catch (e) { /* senza memoria */ } }

    /* ---- Camminare ---- */
    // La strada che parte da qui più vicina a una direzione, entro 'max' gradi
    function davanti(dir, max) {
        const u = G.uscite(g, st).map((x) => ({ x, d: Math.abs(diff(x.dir, dir)) })).sort((a, b) => a.d - b.d)[0];
        return u && u.d <= max ? u.x : null;
    }
    function parti(u, come) {
        stato('');
        st = u.st; modo = come; segue = true;
        marcia = u.dir;                                  // la mappa ci arriva girando piano
        if (come.tipo !== 'tilt') sgMeta = 0;
        svolta = 0;
        cl.add('cammina');
        for (const f of elenco) f.el.classList.toggle('attiva', f.u.st.arco === st.arco && f.u.st.verso === st.verso);
        aggiorna();
        gira();
    }
    function ferma(subito) {
        if (subito) vel = 0;
        modo = null; svolta = 0;
        cl.remove('cammina');
        aggiorna();
    }
    function aggiorna() {
        cl.toggle('corre', !!modo && (modo.tipo === 'corsa' || modo.tipo === 'tilt'));
        cl.toggle('svolta-sx', svolta < 0); cl.toggle('svolta-dx', svolta > 0);
        cl.toggle('lontano', !segue);
    }
    // Doppio tocco: si va da soli, più forte; ancora un tocco, una marcia in più
    function piuForte() {
        if (!modo) return;
        if (modo.tipo === 'corsa') modo.marcia = Math.min(CORSA.length - 1, modo.marcia + 1);
        else modo = { tipo: 'corsa', marcia: 0 };
        aggiorna();
    }
    function rilascia() {
        if (modo && modo.tipo === 'tieni') modo = { tipo: 'passo', resto: 0 };
        else if (modo && modo.tipo === 'passo') modo.giu = false;
    }

    function gira() { if (!raf) { ultimoT = 0; raf = requestAnimationFrame(quadro); } }
    function quadro(t) {
        raf = 0;
        if (!st) return;
        const dt = ultimoT ? Math.min(0.1, (t - ultimoT) / 1000) : 0.016;
        ultimoT = t;
        const ora = performance.now();
        sterza(dt, ora);

        // Inclinando in avanti da fermi si parte verso dove si guarda
        const spinge = tilt.on && velTilt() > 0;
        if (!modo && spinge && !attesaBordo) {
            const u = davanti(punta(), 60);
            if (u) parti(u, { tipo: 'tilt' });
            else if (G.uscite(g, st).length < 2) { tilt.va = false; tilt.guida = false; stato('La strada finisce qui: un colpetto per tornare indietro.', 4000); }
            else if (!$('stato').textContent) stato('Inclina a destra o a sinistra per scegliere la strada.', 2500);
        }
        if (modo) cammina(dt);
        if (scivola && (scivola.t -= dt / 0.9) <= 0) scivola = null;

        // La mappa: sempre dritta nel verso di marcia; sterzando si piega appena, e in curva arriva un attimo dopo
        const alto = marcia + PIEGA * clamp(sgMeta / 45, -1, 1), gu = diff(alto, bussola);
        bussola = Math.abs(gu) < 0.1 ? norm(alto) : norm(bussola + clamp(gu * (1 - Math.exp(-dt / 0.25)), -220 * dt, 220 * dt));
        mostra();
        accendi(false);
        rinnova();
        chiediFoto(false);
        if (modo || scivola || ing.lato || Math.abs(sgMeta) > 0.05 || Math.abs(diff(marcia, bussola)) > 0.05 || spinge) raf = requestAnimationFrame(quadro);
        else { accendi(true); chiediFoto(true); }
    }

    function sterza(dt, ora) {
        if (ing.lato) {
            girataT = ora;
            if (modo && ora - ing.latoT > 250) sgMeta = clamp(sgMeta + ing.lato * 75 * dt, -75, 75);     // tenendo premuto si sterza di più
            else if (!modo && ora - ing.latoT > 500) { ing.latoT = ora; volta(ing.lato, 181); }          // da fermi: la strada dopo, da quella parte
        } else if (tilt.on && tilt.va && (tilt.lato || tilt.guida)) {
            tilt.guida = tilt.lato !== 0;                                 // la vista segue l'inclinazione, in proporzione
            sgMeta = tilt.lato * 60;
        } else if (ora - girataT > (modo ? 900 : 250)) {
            sgMeta *= Math.exp(-dt / 0.5);                                // camminando, lo sguardo torna sulla strada
            if (Math.abs(sgMeta) < 0.3) sgMeta = 0;
        }
        const prima = svolta, lato = Math.abs(sgMeta) >= SOGLIA ? Math.sign(sgMeta) : 0;
        if (Math.abs(sgMeta) < 15) armato = true;
        if (!modo) svolta = 0;
        else if (tilt.guida) svolta = armato ? lato : 0;
        else if (lato && armato && ing.lato) svolta = lato;
        else if (ing.lato && svolta && ing.lato !== svolta) svolta = 0;   // ripensamento
        if (prima !== svolta) { aggiorna(); accendi(true); }
    }

    function piano() { return svolta ? G.svoltaDa(g, G.incroci(g, st, CERCA_M, oltreBordo), svolta) : null; }

    function cammina(dt) {
        if (modo.tipo === 'passo' && modo.giu) {
            modo.t += dt;
            if (modo.t > 0.5) modo = { tipo: 'tieni', t: 0 };
        }
        if (modo.tipo === 'tieni') modo.t += dt;
        const vuole = modo.tipo === 'passo' ? VEL : modo.tipo === 'tieni' ? Math.min(VEL_MAX, VEL + modo.t * 5)
            : modo.tipo === 'corsa' ? CORSA[modo.marcia] : velTilt();
        vel += (vuole - vel) * (1 - Math.exp(-dt / (vuole > vel ? 0.45 : 0.25)));      // accelera e frena in modo dolce
        if (modo.tipo === 'passo') vel = Math.max(vel, 4);
        let m = vel * dt;
        const passo = modo.tipo === 'passo';
        if (passo) m = Math.min(m, modo.resto);
        const sv = passo ? null : piano();
        const r = G.avanza(g, st, m, { fermaIncroci: passo, oltreBordo, svolta: sv });
        st = r.st;
        if (passo) modo.resto -= r.fatti;
        // direzione della strada un po' più avanti, più lontano se si corre
        const meta = G.direzione(g, st, Math.max(8, vel * 0.7));
        if (r.svoltato) {
            marcia = meta;
            svolta = 0; armato = false;
            if (!tilt.guida) { sgMeta = 0; armato = true; }
            aggiorna();
        } else if (!r.stop) marcia = norm(marcia + clamp(diff(meta, marcia) * (1 - Math.exp(-dt / 0.14)), -300 * dt, 300 * dt));
        const spento = modo.tipo === 'tilt' && vuole === 0 && vel < 0.4;
        if (r.stop || spento || (passo && !modo.giu && modo.resto <= 1e-6)) {
            if (r.stop) marcia = norm(marcia + diff(G.rottaDi(g, st), marcia));
            ferma(!!r.stop || spento);
            if (spento) { tilt.va = false; tilt.guida = false; stato('Fermo: un colpetto per ripartire.', 2500); }
            if (r.stop === 'fine') stato('La strada finisce qui.', 2500);
            if (r.stop === 'bordo') { attesaBordo = true; stato('Carico le strade…'); }
            vel = 0;
            salva(); disegnaFrecce();
        }
    }

    /* ---- Mappa ---- */
    let mappa = null, pronta = false, segno = null, lineeQui = null, ultimaMappa = '';
    let fotoT = 0;
    function chiediFoto(forza) {
        const ora = performance.now();
        if (!forza && ora - fotoT < 90) return;
        fotoT = ora;
        const sv = svolta ? piano() : null;
        foto.aggiorna(G.posizione(g, st), marcia, vel, G.tratto(g, st, Math.max(130, vel * 6.5), sv));
    }
    function mostra() {
        const p = G.posizione(g, st), b = vista(), k = scivola ? scivola.t * scivola.t * (3 - 2 * scivola.t) : 0;     // parte piano e arriva piano
        const ll = [p.lng + (scivola ? scivola.dlng * k : 0), p.lat + (scivola ? scivola.dlat * k : 0)];
        const firma = ll + ',' + b.toFixed(2) + segue + $('mappa').clientHeight + ',' + $('mappa').clientWidth;
        if (firma !== ultimaMappa) {                    // da fermi non si tocca la mappa: la si può spostare e ingrandire
            ultimaMappa = firma;
            segno.setLngLat(ll);
            if (segue) mappa.jumpTo({ center: ll, bearing: b, padding: { top: Math.round($('mappa').clientHeight * (foto.visibile() ? 0.2 : 0.28)), bottom: 0, left: 0, right: 0 } });
        }
        posaFrecce();
        const kmh = modo ? Math.round(vel * 3.6 / 5) * 5 : 0, nm = G.nome(g, st.arco) + (kmh ? ' · ' + kmh + ' km/h' : '');
        if ($('via').textContent !== nm) $('via').textContent = nm;
        if (lineeQui && SO.distM(lineeQui, p) > 100) linee();
    }
    const geo = (ls) => ({ type: 'FeatureCollection', features: ls.filter((l) => l.p.length > 1).map((l) => ({ type: 'Feature', properties: { tipo: l.tipo || '', forza: l.forza || 0, lato: l.lato || 0 }, geometry: { type: 'LineString', coordinates: l.p.map((q) => [q.lng, q.lat]) } })) });
    function linee() {           // tutti gli archi scaricati, in verde
        if (!pronta || !g) return;
        const p = G.posizione(g, st);
        lineeQui = p;
        mappa.getSource('archi').setData(geo(SO.lineeIntorno(g, p.lat, p.lng, 600).map((l) => ({ p: l }))));
    }
    // Si accendono la strada che si sta per fare e, più tenui da lontano e più forti da vicino, quelle che si possono prendere
    let accesoT = 0;
    function accendi(forza) {
        const ora = performance.now();
        if (!pronta || !st || (!forza && ora - accesoT < 120)) return;
        accesoT = ora;
        const ls = [];
        for (const v of [-1, 1]) {        // le strade accanto, su cui si può saltare
            const w = G.vicina(g, st, marcia, v);
            if (w) ls.push({ tipo: 'accanto', lato: v, p: G.tratto(g, { arco: w.arco, f: w.f, verso: -w.verso }, 25).reverse().concat(G.tratto(g, w, 60)) });
        }
        let s = st;
        if (!modo) { const u = davanti(marcia, 60); if (!u) { mappa.getSource('prossime').setData(geo(ls)); return; } s = u.st; }
        const oriz = clamp(vel * 5, 70, 130);
        const lista = G.incroci(g, s, svolta ? CERCA_M : oriz, oltreBordo), sv = svolta ? G.svoltaDa(g, lista, svolta) : null;
        for (const x of lista) {
            if (x.dist <= oriz) for (const i of x.altri) if (!sv || sv.arco !== i) ls.push({ tipo: 'altra', forza: 1 - 0.75 * x.dist / oriz, p: G.tratto(g, G.esciDa(g, i, x.nodo), 40) });
            if (sv && sv.nodo === x.nodo) break;
        }
        const dSv = sv ? lista.find((x) => x.nodo === sv.nodo).dist : 0;
        ls.push({ tipo: 'mia', forza: 1, p: G.tratto(g, s, Math.max(oriz, dSv + 50), sv) });
        mappa.getSource('prossime').setData(geo(ls));
    }

    /* ---- Frecce: una per ogni arco che parte da qui, nella sua direzione vera ---- */
    const qui = document.createElement('div');
    qui.className = 'qui';
    qui.innerHTML = '<svg class="punto" viewBox="0 0 30 30"><circle cx="15" cy="15" r="9" fill="#d93025" stroke="#fff" stroke-width="4"/></svg>';
    let elenco = [], toccoT = 0;
    function disegnaFrecce() {
        if (!st || modo) return;
        for (const f of elenco) f.el.remove();
        const us = G.uscite(g, st).sort((a, b) => a.dir - b.dir), n = us.length;
        // strade quasi parallele: le frecce si allargano un po' per restare toccabili
        const min = Math.min(48, 340 / n), pos = us.map((u) => u.dir), R = Math.max(66, n * 11);
        for (let k = 0; k < 30; k++) for (let i = 0; n > 1 && i < n; i++) {
            const j = (i + 1) % n, d = norm(pos[j] - pos[i]);
            if (d < min - 0.01) { pos[i] -= (min - d) / 2; pos[j] += (min - d) / 2; }
        }
        elenco = us.map((u, i) => {
            const el = document.createElement('button');
            el.type = 'button'; el.className = 'f'; el.title = u.nome;
            el.innerHTML = '<svg viewBox="0 0 76 76"><path d="M38 8 L66 42 L50 42 L50 66 L26 66 L26 42 L10 42 Z"/></svg>';
            el.addEventListener('pointerdown', (e) => {
                e.preventDefault(); e.stopPropagation();
                const ora = performance.now(), doppio = ora - toccoT < 500;
                toccoT = ora;
                if (!modo) tilt.va = false;
                if (!modo) parti(u, { tipo: 'passo', resto: PASSO_M, giu: true, t: 0 });
                else if (!doppio && modo.tipo === 'passo') modo.resto += PASSO_M;     // tocchi lenti: un altro passo
                if (doppio || modo.tipo === 'corsa') piuForte();
            });
            for (const nome of ['mousedown', 'touchstart', 'dblclick']) el.addEventListener(nome, (e) => e.stopPropagation());
            el.addEventListener('contextmenu', (e) => e.preventDefault());
            el.addEventListener('click', (e) => { e.stopPropagation(); if (e.detail === 0 && !modo) parti(u, { tipo: 'passo', resto: PASSO_M, giu: false, t: 0 }); });   // lettori di schermo
            qui.appendChild(el);
            return { el, u, pos: pos[i], R };
        });
        posaFrecce();
    }
    function posaFrecce() {
        const b = segue ? vista() : mappa.getBearing();
        for (const f of elenco) {
            const att = modo && f.el.classList.contains('attiva');
            const dir = att ? marcia : f.u.dir, r = (att ? marcia - b : f.pos - b) * Math.PI / 180;
            f.el.style.left = Math.sin(r) * f.R + 'px';
            f.el.style.top = -Math.cos(r) * f.R + 'px';
            f.el.firstChild.style.transform = 'rotate(' + (dir - b) + 'deg)';
            const a = diff(dir, b), lato = Math.abs(a) < 30 ? 'avanti' : Math.abs(a) > 150 ? 'indietro' : a > 0 ? 'a destra' : 'a sinistra';
            const et = 'Vai ' + lato + ': ' + f.u.nome;
            if (f.et !== et) { f.et = et; f.el.setAttribute('aria-label', et); }
        }
    }
    for (const nome of ['pointerup', 'pointercancel', 'blur']) addEventListener(nome, rilascia);

    /* ---- Sinistra e destra: un tocco gira un po' la vista, due saltano sulla strada accanto, tenendo premuto si prende la prossima svolta ---- */
    // Conta i colpi di fila dalla stessa parte: due tocchi o tre oscillazioni saltano sulla strada accanto.
    // Se lì accanto non c'è una strada, i tocchi valgono come sempre (il secondo prende la prossima svolta).
    function conta(v, entro, quanti) {
        const ora = performance.now();
        if (tocchi.v !== v || ora - tocchi.t > entro) tocchi = { v, n: 0, t: ora, dir: marcia, st, g };
        tocchi.n++; tocchi.t = ora;
        if (tocchi.n < quanti) return false;
        tocchi.n = 0;
        if (!modo && tocchi.g === g) st = tocchi.st;                // il primo tocco poteva averci già girati
        if (!G.vicina(g, st, tocchi.dir, v)) return false;
        salta(v, tocchi.dir);
        return true;
    }
    // Da fermi: ci si mette rivolti verso la prossima strada da quel lato, entro 'max' gradi
    function volta(v, max) {
        const u = G.uscite(g, st).map((x) => ({ x, a: norm(v * diff(x.dir, marcia)) })).filter((k) => k.a > 15 && k.a <= max).sort((a, b) => a.a - b.a)[0];
        if (!u) return;
        st = u.x.st; marcia = u.x.dir; sgMeta = 0;
        accendi(true); gira();
    }
    function salta(v, dir) {
        const s = G.vicina(g, st, dir, v);
        svolta = 0; sgMeta = 0;
        if (!s) { stato(v > 0 ? 'Qui a destra non c\'è una strada vicina.' : 'Qui a sinistra non c\'è una strada vicina.', 1800); aggiorna(); gira(); return; }
        const da = G.posizione(g, st), k0 = scivola ? scivola.t * scivola.t * (3 - 2 * scivola.t) : 0;
        if (scivola) { da.lat += scivola.dlat * k0; da.lng += scivola.dlng * k0; }     // salto dopo salto: si riparte da dove si vede
        st = s;
        const a = G.posizione(g, st);
        scivola = { dlat: da.lat - a.lat, dlng: da.lng - a.lng, t: 1 };
        marcia = G.direzione(g, st, 12); armato = false;
        if (modo && modo.tipo === 'passo') modo.resto = Math.max(modo.resto, 6);
        aggiorna(); linee(); accendi(true); if (!modo) { salva(); disegnaFrecce(); }
        gira();
    }
    function lato(v) {
        if (v) { ing.lato = v; ing.latoT = girataT = performance.now(); 
            if (st && conta(v, 500, 2)) { ing.lato = 0; return; }
            sgMeta = clamp(sgMeta + v * SCATTO, -75, 75);
            if (st && !modo) volta(v, 165);
            if (modo && svolta === -v) svolta = 0;                        // ripensamento
            else if (modo && sgMeta * v >= SOGLIA) svolta = v;
            if (st) { aggiorna(); accendi(true); gira(); }
        }
        else ing.lato = 0;
    }
    for (const [id, v] of [['sx', -1], ['dx', 1]]) {
        const b = $(id);
        b.addEventListener('pointerdown', (e) => { e.preventDefault(); try { b.setPointerCapture(e.pointerId); } catch (x) { /* ignorato */ } b.classList.add('giu'); lato(v); });
        for (const n of ['pointerup', 'pointercancel', 'lostpointercapture']) b.addEventListener(n, () => { b.classList.remove('giu'); if (ing.lato === v) lato(0); });
        b.addEventListener('click', (e) => { if (e.detail === 0) { lato(v); lato(0); } });
        b.addEventListener('contextmenu', (e) => e.preventDefault());
    }
    function stop() {
        tilt.va = false; tilt.guida = false;
        if (modo) { ferma(true); salva(); disegnaFrecce(); accendi(true); }
        aggiorna();
    }
    $('stop').addEventListener('click', stop);
    $('centra').addEventListener('click', () => { if (st) { segue = true; aggiorna(); mostra(); } });

    /* ---- Tastiera ---- */
    const TASTI = { ArrowUp: 'su', w: 'su', ArrowRight: 'dx', d: 'dx', ArrowDown: 'giu', s: 'giu', ArrowLeft: 'sx', a: 'sx', ' ': 'stop' };
    addEventListener('keydown', (e) => {
        const k = TASTI[e.key];
        if (!k || e.ctrlKey || e.metaKey || e.altKey || (k === 'stop' && e.target.tagName === 'BUTTON')) return;
        e.preventDefault();
        if (e.repeat || !st) return;
        if (k === 'sx' || k === 'dx') lato(k === 'dx' ? 1 : -1);
        else if (k === 'stop') { if (modo) stop(); }
        else if (k === 'giu') {
            if (modo) stop();
            else { const u = davanti(norm(marcia + 180), 181); st = u.st; marcia = u.dir; accendi(true); gira(); }     // da fermi ci si volta
        } else {
            const ora = performance.now(), doppio = ora - toccoT < 500;
            toccoT = ora;
            if (!modo) {
                const u = davanti(marcia, 60);
                if (!u) { stato('Davanti non c\'è una strada: girati a destra o a sinistra.', 2200); return; }
                parti(u, { tipo: 'passo', resto: PASSO_M, giu: true, t: 0 });
            } else if (!doppio && modo.tipo === 'passo') { modo.resto += PASSO_M; modo.giu = true; modo.t = 0; }
            if (doppio || modo.tipo === 'corsa') piuForte();
        }
    });
    addEventListener('keyup', (e) => {
        const k = TASTI[e.key];
        if (k === 'su') rilascia();
        if ((k === 'sx' && ing.lato < 0) || (k === 'dx' && ing.lato > 0)) lato(0);
    });
    addEventListener('blur', () => lato(0));

    /* ---- Inclinazione. Un colpetto fa partire, comunque si tenga il telefono: quella posizione diventa lo zero.
       Da lì: un po' in avanti si accelera, indietro si frena, di lato si gira. ---- */
    const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    const COLPO_VIA = 2.5, COLPO_SALTO = 4, COLPO_MARCIA = 5.5;           // m/s² oltre la gravità: basta un gesto leggero
    const curvaLato = (d) => { const a = Math.abs(d); return a < 5 ? 0 : Math.sign(d) * Math.min(1, (a - 5) / 23); };
    // gradi in avanti rispetto allo zero -> metri al secondo in più; indietro -> quanto si frena (1 = niente, 0 = fermo)
    const curvaPiu = (d) => TILT_PIU * clamp((d - 3) / 27, 0, 1);
    const curvaFreno = (d) => clamp(1 - (-d - 12) / 14, 0, 1);      // per frenare serve un gesto chiaro
    let colpoT = 0, scossoT = 0, ditoT = 0, media = null, gesto = { t: 0, v: 0 }, neutro = null, campioni = [], filtro = null, arrivati = false;
    function azzera() { neutro = null; campioni = []; filtro = null; tilt.piu = 0; tilt.freno = 1; tilt.lato = 0; tilt.fuori = 0; }
    // lato: -1 / 0 / 1, da che parte è andato il gesto
    function colpetto(lato) {
        if (!st || attesaBordo) return;
        colpoT = performance.now();
        if (modo && tilt.va) {
            if (lato) { salta(lato, marcia); }                             // di lato: si scivola sulla strada accanto
            else {                                                       // dritto: una marcia in più, senza toccare lo zero
                tilt.marcia = Math.min(MARCE.length - 1, tilt.marcia + 1);
                if (modo.tipo !== 'tilt') { modo = { tipo: 'tilt' }; aggiorna(); }
            }
            return;
        }
        azzera();                                                       // lo zero è come si tiene il telefono adesso
        tilt.va = true; tilt.guida = false; tilt.marcia = 0;
        if (modo) { modo = { tipo: 'tilt' }; aggiorna(); }
        else parti(davanti(marcia, 60) || davanti(marcia, 181), { tipo: 'tilt' });
        sgMeta = 0;
    }
    const giroSchermo = () => norm((screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0));
    // dagli assi del telefono a quelli dello schermo: [destra, alto] (su iOS i segni sono opposti)
    function schermo(x, y) {
        const k = IOS ? -1 : 1, o = giroSchermo(), gx = k * x, gy = k * y;
        return o === 90 ? [-gy, gx] : o === 180 ? [-gx, -gy] : o === 270 ? [gy, -gx] : [gx, gy];
    }
    const rollio = (sx, tot) => -Math.asin(clamp(sx / (tot || 9.81), -1, 1)) * 180 / Math.PI;      // + = inclinato a destra
    function onMoto(e) {
        const a = e.accelerationIncludingGravity;
        if (!a || a.x == null || a.y == null || a.z == null) return;
        arrivati = true;
        const ora = performance.now(), g9 = Math.hypot(a.x, a.y, a.z), l = e.acceleration;
        // Quanto è scosso, senza la gravità: lo dice il telefono, o lo si ricava togliendo la media degli ultimi istanti
        if (!media) media = { x: a.x, y: a.y, z: a.z };
        const forza = l && l.x != null ? Math.hypot(l.x, l.y, l.z) : Math.max(0, Math.hypot(a.x - media.x, a.y - media.y, a.z - media.z) * 1.1 - 0.3);
        const prima = { ...media };
        for (const c of ['x', 'y', 'z']) media[c] += (a[c] - media[c]) * 0.15;
        // Da che parte: il telefono è già inclinato di lato, oppure lo si sta girando o spingendo di lato adesso
        const inMarcia = !!modo && tilt.va;
        const gv = l && l.x != null ? { x: a.x - l.x, y: a.y - l.y, z: a.z - l.z } : { ...prima };
        if (forza > 1.2) {                                                // conta l'inizio del gesto, non il rimbalzo che segue
            if (ora - gesto.t > 250) { const q = schermo(a.x - gv.x, a.y - gv.y)[0] / Math.hypot(a.x - gv.x, a.y - gv.y, a.z - gv.z); gesto = { t: ora, v: Math.abs(q) > 0.55 ? Math.sign(q) : 0 }; }
            gesto.t = ora;
        }
        let verso = 0;
        if (inMarcia && forza > COLPO_SALTO) {
            const giro = neutro ? rollio(schermo(gv.x, gv.y)[0], Math.hypot(gv.x, gv.y, gv.z)) - neutro.r : 0;
            verso = Math.abs(tilt.lato) > 0.12 ? Math.sign(tilt.lato) : l && l.x != null && Math.abs(giro) > 8 ? Math.sign(giro) : gesto.v;
        }
        // mentre si va, inclinare in fretta non è un colpetto: ne serve uno più deciso
        if (forza > (!inMarcia ? COLPO_VIA : verso ? COLPO_SALTO : COLPO_MARCIA)) {
            scossoT = ora;
            // le dita sullo schermo scuotono anche loro: non contano come colpetto
            if (ora - colpoT > (inMarcia ? 600 : 900) && ora - ditoT > 700) colpetto(verso);
            return;
        }
        if (!tilt.va || ora - scossoT < 150 || g9 < 5) return;
        const o = giroSchermo(), gz = (IOS ? -1 : 1) * a.z, [sx, sy] = schermo(a.x, a.y), roll = rollio(sx, g9);
        const pitch = Math.atan2(gz, sy) * 180 / Math.PI;                          // + = parte alta lontana da chi guarda
        if (filtro && filtro.o !== o) azzera();                                     // schermo ruotato: nuovo zero
        if (!filtro) filtro = { r: roll, p: pitch, o };
        filtro.r += (roll - filtro.r) * 0.25; filtro.p += diff(pitch, filtro.p) * 0.25;
        if (!neutro) {
            // lo zero si prende quando la mano ha finito il gesto ed è ferma; intanto si va a velocità di base
            campioni.push({ r: filtro.r, p: filtro.p, t: ora });
            while (ora - campioni[0].t > 350) campioni.shift();
            const fermo = campioni.every((c) => Math.abs(c.r - filtro.r) < 2.5 && Math.abs(diff(c.p, filtro.p)) < 2.5);
            if (ora - colpoT > 600 && ora - campioni[0].t > 280 && (fermo || ora - colpoT > 2500)) neutro = { r: filtro.r, p: filtro.p };
            return;
        }
        tilt.lato = curvaLato(filtro.r - neutro.r);
        const avanti = diff(filtro.p, neutro.p);
        tilt.piu = curvaPiu(avanti); tilt.freno = curvaFreno(avanti);
        // tre oscillazioni veloci dalla stessa parte: salto
        if (Math.abs(tilt.lato) > 0.3 && !tilt.fuori) { tilt.fuori = Math.sign(tilt.lato); if (st) conta(tilt.fuori, 900, 3); }
        else if (tilt.fuori && tilt.lato * tilt.fuori < 0.12) tilt.fuori = 0;
        if (st) gira();
    }
    for (const n of ['pointerdown', 'pointerup']) addEventListener(n, () => { ditoT = performance.now(); }, true);
    const TILT = 'molmentet2_inclina';
    const ricorda = (v) => { try { localStorage.setItem(TILT, v); } catch (e) { /* senza memoria */ } };
    function spegniTilt() {
        removeEventListener('devicemotion', onMoto);
        tilt.on = tilt.va = tilt.guida = false; azzera();
        if (modo && modo.tipo === 'tilt') { ferma(true); disegnaFrecce(); }
        if (st) { sgMeta = 0; gira(); }
        $('inclina').setAttribute('aria-pressed', 'false'); $('inclina').textContent = 'Guida col telefono';
        aggiorna();
    }
    async function accendiTilt(zitto) {
        if (tilt.on) return;
        if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
            let ok = false;
            try { ok = (await DeviceMotionEvent.requestPermission()) === 'granted'; } catch (e) { /* negato */ }
            if (!ok) { if (!zitto) stato('Il telefono non ha dato il permesso per i sensori.', 4000); return; }
        }
        azzera(); media = null; arrivati = false; tilt.on = true; tilt.va = false;
        addEventListener('devicemotion', onMoto);
        $('inclina').setAttribute('aria-pressed', 'true'); $('inclina').textContent = 'Telefono: acceso';
        if (!zitto) stato('Dai un colpetto al telefono per partire.', 5000);
        setTimeout(() => { if (tilt.on && !arrivati) { spegniTilt(); if (!zitto) stato('I sensori di questo telefono non rispondono.', 4000); } }, 2500);
    }
    $('inclina').addEventListener('click', () => { if (tilt.on) { spegniTilt(); ricorda('0'); } else { accendiTilt(false); ricorda('1'); } });
    if (matchMedia('(pointer: coarse)').matches || navigator.maxTouchPoints > 0) {
        cl.add('touch');
        // Già acceso la volta scorsa (o il telefono non chiede permessi): si riaccende da solo, con un tocco se serve il permesso
        let prima = null;
        try { prima = localStorage.getItem(TILT); } catch (e) { /* ignorato */ }
        const chiede = !!(window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function');
        if (prima !== '0' && !chiede) accendiTilt(true);
        else if (prima === '1') addEventListener('click', (e) => { if (e.target.id !== 'inclina') accendiTilt(true); }, { once: true });
    }

    /* ---- Avvio ---- */
    const q = new URLSearchParams(location.search);
    let p = null;
    if (q.has('lat') && q.has('lng')) p = { lat: +q.get('lat'), lng: +q.get('lng'), dir: +q.get('dir') || 0 };
    else try { p = JSON.parse(localStorage.getItem(CHIAVE)); } catch (e) { /* ignorato */ }
    if (!p || !isFinite(p.lat) || !isFinite(p.lng)) p = PARTENZA;
    if (!window.maplibregl) { stato('La mappa non si carica: controlla la connessione e ricarica.'); return; }
    // Mappa vettoriale (dati OpenStreetMap): girando, i nomi restano dritti. Se non risponde, le immagini classiche.
    const CREDITI = '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>';
    const CLASSICA = { version: 8, sources: { osm: { type: 'raster', tiles: ['https://tile.openstreetmap.org/{z}/{x}/{y}.png'], tileSize: 256, maxzoom: 19, attribution: CREDITI } }, layers: [{ id: 'osm', type: 'raster', source: 'osm' }] };
    try {
        mappa = new maplibregl.Map({
            container: 'mappa', center: [p.lng, p.lat], zoom: 17.3, maxZoom: 20, dragRotate: false, pitchWithRotate: false, touchPitch: false, keyboard: false, doubleClickZoom: false,
            attributionControl: { compact: false }, style: 'https://tiles.openfreemap.org/styles/bright'
        });
    } catch (e) { stato('Questo browser non riesce a mostrare la mappa.'); return; }
    mappa.touchZoomRotate.disableRotation();
    segno = new maplibregl.Marker({ element: qui, rotationAlignment: 'viewport' }).setLngLat([p.lng, p.lat]).addTo(mappa);
    function puntiFoto() {       // dove ci sono foto: puntini viola
        if (pronta) mappa.getSource('foto').setData({ type: 'FeatureCollection', features: foto.punti().map((f) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [f.lng, f.lat] } })) });
    }
    foto.alCambio((che) => { if (che === 'punti') puntiFoto(); else { mappa.resize(); if (st) { mostra(); gira(); } } });
    addEventListener('resize', () => { if (st) requestAnimationFrame(() => { mappa.resize(); mostra(); }); });
    function strati() {
        if (pronta) return;
        const primaScritte = (mappa.getStyle().layers.find((l) => l.type === 'symbol') || {}).id;
        const tondo = { 'line-cap': 'round', 'line-join': 'round' };
        mappa.addSource('archi', { type: 'geojson', data: geo([]) });
        mappa.addSource('foto', { type: 'geojson', data: geo([]) });
        mappa.addSource('prossime', { type: 'geojson', data: geo([]) });
        mappa.addLayer({ id: 'archi', type: 'line', source: 'archi', layout: tondo, paint: { 'line-color': '#1fa85a', 'line-width': 2.5, 'line-opacity': 0.5 } }, primaScritte);
        mappa.addLayer({ id: 'accanto', type: 'line', source: 'prossime', filter: ['==', ['get', 'tipo'], 'accanto'], layout: tondo, paint: { 'line-color': '#e0202a', 'line-width': 16, 'line-opacity': 0.32 } }, primaScritte);
        mappa.addLayer({ id: 'altre', type: 'line', source: 'prossime', filter: ['==', ['get', 'tipo'], 'altra'], layout: tondo, paint: { 'line-color': '#ff8a00', 'line-width': 8, 'line-opacity': ['get', 'forza'] } }, primaScritte);
        mappa.addLayer({ id: 'mia', type: 'line', source: 'prossime', filter: ['==', ['get', 'tipo'], 'mia'], layout: tondo, paint: { 'line-color': '#0b8a45', 'line-width': 8, 'line-opacity': 0.85 } }, primaScritte);
        mappa.addLayer({ id: 'foto', type: 'circle', source: 'foto', paint: { 'circle-radius': 3, 'circle-color': '#6a3fd0', 'circle-opacity': 0.65 } }, primaScritte);
        pronta = true;
        puntiFoto();
        if (st) { linee(); accendi(true); }
    }
    mappa.on('style.load', strati);
    setTimeout(() => { if (!pronta) mappa.setStyle(CLASSICA); }, 7000);
    mappa.on('dragstart', () => { if (modo) return; segue = false; aggiorna(); });
    // Un secondo tocco veloce può finire sulla mappa, perché la mappa intanto ha girato: vale lo stesso come doppio tocco
    let mangiato = false;
    $('mappa').addEventListener('pointerdown', (e) => {
        mangiato = !e.target.closest('.f') && !!modo && performance.now() - toccoT < 500;
        if (mangiato) { toccoT = performance.now(); piuForte(); }
    }, true);
    mappa.on('click', (e) => {
        if (mangiato) { mangiato = false; return; }
        // toccando la strada rossa ci si salta sopra
        const q = e.point, rossa = pronta && mappa.queryRenderedFeatures([[q.x - 12, q.y - 12], [q.x + 12, q.y + 12]], { layers: ['accanto'] })[0];
        if (rossa && st) { salta(rossa.properties.lato, marcia); return; }
        if (modo) { stop(); return; }                   // mentre si va, un tocco sulla mappa ferma
        vaiA(e.lngLat.lat, e.lngLat.lng);
    });
    vaiA(p.lat, p.lng, p.dir);

    window.m2 = { stato: () => ({ st, cammina: !!modo, tipo: modo && modo.tipo, vel, svolta, marcia, sguardo: diff(bussola, marcia), vista: bussola, pos: st && G.posizione(g, st) }), grafo: () => g, vaiA, tilt };
})();
