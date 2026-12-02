import { screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import { navVisible } from '../../components/navegacion'
import { ESCRIBANO, renderWithProviders } from '../../test/render'
import { HomePage } from './HomePage'

const PERMISOS = ['ddjj:read_own', 'ddjj:create_own', 'boletas:read_own', 'prestamos:read_own']

describe('portada', () => {
  it('muestra las mismas secciones y en el mismo orden que el menú (Horacio, 01/12/2026)', () => {
    const user = { ...ESCRIBANO, permissions: PERMISOS }
    renderWithProviders(<HomePage />, { user })

    const lista = screen.getByRole('list')
    const titulos = within(lista)
      .getAllByRole('link')
      .map((a) => a.querySelector('span > span')?.textContent)
    const menu = navVisible((p) => PERMISOS.includes(p))
      .filter((s) => s.to !== '/')
      .map((s) => s.label)
    expect(titulos).toEqual(menu)
    // «Estado del sistema» es técnico: el escribano no lo ve.
    expect(titulos).not.toContain('Estado del sistema')
  })
})
