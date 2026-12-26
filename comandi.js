/* =====================================================================
   COMANDI DA GIOCO, FRECCE DEI BIVI E «VIAGGIO NEL TEMPO»
   Si carica dopo script.js e usa le sue funzioni (passoLibero, mostraImmagineMapillary, ...).

   - Joystick sullo schermo (su = avanti, giù = indietro, ai lati = gira), tasto Corri e mezzo giro.
   - Tastiera: W A S D, Maiusc per correre, R mezzo giro.
   - Facoltativo: inclinare il telefono come un volante (solo per girare).
   - Sulle foto Mapillary le frecce dei bivi sono grandi e sempre visibili.
   - Il tasto con l'anno apre «Viaggia nel tempo»: si sceglie l'anno delle foto.
   Si va avanti senza bloccarsi: curve, rotonde e tratti senza foto vengono superati da script.js.
   ===================================================================== */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    /* ---------------- Funzioni pure (provate nei test) ---------------- */

    // Posizione (in %) della freccia di un bivio rispetto allo sguardo. rel: gradi, + = destra.
    // centrale: con il joystick le frecce restano nella fascia di mezzo, lontano dai pulsanti.
    function posizioneBivio(rel, centrale) {
        const a = Math.abs(rel), segno = rel < 0 ? -1 : 1;
        const largh = centrale ? 17 : 40;
        const yDavanti = centrale ? 38 : 66;
        if (a <= 100) return { x: 50 + clamp(rel, -80, 80) / 80 * largh, y: yDavanti, dietro: false };
        const t = (a - 100) / 80;
        return { x: 50 + segno * (1 - t) * largh, y: yDavanti + (centrale ? 17 : 17), dietro: true };
    }

    function etichettaBivio(rel) {
        const a = Math.abs(rel);
        if (a >= 40 && a <= 140) return rel < 0 ? 'Gira a sinistra' : 'Gira a destra';
        if (a > 140) return 'Indietro';
        return '';
    }

    // Distanza minima tra le frecce di una stessa fila (valori ordinati in %).
    function spaziaX(xs, minimo, lo, hi) {
        const n = xs.length;
        if (!n) return [];
        const m = n > 1 ? Math.min(minimo, (hi - lo) / (n - 1)) : minimo;
        const r = xs.map((x) => clamp(x, lo, hi));
        for (let i = 1; i < n; i++) if (r[i] - r[i - 1] < m) r[i] = r[i - 1] + m;
        if (r[n - 1] > hi) {
            const e = r[n - 1] - hi;
            for (let i = 0; i < n; i++) r[i] -= e;
        }
        if (r[0] < lo) {
            const e = lo - r[0];
            for (let i = 0; i < n; i++) r[i] += e;
        }
        return r;
    }

    // Tra i candidati (già con punteggio p, più basso = meglio) tiene al massimo 'max' direzioni
    // distanti almeno 'sep' gradi tra loro.
    function scegliBivi(candidati, max, sep) {
        const ordinati = candidati.slice().sort((a, b) => a.p - b.p);
        const scelti = [];
        for (const c of ordinati) {
            if (scelti.every((s) => diffAngolo(s.dir, c.dir) >= sep)) scelti.push(c);
            if (scelti.length >= max) break;
        }
        return scelti;
    }

    // Tempo tra un passo e il successivo: più si spinge il joystick, più è corto.
    function intervalloPasso(v) {
        return clamp(1700 / (0.6 + 1.4 * Math.abs(v)), 320, 2400);
    }

    // Zona morta del joystick: sotto il 15% non conta, poi sale piano fino a 1.
    function zonaMorta(n) {
        const a = Math.abs(n);
        if (a < 0.15) return 0;
        return (n < 0 ? -1 : 1) * Math.min(1, (a - 0.15) / 0.85);
    }

    function anniDa(lista) {
        const s = new Set();
        for (const f of lista || []) {
            const a = annoDi(f.captured_at);
            if (a) s.add(a);
        }
        return Array.from(s).sort((x, y) => y - x);
    }

    window.molmentetComandi = { posizioneBivio, etichettaBivio, spaziaX, scegliBivi, intervalloPasso, zonaMorta, anniDa };

    /* ---------------- Ingressi ---------------- */
    const ingresso = {
        joyX: 0, joyY: 0,
        su: false, giu: false, sx: false, dx: false, shift: false,
        btnAvanti: false, btnIndietro: false, corri: false,
        tilt: 0
    };
    let vel = 0;                 // velocità attuale: da -1.8 a 1.8
    let timer = null;
    let ultimoPassoT = 0;
    let ultimoGiroT = 0;
    let giroInCorso = false;
    let svoltaPronta = true;
    let ultimoAvvisoT = 0;

    function pronto() {
        return typeof map !== 'undefined' && !!map && typeof google !== 'undefined' && !!google.maps;
    }

    function lettura() {
        let f = ingresso.joyY;
        if (ingresso.su && !ingresso.giu) f = 1;
        else if (ingresso.giu && !ingresso.su) f = -1;
        if (ingresso.btnAvanti && !ingresso.btnIndietro) f = 1;
        else if (ingresso.btnIndietro && !ingresso.btnAvanti) f = -1;
        let t = ingresso.joyX;
        if (ingresso.sx && !ingresso.dx) t = -1;
        else if (ingresso.dx && !ingresso.sx) t = 1;
        t = clamp(t + ingresso.tilt, -1, 1);
        const corri = ingresso.shift || ingresso.corri;
        if (ingresso.corri && Math.abs(f) < 0.2) f = 1;     // tenendo Corri si va avanti
        return { f: f, t: t, corri: corri };
    }

    function avviso(txt) {
        const ora = Date.now();
        if (ora - ultimoAvvisoT < 4000) return;
        ultimoAvvisoT = ora;
        mostraMessaggio(txt, 3000);
    }

    function avvia() {
        if (timer) return;
        if (isPlaying) fermaRiproduzione();
        timer = setInterval(tick, 60);
        tick();      // subito: anche un tocco veloce fa almeno un passo
    }

    function ferma() {
        if (timer) { clearInterval(timer); timer = null; }
        vel = 0;
        svoltaPronta = true;
    }

    function tick() {
        if (!pronto()) return;
        const L = lettura();
        const bersaglio = L.f * (L.corri ? 1.8 : 1);
        // Accelera in fretta, frena dolcemente
        vel += (bersaglio - vel) * (Math.abs(bersaglio) > Math.abs(vel) ? 0.25 : 0.12);
        if (Math.abs(bersaglio) < 0.15 && Math.abs(vel) < 0.12) vel = 0;
        const fermoTutto = vel === 0 && Math.abs(L.t) < 0.12;
        if (fermoTutto) { ferma(); return; }
        if (isPlaying) fermaRiproduzione();
        gira(L.t);
        if (Math.abs(vel) >= 0.15) avanza(L.corri);
    }

    /* ---------------- Girare ---------------- */
    function gira(t) {
        if (Math.abs(t) < 0.12) { svoltaPronta = true; ultimoGiroT = 0; return; }
        const ora = performance.now();
        const dt = ultimoGiroT ? Math.min(0.15, (ora - ultimoGiroT) / 1000) : 0.06;
        ultimoGiroT = ora;
        if (fotoVisibile === 'google' && panorama && panorama.getPov) {
            const pov = panorama.getPov();
            panorama.setPov({ heading: (pov.heading + t * 95 * dt + 360) % 360, pitch: pov.pitch });
            return;
        }
        if (fotoVisibile === 'mapillary' && mlyViewer) {
            if (mlyImgCorr && mlyImgCorr.pano) {
                if (giroInCorso) return;
                giroInCorso = true;
                mlyViewer.getCenter()
                    .then((c) => mlyViewer.setCenter([(((c[0] + t * (95 / 360) * dt) % 1) + 1) % 1, c[1]]))
                    .catch(() => { /* ignorato */ })
                    .then(() => { giroInCorso = false; });
            } else if (svoltaPronta && Math.abs(t) > 0.6) {
                svoltaPronta = false;
                giraAlBivio(t > 0 ? 1 : -1);
            }
        }
    }

    // Foto non a 360°: non si può ruotare, si va alla foto del bivio più vicina a quel lato.
    async function giraAlBivio(lato) {
        const scelti = biviCorrenti.map((b) => ({ b: b, rel: diffFirmata(b.dir, bearingVista) }))
            .filter((x) => x.rel * lato >= 25 && x.rel * lato <= 150)
            .sort((x, y) => Math.abs(Math.abs(x.rel) - 75) - Math.abs(Math.abs(y.rel) - 75));
        if (!scelti.length) {
            avviso(lato > 0 ? 'Qui non c\'è una svolta a destra.' : 'Qui non c\'è una svolta a sinistra.');
            return;
        }
        await passoAFoto(scelti[0].b);
    }

    async function mezzoGiro() {
        if (!pronto()) return;
        if (isPlaying) fermaRiproduzione();
        if (fotoVisibile === 'google' && panorama && panorama.getPov) {
            const pov = panorama.getPov();
            panorama.setPov({ heading: (pov.heading + 180) % 360, pitch: pov.pitch });
            return;
        }
        if (fotoVisibile === 'mapillary' && mlyViewer) {
            if (mlyImgCorr && mlyImgCorr.pano) {
                try {
                    const c = await mlyViewer.getCenter();
                    await mlyViewer.setCenter([(((c[0] + 0.5) % 1) + 1) % 1, c[1]]);
                } catch (e) { /* ignorato */ }
                return;
            }
            // Foto non a 360°: serve una foto scattata nell'altro senso di marcia
            const c = mlyImgCorr;
            if (!c || passoInCorso) return;
            try {
                const lista = await elencoMapillary(c.lat, c.lng, 0.0008, 120);
                const dir = (bearingVista + 180) % 360;
                let migliore = null, punti = Infinity;
                for (const f of lista) {
                    if (f.id === c.id || f.is_pano || f.compass_angle == null) continue;
                    const g = f.computed_geometry || f.geometry;
                    if (!g || !g.coordinates) continue;
                    const d = distanzaM(c.lat, c.lng, g.coordinates[1], g.coordinates[0]);
                    if (d > 45) continue;
                    const sc = diffAngolo(f.compass_angle, dir);
                    if (sc > 60) continue;
                    const p = d + sc / 60 * 25 + penalitaData(f);
                    if (p < punti) { punti = p; migliore = fotoDaElenco(f, g.coordinates[1], g.coordinates[0], d); }
                }
                if (!migliore) { avviso('Qui non ci sono foto nell\'altro senso di marcia.'); return; }
                await vaiAFoto(migliore, dir, 1);
            } catch (e) {
                mostraMessaggio((e && e.userMsg) || 'Non riesco a girarmi.', 3500);
            }
        }
    }

    /* ---------------- Avanzare ---------------- */
    async function avanza(forte) {
        const ora = Date.now();
        if (passoInCorso || ora - ultimoPassoT < intervalloPasso(vel)) return;
        ultimoPassoT = ora;
        const verso = vel > 0 ? 1 : -1;
        if (currentRoutePath.length > 0) {
            const prima = currentPathIndex;
            stepRouteForward(verso * (forte ? 2 : 1));
            if (currentPathIndex === prima) {
                avviso(verso > 0 ? 'Sei arrivato in fondo al percorso.' : 'Sei all\'inizio del percorso.');
                vel *= 0.4;
            } else {
                window.animaAvanzamento(verso);
            }
            return;
        }
        const r = await passoLibero(verso, { assistito: true, silenzioso: true });
        if (r === false) {
            avviso(verso > 0 ? 'Davanti non ci sono altre foto: gira o torna indietro.' : 'Dietro non ci sono altre foto.');
            vel *= 0.4;
        }
    }

    // Piccolo zoom quando arriva la foto nuova: dà l'idea di muoversi
    let animT = null;
    window.animaAvanzamento = function (verso) {
        const area = $('foto-area');
        if (!area) return;
        area.classList.remove('avanza', 'indietreggia');
        void area.offsetWidth;
        area.classList.add(verso < 0 ? 'indietreggia' : 'avanza');
        clearTimeout(animT);
        animT = setTimeout(() => area.classList.remove('avanza', 'indietreggia'), 520);
    };

    /* ---------------- Vai a una foto precisa ---------------- */
    // m: foto (come da fotoDaElenco). dir: direzione dello sguardo. verso: 1 avanti, -1 indietro.
    async function vaiAFoto(m, dir, verso) {
        await mostraImmagineMapillary(m, dir);
        mlySequenza = m.sequenza || null;
        nascondiMessaggioFoto();
        gestisciPosizione(new google.maps.LatLng(m.lat, m.lng), 'mapillary');
        window.animaAvanzamento(verso);
    }

    async function passoAFoto(b) {
        if (passoInCorso || !b) return;
        passoInCorso = true;
        try {
            if (isPlaying) fermaRiproduzione();
            const vecchia = mlyImgCorr;
            await vaiAFoto(b.dati, b.dir, 1);
            ultimaMarcia = vecchia ? rotta(vecchia.lat, vecchia.lng, b.dati.lat, b.dati.lng) : b.dir;
        } catch (e) {
            mostraMessaggio((e && e.userMsg) || 'Non riesco a muovermi.', 3500);
        } finally {
            passoInCorso = false;
        }
    }

    /* ---------------- Frecce dei bivi ---------------- */
    let biviCorrenti = [];       // [{dati, dir, p}]
    let listaQui = [];           // foto Mapillary attorno alla posizione
    let bearingVista = 0;
    let seqBivi = 0;
    let timerBivi = null;
    let rafBivi = 0;

    function joyAttivo() {
        const a = $('foto-area');
        return !!a && a.classList.contains('con-joy');
    }

    async function aggiornaBivi() {
        const mio = ++seqBivi;
        if (fotoVisibile !== 'mapillary' || !mlyImgCorr || !mlyViewer) {
            biviCorrenti = []; listaQui = [];
            disegnaBivi();
            aggiornaAnnoUI();
            return;
        }
        const c = mlyImgCorr;
        let lista;
        try {
            lista = await elencoMapillary(c.lat, c.lng, 0.0008, 120);
        } catch (e) {
            return;
        }
        if (mio !== seqBivi) return;
        try {
            const p = await direzioneSguardo();
            if (p != null) bearingVista = p;
        } catch (e) { /* ignorato */ }
        if (mio !== seqBivi) return;
        listaQui = lista;
        const candidati = [];
        for (const f of lista) {
            if (f.id === c.id) continue;
            const g = f.computed_geometry || f.geometry;
            if (!g || !g.coordinates) continue;
            const flng = g.coordinates[0], flat = g.coordinates[1];
            const dist = distanzaM(c.lat, c.lng, flat, flng);
            if (dist < 4 || dist > 60) continue;
            let p = Math.abs(dist - 14) + penalitaData(f);
            if (c.sequenza && f.sequence === c.sequenza) p -= 6;
            if (mlyStorico.includes(f.id)) p += 8;
            candidati.push({ dati: fotoDaElenco(f, flat, flng, dist), dir: rotta(c.lat, c.lng, flat, flng), p: p });
        }
        biviCorrenti = scegliBivi(candidati, 5, 40);
        disegnaBivi();
        aggiornaAnnoUI();
    }

    function disegnaBivi() {
        const box = $('bivi-foto');
        if (!box) return;
        box.textContent = '';
        for (const b of biviCorrenti) {
            const bt = document.createElement('button');
            bt.type = 'button';
            bt.className = 'bivio';
            const ic = document.createElement('span');
            ic.className = 'material-icons';
            ic.textContent = 'navigation';
            const et = document.createElement('small');
            bt.appendChild(ic);
            bt.appendChild(et);
            bt.addEventListener('click', (e) => { e.stopPropagation(); passoAFoto(b); });
            b.el = bt; b.ic = ic; b.et = et;
            box.appendChild(bt);
        }
        posizionaBivi();
    }

    function posizionaBivi() {
        rafBivi = 0;
        const centrale = joyAttivo();
        const file = { davanti: [], dietro: [] };
        for (const b of biviCorrenti) {
            b.rel = diffFirmata(b.dir, bearingVista);
            b.pos = posizioneBivio(b.rel, centrale);
            (b.pos.dietro ? file.dietro : file.davanti).push(b);
        }
        for (const fila of [file.davanti, file.dietro]) {
            fila.sort((a, b) => a.pos.x - b.pos.x);
            const xs = spaziaX(fila.map((b) => b.pos.x), centrale ? 15 : 17, centrale ? 28 : 9, centrale ? 72 : 91);
            fila.forEach((b, i) => { b.pos.x = xs[i]; });
        }
        for (const b of biviCorrenti) {
            const a = Math.abs(b.rel);
            const lato = a >= 40 && a <= 140;
            b.el.className = 'bivio' + (b.pos.dietro ? ' dietro' : '') + (lato ? ' lato' : '');
            b.el.style.left = b.pos.x + '%';
            b.el.style.top = b.pos.y + '%';
            b.ic.style.transform = b.pos.dietro ? 'rotate(180deg)' : 'rotate(' + clamp(b.rel, -90, 90) + 'deg)';
            const t = etichettaBivio(b.rel);
            b.et.textContent = t;
            b.et.style.display = t ? '' : 'none';
            b.el.setAttribute('aria-label', t || 'Vai avanti');
        }
    }

    function richiediPosiziona() {
        if (rafBivi || !biviCorrenti.length) return;
        rafBivi = requestAnimationFrame(posizionaBivi);
    }

    window.comandiViewerPronto = function (v) {
        v.on('bearing', (e) => {
            if (e && typeof e.bearing === 'number') {
                bearingVista = e.bearing;
                richiediPosiziona();
            }
        });
    };

    window.comandiFotoCambiata = function () {
        clearTimeout(timerBivi);
        if (fotoVisibile !== 'mapillary') {
            seqBivi++;
            biviCorrenti = []; listaQui = [];
            disegnaBivi();
            aggiornaAnnoUI();
            chiudiSheet();
            return;
        }
        aggiornaAnnoUI();
        timerBivi = setTimeout(aggiornaBivi, 120);
    };

    /* ---------------- Anno delle foto: «viaggia nel tempo» ---------------- */
    function aggiornaAnnoUI() {
        const chip = $('anno-chip');
        if (!chip) return;
        if (fotoVisibile !== 'mapillary' || !mlyImgCorr) { chip.style.display = 'none'; return; }
        const a = annoDi(mlyImgCorr.data);
        const anni = anniDa(listaQui);
        const t = $('anno-chip-txt');
        let testo = a ? String(a) : 'Anni';
        if (anni.length > 1) testo += ' · ' + anni.length;
        t.textContent = testo;
        chip.classList.toggle('fissato', annoPreferito != null);
        chip.title = annoPreferito != null ? 'Preferisco le foto del ' + annoPreferito : 'Scegli l\'anno delle foto';
        chip.style.display = 'flex';
    }

    function apriSheet() {
        const sheet = $('anni-sheet');
        if (!sheet) return;
        const anni = anniDa(listaQui);
        const lista = $('anni-lista');
        lista.textContent = '';
        const nota = $('anni-nota');
        nota.textContent = anni.length > 1
            ? 'Qui vicino ci sono foto di anni diversi. Scegli quale preferire: vale anche camminando.'
            : 'Qui vicino ci sono foto di un solo anno. Se ne scegli uno, lo preferisco dove ce n\'è più di una.';
        const mk = (testo, anno) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.textContent = testo;
            if ((anno == null && annoPreferito == null) || (anno != null && anno === annoPreferito)) b.classList.add('attivo');
            b.addEventListener('click', () => scegliAnno(anno));
            lista.appendChild(b);
        };
        mk('Più recenti', null);
        // l'anno fissato resta in elenco anche se qui non ci sono foto di quell'anno
        const elenco = anni.slice();
        if (annoPreferito != null && elenco.indexOf(annoPreferito) < 0) elenco.push(annoPreferito);
        elenco.sort((x, y) => y - x).forEach((a) => mk(String(a), a));
        sheet.style.display = 'block';
    }

    function chiudiSheet() {
        const sheet = $('anni-sheet');
        if (sheet) sheet.style.display = 'none';
    }

    async function scegliAnno(anno) {
        annoPreferito = anno;
        lsSet('molmentet_anno', anno == null ? '' : String(anno));
        chiudiSheet();
        aggiornaAnnoUI();
        if (anno == null) {
            mostraMessaggio('Preferisco le foto più recenti.', 3000);
        } else {
            mostraMessaggio('Preferisco le foto del ' + anno + '.', 3000);
        }
        const c = mlyImgCorr;
        if (anno == null || !c || fotoVisibile !== 'mapillary' || passoInCorso) return;
        if (annoDi(c.data) === anno) return;
        // Foto di quell'anno più vicina (entro 45 m), meglio se della stessa sequenza
        let migliore = null, punti = Infinity;
        for (const f of listaQui) {
            if (f.id === c.id || annoDi(f.captured_at) !== anno) continue;
            const g = f.computed_geometry || f.geometry;
            if (!g || !g.coordinates) continue;
            const d = distanzaM(c.lat, c.lng, g.coordinates[1], g.coordinates[0]);
            if (d > 45) continue;
            const p = d + (mlySequenza && f.sequence === mlySequenza ? -5 : 0);
            if (p < punti) { punti = p; migliore = fotoDaElenco(f, g.coordinates[1], g.coordinates[0], d); }
        }
        if (!migliore) {
            mostraMessaggio('Qui non ci sono foto del ' + anno + ': le preferisco lungo la strada.', 4000);
            return;
        }
        passoInCorso = true;
        try {
            await vaiAFoto(migliore, bearingVista, 1);
        } catch (e) {
            mostraMessaggio((e && e.userMsg) || 'Non riesco a cambiare foto.', 3500);
        } finally {
            passoInCorso = false;
        }
    }

    /* ---------------- Joystick ---------------- */
    function iniziaJoystick() {
        const base = $('joy-base'), manopola = $('joy-stick');
        if (!base || !manopola) return;
        let id = null, cx = 0, cy = 0, R = 50;
        const aggiorna = (e) => {
            let dx = e.clientX - cx, dy = e.clientY - cy;
            const d = Math.hypot(dx, dy);
            if (d > R) { dx = dx / d * R; dy = dy / d * R; }
            manopola.style.transform = 'translate(' + dx + 'px,' + dy + 'px)';
            ingresso.joyX = zonaMorta(dx / R);
            ingresso.joyY = zonaMorta(-dy / R);
            if (ingresso.joyX || ingresso.joyY) avvia();
        };
        const fine = (e) => {
            if (e.pointerId !== id) return;
            id = null;
            ingresso.joyX = 0; ingresso.joyY = 0;
            manopola.style.transform = '';
        };
        base.addEventListener('pointerdown', (e) => {
            if (id !== null) return;
            id = e.pointerId;
            try { base.setPointerCapture(id); } catch (x) { /* ignorato */ }
            const r = base.getBoundingClientRect();
            cx = r.left + r.width / 2; cy = r.top + r.height / 2; R = r.width / 2 - 4;
            aggiorna(e);
            e.preventDefault();
        });
        base.addEventListener('pointermove', (e) => { if (e.pointerId === id) aggiorna(e); });
        base.addEventListener('pointerup', fine);
        base.addEventListener('pointercancel', fine);
        base.addEventListener('lostpointercapture', fine);
    }

    // Pulsante da tenere premuto
    function pulsanteTenuto(btn, su, giu) {
        if (!btn) return;
        let id = null;
        btn.addEventListener('pointerdown', (e) => {
            if (id !== null) return;
            id = e.pointerId;
            try { btn.setPointerCapture(id); } catch (x) { /* ignorato */ }
            btn.classList.add('premuto');
            su();
            e.preventDefault();
        });
        const fine = (e) => {
            if (e.pointerId !== id) return;
            id = null;
            btn.classList.remove('premuto');
            giu();
        };
        btn.addEventListener('pointerup', fine);
        btn.addEventListener('pointercancel', fine);
        btn.addEventListener('lostpointercapture', fine);
    }

    function iniziaPulsanti() {
        pulsanteTenuto($('btn-corri'), () => { ingresso.corri = true; avvia(); }, () => { ingresso.corri = false; });
        const dietro = $('btn-dietro');
        if (dietro) dietro.addEventListener('click', mezzoGiro);
        // Frecce singole (computer): tenute premuto si cammina; con la tastiera (Invio) un solo passo
        pulsanteTenuto($('freccia-avanti'), () => { ingresso.btnAvanti = true; avvia(); }, () => { ingresso.btnAvanti = false; });
        pulsanteTenuto($('freccia-indietro'), () => { ingresso.btnIndietro = true; avvia(); }, () => { ingresso.btnIndietro = false; });
        for (const [id, v] of [['freccia-avanti', 1], ['freccia-indietro', -1]]) {
            const b = $(id);
            if (b) b.addEventListener('click', (e) => { if (e.detail === 0) stepRouteForward(v); });
        }
    }

    /* ---------------- Tastiera ---------------- */
    const TASTI = { w: 'su', s: 'giu', a: 'sx', d: 'dx' };
    function tastoValido(e) {
        if (e.altKey || e.ctrlKey || e.metaKey) return false;
        const t = e.target;
        if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return false;
        const l = $('app-container');
        return !!l && l.style.display !== 'none';
    }
    function iniziaTastiera() {
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Shift') { ingresso.shift = true; return; }
            if (!tastoValido(e)) return;
            const k = (e.key || '').toLowerCase();
            if (TASTI[k]) {
                ingresso[TASTI[k]] = true;
                e.preventDefault(); e.stopPropagation();
                avvia();
            } else if (k === 'r' && !e.repeat) {
                e.preventDefault(); e.stopPropagation();
                mezzoGiro();
            }
        }, true);
        document.addEventListener('keyup', (e) => {
            if (e.key === 'Shift') { ingresso.shift = false; return; }
            const k = (e.key || '').toLowerCase();
            if (TASTI[k]) ingresso[TASTI[k]] = false;
        }, true);
        window.addEventListener('blur', () => {
            ingresso.su = ingresso.giu = ingresso.sx = ingresso.dx = ingresso.shift = false;
            ingresso.btnAvanti = ingresso.btnIndietro = ingresso.corri = false;
            ingresso.joyX = ingresso.joyY = 0;
        });
    }

    /* ---------------- Inclinare il telefono (facoltativo, solo per girare) ---------------- */
    let neutro = null;
    let tiltAttivo = false;
    let tiltInvertito = false;

    function onMovimento(e) {
        const a = e.accelerationIncludingGravity;
        if (!a || a.x == null || a.y == null) return;
        const ang = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0);
        const o = ((ang % 360) + 360) % 360;
        let sx;
        if (o === 90) sx = -a.y;
        else if (o === 180) sx = -a.x;
        else if (o === 270) sx = a.y;
        else sx = a.x;
        let gradi = -Math.asin(clamp(sx / 9.81, -1, 1)) * 180 / Math.PI;
        if (/iPhone|iPad|iPod/.test(navigator.userAgent)) gradi = -gradi;   // iOS ha il segno opposto
        if (tiltInvertito) gradi = -gradi;
        if (neutro === null) neutro = gradi;
        const d = gradi - neutro;
        const m = Math.abs(d);
        ingresso.tilt = m < 6 ? 0 : (d < 0 ? -1 : 1) * Math.min(1, (m - 6) / 22);
        if (ingresso.tilt) avvia();
    }

    async function impostaTilt(on) {
        if (on === tiltAttivo) return true;
        if (on) {
            try {
                if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
                    const r = await DeviceMotionEvent.requestPermission();
                    if (r !== 'granted') { mostraMessaggio('Il telefono non ha dato il permesso per i sensori.', 4000); return false; }
                }
            } catch (e) {
                mostraMessaggio('Non riesco ad attivare i sensori del telefono.', 4000);
                return false;
            }
            neutro = null;
            window.addEventListener('devicemotion', onMovimento);
            tiltAttivo = true;
        } else {
            window.removeEventListener('devicemotion', onMovimento);
            tiltAttivo = false;
            ingresso.tilt = 0;
            neutro = null;
        }
        return true;
    }

    function iniziaImpostazioni() {
        const area = $('foto-area');
        const chk = $('chk-joy');
        const salvato = lsGet('molmentet_joy');
        const tocco = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        const joy = salvato === '1' ? true : salvato === '0' ? false : tocco;
        if (area) area.classList.toggle('con-joy', joy);
        if (chk) {
            chk.checked = joy;
            chk.addEventListener('change', () => {
                lsSet('molmentet_joy', chk.checked ? '1' : '0');
                if (area) area.classList.toggle('con-joy', chk.checked);
                richiediPosiziona();
            });
        }
        // Inclinazione: solo dove il telefono ha i sensori
        if (typeof window.DeviceMotionEvent !== 'undefined' && tocco) {
            const riga = $('riga-tilt'), inv = $('riga-tilt-inv'), cal = $('btn-tilt-calibra');
            const mostra = (v) => { if (inv) inv.style.display = v ? '' : 'none'; if (cal) cal.style.display = v ? '' : 'none'; };
            if (riga) riga.style.display = '';
            const ct = $('chk-tilt');
            if (ct) ct.addEventListener('change', async () => {
                const ok = await impostaTilt(ct.checked);
                if (!ok) ct.checked = false;
                mostra(ct.checked);
            });
            const ci = $('chk-tilt-inv');
            if (ci) {
                tiltInvertito = lsGet('molmentet_tilt_inv') === '1';
                ci.checked = tiltInvertito;
                ci.addEventListener('change', () => { tiltInvertito = ci.checked; lsSet('molmentet_tilt_inv', ci.checked ? '1' : '0'); neutro = null; });
            }
            if (cal) cal.addEventListener('click', () => { neutro = null; mostraMessaggio('Sterzo ricalibrato.', 2000); });
            window.addEventListener('orientationchange', () => { neutro = null; });
        }
        const chip = $('anno-chip');
        if (chip) chip.addEventListener('click', () => {
            const s = $('anni-sheet');
            if (s && s.style.display !== 'none') chiudiSheet(); else apriSheet();
        });
        const chiudi = $('anni-chiudi');
        if (chiudi) chiudi.addEventListener('click', chiudiSheet);
    }

    function init() {
        iniziaJoystick();
        iniziaPulsanti();
        iniziaTastiera();
        iniziaImpostazioni();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
