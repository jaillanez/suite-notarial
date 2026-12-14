import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  Check,
  Download,
  FileText,
  FilePenLine,
  Paperclip,
  Plus,
  ReceiptText,
  Send,
  Sheet,
  Trash2,
  Wallet,
} from 'lucide-react'
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useParams } from 'react-router'

import { StatusIndicator } from '../../components/StatusIndicator'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Field } from '../../components/ui/Field'
import { Panel } from '../../components/ui/Panel'
import { TextArea } from '../../components/ui/TextArea'
import { toProblem } from '../../lib/api'
import { formatLocalDateTime } from '../../lib/datetime'
import { compararDecimal, formatMoney, formatPercent } from '../../lib/decimal'
import { useSession } from '../auth/session'
import { formatDate, todayIso } from '../padron/labels'
import { AdjuntarComprobanteDialog } from '../pagos/AdjuntarComprobanteDialog'
import {
  fetchMercadoPagoHabilitado,
  fetchSupervielleHabilitado,
  pagarConMercadoPago,
} from '../pagos/api'
import { fetchFeriados } from '../parametros/api'
import { BotonSupervielle, SeguimientoSupervielle } from '../pagos/PagoSupervielle'
import { PERIODO_TASA } from '../parametros/labels'
import {
  agregarActo,
  bajaActo,
  corregirActo,
  fetchPlanilla,
  descargarBoleta,
  emitirBoleta,
  fetchDeclaracion,
  fetchLiquidacion,
  presentar,
  rectificar,
  type Acto,
  type Boleta,
  type CriterioPluralidad,
  type Hueco,
  type DeclaracionDetalle,
  type EscribanoBoleta,
  type Liquidacion,
  type LiquidacionBoleta,
  type ModalidadBoleta,
  type TipoProtocolo,
} from './api'
import {
  actoCompleto,
  actoInput,
  actoSiguiente,
  actoSugerido,
  formDeActo,
  type ActoForm,
} from './acto'
import { ActoCampos } from './ActoCampos'
import { CargaPlanilla } from './CargaPlanilla'
import { PlanillaActos } from './PlanillaActos'
import { VistaPreviaPdf } from './VistaPreviaPdf'
import { useVerificacionActo } from './verificacion'
import { ResultadoVerificacion } from './VerificacionActo'
import { useVademecumDelPeriodo } from './vademecum'
import {
  CRITERIO_PLURALIDAD,
  ESTADO_BOLETA,
  estadoDeclaracion,
  PROTOCOLO,
  formatCodigo,
  formatPeriodo,
  quienPaga,
  registroLabel,
} from './labels'

/** Plazo máximo de una boleta (el backend aplica el mismo límite). */
const MAX_DIAS_PAGO = 60

/** "N° 48", o "N° 48 · acto 2" para los demás actos de una misma escritura. */
function numeroDeActo(a: Acto): string {
  const numero = `N° ${String(a.numero_escritura)}`
  return a.orden_en_escritura > 1 ? `${numero} · acto ${String(a.orden_en_escritura)}` : numero
}

function sumarDias(iso: string, dias: number): string {
  const d = new Date(`${iso}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + dias)
  return d.toISOString().slice(0, 10)
}

/** Sábado o domingo: los pagos solo se acreditan en días hábiles (Caja, 25/11/2026). */
function esFinDeSemana(iso: string): boolean {
  const dia = new Date(`${iso}T00:00:00Z`).getUTCDay()
  return dia === 0 || dia === 6
}

/** Feriados nacionales (fecha → descripción) que pueden caer en el plazo de una boleta. */
type Feriados = ReadonlyMap<string, string>

function useFeriadosDelPlazo(hoy: string): Feriados {
  const desde = Number(hoy.slice(0, 4))
  const hasta = Number(sumarDias(hoy, MAX_DIAS_PAGO).slice(0, 4))
  const anios = desde === hasta ? [desde] : [desde, hasta]
  const query = useQuery({
    queryKey: ['feriados', 'plazo', ...anios],
    queryFn: async () => (await Promise.all(anios.map((a) => fetchFeriados(a)))).flat(),
    staleTime: 60 * 60 * 1000,
  })
  return useMemo(
    () =>
      new Map((query.data ?? []).filter((f) => f.is_active).map((f) => [f.fecha, f.descripcion])),
    [query.data],
  )
}

/** El primer día hábil desde esa fecha: ni sábado, ni domingo, ni feriado nacional. */
function diaHabilDesde(iso: string, feriados: Feriados): string {
  let fecha = iso
  while (esFinDeSemana(fecha) || feriados.has(fecha)) fecha = sumarDias(fecha, 1)
  return fecha
}

const SOLO_HABILES = 'Los pagos se acreditan en días hábiles: elegí de lunes a viernes.'

function errorFechaPago(fecha: string, hoy: string, feriados: Feriados): string | undefined {
  if (!fecha) return 'Elegí la fecha de pago.'
  if (fecha < hoy || fecha > sumarDias(hoy, MAX_DIAS_PAGO))
    return `Entre hoy y ${String(MAX_DIAS_PAGO)} días más.`
  if (esFinDeSemana(fecha)) return SOLO_HABILES
  const feriado = feriados.get(fecha)
  if (feriado !== undefined)
    return `Es feriado nacional (${feriado}): los pagos se acreditan en días hábiles.`
  return undefined
}

function useInvalidate(id: string) {
  const queryClient = useQueryClient()
  return async () => {
    await queryClient.invalidateQueries({ queryKey: ['ddjj', 'declaracion', id] })
    await queryClient.invalidateQueries({ queryKey: ['ddjj', 'declaraciones'] })
  }
}

// --------------------------------------------------------------------------- liquidación

function Row({
  label,
  hint,
  value,
  strong = false,
}: {
  label: string
  hint?: string
  value: string
  strong?: boolean
}) {
  return (
    <div
      className={`flex items-baseline justify-between gap-4 px-5 py-3 sm:px-6 ${strong ? 'bg-surface-sunken' : ''}`}
    >
      <dt
        className={`min-w-0 text-sm ${strong ? 'font-semibold text-ink' : 'font-medium text-ink-muted'}`}
      >
        {label}
        {hint && (
          <span className="block font-normal text-ink-muted tabular-nums sm:ml-1.5 sm:inline">
            {hint}
          </span>
        )}
      </dt>
      <dd
        className={`min-w-0 text-right text-ink tabular-nums [overflow-wrap:anywhere] ${strong ? 'font-semibold' : ''}`}
      >
        {value}
      </dd>
    </div>
  )
}

type Importes = Pick<
  LiquidacionBoleta,
  | 'total_protocolos'
  | 'aporte_minimo'
  | 'excedente'
  | 'aporte_medico'
  | 'cantidad_aportes_medicos'
  | 'total_en_termino'
  | 'dias_mora'
  | 'pagado_a_cuenta'
  | 'interes_mora'
  | 'tramos_mora'
  | 'total_a_pagar'
>

/** Desglose de una boleta. `modalidad` omite lo que esa boleta no cobra (quien está a cargo). */
function Desglose({ liq, modalidad = 'COMPLETA' }: { liq: Importes; modalidad?: ModalidadBoleta }) {
  const medicos = liq.cantidad_aportes_medicos
  return (
    <dl className="divide-y divide-line">
      {modalidad === 'SOLO_ACTOS' ? (
        <Row label="Aporte de sus actos" value={formatMoney(liq.total_protocolos)} />
      ) : (
        <>
          <Row label="Total protocolos" value={formatMoney(liq.total_protocolos)} />
          <Row label="Aporte mínimo" value={formatMoney(liq.aporte_minimo)} />
          <Row
            label="Excedente"
            hint="(lo que supera el mínimo)"
            value={formatMoney(liq.excedente)}
          />
        </>
      )}
      {modalidad === 'COMPLETA' && (
        <Row
          label="Aporte médico asistencial"
          hint={medicos === 1 ? undefined : `(${String(medicos)} aportes)`}
          value={formatMoney(liq.aporte_medico)}
        />
      )}
      <Row label="Total en término" value={formatMoney(liq.total_en_termino)} strong />
      {compararDecimal(liq.pagado_a_cuenta, '0') > 0 && (
        <Row
          label="Ya pagado"
          hint="(por la declaración anterior, sin intereses)"
          value={formatMoney(`-${liq.pagado_a_cuenta}`)}
        />
      )}
      <Row
        label="Interés por pago fuera de término"
        hint={`(${String(liq.dias_mora)} ${liq.dias_mora === 1 ? 'día' : 'días'})`}
        value={formatMoney(liq.interes_mora)}
      />
      {liq.tramos_mora.length > 1 && (
        <div className="px-5 py-2 sm:px-6">
          <p className="text-sm text-ink-muted">La tasa cambió durante el atraso:</p>
          <ul className="mt-1 space-y-1">
            {liq.tramos_mora.map((t) => (
              <li
                key={t.desde}
                className="flex items-baseline justify-between gap-4 text-sm text-ink-muted tabular-nums"
              >
                <span className="min-w-0">
                  Del {formatDate(t.desde)} al {formatDate(t.hasta)}: {t.dias}{' '}
                  {t.dias === 1 ? 'día' : 'días'} al {formatPercent(t.tasa)}{' '}
                  {PERIODO_TASA[t.periodo_tasa]}
                </span>
                <span className="shrink-0 whitespace-nowrap">{formatMoney(t.interes)}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-line-strong px-5 py-4 sm:px-6">
        <dt className="font-semibold text-brand-900">Total a pagar</dt>
        <dd className="text-xl font-semibold text-brand-900 tabular-nums">
          {formatMoney(liq.total_a_pagar)}
        </dd>
      </div>
    </dl>
  )
}

function EncabezadoEscribano({
  escribano,
  actions,
}: {
  escribano: EscribanoBoleta
  actions?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line bg-surface-sunken px-5 py-3 sm:px-6">
      <div className="min-w-0">
        <h3 className="font-semibold text-ink">{escribano.apellido_nombre}</h3>
        <p className="text-sm text-ink-muted">{quienPaga(escribano)}</p>
      </div>
      {actions}
    </div>
  )
}

/** Una boleta por escribano y, si hay más de una, el total del registro. */
function LiquidacionPorEscribano({ liq }: { liq: Liquidacion }) {
  if (liq.boletas.length === 0) {
    return (
      <p className="px-5 py-8 text-center text-ink-muted sm:px-6">
        No hay boletas para emitir: nadie del registro tiene aportes en el período.
      </p>
    )
  }
  return (
    <div>
      {liq.boletas.map((b) => (
        <section
          key={b.escribano.id}
          aria-label={`Boleta de ${b.escribano.apellido_nombre}`}
          className="border-t border-line-strong first:border-t-0"
        >
          <EncabezadoEscribano escribano={b.escribano} />
          <Desglose liq={b} modalidad={b.escribano.modalidad} />
        </section>
      ))}
      {liq.boletas.length > 1 && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-t border-line-strong bg-surface-sunken px-5 py-4 sm:px-6">
          <p className="font-semibold text-ink">
            Total del registro
            <span className="ml-1.5 font-normal text-ink-muted">
              ({liq.boletas.length} boletas, cada escribano paga la suya)
            </span>
          </p>
          <p className="text-lg font-semibold text-ink tabular-nums">
            {formatMoney(liq.total_a_pagar)}
          </p>
        </div>
      )}
    </div>
  )
}

function AvisosLiquidacion({ avisos }: { avisos: string[] }) {
  if (avisos.length === 0) return null
  return (
    <Alert tone="warning" title="Para revisar">
      <ul className="list-disc space-y-1 pl-5">
        {avisos.map((a) => (
          <li key={a}>{a}</li>
        ))}
      </ul>
    </Alert>
  )
}

function textoPresentar(liq: Liquidacion | undefined): string {
  return liq && liq.boletas.length > 1 ? 'Presentar y emitir boletas' : 'Presentar y emitir boleta'
}

function AvisoEjemplo() {
  return (
    <Alert tone="warning" title="Incluye valores a confirmar">
      Algún parámetro usado en este cálculo (por ejemplo, la tasa de mora) todavía no está
      confirmado como oficial por la Caja.
    </Alert>
  )
}

function LiquidacionBorrador({
  ddjj,
  onPresentar,
}: {
  ddjj: DeclaracionDetalle
  onPresentar: (fechaPago: string, liq: Liquidacion) => void
}) {
  const hoy = todayIso()
  const feriados = useFeriadosDelPlazo(hoy)
  // Sin elegir, se propone el próximo día hábil (también cuando llegan los feriados).
  const [elegida, setFechaPago] = useState<string | null>(null)
  const fechaPago = elegida ?? diaHabilDesde(hoy, feriados)
  const errorFecha = errorFechaPago(fechaPago, hoy, feriados)
  const valida = errorFecha === undefined
  const query = useQuery({
    queryKey: ['ddjj', 'declaracion', ddjj.id, 'liquidacion', fechaPago, ddjj.actos.length],
    queryFn: () => fetchLiquidacion(ddjj.id, fechaPago),
    enabled: valida,
    retry: false,
    // Al cambiar la fecha se conservan los importes anteriores mientras recalcula.
    placeholderData: keepPreviousData,
  })
  const terminado = ddjj.periodo < hoy.slice(0, 7)

  return (
    <Panel
      title="Liquidación"
      description="Calculada por la Caja con los parámetros vigentes del período. Cada escribano recibe su propia boleta. Es una vista previa: los importes quedan fijos al presentar."
      footer={
        query.data
          ? `Vencimiento del período: ${formatDate(query.data.vencimiento)}. Pagando después, se suma interés por mora.`
          : undefined
      }
    >
      <div className="flex flex-col gap-4 border-b border-line px-5 py-4 sm:flex-row sm:items-end sm:justify-between sm:px-6">
        <Field
          label="Fecha de pago"
          type="date"
          className="sm:w-56 [&_input]:tabular-nums"
          min={hoy}
          max={sumarDias(hoy, MAX_DIAS_PAGO)}
          value={fechaPago}
          error={errorFecha}
          onChange={(e) => {
            setFechaPago(e.target.value)
          }}
        />
        {ddjj.puede_operar && (
          <Button
            variant="primary"
            icon={Send}
            disabled={!query.data || query.isPlaceholderData || !terminado}
            onClick={() => {
              if (query.data) onPresentar(fechaPago, query.data)
            }}
          >
            {textoPresentar(query.data)}
          </Button>
        )}
      </div>
      {ddjj.puede_operar && !terminado && (
        <div className="px-5 pt-4 sm:px-6">
          <Alert tone="info">
            El período {formatPeriodo(ddjj.periodo)} todavía está en curso: podés cargar actos, pero
            la declaración se presenta una vez terminado el mes.
          </Alert>
        </div>
      )}
      {query.data?.usa_valores_de_ejemplo && (
        <div className="px-5 pt-4 pb-2 sm:px-6">
          <AvisoEjemplo />
        </div>
      )}
      {query.data && query.data.avisos.length > 0 && (
        <div className="px-5 pt-4 pb-2 sm:px-6">
          <AvisosLiquidacion avisos={query.data.avisos} />
        </div>
      )}
      {query.isError && (
        <div className="px-5 py-4 sm:px-6">
          <Alert tone="danger" title="No se puede calcular">
            {toProblem(query.error).detail}
          </Alert>
        </div>
      )}
      <div
        aria-live="polite"
        aria-busy={query.isFetching}
        className={`transition-opacity duration-150 ${query.isPlaceholderData ? 'opacity-60' : ''}`}
      >
        {query.isPending && valida && (
          <div className="grid gap-3 px-5 py-4 sm:px-6">
            {Array.from({ length: 5 }, (_, i) => (
              <span key={i} className="block h-6 animate-pulse rounded-control bg-brand-50" />
            ))}
          </div>
        )}
        {query.data && (
          <div className="mt-4 border-t border-line">
            <LiquidacionPorEscribano liq={query.data} />
          </div>
        )}
      </div>
    </Panel>
  )
}

// --------------------------------------------------------------------------- actos

function ActoDialog({
  ddjj,
  open,
  protocolo,
  acto,
  onClose,
}: {
  ddjj: DeclaracionDetalle
  open: boolean
  /** Protocolo de la pestaña desde la que se agrega (con el número que sigue en él). */
  protocolo?: TipoProtocolo
  /** Acto ya cargado que se corrige (sin él, se agrega uno nuevo). */
  acto?: Acto
  onClose: () => void
}) {
  const invalidate = useInvalidate(ddjj.id)
  // Sin protocolo, número ni fecha presupuestos (Horacio, 01/12/2026): desde la pestaña de un
  // protocolo, ese protocolo.
  const [form, setForm] = useState(() => {
    if (acto) return formDeActo(acto)
    const sugerido = actoSugerido(ddjj)
    return protocolo ? { ...sugerido, tipo_protocolo: protocolo } : sugerido
  })
  const [agregado, setAgregado] = useState<string | null>(null)
  const { verificacion, bloqueado, actualizando } = useVerificacionActo(ddjj.id, form, acto?.id)
  const { actos: vademecum } = useVademecumDelPeriodo(ddjj.periodo)
  const save = useMutation({
    mutationFn: ({ datos }: { datos: ActoForm; otro: boolean }) =>
      acto
        ? corregirActo(ddjj.id, acto.id, actoInput(datos))
        : agregarActo(ddjj.id, actoInput(datos)),
    onSuccess: async (_, { datos, otro }) => {
      await invalidate()
      if (!otro) {
        onClose()
        return
      }
      setAgregado(`Escritura N° ${datos.numero_escritura} agregada. Seguí con la siguiente.`)
      setForm(actoSiguiente(datos, ddjj))
    },
  })
  const problem = save.isError ? toProblem(save.error) : null
  const listo = actoCompleto(form, vademecum.length > 0) && !bloqueado
  const guardar = (otro: boolean) => {
    setAgregado(null)
    save.mutate({ datos: form, otro })
  }

  return (
    <Dialog
      open={open}
      onClose={() => {
        save.reset()
        onClose()
      }}
      title={acto ? `Corregir la escritura N° ${String(acto.numero_escritura)}` : 'Agregar acto'}
      description={
        acto
          ? 'Cambiá lo que esté mal y guardá. El acto anterior queda registrado en la auditoría.'
          : `Acto autorizado en ${formatPeriodo(ddjj.periodo)} por un escribano del registro.`
      }
      footer={
        <>
          <Button onClick={onClose}>{agregado ? 'Terminar' : 'Cancelar'}</Button>
          {!acto && (
            <Button
              icon={Plus}
              busy={save.isPending && save.variables.otro}
              busyLabel="Agregando…"
              disabled={!listo || save.isPending}
              onClick={() => {
                guardar(true)
              }}
            >
              Agregar y cargar otro
            </Button>
          )}
          <Button
            variant="primary"
            icon={acto ? Check : Plus}
            busy={save.isPending && !save.variables.otro}
            busyLabel={acto ? 'Guardando…' : 'Agregando…'}
            disabled={!listo || save.isPending}
            onClick={() => {
              guardar(false)
            }}
          >
            {acto ? 'Guardar cambios' : 'Agregar'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {agregado && <Alert tone="success">{agregado}</Alert>}
        <ActoCampos
          ddjj={ddjj}
          form={form}
          problem={problem}
          controles={verificacion?.controles}
          actoId={acto?.id}
          onChange={(cambio) => {
            setForm((f) => ({ ...f, ...cambio }))
          }}
        />
        <ResultadoVerificacion
          verificacion={verificacion}
          actualizando={actualizando}
          avisosEnCampos
        />
        {/* Junto a los botones, no arriba del todo: así se ve sin volver a subir
            (Horacio, 01/12/2026). */}
        {problem && <ErrorJuntoAlBoton detail={problem.detail} />}
      </div>
    </Dialog>
  )
}

/** Error al guardar un acto: al aparecer se desplaza a la vista, junto a los botones. */
function ErrorJuntoAlBoton({ detail }: { detail: string }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    ref.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [detail])
  return (
    <div ref={ref} role="alert">
      <Alert tone="danger">{detail}</Alert>
    </div>
  )
}

function BajaDialog({
  ddjj,
  acto,
  onClose,
}: {
  ddjj: DeclaracionDetalle
  acto: Acto | null
  onClose: () => void
}) {
  const invalidate = useInvalidate(ddjj.id)
  const [motivo, setMotivo] = useState('')
  const baja = useMutation({
    mutationFn: () => bajaActo(ddjj.id, acto?.id ?? '', motivo.trim()),
    onSuccess: async () => {
      await invalidate()
      onClose()
    },
  })
  return (
    <Dialog
      open={acto !== null}
      onClose={onClose}
      title={acto ? `Quitar el acto ${numeroDeActo(acto)}` : 'Quitar el acto'}
      description="El acto deja de figurar en la declaración. Queda registrado quién lo quitó y por qué."
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            variant="danger"
            icon={Trash2}
            busy={baja.isPending}
            busyLabel="Quitando…"
            disabled={motivo.trim().length < 5}
            onClick={() => {
              baja.mutate()
            }}
          >
            Quitar acto
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {baja.isError && <Alert tone="danger">{toProblem(baja.error).detail}</Alert>}
        <TextArea
          label="Motivo"
          hint="Obligatorio, al menos 5 caracteres."
          value={motivo}
          onChange={(e) => {
            setMotivo(e.target.value)
          }}
        />
      </div>
    </Dialog>
  )
}

function listarTramos(tramos: Hueco['tramos']): string {
  const partes = tramos.map((t) =>
    t.desde === t.hasta
      ? String(t.desde)
      : t.hasta === t.desde + 1
        ? `${String(t.desde)}, ${String(t.hasta)}`
        : `${String(t.desde)} a ${String(t.hasta)}`,
  )
  if (partes.length === 1) return partes[0] ?? ''
  return `${partes.slice(0, -1).join('; ')} y ${partes[partes.length - 1] ?? ''}`
}

/** Números de escritura salteados en el año: o se declaran o se declaran «sin efecto». */
function Huecos({ ddjj }: { ddjj: DeclaracionDetalle }) {
  if (ddjj.huecos.length === 0) return null
  return (
    <div className="border-b border-line px-5 py-4 sm:px-6">
      <Alert tone="warning" title="Hay números de escritura sin declarar este año">
        <ul className="space-y-1 tabular-nums">
          {ddjj.huecos.map((h) => (
            <li key={h.tipo_protocolo}>
              Protocolo {PROTOCOLO[h.tipo_protocolo].toLowerCase()}: {listarTramos(h.tramos)} (
              {h.total} {h.total === 1 ? 'número' : 'números'}).
            </li>
          ))}
        </ul>
        <p className="mt-2">
          Si alguna escritura no se otorgó, declarala como «Escritura sin efecto» para que la
          numeración del protocolo quede completa.
        </p>
      </Alert>
    </div>
  )
}

function ActosPanel({
  ddjj,
  criterio,
}: {
  ddjj: DeclaracionDetalle
  criterio: CriterioPluralidad | null
}) {
  const editable = ddjj.estado === 'BORRADOR' && ddjj.puede_operar
  // 'ELEGIR': desde «Agregar acto», sin protocolo presupuesto.
  const [agregando, setAgregando] = useState<TipoProtocolo | 'ELEGIR' | null>(null)
  const [quitando, setQuitando] = useState<Acto | null>(null)
  const [corrigiendo, setCorrigiendo] = useState<Acto | null>(null)
  // La planilla de carga está abierta siempre que la DDJJ se pueda editar (nueva o con actos).
  const [enPlanilla, setEnPlanilla] = useState(editable)
  // La misma planilla que imprime el PDF: los importes vienen del servidor.
  const planilla = useQuery({
    queryKey: ['ddjj', 'declaracion', ddjj.id, 'planilla', ddjj.estado, ddjj.actos.length],
    queryFn: () => fetchPlanilla(ddjj.id),
    placeholderData: keepPreviousData,
    enabled: ddjj.actos.length > 0,
  })
  const [verPdf, setVerPdf] = useState(false)
  const estimado = ddjj.estado === 'BORRADOR'
  const hayIncluidos =
    planilla.data?.protocolos.some((p) => p.renglones.some((r) => r.incluido_en_otro)) ?? false

  return (
    <Panel
      title="Actos declarados"
      description={
        ddjj.actos.length === 0
          ? undefined
          : `${String(ddjj.actos.length)} ${ddjj.actos.length === 1 ? 'acto' : 'actos'}${estimado ? ' · aportes estimados hasta presentar' : ''}`
      }
      actions={
        <div className="flex flex-wrap gap-3">
          <Button
            icon={FileText}
            onClick={() => {
              setVerPdf(true)
            }}
          >
            {estimado ? 'Borrador en PDF' : 'DDJJ en PDF'}
          </Button>
          {editable && !enPlanilla && (
            <Button
              icon={Sheet}
              disabled={ddjj.escribanos.length === 0}
              onClick={() => {
                setEnPlanilla(true)
              }}
            >
              Cargar en planilla
            </Button>
          )}
          {editable && (
            <Button
              icon={Plus}
              disabled={ddjj.escribanos.length === 0}
              onClick={() => {
                setAgregando('ELEGIR')
              }}
            >
              Agregar acto
            </Button>
          )}
        </div>
      }
    >
      <VistaPreviaPdf
        ddjj={ddjj}
        titulo={`${estimado ? 'Borrador de la DDJJ' : 'DDJJ'} ${formatPeriodo(ddjj.periodo)}`}
        open={verPdf}
        onClose={() => {
          setVerPdf(false)
        }}
      />
      {editable && enPlanilla && ddjj.escribanos.length > 0 && (
        <CargaPlanilla
          ddjj={ddjj}
          onCerrar={() => {
            setEnPlanilla(false)
          }}
        />
      )}
      <Huecos ddjj={ddjj} />
      {hayIncluidos && criterio && (
        <div className="border-b border-line px-5 py-4 sm:px-6">
          <Alert tone="info" title="Escrituras con varios actos y las mismas partes">
            {CRITERIO_PLURALIDAD[criterio].ayuda} Los actos de más que se cargaron antes figuran
            como incluidos en el acto principal; ya no se cargan renglones nuevos así.
          </Alert>
        </div>
      )}
      {planilla.data?.sin_aportes && (
        <div className="border-b border-line px-5 py-4 sm:px-6">
          <Alert tone="warning" title="Los aportes no se pudieron calcular">
            {planilla.data.sin_aportes}
          </Alert>
        </div>
      )}
      {planilla.isError && (
        <div className="border-b border-line px-5 py-4 sm:px-6">
          <Alert tone="danger">{toProblem(planilla.error).detail}</Alert>
        </div>
      )}
      {ddjj.actos.length === 0 ? (
        <p className="px-5 py-8 text-center text-ink-muted sm:px-6">
          {editable
            ? 'Sin actos todavía. Si en el mes no hubo escrituras, la declaración se presenta igual y se paga el aporte mínimo.'
            : 'La declaración no tiene actos.'}
        </p>
      ) : planilla.data ? (
        <div
          aria-busy={planilla.isFetching}
          className={`transition-opacity duration-150 ${planilla.isPlaceholderData ? 'opacity-60' : ''}`}
        >
          <PlanillaActos
            ddjj={ddjj}
            planilla={planilla.data}
            editable={editable}
            onAgregar={setAgregando}
            onQuitar={setQuitando}
            onCorregir={setCorrigiendo}
          />
        </div>
      ) : (
        planilla.isPending && (
          <div className="grid gap-3 px-5 py-4 sm:px-6" aria-busy="true">
            {Array.from({ length: 3 }, (_, i) => (
              <span key={i} className="block h-10 animate-pulse rounded-control bg-brand-50" />
            ))}
          </div>
        )
      )}
      <ActoDialog
        key={`acto-${agregando ?? 'cerrado'}`}
        ddjj={ddjj}
        open={agregando !== null}
        protocolo={agregando === 'ELEGIR' ? undefined : (agregando ?? undefined)}
        onClose={() => {
          setAgregando(null)
        }}
      />
      {corrigiendo && (
        <ActoDialog
          key={`corregir-${corrigiendo.id}`}
          ddjj={ddjj}
          open
          acto={corrigiendo}
          onClose={() => {
            setCorrigiendo(null)
          }}
        />
      )}
      <BajaDialog
        key={quitando?.id ?? 'ninguno'}
        ddjj={ddjj}
        acto={quitando}
        onClose={() => {
          setQuitando(null)
        }}
      />
    </Panel>
  )
}

// --------------------------------------------------------------------------- boletas

/** Mientras Tesorería revisa un comprobante, la boleta no se reemite ni se rectifica. */
function enRevision(boletas: Boleta[]): boolean {
  return boletas.some((b) => b.comprobante?.estado === 'PENDIENTE_REVISION')
}

const ORDEN_CARGO = { TITULAR: 0, ADSCRIPTO: 1, SUPLENTE_INTERINO: 2 } as const

/** Boletas de cada escribano (la más reciente primero), titular primero. Las del registro
 * (anteriores a las boletas por escribano) van juntas, sin escribano. */
function porEscribano(
  boletas: Boleta[],
): { escribano: EscribanoBoleta | null; boletas: Boleta[] }[] {
  const grupos = new Map<string, { escribano: EscribanoBoleta | null; boletas: Boleta[] }>()
  for (const b of boletas) {
    const clave = b.escribano?.id ?? 'registro'
    const grupo = grupos.get(clave) ?? { escribano: b.escribano, boletas: [] }
    grupo.boletas.push(b)
    grupos.set(clave, grupo)
  }
  return [...grupos.values()].sort(
    (a, b) =>
      (a.escribano ? ORDEN_CARGO[a.escribano.cargo] : 3) -
      (b.escribano ? ORDEN_CARGO[b.escribano.cargo] : 3),
  )
}

function EstadoComprobanteBoleta({ boleta }: { boleta: Boleta }) {
  const c = boleta.comprobante
  if (!c || boleta.estado === 'ANULADA') return null
  if (c.estado === 'RECHAZADO' && boleta.estado === 'PENDIENTE') {
    return (
      <Alert tone="danger" title="Tesorería rechazó el comprobante">
        {c.motivo_rechazo} La boleta sigue pendiente: adjuntá un comprobante nuevo.
      </Alert>
    )
  }
  if (c.estado === 'PENDIENTE_REVISION') {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <StatusIndicator
          tone="warning"
          label={
            c.origen === 'MERCADO_PAGO'
              ? 'Pago con Mercado Pago en revisión'
              : c.origen === 'SUPERVIELLE'
                ? 'Pago con Supervielle en revisión'
                : 'Comprobante en revisión'
          }
        />
        <span className="text-sm text-ink-muted tabular-nums">
          {c.origen === 'MERCADO_PAGO'
            ? 'Mercado Pago aprobó el pago'
            : c.origen === 'SUPERVIELLE'
              ? 'Supervielle informó el pago'
              : 'Enviado'}{' '}
          el {formatLocalDateTime(new Date(c.created_at)).slice(0, 10)} por{' '}
          {formatMoney(c.importe_declarado)}. Tesorería lo confirma y la boleta pasa a pagada.
        </span>
      </div>
    )
  }
  return null
}

function BoletaItem({
  boleta,
  puedeAdjuntar,
  mercadoPago,
  supervielle,
  ddjjId,
}: {
  boleta: Boleta
  puedeAdjuntar: boolean
  mercadoPago: boolean
  supervielle: boolean
  ddjjId: string
}) {
  const [adjuntando, setAdjuntando] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const pago = useMutation({
    mutationFn: () => pagarConMercadoPago(boleta.id),
    onSuccess: (url) => {
      // Se paga en Mercado Pago; al terminar vuelve a la Suite, que consulta el pago.
      window.location.assign(url)
    },
    onError: (e) => {
      setError(toProblem(e).detail)
    },
  })
  const pagable =
    boleta.estado === 'PENDIENTE' &&
    boleta.comprobante?.estado !== 'PENDIENTE_REVISION' &&
    boleta.fecha_pago >= todayIso()
  const descarga = useMutation({
    mutationFn: () => descargarBoleta(boleta),
    onError: (e) => {
      setError(toProblem(e).detail)
    },
    onSuccess: () => {
      setError(null)
    },
  })
  const estado = ESTADO_BOLETA[boleta.estado]
  return (
    <li className="px-5 py-4 sm:px-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-semibold text-ink tabular-nums">
            Boleta N° {boleta.numero}
            <span className="ml-2 font-normal text-ink-muted">
              emitida el {formatDate(boleta.fecha_emision)}
            </span>
          </p>
          <p className="text-sm text-ink-muted tabular-nums">
            Pagar hasta el {formatDate(boleta.fecha_pago)}
            {boleta.dias_mora > 0 &&
              ` · ${String(boleta.dias_mora)} ${boleta.dias_mora === 1 ? 'día' : 'días'} de mora`}
            {' · '}
            <span className="whitespace-nowrap">
              Código {formatCodigo(boleta.codigo_verificacion)}
            </span>
          </p>
          {boleta.motivo_anulacion && (
            <p className="text-sm text-ink-muted">Anulada: {boleta.motivo_anulacion}</p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <span
            className={`text-lg font-semibold whitespace-nowrap tabular-nums ${boleta.estado === 'ANULADA' ? 'text-ink-muted line-through' : 'text-brand-900'}`}
          >
            {formatMoney(boleta.total_a_pagar)}
          </span>
          <StatusIndicator tone={estado.tone} label={estado.label} />
        </div>
      </div>
      {boleta.ajustes.length > 0 && boleta.estado !== 'ANULADA' && (
        <p className="mt-2 text-sm text-ink-muted">
          {boleta.estado === 'PENDIENTE' ? 'Queda pagar ' : 'Saldo con ajustes: '}
          <span className="font-semibold text-ink tabular-nums">
            {formatMoney(boleta.saldo_a_pagar)}
          </span>
          {', con '}
          {boleta.ajustes
            .map(
              (a) =>
                `${a.tipo === 'CREDITO' ? 'un crédito' : 'un débito'} de ${formatMoney(a.importe)}${a.resolucion ? ` (${a.resolucion})` : ''}`,
            )
            .join(' y ')}{' '}
          de la Caja.
        </p>
      )}
      <div className="mt-3 empty:hidden">
        <EstadoComprobanteBoleta boleta={boleta} />
      </div>
      {boleta.estado !== 'ANULADA' && (
        <div className="mt-3 flex flex-wrap gap-3">
          <Button
            icon={Download}
            busy={descarga.isPending}
            busyLabel="Preparando PDF…"
            onClick={() => {
              descarga.mutate()
            }}
          >
            Descargar PDF
          </Button>
          {/* El banco exige que la deuda venza después del día en que se publica. */}
          {puedeAdjuntar && supervielle && pagable && (
            <BotonSupervielle boletaId={boleta.id} onError={setError} />
          )}
          {puedeAdjuntar && mercadoPago && pagable && (
            <Button
              variant="primary"
              icon={Wallet}
              busy={pago.isPending}
              busyLabel="Abriendo Mercado Pago…"
              onClick={() => {
                setError(null)
                pago.mutate()
              }}
            >
              Pagar con Mercado Pago
            </Button>
          )}
          {puedeAdjuntar &&
            boleta.estado === 'PENDIENTE' &&
            boleta.comprobante?.estado !== 'PENDIENTE_REVISION' && (
              <Button
                icon={Paperclip}
                onClick={() => {
                  setAdjuntando(true)
                }}
              >
                Adjuntar comprobante
              </Button>
            )}
        </div>
      )}
      {puedeAdjuntar && supervielle && boleta.estado === 'PENDIENTE' && (
        <SeguimientoSupervielle boletaId={boleta.id} ddjjId={ddjjId} />
      )}
      <AdjuntarComprobanteDialog
        key={`adjuntar-${String(adjuntando)}`}
        boleta={boleta}
        open={adjuntando}
        onClose={() => {
          setAdjuntando(false)
        }}
      />
      {error && (
        <div className="mt-3">
          <Alert tone="danger">{error}</Alert>
        </div>
      )}
    </li>
  )
}

function BoletasPanel({
  ddjj,
  onNueva,
}: {
  ddjj: DeclaracionDetalle
  onNueva: (escribano: EscribanoBoleta | null) => void
}) {
  const { can } = useSession()
  const mercadoPago = useQuery({
    queryKey: ['pagos', 'mercadopago', 'habilitado'],
    queryFn: fetchMercadoPagoHabilitado,
    enabled: can('comprobantes:upload'),
    staleTime: 5 * 60_000,
  })
  const supervielle = useQuery({
    queryKey: ['pagos', 'supervielle', 'habilitado'],
    queryFn: fetchSupervielleHabilitado,
    enabled: can('comprobantes:upload'),
    staleTime: 5 * 60_000,
  })
  return (
    <Panel
      title="Boletas"
      description="Cada escribano paga su boleta, en la fecha que elija. La más reciente arriba: al emitir una nueva para otra fecha de pago, la pendiente anterior de ese escribano se anula."
    >
      {ddjj.boletas.length === 0 ? (
        <p className="px-5 py-8 text-center text-ink-muted sm:px-6">
          Las boletas se emiten al presentar la declaración.
        </p>
      ) : (
        porEscribano(ddjj.boletas).map((grupo) => {
          const vigente = grupo.boletas.find((b) => b.estado !== 'ANULADA')
          // Reemitir anula la pendiente: cada escribano reemite la suya (o la Caja).
          const puedeEmitir =
            ddjj.estado === 'PRESENTADA' &&
            (vigente ?? grupo.boletas[0])?.puede_reemitir === true &&
            vigente?.estado !== 'PAGADA' &&
            !enRevision(grupo.boletas)
          const nueva = puedeEmitir ? (
            <Button
              icon={ReceiptText}
              onClick={() => {
                onNueva(grupo.escribano)
              }}
            >
              Nueva boleta
            </Button>
          ) : undefined
          return (
            <section
              key={grupo.escribano?.id ?? 'registro'}
              className="border-t border-line-strong first:border-t-0"
              aria-label={
                grupo.escribano
                  ? `Boletas de ${grupo.escribano.apellido_nombre}`
                  : 'Boletas del registro'
              }
            >
              {grupo.escribano ? (
                <EncabezadoEscribano escribano={grupo.escribano} actions={nueva} />
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-line bg-surface-sunken px-5 py-3 sm:px-6">
                  <p className="text-sm text-ink-muted">
                    Boleta del registro, emitida antes de las boletas por escribano.
                  </p>
                  {nueva}
                </div>
              )}
              <ul className="divide-y divide-line">
                {grupo.boletas.map((b) => (
                  <BoletaItem
                    key={b.id}
                    boleta={b}
                    puedeAdjuntar={can('comprobantes:upload')}
                    mercadoPago={mercadoPago.data ?? false}
                    supervielle={supervielle.data ?? false}
                    ddjjId={ddjj.id}
                  />
                ))}
              </ul>
            </section>
          )
        })
      )}
    </Panel>
  )
}

// --------------------------------------------------------------------------- acciones

function PresentarDialog({
  ddjj,
  pedido,
  onClose,
}: {
  ddjj: DeclaracionDetalle
  pedido: { fechaPago: string; liq: Liquidacion } | null
  onClose: () => void
}) {
  const invalidate = useInvalidate(ddjj.id)
  const [observaciones, setObservaciones] = useState('')
  const save = useMutation({
    mutationFn: () =>
      presentar(ddjj.id, {
        fecha_pago: pedido?.fechaPago ?? '',
        observaciones: observaciones.trim() || null,
      }),
    onSuccess: async () => {
      await invalidate()
      onClose()
    },
  })
  return (
    <Dialog
      open={pedido !== null}
      onClose={onClose}
      title={`Presentar la DDJJ ${formatPeriodo(ddjj.periodo)}`}
      description={
        ddjj.rectifica_a_id
          ? 'Los aportes de cada acto quedan fijos y se emite una boleta por escribano. La declaración anterior del período queda reemplazada y su boleta pendiente se anula; lo ya pagado se descuenta.'
          : 'Los aportes de cada acto quedan fijos y se emite una boleta por escribano. Para corregir algo después, hay que rectificar la declaración.'
      }
      footer={
        <>
          <Button onClick={onClose}>Revisar de nuevo</Button>
          <Button
            variant="primary"
            icon={Send}
            busy={save.isPending}
            busyLabel="Presentando…"
            onClick={() => {
              save.mutate()
            }}
          >
            {textoPresentar(pedido?.liq)}
          </Button>
        </>
      }
    >
      {pedido && (
        <div className="grid gap-4">
          {save.isError && <Alert tone="danger">{toProblem(save.error).detail}</Alert>}
          <dl className="divide-y divide-line rounded-control border border-line">
            <Row label="Registro" value={registroLabel(ddjj.registro)} />
            <Row
              label="Actos"
              value={`${String(ddjj.actos.length)} ${ddjj.actos.length === 1 ? 'acto' : 'actos'}`}
            />
            <Row label="Pagar hasta" value={formatDate(pedido.fechaPago)} />
            {pedido.liq.boletas.map((b) => (
              <Row
                key={b.escribano.id}
                label={b.escribano.apellido_nombre}
                hint={quienPaga(b.escribano)}
                value={formatMoney(b.total_a_pagar)}
              />
            ))}
            <Row
              label={pedido.liq.boletas.length > 1 ? 'Total del registro' : 'Total a pagar'}
              value={formatMoney(pedido.liq.total_a_pagar)}
              strong
            />
          </dl>
          <AvisosLiquidacion avisos={pedido.liq.avisos} />
          {pedido.liq.usa_valores_de_ejemplo && <AvisoEjemplo />}
          <TextArea
            label="Observaciones (opcional)"
            maxLength={1000}
            value={observaciones}
            onChange={(e) => {
              setObservaciones(e.target.value)
            }}
          />
        </div>
      )}
    </Dialog>
  )
}

function NuevaBoletaDialog({
  ddjj,
  pedido,
  onClose,
}: {
  ddjj: DeclaracionDetalle
  /** De quién es la boleta (escribano null: la del registro, en DDJJ anteriores). */
  pedido: { escribano: EscribanoBoleta | null } | null
  onClose: () => void
}) {
  const invalidate = useInvalidate(ddjj.id)
  const hoy = todayIso()
  const feriados = useFeriadosDelPlazo(hoy)
  // Sin elegir, se propone el próximo día hábil (también cuando llegan los feriados).
  const [elegida, setFechaPago] = useState<string | null>(null)
  const fechaPago = elegida ?? diaHabilDesde(hoy, feriados)
  const errorFecha = errorFechaPago(fechaPago, hoy, feriados)
  const escribano = pedido?.escribano ?? null
  const save = useMutation({
    mutationFn: () => emitirBoleta(ddjj.id, fechaPago, escribano?.id ?? null),
    onSuccess: async () => {
      await invalidate()
      onClose()
    },
  })
  return (
    <Dialog
      open={pedido !== null}
      onClose={() => {
        save.reset()
        onClose()
      }}
      title={escribano ? `Nueva boleta de ${escribano.apellido_nombre}` : 'Nueva boleta'}
      description="Para pagar en otra fecha. Los importes no cambian; si la fecha es posterior al vencimiento, se suma el interés por mora. Las boletas de los demás escribanos no se tocan."
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            variant="primary"
            icon={ReceiptText}
            busy={save.isPending}
            busyLabel="Emitiendo…"
            disabled={errorFecha !== undefined}
            onClick={() => {
              save.mutate()
            }}
          >
            Emitir boleta
          </Button>
        </>
      }
    >
      <div className="grid gap-4">
        {save.isError && <Alert tone="danger">{toProblem(save.error).detail}</Alert>}
        <Field
          label="Fecha de pago"
          type="date"
          className="[&_input]:tabular-nums"
          min={hoy}
          max={sumarDias(hoy, MAX_DIAS_PAGO)}
          value={fechaPago}
          error={errorFecha}
          hint={
            ddjj.vencimiento ? `El período vence el ${formatDate(ddjj.vencimiento)}.` : undefined
          }
          onChange={(e) => {
            setFechaPago(e.target.value)
          }}
        />
      </div>
    </Dialog>
  )
}

function RectificarDialog({
  ddjj,
  open,
  onClose,
}: {
  ddjj: DeclaracionDetalle
  open: boolean
  onClose: () => void
}) {
  const navigate = useNavigate()
  const invalidate = useInvalidate(ddjj.id)
  const save = useMutation({
    mutationFn: () => rectificar(ddjj.id),
    onSuccess: async (nueva) => {
      await invalidate()
      onClose()
      void navigate(`/ddjj/${nueva.id}`)
    },
  })
  return (
    <Dialog
      open={open}
      onClose={() => {
        save.reset()
        onClose()
      }}
      title={`Rectificar la DDJJ ${formatPeriodo(ddjj.periodo)}`}
      description="Se abre una rectificativa en borrador con una copia de los actos para corregirlos. Hasta que la presentes, esta declaración sigue valiendo, con su boleta."
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            variant="primary"
            icon={FilePenLine}
            busy={save.isPending}
            busyLabel="Abriendo…"
            onClick={() => {
              save.mutate()
            }}
          >
            Abrir rectificativa
          </Button>
        </>
      }
    >
      {save.isError ? (
        <Alert tone="danger">{toProblem(save.error).detail}</Alert>
      ) : (
        <p className="text-sm text-ink-muted">
          Al presentar la rectificativa, esta declaración queda reemplazada y su boleta pendiente se
          anula. Si ya se pagó, la boleta nueva cobra solo la diferencia.
        </p>
      )}
    </Dialog>
  )
}

// --------------------------------------------------------------------------- página

function Dato({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-sm font-medium text-ink-muted">{label}</dt>
      <dd className="mt-0.5 break-words text-ink tabular-nums">{children}</dd>
    </div>
  )
}

export function DeclaracionPage() {
  const { id = '' } = useParams()
  const query = useQuery({
    queryKey: ['ddjj', 'declaracion', id],
    queryFn: () => fetchDeclaracion(id),
  })
  const ddjj = query.data
  const [pedido, setPedido] = useState<{ fechaPago: string; liq: Liquidacion } | null>(null)
  const [nuevaBoleta, setNuevaBoleta] = useState<{ escribano: EscribanoBoleta | null } | null>(null)
  const [rectificando, setRectificando] = useState(false)
  // Aportes estimados del borrador (los trae la vista previa de la liquidación).
  const preview = useQuery({
    queryKey: ['ddjj', 'declaracion', id, 'liquidacion', todayIso(), ddjj?.actos.length ?? 0],
    queryFn: () => fetchLiquidacion(id, todayIso()),
    enabled: ddjj?.estado === 'BORRADOR',
    retry: false,
  })
  // La boleta vigente de cada escribano (o la última, si todas quedaron anuladas).
  const vigentes = porEscribano(ddjj?.boletas ?? []).map(
    (g) => g.boletas.find((b) => b.estado !== 'ANULADA') ?? g.boletas[0],
  )

  return (
    <>
      <Link to="/ddjj" className="mb-6 inline-flex min-h-11 items-center gap-2 text-sm font-medium">
        <ArrowLeft aria-hidden="true" className="size-4" strokeWidth={2.25} />
        Declaraciones juradas
      </Link>
      {query.isError && <Alert tone="danger">{toProblem(query.error).detail}</Alert>}
      {query.isPending && (
        <div aria-busy="true" aria-live="polite" className="grid gap-4">
          <span className="block h-9 w-72 animate-pulse rounded-control bg-brand-50" />
          <span className="block h-48 animate-pulse rounded-panel bg-brand-50" />
        </div>
      )}
      {ddjj && (
        <div className="grid gap-6">
          <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
            <div className="min-w-0">
              <h1 className="text-2xl font-semibold tracking-tight text-brand-900 tabular-nums sm:text-[1.75rem]">
                DDJJ {formatPeriodo(ddjj.periodo)}
                {ddjj.numero_rectificativa > 0 &&
                  ` · Rectificativa ${String(ddjj.numero_rectificativa)}`}
              </h1>
              <div className="mt-2 flex flex-wrap items-center gap-3">
                <span className="text-ink-muted">{registroLabel(ddjj.registro)}</span>
                <StatusIndicator
                  tone={estadoDeclaracion(ddjj).tone}
                  label={estadoDeclaracion(ddjj).label}
                />
              </div>
            </div>
            {ddjj.estado === 'PRESENTADA' &&
              ddjj.puede_operar &&
              !ddjj.rectificativa_en_curso_id &&
              !enRevision(ddjj.boletas) && (
                <div className="flex flex-wrap gap-3">
                  <Button
                    icon={FilePenLine}
                    onClick={() => {
                      setRectificando(true)
                    }}
                  >
                    Rectificar
                  </Button>
                </div>
              )}
          </div>

          {ddjj.rectificativa_en_curso_id && (
            <Alert tone="info" title="Rectificativa en preparación">
              Hay una{' '}
              <Link to={`/ddjj/${ddjj.rectificativa_en_curso_id}`}>rectificativa en borrador</Link>{' '}
              de esta declaración. Hasta que se presente, esta sigue valiendo y su boleta se puede
              pagar.
            </Alert>
          )}
          {ddjj.estado === 'PRESENTADA' && ddjj.rectifica_a_id && ddjj.boletas.length === 0 && (
            <Alert tone="info" title="Sin diferencia para pagar">
              Lo que se pagó por la declaración anterior cubre esta rectificativa: no se emitió una
              boleta nueva.
            </Alert>
          )}
          {ddjj.estado === 'RECTIFICADA' && (
            <Alert tone="info" title="Declaración reemplazada por una rectificativa">
              Fue presentada y después corregida por una rectificativa del mismo período, que es la
              que vale. Se conserva como antecedente: sus boletas pendientes quedaron anuladas y lo
              que se pagó se descuenta en la rectificativa.
            </Alert>
          )}
          {ddjj.rectifica_a_id && (
            <p className="text-sm text-ink-muted">
              Rectifica a la{' '}
              <Link to={`/ddjj/${ddjj.rectifica_a_id}`}>declaración anterior del período</Link>.
            </p>
          )}

          <Panel>
            <dl className="grid grid-cols-2 gap-4 px-5 py-4 sm:grid-cols-4 sm:px-6">
              <Dato label="Vencimiento">{formatDate(ddjj.vencimiento)}</Dato>
              <Dato label="Departamento">{ddjj.registro.departamento ?? 'A completar'}</Dato>
              <Dato label="Presentada">
                {ddjj.fecha_presentacion
                  ? formatLocalDateTime(new Date(ddjj.fecha_presentacion))
                  : 'Todavía no'}
              </Dato>
              <Dato label="Presentada por">{ddjj.presentada_por ?? '—'}</Dato>
            </dl>
            {ddjj.observaciones && (
              <p className="border-t border-line px-5 py-3 text-sm text-ink sm:px-6">
                <span className="font-medium text-ink-muted">Observaciones: </span>
                {ddjj.observaciones}
              </p>
            )}
          </Panel>

          <ActosPanel ddjj={ddjj} criterio={preview.data?.criterio_pluralidad ?? null} />

          {ddjj.estado === 'BORRADOR' ? (
            <LiquidacionBorrador
              ddjj={ddjj}
              onPresentar={(fechaPago, liq) => {
                setPedido({ fechaPago, liq })
              }}
            />
          ) : (
            vigentes.length > 0 && (
              <Panel
                title="Liquidación presentada"
                description="Importes fijados al presentar, según la boleta vigente de cada escribano."
              >
                {vigentes.map((b) =>
                  b ? (
                    <section
                      key={b.id}
                      aria-label={`Liquidación de la boleta N° ${String(b.numero)}`}
                      className="border-t border-line-strong first:border-t-0"
                    >
                      {b.escribano && <EncabezadoEscribano escribano={b.escribano} />}
                      <Desglose liq={b} modalidad={b.escribano?.modalidad} />
                    </section>
                  ) : null,
                )}
              </Panel>
            )
          )}

          {ddjj.estado !== 'BORRADOR' && (
            <BoletasPanel
              ddjj={ddjj}
              onNueva={(escribano) => {
                setNuevaBoleta({ escribano })
              }}
            />
          )}

          <PresentarDialog
            key={pedido ? `${pedido.fechaPago}-${pedido.liq.total_a_pagar}` : 'cerrado'}
            ddjj={ddjj}
            pedido={pedido}
            onClose={() => {
              setPedido(null)
            }}
          />
          <NuevaBoletaDialog
            key={`boleta-${nuevaBoleta?.escribano?.id ?? String(nuevaBoleta !== null)}`}
            ddjj={ddjj}
            pedido={nuevaBoleta}
            onClose={() => {
              setNuevaBoleta(null)
            }}
          />
          <RectificarDialog
            ddjj={ddjj}
            open={rectificando}
            onClose={() => {
              setRectificando(false)
            }}
          />
        </div>
      )}
    </>
  )
}
