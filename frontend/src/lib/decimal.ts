/**
 * Formato de importes y tasas a partir del texto decimal que envía la API.
 * Nunca se convierte a `number`: los montos no pasan por punto flotante (regla FIN).
 */

const DECIMAL_RE = /^(-?)(\d+)(?:\.(\d+))?$/

function group(integer: string): string {
  return integer.replace(/\B(?=(\d{3})+(?!\d))/g, '.')
}

/** "1234567.5" → "1.234.567,50" (dos decimales, separadores es-AR). */
export function formatDecimal(value: string, decimals = 2): string {
  const match = DECIMAL_RE.exec(value.trim())
  if (!match) return value
  const [, sign = '', integer = '0', fraction = ''] = match
  const frac = fraction.padEnd(decimals, '0').slice(0, decimals)
  return `${sign}${group(integer.replace(/^0+(?=\d)/, ''))}${decimals > 0 ? `,${frac}` : ''}`
}

/** "-1500.5" → "−$ 1.500,50": el signo va antes del símbolo. */
export function formatMoney(value: string | null): string {
  return formatImporte(value, '$')
}

/** Como `formatMoney` con otro símbolo: ("50000", "US$") → "US$ 50.000,00". */
export function formatImporte(value: string | null, simbolo: string): string {
  if (value === null) return '—'
  const formatted = formatDecimal(value, 2)
  return formatted.startsWith('-') ? `−${simbolo} ${formatted.slice(1)}` : `${simbolo} ${formatted}`
}

/** Porcentaje sin ceros finales innecesarios: "1.5000" → "1,5 %". */
export function formatPercent(value: string | null): string {
  if (value === null) return '—'
  const formatted = formatDecimal(value, 4).replace(/,?0+$/, '')
  return `${formatted} %`
}

/**
 * Importe tipeado en es-AR → texto decimal: "1.234,56" → "1234.56", "1.500.000" → "1500000",
 * "450.000" → "450000". Un importe no tiene tres decimales, así que un punto seguido de grupos
 * de tres dígitos es siempre separador de miles. Para tasas usar `normalizeTasaInput`.
 */
export function normalizeDecimalInput(value: string): string {
  const trimmed = value.trim().replace(/\s/g, '')
  if (trimmed.includes(',')) return trimmed.replace(/\./g, '').replace(',', '.')
  if (/^\d{1,3}(\.\d{3})+$/.test(trimmed)) return trimmed.replace(/\./g, '')
  return trimmed
}

/** Punto tipeado como decimal, todavía sin completar: "1500." o "1.500.5". */
const PUNTO_DECIMAL_RE = /\.\d{0,2}$/

/**
 * Puntos de miles mientras se escribe un importe: "1000000" → "1.000.000", "1234567,5" →
 * "1.234.567,5". `anterior` es lo que mostraba el campo y `borrando`, si se quitó texto: así
 * "15.00" es 1.500 a medio borrar de "15.000", pero 15 con centavos si se tipeó de corrido.
 * Lo que no parece un importe queda como está, para que el campo no esconda un error.
 */
export function agruparMiles(texto: string, anterior = '', borrando = false): string {
  const limpio = texto.replace(/[\s$]/g, '')
  if (!/^[\d.]*(,\d*)?$/.test(limpio)) return limpio
  const sinCeros = (v: string): string => group(v.replace(/\./g, '').replace(/^0+(?=\d)/, ''))
  const coma = limpio.indexOf(',')
  if (coma >= 0) return sinCeros(limpio.slice(0, coma)) + limpio.slice(coma)
  const punto = limpio.lastIndexOf('.')
  const esDecimal =
    punto > 0 && PUNTO_DECIMAL_RE.test(limpio) && (!borrando || PUNTO_DECIMAL_RE.test(anterior))
  if (esDecimal) return sinCeros(limpio.slice(0, punto)) + limpio.slice(punto)
  return sinCeros(limpio)
}

/** Al salir del campo, el punto tipeado como decimal pasa a coma: "1.500.50" → "1.500,50". */
export function completarImporte(texto: string): string {
  if (texto.includes(',') || !/^\d[\d.]*$/.test(texto)) return texto
  return texto.replace(/\.(\d{0,2})$/, (_, centavos: string) => (centavos ? `,${centavos}` : ''))
}

/** Tasa o porcentaje tipeado ("1,5" o "12.125") → texto decimal, sin regla de miles. */
export function normalizeTasaInput(value: string): string {
  const trimmed = value.trim().replace(/\s/g, '')
  if (trimmed.includes(',')) return trimmed.replace(/\./g, '').replace(',', '.')
  return trimmed
}

/** Signo de `a - b` para dos decimales en texto ("30.0001" vs "30"), sin pasar por float. */
export function compararDecimal(a: string, b: string): number {
  const partes = (v: string): [boolean, string, string] => {
    const negativo = v.trim().startsWith('-')
    const [entero = '0', fraccion = ''] = v.trim().replace(/^[-+]/, '').split('.')
    return [negativo, entero, fraccion]
  }
  const [an, ae, af] = partes(a)
  const [bn, be, bf] = partes(b)
  const largo = Math.max(af.length, bf.length)
  const ai = BigInt(ae + af.padEnd(largo, '0')) * (an ? -1n : 1n)
  const bi = BigInt(be + bf.padEnd(largo, '0')) * (bn ? -1n : 1n)
  return ai === bi ? 0 : ai > bi ? 1 : -1
}
