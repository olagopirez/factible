# @factible/bcu

## 0.1.1

### Patch Changes

- 27e3bfb: `monedas()` devolvía siempre `[]`: el parser buscaba ítems `<wsmonedasout.dato>`, pero BCU los envía como `<wsmonedasout.Linea>` (así figura también en el WSDL público). Ahora devuelve la lista completa de monedas.
