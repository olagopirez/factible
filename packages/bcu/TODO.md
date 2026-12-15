# TODO — preguntas abiertas y deuda técnica

Cosas que no queremos olvidar mientras avanzamos. Cuando se resuelva una, moverla a "Resueltas" con la respuesta.

## Para confirmar contra el servicio real

- [ ] ⚠️ **Fila de relleno del error 100.** El mock `RESPUESTA_SIN_COTIZACION` (test/bcu.test.ts) se armó con lo observado en el issue #6: `status 0`, `codigoerror 100`, "No existe cotización para la fecha indicada" y una fila con `Moneda 0` y `TCC 0.000000`. El resto de los campos de esa fila (Fecha, Nombre, TCV, etc.) no está confirmado; reemplazar por una respuesta real capturada.
- [ ] ⚠️ **¿BCU corrige o publica con atraso?** Las consultas con datos hasta el último cierre se guardan sin vencimiento, asumiendo que BCU no corrige una cotización ya publicada. Las consultas vacías vencen a las 24 horas porque no está confirmado que BCU nunca publique una serie con atraso.
