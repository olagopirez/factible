---
'@factible/bcu': minor
---

`cotizaciones()` devuelve `[]` cuando ninguna moneda pedida tiene dato en el rango (BCU responde error 100). Antes lanzaba una excepción. `cotizacion()` sigue lanzando si no hay dato, y los demás errores del servicio no cambian.

Caché opcional en memoria: `new BcuClient({ cache: true })`. Guarda las consultas exactas hasta el último cierre: las que tienen datos no vencen y las vacías vencen a las 24 horas. `ultimoCierre()` vence a los 15 minutos y `monedas()` a las 24 horas. Opciones: `cache: { ultimoCierreTtlMs, maxEntradas }` (tope de consultas guardadas, default 500).
