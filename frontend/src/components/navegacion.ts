/**
 * Secciones de la Suite: una sola lista para el menú lateral y para la portada, así las dos
 * muestran las mismas opciones en el mismo orden (Horacio, 01/12/2026).
 */
export interface NavItem {
  to: string
  label: string
  /** Para qué sirve (se muestra en la portada). */
  descripcion: string
  /** Alcanza con uno de los permisos. */
  permission?: string | string[]
  /** Nombre para el personal de la Caja, cuando la misma pantalla cumple otra función. */
  staffLabel?: string
}

export const NAV: NavItem[] = [
  { to: '/', label: 'Inicio', descripcion: 'Las secciones disponibles para tu usuario.' },
  {
    to: '/ddjj',
    label: 'Declaraciones juradas',
    staffLabel: 'DDJJ recibidas',
    descripcion: 'Actos del mes por registro, liquidación de aportes y boletas de pago.',
    permission: ['ddjj:read_own', 'ddjj:read_all', 'ddjj:approve'],
  },
  {
    to: '/a-cargo',
    label: 'Escribano a cargo',
    staffLabel: 'Designaciones a cargo',
    descripcion: 'Quién queda a cargo del registro y entre qué fechas.',
    permission: ['escribanos:read', 'ddjj:create_own'],
  },
  {
    to: '/tesoreria/conciliacion',
    label: 'Conciliación',
    descripcion: 'Comprobantes en revisión: confirmar el pago contra el extracto o rechazarlo.',
    permission: 'comprobantes:verify',
  },
  {
    to: '/ajustes',
    label: 'Créditos y débitos',
    descripcion: 'Ajustes justificados sobre boletas, que aprueba otra persona.',
    permission: ['ajustes:proponer', 'ajustes:aprobar'],
  },
  {
    to: '/padron/escribanos',
    label: 'Escribanos',
    descripcion: 'Padrón de escribanos: datos, estado y cargos.',
    permission: 'escribanos:read',
  },
  {
    to: '/padron/registros',
    label: 'Registros',
    descripcion: 'Registros con su titular, adscriptos y circunscripción.',
    permission: 'escribanos:read',
  },
  {
    to: '/parametros',
    label: 'Parámetros',
    descripcion: 'Alícuotas, montos fijos y tasas con sus vigencias y aprobaciones.',
    permission: 'parameters:read',
  },
  {
    to: '/reportes',
    label: 'Reportes',
    descripcion:
      'Actos, boletas, aportes por mes, deudores, pagos y auditoría, exportables a Excel.',
    permission: ['reports:financial', 'audit:read', 'escribanos:read', 'puntos:read_all'],
  },
  {
    to: '/prestamos',
    label: 'Préstamos',
    descripcion: 'Simulación, solicitudes, otorgamiento y cobro de cuotas.',
    permission: ['prestamos:read_own', 'prestamos:read_all', 'prestamos:manage'],
  },
  {
    to: '/reportes/MIS_APORTES',
    label: 'Mis aportes',
    descripcion: 'Tus boletas y el total de aportes de un período: pagado y por pagar.',
    permission: 'boletas:read_own',
  },
  {
    to: '/reportes/MI_PROTOCOLO',
    label: 'Mi protocolo',
    descripcion: 'Los actos que declaraste, escritura por escritura.',
    permission: 'ddjj:read_own',
  },
  {
    to: '/reportes/MIS_ACTOS_HISTORICOS',
    label: 'Actos anteriores',
    descripcion: 'Lo que se declaró acto por acto en el sitio anterior de la Caja.',
    permission: 'ddjj:read_own',
  },
  {
    to: '/mis-puntos',
    label: 'Mis puntos',
    descripcion: 'Tus aportes y puntos por ejercicio.',
    permission: 'puntos:read_own',
  },
  {
    to: '/previsional/puntos',
    label: 'Aportes y puntos',
    descripcion: 'Aportes y puntos de cada escribano por ejercicio.',
    permission: 'puntos:read_all',
  },
  {
    to: '/cms',
    label: 'Sitio',
    descripcion: 'Novedades, autoridades y documentos oficiales del sitio público.',
    permission: 'cms:publish',
  },
  {
    to: '/migracion',
    label: 'Migración',
    descripcion: 'Datos traídos del sistema anterior y su cuadratura.',
    permission: 'migracion:read',
  },
  {
    to: '/usuarios',
    label: 'Usuarios',
    descripcion: 'Altas, suspensiones y roles de las cuentas de la Suite.',
    permission: 'users:read',
  },
  {
    to: '/auditoria',
    label: 'Auditoría',
    descripcion: 'Registro inmutable de ingresos, cambios de permisos y acciones sensibles.',
    permission: 'audit:read',
  },
  {
    // Técnico: solo para administradores (Horacio, 01/12/2026).
    to: '/estado',
    label: 'Estado del sistema',
    descripcion: 'Disponibilidad de la API y de la base de datos.',
    permission: 'audit:read',
  },
]

/** Las secciones que puede usar quien tiene esos permisos. */
export function navVisible(can: (permiso: string) => boolean): NavItem[] {
  return NAV.filter((item) => !item.permission || [item.permission].flat().some((p) => can(p)))
}
