import { ChevronRight } from 'lucide-react'
import { Link } from 'react-router'

import { navVisible } from '../../components/navegacion'
import { PageHeader, Panel } from '../../components/ui/Panel'
import { roleLabel } from '../auth/roles'
import { useSession } from '../auth/session'

export function HomePage() {
  const { user, can } = useSession()
  if (!user) return null
  const firstName = user.full_name.split(' ')[0] ?? user.full_name
  // Las mismas secciones y en el mismo orden que el menú lateral.
  const personal = can('ddjj:read_all') || can('ddjj:approve')
  const sections = navVisible(can).filter((s) => s.to !== '/')

  return (
    <>
      <PageHeader
        title={`Hola, ${firstName}`}
        description={`Ingresaste como ${user.roles.map(roleLabel).join(', ') || 'usuario sin rol'}.`}
      />
      <Panel title="Secciones disponibles">
        <ul className="divide-y divide-line">
          {sections.map((section) => (
            <li key={section.to}>
              <Link
                to={section.to}
                className="group flex items-center justify-between gap-4 px-5 py-4 text-ink no-underline transition-colors duration-150 ease-out-quint hover:bg-brand-50 sm:px-6"
              >
                <span>
                  <span className="block font-semibold text-brand-800">
                    {personal && section.staffLabel ? section.staffLabel : section.label}
                  </span>
                  <span className="mt-0.5 block text-sm text-ink-muted">{section.descripcion}</span>
                </span>
                <ChevronRight
                  aria-hidden="true"
                  className="size-5 shrink-0 text-ink-subtle group-hover:text-brand-800"
                  strokeWidth={2}
                />
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </>
  )
}
