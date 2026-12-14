import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'

import { ImporteInput } from './ImporteInput'

function Campo({ inicial = '' }: { inicial?: string }) {
  const [valor, setValor] = useState(inicial)
  return <ImporteInput aria-label="Importe" value={valor} onValue={setValor} />
}

/** Como el navegador: cambia el texto, deja el cursor donde se editó y avisa qué se hizo. */
function editar(input: HTMLInputElement, texto: string, cursor: number, inputType: string) {
  fireEvent.input(input, {
    target: { value: texto, selectionStart: cursor, selectionEnd: cursor },
    inputType,
  })
}

describe('ImporteInput', () => {
  it('agrupa al escribir en el medio sin mover el cursor al final', () => {
    render(<Campo inicial="1.000.000" />)
    const input = screen.getByLabelText<HTMLInputElement>('Importe')
    editar(input, '15.000.000', 2, 'insertText')
    expect(input).toHaveValue('15.000.000')
    expect(input.selectionStart).toBe(2)
    editar(input, '152.000.000', 3, 'insertText')
    editar(input, '1523.000.000', 4, 'insertText')
    expect(input).toHaveValue('1.523.000.000')
    expect(input.selectionStart).toBe(5)
  })

  it('al borrar un punto de miles, el cursor lo salta', () => {
    render(<Campo inicial="1.500" />)
    const input = screen.getByLabelText<HTMLInputElement>('Importe')
    editar(input, '1500', 1, 'deleteContentBackward')
    expect(input).toHaveValue('1.500')
    expect(input.selectionStart).toBe(1)
  })

  it('al salir, el punto decimal queda como coma', () => {
    render(<Campo />)
    const input = screen.getByLabelText<HTMLInputElement>('Importe')
    for (const texto of ['1', '15', '150', '1500', '1.500.', '1.500.5', '1.500.50'])
      editar(input, texto, texto.length, 'insertText')
    fireEvent.blur(input)
    expect(input).toHaveValue('1.500,50')
  })
})
