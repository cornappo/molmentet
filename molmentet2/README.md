# Molmentet 2
Si cammina con le frecce, solo sugli archi del grafo di OpenStreetMap. Sito statico, nessun server.
- `grafo.js`: la posizione è { arco, f, verso }, quindi non può uscire dalle strade.
- `app.js`: mappa e frecce. `strade-osm.js` arriva da molmentet, senza filtri: tutte le vie `highway`.
- Prove: `node prova.js`
Dati © OpenStreetMap, ODbL.
