import type { ComponentProps } from 'react'

import { Field } from './Field'
import { useImporte } from './importe'

interface ImporteProps {
  value: string
  onValue: (value: string) => void
}

type SinValor<T> = Omit<T, 'value' | 'onChange' | 'onBlur' | 'type' | 'inputMode'>

/** `<input>` de importe con puntos de miles mientras se escribe, para celdas de una planilla. */
export function ImporteInput({
  value,
  onValue,
  ...input
}: ImporteProps & SinValor<ComponentProps<'input'>>) {
  return <input {...input} inputMode="decimal" autoComplete="off" {...useImporte(value, onValue)} />
}

/** `Field` de importe con puntos de miles mientras se escribe. */
export function ImporteField({
  value,
  onValue,
  ...field
}: ImporteProps & SinValor<ComponentProps<typeof Field>>) {
  return <Field {...field} inputMode="decimal" autoComplete="off" {...useImporte(value, onValue)} />
}
