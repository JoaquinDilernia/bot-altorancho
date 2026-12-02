// Índice en memoria para la búsqueda global de conversaciones.
//
// La búsqueda tiene que mirar TODAS las conversaciones (incluye archivadas y
// el texto de los mensajes), y antes leía la colección entera (~17k docs con
// todo su historial) en cada búsqueda: ~1,7M lecturas/día y el grueso del
// tráfico de salida de Firestore. Ahora se carga una vez y un listener sobre
// `updatedAt >= inicio de la carga` trae solo lo que cambia (cada doc cambiado
// se cobra una vez). Se reconstruye entero cada REBUILD_MS para no arrastrar
// diferencias (docs borrados o escritos sin tocar updatedAt).
//
// Cada entrada guarda solo lo que la búsqueda necesita (`project`), no el doc
// completo, para que el índice no ocupe la memoria de 17k historiales.
export const REBUILD_MS = 6 * 60 * 60 * 1000;

export function createSearchIndex({ loadAll, listenSince, project, label = 'search', now = Date.now }) {
  let entries = null;      // Map id → entrada proyectada
  let builtAt = 0;
  let building = null;     // carga en curso (los pedidos simultáneos la comparten)
  let unsub = null;

  function startListener(since) {
    if (unsub) unsub();
    unsub = listenSince(
      since,
      (changes) => {
        if (!entries) return;
        for (const { type, id, data } of changes) {
          if (type === 'removed') entries.delete(id);
          else entries.set(id, project(id, data));
        }
      },
      (err) => {
        console.error(`[searchIndex:${label}]`, err.message);
        // Sin listener el índice se desactualiza: se descarta y la próxima
        // búsqueda lo vuelve a cargar.
        unsub = null;
        entries = null;
        builtAt = 0;
      },
    );
  }

  async function build() {
    const startedAt = new Date(now());
    const docs = await loadAll();
    const map = new Map();
    for (const { id, data } of docs) map.set(id, project(id, data));
    entries = map;
    builtAt = now();
    // Desde el inicio de la carga: lo que cambió mientras se leía entra igual.
    startListener(startedAt);
  }

  return {
    async getEntries() {
      const stale = !entries || now() - builtAt >= REBUILD_MS;
      if (stale && !building) {
        building = build().finally(() => { building = null; });
        // Una reconstrucción en segundo plano puede fallar sin nadie esperándola:
        // se loguea acá para que no sea un rechazo sin manejar (tira el proceso).
        building.catch((err) => console.error(`[searchIndex:${label}] carga`, err.message));
      }
      // Índice vencido pero cargado: se sirve mientras se reconstruye.
      if (entries) return [...entries.values()];
      await building;
      return [...entries.values()];
    },
    stop() {
      if (unsub) unsub();
      unsub = null;
      entries = null;
      builtAt = 0;
    },
  };
}
