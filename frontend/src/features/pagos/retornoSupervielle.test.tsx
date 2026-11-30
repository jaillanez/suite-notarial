import { screen, waitFor } from '@testing-library/react'
import { useLocation } from 'react-router'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ESCRIBANO, renderWithProviders } from '../../test/render'
import * as apiModule from './api'
import type { PagoSupervielle } from './api'
import { SeguimientoSupervielle } from './PagoSupervielle'

const PAGO: PagoSupervielle = {
  id: 'spv-1',
  boleta_id: 'b-1',
  cuota: null,
  id_publicacion: 1000,
  estado: 'CREADO',
  medio_pago: null,
  importe_boleta: '1500.00',
  importe_pagado: null,
  comision_estimada: null,
  importe_neto_estimado: null,
  vence: '2026-12-15',
  pagado_en: null,
  comprobante_id: null,
  confirmado_en: null,
  created_at: '2026-11-30T12:00:00Z',
}

function Direccion() {
  const { search } = useLocation()
  return <p data-testid="search">{search}</p>
}

function pantalla(path: string) {
  return renderWithProviders(
    <>
      <SeguimientoSupervielle boletaId="b-1" ddjjId="d-1" />
      <Direccion />
    </>,
    { user: ESCRIBANO, path, raw: true },
  )
}

describe('retorno desde el botón Supervielle', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    vi.spyOn(apiModule, 'fetchPagosSupervielle').mockResolvedValue([PAGO])
  })

  it('al volver por «ok» consulta el pago al banco una sola vez y limpia la dirección', async () => {
    const sincronizar = vi
      .spyOn(apiModule, 'sincronizarPagoSPV')
      .mockResolvedValue({ ...PAGO, estado: 'APROBADO' })
    pantalla('/ddjj/d-1?spv=ok')
    await waitFor(() => {
      expect(sincronizar).toHaveBeenCalledTimes(1)
    })
    expect(sincronizar).toHaveBeenCalledWith('spv-1')
    expect(screen.getByTestId('search').textContent).toBe('')
  })

  it('al volver cancelado avisa que no se cobró y no consulta', async () => {
    const sincronizar = vi.spyOn(apiModule, 'sincronizarPagoSPV')
    pantalla('/ddjj/d-1?spv=cancelar')
    expect(await screen.findByText('Cancelaste el pago en Supervielle')).toBeInTheDocument()
    expect(sincronizar).not.toHaveBeenCalled()
    expect(screen.getByTestId('search').textContent).toBe('')
  })

  it('al volver con error lo avisa', async () => {
    pantalla('/ddjj/d-1?spv=error')
    expect(await screen.findByText('El pago con Supervielle no se completó')).toBeInTheDocument()
  })

  it('un valor desconocido se ignora', async () => {
    const sincronizar = vi.spyOn(apiModule, 'sincronizarPagoSPV')
    pantalla('/ddjj/d-1?spv=pagado')
    expect(await screen.findByText('Link de pago de Supervielle generado')).toBeInTheDocument()
    expect(sincronizar).not.toHaveBeenCalled()
  })
})
