import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Calculator, Check, Pencil, Plus, Save, Undo2, X } from 'lucide-react'
import { useState } from 'react'
import { Link, useParams } from 'react-router'

import { StatusIndicator } from '../../components/StatusIndicator'
import { Alert } from '../../components/ui/Alert'
import { Button } from '../../components/ui/Button'
import { Dialog } from '../../components/ui/Dialog'
import { Field } from '../../components/ui/Field'
import { Panel } from '../../components/ui/Panel'
import { Select } from '../../components/ui/Select'
import { TextArea } from '../../components/ui/TextArea'
import { toProblem } from '../../lib/api'
import { formatLocalDateTime } from '../../lib/datetime'
import {
  formatMoney,
  formatPercent,
  normalizeDecimalInput,
  normalizeTasaInput,
} from '../../lib/decimal'
import { useSession } from '../auth/session'
import type { CriterioPluralidad } from '../ddjj/api'
import { CRITERIO_PLURALIDAD } from '../ddjj/labels'
import { formatDate, todayIso } from '../padron/labels'
import {
  aprobarVigencia,
  corregirVigencia,
  fetchConceptos,
  fetchVigencias,
  proponerVigencia,
  rechazarVigencia,
  retirarVigencia,
  simular,
  type Concepto,
  type PeriodoTasa,
  type ReglaRedondeo,
  type Vigencia,
} from './api'
import {
  ESTADO_VIGENCIA,
  PERIODO_TASA,
  REDONDEO,
  TIPO,
  detalleValores,
  resumenValor,
} from './labels'

const opt = (value: string): string | null => {
  const v = normalizeDecimalInput(value)
  return v ? v : null
}

const optTasa = (value: string): string | null => {
  const v = normalizeTasaInput(value)
  return v ? v : null
}

/** Decimal de la API ("37446.00", "0.4000") como se tipea en el formulario ("37446,00", "0,4"). */
function aCampo(valor: string | null, { sinCeros = false } = {}): string {
  if (valor === null) return ''
  let texto = valor
  if (sinCeros && texto.includes('.')) texto = texto.replace(/0+$/, '').replace(/\.$/, '')
  return texto.replace('.', ',')
}

/** Primer día del mes que viene: el inicio habitual de un valor nuevo. */
function proximoMes(): string {
  const [anio = 0, mes = 1] = todayIso().split('-').map(Number)
  const siguiente =
    mes === 12 ? `${String(anio + 1)}-01` : `${String(anio)}-${String(mes + 1).padStart(2, '0')}`
  return `${siguiente}-01`
}

/** Para qué se abre el formulario: proponer desde cero, cambiar el valor vigente (precargado)
 * o corregir una propuesta pendiente (la reemplaza por una versión nueva). */
type Modo =
  { tipo: 'nueva' } | { tipo: 'cambiar'; base: Vigencia } | { tipo: 'corregir'; base: Vigencia }

function ProponerDialog({
  concepto,
  modo,
  onClose,
}: {
  concepto: Concepto
  modo: Modo | null
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const base = modo && modo.tipo !== 'nueva' ? modo.base : null
  const corrigiendo = modo?.tipo === 'corregir'
  const [form, setForm] = useState({
    fecha_desde:
      corrigiendo && base ? base.fecha_desde : modo?.tipo === 'cambiar' ? proximoMes() : '',
    fecha_hasta: corrigiendo && base?.fecha_hasta ? base.fecha_hasta : '',
    porcentaje: aCampo(base?.porcentaje ?? null, { sinCeros: true }),
    monto_fijo: aCampo(base?.monto_fijo ?? null),
    monto_minimo: aCampo(base?.monto_minimo ?? null),
    monto_maximo: aCampo(base?.monto_maximo ?? null),
    tasa: aCampo(base?.tasa ?? null, { sinCeros: true }),
    periodo_tasa: base?.periodo_tasa ?? 'ANUAL',
    dias_gracia: base?.dias_gracia != null ? String(base.dias_gracia) : '',
    regla_redondeo: base?.regla_redondeo ?? 'HALF_UP',
    criterio: base?.criterio ?? 'SOLO_EL_MAYOR',
    resolucion_respaldo: corrigiendo && base ? base.resolucion_respaldo : '',
    motivo: '',
  })
  const t = concepto.tipo
  const save = useMutation({
    mutationFn: () => {
      const datos = {
        fecha_desde: form.fecha_desde,
        fecha_hasta: form.fecha_hasta || null,
        regla_redondeo: form.regla_redondeo,
        resolucion_respaldo: form.resolucion_respaldo.trim(),
        motivo: form.motivo.trim(),
        ...((t === 'PORCENTUAL_ACTO' || t === 'COMISION_COBRO') && {
          porcentaje: optTasa(form.porcentaje),
          monto_minimo: opt(form.monto_minimo),
          monto_maximo: opt(form.monto_maximo),
        }),
        ...((t === 'FIJO_MENSUAL' || t === 'FIJO_ACTO') && { monto_fijo: opt(form.monto_fijo) }),
        ...(t === 'CRITERIO_PLURALIDAD' && { criterio: form.criterio }),
        ...(t === 'TASA_MORA' && {
          tasa: optTasa(form.tasa),
          periodo_tasa: form.periodo_tasa,
          dias_gracia: form.dias_gracia ? Number.parseInt(form.dias_gracia, 10) : null,
        }),
      }
      return corrigiendo && base
        ? corregirVigencia(base.id, datos)
        : proponerVigencia(concepto.id, datos)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['parametros'] })
      onClose()
    },
  })
  const problem = save.isError ? toProblem(save.error) : null
  // El botón no se apaga en silencio (Horacio no podía proponer el aporte médico, 01/12/2026):
  // al tocarlo se marca lo que falta.
  const [intentado, setIntentado] = useState(false)
  const faltan: Partial<Record<keyof typeof form, string>> = {
    fecha_desde: !form.fecha_desde ? 'Indicá desde qué fecha rige.' : undefined,
    resolucion_respaldo:
      form.resolucion_respaldo.trim().length < 3
        ? 'Indicá la resolución que la respalda (mínimo 3 caracteres).'
        : undefined,
    motivo: form.motivo.trim().length < 5 ? 'Escribí el motivo (mínimo 5 caracteres).' : undefined,
  }
  const valido = !faltan.fecha_desde && !faltan.resolucion_respaldo && !faltan.motivo
  const bind = (
    key: Exclude<keyof typeof form, 'regla_redondeo' | 'periodo_tasa' | 'criterio'>,
  ) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => {
      setForm((f) => ({ ...f, [key]: e.target.value }))
    },
    error: (intentado ? faltan[key] : undefined) ?? problem?.fieldErrors[key],
  })
  const money = { inputMode: 'decimal' as const, className: '[&_input]:tabular-nums' }

  return (
    <Dialog
      open={modo !== null}
      onClose={() => {
        save.reset()
        onClose()
      }}
      title={
        corrigiendo
          ? `Corregir la versión ${String(base?.version ?? '')}`
          : modo?.tipo === 'cambiar'
            ? 'Cambiar el valor'
            : 'Proponer nueva vigencia'
      }
      description={
        corrigiendo
          ? 'La propuesta actual queda retirada (no se borra) y se crea una versión nueva con estos datos, que también aprueba otra persona.'
          : modo?.tipo === 'cambiar'
            ? 'Precargado con el valor actual: cambiá lo que corresponda y la fecha desde la que rige. La vigencia actual se cierra el día anterior cuando otra persona apruebe el cambio; las boletas ya emitidas no cambian.'
            : 'Queda pendiente hasta que la apruebe otra persona. Si la vigencia actual no tiene fin, al aprobarse se cierra el día anterior al inicio de esta.'
      }
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            variant="primary"
            icon={Save}
            busy={save.isPending}
            busyLabel="Enviando…"
            onClick={() => {
              setIntentado(true)
              if (valido) save.mutate()
            }}
          >
            {corrigiendo ? 'Guardar corrección' : 'Proponer'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        {problem && (
          <div className="sm:col-span-2">
            <Alert tone="danger">{problem.detail}</Alert>
          </div>
        )}
        <Field label="Vigente desde" type="date" {...bind('fecha_desde')} />
        <Field
          label="Hasta (opcional)"
          type="date"
          hint="Vacío: sin fecha de fin."
          {...bind('fecha_hasta')}
        />
        {(t === 'PORCENTUAL_ACTO' || t === 'COMISION_COBRO') && (
          <>
            <Field
              label={t === 'COMISION_COBRO' ? 'Porcentaje sobre lo cobrado (%)' : 'Porcentaje (%)'}
              placeholder={t === 'COMISION_COBRO' ? '0,4' : '1,5'}
              {...money}
              {...bind('porcentaje')}
            />
            <div aria-hidden="true" className="hidden sm:block" />
            <Field
              label="Mínimo ($, opcional)"
              placeholder="0,00"
              {...money}
              {...bind('monto_minimo')}
            />
            <Field
              label="Tope ($, opcional)"
              placeholder="Sin tope"
              {...money}
              {...bind('monto_maximo')}
            />
          </>
        )}
        {(t === 'FIJO_MENSUAL' || t === 'FIJO_ACTO') && (
          <Field
            label={t === 'FIJO_ACTO' ? 'Monto por acto ($)' : 'Monto mensual ($)'}
            placeholder="25.000,00"
            {...money}
            {...bind('monto_fijo')}
          />
        )}
        {t === 'TASA_MORA' && (
          <>
            <Field label="Tasa (%)" placeholder="34" {...money} {...bind('tasa')} />
            <Select
              label="Unidad de la tasa"
              value={form.periodo_tasa}
              onChange={(e) => {
                setForm((f) => ({ ...f, periodo_tasa: e.target.value as PeriodoTasa }))
              }}
              options={(Object.keys(PERIODO_TASA) as PeriodoTasa[]).map((p) => ({
                value: p,
                label: `Tasa ${PERIODO_TASA[p]}`,
              }))}
            />
            <Field
              label="Días de gracia"
              inputMode="numeric"
              placeholder="10"
              {...bind('dias_gracia')}
            />
          </>
        )}
        {t === 'CRITERIO_PLURALIDAD' && (
          <div className="sm:col-span-2">
            <Select
              label="Regla"
              value={form.criterio}
              onChange={(e) => {
                setForm((f) => ({ ...f, criterio: e.target.value as CriterioPluralidad }))
              }}
              options={(Object.keys(CRITERIO_PLURALIDAD) as CriterioPluralidad[]).map((c) => ({
                value: c,
                label: CRITERIO_PLURALIDAD[c].label,
              }))}
            />
            <p className="mt-1.5 text-sm text-ink-muted">
              {CRITERIO_PLURALIDAD[form.criterio].ayuda} Con partes distintas, aporta cada acto.
            </p>
          </div>
        )}
        {t !== 'CRITERIO_PLURALIDAD' && (
          <Select
            label="Redondeo"
            value={form.regla_redondeo}
            onChange={(e) => {
              setForm((f) => ({ ...f, regla_redondeo: e.target.value as ReglaRedondeo }))
            }}
            options={(Object.keys(REDONDEO) as ReglaRedondeo[]).map((r) => ({
              value: r,
              label: REDONDEO[r],
            }))}
            className="sm:col-span-2"
          />
        )}
        <Field
          label="Resolución que la respalda"
          placeholder="Res. Directorio 12/2026"
          className="sm:col-span-2"
          {...bind('resolucion_respaldo')}
        />
        <TextArea
          label={corrigiendo ? 'Qué se corrige' : 'Motivo'}
          className="sm:col-span-2"
          {...bind('motivo')}
        />
      </div>
    </Dialog>
  )
}

function RechazarDialog({
  vigencia,
  retirar = false,
  onClose,
}: {
  vigencia: Vigencia | null
  /** Retirar: la saca quien puede proponer (sin aprobar), en vez de rechazarla quien aprueba. */
  retirar?: boolean
  onClose: () => void
}) {
  const queryClient = useQueryClient()
  const [motivo, setMotivo] = useState('')
  const save = useMutation({
    mutationFn: () =>
      retirar
        ? retirarVigencia(vigencia?.id ?? '', motivo.trim())
        : rechazarVigencia(vigencia?.id ?? '', motivo.trim()),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['parametros'] })
      setMotivo('')
      onClose()
    },
  })
  return (
    <Dialog
      open={vigencia !== null}
      onClose={() => {
        save.reset()
        onClose()
      }}
      title={`${retirar ? 'Retirar' : 'Rechazar'} la versión ${String(vigencia?.version ?? '')}`}
      description={
        retirar
          ? 'Deja de estar pendiente y no se puede aprobar. No se borra: queda en el historial como retirada.'
          : 'El rechazo es definitivo; quien la propuso puede cargar una propuesta nueva.'
      }
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button
            variant="danger"
            icon={retirar ? Undo2 : X}
            busy={save.isPending}
            busyLabel={retirar ? 'Retirando…' : 'Rechazando…'}
            disabled={motivo.trim().length < 5}
            onClick={() => {
              save.mutate()
            }}
          >
            {retirar ? 'Retirar' : 'Rechazar'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {save.isError && <Alert tone="danger">{toProblem(save.error).detail}</Alert>}
        <TextArea
          label={retirar ? 'Por qué se retira' : 'Motivo del rechazo'}
          value={motivo}
          onChange={(e) => {
            setMotivo(e.target.value)
          }}
        />
      </div>
    </Dialog>
  )
}

function Simulador({ concepto }: { concepto: Concepto }) {
  const [fecha, setFecha] = useState(todayIso())
  const [base, setBase] = useState('')
  const [monto, setMonto] = useState('')
  const [vencimiento, setVencimiento] = useState('')
  const [pago, setPago] = useState('')
  const run = useMutation({
    mutationFn: () =>
      simular({
        concepto_codigo: concepto.codigo,
        fecha,
        ...(concepto.tipo === 'PORCENTUAL_ACTO' && { base_imponible: normalizeDecimalInput(base) }),
        ...(concepto.tipo === 'COMISION_COBRO' && { monto: normalizeDecimalInput(monto) }),
        ...(concepto.tipo === 'TASA_MORA' && {
          monto: normalizeDecimalInput(monto),
          vencimiento,
          fecha_pago: pago,
        }),
      }),
  })
  return (
    <Panel
      className="mt-6"
      title="Simulador"
      description="Calcula con la vigencia aprobada a la fecha elegida, sin guardar nada."
    >
      <div className="grid gap-4 px-5 py-5 sm:grid-cols-[repeat(auto-fit,minmax(11rem,1fr))] sm:px-6">
        <Field
          label="Fecha de cálculo"
          type="date"
          value={fecha}
          onChange={(e) => {
            setFecha(e.target.value)
          }}
        />
        {concepto.tipo === 'PORCENTUAL_ACTO' && (
          <Field
            label="Base imponible ($)"
            inputMode="decimal"
            value={base}
            onChange={(e) => {
              setBase(e.target.value)
            }}
            className="[&_input]:tabular-nums"
          />
        )}
        {concepto.tipo === 'COMISION_COBRO' && (
          <Field
            label="Importe cobrado ($)"
            inputMode="decimal"
            value={monto}
            onChange={(e) => {
              setMonto(e.target.value)
            }}
            className="[&_input]:tabular-nums"
          />
        )}
        {concepto.tipo === 'TASA_MORA' && (
          <>
            <Field
              label="Monto adeudado ($)"
              inputMode="decimal"
              value={monto}
              onChange={(e) => {
                setMonto(e.target.value)
              }}
              className="[&_input]:tabular-nums"
            />
            <Field
              label="Vencimiento"
              type="date"
              value={vencimiento}
              onChange={(e) => {
                setVencimiento(e.target.value)
              }}
            />
            <Field
              label="Fecha de pago"
              type="date"
              value={pago}
              onChange={(e) => {
                setPago(e.target.value)
              }}
            />
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-4 border-t border-line px-5 py-4 sm:px-6">
        <Button
          icon={Calculator}
          busy={run.isPending}
          busyLabel="Calculando…"
          onClick={() => {
            run.mutate()
          }}
        >
          Calcular
        </Button>
        {run.isSuccess && (
          <div aria-live="polite">
            <p className="text-2xl font-semibold text-brand-900 tabular-nums">
              {formatMoney(run.data.resultado)}
            </p>
            <p className="text-sm text-ink-muted tabular-nums">
              Versión {run.data.vigencia.version} ·{' '}
              {concepto.tipo === 'PORCENTUAL_ACTO'
                ? `${formatPercent(run.data.vigencia.porcentaje)} sobre ${formatMoney(normalizeDecimalInput(base))}, con mínimo y tope`
                : concepto.tipo === 'COMISION_COBRO'
                  ? `${formatPercent(run.data.vigencia.porcentaje)} sobre ${formatMoney(normalizeDecimalInput(monto))}, con mínimo y tope`
                  : `${formatPercent(run.data.vigencia.tasa)} ${run.data.vigencia.periodo_tasa ? PERIODO_TASA[run.data.vigencia.periodo_tasa] : ''} · ${String(run.data.dias_mora ?? 0)} días computables`}
              {run.data.vigencia.es_ejemplo && ' · valor a confirmar, no oficial'}
            </p>
          </div>
        )}
      </div>
      {run.isError && (
        <div className="px-5 pb-4 sm:px-6">
          <Alert tone="danger">{toProblem(run.error).detail}</Alert>
        </div>
      )}
    </Panel>
  )
}

export function ConceptoPage() {
  const { id = '' } = useParams()
  const { user, can } = useSession()
  const queryClient = useQueryClient()
  const conceptos = useQuery({
    queryKey: ['parametros', 'conceptos', todayIso()],
    queryFn: () => fetchConceptos(todayIso()),
  })
  const vigencias = useQuery({
    queryKey: ['parametros', 'vigencias', id],
    queryFn: () => fetchVigencias(id),
  })
  const [modo, setModo] = useState<Modo | null>(null)
  const [rechazando, setRechazando] = useState<Vigencia | null>(null)
  const [retirando, setRetirando] = useState<Vigencia | null>(null)
  const aprobar = useMutation({
    mutationFn: aprobarVigencia,
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['parametros'] })
    },
  })

  const concepto = conceptos.data?.find((c) => c.id === id)
  if (conceptos.isPending || vigencias.isPending) {
    return <span className="block h-48 w-full animate-pulse rounded-panel bg-brand-50" />
  }
  if (conceptos.isError || vigencias.isError || !concepto) {
    return (
      <Alert tone="danger">
        {conceptos.error || vigencias.error
          ? toProblem(conceptos.error ?? vigencias.error).detail
          : 'El concepto no existe.'}
      </Alert>
    )
  }

  const historial = vigencias.data
  const puedeAprobar = can('parameters:approve')
  const puedeProponer = can('parameters:write') && concepto.is_active
  // El valor que rige hoy (o el último aprobado): base de «Cambiar valor».
  const actual = concepto.vigente ?? historial.find((v) => v.estado === 'VIGENTE') ?? null

  return (
    <>
      <Link
        to="/parametros"
        className="mb-6 inline-flex min-h-11 items-center gap-2 text-sm font-semibold no-underline hover:underline"
      >
        <ArrowLeft aria-hidden="true" className="size-4" strokeWidth={2.25} />
        Parámetros previsionales
      </Link>
      <div className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-brand-900 sm:text-[1.75rem]">
            {concepto.nombre}
          </h1>
          <p className="mt-2 text-ink-muted">
            <span className="font-mono">{concepto.codigo}</span> · {TIPO[concepto.tipo].label}
          </p>
          <p className="mt-1 max-w-[65ch] text-sm text-ink-muted">{TIPO[concepto.tipo].ayuda}</p>
        </div>
        {puedeProponer && (
          <div className="flex flex-wrap gap-3">
            {actual && (
              <Button
                variant="primary"
                icon={Pencil}
                onClick={() => {
                  setModo({ tipo: 'cambiar', base: actual })
                }}
              >
                Cambiar valor
              </Button>
            )}
            <Button
              variant={actual ? 'secondary' : 'primary'}
              icon={Plus}
              onClick={() => {
                setModo({ tipo: 'nueva' })
              }}
            >
              {actual ? 'Proponer en blanco' : 'Proponer vigencia'}
            </Button>
          </div>
        )}
      </div>

      {aprobar.isError && (
        <div className="mb-6">
          <Alert tone="danger">{toProblem(aprobar.error).detail}</Alert>
        </div>
      )}

      <Panel
        title="Vigencias"
        description="De la más reciente a la más antigua. Los valores de una vigencia nunca cambian."
      >
        {historial.length === 0 ? (
          <p className="px-5 py-6 text-sm text-ink-muted sm:px-6">
            Sin vigencias. Proponé la primera para que el concepto se pueda calcular.
          </p>
        ) : (
          <ol className="divide-y divide-line">
            {historial.map((v) => {
              const estado = ESTADO_VIGENCIA[v.estado]
              const propia = v.creado_por === user?.email
              return (
                <li key={v.id} className="px-5 py-5 sm:px-6">
                  <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-ink">Versión {v.version}</span>
                        <StatusIndicator tone={estado.tone} label={estado.label} />
                        {v.es_ejemplo && (
                          <StatusIndicator tone="warning" label="Valor de ejemplo" />
                        )}
                      </p>
                      <p className="mt-1 text-sm text-ink-muted tabular-nums">
                        Del {formatDate(v.fecha_desde)}{' '}
                        {v.fecha_hasta ? `al ${formatDate(v.fecha_hasta)}` : 'en adelante'}
                      </p>
                    </div>
                    <p className="text-xl font-semibold text-ink tabular-nums">
                      {resumenValor(concepto.tipo, v)}
                    </p>
                  </div>
                  <dl className="mt-3 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
                    {detalleValores(concepto.tipo, v).map(([label, value]) => (
                      <div key={label} className="flex justify-between gap-4">
                        <dt className="text-ink-muted">{label}</dt>
                        <dd className="text-right text-ink tabular-nums">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  <p className="mt-3 max-w-[65ch] text-sm text-ink">{v.motivo}</p>
                  <p className="mt-1 text-xs text-ink-muted tabular-nums">
                    {v.resolucion_respaldo} · Propuesta por {v.creado_por ?? '—'} el{' '}
                    {formatLocalDateTime(new Date(v.created_at))}
                    {v.aprobado_por && v.fecha_aprobacion
                      ? ` · Aprobada por ${v.aprobado_por} el ${formatLocalDateTime(new Date(v.fecha_aprobacion))}`
                      : ''}
                  </p>
                  {v.motivo_rechazo && (
                    <p
                      className={`mt-2 text-sm ${v.estado === 'RETIRADA' ? 'text-ink-muted' : 'text-danger-700'}`}
                    >
                      {v.estado === 'RETIRADA' ? 'Retirada' : 'Rechazo'}: {v.motivo_rechazo}
                    </p>
                  )}
                  {v.estado === 'PENDIENTE_APROBACION' && (puedeAprobar || puedeProponer) && (
                    <div className="mt-4 flex flex-wrap items-center gap-3">
                      {puedeProponer && (
                        <>
                          <Button
                            icon={Pencil}
                            onClick={() => {
                              setModo({ tipo: 'corregir', base: v })
                            }}
                          >
                            Corregir
                          </Button>
                          <Button
                            variant="ghost"
                            icon={Undo2}
                            onClick={() => {
                              setRetirando(v)
                            }}
                          >
                            Retirar
                          </Button>
                        </>
                      )}
                      {puedeAprobar && (
                        <>
                          <Button
                            variant="primary"
                            icon={Check}
                            disabled={propia}
                            busy={aprobar.isPending && aprobar.variables === v.id}
                            busyLabel="Aprobando…"
                            onClick={() => {
                              aprobar.mutate(v.id)
                            }}
                          >
                            Aprobar
                          </Button>
                          <Button
                            variant="danger"
                            icon={X}
                            onClick={() => {
                              setRechazando(v)
                            }}
                          >
                            Rechazar
                          </Button>
                          {propia && (
                            <span className="text-sm text-ink-muted">
                              La propusiste vos: la aprueba otra persona.
                            </span>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ol>
        )}
      </Panel>

      {(concepto.tipo === 'PORCENTUAL_ACTO' || concepto.tipo === 'TASA_MORA') && (
        <Simulador concepto={concepto} />
      )}

      <ProponerDialog
        key={modo ? `${modo.tipo}-${modo.tipo === 'nueva' ? '' : modo.base.id}` : 'cerrado'}
        concepto={concepto}
        modo={modo}
        onClose={() => {
          setModo(null)
        }}
      />
      <RechazarDialog
        vigencia={rechazando}
        onClose={() => {
          setRechazando(null)
        }}
      />
      <RechazarDialog
        retirar
        vigencia={retirando}
        onClose={() => {
          setRetirando(null)
        }}
      />
    </>
  )
}
