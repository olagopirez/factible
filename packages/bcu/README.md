# @factible/bcu

Cotizaciones oficiales del **Banco Central del Uruguay**, tipadas y sin dependencias. API pública de BCU — sin credenciales ni trámites.

```ts
import { BcuClient, MONEDAS } from '@factible/bcu';

const bcu = new BcuClient();

// La cotización más reciente del dólar
const usd = await bcu.cotizacion(MONEDAS.DOLAR_USA);
usd.venta;  // 40.35
usd.compra; // 39.85

// Rango de fechas, varias monedas
const historico = await bcu.cotizaciones({
  monedas: [MONEDAS.DOLAR_USA, MONEDAS.EURO],
  desde: '2026-06-01',
  hasta: '2026-06-30',
});
// Si ninguna moneda tiene dato en el rango (fin de semana, feriado, fecha futura): []

await bcu.ultimoCierre(); // '2026-07-03'
await bcu.monedas();      // lista completa de monedas y códigos BCU
```

## Caché opcional

BCU publica cotizaciones una vez por día hábil. Para no consultar el servicio en cada pedido:

```ts
const bcu = new BcuClient({ cache: true });

// o con opciones propias
const bcu2 = new BcuClient({ cache: { ultimoCierreTtlMs: 5 * 60_000, maxEntradas: 100 } });
```

- Se guardan las consultas exactas (monedas, desde, hasta y grupo) cuyo `hasta` ya cerró, es decir, hasta el último cierre. Las fechas posteriores no se guardan, porque pueden no estar publicadas todavía.
- Las consultas con datos no vencen: BCU ya las publicó. Las consultas sin datos vencen a las 24 horas, por si BCU publica una serie con atraso.
- `ultimoCierre()` vence a los 15 minutos (`ultimoCierreTtlMs`) y `monedas()` a las 24 horas.
- Se guardan hasta 500 consultas (`maxEntradas`); al pasar el tope se descarta la más vieja.
- La caché vive en memoria y es de cada instancia de `BcuClient`. Devuelve copias, así que modificar un resultado no la altera.

## Tests

Los tests corren contra un BCU simulado. Para verificar contra el servicio real:

```bash
BCU_E2E=1 npm test
```

Parte del ecosistema [factible](../../README.md). MIT.
