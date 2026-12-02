import { describe, expect, it } from 'vitest'

import {
  actoCompleto,
  actoInput,
  actoSiguiente,
  actoSugerido,
  naturalezasSugeridas,
  type ActoForm,
} from './acto'
import type { Acto, DeclaracionDetalle } from './api'
import { categoriaDe } from './labels'

const BASE: ActoForm = {
  escribano_id: 'e1',
  categoria: 'EXENTO',
  tipo_protocolo: 'GENERAL',
  numero_escritura: '12',
  folio: '7',
  fecha_acto: '2026-09-15',
  naturaleza: 'Compraventa',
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

describe('datos obligatorios', () => {
  it('el protocolo y el folio son obligatorios (Horacio, 01/12/2026)', () => {
    expect(actoCompleto(BASE)).toBe(true)
    expect(actoCompleto({ ...BASE, folio: '' })).toBe(false)
    expect(actoCompleto({ ...BASE, tipo_protocolo: '' })).toBe(false)
  })
})

describe('acto exento', () => {
  it('el motivo es optativo; si es otro, lleva el detalle', () => {
    // La Caja no le pregunta el motivo al escribano (20/11/2026).
    expect(actoCompleto(BASE)).toBe(true)
    expect(actoCompleto({ ...BASE, motivo_exencion: 'CONVENIO_IPV' })).toBe(true)
    expect(actoCompleto({ ...BASE, motivo_exencion: 'OTRO' })).toBe(false)
    expect(actoCompleto({ ...BASE, motivo_exencion: 'OTRO', detalle_exencion: 'Donación' })).toBe(
      true,
    )
  })

  it('envía el motivo solo si el acto es exento', () => {
    const exento = actoInput({ ...BASE, motivo_exencion: 'OTRO', detalle_exencion: ' Donación ' })
    expect(exento).toMatchObject({
      base_imponible: '0',
      motivo_exencion: 'OTRO',
      detalle_exencion: 'Donación',
    })
    // Si se cambia de categoría, el motivo que quedó elegido no viaja.
    const conValor = actoInput({
      ...BASE,
      categoria: 'ESCRITURA_CON_VALOR',
      base_imponible: '1000',
      motivo_exencion: 'CONVENIO_IPV',
    })
    expect(conValor).toMatchObject({ motivo_exencion: null, detalle_exencion: null })
  })

  it('muestra el motivo junto a la categoría', () => {
    expect(
      categoriaDe({ categoria: 'EXENTO', motivo_exencion: 'CONVENIO_IPV', detalle_exencion: null }),
    ).toBe('Exento · Emanada del IPV')
    expect(
      categoriaDe({ categoria: 'EXENTO', motivo_exencion: 'OTRO', detalle_exencion: 'Donación' }),
    ).toBe('Exento · Donación')
    expect(
      categoriaDe({ categoria: 'ACTA_O_PODER', motivo_exencion: null, detalle_exencion: null }),
    ).toBe('Aporte fijo menor')
  })
})

describe('carga rápida', () => {
  const acto = (cambios: Partial<Acto>): Acto => ({
    id: 'a',
    escribano_id: 'e2',
    escribano: 'Sintético, Adscripto',
    matricula_numero: 202,
    cargo: 'ADSCRIPTO',
    tipo_protocolo: 'GENERAL',
    numero_escritura: 40,
    orden_en_escritura: 1,
    folio: null,
    fecha_acto: '2026-09-10',
    naturaleza: 'Compraventa',
    categoria: 'ESCRITURA_CON_VALOR',
    base_imponible: '1000.00',
    motivo_exencion: null,
    detalle_exencion: null,
    aporte: null,
    vigencia_id: null,
    vademecum_id: null,
    vademecum_nombre: null,
    fuera_de_vademecum: false,
    precio: null,
    avaluo: null,
    mismas_partes: true,
    aporte_individual: null,
    ...cambios,
  })
  const ddjj = (actos: Acto[]): DeclaracionDetalle =>
    ({
      periodo: '2026-09',
      actos,
      escribanos: [
        { id: 'e1', apellido_nombre: 'Titular', matricula_numero: 101, cargo: 'TITULAR' },
        { id: 'e2', apellido_nombre: 'Adscripto', matricula_numero: 202, cargo: 'ADSCRIPTO' },
      ],
      proximos_numeros: { GENERAL: 43, AUXILIAR: 5 },
    }) as unknown as DeclaracionDetalle

  it('no presupone protocolo, número ni fecha (Horacio, 01/12/2026)', () => {
    const form = actoSugerido(ddjj([]))
    expect(form.tipo_protocolo).toBe('')
    expect(form.fecha_acto).toBe('')
    expect(form.numero_escritura).toBe('')
    expect(form.escribano_id).toBe('e1')
  })

  it('toma el escribano del acto más reciente, pero no su fecha ni el número', () => {
    const form = actoSugerido(
      ddjj([
        acto({ fecha_acto: '2026-09-20', numero_escritura: 42, naturaleza: 'Hipoteca' }),
        acto({ fecha_acto: '2026-09-05', numero_escritura: 41 }),
      ]),
    )
    expect(form.fecha_acto).toBe('')
    expect(form.escribano_id).toBe('e2')
    expect(form.numero_escritura).toBe('')
    expect(form.naturaleza).toBe('')
  })

  it('después de un exento vuelve a escritura con valor', () => {
    const form = actoSugerido(
      ddjj([acto({ categoria: 'EXENTO', motivo_exencion: 'CONVENIO_IPV' })]),
    )
    expect(form.categoria).toBe('ESCRITURA_CON_VALOR')
  })

  it('el siguiente acto pasa al número que sigue al guardado', () => {
    const siguiente = actoSiguiente(
      { ...BASE, categoria: 'ACTA_O_PODER', numero_escritura: '50' },
      ddjj([]),
    )
    expect(siguiente.numero_escritura).toBe('51')
    expect(siguiente.categoria).toBe('ACTA_O_PODER')
    expect(siguiente.fecha_acto).toBe(BASE.fecha_acto)
    expect(siguiente.naturaleza).toBe('')
  })

  it('autocompleta primero con las naturalezas más usadas', () => {
    const lista = naturalezasSugeridas(
      ddjj([acto({ naturaleza: 'Hipoteca' }), acto({ naturaleza: 'Hipoteca' }), acto({})]),
    )
    expect(lista.slice(0, 2)).toEqual(['Hipoteca', 'Compraventa'])
    expect(lista.filter((n) => n === 'Hipoteca')).toHaveLength(1)
  })
})
