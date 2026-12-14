import { useLayoutEffect, useRef, type ChangeEvent } from 'react'

import { agruparMiles, completarImporte } from '../../lib/decimal'

/** Props para que un campo de importe muestre los puntos de miles mientras se escribe, sin que el
 * cursor salte al corregir en el medio. Sigue siendo texto: no pasa por `number` (regla FIN). */
export function useImporte(value: string, onValue: (value: string) => void) {
  const cursor = useRef<{ input: HTMLInputElement; posicion: number } | null>(null)

  useLayoutEffect(() => {
    if (!cursor.current) return
    const { input, posicion } = cursor.current
    cursor.current = null
    input.setSelectionRange(posicion, posicion)
  })

  return {
    value,
    onChange: (e: ChangeEvent<HTMLInputElement>) => {
      const input = e.target
      const tipo = (e.nativeEvent as Partial<InputEvent>).inputType ?? ''
      const texto = agruparMiles(input.value, value, tipo.startsWith('delete'))
      // El cursor queda con la misma cantidad de cifras a su derecha que antes de reagrupar.
      const derecha = input.value.slice(input.selectionStart ?? input.value.length)
      const cifras = derecha.replace(/[^\d,]/g, '').length
      let posicion = texto.length
      for (let vistas = 0; posicion > 0 && vistas < cifras; posicion--) {
        if (texto[posicion - 1] !== '.') vistas++
      }
      // Junto a un punto de miles, queda antes: al borrar hacia atrás, si no, el punto vuelve y no
      // avanza. Con Supr es al revés.
      if (tipo !== 'deleteContentForward' && cifras > 0 && texto[posicion - 1] === '.') posicion--
      cursor.current = { input, posicion }
      // Si el texto queda igual (se borró un punto), React repone el valor sin volver a dibujar.
      if (texto === value) {
        input.value = texto
        input.setSelectionRange(posicion, posicion)
        cursor.current = null
      }
      onValue(texto)
    },
    onBlur: () => {
      const texto = completarImporte(value)
      if (texto !== value) onValue(texto)
    },
  }
}
