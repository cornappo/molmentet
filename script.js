let map, panorama, directionsService, directionsRenderer;
let markerHover, infoWindowHover, markerGiallo;
let markersVerdi = [];
let routeArrows = [];
let currentRoutePath = [];
let allowFreeMovement = false;
let isUpdatingFromMap = false;
let longPressTimer = null;

let playInterval = null;
let currentPathIndex = 0;
let isPlaying = false;
let isDraggingYellowMarker = false;

// Configurazione ricevuta dal server (chiave Google, token Mapillary)
let mapsKey = null;
let mlyToken = null;
let mlyTokenDalServer = false;

// Fonte delle foto: 'google' oppure 'mapillary' (scelta salvata su questo dispositivo)
let fonteFoto = 'google';        // 'google' | 'mapillary' | '3d' (il 3D non si sceglie e non si salva: prende il posto delle foto che mancano)
let fotoVisibile = 'google';     // cosa si vede in questo momento
let fontePrima3D = 'google';     // la fonte di foto da cui si è passati al 3D (ci si torna da soli quando le foto ci sono di nuovo)
let sostituto3D = false;         // il 3D è in vista perché Mapillary qui non ha foto
let fallbackGoogle = false;      // se Mapillary non ha foto, usa Google invece del 3D (di base no: Google costa)
let tokenBoxAperto = false;
let vorreiMapillary = false;     // scelto all'inizio ma il token non c'era ancora

// Calcolo del percorso: 'google' (Directions) oppure 'osm' (OpenStreetMap). Si sceglie a parte dalle foto.
let motorePercorso = 'google';
let osmPolyline = null;          // linea del percorso OpenStreetMap sulla mappa
let routeSeq = 0;                // numero dell'ultimo calcolo: i risultati vecchi vengono ignorati
let percorsoDaGPX = false;       // il percorso viene da un file GPX: non si ricalcola da solo
let posDopoRicalcolo = null;     // dove tenere la foto se si ricalcola solo per cambio di sistema

// Telefono
const MOBILE_MQ = window.matchMedia('(max-width: 800px)');
let modoTappa = !MOBILE_MQ.matches;   // su computer il clic sulla mappa aggiunge una tappa (come prima)
let vistaMobile = 'split';            // split | foto | mappa
let btnTappa = null;

function log(msg) {
    console.log(`[LOG] ${msg}`);
}

function isMobile() {
    return MOBILE_MQ.matches;
}

function lsGet(k) { try { return window.localStorage.getItem(k); } catch (e) { return null; } }
function lsSet(k, v) { try { window.localStorage.setItem(k, v); } catch (e) { /* ignorato */ } }

/* =====================================================================
   LIMITI PER UTENTE
   Servono a non uscire dal gratuito di Google. Contano su questo dispositivo,
   per ogni account Google che entra, al giorno e al mese. Il freno vero e
   proprio resta quello impostato su Google Cloud (quote giornaliere).
   Per cambiare un limite basta modificare i numeri qui sotto.
   ===================================================================== */
const LIMITI = {
    panorami:     { giorno: 120, mese: 900, attesaMs: 400,  nome: 'foto Google Street View' },
    percorsi:     { giorno: 60,  mese: 600, attesaMs: 2000, nome: 'percorsi calcolati' },
    geocodifiche: { giorno: 60,  mese: 600, attesaMs: 800,  nome: 'indirizzi cercati dalla mappa' },
    anteprime:    { giorno: 40,  mese: 300, attesaMs: 1500, nome: 'anteprime Google' },
    // Servizi gratuiti: limiti larghi, servono solo a non abusarne
    osm:          { giorno: 200, mese: 3000, attesaMs: 1500, nome: 'percorsi OpenStreetMap' },
    mapillary:    { giorno: 6000, mese: 60000, attesaMs: 0, nome: 'richieste a Mapillary' }
};
let utenteId = 'anonimo';
const ultimoUso = {};
const memUso = {};

function dataLocale() {
    const d = new Date();
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}
function chiaveG(tipo) { return 'molmentet_uso_' + utenteId + '_g_' + dataLocale() + '_' + tipo; }
function chiaveM(tipo) { return 'molmentet_uso_' + utenteId + '_m_' + dataLocale().slice(0, 7) + '_' + tipo; }
function leggiN(k) {
    const dalDisco = parseInt(lsGet(k) || '0', 10) || 0;
    return Math.max(dalDisco, memUso[k] || 0);
}
function scriviN(k, n) { memUso[k] = n; lsSet(k, String(n)); }

// Restituisce 'ok' (e conta l'uso), 'attesa' (troppo presto) oppure 'limite' (budget finito).
function consumaUso(tipo, opz) {
    opz = opz || {};
    const L = LIMITI[tipo];
    const ora = Date.now();
    if (leggiN(chiaveG(tipo)) >= L.giorno) { avvisoLimite(tipo, 'oggi', L.giorno); return 'limite'; }
    if (leggiN(chiaveM(tipo)) >= L.mese) { avvisoLimite(tipo, 'questo mese', L.mese); return 'limite'; }
    const attesa = (opz.attesaMs != null) ? opz.attesaMs : L.attesaMs;
    if (ultimoUso[tipo] && ora - ultimoUso[tipo] < attesa) {
        if (opz.avvisaAttesa) mostraMessaggio('Un attimo: aspetta un paio di secondi tra una richiesta e l\'altra.');
        return 'attesa';
    }
    ultimoUso[tipo] = ora;
    scriviN(chiaveG(tipo), leggiN(chiaveG(tipo)) + 1);
    scriviN(chiaveM(tipo), leggiN(chiaveM(tipo)) + 1);
    aggiornaUso();
    return 'ok';
}

function avvisoLimite(tipo, quando, tetto) {
    let msg = `Limite raggiunto: ${tetto} ${LIMITI[tipo].nome} ${quando}.`;
    if (tipo === 'panorami') msg += mlyToken ? ' Passo a Mapillary (gratis).' : ' Prova Mapillary (gratis) o riprova più tardi.';
    else msg += ' Riprova più tardi.';
    mostraMessaggio(msg, 6000);
}

function pulisciUsoVecchio() {
    try {
        const prefisso = 'molmentet_uso_' + utenteId + '_';
        const buoni = [chiaveG('x').replace(/x$/, ''), chiaveM('x').replace(/x$/, '')];
        const da = [];
        for (let i = 0; i < window.localStorage.length; i++) {
            const k = window.localStorage.key(i);
            if (k && k.indexOf(prefisso) === 0 && !buoni.some(b => k.indexOf(b) === 0)) da.push(k);
        }
        da.forEach(k => window.localStorage.removeItem(k));
    } catch (e) { /* ignorato */ }
}

function aggiornaUso() {
    const el = document.getElementById('uso-oggi');
    if (!el) return;
    const p = ['panorami', 'percorsi'].map(t => `${LIMITI[t].nome}: ${leggiN(chiaveG(t))}/${LIMITI[t].giorno}`);
    el.textContent = 'Oggi: ' + p.join(' · ');
}

/* ===================================================================== */

let toastTimer = null, ultimoMsg = '', ultimoMsgT = 0;
function mostraMessaggio(txt, ms) {
    const ora = Date.now();
    if (txt === ultimoMsg && ora - ultimoMsgT < 6000) return;
    ultimoMsg = txt; ultimoMsgT = ora;
    const t = document.getElementById('toast');
    if (!t) return;
    t.textContent = txt;
    t.style.display = 'block';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.style.display = 'none'; }, ms || 4500);
}

function mostraMessaggioFoto(txt) {
    const el = document.getElementById('foto-msg');
    if (!el) return;
    el.textContent = txt;
    el.style.display = 'block';
}
function nascondiMessaggioFoto() {
    const el = document.getElementById('foto-msg');
    if (el) el.style.display = 'none';
}

/* ===== Pannello laterale ===== */
function sidebarAperta() {
    return !document.getElementById('sidebar').classList.contains('collapsed');
}

function impostaSidebar(aperta) {
    const sidebar = document.getElementById('sidebar');
    sidebar.classList.toggle('collapsed', !aperta);
    const icona = document.getElementById('toggle-icon-symbol');
    if (icona) icona.textContent = aperta ? 'chevron_left' : 'chevron_right';
    log(aperta ? 'Pannello laterale aperto.' : 'Pannello laterale chiuso.');
    aggiornaLayout();
}

function toggleSidebar() {
    const b = document.getElementById('mb-percorso');
    if (b) b.classList.remove('suggerisci');
    impostaSidebar(!sidebarAperta());
}

// Dopo un cambio di dimensioni, Google e Mapillary devono ricalcolare la loro area.
function aggiornaLayout() {
    setTimeout(() => {
        try {
            if (map && window.google && google.maps) {
                const c = map.getCenter();
                google.maps.event.trigger(map, 'resize');
                if (c) map.setCenter(c);
            }
            if (panorama && window.google && google.maps) google.maps.event.trigger(panorama, 'resize');
            if (mlyViewer) mlyViewer.resize();
        } catch (e) { /* ignorato */ }
    }, 320);
}

/* ===== Vista su telefono ===== */
const VISTE = {
    split: { icona: 'view_agenda', testo: 'Mappa+foto' },
    foto:  { icona: 'photo_camera', testo: 'Solo foto' },
    mappa: { icona: 'map', testo: 'Solo mappa' }
};

function cambiaVistaMobile() {
    const ordine = ['split', 'foto', 'mappa'];
    vistaMobile = ordine[(ordine.indexOf(vistaMobile) + 1) % ordine.length];
    applicaVista();
}

function applicaVista() {
    const app = document.getElementById('app-container');
    app.classList.remove('vista-split', 'vista-foto', 'vista-mappa');
    app.classList.add('vista-' + vistaMobile);
    const b = document.getElementById('mb-vista');
    if (b) {
        b.querySelector('.material-icons').textContent = VISTE[vistaMobile].icona;
        b.querySelector('small').textContent = VISTE[vistaMobile].testo;
    }
    aggiornaLayout();
}

function impostaModoTappa(attivo) {
    modoTappa = attivo;
    if (btnTappa) {
        btnTappa.classList.toggle('attivo', attivo);
        btnTappa.textContent = attivo ? '📍 Tocca la mappa…' : '＋ Tappa';
    }
}

/* ===== Accesso ===== */
// Inizializzazione Google Identity Services (Login) al caricamento della pagina
window.onload = function () {
    if (typeof google !== 'undefined' && google.accounts) {
        google.accounts.id.initialize({
            client_id: "936267332054-ao5n6m8hotub832j6elepaju5j2b7qiq.apps.googleusercontent.com",
            callback: handleCredentialResponse
        });
        renderGoogleButton();
    }
    if (MOBILE_MQ.addEventListener) {
        MOBILE_MQ.addEventListener('change', () => {
            if (!MOBILE_MQ.matches) impostaModoTappa(true);
            else impostaModoTappa(false);
            aggiornaLayout();
        });
    }
};

function renderGoogleButton() {
    const buttonDiv = document.getElementById("google-login-btn-container");
    if (buttonDiv) {
        buttonDiv.style.display = "block";
        google.accounts.id.renderButton(buttonDiv, { theme: "outline", size: "large", width: "100%" });
    }
}

function handleCredentialResponse(response) {
    try {
        const payload = JSON.parse(atob(response.credential.split('.')[1]));
        log(`Utente autenticato con successo: ${payload.name} (${payload.email})`);
        utenteId = String(payload.sub || 'anonimo');
        pulisciUsoVecchio();

        // Sblocca l'interfaccia nascondendo il login e mostrando l'app con display flex
        document.getElementById("login-screen").style.display = "none";
        document.getElementById("app-container").style.display = "flex";

        const userInfo = document.getElementById("user-info");
        userInfo.style.display = "flex";
        userInfo.innerHTML = '';
        const nome = document.createElement('span');
        nome.textContent = '👤 ';
        const b = document.createElement('b');
        b.textContent = payload.name || '';
        nome.appendChild(b);
        const esci = document.createElement('button');
        esci.className = 'logout-btn';
        esci.textContent = 'Esci';
        esci.setAttribute('style', 'background:#d93025; color:white; border:none; padding:6px 10px; border-radius:4px; cursor:pointer;');
        esci.onclick = eseguiLogout;
        userInfo.appendChild(nome);
        userInfo.appendChild(esci);

        // Su telefono la foto è a tutto schermo (il pannello si apre con «Percorso»)
        impostaSidebar(!isMobile());
        applicaVista();

        // Preferenze salvate su questo dispositivo: foto e percorso si scelgono separatamente
        fonteFoto = lsGet('molmentet_fonte') === 'mapillary' ? 'mapillary' : 'google';
        motorePercorso = lsGet('molmentet_percorso') === 'osm' ? 'osm' : 'google';
        fallbackGoogle = lsGet('molmentet_fallback') === '1';   // di base il posto delle foto che mancano lo prende il 3D
        document.getElementById('chk-fallback').checked = fallbackGoogle;
        aggiornaUso();

        // La prima volta si sceglie il sistema; Google Maps parte dopo la scelta (e solo dopo il login autorizzato)
        if (lsGet('molmentet_scelta_fatta')) {
            inizializzaConfigurazioneMaps();
        } else {
            mostraSceltaIniziale();
        }
    } catch (e) {
        console.error("Errore decodifica token", e);
        document.getElementById("login-error").innerText = "Errore durante l'autenticazione.";
    }
}

/* ===== Schermata iniziale: Google oppure Mapillary + OpenStreetMap ===== */
function mostraSceltaIniziale() {
    const el = document.getElementById('scelta-fonte');
    if (el) el.style.display = 'flex';
}

function sceglieSistemaIniziale(sistema) {
    if (sistema === 'mapillary') {
        fonteFoto = 'mapillary';
        motorePercorso = 'osm';
    } else {
        fonteFoto = 'google';
        motorePercorso = 'google';
    }
    lsSet('molmentet_fonte', fonteFoto);
    lsSet('molmentet_percorso', motorePercorso);
    lsSet('molmentet_scelta_fatta', '1');
    const el = document.getElementById('scelta-fonte');
    if (el) el.style.display = 'none';
    aggiornaUIFoto();
    inizializzaConfigurazioneMaps();
}

function eseguiLogout() {
    google.accounts.id.disableAutoSelect();
    document.getElementById("app-container").style.display = "none";
    document.getElementById("login-screen").style.display = "flex";
    document.getElementById("login-error").innerText = "";
    renderGoogleButton();
    log("Disconnessione effettuata.");
}

function inizializzaConfigurazioneMaps() {
    if (map) return;
    fetch('/api/config')
        .then(res => res.json())
        .then(data => {
            if (!data || !data.apiKey) throw new Error('chiave Google mancante');
            mapsKey = data.apiKey;
            if (data.mapillaryToken) {
                mlyToken = data.mapillaryToken;
                mlyTokenDalServer = true;
            } else {
                mlyToken = lsGet('molmentet_mly_token') || null;
            }
            // Scelto Mapillary ma senza token: si parte con Google e poi si chiede il token
            if (fonteFoto === 'mapillary' && !mlyToken) { fonteFoto = 'google'; vorreiMapillary = true; }
            fotoVisibile = fonteFoto;
            aggiornaUIFoto();

            const script = document.createElement('script');
            script.src = `https://maps.googleapis.com/maps/api/js?key=${data.apiKey}&libraries=places,geometry`;
            script.async = true;
            script.defer = true;
            script.onload = initMap;
            document.head.appendChild(script);
        })
        .catch(err => {
            console.error("Errore caricamento configurazione:", err);
            mostraMessaggio('Non riesco a caricare la configurazione. Ricarica la pagina.', 6000);
        });
}

function initMap() {
    // Punto di partenza: viale Volontari della Libertà a Udine (una strada dritta)
    const udine = { lat: 46.0717, lng: 13.2347 };
    map = new google.maps.Map(document.getElementById("map"), {
        center: udine,
        zoom: 15,
        streetViewControl: false
    });

    const opzioniPano = { pov: { heading: 34, pitch: 10 } };
    // Con Mapillary scelto non si carica nessuna foto Google all'avvio.
    if (fonteFoto === 'google' && consumaUso('panorami', { attesaMs: 0 }) === 'ok') {
        opzioniPano.position = udine;
    }
    panorama = new google.maps.StreetViewPanorama(document.getElementById("pano"), opzioniPano);

    map.setStreetView(panorama);

    directionsService = new google.maps.DirectionsService();
    directionsRenderer = new google.maps.DirectionsRenderer({ map: map, suppressMarkers: true });

    markerHover = new google.maps.Marker({
        map: null,
        icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 6,
            fillColor: "#ea4335",
            fillOpacity: 1,
            strokeColor: "#ffffff",
            strokeWeight: 1.5
        }
    });

    infoWindowHover = new google.maps.InfoWindow();

    // Pulsante «＋ Tappa» sulla mappa (si vede solo su telefono)
    btnTappa = document.createElement('button');
    btnTappa.type = 'button';
    btnTappa.className = 'map-tappa-btn';
    btnTappa.onclick = () => {
        if (!modoTappa && currentRoutePath.length === 0) {
            mostraMessaggio('Prima scegli partenza e arrivo: poi puoi aggiungere tappe.', 4000);
            return;
        }
        impostaModoTappa(!modoTappa);
    };
    map.controls[google.maps.ControlPosition.LEFT_TOP].push(btnTappa);
    impostaModoTappa(modoTappa);

    map.addListener("mousedown", (event) => avviaTimerAnteprima(event.latLng));
    map.addListener("touchstart", (event) => {
        if (event.latLng) avviaTimerAnteprima(event.latLng);
    });

    map.addListener("dragstart", () => {
        cancellaTimerAnteprima();
        chiudiAnteprima();
        fermaRiproduzione();
    });

    map.addListener("dragend", () => {
        const center = map.getCenter();
        if (center && !isDraggingYellowMarker) {
            if (fonteFoto === 'google') {
                if (consumaUso('panorami', { attesaMs: 0 }) !== 'ok') { gestisciLimitePanorami(center); return; }
                const svService = new google.maps.StreetViewService();
                svService.getPanorama({ location: center, radius: 100 }, (data, status) => {
                    if (status === "OK") {
                        isUpdatingFromMap = true;
                        panorama.setPosition(data.location.latLng);
                        isUpdatingFromMap = false;
                        aggiornaIndicePercorsoPiuVicino(data.location.latLng);
                    }
                });
            } else {
                aggiornaIndicePercorsoPiuVicino(center);
                isUpdatingFromMap = true;
                setFotoPos(center);
                isUpdatingFromMap = false;
            }
        }
    });

    map.addListener("click", (event) => {
        cancellaTimerAnteprima();
        chiudiAnteprima();
        // Senza un percorso il clic porta la foto in quel punto; con un percorso, su computer, aggiunge una tappa.
        if (modoTappa && currentRoutePath.length > 0) {
            aggiungiTappaDaClick(event.latLng);
            if (isMobile()) impostaModoTappa(false);
        } else {
            vaiAlPunto(event.latLng);
            if (isMobile() && modoTappa) impostaModoTappa(false);
        }
    });

    map.addListener("dblclick", (event) => {
        cancellaTimerAnteprima();
        chiudiAnteprima();
        fermaRiproduzione();
        allowFreeMovement = true;
        if (fonteFoto === 'google') {
            if (consumaUso('panorami', { attesaMs: 0 }) !== 'ok') { gestisciLimitePanorami(event.latLng); return; }
            const svService = new google.maps.StreetViewService();
            svService.getPanorama({ location: event.latLng, radius: 100 }, (data, status) => {
                if (status === "OK") {
                    isUpdatingFromMap = true;
                    panorama.setPosition(data.location.latLng);
                    isUpdatingFromMap = false;
                }
            });
        } else {
            setFotoPos(event.latLng);
        }
    });

    panorama.addListener("position_changed", () => {
        if (fotoVisibile !== 'google') return;
        gestisciPosizione(panorama.getPosition(), 'google');
    });

    setupAutocomplete("origin-input", "check-origin");
    setupAutocomplete("destination-input", "check-dest");
    creaControlliPlayPausaUI();
    aggiornaUIFoto();
    if (typeof window.comandiMappaPronta === 'function') window.comandiMappaPronta();

    // Si parte senza percorso: mappa e foto su viale Volontari della Libertà, a Udine. Il percorso si sceglie quando serve.
    aggiornaStatoComandi();
    if (fonteFoto === 'mapillary') setFotoPos(new google.maps.LatLng(udine.lat, udine.lng), { forza: true });
    if (vorreiMapillary) {
        vorreiMapillary = false;
        impostaFonteFoto('mapillary');   // senza token apre il campo per incollarlo
    }
    log("Mappa e servizi inizializzati con successo.");
}

// Aggiorna il pallino giallo, il centro mappa e la direzione quando la foto cambia posizione.
// 'sorgente' è 'google' oppure 'mapillary'.
// opz.tieniIndice: la posizione è quella che qualcun altro ha già chiesto (Play, pallino, clic): l'indice
// sul percorso lo ha già messo chi l'ha chiesta, e quando la foto arriva non va rimesso indietro.
function gestisciPosizione(posIn, sorgente, opz) {
    let pos = posIn;
    if (!pos) return;

    if (currentRoutePath.length > 0 && !allowFreeMovement) {
        let closestPoint = trovaPuntoPiuVicinoSulPercorso(pos, !!(opz && opz.tieniIndice));
        if (closestPoint) pos = closestPoint;
    }

    if (!markerGiallo) {
        markerGiallo = new google.maps.Marker({
            position: pos,
            map: map,
            draggable: true,
            icon: {
                path: google.maps.SymbolPath.CIRCLE,
                scale: 13,
                fillColor: "#fbbc04",
                fillOpacity: 1,
                strokeColor: "#ffffff",
                strokeWeight: 2.5
            },
            title: "Trascina il pallino lungo il percorso"
        });

        markerGiallo.addListener("dragstart", () => {
            isDraggingYellowMarker = true;
            fermaRiproduzione();
            pallinoPrima = markerGiallo.getPosition();      // se qui attorno non ci sono strade, il pallino torna lì
            precaricaStrade(pallinoPrima);
        });

        markerGiallo.addListener("drag", (event) => {
            if (currentRoutePath.length > 0) {
                let closest = trovaPuntoPiuVicinoSulPercorso(event.latLng, true);
                if (closest && google.maps.geometry.spherical.computeDistanceBetween(event.latLng, closest) <= DISTANZA_AGGANCIO_M) {
                    markerGiallo.setPosition(closest);
                    isUpdatingFromMap = true;
                    setFotoPos(closest);
                    isUpdatingFromMap = false;
                    aggiornaIndicePercorsoPiuVicino(closest);
                    mostraArrivo(null);
                    return;
                }
            }
            // Senza percorso (o lontano da esso): un punto ciano mostra la strada dove il pallino atterrerà
            mostraArrivoStrade(event.latLng);
        });

        // Dove lo si lascia, lì si è: come con un clic sulla mappa (vicino al percorso si aggancia, lontano si va liberi)
        markerGiallo.addListener("dragend", (event) => {
            isDraggingYellowMarker = false;
            if (event && event.latLng) vaiAlPunto(event.latLng);
        });
    } else {
        if (!isDraggingYellowMarker) markerGiallo.setPosition(pos);
        markerGiallo.setMap(map);
    }

    if (!isUpdatingFromMap && !isDraggingYellowMarker) {
        map.setCenter(pos);
    }

    if (sorgente === 'google' && currentRoutePath.length > 0 && !allowFreeMovement) {
        allineaStreetViewAllaStrada(pos);
    }
    if (typeof window.comandiPosizioneCambiata === 'function') window.comandiPosizioneCambiata();
}

/* ===== Foto della strada: Google o Mapillary ===== */

// Unico punto da cui l'app porta la foto in una posizione.
function setFotoPos(latLng, opz) {
    opz = opz || {};
    if (fonteFoto === '3d') { vaiA3D(latLng, opz); return; }
    if (fonteFoto === 'google') {
        const r = consumaUso('panorami', { attesaMs: opz.forza ? 0 : undefined });
        if (r === 'attesa') return;
        if (r === 'limite') { gestisciLimitePanorami(latLng); return; }
        mostraFotoGoogle();
        panorama.setPosition(latLng);
        return;
    }
    mapillaryVaA(latLng, opz);
}

// Budget delle foto Google finito: se c'è Mapillary si passa lì, altrimenti ci si ferma.
function gestisciLimitePanorami(latLng) {
    fermaRiproduzione();
    if (mlyToken && fonteFoto === 'google') {
        impostaFonteFoto('mapillary', { silenzioso: true });
        if (latLng) mapillaryVaA(latLng);
    }
}

function mostraFotoGoogle() {
    fotoVisibile = 'google';
    const area = document.getElementById('foto-area');
    area.classList.remove('mostra-mly', 'mostra-3d');
    area.classList.add('mostra-google');
    aggiornaChip();
    if (typeof window.comandiFotoCambiata === 'function') window.comandiFotoCambiata();
}

function mostraFotoMapillary() {
    fotoVisibile = 'mapillary';
    const area = document.getElementById('foto-area');
    area.classList.remove('mostra-google', 'mostra-3d');
    area.classList.add('mostra-mly');
    aggiornaChip();
}

function mostraFoto3D() {
    fotoVisibile = '3d';
    const area = document.getElementById('foto-area');
    area.classList.remove('mostra-google', 'mostra-mly');
    area.classList.add('mostra-3d');
    aggiornaChip();
    if (typeof window.comandiFotoCambiata === 'function') window.comandiFotoCambiata();
}

function aggiornaChip() {
    const t = document.getElementById('foto-chip-txt');
    if (!t) return;
    if (fonteFoto === '3d') t.textContent = sostituto3D ? '3D (qui Mapillary non ha foto)' : '3D ricostruito';
    else if (fonteFoto === 'google') t.textContent = 'Google Street View';
    else if (fotoVisibile === 'mapillary') t.textContent = 'Mapillary';
    else t.textContent = 'Google (qui Mapillary non ha foto)';
}

function aggiornaUIFoto() {
    const sg = document.getElementById('seg-google');
    const sm = document.getElementById('seg-mly');
    // Quando il 3D prende il posto delle foto, la fonte scelta resta quella di prima
    const scelta = fonteFoto === '3d' ? fontePrima3D : fonteFoto;
    if (sg) sg.classList.toggle('attivo', scelta === 'google');
    if (sm) sm.classList.toggle('attivo', scelta === 'mapillary');
    const box = document.getElementById('mly-token-box');
    if (box) box.style.display = (!mlyTokenDalServer && (tokenBoxAperto || (fonteFoto === 'mapillary' && !mlyToken))) ? 'flex' : 'none';
    const nota = document.getElementById('foto-nota');
    if (nota) {
        if (fonteFoto === '3d') nota.textContent = '3D ricostruito al posto delle foto che qui mancano, non sono foto: terreno © Mapterhorn (Copernicus 30 m, in Italia INGV 10 m), edifici © collaboratori OpenStreetMap, colori Sentinel-2 © EOX (solo uso non commerciale). Gratis, nessun costo Google.';
        else if (fonteFoto === 'mapillary') nota.textContent = 'Foto © Mapillary, licenza CC BY-SA. Gratis, nessun costo Google.';
        else if (mlyToken) nota.textContent = 'Le foto Google contano nel limite giornaliero. Mapillary è gratis.';
        else nota.textContent = 'Per usare Mapillary serve il token gratuito (vedi sotto dopo aver toccato «Mapillary»).';
    }
    // Calcolo del percorso: interruttore, nota e tasto bici (c'è solo con OpenStreetMap)
    const pg = document.getElementById('perc-google');
    const po = document.getElementById('perc-osm');
    if (pg) pg.classList.toggle('attivo', motorePercorso === 'google');
    if (po) po.classList.toggle('attivo', motorePercorso === 'osm');
    const notaP = document.getElementById('percorso-nota');
    if (notaP) {
        notaP.textContent = motorePercorso === 'osm'
            ? 'Percorso OpenStreetMap: segue anche stradine, piste ciclabili e sentieri. © collaboratori OpenStreetMap. Gratis.'
            : 'Percorso Google: conta nel limite giornaliero dei percorsi.';
    }
    const bici = document.querySelector('.travel-mode-btn[data-mode="BICYCLING"]');
    if (bici) bici.style.display = motorePercorso === 'osm' ? '' : 'none';
    aggiornaChip();
    aggiornaUso();
}

// Cambia il sistema di calcolo del percorso (Google oppure OpenStreetMap) e, se c'è già un percorso, lo rifà.
function impostaMotorePercorso(m, opz) {
    opz = opz || {};
    if (m !== 'google' && m !== 'osm') return;
    if (m === motorePercorso && !opz.forza) return;
    motorePercorso = m;
    lsSet('molmentet_percorso', m);
    // La bici esiste solo con OpenStreetMap: tornando a Google si passa all'auto
    if (m === 'google' && document.getElementById('travel-mode').value === 'BICYCLING') {
        impostaModoViaggioUI('DRIVING');
    }
    aggiornaUIFoto();
    mostraMessaggio(m === 'osm' ? 'Percorso: OpenStreetMap' : 'Percorso: Google', 2500);
    if (map) ricalcolaPercorsoMantenendoPosizione();
}

function impostaModoViaggioUI(mode) {
    document.getElementById('travel-mode').value = mode;
    document.querySelectorAll('.travel-mode-btn').forEach(b => b.classList.toggle('active', b.getAttribute('data-mode') === mode));
}

function ricalcolaPercorsoMantenendoPosizione() {
    if (percorsoDaGPX) return;
    const o = document.getElementById('origin-input').value.trim();
    const d = document.getElementById('destination-input').value.trim();
    if (!o || !d) return;
    const p = posizioneCorrente();
    posDopoRicalcolo = p ? { p: p, t: Date.now() } : null;
    calcolaPercorso();
}

function posizioneCorrente() {
    if (markerGiallo && markerGiallo.getPosition()) return markerGiallo.getPosition();
    if (currentRoutePath.length > 0) return currentRoutePath[0];
    return map ? map.getCenter() : null;
}

function impostaFonteFoto(f, opz) {
    opz = opz || {};
    if (f === 'mapillary' && !mlyToken) {
        tokenBoxAperto = true;
        aggiornaUIFoto();
        mostraMessaggio('Per usare Mapillary serve il token: incollalo nel riquadro «Foto della strada».', 6000);
        if (isMobile() && !sidebarAperta()) impostaSidebar(true);
        const campo = document.getElementById('mly-token');
        if (campo) campo.focus();
        return;
    }
    if (f === fonteFoto && !opz.forza) return;
    const era3D = fonteFoto === '3d';
    if (f === '3d' && !era3D) fontePrima3D = fonteFoto;
    if (f !== '3d') { sostituto3D = false; non3DTornareDa = null; }      // chi sceglie le foto a mano ha deciso lui
    fonteFoto = f;
    // La vista 3D non si ricorda per la prossima volta: all'avvio si riparte dalle foto
    if (f !== '3d') lsSet('molmentet_fonte', f);
    fermaRiproduzione();
    if (era3D && window.vista3d) window.vista3d.attiva(false);
    aggiornaUIFoto();
    if (f === '3d') {
        mostraMessaggio('Vista 3D ricostruita (non sono foto)', 3000);
    } else if (!opz.silenzioso) {
        mostraMessaggio(f === 'mapillary' ? 'Foto: Mapillary' : 'Foto: Google Street View', 2500);
    } else {
        mostraMessaggio('Foto Google finite: passo a Mapillary (gratis).', 6000);
    }
    const p = posizioneCorrente();
    if (!map || !p) return;
    if (f === '3d') {
        entra3D(p);
    } else if (f === 'google') {
        const r = consumaUso('panorami', { attesaMs: 0 });
        if (r === 'ok') {
            mostraFotoGoogle();
            nascondiMessaggioFoto();
            panorama.setPosition(p);
        } else if (era3D) {
            // Foto Google finite per oggi: si resta nel 3D
            fonteFoto = '3d';
            if (window.vista3d) window.vista3d.attiva(true);
            aggiornaUIFoto();
            mostraMessaggio('Le foto Google di oggi sono finite: resto nel 3D.', 5000);
        }
    } else if (!opz.silenzioso) {
        eseguiMapillaryVaA(p);
    }
}

// Il bollino sulla foto cambia fonte. Con il 3D al posto delle foto che mancano non c'è niente da cambiare:
// si torna alle foto da soli appena ci sono.
function cambiaFonteFoto() {
    if (fonteFoto === '3d') {
        if (sostituto3D) { mostraMessaggio('Qui Mapillary non ha foto: torno alle foto da solo appena ce ne sono.', 4000); return; }
        impostaFonteFoto(fontePrima3D === 'mapillary' ? 'mapillary' : 'google');
    } else {
        impostaFonteFoto(fonteFoto === 'google' ? 'mapillary' : 'google');
    }
}

/* ===== Strade di OpenStreetMap: frecce e passi nascono da qui, la foto o il 3D stanno sotto ===== */
// Le frecce, i passi avanti e indietro, il Play senza percorso e il cammino nel 3D seguono le strade possibili
// di OpenStreetMap, come se Mapillary non esistesse. Sotto compare la foto se c'è, altrimenti il 3D, altrimenti
// niente: si cammina lo stesso. Se le strade non si riescono a scaricare l'app fa come prima (foto vicine).
// Interruttore: localStorage molmentet_strade = '0' (o window.STRADE_OSM = false).
const PASSO_STRADA_M = 12;
let mlyHeadingProssimo;             // direzione di marcia con cui scegliere la foto del prossimo setFotoPos
let ultimoPassoConStrade = false;
let guida3D = [];                   // tratto di strada attorno alla vista 3D, per camminarci sopra
let guida3DSeq = 0;
let ultimaGuida3D = 0;
let guida3DAvantiM = 0;             // quanta strada c'è davanti, nel tratto preparato

function stradeAttive() {
    return !!(window.stradeOSM && window.STRADE_OSM !== false && lsGet('molmentet_strade') !== '0');
}

// Strade attorno a un punto e punto delle strade più vicino (entro 40 m): { g, snap } oppure null.
async function stradeQui(latLng) {
    if (!stradeAttive() || !latLng) return null;
    const lat = typeof latLng.lat === 'function' ? latLng.lat() : latLng.lat;
    const lng = typeof latLng.lng === 'function' ? latLng.lng() : latLng.lng;
    let g = null;
    try { g = await window.stradeOSM.carica(lat, lng); } catch (e) { g = null; }
    if (!g) return null;
    const snap = window.stradeOSM.aggancia(g, lat, lng, 40);
    return snap ? { g: g, snap: snap } : null;
}
window.stradeQui = stradeQui;

// Un passo di PASSO_STRADA_M lungo la strada. verso: 1 avanti, -1 indietro (rispetto a dove si guarda).
// opz.dir: direzione di marcia; opz.freccia: una direzione scelta con una freccia.
// Ritorna true (fatto), false (di là la strada non va o è finita) o undefined (strade non disponibili: si fa come prima).
async function passoStrada(verso, opz) {
    opz = opz || {};
    const q = await stradeQui(posizioneCorrente());
    if (!q) return undefined;
    const SO = window.stradeOSM;
    const lista = SO.direzioni(q.g, q.snap);
    if (!lista.length) return undefined;
    let d;
    if (opz.freccia) {
        d = SO.scegliDirezione(lista, opz.freccia.dir, 40);      // la freccia può essere un po' vecchia: si rifà il conto da qui
    } else {
        let dir = opz.dir;
        if (dir == null) {
            const sg = await direzioneSguardo();
            dir = sg != null ? sg : (ultimaMarcia != null ? ultimaMarcia : 0);
        }
        if (verso < 0) dir = (dir + 180) % 360;
        d = SO.scegliDirezione(lista, dir, 100);
    }
    if (!d) return false;
    const r = SO.passo(q.g, d, PASSO_STRADA_M);
    if (SO.distM({ lat: q.snap.lat, lng: q.snap.lng }, r) < 1.5) return false;
    ultimaMarcia = r.marcia;
    const nuova = new google.maps.LatLng(r.lat, r.lng);
    if (currentRoutePath.length > 0) allowFreeMovement = true;     // si è lasciato il percorso: guidano le strade
    // il pallino e la mappa vanno subito, anche se la foto tarda o non c'è: si cammina lo stesso
    if (markerGiallo && markerGiallo.setPosition && !isDraggingYellowMarker) markerGiallo.setPosition(nuova);
    if (map && map.setCenter) map.setCenter(nuova);
    isUpdatingFromMap = true;
    setFotoPos(nuova, { forza: true, dir: r.marcia });
    isUpdatingFromMap = false;
    return true;
}

// Tocco su una freccia delle strade
async function passoFreccia(d) {
    if (passoInCorso || !d) return;
    passoInCorso = true;
    try {
        if (isPlaying) fermaRiproduzione();
        if (fotoVisibile === '3d') {
            await preparaGuida3D(window.vista3d.posizione(), null, d);
            if (typeof animaAvanzamento === 'function') animaAvanzamento(1);
            return;
        }
        const s = await passoStrada(1, { freccia: d });
        if (s) { if (typeof animaAvanzamento === 'function') animaAvanzamento(1); }
        else if (s === false) mostraMessaggio('Da qui non si può andare in quella direzione.', 3000);
    } catch (e) {
        mostraMessaggio((e && e.userMsg) || 'Non riesco a muovermi.', 3500);
    } finally {
        passoInCorso = false;
    }
}
window.passoFreccia = passoFreccia;

// Il tratto di strada attorno alla vista 3D (da 200 m dietro a 400 m avanti, nella direzione data),
// per camminarci sopra: gli incroci si passano dritti, per svoltare si tocca la freccia.
// freccia: una direzione scelta con una freccia (si svolta lì).
async function preparaGuida3D(pos, dir, freccia) {
    if (!stradeAttive() || !pos || !window.vista3d) return;
    const mio = ++guida3DSeq;
    ultimaGuida3D = Date.now();
    const q = await stradeQui(pos);
    if (mio !== guida3DSeq) return;
    if (!q) { guida3D = []; return; }
    const SO = window.stradeOSM;
    const lista = SO.direzioni(q.g, q.snap);
    if (!lista.length) { guida3D = []; return; }
    const guarda = typeof dir === 'number' ? dir : window.vista3d.direzione();
    const d = freccia ? SO.scegliDirezione(lista, freccia.dir, 40) : SO.scegliDirezione(lista, guarda, 100);
    // In fondo a una strada che finisce, guardando oltre la fine: si resta sul tratto che c'è (non si esce dalla strada)
    if (!d) { guida3DAvantiM = 0; return; }
    const tr = SO.tratto(q.g, d, 400, 200, 8);
    if (tr.punti.length < 2) { guida3D = []; return; }
    guida3D = tr.punti.map((p) => new google.maps.LatLng(p.lat, p.lng));
    // la vista si rimette sulla strada, rivolta in avanti
    const i = Math.min(tr.i, tr.punti.length - 2);
    const a = tr.punti[i], b = tr.punti[i + 1];
    guida3DAvantiM = 0;
    for (let k = i; k < tr.punti.length - 1; k++) guida3DAvantiM += SO.distM(tr.punti[k], tr.punti[k + 1]);
    window.vista3d.vaiA(a.lat, a.lng, SO.rotta(a, b), {});
    sincronizza3D({ lat: a.lat, lng: a.lng }, { centra: false });
}

// Il percorso su cui cammina il 3D: quello vero, o il tratto di strada, o niente (si va dritti)
function percorsoGuida3D() {
    if (inModoPercorso3D()) return currentRoutePath;
    return guida3D.length > 1 ? guida3D : null;
}

/* ===== Vista 3D ricostruita (vista3d.js): terreno ed edifici, non foto ===== */
// Si vede solo dove Mapillary non ha foto: l'app ci passa da sola e torna alle foto appena ci sono di nuovo.
// La navigazione segue la mappa: con un percorso si va lungo il percorso, senza si va dritti dove si guarda.
const METRI_PER_PASSO_3D = 10;     // la pausa conta un «passo» ogni 10 metri
let ultimoCentro3D = 0;

async function entra3D(p, dirData) {
    if (!window.vista3d) { mostraMessaggio('La vista 3D non si è caricata: ricarica la pagina.', 6000); return; }
    const dir = typeof dirData === 'number' ? dirData : await direzioneSguardo();
    if (fonteFoto !== '3d') return;            // nel frattempo si è cambiato idea
    mostraFoto3D();
    window.vista3d.attiva(true);
    vaiA3D(p, { forza: true, subito: true, dir: dir == null ? undefined : dir });
}

function inModoPercorso3D() {
    return currentRoutePath.length > 1 && !allowFreeMovement;
}

// Porta la vista 3D in un punto (scelto sulla mappa, pallino trascinato, cambio di fonte...)
function vaiA3D(latLng, opz) {
    opz = opz || {};
    if (!window.vista3d || !latLng) return;
    let pos = latLng;
    let dir = opz.dir;
    if (inModoPercorso3D()) {
        const vicino = trovaPuntoPiuVicinoSulPercorso(latLng);
        if (vicino) pos = vicino;
        const d = direzioneRottaIn(pos);
        if (typeof d === 'number') dir = d;
    }
    if (fotoVisibile !== '3d') mostraFoto3D();
    window.vista3d.attiva(true);
    const lat = typeof pos.lat === 'function' ? pos.lat() : pos.lat;
    const lng = typeof pos.lng === 'function' ? pos.lng() : pos.lng;
    window.vista3d.vaiA(lat, lng, dir, { subito: !!opz.subito });
    sincronizza3D({ lat: lat, lng: lng }, { centra: !isUpdatingFromMap });
    // senza percorso, camminano sulle strade di OpenStreetMap: si prepara il tratto di strada qui
    if (!inModoPercorso3D()) {
        guida3D = [];
        preparaGuida3D({ lat: lat, lng: lng }, typeof dir === 'number' ? dir : window.vista3d.direzione());
    }
}

// Velocità di base (metri al secondo) con il joystick a fondo scala normale: dipende dal mezzo del percorso
function velocitaBase3D() {
    if (!inModoPercorso3D()) return 3;       // senza percorso si cammina svelti
    const el = document.getElementById('travel-mode');
    const m = el ? el.value : 'DRIVING';
    return m === 'BICYCLING' ? 7 : (m === 'WALKING' ? 3 : 14);
}

// Cammina di 'metri' (+ avanti, - indietro). Ritorna { lat, lng, fine, estremo } oppure null.
function muovi3D(metri) {
    if (!window.vista3d || !isFinite(metri)) return null;
    let r;
    if (inModoPercorso3D()) {
        r = window.vista3d.muoviSuPercorso(currentRoutePath, metri);
        if (r) r.estremo = (r.i === 0 && r.f === 0) ? 'inizio' : 'fondo';
    } else if (guida3D.length > 1) {
        r = window.vista3d.muoviSuPercorso(guida3D, metri);
        if (r) {
            r.estremo = (r.i === 0 && r.f === 0) ? 'inizio' : 'fondo';
            r.strada = true;
            // vicino a un'estremità del tratto (o fuori strada) se ne prepara uno nuovo, prima di restare senza
            const verso = window.vista3d.senso() * (metri >= 0 ? 1 : -1);
            const rimasti = verso > 0 ? guida3D.length - 1 - r.i : r.i;
            if ((rimasti < 8 || r.fine) && Date.now() - ultimaGuida3D > 1500) preparaGuida3D({ lat: r.lat, lng: r.lng }, window.vista3d.direzione());
            if (r.fine && guida3DAvantiM > 30 && Date.now() - ultimaGuida3D < 1500) r.fine = false;   // si sta preparando il tratto dopo
        }
    } else {
        r = window.vista3d.muoviLibero(metri);
        if (stradeAttive() && Date.now() - ultimaGuida3D > 1500) {
            const p = window.vista3d.posizione();
            if (p) preparaGuida3D(p, window.vista3d.direzione());
        }
    }
    if (r) sincronizza3D(r);
    return r;
}

// Pallino giallo e mappa seguono la vista 3D; la mappa si ricentra al più ogni quarto di secondo
function sincronizza3D(r, opz) {
    opz = opz || {};
    if (!map || !r) return;
    const pos = new google.maps.LatLng(r.lat, r.lng);
    if (typeof r.i === 'number' && inModoPercorso3D()) {
        currentPathIndex = Math.max(0, Math.min(currentRoutePath.length - 1, r.i + (r.f >= 0.5 ? 1 : 0)));
    }
    if (!markerGiallo) {
        gestisciPosizione(pos, '3d');
    } else if (!isDraggingYellowMarker) {
        markerGiallo.setPosition(pos);
        markerGiallo.setMap(map);
    }
    const ora = Date.now();
    const centra = opz.centra !== undefined ? opz.centra : (ora - ultimoCentro3D > 250);
    if (centra && !isDraggingYellowMarker && map.setCenter) {
        ultimoCentro3D = ora;
        map.setCenter(pos);
    }
    if (sostituto3D) sondaFoto3D(r.lat, r.lng);
    if (typeof window.comandiPosizioneCambiata === 'function') window.comandiPosizioneCambiata();
}

// Riproduzione automatica nel 3D: si va da soli a velocità di base, con la stessa pausa a distanza
function avviaPlay3D() {
    isPlaying = true;
    aggiornaBottoniPlay();
    let ultimo = performance.now();
    playInterval = setInterval(() => {
        const ora = performance.now();
        const dt = Math.min(0.25, (ora - ultimo) / 1000);
        ultimo = ora;
        const metri = velocitaBase3D() * dt;
        if (passiAuto + metri / METRI_PER_PASSO_3D > MAX_PASSI_AUTO['3d']) {
            fermaRiproduzione();
            mostraMessaggio('Pausa: tocca Play per continuare.', 5000);
            return;
        }
        passiAuto += metri / METRI_PER_PASSO_3D;
        const r = muovi3D(metri);
        if (!r) { fermaRiproduzione(); return; }
        if (r.fine) {
            fermaRiproduzione();
            mostraMessaggio(r.strada ? 'La strada finisce qui.' : (r.estremo === 'inizio' ? 'Sei all\'inizio del percorso.' : 'Sei arrivato in fondo al percorso.'), 4000);
            segnalaFineStrada();
        }
    }, 100);
}

/* --- Il 3D al posto delle foto che mancano --- */
// Entra: Mapillary non ha foto qui (nemmeno lontane). Esce: una foto a meno di 60 m, ricontrollata ogni 20 m circa.
// Si entra a 150 m e si esce a 60 m: così ai confini non si va avanti e indietro.
const SONDA_3D_METRI = 20;
const SONDA_3D_MS = 1500;
let ultimaSonda3D = { t: 0, lat: null, lng: null };
let sondaInCorso3D = false;

// Il 3D può partire (WebGL e MapLibre ci sono)? Se no, l'app resta com'è.
async function vista3dPuoPartire() {
    if (!window.vista3d || !window.vista3d.prepara) return false;
    try { await window.vista3d.prepara(); return true; } catch (e) { return false; }
}

function avviaSostituto3D(latLng, dir, messaggio) {
    const eraPlay = isPlaying;
    fontePrima3D = fonteFoto === '3d' ? fontePrima3D : fonteFoto;
    sostituto3D = true;
    fonteFoto = '3d';          // la fonte scelta (nelle impostazioni) non cambia: è solo quella in vista
    ultimaSonda3D = { t: Date.now(), lat: latLng.lat(), lng: latLng.lng() };
    fermaRiproduzione();
    aggiornaUIFoto();
    mostraMessaggio(messaggio || 'Qui Mapillary non ha foto: passo al 3D ricostruito.', 4500);
    entra3D(latLng, dir).then(() => {
        // Se si stava riproducendo il percorso, si continua da soli nel 3D (il conto delle pause non riparte)
        if (eraPlay && fonteFoto === '3d' && !isPlaying) avviaPlay3D();
    });
}

function tornaAlleFoto(latLng) {
    const eraPlay = isPlaying;
    sostituto3D = false;
    fermaRiproduzione();
    if (window.vista3d) window.vista3d.attiva(false);
    fonteFoto = fontePrima3D === 'google' ? 'google' : 'mapillary';
    aggiornaUIFoto();
    mostraMessaggio('Ci sono di nuovo foto Mapillary: torno alle foto.', 3500);
    if (fonteFoto !== 'mapillary') return;
    if (window.vista3d && !currentRoutePath.length) mlyHeadingProssimo = window.vista3d.direzione();   // la foto guarda dove si guardava nel 3D
    eseguiMapillaryVaA(latLng).then(() => {
        if (eraPlay && fonteFoto === 'mapillary' && !isPlaying) {
            const tenuti = passiAuto;
            togglePlayRoute();
            passiAuto = tenuti;
        }
    });
}

// «Inverti senso» con una foto non a 360° e nessuna foto che guardi nell'altro senso: si passa al 3D, rivolto
// dall'altra parte, e per i prossimi 150 m non si torna alle foto (guarderebbero ancora nel verso sbagliato).
const NON_TORNARE_ALLE_FOTO_M = 150;
let non3DTornareDa = null;
async function passaAl3DInversione(dir) {
    if (!(await vista3dPuoPartire())) return false;
    const pos = posizioneCorrente();
    if (!pos) return false;
    non3DTornareDa = { lat: pos.lat(), lng: pos.lng() };
    avviaSostituto3D(pos, dir, 'Nessuna foto nell\'altro senso: passo al 3D, rivolto dall\'altra parte.');
    return true;
}

// Fine della strada (o del percorso): il pulsante «Inverti senso» compare da solo (comandi.js)
function segnalaFineStrada() {
    if (typeof window.comandiFineStrada === 'function') window.comandiFineStrada();
}

// Nel 3D, camminando: ogni tanto si guarda se Mapillary ha di nuovo foto qui
async function sondaFoto3D(lat, lng) {
    if (!sostituto3D || fonteFoto !== '3d' || sondaInCorso3D || !mlyToken || !window.vista3d) return;
    if (non3DTornareDa) {
        if (window.vista3d._pure.distM(non3DTornareDa, { lat: lat, lng: lng }) < NON_TORNARE_ALLE_FOTO_M) return;
        non3DTornareDa = null;
    }
    const ora = Date.now();
    const u = ultimaSonda3D;
    if (u.lat != null && (ora - u.t < SONDA_3D_MS || window.vista3d._pure.distM(u, { lat: lat, lng: lng }) < SONDA_3D_METRI)) return;
    ultimaSonda3D = { t: ora, lat: lat, lng: lng };
    sondaInCorso3D = true;
    try {
        const pos = new google.maps.LatLng(lat, lng);
        const img = await cercaImmagineMapillary(lat, lng, direzioneRottaIn(pos));
        if (img && !img.lontana && sostituto3D && fonteFoto === '3d') tornaAlleFoto(pos);
    } catch (e) {
        /* Mapillary non risponde: si resta nel 3D */
    }
    sondaInCorso3D = false;
}

function impostaFallback(valore) {
    fallbackGoogle = !!valore;
    lsSet('molmentet_fallback', valore ? '1' : '0');
}

function salvaTokenMapillary() {
    const campo = document.getElementById('mly-token');
    const v = (campo.value || '').trim();
    if (!v) { mostraMessaggio('Incolla prima il token.'); return; }
    lsSet('molmentet_mly_token', v);
    mlyToken = v;
    campo.value = '';
    tokenBoxAperto = false;
    if (mlyViewer) { try { mlyViewer.remove(); } catch (e) { /* ignorato */ } mlyViewer = null; mlyImmagineId = null; }
    mlySequenza = null;
    mlySvuotaCache();
    impostaFonteFoto('mapillary', { forza: true });
}

/* --- Mapillary --- */
let mlyViewer = null;
let mlyImmagineId = null;
let mlyCaricando = null;
let mlyTimer = null;
let mlySeq = 0;
let mlyUltimoTarget = null;
let mlySequenza = null;           // sequenza della foto in vista: si preferisce restare lì
let mlyImgCorr = null;            // la foto Mapillary in vista (id, posizione, sequenza)
let ultimaMarcia = null;          // ultima direzione di marcia, in gradi
let passoInCorso = false;         // un passo alla volta
const mlyCache = new Map();
const mlyStorico = [];            // ultime foto viste: serve a non rimbalzare avanti e indietro tra due foto

// «Viaggio nel tempo»: se si fissa un anno, tra più foto dello stesso posto si preferisce quell'anno.
// Altrimenti, a parità di condizioni, vince la più recente.
let annoPreferito = null;
(function () {
    const a = parseInt(lsGet('molmentet_anno'), 10);
    if (a > 2000 && a < 2100) annoPreferito = a;
})();

function annoDi(v) {
    if (v == null) return null;
    const t = typeof v === 'number' ? v : (/^\d+$/.test(String(v)) ? Number(v) : Date.parse(v));
    if (!t || isNaN(t)) return null;
    return new Date(t).getUTCFullYear();
}

function penalitaData(f) {
    const a = annoDi(f && (f.captured_at != null ? f.captured_at : f.data));
    if (a == null) return 0;
    if (annoPreferito != null) return Math.min(40, Math.abs(a - annoPreferito) * 12);
    return Math.max(0, new Date().getUTCFullYear() - a) * 0.8;
}

function ricordaFoto(id) {
    if (!id || mlyStorico[mlyStorico.length - 1] === id) return;
    mlyStorico.push(id);
    if (mlyStorico.length > 10) mlyStorico.shift();
}

function fotoDaElenco(f, flat, flng, dist) {
    return { id: f.id, lat: flat, lng: flng, pano: !!f.is_pano, angolo: f.compass_angle, thumb: f.thumb_256_url || null,
        sequenza: f.sequence || null, distanza: dist, data: f.captured_at != null ? f.captured_at : null };
}

function distanzaM(lat1, lng1, lat2, lng2) {
    const R = 6371000;
    const dLat = (lat2 - lat1) * Math.PI / 180;
    const dLng = (lng2 - lng1) * Math.PI / 180 * Math.cos((lat1 + lat2) / 2 * Math.PI / 180);
    return Math.sqrt(dLat * dLat + dLng * dLng) * R;
}
function diffAngolo(a, b) {
    const d = Math.abs((((a - b) % 360) + 360) % 360);
    return d > 180 ? 360 - d : d;
}
function diffFirmata(a, b) {
    return ((((a - b) % 360) + 540) % 360) - 180;
}

function caricaMapillaryJS() {
    if (window.mapillary && window.mapillary.Viewer) return Promise.resolve();
    if (mlyCaricando) return mlyCaricando;
    mlyCaricando = new Promise((ok, ko) => {
        const css = document.createElement('link');
        css.rel = 'stylesheet';
        css.href = 'https://unpkg.com/mapillary-js@4.1.2/dist/mapillary.css';
        document.head.appendChild(css);
        const s = document.createElement('script');
        s.src = 'https://unpkg.com/mapillary-js@4.1.2/dist/mapillary.js';
        s.onload = () => ok();
        s.onerror = () => { mlyCaricando = null; ko({ userMsg: 'Non riesco a caricare il visualizzatore Mapillary.' }); };
        document.head.appendChild(s);
    });
    return mlyCaricando;
}

// Scarica l'elenco delle foto Mapillary in un riquadro (south, west, north, east).
async function scaricaElencoMapillary(s, w, n, e, limite) {
    if (consumaUso('mapillary', { attesaMs: 0 }) !== 'ok') throw { userMsg: 'Limite delle richieste a Mapillary raggiunto.' };
    const bbox = [w, s, e, n].map(x => x.toFixed(6)).join(',');
    const url = 'https://graph.mapillary.com/images?access_token=' + encodeURIComponent(mlyToken)
        + '&fields=id,geometry,computed_geometry,compass_angle,is_pano,captured_at,thumb_256_url,sequence'
        + '&bbox=' + bbox + '&limit=' + limite;
    let r;
    try {
        r = await fetch(url);
    } catch (e) {
        throw { userMsg: 'Mapillary non risponde: controlla la connessione.' };
    }
    if (r.status === 400 || r.status === 401 || r.status === 403) {
        // Il codice 100 di Facebook/Meta vuol dire «richiesta non valida», non «token sbagliato»
        let codice = null;
        try { const j = await r.clone().json(); codice = j && j.error && j.error.code; } catch (x) { /* ignorato */ }
        if (r.status === 400 && codice === 100) throw { userMsg: 'Mapillary ha rifiutato la richiesta.' };
        if (!mlyTokenDalServer) { lsSet('molmentet_mly_token', ''); mlyToken = null; }
        aggiornaUIFoto();
        throw { userMsg: 'Il token Mapillary non è valido.', tokenKo: true };
    }
    if (r.status === 429) throw { userMsg: 'Troppe richieste a Mapillary: riprova tra poco.' };
    if (!r.ok) throw { userMsg: 'Mapillary ha risposto con un errore (' + r.status + ').' };
    const json = await r.json();
    return (json && json.data) || [];
}

/* Cache degli elenchi: camminando, ogni passo chiedeva a Mapillary un riquadro nuovo (due o tre richieste
   per passo). Ora si scarica una volta un riquadro largo (circa 500 m) e i passi vicini lo riusano senza
   chiedere altro. Se in una zona ci sono troppe foto (elenco pieno) si torna a chiedere il riquadro preciso. */
const MLY_LARGO = 0.0022;           // mezza ampiezza del riquadro largo, in gradi di latitudine (circa 245 m)
const MLY_LIMITE_LARGO = 1000;
const mlyRiquadri = [];             // riquadri larghi scaricati per intero: { s, w, n, e, lista }
const mlyInVolo = [];               // riquadri larghi in arrivo: { s, w, n, e, p }
const mlyPiene = [];                // zone con troppe foto: { lat, lng }
let mlyLargoKo = false;             // se Mapillary rifiuta la richiesta larga, si usa solo quella precisa

function mlyFiltra(lista, s, w, n, e) {
    return lista.filter((f) => {
        const g = f.computed_geometry || f.geometry;
        if (!g || !g.coordinates) return false;
        const x = g.coordinates[0], y = g.coordinates[1];
        return x >= w && x <= e && y >= s && y <= n;
    });
}
function mlyCopre(r, s, w, n, e) { return r.s <= s && r.n >= n && r.w <= w && r.e >= e; }
function mlySvuotaCache() { mlyCache.clear(); mlyRiquadri.length = 0; mlyInVolo.length = 0; mlyPiene.length = 0; mlyLargoKo = false; }

// Elenco delle foto Mapillary in un riquadro attorno al punto ('d' = mezza larghezza in gradi di latitudine).
async function elencoMapillary(lat, lng, d, limite) {
    const cosL = Math.cos(lat * Math.PI / 180);
    const dLng = d / cosL;
    const s = lat - d, n = lat + d, w = lng - dLng, e = lng + dLng;

    if (d <= 0.0014 && !mlyLargoKo) {
        for (const r of mlyRiquadri) if (mlyCopre(r, s, w, n, e)) return mlyFiltra(r.lista, s, w, n, e);
        for (const r of mlyInVolo) {
            if (!mlyCopre(r, s, w, n, e)) continue;
            try { const l = await r.p; if (l) return mlyFiltra(l, s, w, n, e); } catch (x) { /* si rifà preciso */ }
            break;
        }
        const piena = mlyPiene.some((z) => Math.abs(z.lat - lat) < 0.004 && Math.abs(z.lng - lng) < 0.004 / cosL);
        if (!piena) {
            const r = { s: lat - MLY_LARGO, n: lat + MLY_LARGO, w: lng - MLY_LARGO / cosL, e: lng + MLY_LARGO / cosL };
            r.p = scaricaElencoMapillary(r.s, r.w, r.n, r.e, MLY_LIMITE_LARGO).then((lista) => {
                if (lista.length >= MLY_LIMITE_LARGO) { mlyPiene.push({ lat: lat, lng: lng }); return null; }
                mlyRiquadri.push({ s: r.s, w: r.w, n: r.n, e: r.e, lista: lista });
                if (mlyRiquadri.length > 8) mlyRiquadri.shift();
                return lista;
            });
            mlyInVolo.push(r);
            const togli = () => { const i = mlyInVolo.indexOf(r); if (i >= 0) mlyInVolo.splice(i, 1); };
            r.p.then(togli, togli);
            try {
                const lista = await r.p;
                if (lista) return mlyFiltra(lista, s, w, n, e);
            } catch (x) {
                if (x && (x.tokenKo || /Limite|Troppe/.test(x.userMsg || ''))) throw x;
                mlyLargoKo = true;             // richiesta larga rifiutata: da ora solo quelle precise
            }
        }
    }

    const chiave = d + '|' + lat.toFixed(4) + ',' + lng.toFixed(4);
    const inCache = mlyCache.get(chiave);
    if (inCache) return inCache;
    const lista = await scaricaElencoMapillary(s, w, n, e, limite);
    if (mlyCache.size > 300) mlyCache.clear();
    mlyCache.set(chiave, lista);
    return lista;
}

// Sceglie la foto migliore entro 'maxDist' metri. Conta la distanza, per le foto non a 360° anche
// la direzione, e si preferisce la stessa sequenza della foto già in vista (stessa fotocamera e luce).
function sceltaMigliore(lista, lat, lng, heading, maxDist) {
    let migliore = null, punteggio = Infinity;
    for (const f of lista) {
        const g = f.computed_geometry || f.geometry;
        if (!g || !g.coordinates) continue;
        const flng = g.coordinates[0], flat = g.coordinates[1];
        const dist = distanzaM(lat, lng, flat, flng);
        if (dist > maxDist) continue;
        let p = dist;
        if (heading != null && !f.is_pano && f.compass_angle != null) {
            p += diffAngolo(f.compass_angle, heading) / 180 * 25;
        }
        if (mlySequenza && f.sequence && f.sequence !== mlySequenza) p += 20;
        p += penalitaData(f);
        if (p < punteggio) {
            punteggio = p;
            migliore = fotoDaElenco(f, flat, flng, dist);
        }
    }
    return migliore;
}

// Cerca la foto Mapillary giusta per un punto. Se attorno (circa 55 m) non c'è nulla, «stira» la foto
// più vicina fino a circa 150 m, come fa Street View tra una foto e l'altra.
async function cercaImmagineMapillary(lat, lng, heading) {
    if (!mlyToken) throw { userMsg: 'Manca il token Mapillary.' };
    let img = sceltaMigliore(await elencoMapillary(lat, lng, 0.0005, 60), lat, lng, heading, 60);
    if (img) return img;
    img = sceltaMigliore(await elencoMapillary(lat, lng, 0.0014, 200), lat, lng, heading, 150);
    if (img) img.lontana = true;
    return img;
}

// Direzione di marcia del percorso nel punto dato (gradi 0-360), se c'è un percorso.
function direzioneRottaIn(p) {
    if (!currentRoutePath || currentRoutePath.length < 2 || !p) return undefined;
    let idx = 0, min = Infinity;
    for (let i = 0; i < currentRoutePath.length; i++) {
        const d = google.maps.geometry.spherical.computeDistanceBetween(p, currentRoutePath[i]);
        if (d < min) { min = d; idx = i; }
    }
    idx = Math.min(idx, currentRoutePath.length - 2);
    const h = google.maps.geometry.spherical.computeHeading(currentRoutePath[idx], currentRoutePath[idx + 1]);
    return (h + 360) % 360;
}

// Richiesta ritardata di 180 ms: durante il trascinamento conta solo l'ultima.
function mapillaryVaA(latLng, opz) {
    mlyUltimoTarget = latLng;
    mlyHeadingProssimo = opz && typeof opz.dir === 'number' ? opz.dir : undefined;
    clearTimeout(mlyTimer);
    mlyTimer = setTimeout(() => eseguiMapillaryVaA(mlyUltimoTarget), 180);
}

async function eseguiMapillaryVaA(latLng) {
    if (!latLng) return;
    const mio = ++mlySeq;
    // con un percorso conta la direzione del percorso; altrimenti quella della strada su cui si sta camminando
    let heading = direzioneRottaIn(latLng);
    if (heading === undefined && mlyHeadingProssimo !== undefined) heading = mlyHeadingProssimo;
    mlyHeadingProssimo = undefined;
    let img = null;
    let errore = null;
    try {
        img = await cercaImmagineMapillary(latLng.lat(), latLng.lng(), heading);
    } catch (e) {
        errore = e;
    }
    if (mio !== mlySeq) return;

    if (img && !errore) {
        try {
            await mostraImmagineMapillary(img, heading);
            if (mio !== mlySeq) return;
            mlySequenza = img.sequenza || null;
            if (img.lontana) mostraMessaggioFoto('Foto più vicina: a circa ' + Math.round(img.distanza) + ' m.');
            else nascondiMessaggioFoto();
            gestisciPosizione(latLng, 'mapillary', { tieniIndice: true });
            return;
        } catch (e) {
            errore = e;
        }
    }

    // Niente foto Mapillary (o errore): si prova Google, se permesso.
    const motivo = errore ? (errore.userMsg || 'Mapillary non disponibile.') : 'Nessuna foto Mapillary qui.';
    if (fallbackGoogle && !(errore && errore.tokenKo)) {
        const r = consumaUso('panorami', { attesaMs: 0 });
        if (r === 'ok') {
            mostraFotoGoogle();
            mostraMessaggioFoto(motivo + ' Mostro Google.');
            panorama.setPosition(latLng);
            return;
        }
    }
    // Nessuna foto (non un errore): il 3D ricostruito prende il posto delle foto, finché non ritornano
    if (!errore && await vista3dPuoPartire()) {
        if (mio !== mlySeq) return;              // nel frattempo la richiesta è cambiata
        if (fonteFoto === 'mapillary') {
            avviaSostituto3D(latLng, heading);
            return;
        }
    }
    mostraMessaggioFoto(motivo + (fallbackGoogle ? '' : ' Attiva «Se Mapillary non ha foto, usa Google» per ripiegare su Google.'));
    gestisciPosizione(latLng, 'mapillary', { tieniIndice: true });
    if (errore && errore.tokenKo) {
        fonteFoto = 'google';
        lsSet('molmentet_fonte', 'google');
        aggiornaUIFoto();
    }
}

async function mostraImmagineMapillary(img, heading) {
    await caricaMapillaryJS();
    mostraFotoMapillary();
    mlyImgCorr = { id: img.id, lat: img.lat, lng: img.lng, sequenza: img.sequenza || null, pano: !!img.pano, data: img.data != null ? img.data : null };
    ricordaFoto(img.id);
    if (!mlyViewer) {
        mlyImmagineId = img.id;
        mlyViewer = new window.mapillary.Viewer({
            accessToken: mlyToken,
            container: 'mly',
            imageId: img.id,
            component: { cover: false, direction: false }
        });
        mlyViewer.on('image', onImmagineMapillary);
        if (typeof window.comandiViewerPronto === 'function') window.comandiViewerPronto(mlyViewer);
    } else if (mlyImmagineId !== img.id) {
        mlyImmagineId = img.id;
        try { await mlyViewer.moveTo(img.id); } catch (e) { /* spostamento annullato da uno più recente */ }
    }
    mlyViewer.resize();
    // Per le foto a 360° si guarda nella direzione del percorso
    if (img.pano && heading != null && img.angolo != null) {
        const x = ((0.5 + diffFirmata(heading, img.angolo) / 360) % 1 + 1) % 1;
        try { await mlyViewer.setCenter([x, 0.5]); } catch (e) { /* ignorato */ }
    } else {
        await raddrizzaSguardo();
    }
    if (typeof window.comandiFotoCambiata === 'function') window.comandiFotoCambiata();
}

// Le foto a 360° si guardano all'altezza della strada: a ogni foto nuova lo sguardo si rimette all'orizzonte
// (il visualizzatore tiene l'inclinazione della foto prima, e passo dopo passo la vista «si impenna»).
async function raddrizzaSguardo() {
    try {
        if (!mlyViewer || !mlyImgCorr || !mlyImgCorr.pano) return;
        const c = await mlyViewer.getCenter();
        if (Math.abs(c[1] - 0.5) > 0.02) await mlyViewer.setCenter([c[0], 0.5]);
    } catch (e) { /* ignorato */ }
}

// Se l'utente si sposta dentro la foto Mapillary (frecce), la mappa lo segue.
function onImmagineMapillary(e) {
    const img = e && e.image;
    if (!img || img.id === mlyImmagineId) return;
    mlyImmagineId = img.id;
    const ll = img.lngLat || img.originalLngLat;
    if (ll) {
        mlyImgCorr = { id: img.id, lat: ll.lat, lng: ll.lng, sequenza: img.sequenceId || null,
            pano: img.cameraType === 'spherical', data: img.capturedAt != null ? img.capturedAt : null };
    }
    ricordaFoto(img.id);
    raddrizzaSguardo();
    if (ll && fonteFoto === 'mapillary') {
        gestisciPosizione(new google.maps.LatLng(ll.lat, ll.lng), 'mapillary');
    }
    if (typeof window.comandiFotoCambiata === 'function') window.comandiFotoCambiata();
}

/* ===== Camminare avanti e indietro, come le frecce di Street View ===== */
function rotta(lat1, lng1, lat2, lng2) {
    const r = Math.PI / 180;
    const y = Math.sin((lng2 - lng1) * r) * Math.cos(lat2 * r);
    const x = Math.cos(lat1 * r) * Math.sin(lat2 * r) - Math.sin(lat1 * r) * Math.cos(lat2 * r) * Math.cos((lng2 - lng1) * r);
    return (Math.atan2(y, x) / r + 360) % 360;
}

// Verso dove sta guardando l'utente (gradi, 0 = nord).
async function direzioneSguardo() {
    try {
        if (fotoVisibile === 'mapillary' && mlyViewer) {
            const p = await mlyViewer.getPointOfView();
            if (p && typeof p.bearing === 'number') return ((p.bearing % 360) + 360) % 360;
        }
    } catch (e) { /* si usa l'altro metodo */ }
    if (panorama && panorama.getPov) {
        const h = panorama.getPov().heading;
        if (typeof h === 'number') return ((h % 360) + 360) % 360;
    }
    return null;
}

// Quanto è permissivo ogni tentativo di trovare la foto davanti: si parte stretti e si allarga,
// così non ci si pianta contro un palo, in una curva o in una rotonda.
const LIVELLI_PASSO = [
    { dMin: 4,   dMax: 85,  cono: 50,  ideale: 12 },
    { dMin: 2.5, dMax: 85,  cono: 85,  ideale: 14 },
    { dMin: 2.5, dMax: 150, cono: 110, ideale: 25 }
];

function trovaPasso(lista, c, dir, liv) {
    const L = LIVELLI_PASSO[liv];
    let migliore = null, punteggio = Infinity;
    for (const f of lista) {
        if (f.id === c.id) continue;
        const g = f.computed_geometry || f.geometry;
        if (!g || !g.coordinates) continue;
        const flng = g.coordinates[0], flat = g.coordinates[1];
        const dist = distanzaM(c.lat, c.lng, flat, flng);
        if (dist < L.dMin || dist > L.dMax) continue;
        const scarto = diffAngolo(rotta(c.lat, c.lng, flat, flng), dir);
        if (scarto > L.cono) continue;
        let p = Math.abs(dist - L.ideale) + scarto / L.cono * 20;
        if (!f.is_pano && f.compass_angle != null) p += diffAngolo(f.compass_angle, dir) / 180 * 25;
        if (c.sequenza && f.sequence && f.sequence !== c.sequenza) p += 20;
        p += penalitaData(f);
        if (mlyStorico.includes(f.id)) p += 35;
        if (p < punteggio) { punteggio = p; migliore = fotoDaElenco(f, flat, flng, dist); }
    }
    return migliore;
}

// Si segue la stessa sequenza anche se la strada gira (curve, rotonde): niente cono stretto.
function lungoSequenza(lista, c, dir, maxDist) {
    if (!c.sequenza) return null;
    let migliore = null, punteggio = Infinity;
    for (const f of lista) {
        if (f.id === c.id || f.sequence !== c.sequenza) continue;
        const g = f.computed_geometry || f.geometry;
        if (!g || !g.coordinates) continue;
        const flng = g.coordinates[0], flat = g.coordinates[1];
        const dist = distanzaM(c.lat, c.lng, flat, flng);
        if (dist < 2.5 || dist > maxDist) continue;
        const scarto = diffAngolo(rotta(c.lat, c.lng, flat, flng), dir);
        if (scarto > 120) continue;
        let p = dist + scarto / 120 * 30 + penalitaData(f);
        if (mlyStorico.includes(f.id)) p += 35;
        if (p < punteggio) { punteggio = p; migliore = fotoDaElenco(f, flat, flng, dist); }
    }
    return migliore;
}

// Ultima risorsa: tratto senza foto. Si salta alla prima foto che si trova più avanti (fino a circa 350 m).
function trovaSalto(lista, c, dir) {
    let migliore = null, punteggio = Infinity;
    for (const f of lista) {
        if (f.id === c.id) continue;
        const g = f.computed_geometry || f.geometry;
        if (!g || !g.coordinates) continue;
        const flng = g.coordinates[0], flat = g.coordinates[1];
        const dist = distanzaM(c.lat, c.lng, flat, flng);
        if (dist < 60 || dist > 350) continue;
        const scarto = diffAngolo(rotta(c.lat, c.lng, flat, flng), dir);
        if (scarto > 60) continue;
        let p = dist + scarto / 60 * 80 + penalitaData(f);
        if (c.sequenza && f.sequence !== c.sequenza) p += 40;
        if (mlyStorico.includes(f.id)) p += 35;
        if (p < punteggio) { punteggio = p; migliore = fotoDaElenco(f, flat, flng, dist); }
    }
    return migliore;
}

// Foto Mapillary davanti a quella in vista, nella direzione richiesta. Si allarga la ricerca passo dopo passo.
// opz.salta: se più avanti non c'è nulla, salta il tratto senza foto.
async function passoMapillary(dir, opz) {
    opz = opz || {};
    let c = mlyImgCorr;
    if (!c) {
        const p = posizioneCorrente();
        if (!p) return null;
        c = { id: null, lat: p.lat(), lng: p.lng(), sequenza: mlySequenza };
    }
    const lista = await elencoMapillary(c.lat, c.lng, 0.0008, 120);
    let m = trovaPasso(lista, c, dir, 0) || trovaPasso(lista, c, dir, 1) || lungoSequenza(lista, c, dir, 85);
    if (!m) {
        const larga = await elencoMapillary(c.lat, c.lng, 0.0014, 200);
        m = trovaPasso(larga, c, dir, 2) || lungoSequenza(larga, c, dir, 150);
    }
    let salto = 0;
    if (!m && opz.salta) {
        const lontana = await elencoMapillary(c.lat, c.lng, 0.0030, 300);
        m = trovaSalto(lontana, c, dir);
        if (m) salto = m.distanza;
    }
    if (!m) return null;
    // Tratto senza foto: prima si scivola piano lungo la strada, poi arriva la foto nuova
    if ((salto || m.distanza > 35) && typeof window.scivolaGap === 'function') await window.scivolaGap(c, m);
    await mostraImmagineMapillary(m, dir);
    mlySequenza = m.sequenza || null;
    nascondiMessaggioFoto();
    gestisciPosizione(new google.maps.LatLng(m.lat, m.lng), 'mapillary');
    return { marcia: rotta(c.lat, c.lng, m.lat, m.lng), salto: salto };
}

// Street View: si aspetta che la foto nuova abbia caricato i suoi collegamenti prima del passo dopo,
// altrimenti si lavora con i dati della foto vecchia (passo ripetuto, foto sprecata).
function attendiCollegamenti(ms) {
    return new Promise((ris) => {
        let fatto = false, ascolto = null, timer = null;
        const fine = () => {
            if (fatto) return;
            fatto = true;
            clearTimeout(timer);
            try { if (ascolto && ascolto.remove) ascolto.remove(); } catch (e) { /* ignorato */ }
            ris();
        };
        try { ascolto = panorama.addListener('links_changed', fine); } catch (e) { /* si usa solo il tempo */ }
        timer = setTimeout(fine, ms);
    });
}

const googleStorico = [];   // ultime foto Street View viste: serve a non tornare indietro quando si cerca più avanti

// Dove Street View non ha il collegamento davanti si prova con piccoli balzi in avanti (14, 28, 50 m)
// e si prende la prima foto diversa, davvero nella direzione voluta.
async function cercaPanoramaAvanti(dir) {
    if (!(google.maps.StreetViewService && google.maps.geometry && google.maps.geometry.spherical.computeOffset)) return null;
    const qui = (panorama.getPosition && panorama.getPosition()) || posizioneCorrente();
    if (!qui) return null;
    const idQui = panorama.getPano && panorama.getPano();
    const servizio = new google.maps.StreetViewService();
    const chiedi = (loc, raggio) => new Promise((ris) => {
        let chiuso = false;
        const t = setTimeout(() => { if (!chiuso) { chiuso = true; ris(null); } }, 3000);
        try {
            const opz = { location: loc, radius: raggio };
            if (google.maps.StreetViewSource) opz.source = google.maps.StreetViewSource.OUTDOOR;
            servizio.getPanorama(opz, (data, status) => {
                if (chiuso) return;
                chiuso = true;
                clearTimeout(t);
                ris(status === 'OK' && data && data.location ? data.location : null);
            });
        } catch (e) { chiuso = true; clearTimeout(t); ris(null); }
    });
    for (const [metri, raggio] of [[14, 10], [28, 16], [50, 26]]) {
        const l = await chiedi(google.maps.geometry.spherical.computeOffset(qui, metri, dir), raggio);
        if (!l || !l.pano || l.pano === idQui || googleStorico.includes(l.pano) || !l.latLng) continue;
        const dist = google.maps.geometry.spherical.computeDistanceBetween(qui, l.latLng);
        const verso = google.maps.geometry.spherical.computeHeading(qui, l.latLng);
        if (dist < 5 || diffAngolo(verso, dir) > 60) continue;
        return { pano: l.pano, heading: verso, dist: dist };
    }
    return null;
}

async function passoGoogle(dir) {
    let links = (panorama && panorama.getLinks && panorama.getLinks()) || [];
    if (!links.length) {                       // la foto è appena cambiata: si aspetta che arrivino i collegamenti
        await attendiCollegamenti(1500);
        links = (panorama && panorama.getLinks && panorama.getLinks()) || [];
    }
    let scelto = null, scarto = Infinity;
    for (const l of links) {
        if (l.heading == null || !l.pano) continue;
        const d = diffAngolo(l.heading, dir);
        if (d < scarto) { scarto = d; scelto = l; }
    }
    let pano = null, marcia = dir, salto = 0;
    if (scelto && scarto <= 100) {
        pano = scelto.pano;
        marcia = scelto.heading;
    } else {
        const t = await cercaPanoramaAvanti(dir);
        if (!t) return null;
        pano = t.pano;
        marcia = t.heading;
        if (t.dist > 35) salto = t.dist;
    }
    const r = consumaUso('panorami', { attesaMs: 0 });
    if (r === 'attesa') return { saltato: true };
    if (r === 'limite') { gestisciLimitePanorami(posizioneCorrente()); return { saltato: true }; }
    const idPrima = panorama.getPano && panorama.getPano();
    if (idPrima) { googleStorico.push(idPrima); if (googleStorico.length > 6) googleStorico.shift(); }
    mostraFotoGoogle();
    panorama.setPano(pano);
    await attendiCollegamenti(2500);
    return { marcia: marcia, salto: salto };
}

// Se la foto tarda troppo non si resta bloccati: si riprova.
function conTempo(promessa, ms) {
    let t;
    const scadenza = new Promise((_, ko) => { t = setTimeout(() => ko({ userMsg: 'La foto tarda ad arrivare: riprovo.' }), ms); });
    return Promise.race([promessa, scadenza]).finally(() => clearTimeout(t));
}

// Un passo lungo la strada, senza percorso. verso: 1 = avanti, -1 = indietro.
// Ritorna true (fatto), false (non c'è altro da quella parte) o 'attesa' (riprova).
// opz.assistito (guida dei comandi da gioco): se davanti a sé non c'è nulla si prova lungo la strada
// già percorsa e, per ultimo, si salta il tratto senza foto: si continua ad andare avanti.
async function passoLibero(verso, opz) {
    opz = opz || {};
    if (passoInCorso) return 'attesa';
    passoInCorso = true;
    try {
        // Strade di OpenStreetMap: guidano loro, la foto (o il 3D) sta sotto. Senza strade si fa come prima.
        ultimoPassoConStrade = false;
        if (fotoVisibile === 'mapillary') {
            const s = await passoStrada(verso, opz);
            if (s !== undefined) {
                ultimoPassoConStrade = true;
                if (s) {
                    if (typeof animaAvanzamento === 'function') animaAvanzamento(verso);
                    return true;
                }
                if (!opz.silenzioso) mostraMessaggio(verso > 0 ? 'Davanti la strada finisce.' : 'Dietro la strada finisce.', 3500);
                segnalaFineStrada();
                return false;
            }
        }
        let dir;
        if (opz.dir != null) {
            dir = opz.dir;               // la riproduzione automatica tiene la direzione di marcia
        } else {
            const sguardo = await direzioneSguardo();
            dir = sguardo != null ? sguardo : (ultimaMarcia != null ? ultimaMarcia : 0);
            if (verso < 0) dir = (dir + 180) % 360;
        }
        const prova = (d, salta) => fotoVisibile === 'mapillary'
            ? conTempo(passoMapillary(d, { salta: salta }), 9000)
            : conTempo(passoGoogle(d), 9000);
        let esito = await prova(dir, false);
        if (!esito && opz.assistito && ultimaMarcia != null) {
            const lungoStrada = verso < 0 ? (ultimaMarcia + 180) % 360 : ultimaMarcia;
            if (diffAngolo(lungoStrada, dir) > 25) esito = await prova(lungoStrada, false);
            if (!esito && fotoVisibile === 'mapillary') esito = await prova(lungoStrada, true);
        }
        if (esito && esito.saltato) return 'attesa';
        if (esito) {
            ultimaMarcia = esito.marcia != null ? esito.marcia : dir;
            if (esito.salto) mostraMessaggio('Tratto senza foto: salto avanti di ' + Math.round(esito.salto) + ' m.', 3000);
            if (typeof animaAvanzamento === 'function') animaAvanzamento(verso);
            return true;
        }
        if (!opz.silenzioso) mostraMessaggio(verso > 0 ? 'Davanti non ci sono altre foto.' : 'Dietro non ci sono altre foto.', 3500);
        segnalaFineStrada();
        return false;
    } catch (e) {
        mostraMessaggio((e && e.userMsg) || 'Non riesco a muovermi.', 4500);
        return false;
    } finally {
        passoInCorso = false;
    }
}

// Riproduzione senza percorso: si cammina avanti da soli finché la strada continua.
function avviaCamminata() {
    isPlaying = true;
    aggiornaBottoniPlay();
    let primo = true;
    playInterval = setInterval(async () => {
        if (!isPlaying || passoInCorso) return;
        if (passoAutoFinito()) return;
        const ris = await passoLibero(1, primo ? {} : { dir: ultimaMarcia, silenzioso: true });
        primo = false;
        if (ris === false && isPlaying) {
            fermaRiproduzione();
            mostraMessaggio(ultimoPassoConStrade ? 'Fine della strada.' : 'Fine della strada: davanti non ci sono altre foto.', 4000);
        }
    }, 1500);
}

// Frecce della tastiera (su/giù) sulla foto Mapillary, come in Street View.
document.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    if (fotoVisibile !== 'mapillary' || !mlyViewer) return;
    const t = e.target;
    if (!t || !t.closest || !t.closest('#foto-area')) return;
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable) return;
    e.preventDefault();
    e.stopPropagation();
    stepRouteForward(e.key === 'ArrowUp' ? 1 : -1);
}, true);

/* ===== Mappa: tocco/clic per portare la foto in un punto ===== */
/* Il pallino e il tocco sulla mappa vanno sempre su una strada di OpenStreetMap: quella più vicina, entro 300 m.
   Se lì attorno non c'è nessuna strada il pallino resta dov'era. Se le strade non sono disponibili
   (Overpass giù, interruttore spento) si fa come prima: la foto va dove si è toccato. */
const AGGANCIO_STRADE_M = 300;
let aggancioSeq = 0;
let markerArrivo = null;            // punto ciano: dove atterra il pallino mentre lo si trascina
let ultimoPrecarico = 0;
let pallinoPrima = null;            // dov'era il pallino quando si è cominciato a trascinarlo

// Punto ciano sulla mappa (null lo toglie).
function mostraArrivo(p) {
    if (!p) { if (markerArrivo && markerArrivo.setMap) markerArrivo.setMap(null); return; }
    if (!markerArrivo) {
        markerArrivo = new google.maps.Marker({
            position: p,
            map: map,
            clickable: false,
            zIndex: 1000,
            icon: {
                path: google.maps.SymbolPath.CIRCLE,
                scale: 9,
                fillColor: "#00e5ff",
                fillOpacity: 0.95,
                strokeColor: "#ffffff",
                strokeWeight: 2
            },
            title: "Qui atterra il pallino"
        });
    } else {
        markerArrivo.setPosition(p);
        markerArrivo.setMap(map);
    }
}

// Scarica in anticipo le strade attorno al pallino (al massimo una richiesta ogni 0,7 s; chi chiede lo stesso posto aspetta la stessa risposta).
function precaricaStrade(latLng) {
    if (!stradeAttive() || !latLng || Date.now() - ultimoPrecarico < 700) return;
    ultimoPrecarico = Date.now();
    try {
        const p = window.stradeOSM.carica(latLng.lat(), latLng.lng());
        if (p && p.catch) p.catch(() => {});
    } catch (e) { /* si farà al rilascio */ }
}

// Mentre si trascina: il punto ciano va sulla strada più vicina (se le strade qui attorno sono già in memoria).
function mostraArrivoStrade(latLng) {
    if (!stradeAttive() || !latLng) { mostraArrivo(null); return; }
    const SO = window.stradeOSM;
    const lat = latLng.lat(), lng = latLng.lng();
    const g = SO.grafoInMemoria ? SO.grafoInMemoria(lat, lng) : null;
    if (!g) { precaricaStrade(latLng); mostraArrivo(null); return; }
    const s = SO.aggancia(g, lat, lng, AGGANCIO_STRADE_M);
    mostraArrivo(s ? new google.maps.LatLng(s.lat, s.lng) : null);
}

// La strada più vicina a latLng, entro AGGANCIO_STRADE_M:
// { stato: 'ok', lat, lng } | { stato: 'nessuna' } (strade note, nessuna vicina) | { stato: 'nondisp' } (strade non disponibili).
async function agganciaStradaVicina(latLng) {
    if (!stradeAttive() || !latLng) return { stato: 'nondisp' };
    const SO = window.stradeOSM;
    const lat = typeof latLng.lat === 'function' ? latLng.lat() : latLng.lat;
    const lng = typeof latLng.lng === 'function' ? latLng.lng() : latLng.lng;
    let g = null;
    try { g = await SO.carica(lat, lng); } catch (e) { g = null; }
    if (!g) return { stato: 'nondisp' };
    let s = SO.aggancia(g, lat, lng, AGGANCIO_STRADE_M);
    if (!s) {
        // Lo scarico in memoria può non arrivare a 300 m da qui: prima di dire «nessuna strada» se ne fa uno centrato sul punto
        let g2 = null;
        try { g2 = await SO.carica(lat, lng, { centrato: true }); } catch (e) { g2 = null; }
        if (!g2) return { stato: 'nondisp' };
        s = SO.aggancia(g2, lat, lng, AGGANCIO_STRADE_M);
    }
    return s ? { stato: 'ok', lat: s.lat, lng: s.lng } : { stato: 'nessuna' };
}

async function vaiAlPunto(latLng) {
    fermaRiproduzione();
    if (currentRoutePath.length > 0) {
        const vicino = trovaPuntoPiuVicinoSulPercorso(latLng);
        const dist = vicino ? google.maps.geometry.spherical.computeDistanceBetween(latLng, vicino) : Infinity;
        if (vicino && dist <= DISTANZA_AGGANCIO_M) {
            mostraArrivo(null);
            allowFreeMovement = false;
            isUpdatingFromMap = true;
            setFotoPos(vicino, { forza: true });
            isUpdatingFromMap = false;
            return;
        }
    }
    const mio = ++aggancioSeq;
    let a = { stato: 'nondisp' };
    try { a = await agganciaStradaVicina(latLng); } catch (e) { a = { stato: 'nondisp' }; }
    if (mio !== aggancioSeq) return;           // nel frattempo c'è stato un altro tocco o un altro rilascio: conta l'ultimo
    mostraArrivo(null);
    const prima = pallinoPrima;
    pallinoPrima = null;
    if (a.stato === 'nessuna') {
        const qui = prima || posizioneCorrente();
        if (markerGiallo && markerGiallo.setPosition && qui) markerGiallo.setPosition(qui);
        mostraMessaggio('Qui non ci sono strade.', 3500);
        return;
    }
    const dest = a.stato === 'ok' ? new google.maps.LatLng(a.lat, a.lng) : latLng;
    allowFreeMovement = true;
    if (a.stato === 'ok' && markerGiallo && markerGiallo.setPosition && !isDraggingYellowMarker) markerGiallo.setPosition(dest);
    isUpdatingFromMap = true;
    setFotoPos(dest, { forza: true });
    isUpdatingFromMap = false;
}

function creaControlliPlayPausaUI() {
    const postCalcControls = document.getElementById("post-calc-controls");
    if (postCalcControls && !document.getElementById("btn-play-route")) {
        const playContainer = document.createElement("div");
        playContainer.className = "play-desktop";
        playContainer.style.cssText = "display: flex; gap: 6px; margin-top: 10px; width: 100%; align-items: center;";
        playContainer.innerHTML = `
            <button id="btn-play-route" class="btn-play" onclick="togglePlayRoute()" style="flex:2; background:#1a73e8; color:white; border:none; padding:8px; border-radius:4px; cursor:pointer; font-weight:500;">▶ Riproduci</button>
            <button onclick="stepRouteForward(-3)" title="Indietro" style="flex:1; background:#f1f3f4; border:1px solid #dadce0; padding:8px; border-radius:4px; cursor:pointer;">◀◀</button>
            <button onclick="stepRouteForward(3)" title="Avanti" style="flex:1; background:#f1f3f4; border:1px solid #dadce0; padding:8px; border-radius:4px; cursor:pointer;">▶▶</button>
        `;
        postCalcControls.parentNode.insertBefore(playContainer, postCalcControls.nextSibling);
    }
}

// Con un percorso il tasto «Percorso» smette di pulsare. I comandi funzionano sempre:
// con il percorso lo scorrono, senza percorso si cammina avanti e indietro lungo la strada.
function aggiornaStatoComandi() {
    if (currentRoutePath.length > 0) { const b = document.getElementById('mb-percorso'); if (b) b.classList.remove('suggerisci'); }
}

// Suggerimento discreto all'avvio: nessun blocco, solo un'indicazione e il tasto «Percorso» che pulsa piano.
function aggiornaBottoniPlay() {
    document.querySelectorAll('.btn-play').forEach(b => {
        if (b.classList.contains('mb-btn')) {
            b.querySelector('.material-icons').textContent = isPlaying ? 'pause' : 'play_arrow';
            b.querySelector('small').textContent = isPlaying ? 'Pausa' : 'Riproduci';
            b.classList.toggle('attivo', isPlaying);
        } else {
            b.textContent = isPlaying ? '❚❚ Pausa' : '▶ Riproduci';
            b.style.background = isPlaying ? '#d93025' : '#1a73e8';
        }
    });
}

function avviaTimerAnteprima(latLng) {
    cancellaTimerAnteprima();
    longPressTimer = setTimeout(() => {
        mostraAnteprimaStreetView(latLng);
    }, 600);
}

function cancellaTimerAnteprima() {
    if (longPressTimer) {
        clearTimeout(longPressTimer);
        longPressTimer = null;
    }
}

let anteprimaSeq = 0;
function chiudiAnteprima() {
    anteprimaSeq++;
    if (markerHover) markerHover.setMap(null);
    if (infoWindowHover) infoWindowHover.close();
}

async function mostraAnteprimaStreetView(targetPos) {
    if (fonteFoto === '3d') return;      // nel 3D non ci sono foto da mostrare in anteprima (e non si consuma Google)
    const mio = ++anteprimaSeq;
    markerHover.setPosition(targetPos);
    if (!markerHover.getMap()) markerHover.setMap(map);

    let url = null;
    let titolo = 'Anteprima';

    if (fonteFoto === 'mapillary' && mlyToken) {
        try {
            const img = await cercaImmagineMapillary(targetPos.lat(), targetPos.lng());
            if (img && img.thumb) { url = img.thumb; titolo = 'Anteprima Mapillary'; }
        } catch (e) { /* si prova Google */ }
    }
    if (mio !== anteprimaSeq) return;

    if (!url && (fonteFoto === 'google' || fallbackGoogle) && mapsKey) {
        if (consumaUso('anteprime', { avvisaAttesa: false }) === 'ok') {
            url = `https://maps.googleapis.com/maps/api/streetview?size=200x120&location=${targetPos.lat()},${targetPos.lng()}&fov=90&heading=235&pitch=10&key=${mapsKey}`;
            titolo = 'Anteprima Street View';
        }
    }

    const box = document.createElement('div');
    box.className = 'sv-preview-box';
    box.style.textAlign = 'center';
    const t = document.createElement('b');
    t.style.cssText = 'font-size:12px; color:#202124;';
    t.textContent = url ? titolo : 'Nessuna anteprima qui';
    box.appendChild(t);
    if (url) {
        box.appendChild(document.createElement('br'));
        const img = document.createElement('img');
        img.src = url;
        img.alt = titolo;
        img.style.cssText = 'border-radius:4px; margin-top:4px; max-width:200px;';
        img.onerror = () => { img.style.display = 'none'; };
        box.appendChild(img);
    }
    infoWindowHover.setContent(box);
    infoWindowHover.open(map, markerHover);
}

// Entro questa distanza dal percorso un clic o il pallino si agganciano al percorso; oltre, si va liberi.
const DISTANZA_AGGANCIO_M = 150;

// Punto del percorso più vicino. Di norma mette anche l'indice del percorso lì; con senzaIndice no.
function trovaPuntoPiuVicinoSulPercorso(targetPos, senzaIndice) {
    if (!currentRoutePath || currentRoutePath.length === 0) return null;
    let closestPoint = currentRoutePath[0];
    let closestIndex = 0;
    let minDistance = Infinity;

    for (let i = 0; i < currentRoutePath.length; i++) {
        const dist = google.maps.geometry.spherical.computeDistanceBetween(targetPos, currentRoutePath[i]);
        if (dist < minDistance) {
            minDistance = dist;
            closestPoint = currentRoutePath[i];
            closestIndex = i;
        }
    }
    if (!senzaIndice) currentPathIndex = closestIndex;
    return closestPoint;
}

function aggiornaIndicePercorsoPiuVicino(targetPos) {
    if (!currentRoutePath || currentRoutePath.length === 0) return;
    let minDistance = Infinity;
    for (let i = 0; i < currentRoutePath.length; i++) {
        const dist = google.maps.geometry.spherical.computeDistanceBetween(targetPos, currentRoutePath[i]);
        if (dist < minDistance) {
            minDistance = dist;
            currentPathIndex = i;
        }
    }
}

// La riproduzione automatica si ferma da sola dopo un certo numero di passi: con Google ogni foto
// conta nel limite giornaliero, e così non si consuma niente se ci si dimentica di fermarla.
const MAX_PASSI_AUTO = { google: 15, mapillary: 40, '3d': 40 };
let passiAuto = 0;
function passoAutoFinito() {
    passiAuto++;
    const max = MAX_PASSI_AUTO[fotoVisibile === 'google' ? 'google' : (fotoVisibile === '3d' ? '3d' : 'mapillary')];
    if (passiAuto <= max) return false;
    fermaRiproduzione();
    mostraMessaggio('Pausa: tocca Play per continuare.', 5000);
    return true;
}
// Con la pagina in secondo piano non si va avanti
document.addEventListener('visibilitychange', () => { if (document.hidden && isPlaying) fermaRiproduzione(); });

function togglePlayRoute() {
    if (isPlaying) {
        fermaRiproduzione();
    } else {
        passiAuto = 0;
        if (fonteFoto === '3d') { avviaPlay3D(); return; }
        if (currentRoutePath.length === 0) {
            avviaCamminata();
            return;
        }
        isPlaying = true;
        aggiornaBottoniPlay();
        playInterval = setInterval(() => {
            if (passoAutoFinito()) return;
            if (currentPathIndex < currentRoutePath.length) {
                isUpdatingFromMap = true;
                setFotoPos(currentRoutePath[currentPathIndex], { forza: true });
                isUpdatingFromMap = false;
                currentPathIndex++;
            } else {
                fermaRiproduzione();
            }
        }, 1000);
    }
}

function fermaRiproduzione() {
    if (playInterval) {
        clearInterval(playInterval);
        playInterval = null;
    }
    isPlaying = false;
    aggiornaBottoniPlay();
}

function stepRouteForward(steps) {
    fermaRiproduzione();

    if (fonteFoto === '3d') { muovi3D(steps * METRI_PER_PASSO_3D); return; }

    if (currentRoutePath.length === 0) {
        passoLibero(steps > 0 ? 1 : -1);
        return;
    }
    currentPathIndex += steps;
    if (currentPathIndex >= currentRoutePath.length) currentPathIndex = currentRoutePath.length - 1;
    if (currentPathIndex < 0) currentPathIndex = 0;

    if (currentRoutePath[currentPathIndex]) {
        isUpdatingFromMap = true;
        setFotoPos(currentRoutePath[currentPathIndex], { forza: true });
        isUpdatingFromMap = false;
    }
}

function setTravelMode(mode, btnElement) {
    document.getElementById("travel-mode").value = mode;
    document.querySelectorAll(".travel-mode-btn").forEach(b => b.classList.remove("active"));
    btnElement.classList.add("active");
    calcolaPercorso();
}

function setupAutocomplete(inputId, checkId) {
    const input = document.getElementById(inputId);
    const check = document.getElementById(checkId);
    if (!input) return;

    const autocomplete = new google.maps.places.Autocomplete(input);
    autocomplete.addListener("place_changed", () => {
        const place = autocomplete.getPlace();
        if (place.geometry && place.geometry.location) {
            input.style.borderColor = "#137333";
            input.style.backgroundColor = "#e6f4ea";
            if (check) check.style.display = "block";
            memorizzaPunto(input, place.geometry.location.lat(), place.geometry.location.lng());
            aggiungiMarkerVerde(place.geometry.location, input.value);
            calcolaPercorso();
        } else {
            input.style.borderColor = "#d93025";
            input.style.backgroundColor = "#fce8e6";
            if (check) check.style.display = "none";
        }
    });

    input.addEventListener("input", () => {
        input.style.borderColor = "#dadce0";
        input.style.backgroundColor = "#f8f9fa";
        if (check) check.style.display = "none";
    });
}

function aggiungiMarkerVerde(location, title) {
    const marker = new google.maps.Marker({
        position: location,
        map: map,
        icon: {
            path: google.maps.SymbolPath.CIRCLE,
            scale: 7,
            fillColor: "#34a853",
            fillOpacity: 1,
            strokeColor: "#ffffff",
            strokeWeight: 2
        },
        title: title,
        draggable: true
    });

    marker.addListener('dragend', (event) => {
        if (consumaUso('geocodifiche', { avvisaAttesa: true }) !== 'ok') return;
        const geocoder = new google.maps.Geocoder();
        geocoder.geocode({ location: event.latLng }, (results, status) => {
            if (status === "OK" && results[0]) {
                marker.setTitle(results[0].formatted_address);
                calcolaPercorso();
            } else {
                avvisaErroreGoogle(status, 'indirizzo');
            }
        });
    });

    markersVerdi.push(marker);
}

function aggiungiTappaIntermedia(valore = "") {
    const container = document.getElementById("tappe-container");
    const div = document.createElement("div");
    div.className = "tappa-row";
    const uniqueId = "tappa-" + Date.now();

    const wrap = document.createElement('div');
    wrap.className = 'input-container';
    wrap.style.cssText = 'width:100%; display:flex; align-items:center; margin-bottom:6px;';
    const icona = document.createElement('span');
    icona.className = 'input-icon';
    icona.textContent = '📍';
    const input = document.createElement('input');
    input.type = 'text';
    input.className = 'tappa-input';
    input.id = uniqueId;
    input.value = valore;
    input.placeholder = 'Aggiungi tappa';
    input.style.cssText = 'flex:1; padding:6px;';
    const check = document.createElement('span');
    check.className = 'status-check';
    check.id = 'check-' + uniqueId;
    check.style.display = 'none';
    check.textContent = '✓';
    wrap.appendChild(icona);
    wrap.appendChild(input);
    wrap.appendChild(check);

    const rimuovi = document.createElement('button');
    rimuovi.className = 'btn-remove-tappa';
    rimuovi.title = 'Rimuovi';
    rimuovi.setAttribute('aria-label', 'Rimuovi la tappa');
    rimuovi.textContent = '×';
    rimuovi.onclick = function () { div.remove(); calcolaPercorso(); };

    div.appendChild(wrap);
    div.appendChild(rimuovi);
    container.appendChild(div);

    if (valore !== "") {
        check.style.display = "block";
    }
    setupAutocomplete(uniqueId, `check-${uniqueId}`);
    return input;
}

function aggiungiTappaDaClick(latLng) {
    if (consumaUso('geocodifiche', { avvisaAttesa: true }) !== 'ok') return;
    const geocoder = new google.maps.Geocoder();
    geocoder.geocode({ location: latLng }, (results, status) => {
        if (status === "OK" && results[0]) {
            const campo = aggiungiTappaIntermedia(results[0].formatted_address);
            if (campo) memorizzaPunto(campo, latLng.lat(), latLng.lng());
            aggiungiMarkerVerde(latLng, results[0].formatted_address);
            calcolaPercorso();
        } else {
            avvisaErroreGoogle(status, 'indirizzo');
        }
    });
}

function avvisaErroreGoogle(status, cosa) {
    if (status === 'OVER_QUERY_LIMIT') {
        mostraMessaggio('Limite giornaliero di Google raggiunto (' + cosa + '). Riprova domani.', 6000);
    } else if (status === 'ZERO_RESULTS') {
        mostraMessaggio('Nessun risultato (' + cosa + ').');
    } else if (status) {
        mostraMessaggio('Errore Google (' + cosa + '): ' + status, 6000);
    }
}

// chiudiSidebar: su telefono, dopo il calcolo richiesto dall'utente, si torna alla mappa.
function calcolaPercorso(chiudiSidebar) {
    const origin = document.getElementById("origin-input").value.trim();
    const destination = document.getElementById("destination-input").value.trim();

    if (!origin || !destination) {
        if (chiudiSidebar === true) mostraMessaggio('Scrivi partenza e destinazione.');
        return;
    }

    // Il sistema scelto decide chi calcola il tracciato
    if (motorePercorso === 'osm') calcolaPercorsoOSM(chiudiSidebar);
    else calcolaPercorsoGoogle(origin, destination, chiudiSidebar);
}

function calcolaPercorsoGoogle(origin, destination, chiudiSidebar) {
    if (consumaUso('percorsi', { avvisaAttesa: true }) !== 'ok') return;

    const mio = ++routeSeq;
    percorsoDaGPX = false;
    allowFreeMovement = false;
    fermaRiproduzione();
    currentPathIndex = 0;

    const mode = document.getElementById("travel-mode").value;
    const tappaInputs = document.querySelectorAll(".tappa-input");
    let waypoints = [];
    tappaInputs.forEach(input => {
        if(input.value.trim() !== "") {
            waypoints.push({ location: input.value, stopover: true });
        }
    });

    const request = {
        origin: origin,
        destination: destination,
        waypoints: waypoints,
        travelMode: google.maps.TravelMode[mode === 'BICYCLING' ? 'DRIVING' : mode],
        provideRouteAlternatives: false
    };

    directionsService.route(request, (result, status) => {
        if (mio !== routeSeq) return;   // nel frattempo è partito un calcolo più recente
        if (status == "OK") {
            if (osmPolyline) osmPolyline.setMap(null);
            directionsRenderer.setMap(map);
            directionsRenderer.setDirections(result);

            const route = result.routes[0];
            let distanzaTotale = 0;
            route.legs.forEach(leg => distanzaTotale += leg.distance.value);
            mostraPercorso(route.overview_path, distanzaTotale, chiudiSidebar);
        } else {
            currentRoutePath = [];
            aggiornaStatoComandi();
            if (status === 'OVER_QUERY_LIMIT') {
                mostraMessaggio('Limite giornaliero dei percorsi raggiunto. Riprova domani.', 6000);
            } else if (status === 'NOT_FOUND' || status === 'ZERO_RESULTS') {
                mostraMessaggio('Percorso non trovato: controlla partenza e destinazione.', 6000);
            } else {
                mostraMessaggio('Non riesco a calcolare il percorso (' + status + ').', 6000);
            }
        }
    });
}

// Quello che succede quando un percorso è pronto, da qualunque sistema arrivi.
function mostraPercorso(path, distanzaTotale, chiudiSidebar) {
    currentRoutePath = path;
    disegnaFrecceDirezione(currentRoutePath);

    const km = (distanzaTotale / 1000).toFixed(1);
    const dislivelloStima = Math.round(distanzaTotale * 0.012);

    document.getElementById("info-distanza").innerText = km + " km";
    document.getElementById("info-dislivello").innerText = `Dislivello: ~${dislivelloStima}m`;

    document.getElementById("submit-route").style.display = "none";
    document.getElementById("route-info").style.display = "block";
    document.getElementById("post-calc-controls").style.display = "flex";
    aggiornaStatoComandi();

    // Con Mapillary la foto va all'inizio del percorso; se si è solo cambiato sistema, resta dov'era
    const memo = posDopoRicalcolo;
    posDopoRicalcolo = null;
    if ((fonteFoto === 'mapillary' || fonteFoto === '3d') && currentRoutePath.length > 0) {
        let dove = currentRoutePath[0];
        if (memo && memo.p && Date.now() - memo.t < 30000) {
            dove = trovaPuntoPiuVicinoSulPercorso(memo.p) || dove;
        }
        setFotoPos(dove, { forza: true });
    }
    if (chiudiSidebar === true && isMobile()) impostaSidebar(false);
}

/* ===== Percorso con OpenStreetMap ===== */
const OSM_SERVER = { DRIVING: 'routed-car', WALKING: 'routed-foot', BICYCLING: 'routed-bike' };

// Coordinate scritte a mano, tipo «46.06, 13.23» (anche quelle messe dall'importazione GPX)
function leggiCoordinate(testo) {
    const m = /^\s*(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)\s*$/.exec(testo || '');
    if (!m) return null;
    const lat = parseFloat(m[1]), lng = parseFloat(m[2]);
    if (Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
    return { lat: lat, lng: lng };
}

// Ricorda le coordinate di un campo, valide finché il testo non cambia: così non si cerca due volte lo stesso indirizzo.
function memorizzaPunto(input, lat, lng) {
    input.dataset.lat = String(lat);
    input.dataset.lng = String(lng);
    input.dataset.testo = input.value.trim();
}
function datiPunto(input) {
    return { lat: input.dataset.lat, lng: input.dataset.lng, testo: input.dataset.testo };
}
function impostaDatiPunto(input, d) {
    if (d && d.lat) {
        input.dataset.lat = d.lat; input.dataset.lng = d.lng; input.dataset.testo = d.testo;
    } else {
        delete input.dataset.lat; delete input.dataset.lng; delete input.dataset.testo;
    }
}

// Dal testo di un campo alle coordinate (usa Google solo se serve, e conta nel limite).
function risolviPunto(input) {
    return new Promise((ok, ko) => {
        const testo = input.value.trim();
        if (input.dataset.lat && input.dataset.testo === testo) {
            ok({ lat: parseFloat(input.dataset.lat), lng: parseFloat(input.dataset.lng) });
            return;
        }
        const c = leggiCoordinate(testo);
        if (c) { ok(c); return; }
        if (consumaUso('geocodifiche', { attesaMs: 0 }) !== 'ok') { ko({ avvisato: true }); return; }
        new google.maps.Geocoder().geocode({ address: testo, region: 'it' }, (results, status) => {
            if (status === 'OK' && results && results[0]) {
                const p = results[0].geometry.location;
                memorizzaPunto(input, p.lat(), p.lng());
                ok({ lat: p.lat(), lng: p.lng() });
            } else {
                ko({ status: status, testo: testo });
            }
        });
    });
}

// Riporta il tracciato a punti a distanza regolare (circa 'passo' metri): foto e riproduzione scorrono in modo uniforme.
function ricampionaPercorso(coord, passo) {
    const out = [{ lat: coord[0][1], lng: coord[0][0] }];
    let acc = 0;
    for (let i = 1; i < coord.length; i++) {
        const lng0 = coord[i - 1][0], lat0 = coord[i - 1][1];
        const lng1 = coord[i][0], lat1 = coord[i][1];
        const seg = distanzaM(lat0, lng0, lat1, lng1);
        if (seg === 0) continue;
        let pos = 0;
        while (acc + (seg - pos) >= passo) {
            pos += passo - acc;
            const t = pos / seg;
            out.push({ lat: lat0 + (lat1 - lat0) * t, lng: lng0 + (lng1 - lng0) * t });
            acc = 0;
        }
        acc += seg - pos;
    }
    const ult = coord[coord.length - 1];
    const ultOut = out[out.length - 1];
    if (distanzaM(ultOut.lat, ultOut.lng, ult[1], ult[0]) > 1) out.push({ lat: ult[1], lng: ult[0] });
    return out;
}

async function calcolaPercorsoOSM(chiudiSidebar) {
    const origine = document.getElementById('origin-input');
    const destinazione = document.getElementById('destination-input');
    if (consumaUso('osm', { avvisaAttesa: true }) !== 'ok') return;

    const mio = ++routeSeq;
    percorsoDaGPX = false;
    allowFreeMovement = false;
    fermaRiproduzione();
    currentPathIndex = 0;

    const mode = document.getElementById('travel-mode').value;
    const campi = [origine]
        .concat(Array.from(document.querySelectorAll('.tappa-input')).filter(i => i.value.trim() !== ''))
        .concat([destinazione]);

    let punti;
    try {
        punti = await Promise.all(campi.map(risolviPunto));
    } catch (e) {
        if (mio !== routeSeq) return;
        if (e && e.status === 'OVER_QUERY_LIMIT') avvisaErroreGoogle(e.status, 'indirizzo');
        else if (!(e && e.avvisato)) mostraMessaggio('Non trovo uno dei luoghi' + (e && e.testo ? ' («' + e.testo + '»)' : '') + ': controlla partenza, tappe e destinazione.', 6000);
        return;
    }
    if (mio !== routeSeq) return;

    const coordUrl = punti.map(p => p.lng.toFixed(6) + ',' + p.lat.toFixed(6)).join(';');
    const url = 'https://routing.openstreetmap.de/' + (OSM_SERVER[mode] || 'routed-car')
        + '/route/v1/driving/' + coordUrl + '?overview=full&geometries=geojson&steps=false';

    let json = null;
    let guasto = false;
    try {
        const r = await fetch(url);
        if (r.ok) json = await r.json();
        else guasto = true;
    } catch (e) {
        guasto = true;
    }
    if (mio !== routeSeq) return;

    if (guasto) {
        // Il servizio non risponde: si ripiega su Google
        mostraMessaggio('Il servizio di percorsi OpenStreetMap non risponde: uso Google.', 5000);
        calcolaPercorsoGoogle(origine.value.trim(), destinazione.value.trim(), chiudiSidebar);
        return;
    }
    if (!json || json.code !== 'Ok' || !json.routes || !json.routes[0]) {
        currentRoutePath = [];
        aggiornaStatoComandi();
        mostraMessaggio('OpenStreetMap non trova un percorso tra questi punti. Prova un altro mezzo o sposta un punto.', 6000);
        return;
    }

    const rotta = json.routes[0];
    const coord = rotta.geometry.coordinates;
    const tutti = coord.map(c => new google.maps.LatLng(c[1], c[0]));
    const path = ricampionaPercorso(coord, 30).map(p => new google.maps.LatLng(p.lat, p.lng));

    // Disegno: la linea blu come quella di Google, senza i segnaposto di Google
    if (directionsRenderer) directionsRenderer.setMap(null);
    if (osmPolyline) osmPolyline.setMap(null);
    osmPolyline = new google.maps.Polyline({ path: tutti, map: map, strokeColor: '#4285f4', strokeOpacity: 0.9, strokeWeight: 6 });
    const limiti = new google.maps.LatLngBounds();
    tutti.forEach(p => limiti.extend(p));
    map.fitBounds(limiti);

    mostraPercorso(path, rotta.distance, chiudiSidebar);
}

function disegnaFrecceDirezione(path) {
    if (routeArrows && routeArrows.length > 0) {
        routeArrows.forEach(arrow => arrow.setMap(null));
    }
    routeArrows = [];

    for (let i = 5; i < path.length - 5; i += 12) {
        const current = path[i];
        const next = path[i + 1];
        const heading = google.maps.geometry.spherical.computeHeading(current, next);

        const arrowMarker = new google.maps.Marker({
            position: current,
            map: map,
            icon: {
                path: google.maps.SymbolPath.FORWARD_CLOSED_ARROW,
                scale: 4.5,
                fillColor: "#1a73e8",
                fillOpacity: 1,
                strokeColor: "#ffffff",
                strokeWeight: 1.5,
                rotation: heading
            },
            clickable: false
        });
        routeArrows.push(arrowMarker);
    }
}

function allineaStreetViewAllaStrada(currentPos) {
    if (currentRoutePath.length < 2) return;
    let closestIndex = 0;
    let minDistance = Infinity;

    for (let i = 0; i < currentRoutePath.length; i++) {
        const dist = google.maps.geometry.spherical.computeDistanceBetween(currentPos, currentRoutePath[i]);
        if (dist < minDistance) {
            minDistance = dist;
            closestIndex = i;
        }
    }

    if (closestIndex < currentRoutePath.length - 1) {
        const heading = google.maps.geometry.spherical.computeHeading(
            currentRoutePath[closestIndex],
            currentRoutePath[closestIndex + 1]
        );
        panorama.setPov({ heading: heading, pitch: 0 });
    }
}

function invertiPercorso() {
    const originInput = document.getElementById("origin-input");
    const destInput = document.getElementById("destination-input");
    const tappaInputs = document.querySelectorAll(".tappa-input");
    // Le coordinate ricordate seguono i testi, così non si cercano di nuovo gli indirizzi
    const datiO = datiPunto(originInput), datiD = datiPunto(destInput);
    const datiT = Array.from(tappaInputs).map(datiPunto);

    const temp = originInput.value;
    originInput.value = destInput.value;
    destInput.value = temp;
    impostaDatiPunto(originInput, datiD);
    impostaDatiPunto(destInput, datiO);

    let valoriTappe = Array.from(tappaInputs).map(i => i.value).reverse();
    tappaInputs.forEach((input, index) => {
        input.value = valoriTappe[index];
        impostaDatiPunto(input, datiT[datiT.length - 1 - index]);
    });

    calcolaPercorso();
}

// Toglie il percorso e riporta l'app all'avvio pulito. La foto resta dove si è.
function cancellaPercorso() {
    fermaRiproduzione();
    ++routeSeq;                      // un calcolo ancora in corso non deve far riapparire il percorso
    currentRoutePath = [];
    currentPathIndex = 0;
    percorsoDaGPX = false;
    allowFreeMovement = false;
    posDopoRicalcolo = null;
    if (directionsRenderer) directionsRenderer.setMap(null);
    if (osmPolyline) { osmPolyline.setMap(null); osmPolyline = null; }
    if (routeArrows) routeArrows.forEach(a => a.setMap(null));
    routeArrows = [];
    markersVerdi.forEach(m => m.setMap(null));
    markersVerdi = [];
    document.querySelectorAll('.tappa-row').forEach(r => r.remove());
    ['origin-input', 'destination-input'].forEach(id => {
        const campo = document.getElementById(id);
        campo.value = '';
        impostaDatiPunto(campo, {});
    });
    ['check-origin', 'check-dest'].forEach(id => { const c = document.getElementById(id); if (c) c.style.display = 'none'; });
    document.getElementById('submit-route').style.display = 'block';
    document.getElementById('route-info').style.display = 'none';
    document.getElementById('post-calc-controls').style.display = 'none';
    document.getElementById('info-distanza').innerText = '0 km';
    if (isMobile() && modoTappa) impostaModoTappa(false);
    aggiornaStatoComandi();
    mostraMessaggio('Percorso cancellato.', 3000);
}

function mostraPulsanteCalcola() {
    document.getElementById("submit-route").style.display = "block";
    document.getElementById("route-info").style.display = "none";
    document.getElementById("post-calc-controls").style.display = "none";
    calcolaPercorso();
}

function importaGPX(event) {
    const file = event.target.files[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = function(e) {
        const parser = new DOMParser();
        const xmlDoc = parser.parseFromString(e.target.result, "text/xml");
        const trkpts = xmlDoc.getElementsByTagName("trkpt");

        if (trkpts.length > 0) {
            let gpxPath = [];
            for (let i = 0; i < trkpts.length; i++) {
                const lat = parseFloat(trkpts[i].getAttribute("lat"));
                const lon = parseFloat(trkpts[i].getAttribute("lon"));
                gpxPath.push(new google.maps.LatLng(lat, lon));
            }

            document.getElementById("origin-input").value = `${trkpts[0].getAttribute("lat")}, ${trkpts[0].getAttribute("lon")}`;
            document.getElementById("destination-input").value = `${trkpts[trkpts.length-1].getAttribute("lat")}, ${trkpts[trkpts.length-1].getAttribute("lon")}`;

            currentRoutePath = gpxPath;
            percorsoDaGPX = true;
            ++routeSeq;
            if (directionsRenderer) directionsRenderer.setMap(null);
            if (osmPolyline) osmPolyline.setMap(null);

            disegnaFrecceDirezione(gpxPath);
            map.setCenter(gpxPath[0]);

            let distGPX = 0;
            for(let i=0; i<gpxPath.length-1; i++) {
                distGPX += google.maps.geometry.spherical.computeDistanceBetween(gpxPath[i], gpxPath[i+1]);
            }
            const km = (distGPX / 1000).toFixed(1);
            document.getElementById("info-distanza").innerText = km + " km (GPX)";
            document.getElementById("route-info").style.display = "block";
            document.getElementById("post-calc-controls").style.display = "flex";
            aggiornaStatoComandi();

            mostraMessaggio("Traccia GPX importata: è il percorso da seguire.", 5000);
            if (isMobile()) impostaSidebar(false);
        } else {
            mostraMessaggio("Il file GPX non contiene tracce (trkpt).", 6000);
        }
    };
    reader.readAsText(file);
}

function apriMyMaps() {
    window.open("https://www.google.com/maps/about/mymaps/", "_blank");
}
