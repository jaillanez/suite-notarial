import { useId, type ReactNode } from 'react'

import { Field } from '../../components/ui/Field'
import { ImporteField } from '../../components/ui/ImporteInput'
import { Select } from '../../components/ui/Select'
import type { Problem } from '../../lib/api'
import { CARGO, todayIso } from '../padron/labels'
import type { ActoForm } from './acto'
import type { CategoriaActo, ControlProtocolo, DeclaracionDetalle, TipoProtocolo } from './api'
import { CATEGORIA, PROTOCOLO, rangoPeriodo } from './labels'
import { VademecumBuscador } from './VademecumBuscador'
import { CAMPO_DEL_CONTROL } from './verificacion'
import { GloboControl } from './VerificacionActo'
import { alElegir, eleccionDe, useVademecumDelPeriodo } from './vademecum'

type Clave = keyof ActoForm

/** Campos de un acto de la DDJJ (carga manual o revisión de una sugerencia). */
export function ActoCampos({
  ddjj,
  form,
  onChange,
  problem,
  pistas = {},
  controles = [],
  actoId,
  otroActoSiempre = false,
}: {
  ddjj: DeclaracionDetalle
  form: ActoForm
  onChange: (cambio: Partial<ActoForm>) => void
  problem: Problem | null
  /** Ayuda adicional por campo (p. ej. de dónde salió un valor sugerido). */
  pistas?: Partial<Record<Clave, ReactNode>>
  /** Avisos del libro de protocolo: cada uno va en un globo junto a su campo. */
  controles?: ControlProtocolo[]
  /** Acto que se corrige: no cuenta como «escritura ya cargada». */
  actoId?: string
  /** Mostrar siempre «Otro acto de la misma escritura» (la planilla compara también los
   * renglones todavía sin guardar). */
  otroActoSiempre?: boolean
}) {
  const globo = (campo: 'numero_escritura' | 'folio' | 'fecha_acto') => (
    <GloboControl controles={controles.filter((c) => CAMPO_DEL_CONTROL[c.codigo] === campo)} />
  )
  const { desde, hasta } = rangoPeriodo(ddjj.periodo)
  const hoy = todayIso()
  const partesId = useId()
  const { actos: vademecum } = useVademecumDelPeriodo(ddjj.periodo)
  const conVademecum = vademecum.length > 0
  const eleccion = eleccionDe(form, vademecum)
  // Con vademécum, la categoría solo se elige a mano para un acto que no está en él.
  const eligeCategoria = !conVademecum || form.fuera_de_vademecum
  const conValor = form.categoria === 'ESCRITURA_CON_VALOR'
  // «Otro acto de la misma escritura» se pregunta solo si el número ya está cargado
  // (Horacio, 01/12/2026), o si ya se marcó, para poder desmarcarlo.
  const numero = /^\d+$/.test(form.numero_escritura.trim())
    ? Number.parseInt(form.numero_escritura, 10)
    : null
  const yaCargada =
    numero !== null &&
    ddjj.actos.some(
      (a) =>
        a.id !== actoId &&
        a.tipo_protocolo === form.tipo_protocolo &&
        a.numero_escritura === numero,
    )
  const preguntaOtroActo = otroActoSiempre || yaCargada || form.acto_multiple
  const bindImporte = (key: 'base_imponible' | 'precio' | 'avaluo') => ({
    value: form[key],
    onValue: (valor: string) => {
      onChange({ [key]: valor })
    },
  })
  const bind = (
    key: 'numero_escritura' | 'folio' | 'fecha_acto' | 'naturaleza' | 'detalle_exencion',
  ) => ({
    value: form[key],
    onChange: (e: { target: { value: string } }) => {
      onChange({ [key]: e.target.value })
    },
    error: problem?.fieldErrors[key],
  })

  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="sm:col-span-2">
        <Select
          label="Escribano"
          value={form.escribano_id}
          onChange={(e) => {
            onChange({ escribano_id: e.target.value })
          }}
          options={[
            ...(form.escribano_id ? [] : [{ value: '', label: 'Elegí el escribano autorizante' }]),
            ...ddjj.escribanos.map((e) => ({
              value: e.id,
              label: `${e.apellido_nombre} · ${CARGO[e.cargo]}`,
            })),
          ]}
        />
        {pistas.escribano_id && (
          <p className="mt-1.5 text-sm text-ink-muted">{pistas.escribano_id}</p>
        )}
      </div>
      {conVademecum && (
        <div className="sm:col-span-2">
          <VademecumBuscador
            actos={vademecum}
            eleccion={eleccion}
            onElegir={(e) => {
              onChange(alElegir(e, form, vademecum))
            }}
            error={problem?.fieldErrors.vademecum_id}
          />
          {pistas.categoria && <p className="mt-1.5 text-sm text-ink-muted">{pistas.categoria}</p>}
        </div>
      )}
      {eligeCategoria && (
        <div className="sm:col-span-2">
          <Select
            label={conVademecum ? 'Cómo aporta' : 'Tipo de acto'}
            value={form.categoria}
            onChange={(e) => {
              onChange({ categoria: e.target.value as CategoriaActo })
            }}
            options={(Object.keys(CATEGORIA) as CategoriaActo[])
              // Con vademécum, «sin efecto» se elige en el buscador.
              .filter((c) => !conVademecum || c !== 'SIN_EFECTO')
              .map((c) => ({ value: c, label: CATEGORIA[c].label }))}
          />
          <p className="mt-1.5 text-sm text-ink-muted">
            {conVademecum
              ? CATEGORIA[form.categoria].ayuda
              : (pistas.categoria ?? CATEGORIA[form.categoria].ayuda)}
          </p>
        </div>
      )}
      <div>
        <Select
          label="Protocolo"
          value={form.tipo_protocolo}
          onChange={(e) => {
            onChange({ tipo_protocolo: e.target.value as TipoProtocolo })
          }}
          options={[
            ...(form.tipo_protocolo ? [] : [{ value: '', label: 'Elegí el protocolo' }]),
            ...(Object.keys(PROTOCOLO) as TipoProtocolo[]).map((p) => ({
              value: p,
              label: PROTOCOLO[p],
            })),
          ]}
        />
        {pistas.tipo_protocolo && (
          <p className="mt-1.5 text-sm text-ink-muted">{pistas.tipo_protocolo}</p>
        )}
      </div>
      <div>
        <Field
          label="Fecha del acto"
          type="date"
          min={desde}
          max={hasta < hoy ? hasta : hoy}
          className="[&_input]:tabular-nums"
          hint={pistas.fecha_acto}
          {...bind('fecha_acto')}
        />
        {globo('fecha_acto')}
      </div>
      <div>
        <Field
          label="N° de escritura"
          inputMode="numeric"
          className="[&_input]:tabular-nums"
          hint={pistas.numero_escritura}
          {...bind('numero_escritura')}
        />
        {globo('numero_escritura')}
      </div>
      <div>
        <Field
          label="Folio"
          inputMode="numeric"
          className="[&_input]:tabular-nums"
          hint={pistas.folio}
          {...bind('folio')}
        />
        {globo('folio')}
      </div>
      {preguntaOtroActo && (
        <label className="flex min-h-11 cursor-pointer items-start gap-3 sm:col-span-2">
          <input
            type="checkbox"
            checked={form.acto_multiple}
            onChange={(e) => {
              onChange({ acto_multiple: e.target.checked })
            }}
            className="mt-0.5 size-5 shrink-0 cursor-pointer accent-brand-800"
          />
          <span className="text-sm">
            <span className="block font-medium text-ink">
              {yaCargada
                ? `La escritura N° ${form.numero_escritura} ya está cargada: es otro acto de la misma escritura`
                : 'Otro acto de la misma escritura'}
            </span>
            <span className="block text-ink-muted">
              Por ejemplo, venta e hipoteca en una sola escritura. Marcalo para confirmar que cargás
              otro acto con este mismo número.
            </span>
          </span>
        </label>
      )}
      {form.acto_multiple && (
        <fieldset className="sm:col-span-2" aria-describedby={`${partesId}-ayuda`}>
          <legend className="text-sm font-medium text-ink">
            ¿Intervienen solo las mismas partes en todos los actos de esta escritura?
          </legend>
          <div className="mt-1.5 grid gap-2 sm:grid-cols-2">
            {(
              [
                [true, 'Sí, las mismas partes', 'Se declara un solo acto: el de mayor valor.'],
                [false, 'No, hay partes distintas', 'Cada acto aporta lo suyo.'],
              ] as const
            ).map(([valor, titulo, detalle]) => (
              <label
                key={titulo}
                className={`flex min-h-11 cursor-pointer items-start gap-3 rounded-control border px-3 py-2.5 transition-colors duration-150 ease-out-quint ${form.mismas_partes === valor ? 'border-brand-700 bg-brand-50' : 'border-line-strong bg-surface hover:bg-brand-50'}`}
              >
                <input
                  type="radio"
                  name={partesId}
                  checked={form.mismas_partes === valor}
                  onChange={() => {
                    onChange({ mismas_partes: valor })
                  }}
                  className="mt-0.5 size-5 shrink-0 cursor-pointer accent-brand-800"
                />
                <span className="text-sm">
                  <span className="block font-medium text-ink">{titulo}</span>
                  <span className="block text-ink-muted">{detalle}</span>
                </span>
              </label>
            ))}
          </div>
          <p id={`${partesId}-ayuda`} className="mt-1.5 text-sm text-ink-muted">
            Obligatorio. Vale para toda la escritura: si ya cargaste otros actos con este número, se
            actualizan.
          </p>
          {form.mismas_partes === true && (
            <p className="mt-1.5 text-sm font-medium text-warning-700">
              Con las mismas partes no se carga otro renglón. Si este acto es el de mayor valor,
              corregí el que ya cargaste con este número.
            </p>
          )}
        </fieldset>
      )}
      <Field
        className="sm:col-span-2"
        label="Naturaleza del acto"
        placeholder="Escribí acá la naturaleza del acto"
        maxLength={300}
        autoComplete="off"
        hint={pistas.naturaleza}
        {...bind('naturaleza')}
      />
      {conValor && conVademecum && (
        <>
          <ImporteField
            className="[&_input]:tabular-nums"
            label="Precio ($)"
            placeholder="0,00"
            {...bindImporte('precio')}
          />
          <ImporteField
            className="[&_input]:tabular-nums"
            label="Avalúo ($)"
            placeholder="0,00"
            {...bindImporte('avaluo')}
          />
          <p className="-mt-2 text-sm text-ink-muted sm:col-span-2">
            El aporte se calcula sobre el mayor de los dos. Cargá al menos uno.
          </p>
        </>
      )}
      {conValor && !conVademecum && (
        <ImporteField
          className="sm:col-span-2 [&_input]:tabular-nums"
          label="Base imponible ($)"
          placeholder="0,00"
          hint={pistas.base_imponible ?? 'Valor del acto sobre el que se calcula el aporte.'}
          {...bindImporte('base_imponible')}
        />
      )}
    </div>
  )
}
