import { formatDecimal, normalizeDecimalInput } from '../../lib/decimal'
import type {
  Acto,
  ActoInput,
  CategoriaActo,
  DeclaracionDetalle,
  MotivoExencion,
  TipoProtocolo,
} from './api'

/** Valores del formulario de un acto, tal como se tipean. */
export interface ActoForm {
  escribano_id: string
  categoria: CategoriaActo
  /** '' hasta que quien carga lo elige: no se presupone (Horacio, 01/12/2026). */
  tipo_protocolo: TipoProtocolo | ''
  numero_escritura: string
  folio: string
  fecha_acto: string
  naturaleza: string
  base_imponible: string
  /** Acto del vademécum elegido ('' si no hay vademécum o no está en él). */
  vademecum_id: string
  /** Se eligió «No está en el vademécum»: la categoría la elige quien carga. */
  fuera_de_vademecum: boolean
  /** Aporte variable: el servidor toma el mayor de los dos como base imponible. */
  precio: string
  avaluo: string
  /** Otro acto de una escritura ya cargada en esta DDJJ. */
  acto_multiple: boolean
  /** Escritura con varios actos: ¿intervienen solo las mismas partes? null: sin responder. */
  mismas_partes: boolean | null
  /** Solo para actos exentos. */
  motivo_exencion: MotivoExencion | ''
  detalle_exencion: string
}

/** Campos de texto del acto (los que puede sugerir la lectura de una minuta). */
export type CampoActo = Exclude<
  keyof ActoForm,
  | 'acto_multiple'
  | 'mismas_partes'
  | 'motivo_exencion'
  | 'detalle_exencion'
  | 'vademecum_id'
  | 'fuera_de_vademecum'
  | 'precio'
  | 'avaluo'
>

export function actoVacio(ddjj: DeclaracionDetalle): ActoForm {
  return {
    escribano_id: ddjj.escribanos[0]?.id ?? '',
    categoria: 'ESCRITURA_CON_VALOR',
    tipo_protocolo: '',
    numero_escritura: '',
    folio: '',
    fecha_acto: '',
    naturaleza: '',
    base_imponible: '',
    vademecum_id: '',
    fuera_de_vademecum: false,
    precio: '',
    avaluo: '',
    acto_multiple: false,
    mismas_partes: null,
    motivo_exencion: '',
    detalle_exencion: '',
  }
}

/** Formulario de un acto ya cargado, para corregirlo. */
export function formDeActo(acto: Acto): ActoForm {
  return {
    escribano_id: acto.escribano_id,
    categoria: acto.categoria,
    tipo_protocolo: acto.tipo_protocolo,
    numero_escritura: String(acto.numero_escritura),
    folio: acto.folio === null ? '' : String(acto.folio),
    fecha_acto: acto.fecha_acto,
    naturaleza: acto.naturaleza,
    base_imponible:
      acto.categoria === 'ESCRITURA_CON_VALOR' && acto.precio === null && acto.avaluo === null
        ? formatDecimal(acto.base_imponible)
        : '',
    vademecum_id: acto.vademecum_id ?? '',
    fuera_de_vademecum: acto.fuera_de_vademecum,
    precio: acto.precio === null ? '' : formatDecimal(acto.precio),
    avaluo: acto.avaluo === null ? '' : formatDecimal(acto.avaluo),
    acto_multiple: acto.orden_en_escritura > 1,
    mismas_partes: acto.orden_en_escritura > 1 ? acto.mismas_partes : null,
    motivo_exencion: acto.motivo_exencion ?? '',
    detalle_exencion: acto.detalle_exencion ?? '',
  }
}

/** Precio o avalúo cargados: la base la calcula el servidor (el mayor de los dos). */
export function conPrecioOAvaluo(form: ActoForm): boolean {
  return (
    form.categoria === 'ESCRITURA_CON_VALOR' &&
    (form.precio.trim() !== '' || form.avaluo.trim() !== '')
  )
}

function importeOpcional(valor: string): string | null {
  return valor.trim() ? normalizeDecimalInput(valor) : null
}

export function actoInput(form: ActoForm): ActoInput {
  const conValor = form.categoria === 'ESCRITURA_CON_VALOR'
  const exento = form.categoria === 'EXENTO' && form.motivo_exencion !== ''
  const precioOAvaluo = conPrecioOAvaluo(form)
  return {
    escribano_id: form.escribano_id,
    categoria: form.categoria,
    // Solo se envía un acto completo (`actoCompleto`), que ya tiene el protocolo elegido.
    tipo_protocolo: form.tipo_protocolo as TipoProtocolo,
    numero_escritura: Number.parseInt(form.numero_escritura, 10),
    folio: form.folio ? Number.parseInt(form.folio, 10) : null,
    fecha_acto: form.fecha_acto,
    naturaleza: form.naturaleza.trim(),
    base_imponible: conValor && !precioOAvaluo ? normalizeDecimalInput(form.base_imponible) : '0',
    vademecum_id: form.vademecum_id || null,
    precio: precioOAvaluo ? importeOpcional(form.precio) : null,
    avaluo: precioOAvaluo ? importeOpcional(form.avaluo) : null,
    acto_multiple: form.acto_multiple,
    mismas_partes: form.acto_multiple ? form.mismas_partes : null,
    motivo_exencion: exento ? form.motivo_exencion || null : null,
    detalle_exencion: exento && form.detalle_exencion.trim() ? form.detalle_exencion.trim() : null,
  }
}

/** `hayVademecum`: el período tiene vademécum, así que hay que elegir el acto (o una salida). */
export function actoCompleto(form: ActoForm, hayVademecum = false): boolean {
  const elegido =
    !hayVademecum ||
    form.vademecum_id !== '' ||
    form.fuera_de_vademecum ||
    form.categoria === 'SIN_EFECTO'
  return Boolean(
    elegido &&
    (!form.acto_multiple || form.mismas_partes !== null) &&
    form.escribano_id &&
    form.tipo_protocolo !== '' &&
    /^\d+$/.test(form.numero_escritura) &&
    // El folio es obligatorio (Horacio, 01/12/2026).
    /^\d+$/.test(form.folio) &&
    form.fecha_acto &&
    form.naturaleza.trim().length >= 3 &&
    (form.categoria !== 'ESCRITURA_CON_VALOR' ||
      form.base_imponible.trim() !== '' ||
      conPrecioOAvaluo(form)) &&
    // El motivo de la exención es optativo (la Caja no se lo pregunta al escribano).
    (form.motivo_exencion !== 'OTRO' || form.detalle_exencion.trim().length >= 3),
  )
}

// --------------------------------------------------------------------------- carga rápida

/** Naturalezas habituales para autocompletar (además de las ya cargadas en la DDJJ). */
const NATURALEZAS_COMUNES = [
  'Compraventa',
  'Hipoteca',
  'Cancelación de hipoteca',
  'Donación',
  'Poder general',
  'Poder especial',
  'Cesión de derechos',
  'Usufructo',
  'Constitución de sociedad',
  'Acta de constatación',
]

/** El acto más reciente de la DDJJ: el de fecha más cercana a hoy y, en el mismo día, el de
 * número más alto. */
export function ultimoActo(ddjj: DeclaracionDetalle): Acto | undefined {
  return ddjj.actos.reduce<Acto | undefined>((ultimo, a) => {
    if (!ultimo) return a
    if (a.fecha_acto !== ultimo.fecha_acto) return a.fecha_acto > ultimo.fecha_acto ? a : ultimo
    if (a.numero_escritura !== ultimo.numero_escritura)
      return a.numero_escritura > ultimo.numero_escritura ? a : ultimo
    return a.orden_en_escritura > ultimo.orden_en_escritura ? a : ultimo
  }, undefined)
}

function categoriaQueSigue(categoria: CategoriaActo | undefined): CategoriaActo {
  // Un exento o un acto sin efecto son excepciones: el siguiente vuelve a lo habitual.
  return !categoria || categoria === 'EXENTO' || categoria === 'SIN_EFECTO'
    ? 'ESCRITURA_CON_VALOR'
    : categoria
}

function vademecumQueSigue(
  categoria: CategoriaActo | undefined,
  vademecumId: string | null | undefined,
): string {
  // Si el anterior fue una excepción, el siguiente vuelve a elegirse.
  return categoriaQueSigue(categoria) === categoria ? (vademecumId ?? '') : ''
}

/** Formulario del primer acto que se carga: mismo escribano y categoría que el último acto, pero
 * sin protocolo, número ni fecha. Sugerirlos inducía errores: en una DDJJ atrasada el «número
 * que sigue» es de otro mes (Horacio, 01/12/2026). Los controles avisan al escribirlos. */
export function actoSugerido(ddjj: DeclaracionDetalle): ActoForm {
  const vacio = actoVacio(ddjj)
  const ultimo = ultimoActo(ddjj)
  const escribanoVigente = ddjj.escribanos.some((e) => e.id === ultimo?.escribano_id)
  return {
    ...vacio,
    escribano_id: ultimo && escribanoVigente ? ultimo.escribano_id : vacio.escribano_id,
    categoria: categoriaQueSigue(ultimo?.categoria),
    vademecum_id: vademecumQueSigue(ultimo?.categoria, ultimo?.vademecum_id),
  }
}

/** Después de agregar un acto: el siguiente conserva escribano, protocolo, categoría y fecha, y
 * pasa al número de escritura que sigue. */
export function actoSiguiente(guardado: ActoForm, ddjj: DeclaracionDetalle): ActoForm {
  const numero = Number.parseInt(guardado.numero_escritura, 10)
  const proximo = guardado.tipo_protocolo
    ? Math.max(ddjj.proximos_numeros[guardado.tipo_protocolo], numero + 1)
    : numero + 1
  return {
    ...actoVacio(ddjj),
    escribano_id: guardado.escribano_id,
    tipo_protocolo: guardado.tipo_protocolo,
    categoria: categoriaQueSigue(guardado.categoria),
    vademecum_id: vademecumQueSigue(guardado.categoria, guardado.vademecum_id),
    fecha_acto: guardado.fecha_acto,
    numero_escritura: String(proximo),
  }
}

/** Naturalezas para autocompletar: primero las más usadas en la DDJJ, después las habituales. */
export function naturalezasSugeridas(ddjj: DeclaracionDetalle): string[] {
  const usos = new Map<string, number>()
  for (const a of ddjj.actos) usos.set(a.naturaleza, (usos.get(a.naturaleza) ?? 0) + 1)
  const propias = [...usos.entries()].sort((a, b) => b[1] - a[1]).map(([n]) => n)
  const vistas = new Set(propias.map((n) => n.toLowerCase()))
  return [...propias, ...NATURALEZAS_COMUNES.filter((n) => !vistas.has(n.toLowerCase()))]
}
