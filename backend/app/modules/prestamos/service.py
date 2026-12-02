"""Préstamos a afiliados (Módulo 9).

Reglas (los valores concretos —tasas, plazos, topes— son parámetros de cada línea):
- Tope de afectación: la cuota más alta del plan más las cuotas de los otros préstamos vigentes
  del escribano no pueden superar el porcentaje de su ingreso neto mensual fijado por la línea.
- Garante (regla inquebrantable): matrícula activa y sin préstamos propios en mora, sin ser
  garante de un préstamo con cuotas vencidas impagas y sin deuda de aportes con la Caja.
- Quien carga la solicitud no la resuelve (cuatro ojos). Al otorgar se reevalúa todo con los
  datos del día y se genera el plan de cuotas, inmutable.
- Las cuotas se cobran en orden. TODO(negocio): interés punitorio por pago fuera de término.
- Moneda: cada préstamo está en la moneda de su línea (pesos o dólares); en dólares el ingreso
  neto se declara en dólares. Quien tiene préstamos vigentes o solicitados en otra moneda no
  puede solicitar ni recibir uno nuevo: sin tipo de cambio la afectación no se puede evaluar.
  TODO(negocio): definir tipo de cambio para evaluar la afectación de préstamos en dólares.
- Antigüedad en la matrícula: se exige si la línea la fija y se conoce la fecha de
  juramento; si falta, no bloquea y queda como aviso para quien resuelve.
- Documentación: los certificados que exige la línea tienen que estar cargados (y no anulados)
  para otorgar. TODO(negocio): confirmar con la Caja si alguna línea exige otra documentación.
"""

import uuid
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from decimal import Decimal
from http import HTTPStatus
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import and_, func, or_, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql.elements import ColumnElement

from app.common.audit import AuditEvent, RequestContext, Severity, record_audit
from app.common.dates import today_local
from app.common.money import format_importe, to_money, to_rate
from app.core.errors import ProblemError
from app.modules.ddjj.catalog import EstadoBoleta
from app.modules.ddjj.models import Boleta
from app.modules.iam.catalog import Perm
from app.modules.iam.deps import Principal
from app.modules.iam.models import User
from app.modules.migracion.catalog import EstadoBoletaHistorica
from app.modules.migracion.models import HistoricoBoleta, HistoricoPago
from app.modules.padron.catalog import EstadoMatricula
from app.modules.padron.models import Adscripcion, Escribano, Persona
from app.modules.pagos.catalog import ESTADOS_SPV_EFECTIVOS, EstadoPagoMP
from app.modules.pagos.models import PagoMercadoPago, PagoSupervielle
from app.modules.prestamos import motor
from app.modules.prestamos.catalog import (
    AVISO_TIPO_CAMBIO,
    NOMBRE_DOCUMENTO,
    SIMBOLO_MONEDA,
    EstadoCuota,
    EstadoPrestamo,
    Moneda,
    Sistema,
    TipoDocumento,
)
from app.modules.prestamos.models import CuotaPrestamo, DocumentoPrestamo, Linea, Prestamo
from app.modules.prestamos.schemas import LineaIn, OtorgamientoIn, SolicitudIn

CERO = Decimal("0.00")
# Matrículas que pueden tomar un préstamo. TODO(negocio): confirmar si JUBILADO solo accede a la
# línea de pasivos y si un SUSPENDIDO puede solicitar.
ESTADOS_TOMADOR = frozenset({EstadoMatricula.ACTIVO.value, EstadoMatricula.JUBILADO.value})
VIGENTE = EstadoPrestamo.OTORGADO.value
PENDIENTE = EstadoCuota.PENDIENTE.value
MP_APROBADO = EstadoPagoMP.APPROVED.value
SPV_EFECTIVOS = tuple(e.value for e in ESTADOS_SPV_EFECTIVOS)
ZONA = ZoneInfo("America/Argentina/San_Juan")


def _not_found(what: str) -> ProblemError:
    return ProblemError(HTTPStatus.NOT_FOUND, f"{what} no existe.")


def _conflict(message: str) -> ProblemError:
    return ProblemError(HTTPStatus.CONFLICT, message)


def _invalid(message: str) -> ProblemError:
    return ProblemError(HTTPStatus.UNPROCESSABLE_ENTITY, message)


# --------------------------------------------------------------------------- líneas

LINEA_CAMPOS = (
    "codigo",
    "nombre",
    "descripcion",
    "sistema",
    "plazo_minimo",
    "plazo_maximo",
    "monto_minimo",
    "monto_maximo",
    "tna",
    "afectacion_maxima",
    "requiere_garante",
    "moneda",
    "garantia",
    "requisito_conducta",
    "relacion_capital_hipoteca",
    "requiere_certificado_ingresos",
    "requiere_certificado_bienes",
    "antiguedad_minima_meses",
    "es_ejemplo",
    "is_active",
)
ANTIGUEDAD_NO_VERIFICABLE = "Antigüedad no verificable: falta la fecha de juramento."


def con_moneda(monto: Decimal, moneda: str) -> str:
    """`$ 1.500,00` o `US$ 1.500,00` según la moneda (para mensajes)."""
    return format_importe(monto, SIMBOLO_MONEDA[Moneda(moneda)])


def texto_meses(meses: int) -> str:
    """12 -> "1 año"; 18 -> "18 meses"."""
    if meses % 12 == 0:
        anios = meses // 12
        return f"{anios} año" if anios == 1 else f"{anios} años"
    return f"{meses} mes" if meses == 1 else f"{meses} meses"


def porcentaje(valor: Decimal) -> str:
    """30.0000 -> "30 %"; 35.54 -> "35,54 %" (para mensajes)."""
    texto = f"{valor:.4f}".rstrip("0").rstrip(".")
    return f"{texto.replace('.', ',')} %"


def _json(valor: Any) -> Any:
    if isinstance(valor, Decimal):
        return f"{valor:.4f}" if valor.as_tuple().exponent == -4 else f"{valor:.2f}"
    if isinstance(valor, date | uuid.UUID):
        return str(valor)
    return valor


def _valores(obj: object, campos: tuple[str, ...]) -> dict[str, Any]:
    return {c: _json(getattr(obj, c)) for c in campos}


def valores_linea(obj: Linea) -> dict[str, Any]:
    """Campos de una línea como texto, para la auditoría y para comparar versiones."""
    return _valores(obj, LINEA_CAMPOS)


def columnas_linea(data: LineaIn) -> dict[str, Any]:
    """Valores de columna, con montos y tasas en la escala de la base (30 -> 30.0000).

    Así una línea que se vuelve a guardar igual no registra cambios falsos por la escala.
    """
    valores = data.model_dump()
    valores["sistema"] = data.sistema.value
    valores["moneda"] = data.moneda.value
    for campo in ("monto_minimo", "monto_maximo"):
        valores[campo] = to_money(valores[campo])
    for campo in ("tna", "afectacion_maxima", "relacion_capital_hipoteca"):
        if valores[campo] is not None:
            valores[campo] = to_rate(valores[campo])
    return valores


async def list_lineas(session: AsyncSession, *, solo_activas: bool) -> list[Linea]:
    stmt = select(Linea).order_by(Linea.nombre)
    if solo_activas:
        stmt = stmt.where(Linea.is_active.is_(True))
    return list((await session.scalars(stmt)).all())


async def get_linea(session: AsyncSession, linea_id: uuid.UUID) -> Linea:
    linea = await session.get(Linea, linea_id)
    if linea is None:
        raise _not_found("La línea de crédito")
    return linea


async def guardar_linea(
    session: AsyncSession,
    ctx: RequestContext,
    actor: User,
    data: LineaIn,
    linea_id: uuid.UUID | None = None,
) -> Linea:
    """Alta o edición. Los préstamos ya solicitados conservan sus condiciones (SNAP)."""
    valores = columnas_linea(data)
    if linea_id is None:
        if await session.scalar(select(Linea.id).where(Linea.codigo == data.codigo)):
            raise _conflict("Ya hay una línea con ese código.")
        linea = Linea(id=uuid.uuid4(), **valores, created_by_user_id=actor.id)
        session.add(linea)
        record_audit(
            session,
            ctx,
            AuditEvent.PRESTAMO_LINEA_CREADA,
            severity=Severity.WARNING,
            actor_user_id=actor.id,
            new_value=_valores(linea, LINEA_CAMPOS),
            details={"linea_id": str(linea.id)},
        )
    else:
        existente = await session.get(Linea, linea_id, with_for_update=True)
        if existente is None:
            raise _not_found("La línea de crédito")
        linea = existente
        if data.codigo != linea.codigo:
            raise _conflict("El código de una línea no cambia.")
        if data.moneda.value != linea.moneda and await session.scalar(
            select(Prestamo.id).where(Prestamo.linea_id == linea.id).limit(1)
        ):
            raise _conflict("La línea ya tiene préstamos: su moneda no cambia.")
        antes = _valores(linea, LINEA_CAMPOS)
        for campo, valor in valores.items():
            setattr(linea, campo, valor)
        despues = _valores(linea, LINEA_CAMPOS)
        cambios = [c for c in LINEA_CAMPOS if antes[c] != despues[c]]
        if cambios:
            record_audit(
                session,
                ctx,
                AuditEvent.PRESTAMO_LINEA_ACTUALIZADA,
                severity=Severity.WARNING,
                actor_user_id=actor.id,
                old_value={c: antes[c] for c in cambios},
                new_value={c: despues[c] for c in cambios},
                details={"linea_id": str(linea.id), "codigo": linea.codigo},
            )
    await session.commit()
    await session.refresh(linea)
    return linea


# --------------------------------------------------------------------------- situación


async def escribano_de(session: AsyncSession, user: User) -> Escribano | None:
    return await session.scalar(select(Escribano).where(Escribano.user_id == user.id))


async def buscar_garantes(
    session: AsyncSession, user: User, consulta: str
) -> list[tuple[Escribano, str]]:
    """Hasta 10 escribanos activos que coinciden por apellido, nombre o matrícula, sin el
    propio (nadie es garante de sí mismo)."""
    nombre = func.concat(Persona.apellido, ", ", Persona.nombre)
    stmt = (
        select(Escribano, nombre)
        .join(Persona, Persona.id == Escribano.persona_id)
        .where(Escribano.estado_matricula == EstadoMatricula.ACTIVO.value)
        .order_by(Persona.apellido, Persona.nombre)
        .limit(10)
    )
    # Los comodines del usuario se escapan: «%» o «_» no sirven para recorrer el padrón.
    escapada = consulta.lower().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    texto = f"%{escapada}%"
    condiciones: list[ColumnElement[bool]] = [
        func.lower(Persona.apellido).like(texto, escape="\\"),
        func.lower(Persona.nombre).like(texto, escape="\\"),
    ]
    if consulta.isdigit():
        condiciones.append(Escribano.matricula_numero == int(consulta))
    stmt = stmt.where(or_(*condiciones))
    propio = await escribano_de(session, user)
    if propio is not None:
        stmt = stmt.where(Escribano.id != propio.id)
    return [(e, n) for e, n in (await session.execute(stmt)).all()]


async def get_escribano(session: AsyncSession, escribano_id: uuid.UUID) -> Escribano:
    escribano = await session.get(Escribano, escribano_id)
    if escribano is None:
        raise _not_found("El escribano")
    return escribano


async def compromiso_vigente(
    session: AsyncSession,
    escribano_id: uuid.UUID,
    *,
    moneda: str = Moneda.ARS.value,
    excluir: uuid.UUID | None = None,
) -> Decimal:
    """Suma de la próxima cuota impaga de cada préstamo vigente del escribano en `moneda`.

    Nunca mezcla monedas. TODO(negocio): definir tipo de cambio para evaluar la afectación de
    préstamos en dólares (hoy tener préstamos en otra moneda impide otorgar).
    """
    proxima = (
        select(CuotaPrestamo.prestamo_id, func.min(CuotaPrestamo.numero).label("numero"))
        .where(CuotaPrestamo.estado == PENDIENTE)
        .group_by(CuotaPrestamo.prestamo_id)
        .subquery()
    )
    stmt = (
        select(func.coalesce(func.sum(CuotaPrestamo.cuota), 0))
        .join(
            proxima,
            and_(
                proxima.c.prestamo_id == CuotaPrestamo.prestamo_id,
                proxima.c.numero == CuotaPrestamo.numero,
            ),
        )
        .join(Prestamo, Prestamo.id == CuotaPrestamo.prestamo_id)
        .where(
            Prestamo.escribano_id == escribano_id,
            Prestamo.estado == VIGENTE,
            Prestamo.moneda == moneda,
        )
    )
    if excluir is not None:
        stmt = stmt.where(Prestamo.id != excluir)
    return Decimal(await session.scalar(stmt) or 0).quantize(Decimal("0.01"))


OTRA_MONEDA = (
    "Tiene préstamos vigentes en otra moneda: hasta que la Caja defina el tipo de cambio no se "
    "puede evaluar la afectación."
)
OTRA_MONEDA_SOLICITADA = (
    "Tiene una solicitud pendiente en otra moneda: si se otorga, impedirá otorgar esta hasta que "
    "la Caja defina el tipo de cambio."
)


async def prestamos_en_otra_moneda(
    session: AsyncSession,
    escribano_id: uuid.UUID,
    moneda: str,
    *,
    excluir: uuid.UUID | None = None,
    estados: tuple[str, ...] = (VIGENTE,),
) -> bool:
    """Préstamos en otra moneda en esos estados (por omisión, los otorgados).

    Bloquea sólo lo otorgado: una solicitud pendiente la puede cargar cualquiera con permiso de
    carga y no debe frenar a otra; se informa como aviso y, si se otorga, bloquea a las demás.

    TODO(negocio): definir tipo de cambio para evaluar la afectación de préstamos en dólares.
    Sin él, la afectación de un escribano con préstamos en pesos y en dólares no se puede
    calcular, y mezclar monedas permitiría superar el tope: se bloquea.
    """
    stmt = select(func.count()).where(
        Prestamo.escribano_id == escribano_id,
        Prestamo.estado.in_(estados),
        Prestamo.moneda != moneda,
    )
    if excluir is not None:
        stmt = stmt.where(Prestamo.id != excluir)
    return bool(await session.scalar(stmt))


def antiguedad_suficiente(fecha_matriculacion: date, meses: int, hoy: date) -> bool:
    return motor.sumar_meses(fecha_matriculacion, meses) <= hoy


def _cuotas_vencidas(hoy: date) -> Any:
    return and_(CuotaPrestamo.estado == PENDIENTE, CuotaPrestamo.vencimiento < hoy)


async def en_mora(session: AsyncSession, escribano_id: uuid.UUID, hoy: date) -> bool:
    return bool(
        await session.scalar(
            select(func.count())
            .select_from(CuotaPrestamo)
            .join(Prestamo, Prestamo.id == CuotaPrestamo.prestamo_id)
            .where(Prestamo.escribano_id == escribano_id, _cuotas_vencidas(hoy))
        )
    )


async def garantiza_en_mora(session: AsyncSession, escribano_id: uuid.UUID, hoy: date) -> bool:
    return bool(
        await session.scalar(
            select(func.count())
            .select_from(CuotaPrestamo)
            .join(Prestamo, Prestamo.id == CuotaPrestamo.prestamo_id)
            .where(Prestamo.garante_escribano_id == escribano_id, _cuotas_vencidas(hoy))
        )
    )


async def deuda_aportes(session: AsyncSession, escribano_id: uuid.UUID, hoy: date) -> bool:
    """Deuda vencida en los registros donde el escribano tiene cargo vigente: boletas de la
    Suite pendientes y vencidas, o deuda vencida del sistema anterior (ver
    `registros_con_deuda_historica`)."""
    registros = select(Adscripcion.registro_id).where(
        Adscripcion.escribano_id == escribano_id, Adscripcion.is_current.is_(True)
    )
    actuales = await session.scalar(
        select(func.count()).where(
            Boleta.registro_id.in_(registros),
            Boleta.estado == EstadoBoleta.PENDIENTE.value,
            Boleta.fecha_vencimiento < hoy,
        )
    )
    if actuales:
        return True
    return bool(await registros_con_deuda_historica(session, registros, hoy))


async def registros_con_deuda_historica(
    session: AsyncSession, registros: Any, hoy: date
) -> list[uuid.UUID]:
    """Registros con deuda vencida en el sistema anterior, a la fecha `hoy` (fail-closed).

    Boleta por boleta: cada boleta no anulada con vencimiento anterior a `hoy` debe
    max(importe - sus pagos con fecha hasta `hoy`, 0). Lo pagado de más en una boleta no
    compensa otra, y un pago con fecha posterior a `hoy` no cuenta. Un registro debe si la suma
    de sus boletas es positiva.

    Los créditos a favor (`historico_creditos`) NO reducen esta deuda: siguen en el saldo de la
    cuadratura y en los reportes, pero no habilitan a nadie.
    TODO(negocio): decidir si el saldo a favor del sistema anterior compensa deuda (préstamos,
    garantes, boletas nuevas).
    """
    pagado = (
        select(func.coalesce(func.sum(HistoricoPago.importe), 0))
        .where(HistoricoPago.boleta_id == HistoricoBoleta.id, HistoricoPago.fecha_pago <= hoy)
        .correlate(HistoricoBoleta)
        .scalar_subquery()
    )
    por_boleta = (
        select(
            HistoricoBoleta.registro_id.label("registro_id"),
            func.greatest(HistoricoBoleta.importe - pagado, 0).label("deuda"),
        )
        .where(
            HistoricoBoleta.registro_id.in_(registros),
            HistoricoBoleta.estado != EstadoBoletaHistorica.ANULADA.value,
            HistoricoBoleta.fecha_vencimiento < hoy,
        )
        .subquery()
    )
    return list(
        await session.scalars(
            select(por_boleta.c.registro_id)
            .group_by(por_boleta.c.registro_id)
            .having(func.sum(por_boleta.c.deuda) > 0)
            .order_by(por_boleta.c.registro_id)
        )
    )


async def inhabilidades_garante(session: AsyncSession, garante: Escribano, hoy: date) -> list[str]:
    motivos = []
    if garante.estado_matricula != EstadoMatricula.ACTIVO.value:
        motivos.append("El garante no tiene la matrícula activa.")
    if await en_mora(session, garante.id, hoy):
        motivos.append("El garante tiene préstamos propios con cuotas vencidas impagas.")
    if await garantiza_en_mora(session, garante.id, hoy):
        motivos.append("El garante ya garantiza un préstamo con cuotas vencidas impagas.")
    if await deuda_aportes(session, garante.id, hoy):
        motivos.append("El garante registra deuda de aportes previsionales con la Caja.")
    return motivos


# --------------------------------------------------------------------------- evaluación


@dataclass
class Evaluacion:
    moneda: Moneda
    sistema: Sistema
    tna: Decimal
    tasa_es_ejemplo: bool
    capital: Decimal
    cuotas: int
    plan: list[motor.Cuota]
    cuota_maxima: Decimal
    otras_cuotas: Decimal
    afectacion: Decimal | None
    afectacion_maxima: Decimal
    requiere_garante: bool
    # Ingreso neto mensual con el que la cuota (y las de otros préstamos) llega justo al tope.
    ingreso_minimo: Decimal = CERO
    impedimentos: list[str] = field(default_factory=list)
    # No impiden otorgar, pero quien resuelve los tiene que revisar.
    avisos: list[str] = field(default_factory=list)
    # Subconjunto de `impedimentos` que describe la situación del garante (un tercero).
    impedimentos_garante: list[str] = field(default_factory=list)

    def impedimentos_propios(self) -> list[str]:
        """Lo que puede ver el titular: sus propios impedimentos. La habilidad del garante (un
        tercero) no se le muestra ni siquiera como aviso genérico: la controla el personal."""
        return [i for i in self.impedimentos if i not in self.impedimentos_garante]


async def evaluar(
    session: AsyncSession,
    linea: Linea,
    *,
    capital: Decimal,
    cuotas: int,
    hoy: date,
    escribano: Escribano | None,
    ingreso_neto: Decimal | None,
    garante_id: uuid.UUID | None,
    excluir: uuid.UUID | None = None,
    condiciones: tuple[Sistema, Decimal, bool] | None = None,
    sistema_elegido: Sistema | None = None,
) -> Evaluacion:
    """Plan y reglas de otorgamiento. `condiciones` fija sistema y tasa ya pactados (SNAP).
    `sistema_elegido`: francés o alemán a elección del escribano; si no, el de la línea."""
    sistema, tna, ejemplo = condiciones or (
        sistema_elegido or Sistema(linea.sistema),
        linea.tna,
        linea.es_ejemplo,
    )
    # La moneda de una línea no cambia si ya tiene préstamos: es también la del préstamo.
    moneda = Moneda(linea.moneda)
    impedimentos: list[str] = []
    avisos: list[str] = [AVISO_TIPO_CAMBIO] if moneda is Moneda.USD else []
    del_garante: list[str] = []
    if not linea.is_active and condiciones is None:
        impedimentos.append("La línea de crédito no está habilitada.")
    if not linea.monto_minimo <= capital <= linea.monto_maximo:
        impedimentos.append(
            f"El monto tiene que estar entre {con_moneda(linea.monto_minimo, moneda)} y "
            f"{con_moneda(linea.monto_maximo, moneda)}."
        )
    if not linea.plazo_minimo <= cuotas <= linea.plazo_maximo:
        impedimentos.append(
            f"El plazo tiene que estar entre {linea.plazo_minimo} y {linea.plazo_maximo} cuotas."
        )
    try:
        plan = motor.plan(sistema, capital, tna, cuotas, motor.sumar_meses(hoy, 1))
    except motor.MotorPrestamoError as exc:
        raise _invalid(str(exc)) from exc
    cuota_maxima = motor.cuota_maxima(plan)
    otras = CERO
    afectacion: Decimal | None = None
    if escribano is not None:
        if escribano.estado_matricula not in ESTADOS_TOMADOR:
            impedimentos.append("La matrícula del solicitante no le permite tomar préstamos.")
        if await en_mora(session, escribano.id, hoy):
            impedimentos.append("El solicitante tiene cuotas de préstamos vencidas impagas.")
        if linea.antiguedad_minima_meses:
            # La fecha de juramento puede faltar (padrón incompleto): no se presume.
            matriculacion: date | None = escribano.fecha_matriculacion
            if matriculacion is None:
                avisos.append(ANTIGUEDAD_NO_VERIFICABLE)
            elif not antiguedad_suficiente(matriculacion, linea.antiguedad_minima_meses, hoy):
                impedimentos.append(
                    f"La línea exige {texto_meses(linea.antiguedad_minima_meses)} de antigüedad "
                    f"en la matrícula (juramento: {matriculacion:%d/%m/%Y})."
                )
        otras = await compromiso_vigente(
            session, escribano.id, moneda=moneda.value, excluir=excluir
        )
        # Bloqueante (no aviso): sin tipo de cambio, mezclar monedas evadiría el tope.
        if await prestamos_en_otra_moneda(session, escribano.id, moneda.value, excluir=excluir):
            impedimentos.append(OTRA_MONEDA)
        elif await prestamos_en_otra_moneda(
            session,
            escribano.id,
            moneda.value,
            excluir=excluir,
            estados=(EstadoPrestamo.SOLICITADO.value,),
        ):
            avisos.append(OTRA_MONEDA_SOLICITADA)
    if ingreso_neto is not None:
        afectacion = motor.afectacion(cuota_maxima + otras, ingreso_neto)
        if afectacion > linea.afectacion_maxima:
            minimo = motor.ingreso_minimo(cuota_maxima + otras, linea.afectacion_maxima)
            impedimentos.append(
                "Los ingresos no son suficientes según los requisitos de la línea: la cuota "
                f"compromete el {porcentaje(afectacion)} del ingreso neto (con otros préstamos) "
                f"y el tope es {porcentaje(linea.afectacion_maxima)}. El ingreso neto mínimo es "
                f"{con_moneda(minimo, moneda.value)}."
            )
    if garante_id is not None:
        if escribano is not None and garante_id == escribano.id:
            impedimentos.append("El solicitante no puede ser su propio garante.")
        else:
            del_garante = await inhabilidades_garante(
                session, await get_escribano(session, garante_id), hoy
            )
            impedimentos += del_garante
    elif linea.requiere_garante:
        impedimentos.append("La línea exige un garante solidario matriculado.")
    return Evaluacion(
        moneda=moneda,
        sistema=sistema,
        tna=tna,
        tasa_es_ejemplo=ejemplo,
        capital=capital,
        cuotas=cuotas,
        plan=plan,
        cuota_maxima=cuota_maxima,
        otras_cuotas=otras,
        afectacion=afectacion,
        afectacion_maxima=linea.afectacion_maxima,
        requiere_garante=linea.requiere_garante,
        ingreso_minimo=motor.ingreso_minimo(cuota_maxima + otras, linea.afectacion_maxima),
        impedimentos=impedimentos,
        avisos=avisos,
        impedimentos_garante=del_garante,
    )


def _rechazar_si_hay(impedimentos: list[str], *, status: HTTPStatus) -> None:
    if impedimentos:
        raise ProblemError(
            status,
            " ".join(impedimentos),
            type_="urn:suite-notarial:prestamos:impedimentos",
            extra={"impedimentos": impedimentos},
        )


# --------------------------------------------------------------------------- solicitudes


def ve_todo(principal: Principal) -> bool:
    return Perm.PRESTAMOS_READ_ALL.value in principal.permissions


async def crear_solicitud(
    session: AsyncSession,
    ctx: RequestContext,
    actor: User,
    data: SolicitudIn,
    *,
    por_el_titular: bool = False,
) -> Prestamo:
    """`por_el_titular`: la carga el propio escribano. La habilidad del garante (situación de un
    tercero) no se evalúa ante él: ni el motivo ni un rechazo distinto que sirva para sondear a
    otros escribanos. La solicitud queda SOLICITADA y la controla el personal al otorgar, que
    vuelve a evaluarla completa."""
    linea = await get_linea(session, data.linea_id)
    # El router completa el escribano (el propio, si solicita un escribano).
    assert data.escribano_id is not None  # noqa: S101
    escribano = await get_escribano(session, data.escribano_id)
    ev = await evaluar(
        session,
        linea,
        capital=data.capital,
        cuotas=data.cuotas,
        hoy=today_local(),
        escribano=escribano,
        ingreso_neto=data.ingreso_neto,
        garante_id=data.garante_escribano_id,
        sistema_elegido=data.sistema,
    )
    _rechazar_si_hay(
        ev.impedimentos_propios() if por_el_titular else ev.impedimentos,
        status=HTTPStatus.UNPROCESSABLE_ENTITY,
    )
    assert ev.afectacion is not None  # noqa: S101 - hay ingreso neto
    prestamo = Prestamo(
        id=uuid.uuid4(),
        escribano_id=escribano.id,
        linea_id=linea.id,
        garante_escribano_id=data.garante_escribano_id,
        estado=EstadoPrestamo.SOLICITADO.value,
        moneda=ev.moneda.value,
        sistema=ev.sistema.value,
        tna=ev.tna,
        capital=ev.capital,
        cuotas=ev.cuotas,
        tasa_es_ejemplo=ev.tasa_es_ejemplo,
        ingreso_neto=data.ingreso_neto,
        otras_cuotas=ev.otras_cuotas,
        cuota_maxima=ev.cuota_maxima,
        afectacion=ev.afectacion,
        afectacion_maxima=ev.afectacion_maxima,
        observaciones=data.observaciones,
        creado_por_user_id=actor.id,
    )
    session.add(prestamo)
    record_audit(
        session,
        ctx,
        AuditEvent.PRESTAMO_SOLICITADO,
        actor_user_id=actor.id,
        new_value={
            "linea": linea.codigo,
            "moneda": ev.moneda.value,
            "capital": f"{ev.capital:.2f}",
            "cuotas": ev.cuotas,
            "tna": f"{ev.tna:.4f}",
            "afectacion": f"{ev.afectacion:.2f}",
            "garante": str(data.garante_escribano_id) if data.garante_escribano_id else None,
        },
        details={"prestamo_id": str(prestamo.id), "escribano_id": str(escribano.id)},
    )
    await session.commit()
    await session.refresh(prestamo)
    return prestamo


async def get_prestamo(
    session: AsyncSession, principal: Principal, prestamo_id: uuid.UUID, *, lock: bool = False
) -> Prestamo:
    prestamo = await session.get(Prestamo, prestamo_id, with_for_update=lock)
    if prestamo is None:
        raise _not_found("El préstamo")
    if not ve_todo(principal):
        propio = await escribano_de(session, principal.user)
        if propio is None or propio.id not in (
            prestamo.escribano_id,
            prestamo.garante_escribano_id,
        ):
            raise _not_found("El préstamo")
    return prestamo


async def list_prestamos(
    session: AsyncSession,
    principal: Principal,
    estado: EstadoPrestamo | None,
    escribano_id: uuid.UUID | None,
) -> list[Prestamo]:
    stmt = select(Prestamo)
    if not ve_todo(principal):
        propio = await escribano_de(session, principal.user)
        if propio is None:
            return []
        stmt = stmt.where(
            or_(Prestamo.escribano_id == propio.id, Prestamo.garante_escribano_id == propio.id)
        )
    elif escribano_id is not None:
        stmt = stmt.where(Prestamo.escribano_id == escribano_id)
    if estado is not None:
        stmt = stmt.where(Prestamo.estado == estado.value)
    return list((await session.scalars(stmt.order_by(Prestamo.numero.desc()))).all())


async def plan_guardado(session: AsyncSession, prestamo_id: uuid.UUID) -> list[CuotaPrestamo]:
    result = await session.scalars(
        select(CuotaPrestamo)
        .where(CuotaPrestamo.prestamo_id == prestamo_id)
        .order_by(CuotaPrestamo.numero)
    )
    return list(result.all())


def documentacion_requerida(linea: Linea) -> list[TipoDocumento]:
    """Documentos que la línea exige para otorgar."""
    requeridos = []
    if linea.requiere_certificado_ingresos:
        requeridos.append(TipoDocumento.CERTIFICADO_INGRESOS)
    if linea.requiere_certificado_bienes:
        requeridos.append(TipoDocumento.CERTIFICADO_BIENES)
    return requeridos


async def tipos_cargados(session: AsyncSession, prestamo_id: uuid.UUID) -> set[TipoDocumento]:
    """Tipos con al menos un documento vigente (no anulado)."""
    result = await session.scalars(
        select(DocumentoPrestamo.tipo)
        .where(
            DocumentoPrestamo.prestamo_id == prestamo_id,
            DocumentoPrestamo.anulado_en.is_(None),
        )
        .distinct()
    )
    return {TipoDocumento(t) for t in result.all()}


async def documentacion_faltante(session: AsyncSession, prestamo: Prestamo) -> list[str]:
    linea = await get_linea(session, prestamo.linea_id)
    cargados = await tipos_cargados(session, prestamo.id)
    return [
        f"Falta cargar el {NOMBRE_DOCUMENTO[t].lower()}."
        for t in documentacion_requerida(linea)
        if t not in cargados
    ]


async def reevaluar(session: AsyncSession, prestamo: Prestamo, hoy: date) -> Evaluacion:
    """La solicitud con los datos de hoy, manteniendo las condiciones pactadas.

    Además de las reglas de `evaluar`, exige la documentación que pide la línea.
    """
    linea = await get_linea(session, prestamo.linea_id)
    ev = await evaluar(
        session,
        linea,
        capital=prestamo.capital,
        cuotas=prestamo.cuotas,
        hoy=hoy,
        escribano=await get_escribano(session, prestamo.escribano_id),
        ingreso_neto=prestamo.ingreso_neto,
        garante_id=prestamo.garante_escribano_id,
        excluir=prestamo.id,
        condiciones=(Sistema(prestamo.sistema), prestamo.tna, prestamo.tasa_es_ejemplo),
    )
    ev.impedimentos += await documentacion_faltante(session, prestamo)
    return ev


async def _cuatro_ojos(session: AsyncSession, prestamo: Prestamo, actor: User) -> None:
    """Resuelve otra persona, que además no es el titular ni el garante del préstamo."""
    if prestamo.creado_por_user_id == actor.id:
        raise ProblemError(
            HTTPStatus.FORBIDDEN,
            "Quien cargó la solicitud no puede resolverla: la resuelve otra persona.",
            type_="urn:suite-notarial:prestamos:cuatro-ojos",
        )
    propio = await escribano_de(session, actor)
    if propio is not None and propio.id in (prestamo.escribano_id, prestamo.garante_escribano_id):
        raise ProblemError(
            HTTPStatus.FORBIDDEN,
            "No podés resolver un préstamo en el que sos titular o garante.",
            type_="urn:suite-notarial:prestamos:cuatro-ojos",
        )


async def _bloquear_escribano(session: AsyncSession, escribano_id: uuid.UUID) -> None:
    """Serializa los otorgamientos de un mismo escribano hasta el fin de la transacción.

    Sin esto, dos préstamos otorgados a la vez podrían pasar cada uno el tope de afectación
    sin ver al otro.
    """
    await session.execute(
        select(func.pg_advisory_xact_lock(func.hashtext(f"prestamos:{escribano_id}")))
    )


async def otorgar(
    session: AsyncSession,
    ctx: RequestContext,
    principal: Principal,
    prestamo_id: uuid.UUID,
    data: OtorgamientoIn,
) -> Prestamo:
    """Registra la aprobación de la Junta de Administración (acta y fecha) y genera el plan."""
    prestamo = await get_prestamo(session, principal, prestamo_id, lock=True)
    if prestamo.estado != EstadoPrestamo.SOLICITADO.value:
        raise _conflict("La solicitud ya fue resuelta.")
    await _cuatro_ojos(session, prestamo, principal.user)
    await _bloquear_escribano(session, prestamo.escribano_id)
    hoy = today_local()
    ev = await reevaluar(session, prestamo, hoy)
    _rechazar_si_hay(ev.impedimentos, status=HTTPStatus.CONFLICT)
    assert ev.afectacion is not None  # noqa: S101 - la solicitud tiene ingreso neto
    for c in ev.plan:
        session.add(
            CuotaPrestamo(
                prestamo_id=prestamo.id,
                numero=c.numero,
                vencimiento=c.vencimiento,
                saldo_inicial=c.saldo_inicial,
                amortizacion=c.amortizacion,
                interes=c.interes,
                cuota=c.cuota,
                saldo_final=c.saldo_final,
                estado=PENDIENTE,
            )
        )
    await session.flush()
    prestamo.otras_cuotas = ev.otras_cuotas
    prestamo.cuota_maxima = ev.cuota_maxima
    prestamo.afectacion = ev.afectacion
    if data.fecha_junta > hoy:
        raise ProblemError(
            HTTPStatus.UNPROCESSABLE_ENTITY, "La fecha de la Junta no puede ser futura."
        )
    prestamo.estado = VIGENTE
    prestamo.fecha_otorgamiento = hoy
    prestamo.acta_junta = data.acta_junta
    prestamo.fecha_junta = data.fecha_junta
    prestamo.resuelto_por_user_id = principal.user.id
    prestamo.resuelto_en = datetime.now(UTC)
    record_audit(
        session,
        ctx,
        AuditEvent.PRESTAMO_OTORGADO,
        severity=Severity.WARNING,
        actor_user_id=principal.user.id,
        old_value={"estado": EstadoPrestamo.SOLICITADO.value},
        new_value={
            "estado": VIGENTE,
            "moneda": prestamo.moneda,
            "capital": f"{prestamo.capital:.2f}",
            "cuotas": prestamo.cuotas,
            "tna": f"{prestamo.tna:.4f}",
            "primer_vencimiento": ev.plan[0].vencimiento.isoformat(),
            "total_intereses": f"{sum((c.interes for c in ev.plan), CERO):.2f}",
            "acta_junta": data.acta_junta,
            "fecha_junta": data.fecha_junta.isoformat(),
        },
        details={"prestamo_id": str(prestamo.id), "numero": prestamo.numero},
    )
    await session.commit()
    await session.refresh(prestamo)
    return prestamo


async def rechazar(
    session: AsyncSession,
    ctx: RequestContext,
    principal: Principal,
    prestamo_id: uuid.UUID,
    motivo: str,
) -> Prestamo:
    prestamo = await get_prestamo(session, principal, prestamo_id, lock=True)
    if prestamo.estado != EstadoPrestamo.SOLICITADO.value:
        raise _conflict("La solicitud ya fue resuelta.")
    await _cuatro_ojos(session, prestamo, principal.user)
    prestamo.estado = EstadoPrestamo.RECHAZADO.value
    prestamo.motivo_rechazo = motivo
    prestamo.resuelto_por_user_id = principal.user.id
    prestamo.resuelto_en = datetime.now(UTC)
    record_audit(
        session,
        ctx,
        AuditEvent.PRESTAMO_RECHAZADO,
        actor_user_id=principal.user.id,
        old_value={"estado": EstadoPrestamo.SOLICITADO.value},
        new_value={"estado": EstadoPrestamo.RECHAZADO.value},
        details={"prestamo_id": str(prestamo.id), "numero": prestamo.numero, "motivo": motivo},
    )
    await session.commit()
    await session.refresh(prestamo)
    return prestamo


def _proxima(cuotas: list[CuotaPrestamo], numero: int) -> tuple[CuotaPrestamo, int]:
    """La cuota `numero` si es la próxima a cobrar (en orden) y cuántas quedan pendientes."""
    pendientes = [c for c in cuotas if c.estado == PENDIENTE]
    if not pendientes or pendientes[0].numero != numero:
        raise _conflict(
            f"Las cuotas se cobran en orden: la próxima es la N° {pendientes[0].numero}."
            if pendientes
            else "El préstamo no tiene cuotas pendientes."
        )
    return pendientes[0], len(pendientes)


async def cobro_mp_a_confirmar(
    session: AsyncSession, cuota_id: uuid.UUID
) -> PagoMercadoPago | None:
    """Pago con Mercado Pago aprobado de la cuota que Tesorería todavía no confirmó."""
    return await session.scalar(
        select(PagoMercadoPago)
        .where(
            PagoMercadoPago.cuota_id == cuota_id,
            PagoMercadoPago.estado == MP_APROBADO,
            PagoMercadoPago.confirmado_en.is_(None),
        )
        .order_by(PagoMercadoPago.created_at)
        .limit(1)
    )


async def cobro_spv_a_confirmar(
    session: AsyncSession, cuota_id: uuid.UUID
) -> PagoSupervielle | None:
    """Pago con el botón Supervielle hecho (aprobado o acreditado) de la cuota que Tesorería
    todavía no confirmó."""
    return await session.scalar(
        select(PagoSupervielle)
        .where(
            PagoSupervielle.cuota_id == cuota_id,
            PagoSupervielle.estado.in_(SPV_EFECTIVOS),
            PagoSupervielle.confirmado_en.is_(None),
        )
        .order_by(PagoSupervielle.created_at)
        .limit(1)
    )


async def cobro_a_confirmar(session: AsyncSession, cuota_id: uuid.UUID) -> str | None:
    """Medio con que la cuota ya está pagada y espera la confirmación de Tesorería, si lo hay."""
    if await cobro_mp_a_confirmar(session, cuota_id) is not None:
        return "Mercado Pago"
    if await cobro_spv_a_confirmar(session, cuota_id) is not None:
        return "el botón Supervielle"
    return None


async def _marcar_pagada(
    session: AsyncSession,
    ctx: RequestContext,
    actor: User,
    prestamo: Prestamo,
    cuota: CuotaPrestamo,
    *,
    quedan: int,
    fecha_pago: date,
    importe: Decimal,
    detalles: dict[str, Any],
) -> None:
    """Cuota pagada (y el préstamo cancelado si era la última), con su auditoría."""
    cuota.estado = EstadoCuota.PAGADA.value
    cuota.fecha_pago = fecha_pago
    cuota.importe_pagado = importe
    cuota.registrado_por_user_id = actor.id
    atraso = max(0, (fecha_pago - cuota.vencimiento).days)
    record_audit(
        session,
        ctx,
        AuditEvent.PRESTAMO_CUOTA_PAGADA,
        severity=Severity.WARNING if atraso else Severity.INFO,
        actor_user_id=actor.id,
        new_value={
            "cuota": cuota.numero,
            "importe": f"{importe:.2f}",
            "moneda": prestamo.moneda,
            "fecha_pago": str(fecha_pago),
        },
        details={"prestamo_id": str(prestamo.id), "dias_atraso": atraso, **detalles},
    )
    if quedan == 1:
        await session.flush()
        prestamo.estado = EstadoPrestamo.CANCELADO.value
        record_audit(
            session,
            ctx,
            AuditEvent.PRESTAMO_CANCELADO,
            actor_user_id=actor.id,
            old_value={"estado": VIGENTE},
            new_value={"estado": EstadoPrestamo.CANCELADO.value},
            details={"prestamo_id": str(prestamo.id), "numero": prestamo.numero},
        )


async def registrar_pago(
    session: AsyncSession,
    ctx: RequestContext,
    principal: Principal,
    prestamo_id: uuid.UUID,
    numero: int,
    fecha_pago: date,
    importe: Decimal,
) -> Prestamo:
    """Cobro de una cuota (en orden). Con la última, el préstamo queda cancelado."""
    prestamo = await get_prestamo(session, principal, prestamo_id, lock=True)
    if prestamo.estado != VIGENTE:
        raise _conflict("El préstamo no está vigente.")
    cuota, quedan = _proxima(await plan_guardado(session, prestamo.id), numero)
    if (medio := await cobro_a_confirmar(session, cuota.id)) is not None:
        # Registrarla a mano la cobraría dos veces.
        raise _conflict(
            f"La cuota N° {cuota.numero} ya se pagó con {medio}: confirmá ese cobro en lugar "
            "de registrar otro pago."
        )
    assert prestamo.fecha_otorgamiento is not None  # noqa: S101 - vigente
    if fecha_pago > today_local() or fecha_pago < prestamo.fecha_otorgamiento:
        raise _invalid("La fecha de pago tiene que estar entre el otorgamiento y hoy.")
    # TODO(negocio): interés punitorio si se paga después del vencimiento; por ahora se cobra
    # exactamente la cuota del plan y el atraso queda registrado en la auditoría.
    if importe != cuota.cuota:
        raise _invalid(
            f"El importe tiene que ser el de la cuota: {con_moneda(cuota.cuota, prestamo.moneda)}."
        )
    await _marcar_pagada(
        session,
        ctx,
        principal.user,
        prestamo,
        cuota,
        quedan=quedan,
        fecha_pago=fecha_pago,
        importe=importe,
        detalles={"origen": "TESORERIA"},
    )
    await session.commit()
    await session.refresh(prestamo)
    return prestamo


async def confirmar_cobro_mp(
    session: AsyncSession,
    ctx: RequestContext,
    principal: Principal,
    prestamo_id: uuid.UUID,
    pago_mp_id: uuid.UUID,
) -> Prestamo:
    """Tesorería confirma un pago con Mercado Pago aprobado: recién ahí la cuota queda pagada
    (regla PAGO), con la fecha y el importe que informó Mercado Pago."""
    prestamo = await get_prestamo(session, principal, prestamo_id, lock=True)
    pago = await session.get(PagoMercadoPago, pago_mp_id, with_for_update=True)
    cuotas = await plan_guardado(session, prestamo.id)
    cuota = next((c for c in cuotas if pago is not None and c.id == pago.cuota_id), None)
    if pago is None or cuota is None:
        raise _not_found("El pago con Mercado Pago")
    if pago.confirmado_en is not None:
        raise _conflict("Este cobro ya está confirmado.")
    if pago.estado != MP_APROBADO:
        raise _conflict("Mercado Pago no aprobó este pago: no hay nada que confirmar.")
    if prestamo.estado != VIGENTE:
        raise _conflict("El préstamo no está vigente.")
    if cuota.estado != PENDIENTE:
        # TODO(negocio): procedimiento para devolver un pago de una cuota que ya estaba pagada.
        raise _conflict(
            f"La cuota N° {cuota.numero} ya está pagada: este pago con Mercado Pago no se puede "
            "aplicar y hay que devolverlo."
        )
    cuota, quedan = _proxima(cuotas, cuota.numero)
    if pago.moneda != Moneda.ARS.value or pago.importe_pagado != cuota.cuota:
        # TODO(negocio): procedimiento ante un pago con un importe distinto al de la cuota.
        simbolo = "$" if pago.moneda == Moneda.ARS.value else (pago.moneda or "?")
        raise _conflict(
            f"Mercado Pago informó {format_importe(pago.importe_pagado or CERO, simbolo)} y la "
            f"cuota es de {con_moneda(cuota.cuota, prestamo.moneda)}: no se puede confirmar."
        )
    assert pago.aprobado_en is not None  # noqa: S101 - aprobado
    fecha_pago = min(pago.aprobado_en.astimezone(ZONA).date(), today_local())
    pago.confirmado_por_user_id = principal.user.id
    pago.confirmado_en = datetime.now(UTC)
    await _marcar_pagada(
        session,
        ctx,
        principal.user,
        prestamo,
        cuota,
        quedan=quedan,
        fecha_pago=fecha_pago,
        importe=cuota.cuota,
        detalles={
            "origen": "MERCADO_PAGO",
            "pago_mp_id": str(pago.id),
            "mp_payment_id": pago.mp_payment_id,
        },
    )
    await session.commit()
    await session.refresh(prestamo)
    return prestamo


async def confirmar_cobro_spv(
    session: AsyncSession,
    ctx: RequestContext,
    principal: Principal,
    prestamo_id: uuid.UUID,
    pago_spv_id: uuid.UUID,
) -> Prestamo:
    """Tesorería confirma un pago con el botón Supervielle hecho: recién ahí la cuota queda
    pagada (regla PAGO), con la fecha y el importe que informó el banco. Antes de llamar a esta
    función se vuelve a consultar el pago al banco (`supervielle_service.confirmar_cuota`)."""
    prestamo = await get_prestamo(session, principal, prestamo_id, lock=True)
    pago = await session.get(PagoSupervielle, pago_spv_id, with_for_update=True)
    cuotas = await plan_guardado(session, prestamo.id)
    cuota = next((c for c in cuotas if pago is not None and c.id == pago.cuota_id), None)
    if pago is None or cuota is None:
        raise _not_found("El pago con el botón Supervielle")
    if pago.confirmado_en is not None:
        raise _conflict("Este cobro ya está confirmado.")
    if pago.estado not in SPV_EFECTIVOS:
        raise _conflict("El banco no informó este pago como hecho: no hay nada que confirmar.")
    if prestamo.estado != VIGENTE:
        raise _conflict("El préstamo no está vigente.")
    if cuota.estado != PENDIENTE:
        # TODO(negocio): procedimiento para devolver un pago de una cuota que ya estaba pagada.
        raise _conflict(
            f"La cuota N° {cuota.numero} ya está pagada: este pago con el botón Supervielle no se "
            "puede aplicar y hay que devolverlo."
        )
    cuota, quedan = _proxima(cuotas, cuota.numero)
    # El botón cobra solo en pesos (la deuda se publica en pesos).
    if prestamo.moneda != Moneda.ARS.value or pago.importe_pagado != cuota.cuota:
        # TODO(negocio): procedimiento ante un pago con un importe distinto al de la cuota.
        raise _conflict(
            f"El banco informó {format_importe(pago.importe_pagado or CERO, '$')} y la cuota es "
            f"de {con_moneda(cuota.cuota, prestamo.moneda)}: no se puede confirmar."
        )
    hoy = today_local()
    fecha_pago = min(pago.pagado_en.astimezone(ZONA).date(), hoy) if pago.pagado_en else hoy
    pago.confirmado_por_user_id = principal.user.id
    pago.confirmado_en = datetime.now(UTC)
    await _marcar_pagada(
        session,
        ctx,
        principal.user,
        prestamo,
        cuota,
        quedan=quedan,
        fecha_pago=fecha_pago,
        importe=cuota.cuota,
        detalles={
            "origen": "SUPERVIELLE",
            "pago_spv_id": str(pago.id),
            "spv_pago_id": pago.spv_pago_id,
        },
    )
    await session.commit()
    await session.refresh(prestamo)
    return prestamo


# --------------------------------------------------------------------------- saldo conjunto


@dataclass(frozen=True)
class SaldoMoneda:
    """Situación de los préstamos vigentes de una moneda (nunca se suman monedas distintas)."""

    moneda: Moneda
    prestamos_vigentes: int
    saldo_capital: Decimal
    cuotas_pendientes: int
    # Capital más intereses de las cuotas que faltan pagar.
    total_pendiente: Decimal
    cuotas_vencidas: int
    importe_vencido: Decimal
    proximo_vencimiento: date | None
    importe_proximo_vencimiento: Decimal


async def saldo_conjunto(
    session: AsyncSession, escribano_id: uuid.UUID | None, hoy: date
) -> list[SaldoMoneda]:
    """Saldo del conjunto de préstamos vigentes de un escribano (o de toda la cartera).

    Solo como titular: lo que garantiza no es deuda propia mientras el titular pague.
    """
    stmt = (
        select(Prestamo.moneda, CuotaPrestamo)
        .join(Prestamo, Prestamo.id == CuotaPrestamo.prestamo_id)
        .where(Prestamo.estado == VIGENTE, CuotaPrestamo.estado == PENDIENTE)
        .order_by(Prestamo.moneda, CuotaPrestamo.vencimiento, CuotaPrestamo.numero)
    )
    if escribano_id is not None:
        stmt = stmt.where(Prestamo.escribano_id == escribano_id)
    por_moneda: dict[str, list[CuotaPrestamo]] = {}
    for moneda, cuota in await session.execute(stmt):
        por_moneda.setdefault(moneda, []).append(cuota)
    saldos = []
    for moneda, cuotas in por_moneda.items():
        # La primera cuota pendiente de cada préstamo (vienen ordenadas) tiene su saldo.
        primeras: dict[uuid.UUID, CuotaPrestamo] = {}
        for c in sorted(cuotas, key=lambda c: c.numero):
            primeras.setdefault(c.prestamo_id, c)
        vencidas = [c for c in cuotas if c.vencimiento < hoy]
        futuras = [c for c in cuotas if c.vencimiento >= hoy]
        proximo = futuras[0].vencimiento if futuras else None
        saldos.append(
            SaldoMoneda(
                moneda=Moneda(moneda),
                prestamos_vigentes=len(primeras),
                saldo_capital=sum((c.saldo_inicial for c in primeras.values()), CERO),
                cuotas_pendientes=len(cuotas),
                total_pendiente=sum((c.cuota for c in cuotas), CERO),
                cuotas_vencidas=len(vencidas),
                importe_vencido=sum((c.cuota for c in vencidas), CERO),
                proximo_vencimiento=proximo,
                importe_proximo_vencimiento=sum(
                    (c.cuota for c in futuras if c.vencimiento == proximo), CERO
                ),
            )
        )
    return saldos
