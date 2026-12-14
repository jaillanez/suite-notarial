import { api } from '../../lib/api'
import type { Cargo } from '../padron/api'
import type { EstadoComprobante } from '../pagos/api'
import type { PeriodoTasa } from '../parametros/api'

export type EstadoDDJJ = 'BORRADOR' | 'PRESENTADA' | 'RECTIFICADA'
export type EstadoBoleta = 'PENDIENTE' | 'PAGADA' | 'ANULADA'
export type CategoriaActo =
  'ESCRITURA_CON_VALOR' | 'ACTA_O_PODER' | 'OTRO_ACTO' | 'SIN_EFECTO' | 'EXENTO'
export type MotivoExencion =
  | 'CONVENIO_IPV'
  | 'ACTA_SUBSANATORIA'
  | 'REGULACION_DOMINIAL'
  | 'ASOCIACION_INTERMEDIA_IPV'
  | 'OTRO'
export type CriterioPluralidad = 'SOLO_EL_MAYOR' | 'SUMAN_TODOS' | 'VARIABLES_SUMAN_FIJO_UNA_VEZ'

/** Acto del vademécum de aportes: cómo aporta cada naturaleza de acto en una vigencia. */
export interface VademecumActo {
  id: string
  codigo: string
  version: number
  nombre: string
  categoria: CategoriaActo
  motivo_exencion: MotivoExencion | null
  aclaracion: string | null
  /** Otras formas de nombrarlo, separadas por coma. */
  sinonimos: string | null
  orden: number
  fecha_desde: string
  fecha_hasta: string | null
  resolucion: string
  /** Rige solo aprobada por una persona distinta de quien la propuso. */
  estado: 'PENDIENTE_APROBACION' | 'VIGENTE' | 'RECHAZADA'
  created_by_user_id: string
  aprobado_por_user_id: string | null
  created_at: string
}
export type TipoProtocolo = 'GENERAL' | 'AUXILIAR'

export interface RegistroResumen {
  id: string
  numero_registro: number
  nombre_fantasia: string | null
  /** null: «a completar». */
  departamento: string | null
}

export interface EscribanoResumen {
  id: string
  apellido_nombre: string
  matricula_numero: number | null
  cargo: Cargo
}

export interface RegistroOperable extends RegistroResumen {
  escribanos: EscribanoResumen[]
}

/** Importes como texto decimal ("1081699.06"), nunca como number. */
export interface Acto {
  id: string
  escribano_id: string
  escribano: string
  matricula_numero: number | null
  cargo: Cargo
  tipo_protocolo: TipoProtocolo
  numero_escritura: number
  /** 1 para el primer acto de la escritura; 2, 3… para los demás (aporte múltiple). */
  orden_en_escritura: number
  folio: number | null
  fecha_acto: string
  naturaleza: string
  categoria: CategoriaActo
  base_imponible: string
  motivo_exencion: MotivoExencion | null
  detalle_exencion: string | null
  vademecum_id: string | null
  vademecum_nombre: string | null
  /** No estaba en el vademécum: la Caja lo revisa. */
  fuera_de_vademecum: boolean
  precio: string | null
  avaluo: string | null
  /** En una escritura con varios actos: ¿intervienen solo las mismas partes? */
  mismas_partes: boolean
  aporte: string | null
  vigencia_id: string | null
  /** Presentada: lo que aportaba solo, antes del criterio de pluralidad. */
  aporte_individual: string | null
}

/** Días de atraso en que rigió una misma tasa (`desde` y `hasta` inclusive). */
export interface TramoMora {
  desde: string
  hasta: string
  dias: number
  tasa: string
  periodo_tasa: PeriodoTasa
  interes: string
}

/** Qué cobra la boleta: titular o adscripto (COMPLETA) o lo que fijó la Caja a quien está a cargo. */
export type ModalidadBoleta = 'COMPLETA' | 'CON_MINIMO' | 'SOLO_ACTOS'

/** De quién es la boleta: cada escribano del registro paga la suya. */
export interface EscribanoBoleta {
  id: string
  apellido_nombre: string
  cargo: Cargo
  modalidad: ModalidadBoleta
}

/** Crédito (baja lo que se debe) o débito (lo sube) aprobado por la Caja (26/11/2026). */
export interface AjusteBoleta {
  tipo: 'CREDITO' | 'DEBITO'
  concepto: string
  importe: string
  resolucion: string | null
  resuelto_en: string | null
}

export interface Boleta {
  id: string
  numero: number
  codigo_verificacion: string
  ddjj_id: string
  registro: RegistroResumen
  /** Vacío en las boletas del registro, emitidas antes de las boletas por escribano. */
  escribano: EscribanoBoleta | null
  periodo: string
  numero_rectificativa: number
  estado: EstadoBoleta
  fecha_emision: string
  fecha_vencimiento: string
  fecha_pago: string
  dias_mora: number
  total_protocolos: string
  aporte_minimo: string
  excedente: string
  aporte_medico: string
  cantidad_aportes_medicos: number
  total_en_termino: string
  /** Rectificativa: lo ya pagado por las DDJJ que reemplaza (se descuenta). */
  pagado_a_cuenta: string
  interes_mora: string
  /** Interés por tasa vigente en cada tramo de días de atraso (vacío en término). */
  tramos_mora: TramoMora[]
  total_a_pagar: string
  /** El total con los créditos y débitos aprobados por la Caja: lo que queda pagar. */
  saldo_a_pagar: string
  ajustes: AjusteBoleta[]
  created_at: string
  emitida_por: string | null
  anulada_en: string | null
  motivo_anulacion: string | null
  /** Quien consulta puede emitir otra boleta de este escribano (la suya, o es de la Caja). */
  puede_reemitir: boolean
  /** Último comprobante adjuntado (adjuntar no es pagar: lo confirma Tesorería). */
  comprobante: {
    id: string
    /** ARCHIVO: lo adjuntó el escribano. MERCADO_PAGO o SUPERVIELLE: lo informó ese medio. */
    origen: 'ARCHIVO' | 'MERCADO_PAGO' | 'SUPERVIELLE'
    estado: EstadoComprobante
    importe_declarado: string
    motivo_rechazo: string | null
    created_at: string
  } | null
}

export interface Declaracion {
  id: string
  registro: RegistroResumen
  periodo: string
  numero_rectificativa: number
  estado: EstadoDDJJ
  observaciones: string | null
  fecha_presentacion: string | null
  presentada_por: string | null
  rectifica_a_id: string | null
  cantidad_actos: number
  total_protocolos: string | null
  vencimiento: string | null
  created_at: string
}

export type NivelControl = 'BLOQUEANTE' | 'ADVERTENCIA'

/** Control del libro de protocolo (numeración, folio o fecha). */
export interface ControlProtocolo {
  codigo: string
  nivel: NivelControl
  mensaje: string
}

/** Números de escritura salteados en el año, por protocolo. */
export interface Hueco {
  tipo_protocolo: TipoProtocolo
  /** Tramos consecutivos de números salteados. */
  tramos: { desde: number; hasta: number }[]
  total: number
}

export interface DeclaracionDetalle extends Declaracion {
  actos: Acto[]
  boletas: Boleta[]
  escribanos: EscribanoResumen[]
  puede_operar: boolean
  /** Rectificativa en borrador que la va a reemplazar; mientras, esta sigue valiendo. */
  rectificativa_en_curso_id: string | null
  /** Solo los actos que tienen algún control, por id. */
  controles: Record<string, ControlProtocolo[]>
  huecos: Hueco[]
  /** Número de escritura que sigue en cada protocolo (la numeración es anual). */
  proximos_numeros: Record<TipoProtocolo, number>
}

export interface VerificacionActoInput {
  tipo_protocolo: TipoProtocolo
  numero_escritura: number | null
  folio: number | null
  fecha_acto: string | null
  categoria: CategoriaActo | null
  base_imponible: string | null
  precio: string | null
  avaluo: string | null
  acto_multiple: boolean
  excluir_acto_id?: string | null
}

export interface VerificacionActo {
  aporte: string | null
  controles: ControlProtocolo[]
}

/** La boleta que recibirá un escribano al presentar. */
export interface LiquidacionBoleta {
  escribano: EscribanoBoleta
  total_protocolos: string
  aporte_minimo: string
  excedente: string
  aporte_medico: string
  cantidad_aportes_medicos: number
  total_en_termino: string
  dias_mora: number
  /** Rectificativa: lo ya pagado por las DDJJ que reemplaza (se descuenta). */
  pagado_a_cuenta: string
  interes_mora: string
  /** Interés por tasa vigente en cada tramo de días de atraso (vacío en término). */
  tramos_mora: TramoMora[]
  total_a_pagar: string
}

export interface Liquidacion {
  aportes: {
    acto_id: string
    aporte: string
    /** Lo que aportaría solo; mayor que `aporte` si quedó incluido en otro acto. */
    aporte_individual: string
    incluido_en_otro: boolean
  }[]
  vencimiento: string
  fecha_pago: string
  /** Una por escribano, titular primero. */
  boletas: LiquidacionBoleta[]
  /** Del registro: aportes de todos los actos y suma de las boletas. */
  total_protocolos: string
  total_a_pagar: string
  avisos: string[]
  usa_valores_de_ejemplo: boolean
  /** Cómo aportan varios actos de una escritura con las mismas partes (null: cada uno). */
  criterio_pluralidad: CriterioPluralidad | null
}

export interface ActoInput {
  escribano_id: string
  tipo_protocolo: TipoProtocolo
  numero_escritura: number
  folio: number | null
  fecha_acto: string
  naturaleza: string
  categoria: CategoriaActo
  base_imponible: string
  vademecum_id: string | null
  precio: string | null
  avaluo: string | null
  acto_multiple: boolean
  /** Obligatorio en un acto múltiple (null en un acto suelto). */
  mismas_partes: boolean | null
  motivo_exencion: MotivoExencion | null
  detalle_exencion: string | null
}

export interface Verificacion {
  numero: number
  codigo_verificacion: string
  registro_numero: number
  periodo: string
  estado: EstadoBoleta
  fecha_emision: string
  fecha_pago: string
  total_a_pagar: string
  integra: boolean
}

interface Page<T> {
  items: T[]
  total: number
  page: number
  page_size: number
}

const P = '/v1/ddjj'

export async function fetchRegistrosOperables(): Promise<RegistroOperable[]> {
  return (await api.get<RegistroOperable[]>(`${P}/registros`)).data
}

export async function fetchDeclaraciones(params: {
  page: number
  pageSize: number
  periodo: string
  estado: EstadoDDJJ | ''
  /** N° de registro ('' sin filtro). */
  registro?: string
}): Promise<Page<Declaracion>> {
  return (
    await api.get<Page<Declaracion>>(`${P}/declaraciones`, {
      params: {
        page: params.page,
        page_size: params.pageSize,
        periodo: params.periodo || undefined,
        estado: params.estado || undefined,
        numero_registro: params.registro || undefined,
      },
    })
  ).data
}

export async function abrirDeclaracion(data: {
  registro_id: string
  periodo: string
}): Promise<DeclaracionDetalle> {
  return (await api.post<DeclaracionDetalle>(`${P}/declaraciones`, data)).data
}

export async function fetchDeclaracion(id: string): Promise<DeclaracionDetalle> {
  return (await api.get<DeclaracionDetalle>(`${P}/declaraciones/${id}`)).data
}

export async function fetchLiquidacion(id: string, fechaPago: string): Promise<Liquidacion> {
  return (
    await api.get<Liquidacion>(`${P}/declaraciones/${id}/liquidacion`, {
      params: { fecha_pago: fechaPago },
    })
  ).data
}

export async function agregarActo(id: string, data: ActoInput): Promise<Acto> {
  return (await api.post<Acto>(`${P}/declaraciones/${id}/actos`, data)).data
}

/** Corrige un acto del borrador: el servidor lo reemplaza por el corregido. */
export async function corregirActo(id: string, actoId: string, data: ActoInput): Promise<Acto> {
  return (await api.put<Acto>(`${P}/declaraciones/${id}/actos/${actoId}`, data)).data
}

export async function verificarActo(
  id: string,
  data: VerificacionActoInput,
): Promise<VerificacionActo> {
  return (await api.post<VerificacionActo>(`${P}/declaraciones/${id}/actos/verificacion`, data))
    .data
}

/** Actos del vademécum que rigen a la fecha (para una DDJJ, el primer día del período). */
export async function fetchVademecum(fecha: string): Promise<VademecumActo[]> {
  return (await api.get<VademecumActo[]>(`${P}/vademecum`, { params: { fecha } })).data
}

/** Propuestas del vademécum que esperan la aprobación de otra persona. */
export async function fetchVademecumPendientes(): Promise<VademecumActo[]> {
  return (await api.get<VademecumActo[]>(`${P}/vademecum/pendientes`)).data
}

export interface VademecumInput {
  codigo: string
  nombre: string
  categoria: CategoriaActo
  motivo_exencion: MotivoExencion | null
  aclaracion: string | null
  sinonimos: string | null
  orden: number
  fecha_desde: string
  resolucion: string
  motivo: string
}

/** Propone un acto o una versión nueva: queda pendiente hasta que la apruebe otra persona. */
export async function proponerVademecum(data: VademecumInput): Promise<VademecumActo> {
  return (await api.post<VademecumActo>(`${P}/vademecum`, data)).data
}

/** Aprueba propuestas de otra persona (todas o ninguna). */
export async function aprobarVademecum(ids: string[]): Promise<VademecumActo[]> {
  return (await api.post<VademecumActo[]>(`${P}/vademecum/aprobacion`, { ids })).data
}

export async function rechazarVademecum(id: string, motivo: string): Promise<VademecumActo> {
  return (await api.post<VademecumActo>(`${P}/vademecum/${id}/rechazo`, { motivo })).data
}

export async function bajaActo(id: string, actoId: string, motivo: string): Promise<void> {
  await api.post(`${P}/declaraciones/${id}/actos/${actoId}/baja`, { motivo })
}

export async function presentar(
  id: string,
  data: { fecha_pago: string; observaciones: string | null },
): Promise<Boleta[]> {
  return (await api.post<Boleta[]>(`${P}/declaraciones/${id}/presentar`, data)).data
}

/** Nueva boleta de un escribano (null: la del registro, en DDJJ anteriores). */
export async function emitirBoleta(
  id: string,
  fechaPago: string,
  escribanoId: string | null,
): Promise<Boleta> {
  return (
    await api.post<Boleta>(`${P}/declaraciones/${id}/boletas`, {
      fecha_pago: fechaPago,
      escribano_id: escribanoId,
    })
  ).data
}

export async function rectificar(id: string): Promise<DeclaracionDetalle> {
  return (await api.post<DeclaracionDetalle>(`${P}/declaraciones/${id}/rectificar`)).data
}

/** Descarga el PDF por el cliente HTTP (renueva la sesión si venció) y lo guarda. */
export interface RenglonPlanilla {
  acto_id: string | null
  fecha_acto: string | null
  numero_escritura: number
  orden_en_escritura: number
  folio: number | null
  naturaleza: string
  categoria: CategoriaActo
  motivo_exencion: MotivoExencion | null
  detalle_exencion: string | null
  base_imponible: string | null
  /** Lo que aporta el acto solo, en su columna (variable o fijo). */
  aporte_variable: string | null
  aporte_fijo: string | null
  escribano: string
  cargo: Cargo
  /** Lo que se paga, en la columna del cargo (después de la pluralidad de actos). */
  aporte: string | null
  incluido_en_otro: boolean
}

export interface TotalesPlanilla {
  aporte_variable: string
  aporte_fijo: string
  titular: string
  adscripto: string
  a_cargo: string
  total: string
}

export interface ProtocoloPlanilla {
  tipo: TipoProtocolo
  renglones: RenglonPlanilla[]
  totales: TotalesPlanilla
  escrituras_desde: number | null
  escrituras_hasta: number | null
  folios_desde: number | null
  folios_hasta: number | null
}

/** La DDJJ con el formato de la planilla de la Caja (lo mismo que imprime el PDF). */
export interface Planilla {
  ddjj_id: string
  registro_numero: number
  periodo: string
  estado: EstadoDDJJ
  numero_rectificativa: number
  fecha_presentacion: string | null
  titulares: string[]
  adscriptos: string[]
  a_cargo: string[]
  protocolos: ProtocoloPlanilla[]
  totales: TotalesPlanilla
  /** Si los aportes del borrador no se pudieron calcular, por qué. */
  sin_aportes: string | null
  /** Rectificada: número de la rectificativa que la reemplazó. */
  reemplazada_por: number | null
}

export async function fetchPlanilla(id: string): Promise<Planilla> {
  return (await api.get<Planilla>(`${P}/declaraciones/${id}/planilla`)).data
}

/** Descarga la Declaración Jurada de Aportes en PDF (formato de la planilla, con el juramento). */
/** PDF de la DDJJ (borrador o presentada), para verlo antes de descargarlo. */
export async function fetchDeclaracionPdf(id: string): Promise<Blob> {
  return (
    await api.get<Blob>(`${P}/declaraciones/${id}/pdf`, { responseType: 'blob', timeout: 60_000 })
  ).data
}

export function nombreDeclaracionPdf(ddjj: {
  periodo: string
  registro: { numero_registro: number }
}): string {
  return `ddjj-registro-${String(ddjj.registro.numero_registro)}-${ddjj.periodo}.pdf`
}

export async function descargarDeclaracion(ddjj: {
  id: string
  periodo: string
  registro: { numero_registro: number }
}): Promise<void> {
  const response = await api.get<Blob>(`${P}/declaraciones/${ddjj.id}/pdf`, {
    responseType: 'blob',
    timeout: 60_000,
  })
  const url = URL.createObjectURL(response.data)
  const link = document.createElement('a')
  link.href = url
  link.download = `ddjj-registro-${String(ddjj.registro.numero_registro)}-${ddjj.periodo}.pdf`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export async function descargarBoleta(boleta: Boleta): Promise<void> {
  const response = await api.get<Blob>(`${P}/boletas/${boleta.id}/pdf`, {
    responseType: 'blob',
    timeout: 60_000,
  })
  const url = URL.createObjectURL(response.data)
  const link = document.createElement('a')
  link.href = url
  link.download = `boleta-${String(boleta.numero)}.pdf`
  document.body.append(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export async function verificarBoleta(codigo: string): Promise<Verificacion> {
  return (await api.get<Verificacion>(`/v1/boletas/verificar/${encodeURIComponent(codigo)}`)).data
}

export async function fetchBoleta(id: string): Promise<Boleta> {
  return (await api.get<Boleta>(`/v1/ddjj/boletas/${encodeURIComponent(id)}`)).data
}

// --------------------------------------------------------------------------- sistema anterior

/** DDJJ del sistema anterior (histórico migrado, de solo lectura) de un registro y mes. */
export interface DDJJAnterior {
  registro_id: string
  numero_registro: number
  periodo: string
  cantidad_actos: number
  total_aportes: string
  total_boletas: string
  total_pagado: string
}

export interface ActoAnterior {
  id: string
  tipo_protocolo: string | null
  numero_escritura: number
  folio: number | null
  fecha_acto: string | null
  naturaleza: string
  escribano: string | null
  cargo: string | null
  exento: boolean
  base_imponible: string | null
  aporte_variable: string | null
  aporte_fijo: string | null
  aporte: string
}

export interface BoletaAnterior {
  id: string
  numero: string | null
  fecha_emision: string
  fecha_vencimiento: string
  importe: string
  estado: 'IMPAGA' | 'PAGADA' | 'ANULADA'
  pagado: string
  fecha_pago: string | null
}

export interface DDJJAnteriorDetalle {
  resumen: DDJJAnterior
  actos: ActoAnterior[]
  boletas: BoletaAnterior[]
}

export async function fetchAnteriores(params: {
  page: number
  pageSize: number
  registro: string
  periodo: string
}): Promise<Page<DDJJAnterior>> {
  return (
    await api.get<Page<DDJJAnterior>>(`${P}/anteriores`, {
      params: {
        page: params.page,
        page_size: params.pageSize,
        registro: params.registro || undefined,
        periodo: params.periodo || undefined,
      },
    })
  ).data
}

export async function fetchAnterior(
  registroId: string,
  periodo: string,
): Promise<DDJJAnteriorDetalle> {
  return (await api.get<DDJJAnteriorDetalle>(`${P}/anteriores/${registroId}/${periodo}`)).data
}
