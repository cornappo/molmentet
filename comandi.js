/* =====================================================================
   COMANDI DA GIOCO, FRECCE STILE STREET VIEW E «VIAGGIO NEL TEMPO»
   Si carica dopo script.js e usa le sue funzioni (passoLibero, mostraImmagineMapillary, ...).

   - Telefono: si guida inclinandolo, come nei giochi di corse (avanti, indietro, destra, sinistra).
     In alternativa joystick sullo schermo. Mappa in un piccolo «occhiello»: toccandola si ingrandisce.
   - Computer: W A S D (Maiusc per correre) e pulsanti Avanti/Indietro da tenere premuti.
   - Sulle foto Mapillary le frecce dei bivi sono appoggiate a terra, come in Street View.
   - Il tasto con l'anno apre «Viaggia nel tempo»: si sceglie l'anno delle foto.
   Si va avanti senza bloccarsi: curve, rotonde e tratti senza foto vengono superati da script.js.
   ===================================================================== */
(function () {
    'use strict';

    const $ = (id) => document.getElementById(id);
    const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

    /* ---------------- Funzioni pure (provate nei test) ---------------- */

    // Posizione (in %) della freccia di un bivio rispetto allo sguardo. rel: gradi, + = destra.
    // Le frecce stanno su un'ellisse appoggiata a terra attorno a chi guarda: quelle davanti sono più
    // lontane (alte e piccole), quelle dietro più vicine (basse e grandi). centrale: strette, per lasciare
    // libero l'angolo dell'indicatore o del joystick.
    function posizioneBivio(rel, centrale) {
        const r = rel * Math.PI / 180;
        const rx = centrale ? 17 : 24, ry = 9, yc = centrale ? 64 : 72;
        return { x: 50 + rx * Math.sin(r), y: yc - ry * Math.cos(r), dietro: Math.abs(rel) > 100, scala: 0.92 - 0.17 * Math.cos(r) };
    }

    // Solo per chi usa il lettore schermo: la freccia non porta scritte.
    function etichettaBivio(rel) {
        const a = Math.abs(rel);
        if (a >= 40 && a <= 140) return rel < 0 ? 'Gira a sinistra' : 'Gira a destra';
        if (a > 140) return 'Indietro';
        return 'Vai avanti';
    }

    // Inclinazione (gradi, rispetto alla posizione di partenza) → comando.
    // Sterzo: zona morta di 6°, pieno a 28°.
    function curvaSterzo(d) {
        const a = Math.abs(d);
        if (a < 6) return 0;
        const v = Math.min(1, (a - 6) / 22);
        return d < 0 ? -v : v;
    }
    // Avanti/indietro: zona morta di 7°, normale fino a 25°, oltre si corre (fino a 1,8). Indietro al massimo -1.
    function curvaAvanti(d) {
        const a = Math.abs(d);
        if (a < 7) return 0;
        if (d < 0) return -Math.min(1, (a - 7) / 18);
        return a <= 25 ? (a - 7) / 18 : 1 + 0.8 * Math.min(1, (a - 25) / 20);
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

    // Dopo pochi passi di fila, con qualsiasi comando (inclinando, joystick, tasti), si va in pausa e compare
    // «Continua»: si riparte con quel tasto o ripremendo (nuovo tocco, nuovo tasto). Chi vuole andare avanti
    // senza pause, in futuro, sarà un'opzione a pagamento.
    const MAX_PASSI = { google: 15, mapillary: 40, '3d': 40 };   // nel 3D un «passo» sono 10 metri
    window.molmentetComandi = { posizioneBivio, etichettaBivio, curvaSterzo, curvaAvanti, scegliBivi, intervalloPasso, zonaMorta, anniDa, maxPassi: MAX_PASSI };

    /* ---------------- Ingressi ---------------- */
    const ingresso = {
        joyX: 0, joyY: 0,
        su: false, giu: false, sx: false, dx: false, shift: false,
        btnAvanti: false, btnIndietro: false, corri: false,
        tilt: 0, tiltF: 0
    };
    let vel = 0;                 // velocità attuale: da -1.8 a 1.8
    let timer = null;
    let ultimoPassoT = 0;
    let ultimoGiroT = 0;
    let giroInCorso = false;
    let svoltaPronta = true;
    let ultimoAvvisoT = 0;
    let ultimoT3D = 0;           // vista 3D: istante dell'ultimo movimento
    let resto3D = 0;             // vista 3D: metri fatti dall'ultimo «passo» contato per la pausa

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
        let v = f * (corri ? 1.8 : 1);
        if (Math.abs(ingresso.tiltF) > Math.abs(v)) v = ingresso.tiltF;   // inclinando il telefono
        return { v: v, t: t, corri: Math.abs(v) > 1.05 };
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
        aggiornaInvito();
        tick();      // subito: anche un tocco veloce fa almeno un passo
    }

    function ferma() {
        if (timer) { clearInterval(timer); timer = null; }
        vel = 0;
        ultimoT3D = 0;
        svoltaPronta = true;
        aggiornaInvito();
    }

    function tick() {
        if (!pronto()) return;
        if (inPausa) { vel = 0; ferma(); return; }
        const L = lettura();
        const bersaglio = L.v;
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
        if (fotoVisibile === '3d' && window.vista3d) {
            window.vista3d.ruota(t * 95 * dt, percorsoGuida3D());
            return;
        }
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
                    .then((c) => mlyViewer.setCenter([(((c[0] + t * (95 / 360) * dt) % 1) + 1) % 1, 0.5]))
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
        await passoAFreccia(scelti[0].b);
    }

    async function mezzoGiro() {
        if (!pronto()) return;
        if (isPlaying) fermaRiproduzione();
        if (fotoVisibile === '3d' && window.vista3d) {
            window.vista3d.mezzoGiro(percorsoGuida3D());
            return;
        }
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
                if (!migliore) {
                    // Con le strade: si va al 3D, rivolto dall'altra parte (sempre che il 3D possa partire)
                    if (typeof stradeAttive === 'function' && stradeAttive() && typeof passaAl3DInversione === 'function' && await passaAl3DInversione(dir)) return;
                    avviso('Qui non ci sono foto nell\'altro senso di marcia.');
                    return;
                }
                await vaiAFoto(migliore, dir, 1);
            } catch (e) {
                mostraMessaggio((e && e.userMsg) || 'Non riesco a girarmi.', 3500);
            }
        }
    }

    /* ---------------- Avanzare ---------------- */
    // Vista 3D: si cammina in continuo (non a passi) lungo il percorso, o dritti se non c'è. La velocità dipende
    // dal mezzo scelto per il percorso e dalla spinta; ogni 10 metri conta come un passo per la pausa.
    function avanza3D() {
        const ora = performance.now();
        const dt = ultimoT3D ? Math.min(0.25, (ora - ultimoT3D) / 1000) : 0.06;
        ultimoT3D = ora;
        const metri = vel * velocitaBase3D() * dt;
        const r = muovi3D(metri);
        if (!r) return;
        if (r.fine) {
            avviso(r.strada ? 'La strada finisce qui.' : (r.estremo === 'inizio' ? 'Sei all\'inizio del percorso.' : 'Sei arrivato in fondo al percorso.'));
            vel *= 0.4;
            window.comandiFineStrada();
        }
        resto3D += Math.abs(metri);
        while (resto3D >= METRI_PER_PASSO_3D) {
            resto3D -= METRI_PER_PASSO_3D;
            contaPasso();
        }
    }

    async function avanza(forte) {
        if (fotoVisibile === '3d' && window.vista3d) { avanza3D(); return; }
        const ora = Date.now();
        // Con Street View ogni foto costa: al massimo un passo ogni 1,5 secondi
        const minimo = fotoVisibile === 'google' ? 1500 : 0;
        if (passoInCorso || ora - ultimoPassoT < Math.max(intervalloPasso(vel), minimo)) return;
        ultimoPassoT = ora;
        const verso = vel > 0 ? 1 : -1;
        if (currentRoutePath.length > 0) {
            const prima = currentPathIndex;
            stepRouteForward(verso * (forte ? 2 : 1));
            if (currentPathIndex === prima) {
                avviso(verso > 0 ? 'Sei arrivato in fondo al percorso.' : 'Sei all\'inizio del percorso.');
                vel *= 0.4;
                window.comandiFineStrada();
            } else {
                window.animaAvanzamento(verso);
                contaPasso();
            }
            return;
        }
        const r = await passoLibero(verso, { assistito: true, silenzioso: true });
        if (r === false) {
            avviso(verso > 0 ? 'Davanti non ci sono altre foto: gira o torna indietro.' : 'Dietro non ci sono altre foto.');
            vel *= 0.4;
            window.comandiFineStrada();
        } else if (r === true) {
            contaPasso();
        }
    }

    // Dove mancano le foto: la foto attuale si avvicina piano e il pallino sulla mappa corre fino alla
    // prossima foto; poi arriva quella nuova. Così non sembra di saltare.
    window.scivolaGap = async function (da, a) {
        const area = $('foto-area');
        if (area) area.classList.add('scivola');
        const passi = 10;
        for (let i = 1; i <= passi; i++) {
            await new Promise((r) => setTimeout(r, 75));
            try {
                const p = new google.maps.LatLng(da.lat + (a.lat - da.lat) * i / passi, da.lng + (a.lng - da.lng) * i / passi);
                if (markerGiallo && markerGiallo.setPosition) markerGiallo.setPosition(p);
                if (map && map.setCenter) map.setCenter(p);
            } catch (e) { /* ignorato */ }
        }
        if (area) area.classList.remove('scivola');
    };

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

    // Una freccia delle strade (OpenStreetMap) porta lungo quella strada; una delle foto, alla foto
    async function passoAFreccia(b) {
        if (b && b.osm) { await window.passoFreccia(b.osm); return; }
        await passoAFoto(b);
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
        return !!a && (a.classList.contains('con-joy') || a.classList.contains('con-tilt'));
    }

    // Le frecce nascono dalle strade possibili di OpenStreetMap vicino al pallino, come se Mapillary non esistesse.
    // Solo se le strade non ci sono (non si scaricano, o il punto è lontano da ogni strada) si usano le foto vicine.
    let firmaBivi = '';
    async function aggiornaBivi() {
        const mio = ++seqBivi;
        if (fotoVisibile !== 'mapillary' && fotoVisibile !== '3d') {
            biviCorrenti = []; listaQui = []; firmaBivi = '';
            disegnaBivi();
            aggiornaAnnoUI();
            return;
        }
        // 1. le strade
        let strade = null;
        const pos = posizioneCorrente();
        if (pos && typeof window.stradeQui === 'function') {
            try {
                const q = await window.stradeQui(pos);
                if (q) strade = window.stradeOSM.direzioni(q.g, q.snap);
            } catch (e) { strade = null; }
        }
        if (mio !== seqBivi) return;
        // 2. le foto vicine: servono per gli anni (e per le frecce, se le strade non ci sono)
        const c = mlyImgCorr;
        let lista = null;
        if (fotoVisibile === 'mapillary' && c && mlyViewer) {
            try {
                lista = await elencoMapillary(c.lat, c.lng, 0.0008, 120);
            } catch (e) {
                lista = null;
            }
            if (mio !== seqBivi) return;
        }
        if (fotoVisibile === 'mapillary') {
            try {
                const p = await direzioneSguardo();
                if (p != null) bearingVista = p;
            } catch (e) { /* ignorato */ }
            if (mio !== seqBivi) return;
        }
        listaQui = lista || [];
        if (strade && strade.length) {
            const firma = strade.map((d) => d.tipo + Math.round(d.dir / 5)).join(',');
            if (firma === firmaBivi && biviCorrenti.length === strade.length) {
                for (let i = 0; i < strade.length; i++) { biviCorrenti[i].osm = strade[i]; biviCorrenti[i].dir = strade[i].dir; }
                richiediPosiziona();
                aggiornaAnnoUI();
                return;
            }
            firmaBivi = firma;
            biviCorrenti = strade.map((d) => ({ osm: d, dir: d.dir, p: d.p }));
            disegnaBivi();
            aggiornaAnnoUI();
            return;
        }
        firmaBivi = '';
        if (!lista || !c) {
            biviCorrenti = [];
            disegnaBivi();
            aggiornaAnnoUI();
            return;
        }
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

    // Chevron bianco con un contorno scuro, come le frecce di Street View
    const CHEVRON = '<svg viewBox="0 0 64 64" aria-hidden="true">'
        + '<path d="M10 46 L32 20 L54 46" fill="none" stroke="rgba(0,0,0,0.38)" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>'
        + '<path d="M10 46 L32 20 L54 46" fill="none" stroke="#fff" stroke-width="9" stroke-linecap="round" stroke-linejoin="round"/></svg>';

    function disegnaBivi() {
        const box = $('bivi-foto');
        if (!box) return;
        box.textContent = '';
        for (const b of biviCorrenti) {
            const bt = document.createElement('button');
            bt.type = 'button';
            bt.className = 'bivio';
            const sv = document.createElement('span');
            sv.className = 'sv';
            sv.innerHTML = CHEVRON;
            bt.appendChild(sv);
            bt.addEventListener('click', (e) => { e.stopPropagation(); passoAFreccia(b); });
            b.el = bt; b.sv = sv;
            box.appendChild(bt);
        }
        posizionaBivi();
    }

    function posizionaBivi() {
        rafBivi = 0;
        const centrale = joyAttivo();
        for (const b of biviCorrenti) {
            b.rel = diffFirmata(b.dir, bearingVista);
            const p = posizioneBivio(b.rel, centrale);
            b.el.style.left = p.x + '%';
            b.el.style.top = p.y + '%';
            b.el.style.zIndex = String(Math.round(p.y));
            b.sv.style.setProperty('--rot', b.rel.toFixed(1) + 'deg');
            b.sv.style.setProperty('--sc', p.scala.toFixed(2));
            b.el.setAttribute('aria-label', etichettaBivio(b.rel));
        }
    }

    function richiediPosiziona() {
        if (rafBivi || !biviCorrenti.length) return;
        rafBivi = requestAnimationFrame(posizionaBivi);
    }

    // Freccia al centro dell'occhiello: indica dove si guarda (la mappa ha il nord in alto)
    function aggiornaFreccia(gradi) {
        const f = $('mappa-freccia');
        if (f && typeof gradi === 'number') f.style.transform = 'rotate(' + gradi.toFixed(1) + 'deg)';
    }

    // La vista 3D dice dove guarda: la freccia al centro della mappa si gira di conseguenza
    document.addEventListener('vista3d-direzione', (e) => {
        if (fotoVisibile === '3d') {
            aggiornaFreccia(e.detail);
            if (Math.abs(diffFirmata(e.detail, bearingVista)) > 1) segnaMovimento(false);     // ci si sta girando
            bearingVista = e.detail;
            richiediPosiziona();
        }
    });

    window.comandiViewerPronto = function (v) {
        v.on('bearing', (e) => {
            if (e && typeof e.bearing === 'number') {
                if (Math.abs(diffFirmata(e.bearing, bearingVista)) > 1) segnaMovimento(false);     // ci si sta girando
                bearingVista = e.bearing;
                aggiornaFreccia(e.bearing);
                richiediPosiziona();
            }
        });
    };

    window.comandiFotoCambiata = function () {
        clearTimeout(timerBivi);
        if (fotoVisibile !== 'mapillary' && fotoVisibile !== '3d') {
            seqBivi++;
            biviCorrenti = []; listaQui = []; firmaBivi = '';
            disegnaBivi();
            aggiornaAnnoUI();
            chiudiSheet();
            return;
        }
        aggiornaAnnoUI();
        timerBivi = setTimeout(aggiornaBivi, 120);
    };

    // Il pallino si è mosso (passo, clic, trascinamento, 3D): le frecce delle strade si rifanno da qui.
    // Mentre si cammina nel 3D il pallino cambia di continuo: al massimo un conto ogni 350 ms.
    let timerPos = null;
    let ultimaPosInverti = null;
    window.comandiPosizioneCambiata = function () {
        // Ci si è mossi davvero (più di mezzo metro)? Serve al pulsante «Inverti senso»
        try {
            const p = posizioneCorrente();
            if (p) {
                const q = { lat: p.lat(), lng: p.lng() };
                if (!ultimaPosInverti || distanzaM(ultimaPosInverti.lat, ultimaPosInverti.lng, q.lat, q.lng) > 0.5) {
                    ultimaPosInverti = q;
                    segnaMovimento(true);
                }
            }
        } catch (e) { /* ignorato */ }
        if (fotoVisibile !== 'mapillary' && fotoVisibile !== '3d') return;
        if (timerPos) return;
        timerPos = setTimeout(() => { timerPos = null; aggiornaBivi(); }, 350);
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

    /* ---------------- Guida inclinando il telefono (come nei giochi di corse) ---------------- */
    // Si inclina il telefono: a destra/sinistra si gira, in avanti si cammina, più in là si corre,
    // all'indietro si torna indietro. La posizione di partenza è quella in cui si tiene il telefono
    // quando si attiva (o quando si tocca «ricentra»). Si usa il sensore di gravità del telefono.
    const IOS = /iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    let riceviEventi = false;   // il sensore sta davvero mandando dati
    let tiltAttivo = false;
    let tiltInvertito = false;
    let joyScelto = false;
    let neutro = null;           // {r, p}: sterzo e avanti/indietro a telefono fermo
    let campioni = [];
    let filtro = null;
    let finestra = [];           // ultimi 2 secondi di valori grezzi del sensore
    let appoggiato = false;      // telefono piatto o del tutto immobile (sul tavolo, in tasca): non si guida
    let inPausa = false;         // troppi passi di fila senza un nuovo tocco o tasto
    let passiSenzaTocco = 0;

    // La freccetta blu (come quella di Google Maps) invita a piegare in avanti il telefono:
    // si vede solo quando si guida inclinando ed è tutto fermo
    function aggiornaInvito() {
        const area = $('foto-area');
        if (area) {
            area.classList.toggle('invito', !!(tiltAttivo && !timer && !inPausa && !appoggiato));
            area.classList.toggle('in-pausa', inPausa);
        }
    }

    function contaPasso() {
        passiSenzaTocco++;
        const max = MAX_PASSI[fotoVisibile === 'google' ? 'google' : (fotoVisibile === '3d' ? '3d' : 'mapillary')];
        if (passiSenzaTocco >= max) {
            inPausa = true;
            ingresso.tilt = 0; ingresso.tiltF = 0; vel = 0;
            aggiornaIndicatore(0, 0);
            aggiornaInvito();
        }
    }

    // Un tocco o un tasto nuovo = ci sono io: si azzera il conteggio e si riparte dalla pausa
    function riprendi() {
        passiSenzaTocco = 0;
        if (inPausa) { inPausa = false; aggiornaInvito(); }
    }

    function ricentra() {
        neutro = null; campioni = []; filtro = null;
        ingresso.tilt = 0; ingresso.tiltF = 0;
        aggiornaIndicatore(0, 0);
    }

    function aggiornaIndicatore(t, f) {
        const m = $('joy-stick');
        if (!m || !tiltAttivo) return;
        m.style.transform = 'translate(' + (t * 40) + 'px,' + (-clamp(f, -1, 1) * 40) + 'px)';
    }

    function onMovimento(e) {
        const a = e.accelerationIncludingGravity;
        if (!a || a.x == null || a.y == null || a.z == null) return;
        riceviEventi = true;
        const ora = performance.now();
        finestra.push({ t: ora, x: a.x, y: a.y, z: a.z });
        while (finestra.length && ora - finestra[0].t > 2000) finestra.shift();
        // Telefono appoggiato: del tutto immobile da quasi 2 secondi (una mano trema sempre un poco).
        // Se è così non si guida, per non consumare foto.
        let fermo = false;
        if (ora - finestra[0].t > 1800) {
            let r = 0;
            for (const k of ['x', 'y', 'z']) {
                let mn = Infinity, mx = -Infinity;
                for (const f of finestra) { if (f[k] < mn) mn = f[k]; if (f[k] > mx) mx = f[k]; }
                r = Math.max(r, mx - mn);
            }
            fermo = r < 0.15;      // sensore che trema appena: telefono appoggiato (una mano muove di più)
        }
        if (fermo) {
            if (!appoggiato) { appoggiato = true; ricentra(); aggiornaInvito(); }
            return;
        }
        if (appoggiato) { appoggiato = false; aggiornaInvito(); }
        if (inPausa) { ingresso.tilt = 0; ingresso.tiltF = 0; return; }
        const k = IOS ? -1 : 1;                       // su iOS i segni sono opposti
        const gx = k * a.x, gy = k * a.y, gz = k * a.z;
        const ang = (screen.orientation && typeof screen.orientation.angle === 'number') ? screen.orientation.angle : (window.orientation || 0);
        const o = ((ang % 360) + 360) % 360;
        let sx, sy;                                   // gravità secondo lo schermo: destra e alto
        if (o === 90) { sx = -gy; sy = gx; }
        else if (o === 180) { sx = -gx; sy = -gy; }
        else if (o === 270) { sx = gy; sy = -gx; }
        else { sx = gx; sy = gy; }
        let roll = -Math.asin(clamp(sx / 9.81, -1, 1)) * 180 / Math.PI;     // + = destra
        if (tiltInvertito) roll = -roll;
        const pitch = Math.atan2(gz, sy) * 180 / Math.PI;                    // + = parte alta lontana da chi guarda
        if (!filtro) filtro = { r: roll, p: pitch };
        else { filtro.r += (roll - filtro.r) * 0.3; filtro.p += (pitch - filtro.p) * 0.3; }
        if (neutro === null) {
            // La posizione di riposo si prende solo con il telefono in mano e fermo (non mentre lo si prende o lo si muove)
            if (campioni.length && (Math.abs(filtro.r - campioni[0].r) > 4 || Math.abs(filtro.p - campioni[0].p) > 4)) campioni = [];
            campioni.push({ r: filtro.r, p: filtro.p });
            if (campioni.length >= 15) {
                neutro = { r: campioni.reduce((x, c) => x + c.r, 0) / campioni.length, p: campioni.reduce((x, c) => x + c.p, 0) / campioni.length };
            }
            return;
        }
        ingresso.tilt = curvaSterzo(filtro.r - neutro.r);
        ingresso.tiltF = curvaAvanti(filtro.p - neutro.p);
        aggiornaIndicatore(ingresso.tilt, ingresso.tiltF);
        if (ingresso.tilt || ingresso.tiltF) avvia();
    }

    function aggiornaClassi() {
        const area = $('foto-area');
        if (area) {
            area.classList.toggle('con-tilt', tiltAttivo);
            area.classList.toggle('con-joy', joyScelto && !tiltAttivo);
        }
        const b = $('mb-tilt');
        if (b) b.classList.toggle('acceso', tiltAttivo);
        const ct = $('chk-tilt');
        if (ct) ct.checked = tiltAttivo;
        const m = $('joy-stick');
        if (m) m.style.transform = '';
        aggiornaInvito();
        richiediPosiziona();
    }

    // Su iPhone (e in alcuni browser) i sensori chiedono il permesso, e solo dopo un tocco
    async function chiediPermesso() {
        if (window.DeviceMotionEvent && typeof DeviceMotionEvent.requestPermission === 'function') {
            try { return (await DeviceMotionEvent.requestPermission()) === 'granted'; } catch (e) { return false; }
        }
        return true;
    }

    async function impostaTilt(on, senzaPermesso) {
        if (on === tiltAttivo) return true;
        if (on) {
            if (!senzaPermesso && !(await chiediPermesso())) {
                mostraMessaggio('Il telefono non ha dato il permesso per i sensori.', 4000);
                return false;
            }
            ricentra();
            window.addEventListener('devicemotion', onMovimento);
            tiltAttivo = true;
        } else {
            window.removeEventListener('devicemotion', onMovimento);
            tiltAttivo = false;
            ingresso.tilt = 0; ingresso.tiltF = 0;
            neutro = null; campioni = []; filtro = null;
        }
        aggiornaClassi();
        return true;
    }

    /* ---------------- Mappa in un «occhiello» (telefono) ---------------- */
    function mappaGrande() {
        const a = $('app-container');
        return !!a && a.classList.contains('mappa-grande');
    }

    function opzioniMappa() {
        if (!pronto()) return;
        try {
            if (!isMobile()) {
                map.setOptions({ disableDefaultUI: false, streetViewControl: false, gestureHandling: 'auto', keyboardShortcuts: true, clickableIcons: true });
            } else {
                const g = mappaGrande();
                map.setOptions({ disableDefaultUI: !g, streetViewControl: false, gestureHandling: g ? 'greedy' : 'none', keyboardShortcuts: g, clickableIcons: g });
            }
        } catch (e) { /* ignorato */ }
    }

    function centraMappa() {
        if (!pronto()) return;
        try {
            google.maps.event.trigger(map, 'resize');
            const p = markerGiallo && markerGiallo.getPosition ? markerGiallo.getPosition() : null;
            if (p) map.setCenter(p);
            if (isMobile()) map.setZoom(mappaGrande() ? 15 : 17);
        } catch (e) { /* ignorato */ }
    }

    function impostaMappaGrande(g) {
        const app = $('app-container');
        if (!app) return;
        app.classList.toggle('mappa-grande', !!g);
        opzioniMappa();
        if (typeof aggiornaLayout === 'function') aggiornaLayout();
        setTimeout(centraMappa, 350);
    }

    window.comandiMappaPronta = function () {
        opzioniMappa();
        try {
            if (panorama && panorama.addListener) {
                panorama.addListener('pov_changed', () => {
                    if (fotoVisibile === 'google') aggiornaFreccia(panorama.getPov().heading);
                });
            }
        } catch (e) { /* ignorato */ }
        setTimeout(centraMappa, 400);
        try {
            map.addListener('click', () => {
                // Toccato un punto sulla mappa grande: la foto va lì e la mappa torna piccola
                if (mappaGrande() && currentRoutePath.length === 0) setTimeout(() => impostaMappaGrande(false), 300);
            });
        } catch (e) { /* ignorato */ }
    };

    function iniziaMappa() {
        const tocco = $('mappa-tocco'), chiudi = $('mappa-chiudi');
        if (tocco) tocco.addEventListener('click', () => impostaMappaGrande(true));
        if (chiudi) chiudi.addEventListener('click', () => impostaMappaGrande(false));
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && mappaGrande()) impostaMappaGrande(false); });
        if (MOBILE_MQ && MOBILE_MQ.addEventListener) {
            MOBILE_MQ.addEventListener('change', () => {
                const app = $('app-container');
                if (app && !isMobile()) app.classList.remove('mappa-grande');
                opzioniMappa();
                setTimeout(centraMappa, 350);
            });
        }
    }

    function iniziaImpostazioni() {
        const tocco = !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches);
        const sensori = typeof window.DeviceMotionEvent !== 'undefined' && tocco;

        // Joystick sullo schermo: di base sui telefoni, ma solo quando non si guida inclinando
        const salvato = lsGet('molmentet_joy');
        joyScelto = salvato === '1' ? true : salvato === '0' ? false : tocco;
        const chk = $('chk-joy');
        if (chk) {
            chk.checked = joyScelto;
            chk.addEventListener('change', () => {
                joyScelto = chk.checked;
                lsSet('molmentet_joy', joyScelto ? '1' : '0');
                aggiornaClassi();
            });
        }
        aggiornaClassi();

        // Inclinazione: solo dove il telefono ha i sensori
        if (sensori) {
            tiltInvertito = lsGet('molmentet_tilt_inv') === '1';
            const riga = $('riga-tilt'), inv = $('riga-tilt-inv'), cal = $('btn-tilt-calibra'), bt = $('mb-tilt');
            if (riga) riga.style.display = '';
            if (inv) inv.style.display = '';
            if (cal) cal.style.display = '';
            if (bt) bt.style.display = '';
            const cambia = async (on) => {
                const ok = await impostaTilt(on);
                if (ok) lsSet('molmentet_tilt', on ? '1' : '0');
                return ok;
            };
            const ct = $('chk-tilt');
            if (ct) ct.addEventListener('change', async () => { if (!(await cambia(ct.checked))) ct.checked = tiltAttivo; });
            if (bt) bt.addEventListener('click', async () => {
                // Acceso ma il telefono non manda dati: probabilmente serve il permesso, che si chiede con un tocco
                if (tiltAttivo && !riceviEventi) {
                    if (!(await chiediPermesso())) mostraMessaggio('Il telefono non ha dato il permesso per i sensori.', 4000);
                    return;
                }
                await cambia(!tiltAttivo);
            });
            const ci = $('chk-tilt-inv');
            if (ci) {
                ci.checked = tiltInvertito;
                ci.addEventListener('change', () => { tiltInvertito = ci.checked; lsSet('molmentet_tilt_inv', ci.checked ? '1' : '0'); ricentra(); });
            }
            const centra = () => { ricentra(); mostraMessaggio('Ricentrato.', 1500); };
            if (cal) cal.addEventListener('click', centra);
            const jc = $('joy-centra');
            if (jc) jc.addEventListener('click', centra);
            window.addEventListener('orientationchange', ricentra);
            document.addEventListener('visibilitychange', () => { if (document.hidden) ricentra(); });
            // Android: l'inclinazione è accesa di base. Su iPhone si accende col pulsante (serve un tocco per il permesso).
            const volere = lsGet('molmentet_tilt') !== '0';
            if (volere && !IOS) impostaTilt(true, true);
        }

        const chip = $('anno-chip');
        if (chip) chip.addEventListener('click', () => {
            const sh = $('anni-sheet');
            if (sh && sh.style.display !== 'none') chiudiSheet(); else apriSheet();
        });
        const chiudi = $('anni-chiudi');
        if (chiudi) chiudi.addEventListener('click', chiudiSheet);
    }

    // Pausa dopo pochi passi: «Continua», un nuovo tocco o un nuovo tasto fanno ripartire (anche sul computer).
    // Va registrata per prima, così il tocco o il tasto che riparte arriva prima di quello che muove.
    function iniziaPausa() {
        const continua = $('btn-continua');
        if (continua) continua.addEventListener('click', riprendi);
        document.addEventListener('pointerdown', riprendi, true);
        document.addEventListener('keydown', (e) => { if (!e.repeat) riprendi(); }, true);
    }

    /* ---------------- «Inverti senso»: compare da solo quando si è fermi o la strada finisce ---------------- */
    // Per un po' (poi sparisce): quando si sta fermi da qualche secondo, o subito se davanti non si può più andare.
    // Ricompare solo dopo un nuovo movimento (o una nuova fine strada). Toccandolo ci si volta (mezzo giro).
    const FERMO_INVERTI_MS = 3500;        // fermi per tanto: compare
    const DURATA_INVERTI_FERMO_MS = 8000;  // poi sparisce
    const DURATA_INVERTI_FINE_MS = 12000;
    let ultimoMovimento = Date.now();
    let senzaUscita = false;               // davanti non si può andare
    let invertiDa = 0;                     // da quando è visibile (0: no)
    let invertiConsumato = false;          // è comparso ed è sparito: aspetta un nuovo movimento

    function segnaMovimento(spostato) {
        ultimoMovimento = Date.now();
        if (spostato) senzaUscita = false;
        invertiDa = 0;
        invertiConsumato = false;
        aggiornaInverti();
    }

    window.comandiFineStrada = function () {
        senzaUscita = true;
        invertiConsumato = false;
        aggiornaInverti();
    };

    function motivoInverti() {
        if (!pronto() || typeof stradeAttive !== 'function' || !stradeAttive()) return null;   // senza strade si fa come prima
        if (fotoVisibile !== 'mapillary' && fotoVisibile !== '3d') return null;
        if (inPausa || isPlaying || timer) return null;                                          // si sta già camminando
        if (senzaUscita) return 'fine';
        return Date.now() - ultimoMovimento > FERMO_INVERTI_MS ? 'fermo' : null;
    }

    function aggiornaInverti() {
        const area = $('foto-area');
        if (!area) return;
        const motivo = motivoInverti();
        let mostra = false;
        if (!motivo) {
            invertiDa = 0;
        } else if (!invertiConsumato) {
            const ora = Date.now();
            if (!invertiDa) invertiDa = ora;
            mostra = ora - invertiDa < (motivo === 'fine' ? DURATA_INVERTI_FINE_MS : DURATA_INVERTI_FERMO_MS);
            if (!mostra) invertiConsumato = true;
        }
        area.classList.toggle('mostra-inverti', mostra);
    }

    function iniziaInverti() {
        const b = $('btn-inverti');
        if (b) b.addEventListener('click', () => {
            segnaMovimento(true);     // sparisce
            mezzoGiro();
        });
        setInterval(aggiornaInverti, 500);
    }

    function init() {
        iniziaPausa();
        iniziaInverti();
        iniziaJoystick();
        iniziaPulsanti();
        iniziaTastiera();
        iniziaMappa();
        iniziaImpostazioni();
    }
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
    else init();
})();
