import { useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

export type RetornoSPV = 'ok' | 'error' | 'cancelar'

/**
 * El banco devuelve al escribano a la página donde inició el pago con `?spv=ok|error|cancelar`.
 * Volver por `ok` no prueba nada (cualquiera puede escribir esa dirección): solo dispara la misma
 * consulta al banco que «Ya pagué: verificar». Se ejecuta una vez y se limpia la dirección.
 */
export function useRetornoSupervielle(verificar: (() => void) | null): RetornoSPV | null {
  const [params, setParams] = useSearchParams()
  const [retorno] = useState<RetornoSPV | null>(() => {
    const valor = params.get('spv')
    return valor === 'ok' || valor === 'error' || valor === 'cancelar' ? valor : null
  })
  const hecho = useRef(false)
  useEffect(() => {
    if (retorno === null || hecho.current) return
    if (retorno === 'ok') {
      // Espera a tener el pago cargado para poder consultarlo.
      if (!verificar) return
      verificar()
    }
    hecho.current = true
    setParams(
      (prev) => {
        const sin = new URLSearchParams(prev)
        sin.delete('spv')
        return sin
      },
      { replace: true },
    )
  }, [retorno, verificar, setParams])
  return retorno
}
