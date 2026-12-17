/**
 * Cliente de los web services públicos de cotizaciones del BCU.
 * Servicios: awsbcucotizaciones (cotizaciones), awsbcumonedas (monedas), awsultimocierre (último cierre).
 * Sin autenticación — API pública del Banco Central.
 *
 * Contrato relevado del WSDL público y verificable contra el servicio real
 * (test de integración opt-in: BCU_E2E=1 npm test).
 */

export interface Cotizacion {
  /** Fecha de la cotización (yyyy-mm-dd). */
  fecha: string;
  /** Código BCU de la moneda (ej: 2225 = USD). */
  moneda: number;
  nombre: string;
  codigoIso: string;
  emisor?: string;
  /** Tipo de cambio comprador. */
  compra: number;
  /** Tipo de cambio vendedor. */
  venta: number;
  /** Arbitraje activo. */
  arbitraje?: number;
}

export interface Moneda {
  codigo: number;
  nombre: string;
}

export interface ConsultaCotizaciones {
  /** Códigos BCU de monedas (ver constantes MONEDAS o el servicio monedas()). */
  monedas: number[];
  /** Fecha inicial (Date o yyyy-mm-dd). */
  desde: Date | string;
  /** Fecha final. Default: igual a desde. */
  hasta?: Date | string;
  /** Grupo BCU: 0 todos, 1 mercado internacional, 2 mercado local. Default 0. */
  grupo?: 0 | 1 | 2;
}

/** Códigos BCU de monedas de uso frecuente. Lista completa: cliente.monedas(). */
export const MONEDAS = {
  DOLAR_USA: 2225,
  EURO: 1111,
  PESO_ARGENTINO: 501,
  REAL_BRASILENO: 1001,
  UNIDAD_INDEXADA: 9800,
} as const;

const BASE = 'https://cotizaciones.bcu.gub.uy/wscotizaciones/servlet';

export interface BcuCacheConfig {
  /** Vigencia de ultimoCierre() en ms. Default: 15 minutos. */
  ultimoCierreTtlMs?: number;
  /** Tope de consultas de cotizaciones guardadas; al pasarlo se descarta la más vieja. Default: 500. */
  maxEntradas?: number;
}

export interface BcuClientConfig {
  /** Override de la URL base (tests / proxies). */
  baseUrl?: string;
  timeoutMs?: number;
  /**
   * Caché en memoria, por instancia. Opt-in: `true` usa los defaults.
   * Las cotizaciones con datos de fechas hasta el último cierre no vencen (BCU ya las publicó);
   * las consultas sin datos vencen a las 24 horas. ultimoCierre() vence según BcuCacheConfig
   * y monedas() a las 24 horas.
   */
  cache?: boolean | BcuCacheConfig;
}

const fecha = (d: Date | string) => (typeof d === 'string' ? d : d.toISOString().slice(0, 10));

const texto = (bloque: string, tag: string): string | undefined => {
  const m = bloque.match(new RegExp(`<(?:\\w+:)?${tag}[^>]*>([^<]*)</(?:\\w+:)?${tag}>`, 'i'));
  return m?.[1];
};

const MINUTO = 60_000;
const DIA = 24 * 60 * MINUTO;
/** Vigencia de una consulta sin datos: por si BCU publica una serie con atraso. */
const VIGENCIA_VACIO_MS = DIA;
const VIGENCIA_MONEDAS_MS = DIA;
const MAX_ENTRADAS = 500;
/** Código BCU de "No existe cotización para la fecha indicada": ninguna moneda pedida tiene dato en el rango. */
const SIN_COTIZACION = '100';

interface Entrada {
  valor: unknown;
  /** Epoch ms en que vence. Infinity = no vence. */
  vence: number;
}

/** Caché en memoria mínima, sin dependencias. Con tope: al pasarlo descarta la entrada más vieja. */
class CacheMemoria {
  private readonly datos = new Map<string, Entrada>();

  constructor(private readonly maxEntradas = Infinity) {}

  get<T>(clave: string): T | undefined {
    const e = this.datos.get(clave);
    if (!e) return undefined;
    if (e.vence <= Date.now()) {
      this.datos.delete(clave);
      return undefined;
    }
    return e.valor as T;
  }

  set(clave: string, valor: unknown, vigenciaMs: number): void {
    // delete + set: una clave que se vuelve a guardar pasa a ser la más nueva.
    this.datos.delete(clave);
    this.datos.set(clave, { valor, vence: Date.now() + vigenciaMs });
    while (this.datos.size > this.maxEntradas) {
      // Map recorre en orden de inserción: la primera clave es la más vieja.
      const { value: masVieja } = this.datos.keys().next();
      if (masVieja === undefined) break;
      this.datos.delete(masVieja);
    }
  }
}

const copiar = (cs: Cotizacion[]): Cotizacion[] => cs.map((c) => ({ ...c }));

export class BcuClient {
  /** Consultas de cotizaciones (con tope de entradas). */
  private readonly cache?: CacheMemoria;
  /** ultimoCierre() y monedas(): pocas claves fijas, sin tope. */
  private readonly cacheFija?: CacheMemoria;
  private readonly vigenciaCierreMs: number;

  constructor(private readonly config: BcuClientConfig = {}) {
    const opciones = typeof config.cache === 'object' ? config.cache : {};
    if (config.cache) {
      this.cache = new CacheMemoria(opciones.maxEntradas ?? MAX_ENTRADAS);
      this.cacheFija = new CacheMemoria();
    }
    this.vigenciaCierreMs = opciones.ultimoCierreTtlMs ?? 15 * MINUTO;
  }

  /**
   * Cotizaciones para monedas y rango de fechas.
   * Si ninguna moneda pedida tiene dato en el rango (fin de semana, feriado, fecha futura), devuelve [].
   */
  async cotizaciones(consulta: ConsultaCotizaciones): Promise<Cotizacion[]> {
    const desde = fecha(consulta.desde);
    const hasta = fecha(consulta.hasta ?? consulta.desde);
    const grupo = consulta.grupo ?? 0;

    const clave = this.cache
      ? `cotizaciones|${[...consulta.monedas].sort((a, b) => a - b).join(',')}|${desde}|${hasta}|${grupo}`
      : undefined;
    if (clave) {
      const guardado = this.cache!.get<Cotizacion[]>(clave);
      if (guardado) return copiar(guardado);
    }

    const resultado = await this.consultarCotizaciones(consulta.monedas, desde, hasta, grupo);

    // Solo se guarda lo que BCU ya cerró: hasta <= último cierre. Una fecha posterior puede no
    // estar publicada todavía. ultimoCierre() se consulta recién acá, así un histórico ya guardado
    // no cuesta ninguna llamada. Con datos no vence; sin datos vence a las 24 horas, por si BCU
    // publica una serie con atraso.
    if (clave && (await this.cerroHasta(hasta))) {
      this.cache!.set(clave, copiar(resultado), resultado.length > 0 ? Infinity : VIGENCIA_VACIO_MS);
    }

    return resultado;
  }

  /** true si BCU ya publicó el cierre de esa fecha. Si no se puede saber, false (no cachear). */
  private async cerroHasta(dia: string): Promise<boolean> {
    try {
      return dia <= (await this.ultimoCierre());
    } catch {
      return false;
    }
  }

  private async consultarCotizaciones(monedas: number[], desde: string, hasta: string, grupo: number): Promise<Cotizacion[]> {
    const items = monedas.map((m) => `<cot:item>${m}</cot:item>`).join('');
    const body =
      `<cot:Entrada><cot:Moneda>${items}</cot:Moneda>` +
      `<cot:FechaDesde>${desde}</cot:FechaDesde>` +
      `<cot:FechaHasta>${hasta}</cot:FechaHasta>` +
      `<cot:Grupo>${grupo}</cot:Grupo></cot:Entrada>`;

    const xml = await this.invocar('awsbcucotizaciones', 'wsbcucotizaciones', body);
    // Error 100: ninguna moneda pedida tiene dato en todo el rango. Para la consulta es "sin datos".
    // La respuesta trae una fila de relleno (Moneda 0) que no es una cotización, así que no se parsea.
    if (texto(xml, 'status')?.trim() !== '1' && texto(xml, 'codigoerror')?.trim() === SIN_COTIZACION) return [];
    this.chequearStatus(xml);

    // Los elementos reales llegan con atributos (xmlns="Cotiza") — el tag no viene "pelado".
    const datos = xml.match(/<(?:\w+:)?datoscotizaciones\.dato[^>]*>[\s\S]*?<\/(?:\w+:)?datoscotizaciones\.dato>/gi) ?? [];
    return datos.map((b) => {
      const cot: Cotizacion = {
        fecha: texto(b, 'Fecha') ?? '',
        moneda: Number(texto(b, 'Moneda')),
        nombre: (texto(b, 'Nombre') ?? '').trim(),
        codigoIso: (texto(b, 'CodigoISO') ?? '').trim(),
        compra: Number(texto(b, 'TCC')),
        venta: Number(texto(b, 'TCV')),
      };
      const emisor = texto(b, 'Emisor')?.trim();
      if (emisor) cot.emisor = emisor;
      const arb = texto(b, 'ArbAct');
      if (arb !== undefined && arb !== '') cot.arbitraje = Number(arb);
      return cot;
    });
  }

  /** Cotización puntual: la más reciente disponible para una moneda en una fecha (o el último cierre). */
  async cotizacion(moneda: number, dia?: Date | string): Promise<Cotizacion> {
    const d = dia ?? (await this.ultimoCierre());
    const r = await this.cotizaciones({ monedas: [moneda], desde: d });
    const c = r[0];
    if (!c) throw new Error(`Sin cotización para moneda ${moneda} el ${fecha(d)} (¿día no hábil? probá con ultimoCierre())`);
    return c;
  }

  /** Fecha del último cierre publicado por BCU (yyyy-mm-dd). */
  async ultimoCierre(): Promise<string> {
    const guardado = this.cacheFija?.get<string>('ultimoCierre');
    if (guardado) return guardado;

    const xml = await this.invocar('awsultimocierre', 'wsultimocierre', '');
    const f = texto(xml, 'Fecha');
    if (!f) throw new Error('Respuesta de último cierre sin <Fecha>');
    this.cacheFija?.set('ultimoCierre', f, this.vigenciaCierreMs);
    return f;
  }

  /** Lista de monedas disponibles en BCU. */
  async monedas(grupo: 0 | 1 | 2 = 0): Promise<Moneda[]> {
    const clave = `monedas|${grupo}`;
    const guardado = this.cacheFija?.get<Moneda[]>(clave);
    if (guardado) return guardado.map((m) => ({ ...m }));

    const xml = await this.invocar('awsbcumonedas', 'wsbcumonedas', `<cot:Entrada><cot:Grupo>${grupo}</cot:Grupo></cot:Entrada>`);
    const datos = xml.match(/<(?:\w+:)?wsmonedasout\.dato[^>]*>[\s\S]*?<\/(?:\w+:)?wsmonedasout\.dato>/gi) ?? [];
    const resultado = datos.map((b) => ({
      codigo: Number(texto(b, 'Codigo')),
      nombre: (texto(b, 'Nombre') ?? '').trim(),
    }));
    this.cacheFija?.set(clave, resultado.map((m) => ({ ...m })), VIGENCIA_MONEDAS_MS);
    return resultado;
  }

  private async invocar(servlet: string, operacion: string, inner: string): Promise<string> {
    const envelope =
      '<?xml version="1.0" encoding="UTF-8"?>' +
      '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:cot="Cotiza">' +
      `<soapenv:Header/><soapenv:Body><cot:${operacion}.Execute>${inner}</cot:${operacion}.Execute></soapenv:Body></soapenv:Envelope>`;

    const res = await fetch(`${this.config.baseUrl ?? BASE}/${servlet}`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: '' },
      body: envelope,
      signal: AbortSignal.timeout(this.config.timeoutMs ?? 15_000),
    });
    const cuerpo = await res.text();
    if (!res.ok) throw new Error(`BCU respondió HTTP ${res.status}: ${cuerpo.slice(0, 200)}`);
    return cuerpo;
  }

  private chequearStatus(xml: string): void {
    const status = texto(xml, 'status');
    const mensaje = texto(xml, 'mensaje');
    // status 1 = OK según el contrato del servicio
    if (status !== undefined && status !== '1' && mensaje) {
      throw new Error(`BCU: ${mensaje} (status ${status}, código ${texto(xml, 'codigoerror') ?? '?'})`);
    }
  }
}
