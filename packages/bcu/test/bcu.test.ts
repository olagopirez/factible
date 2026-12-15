import { createServer, type Server } from 'node:http';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { BcuClient, MONEDAS } from '../src/index.js';

const RESPUESTA_COTIZACIONES = `<?xml version="1.0" encoding="utf-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
<SOAP-ENV:Body><cot:wsbcucotizaciones.ExecuteResponse xmlns:cot="Cotiza"><cot:Salida>
<cot:respuestastatus><cot:status>1</cot:status><cot:codigoerror>0</cot:codigoerror><cot:mensaje/></cot:respuestastatus>
<cot:datoscotizaciones>
<cot:datoscotizaciones.dato xmlns:cot="Cotiza">
  <cot:Fecha>2026-07-03</cot:Fecha><cot:Moneda>2225</cot:Moneda>
  <cot:Nombre>DLS. USA BILLETE</cot:Nombre><cot:CodigoISO>DLS.</cot:CodigoISO>
  <cot:Emisor>ESTADOS UNIDOS</cot:Emisor>
  <cot:TCC>40.230000</cot:TCC><cot:TCV>40.230000</cot:TCV>
  <cot:ArbAct>1.000000</cot:ArbAct><cot:FormaArbitrar>0</cot:FormaArbitrar>
</cot:datoscotizaciones.dato>
<cot:datoscotizaciones.dato xmlns:cot="Cotiza">
  <cot:Fecha>2026-07-03</cot:Fecha><cot:Moneda>1111</cot:Moneda>
  <cot:Nombre>EURO</cot:Nombre><cot:CodigoISO>EURO</cot:CodigoISO>
  <cot:TCC>43.100000</cot:TCC><cot:TCV>44.200000</cot:TCV>
</cot:datoscotizaciones.dato>
</cot:datoscotizaciones>
</cot:Salida></cot:wsbcucotizaciones.ExecuteResponse></SOAP-ENV:Body></SOAP-ENV:Envelope>`;

// Respuesta de BCU cuando ninguna moneda pedida tiene dato en el rango (fin de semana, feriado,
// fecha futura): status 0, código 100 y una fila de relleno con Moneda 0.
// ⚠️ Armada con lo que reportó el mantenedor en el issue #6 (status, código, mensaje, Moneda 0 y
// TCC 0.000000); el resto de los campos de la fila de relleno no está confirmado contra BCU real.
const RESPUESTA_SIN_COTIZACION = `<?xml version="1.0" encoding="utf-8"?>
<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
<SOAP-ENV:Body><cot:wsbcucotizaciones.ExecuteResponse xmlns:cot="Cotiza"><cot:Salida>
<cot:respuestastatus><cot:status>0</cot:status><cot:codigoerror>100</cot:codigoerror><cot:mensaje>No existe cotización para la fecha indicada</cot:mensaje></cot:respuestastatus>
<cot:datoscotizaciones>
<cot:datoscotizaciones.dato xmlns:cot="Cotiza">
  <cot:Fecha></cot:Fecha><cot:Moneda>0</cot:Moneda>
  <cot:Nombre></cot:Nombre><cot:CodigoISO></cot:CodigoISO>
  <cot:Emisor></cot:Emisor>
  <cot:TCC>0.000000</cot:TCC><cot:TCV>0.000000</cot:TCV>
  <cot:ArbAct>0.000000</cot:ArbAct><cot:FormaArbitrar>0</cot:FormaArbitrar>
</cot:datoscotizaciones.dato>
</cot:datoscotizaciones>
</cot:Salida></cot:wsbcucotizaciones.ExecuteResponse></SOAP-ENV:Body></SOAP-ENV:Envelope>`;

// Cualquier otro error del servicio (código ilustrativo, distinto de 100) sigue lanzando.
const RESPUESTA_OTRO_ERROR = RESPUESTA_SIN_COTIZACION
  .replace('<cot:codigoerror>100</cot:codigoerror>', '<cot:codigoerror>1</cot:codigoerror>')
  .replace('No existe cotización para la fecha indicada', 'Error interno del servicio');

const RESPUESTA_CIERRE = `<?xml version="1.0"?><SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">
<SOAP-ENV:Body><n:wsultimocierre.ExecuteResponse xmlns:n="Cotiza"><n:Salida><n:Fecha>2026-07-03</n:Fecha></n:Salida></n:wsultimocierre.ExecuteResponse></SOAP-ENV:Body></SOAP-ENV:Envelope>`;

let server: Server;
let baseUrl: string;
const pedidos: { path: string; body: string }[] = [];
/** Si se setea, awsbcucotizaciones responde esto en vez de RESPUESTA_COTIZACIONES. */
let respuestaCotizaciones: string | undefined;

beforeAll(async () => {
  server = createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      pedidos.push({ path: req.url ?? '', body });
      res.setHeader('Content-Type', 'text/xml');
      if (req.url?.includes('ultimocierre')) return res.end(RESPUESTA_CIERRE);
      res.end(respuestaCotizaciones ?? RESPUESTA_COTIZACIONES);
    });
  });
  await new Promise<void>((r) => server.listen(0, () => r()));
  baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(() => server.close());

describe('BcuClient', () => {
  it('consulta cotizaciones y las tipa', async () => {
    const bcu = new BcuClient({ baseUrl });
    const r = await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA, MONEDAS.EURO], desde: '2026-07-03' });

    expect(r).toHaveLength(2);
    expect(r[0]).toMatchObject({
      fecha: '2026-07-03', moneda: 2225, codigoIso: 'DLS.',
      compra: 40.23, venta: 40.23, emisor: 'ESTADOS UNIDOS',
    });
    expect(r[1]!.emisor).toBeUndefined();

    const pedido = pedidos.at(-1)!;
    expect(pedido.path).toContain('awsbcucotizaciones');
    expect(pedido.body).toContain('<cot:item>2225</cot:item>');
    expect(pedido.body).toContain('<cot:FechaDesde>2026-07-03</cot:FechaDesde>');
    expect(pedido.body).toContain('<cot:Grupo>0</cot:Grupo>');
  });

  it('ultimoCierre devuelve la fecha', async () => {
    const bcu = new BcuClient({ baseUrl });
    expect(await bcu.ultimoCierre()).toBe('2026-07-03');
  });

  it('cotizacion() sin fecha usa el último cierre', async () => {
    const bcu = new BcuClient({ baseUrl });
    const c = await bcu.cotizacion(MONEDAS.DOLAR_USA);
    expect(c.moneda).toBe(2225);
    const consultas = pedidos.slice(-2);
    expect(consultas[0]!.path).toContain('ultimocierre');
    expect(consultas[1]!.body).toContain('2026-07-03');
  });

  it('devuelve [] cuando ninguna moneda tiene dato en el rango (error 100), sin la fila de relleno', async () => {
    respuestaCotizaciones = RESPUESTA_SIN_COTIZACION;
    const bcu = new BcuClient({ baseUrl });
    expect(await bcu.cotizaciones({ monedas: [2225], desde: '2026-06-27', hasta: '2026-06-28' })).toEqual([]);
    respuestaCotizaciones = undefined;
  });

  it('cotizacion() sigue lanzando cuando no hay dato', async () => {
    respuestaCotizaciones = RESPUESTA_SIN_COTIZACION;
    const bcu = new BcuClient({ baseUrl });
    await expect(bcu.cotizacion(MONEDAS.DOLAR_USA, '2026-06-28')).rejects.toThrow(/día no hábil/);
    respuestaCotizaciones = undefined;
  });

  it('los demás errores del servicio siguen siendo excepciones con mensaje', async () => {
    respuestaCotizaciones = RESPUESTA_OTRO_ERROR;
    const bcu = new BcuClient({ baseUrl });
    await expect(bcu.cotizaciones({ monedas: [2225], desde: '2026-01-01' })).rejects.toThrow(
      /Error interno del servicio \(status 0, código 1\)/,
    );
    respuestaCotizaciones = undefined;
  });
});

describe('BcuClient con cache', () => {
  const llamadas = (servicio: string) => pedidos.filter((p) => p.path.includes(servicio)).length;
  const MINUTO = 60_000;

  const HORA = 60 * MINUTO;

  afterEach(() => {
    vi.useRealTimers();
    respuestaCotizaciones = undefined;
  });

  it('sin cache: cada consulta le pega al servicio', async () => {
    const bcu = new BcuClient({ baseUrl });
    const antes = llamadas('awsbcucotizaciones');
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(2);
  });

  it('cachea cotizaciones de fechas ya cerradas', async () => {
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('awsbcucotizaciones');
    const a = await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA, MONEDAS.EURO], desde: '2026-07-03' });
    // mismas monedas en otro orden = misma consulta
    const b = await bcu.cotizaciones({ monedas: [MONEDAS.EURO, MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(1);
    expect(b).toEqual(a);
  });

  it('los resultados con datos no vencen', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('awsbcucotizaciones');
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    vi.setSystemTime(Date.now() + 30 * 24 * HORA);
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(1);
  });

  it('un histórico ya guardado no vuelve a consultar ultimoCierre', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('ultimocierre');
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    expect(llamadas('ultimocierre') - antes).toBe(1);
    vi.setSystemTime(Date.now() + 16 * MINUTO);
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    expect(llamadas('ultimocierre') - antes).toBe(1);
  });

  it('el grupo es parte de la clave', async () => {
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('awsbcucotizaciones');
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03', grupo: 1 });
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03', grupo: 2 });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(2);
  });

  it('devuelve copias: mutar el array o los objetos no altera la cache', async () => {
    const bcu = new BcuClient({ baseUrl, cache: true });
    const a = await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    a[0]!.venta = 0;
    a.length = 0;
    const b = await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' });
    expect(b).toHaveLength(2);
    expect(b[0]!.venta).toBe(40.23);
    b.pop();
    expect(await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-03' })).toHaveLength(2);
  });

  it('no cachea fechas posteriores al último cierre', async () => {
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('awsbcucotizaciones');
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-06' });
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-06' });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(2);
  });

  it('guarda una consulta sin datos anterior al cierre, y vence a las 24 horas', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    respuestaCotizaciones = RESPUESTA_SIN_COTIZACION;
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('awsbcucotizaciones');
    await expect(bcu.cotizacion(MONEDAS.DOLAR_USA, '2026-06-28')).rejects.toThrow(/día no hábil/);
    await expect(bcu.cotizacion(MONEDAS.DOLAR_USA, '2026-06-28')).rejects.toThrow(/día no hábil/);
    expect(llamadas('awsbcucotizaciones') - antes).toBe(1);
    vi.setSystemTime(Date.now() + 23 * HORA);
    expect(await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-06-28' })).toEqual([]);
    expect(llamadas('awsbcucotizaciones') - antes).toBe(1);
    vi.setSystemTime(Date.now() + 2 * HORA);
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-06-28' });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(2);
  });

  it('no guarda una consulta sin datos posterior al cierre', async () => {
    respuestaCotizaciones = RESPUESTA_SIN_COTIZACION;
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('awsbcucotizaciones');
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-06' });
    await bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: '2026-07-06' });
    expect(llamadas('awsbcucotizaciones') - antes).toBe(2);
  });

  it('con maxEntradas descarta la consulta más vieja', async () => {
    const bcu = new BcuClient({ baseUrl, cache: { maxEntradas: 2 } });
    const consultar = (dia: string) => bcu.cotizaciones({ monedas: [MONEDAS.DOLAR_USA], desde: dia });
    const antes = llamadas('awsbcucotizaciones');
    await consultar('2026-07-01');
    await consultar('2026-07-02');
    await consultar('2026-07-03');
    expect(llamadas('awsbcucotizaciones') - antes).toBe(3);
    await consultar('2026-07-02'); // sigue guardada
    expect(llamadas('awsbcucotizaciones') - antes).toBe(3);
    await consultar('2026-07-01'); // era la más vieja: se descartó
    expect(llamadas('awsbcucotizaciones') - antes).toBe(4);
  });

  it('ultimoCierre vence a los 15 minutos por defecto', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const bcu = new BcuClient({ baseUrl, cache: true });
    const antes = llamadas('ultimocierre');
    await bcu.ultimoCierre();
    vi.setSystemTime(Date.now() + 14 * MINUTO);
    await bcu.ultimoCierre();
    expect(llamadas('ultimocierre') - antes).toBe(1);
    vi.setSystemTime(Date.now() + 2 * MINUTO);
    await bcu.ultimoCierre();
    expect(llamadas('ultimocierre') - antes).toBe(2);
  });

  it('la vigencia de ultimoCierre es configurable', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const bcu = new BcuClient({ baseUrl, cache: { ultimoCierreTtlMs: MINUTO } });
    const antes = llamadas('ultimocierre');
    await bcu.ultimoCierre();
    vi.setSystemTime(Date.now() + 2 * MINUTO);
    await bcu.ultimoCierre();
    expect(llamadas('ultimocierre') - antes).toBe(2);
  });
});

// Test de integración real contra BCU — opt-in: BCU_E2E=1 npm test
describe.skipIf(!process.env['BCU_E2E'])('BCU real (e2e)', () => {
  it('trae la cotización del dólar del último cierre', async () => {
    const bcu = new BcuClient();
    const cierre = await bcu.ultimoCierre();
    expect(cierre).toMatch(/^\d{4}-\d{2}-\d{2}/);
    const c = await bcu.cotizacion(MONEDAS.DOLAR_USA, cierre);
    expect(c.moneda).toBe(2225);
    expect(c.nombre).toContain('DLS');
    expect(c.compra).toBeGreaterThan(10);
    // BCU puede publicar compra=venta (cotización interbancaria/billete)
    expect(c.venta).toBeGreaterThanOrEqual(c.compra);
  }, 30_000);
});
