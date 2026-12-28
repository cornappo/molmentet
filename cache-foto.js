/* =====================================================================
   PROVA: cache di UNA sola foto Mapillary.
   Serve a vedere se il meccanismo funziona prima di farlo per tutte le foto:
   - la foto si salva solo quando qualcuno la guarda (mai scaricate in blocco);
   - si salva con autore, fonte, licenza, data di ripresa e data di scadenza (30 giorni);
   - un contatore dice quante volte la foto è già pronta (HIT) e quante no (MISS).
   Limiti voluti per la prova: al massimo MAX_FOTO foto alla volta, solo indirizzi
   immagine di Mapillary, niente file cancellati (una foto scaduta viene riscritta).
   Su Render Free il disco si svuota a ogni riavvio: per ora va bene, è una prova.
   ===================================================================== */
const fs = require('fs');
const os = require('os');
const path = require('path');
const axios = require('axios');

const GIORNI = 30;
const MAX_FOTO = 1;
const MAX_BYTE = 6 * 1024 * 1024;
const DIR = process.env.CACHE_FOTO_DIR || path.join(os.tmpdir(), 'molmentet-foto');
// Le immagini di Mapillary stanno su scontent*.fbcdn.net o su *.mapillary.com.
const HOST_OK = /^(scontent[a-z0-9.-]*\.fbcdn\.net|[a-z0-9-]+\.mapillary\.com)$/i;
// Solo per i test automatici: un indirizzo locale in più (con la porta, es. 127.0.0.1:4010). In produzione non c'è.
const HOST_PROVA = process.env.CACHE_FOTO_HOST_PROVA || null;

const stat = { hit: 0, miss: 0, rifiutate: 0, errori: 0 };
const inVolo = new Map();

try { fs.mkdirSync(DIR, { recursive: true }); } catch (e) { console.error('Cache foto: cartella non creata:', e.message); }

function percorsi(id) { return { img: path.join(DIR, id + '.jpg'), meta: path.join(DIR, id + '.json') }; }

function leggiMeta(id) {
    try {
        const p = percorsi(id);
        const m = JSON.parse(fs.readFileSync(p.meta, 'utf8'));
        return fs.existsSync(p.img) ? m : null;
    } catch (e) { return null; }
}
function valida(m) { return !!m && Date.parse(m.scade_il) > Date.now(); }

function foto() {
    let ids = [];
    try { ids = fs.readdirSync(DIR).filter((n) => /^\d+\.json$/.test(n)).map((n) => n.replace('.json', '')); } catch (e) { /* cartella assente */ }
    return ids.map(leggiMeta).filter(Boolean);
}

function pulisci(s, max) {
    if (s == null) return null;
    const t = String(s).replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, max);
    return t || null;
}

// Controlla che l'indirizzo sia un'immagine Mapillary (o l'indirizzo locale dei test).
function indirizzoOk(u) {
    let x;
    try { x = new URL(u); } catch (e) { return false; }
    if (HOST_PROVA && x.host === HOST_PROVA && x.protocol === 'http:') return true;
    return x.protocol === 'https:' && !x.port && HOST_OK.test(x.hostname);
}

async function scarica(id, u, autore, data) {
    const r = await axios.get(u, {
        responseType: 'arraybuffer', timeout: 10000, maxRedirects: 0,
        maxContentLength: MAX_BYTE, maxBodyLength: MAX_BYTE,
        validateStatus: (s) => s === 200
    });
    const tipo = String(r.headers['content-type'] || '');
    if (!/^image\//i.test(tipo)) throw new Error('non è un\'immagine');
    const buf = Buffer.from(r.data);
    const ora = new Date();
    const meta = {
        id,
        fonte: 'Mapillary',
        licenza: 'CC BY-SA',
        autore: pulisci(autore, 80),
        ripresa_il: pulisci(data, 40),
        host_origine: new URL(u).host,
        tipo,
        byte: buf.length,
        salvata_il: ora.toISOString(),
        scade_il: new Date(ora.getTime() + GIORNI * 86400000).toISOString()
    };
    const p = percorsi(id);
    // Si scrive prima in un file provvisorio e poi lo si rinomina: nessuno vede mai una foto a metà.
    fs.writeFileSync(p.img + '.tmp', buf);
    fs.renameSync(p.img + '.tmp', p.img);
    fs.writeFileSync(p.meta + '.tmp', JSON.stringify(meta, null, 2));
    fs.renameSync(p.meta + '.tmp', p.meta);
    return meta;
}

module.exports = function montaCacheFoto(app) {
    app.get('/api/mly-foto/:id', async (req, res) => {
        const id = req.params.id;
        if (!/^\d{5,20}$/.test(id)) return res.status(400).json({ errore: 'Numero foto non valido.' });
        const invia = (m, esito) => {
            res.set({
                'Content-Type': m.tipo || 'image/jpeg',
                'X-Cache': esito,
                'X-Foto-Autore': encodeURIComponent(m.autore || ''),
                'X-Foto-Scade': m.scade_il,
                'Cache-Control': 'private, max-age=600',
                'Access-Control-Expose-Headers': 'X-Cache, X-Foto-Autore, X-Foto-Scade'
            });
            res.sendFile(percorsi(id).img);
        };

        const m0 = leggiMeta(id);
        if (valida(m0)) { stat.hit++; return invia(m0, 'HIT'); }

        stat.miss++;
        const u = req.query.u;
        if (!u) return res.status(404).json({ errore: 'Non è in cache e manca l\'indirizzo della foto.' });
        if (!indirizzoOk(u)) { stat.rifiutate++; return res.status(400).json({ errore: 'Indirizzo non consentito: solo immagini Mapillary.' }); }
        // Prova: una foto sola. Le foto scadute non contano e vengono riscritte.
        const altre = foto().filter((m) => valida(m) && m.id !== id);
        if (altre.length >= MAX_FOTO) { stat.rifiutate++; return res.status(403).json({ errore: 'Prova: la cache tiene una foto sola e ne ha già una.' }); }

        try {
            if (!inVolo.has(id)) inVolo.set(id, scarica(id, u, req.query.autore, req.query.data).finally(() => inVolo.delete(id)));
            const m = await inVolo.get(id);
            return invia(m, 'MISS');
        } catch (e) {
            stat.errori++;
            console.error('Cache foto: errore su', id, '-', e.message);
            return res.status(502).json({ errore: 'Non sono riuscito a scaricare la foto da Mapillary.' });
        }
    });

    app.get('/api/mly-cache-stats', (req, res) => {
        res.json({ prova: true, max_foto: MAX_FOTO, giorni: GIORNI, ...stat, foto: foto() });
    });
};
