"""Endpoints de DDJJ y boletas: /api/v1/ddjj y la verificación pública de boletas."""

import uuid
from datetime import date
from decimal import Decimal
from typing import Annotated

from fastapi import APIRouter, Depends, Path, Query, Response

from app.common.dates import today_local
from app.common.deps import SessionDep, SettingsDep
from app.common.pagination import Page, PageParamsDep
from app.modules.ddjj import anteriores, pdf, planilla, protocolo, service, vademecum
from app.modules.ddjj.catalog import (
    CategoriaActo,
    EstadoBoleta,
    EstadoDDJJ,
    ModalidadBoleta,
    MotivoExencion,
    TipoProtocolo,
)
from app.modules.ddjj.models import Acto, Boleta, DeclaracionJurada, VademecumActo, Vencimiento
from app.modules.ddjj.schemas import (
    ActoIn,
    ActoOut,
    AjusteBoletaOut,
    AporteActoOut,
    BajaActo,
    BoletaOut,
    ComprobanteResumen,
    ControlOut,
    DDJJAnteriorDetalleOut,
    DDJJAnteriorOut,
    DeclaracionDetalle,
    DeclaracionIn,
    DeclaracionOut,
    EmitirBoletaIn,
    EscribanoBoletaOut,
    EscribanoResumen,
    HuecoOut,
    LiquidacionBoletaOut,
    LiquidacionOut,
    LiquidacionPlanillaOut,
    Periodo,
    PlanillaOut,
    PresentarIn,
    ProtocoloPlanillaOut,
    RegistroOperable,
    RegistroResumen,
    RenglonPlanillaOut,
    TotalesPlanillaOut,
    TramoMoraOut,
    TramoOut,
    VademecumAprobacionIn,
    VademecumIn,
    VademecumOut,
    VademecumRechazoIn,
    VencimientoIn,
    VencimientoOut,
    VerificacionActoIn,
    VerificacionActoOut,
    VerificacionOut,
)
from app.modules.iam.catalog import Perm
from app.modules.iam.deps import (
    Principal,
    RequestContextDep,
    require_any_permission,
    require_permissions,
)
from app.modules.padron.catalog import Cargo
from app.modules.padron.models import Escribano, RegistroNotarial
from app.modules.pagos import ajustes as pagos_ajustes
from app.modules.pagos import service as pagos_service
from app.modules.pagos.catalog import (
    ConceptoAjuste,
    EstadoAjuste,
    EstadoComprobante,
    OrigenComprobante,
    TipoAjuste,
)
from app.modules.pagos.models import Comprobante
from app.modules.parametros import service as parametros
from app.modules.parametros.catalog import EstadoVigencia, PeriodoTasa

router = APIRouter(prefix="/ddjj", tags=["ddjj"])
public_router = APIRouter(prefix="/boletas", tags=["boletas"])

CanRead = Annotated[
    Principal,
    Depends(require_any_permission(Perm.DDJJ_READ_OWN, Perm.DDJJ_READ_ALL, Perm.DDJJ_APPROVE)),
]
CanOperate = Annotated[
    # Solo el escribano opera su DDJJ; el personal de la Caja consulta (Caja, 24/11/2026).
    Principal, Depends(require_any_permission(Perm.DDJJ_CREATE_OWN))
]
# Reemitir una boleta (otra fecha de pago) no toca la DDJJ: cada escribano la suya, y la Caja
# por quien no tiene cuenta de autogestión.
CanReemitir = Annotated[
    Principal, Depends(require_any_permission(Perm.DDJJ_CREATE_OWN, Perm.DDJJ_APPROVE))
]
CanReadBoletas = Annotated[
    Principal, Depends(require_any_permission(Perm.BOLETAS_READ_OWN, Perm.BOLETAS_READ_ALL))
]
CanSetCalendar = Annotated[Principal, Depends(require_permissions(Perm.PARAMETERS_WRITE))]
CanReadVademecum = Annotated[
    Principal,
    Depends(
        require_any_permission(
            Perm.DDJJ_READ_OWN, Perm.DDJJ_READ_ALL, Perm.DDJJ_APPROVE, Perm.PARAMETERS_READ
        )
    ),
]
CanEditVademecum = Annotated[Principal, Depends(require_permissions(Perm.PARAMETERS_WRITE))]
CanApproveVademecum = Annotated[Principal, Depends(require_permissions(Perm.PARAMETERS_APPROVE))]
CanReadParametros = Annotated[Principal, Depends(require_permissions(Perm.PARAMETERS_READ))]


# --------------------------------------------------------------------------- serialización


def registro_resumen(r: RegistroNotarial) -> RegistroResumen:
    return RegistroResumen(
        id=r.id,
        numero_registro=r.numero_registro,
        nombre_fantasia=r.nombre_fantasia,
        departamento=r.departamento,
    )


def escribano_resumen(c: service.CargoEnPeriodo) -> EscribanoResumen:
    persona = c.escribano.persona
    return EscribanoResumen(
        id=c.escribano_id,
        apellido_nombre=f"{persona.apellido}, {persona.nombre}",
        matricula_numero=c.escribano.matricula_numero,
        cargo=Cargo(c.cargo),
    )


def _unicos(cargos: list[service.CargoEnPeriodo]) -> list[EscribanoResumen]:
    vistos: set[uuid.UUID] = set()
    out = []
    for c in cargos:
        if c.escribano_id not in vistos:
            vistos.add(c.escribano_id)
            out.append(escribano_resumen(c))
    return out


def acto_out(a: Acto) -> ActoOut:
    persona = a.escribano.persona
    return ActoOut(
        id=a.id,
        escribano_id=a.escribano_id,
        escribano=f"{persona.apellido}, {persona.nombre}",
        matricula_numero=a.escribano.matricula_numero,
        cargo=Cargo(a.cargo),
        tipo_protocolo=TipoProtocolo(a.tipo_protocolo),
        numero_escritura=a.numero_escritura,
        orden_en_escritura=a.orden_en_escritura,
        folio=a.folio,
        fecha_acto=a.fecha_acto,
        naturaleza=a.naturaleza,
        categoria=CategoriaActo(a.categoria),
        base_imponible=a.base_imponible,
        motivo_exencion=MotivoExencion(a.motivo_exencion) if a.motivo_exencion else None,
        detalle_exencion=a.detalle_exencion,
        vademecum_id=a.vademecum_id,
        vademecum_nombre=a.vademecum.nombre if a.vademecum else None,
        fuera_de_vademecum=a.fuera_de_vademecum,
        precio=a.precio,
        avaluo=a.avaluo,
        mismas_partes=a.mismas_partes,
        aporte=a.aporte,
        vigencia_id=a.vigencia_id,
        aporte_individual=a.aporte_individual,
    )


CAJA = "Caja Notarial"


async def _actor(
    session: SessionDep, principal: Principal, user_id: uuid.UUID | None
) -> str | None:
    """Correo de quien operó. A un escribano no se le muestran los correos del personal."""
    if user_id is None:
        return None
    if user_id != principal.user.id and not service.ve_todo(principal):
        return CAJA
    return (await parametros.user_emails(session, {user_id})).get(user_id)


def _comprobante_resumen(c: Comprobante | None) -> ComprobanteResumen | None:
    if c is None:
        return None
    return ComprobanteResumen(
        id=c.id,
        origen=OrigenComprobante(c.origen),
        estado=EstadoComprobante(c.estado),
        importe_declarado=c.importe_declarado,
        motivo_rechazo=c.motivo_rechazo,
        created_at=c.created_at,
    )


def escribano_boleta(e: Escribano, cargo: str, modalidad: str) -> EscribanoBoletaOut:
    return EscribanoBoletaOut(
        id=e.id,
        apellido_nombre=service.nombre_escribano(e),
        cargo=Cargo(cargo),
        modalidad=ModalidadBoleta(modalidad),
    )


async def boleta_out(session: SessionDep, principal: Principal, b: Boleta) -> BoletaOut:
    registro = await session.get(RegistroNotarial, b.registro_id)
    ddjj = await session.get(DeclaracionJurada, b.ddjj_id)
    assert registro is not None and ddjj is not None  # noqa: S101 - FK RESTRICT
    escribano = None
    if b.escribano_id is not None and b.cargo is not None and b.modalidad is not None:
        propio = await session.get(Escribano, b.escribano_id)
        assert propio is not None  # noqa: S101 - FK RESTRICT
        escribano = escribano_boleta(propio, b.cargo, b.modalidad)
    return BoletaOut(
        id=b.id,
        numero=b.numero,
        codigo_verificacion=b.codigo_verificacion,
        ddjj_id=b.ddjj_id,
        registro=registro_resumen(registro),
        escribano=escribano,
        periodo=b.periodo,
        numero_rectificativa=ddjj.numero_rectificativa,
        estado=EstadoBoleta(b.estado),
        fecha_emision=b.fecha_emision,
        fecha_vencimiento=b.fecha_vencimiento,
        fecha_pago=b.fecha_pago,
        dias_mora=b.dias_mora,
        total_protocolos=b.total_protocolos,
        aporte_minimo=b.aporte_minimo,
        excedente=b.excedente,
        aporte_medico=b.aporte_medico,
        cantidad_aportes_medicos=b.cantidad_aportes_medicos,
        total_en_termino=b.total_en_termino,
        pagado_a_cuenta=b.pagado_a_cuenta,
        interes_mora=b.interes_mora,
        tramos_mora=[
            TramoMoraOut(
                desde=t.desde,
                hasta=t.hasta,
                dias=t.dias,
                tasa=t.tasa,
                periodo_tasa=PeriodoTasa(t.periodo_tasa),
                interes=t.interes,
            )
            for t in b.tramos_mora
        ],
        total_a_pagar=b.total_a_pagar,
        saldo_a_pagar=await pagos_ajustes.saldo(session, b),
        ajustes=[
            AjusteBoletaOut(
                tipo=TipoAjuste(a.tipo),
                concepto=ConceptoAjuste(a.concepto),
                importe=a.importe,
                resolucion=a.resolucion,
                resuelto_en=a.resuelto_en,
            )
            for a in await pagos_ajustes.de_la_boleta(session, b.id)
            if a.estado == EstadoAjuste.APROBADO.value
        ],
        created_at=b.created_at,
        emitida_por=await _actor(session, principal, b.emitida_por_user_id),
        anulada_en=b.anulada_en,
        motivo_anulacion=b.motivo_anulacion,
        comprobante=_comprobante_resumen(
            (await pagos_service.ultimos_por_boleta(session, [b.id])).get(b.id)
        ),
        puede_reemitir=await service.puede_reemitir(
            session, principal, b.registro_id, b.escribano_id
        ),
    )


async def declaracion_out(
    session: SessionDep, principal: Principal, d: DeclaracionJurada
) -> DeclaracionOut:
    registro = await session.get(RegistroNotarial, d.registro_id)
    assert registro is not None  # noqa: S101 - FK RESTRICT
    cantidad = d.cantidad_actos
    if cantidad is None:
        cantidad = len(await service.list_actos(session, d.id))
    return DeclaracionOut(
        id=d.id,
        registro=registro_resumen(registro),
        periodo=d.periodo,
        numero_rectificativa=d.numero_rectificativa,
        estado=EstadoDDJJ(d.estado),
        observaciones=d.observaciones,
        fecha_presentacion=d.fecha_presentacion,
        presentada_por=await _actor(session, principal, d.presentada_por_user_id),
        rectifica_a_id=d.rectifica_a_id,
        cantidad_actos=cantidad,
        total_protocolos=d.total_protocolos,
        vencimiento=await service.vencimiento_de(session, d.periodo),
        created_at=d.created_at,
    )


async def declaracion_detalle(
    session: SessionDep, principal: Principal, d: DeclaracionJurada
) -> DeclaracionDetalle:
    base = await declaracion_out(session, principal, d)
    actos = await service.list_actos(session, d.id)
    cargos = await service.cargos_en_periodo(session, d.registro_id, d.periodo)
    boletas = await service.list_boletas(session, d.id)
    por_acto, huecos = await service.controles_ddjj(session, principal, d, actos)
    return DeclaracionDetalle(
        **base.model_dump(),
        actos=[acto_out(a) for a in actos],
        boletas=[await boleta_out(session, principal, b) for b in boletas],
        escribanos=_unicos(cargos),
        puede_operar=await service.puede_operar(session, principal, d.registro_id),
        rectificativa_en_curso_id=await service.rectificativa_en_curso(session, d.id),
        controles={i: [control_out(c) for c in cs] for i, cs in por_acto.items()},
        huecos=[
            HuecoOut(
                tipo_protocolo=h.tipo_protocolo,
                tramos=[TramoOut(desde=d, hasta=a) for d, a in h.tramos],
                total=h.total,
            )
            for h in huecos
        ],
        proximos_numeros=await service.proximos_numeros(
            session, principal, d.registro_id, int(d.periodo[:4])
        ),
    )


def control_out(c: protocolo.Control) -> ControlOut:
    return ControlOut(codigo=c.codigo, nivel=c.nivel, mensaje=c.mensaje)


def vencimiento_out(v: Vencimiento) -> VencimientoOut:
    return VencimientoOut(periodo=v.periodo, fecha_vencimiento=v.fecha_vencimiento)


# --------------------------------------------------------------------------- registros


@router.get("/registros", response_model=list[RegistroOperable])
async def registros_operables(principal: CanOperate, session: SessionDep) -> list[RegistroOperable]:
    """Registros cuyas DDJJ puede cargar quien consulta, con sus escribanos con cargo vigente."""
    registros = await service.registros_operables(session, principal)
    out = []
    for r in registros:
        cargos = await service.cargos_en_periodo(session, r.id, service.periodo_de(today_local()))
        out.append(RegistroOperable(**registro_resumen(r).model_dump(), escribanos=_unicos(cargos)))
    return out


# --------------------------------------------------------------------------- vademécum


def vademecum_out(v: VademecumActo) -> VademecumOut:
    return VademecumOut(
        id=v.id,
        codigo=v.codigo,
        version=v.version,
        nombre=v.nombre,
        categoria=CategoriaActo(v.categoria),
        motivo_exencion=MotivoExencion(v.motivo_exencion) if v.motivo_exencion else None,
        aclaracion=v.aclaracion,
        sinonimos=v.sinonimos,
        orden=v.orden,
        fecha_desde=v.fecha_desde,
        fecha_hasta=v.fecha_hasta,
        resolucion=v.resolucion,
        estado=EstadoVigencia(v.estado),
        created_by_user_id=v.created_by_user_id,
        aprobado_por_user_id=v.aprobado_por_user_id,
        created_at=v.created_at,
    )


@router.get("/vademecum", response_model=list[VademecumOut])
async def vademecum_vigente(
    _: CanReadVademecum,
    session: SessionDep,
    fecha: Annotated[date | None, Query(description="Por defecto, hoy")] = None,
) -> list[VademecumOut]:
    """Actos del vademécum que rigen a la fecha (para una DDJJ, el primer día del período)."""
    return [vademecum_out(v) for v in await vademecum.vigentes(session, fecha or today_local())]


@router.get("/vademecum/pendientes", response_model=list[VademecumOut])
async def vademecum_pendientes(_: CanReadParametros, session: SessionDep) -> list[VademecumOut]:
    """Propuestas que esperan la aprobación de otra persona."""
    return [vademecum_out(v) for v in await vademecum.pendientes(session)]


@router.post("/vademecum", response_model=VademecumOut, status_code=201)
async def vademecum_proponer(
    body: VademecumIn, principal: CanEditVademecum, session: SessionDep, ctx: RequestContextDep
) -> VademecumOut:
    """Propone un acto o una versión nueva de uno existente. Rige cuando otra persona la aprueba."""
    return vademecum_out(await vademecum.proponer(session, ctx, principal.user, body))


@router.post("/vademecum/aprobacion", response_model=list[VademecumOut])
async def vademecum_aprobar(
    body: VademecumAprobacionIn,
    principal: CanApproveVademecum,
    session: SessionDep,
    ctx: RequestContextDep,
) -> list[VademecumOut]:
    """Aprueba propuestas de otra persona (todas o ninguna)."""
    return [
        vademecum_out(v) for v in await vademecum.aprobar(session, ctx, principal.user, body.ids)
    ]


@router.post("/vademecum/{vademecum_id}/rechazo", response_model=VademecumOut)
async def vademecum_rechazar(
    vademecum_id: uuid.UUID,
    body: VademecumRechazoIn,
    principal: CanApproveVademecum,
    session: SessionDep,
    ctx: RequestContextDep,
) -> VademecumOut:
    return vademecum_out(
        await vademecum.rechazar(session, ctx, principal.user, vademecum_id, body.motivo)
    )


# --------------------------------------------------------------------------- vencimientos


@router.get("/vencimientos", response_model=list[VencimientoOut])
async def list_vencimientos(
    _: CanRead,
    session: SessionDep,
    anio: Annotated[int | None, Query(ge=2000, le=2100)] = None,
) -> list[VencimientoOut]:
    return [vencimiento_out(v) for v in await service.list_vencimientos(session, anio)]


@router.put("/vencimientos/{periodo}", response_model=VencimientoOut)
async def fijar_vencimiento(
    periodo: Periodo,
    body: VencimientoIn,
    principal: CanSetCalendar,
    session: SessionDep,
    ctx: RequestContextDep,
) -> VencimientoOut:
    item = await service.fijar_vencimiento(
        session, ctx, principal.user, periodo, body.fecha_vencimiento
    )
    return vencimiento_out(item)


# --------------------------------------------------------------------------- declaraciones


@router.get("/declaraciones", response_model=Page[DeclaracionOut])
async def list_declaraciones(
    principal: CanRead,
    session: SessionDep,
    page: PageParamsDep,
    registro_id: uuid.UUID | None = None,
    numero_registro: Annotated[int | None, Query(gt=0, le=100_000)] = None,
    periodo: Annotated[Periodo | None, Query()] = None,
    estado: EstadoDDJJ | None = None,
) -> Page[DeclaracionOut]:
    items, total = await service.list_declaraciones(
        session,
        principal,
        service.FiltroDeclaraciones(
            registro_id=registro_id,
            numero_registro=numero_registro,
            periodo=periodo,
            estado=estado,
        ),
        page,
    )
    return Page(
        items=[await declaracion_out(session, principal, d) for d in items],
        total=total,
        page=page.page,
        page_size=page.page_size,
    )


@router.get("/anteriores", response_model=Page[DDJJAnteriorOut])
async def list_anteriores(
    principal: CanRead,
    session: SessionDep,
    page: PageParamsDep,
    registro: Annotated[int | None, Query(ge=1)] = None,
    periodo: Annotated[Periodo | None, Query()] = None,
) -> Page[DDJJAnteriorOut]:
    """DDJJ del sistema anterior (histórico migrado, de solo lectura), con el mismo alcance que
    las de la Suite."""
    items, total = await anteriores.listar(
        session, principal, page, registro=registro, periodo=periodo
    )
    return Page(
        items=[DDJJAnteriorOut.model_validate(i, from_attributes=True) for i in items],
        total=total,
        page=page.page,
        page_size=page.page_size,
    )


@router.get("/anteriores/{registro_id}/{periodo}", response_model=DDJJAnteriorDetalleOut)
async def get_anterior(
    registro_id: uuid.UUID,
    periodo: Annotated[Periodo, Path()],
    principal: CanRead,
    session: SessionDep,
) -> DDJJAnteriorDetalleOut:
    detalle = await anteriores.detalle(session, principal, registro_id, periodo)
    return DDJJAnteriorDetalleOut.model_validate(detalle, from_attributes=True)


@router.post("/declaraciones", response_model=DeclaracionDetalle)
async def abrir_declaracion(
    body: DeclaracionIn,
    principal: CanOperate,
    session: SessionDep,
    ctx: RequestContextDep,
    response: Response,
) -> DeclaracionDetalle:
    """Abre el borrador del registro y período, o devuelve la DDJJ que ya está en curso."""
    item, creada = await service.abrir_declaracion(session, ctx, principal, body)
    response.status_code = 201 if creada else 200
    return await declaracion_detalle(session, principal, item)


@router.get("/declaraciones/{ddjj_id}", response_model=DeclaracionDetalle)
async def get_declaracion(
    ddjj_id: uuid.UUID, principal: CanRead, session: SessionDep
) -> DeclaracionDetalle:
    item = await service.get_declaracion(session, principal, ddjj_id)
    return await declaracion_detalle(session, principal, item)


@router.post("/declaraciones/{ddjj_id}/actos", response_model=ActoOut, status_code=201)
async def agregar_acto(
    ddjj_id: uuid.UUID,
    body: ActoIn,
    principal: CanOperate,
    session: SessionDep,
    ctx: RequestContextDep,
) -> ActoOut:
    return acto_out(await service.agregar_acto(session, ctx, principal, ddjj_id, body))


@router.put("/declaraciones/{ddjj_id}/actos/{acto_id}", response_model=ActoOut)
async def corregir_acto(
    ddjj_id: uuid.UUID,
    acto_id: uuid.UUID,
    body: ActoIn,
    principal: CanOperate,
    session: SessionDep,
    ctx: RequestContextDep,
) -> ActoOut:
    """Corrige un acto del borrador: lo reemplaza por el corregido (el anterior queda dado de
    baja y en la auditoría)."""
    return acto_out(
        await service.agregar_acto(session, ctx, principal, ddjj_id, body, reemplaza=acto_id)
    )


@router.post("/declaraciones/{ddjj_id}/actos/verificacion", response_model=VerificacionActoOut)
async def verificar_acto(
    ddjj_id: uuid.UUID, body: VerificacionActoIn, principal: CanOperate, session: SessionDep
) -> VerificacionActoOut:
    """Aporte estimado y controles del libro de protocolo mientras se carga un acto."""
    aporte, controles = await service.verificar_acto(session, principal, ddjj_id, body)
    return VerificacionActoOut(aporte=aporte, controles=[control_out(c) for c in controles])


@router.post("/declaraciones/{ddjj_id}/actos/{acto_id}/baja", status_code=204)
async def baja_acto(
    ddjj_id: uuid.UUID,
    acto_id: uuid.UUID,
    body: BajaActo,
    principal: CanOperate,
    session: SessionDep,
    ctx: RequestContextDep,
) -> Response:
    await service.baja_acto(session, ctx, principal, ddjj_id, acto_id, body.motivo)
    return Response(status_code=204)


@router.get("/declaraciones/{ddjj_id}/liquidacion", response_model=LiquidacionOut)
async def liquidacion(
    ddjj_id: uuid.UUID,
    principal: CanRead,
    session: SessionDep,
    fecha_pago: Annotated[date | None, Query(description="Por defecto, hoy")] = None,
) -> LiquidacionOut:
    """Vista previa del borrador con los parámetros vigentes. No guarda nada."""
    item = await service.get_declaracion(session, principal, ddjj_id)
    actos = await service.list_actos(session, item.id)
    pre = await service.preliquidar(session, item, actos, fecha_pago or today_local())
    boletas = [
        LiquidacionBoletaOut(
            escribano=escribano_boleta(
                pre.escribanos[b.obligado.escribano_id], b.obligado.cargo, b.modalidad
            ),
            total_protocolos=b.liquidacion.total_protocolos,
            aporte_minimo=b.liquidacion.aporte_minimo,
            excedente=b.liquidacion.excedente,
            aporte_medico=b.liquidacion.aporte_medico,
            cantidad_aportes_medicos=b.liquidacion.cantidad_aportes_medicos,
            total_en_termino=b.liquidacion.total_en_termino,
            dias_mora=b.liquidacion.dias_mora,
            pagado_a_cuenta=b.liquidacion.pagado_a_cuenta,
            interes_mora=b.liquidacion.interes_mora,
            tramos_mora=[
                TramoMoraOut(
                    desde=t.desde,
                    hasta=t.hasta,
                    dias=t.dias,
                    tasa=t.tasa,
                    periodo_tasa=t.periodo_tasa,
                    interes=t.interes,
                )
                for t in b.liquidacion.tramos_mora
            ],
            total_a_pagar=b.liquidacion.total_a_pagar,
        )
        for b in pre.boletas
    ]
    return LiquidacionOut(
        aportes=[
            AporteActoOut(
                acto_id=a.id,
                aporte=aporte.aporte,
                aporte_individual=aporte.aporte_individual,
                incluido_en_otro=aporte.incluido_en_otro,
            )
            for a, aporte in zip(actos, pre.aportes, strict=True)
        ],
        vencimiento=pre.vencimiento,
        fecha_pago=pre.fecha_pago,
        boletas=boletas,
        total_protocolos=pre.total_protocolos,
        total_a_pagar=sum((b.total_a_pagar for b in boletas), Decimal("0.00")),
        avisos=pre.avisos,
        usa_valores_de_ejemplo=pre.usa_valores_de_ejemplo,
        criterio_pluralidad=pre.pluralidad.criterio if pre.pluralidad else None,
    )


def totales_out(t: planilla.Totales) -> TotalesPlanillaOut:
    return TotalesPlanillaOut(
        aporte_variable=t.aporte_variable,
        aporte_fijo=t.aporte_fijo,
        titular=t.por_cargo[Cargo.TITULAR],
        adscripto=t.por_cargo[Cargo.ADSCRIPTO],
        a_cargo=t.por_cargo[Cargo.SUPLENTE_INTERINO],
        total=t.total,
    )


def planilla_out(datos: service.DatosPlanilla) -> PlanillaOut:
    d = datos.ddjj
    return PlanillaOut(
        ddjj_id=d.id,
        registro_numero=datos.registro.numero_registro,
        periodo=d.periodo,
        estado=EstadoDDJJ(d.estado),
        numero_rectificativa=d.numero_rectificativa,
        fecha_presentacion=d.fecha_presentacion,
        titulares=datos.equipo[Cargo.TITULAR],
        adscriptos=datos.equipo[Cargo.ADSCRIPTO],
        a_cargo=datos.equipo[Cargo.SUPLENTE_INTERINO],
        protocolos=[
            ProtocoloPlanillaOut(
                tipo=p.tipo,
                renglones=[
                    RenglonPlanillaOut(
                        acto_id=r.acto_id,
                        fecha_acto=r.fecha_acto,
                        numero_escritura=r.numero_escritura,
                        orden_en_escritura=r.orden_en_escritura,
                        folio=r.folio,
                        naturaleza=r.naturaleza,
                        categoria=r.categoria,
                        motivo_exencion=r.motivo_exencion,
                        detalle_exencion=r.detalle_exencion,
                        base_imponible=r.base_imponible,
                        aporte_variable=r.aporte_variable,
                        aporte_fijo=r.aporte_fijo,
                        escribano=r.escribano,
                        cargo=r.cargo,
                        aporte=r.aporte,
                        incluido_en_otro=r.incluido_en_otro,
                    )
                    for r in p.renglones
                ],
                totales=totales_out(p.totales),
                escrituras_desde=p.escrituras_desde,
                escrituras_hasta=p.escrituras_hasta,
                folios_desde=p.folios_desde,
                folios_hasta=p.folios_hasta,
            )
            for p in datos.planilla.protocolos
        ],
        totales=totales_out(datos.planilla.totales),
        sin_aportes=datos.sin_aportes,
        reemplazada_por=datos.reemplazada_por,
        liquidacion=[
            LiquidacionPlanillaOut(
                escribano=li.escribano,
                cargo=Cargo(li.cargo),
                total_protocolos=li.total_protocolos,
                aporte_minimo=li.aporte_minimo,
                excedente=li.excedente,
                aporte_medico=li.aporte_medico,
                dias_mora=li.dias_mora,
                pagado_a_cuenta=li.pagado_a_cuenta,
                interes_mora=li.interes_mora,
                total_a_pagar=li.total_a_pagar,
                estado=EstadoBoleta(li.estado) if li.estado else None,
                saldo_a_pagar=li.saldo_a_pagar,
            )
            for li in datos.liquidacion
        ],
        fecha_pago=datos.fecha_pago,
    )


# Borrador: fecha de pago de la estimación (la que eligió el escribano en pantalla).
FechaPagoVistaPrevia = Annotated[
    date | None, Query(description="Solo borradores. Por defecto, el próximo día hábil")
]


@router.get("/declaraciones/{ddjj_id}/planilla", response_model=PlanillaOut)
async def ver_planilla(
    ddjj_id: uuid.UUID,
    principal: CanRead,
    session: SessionDep,
    fecha_pago: FechaPagoVistaPrevia = None,
) -> PlanillaOut:
    """La DDJJ con el formato de la planilla de la Caja: protocolos general y auxiliar, resumen
    y lo que paga cada escribano. Es la misma información que imprime el PDF."""
    return planilla_out(await service.datos_planilla(session, principal, ddjj_id, fecha_pago))


@router.get("/declaraciones/{ddjj_id}/pdf")
async def planilla_pdf(
    ddjj_id: uuid.UUID,
    principal: CanRead,
    session: SessionDep,
    settings: SettingsDep,
    fecha_pago: FechaPagoVistaPrevia = None,
) -> Response:
    """La Declaración Jurada de Aportes en PDF, con el formato de la planilla, lo que paga cada
    escribano y el juramento."""
    datos = await service.datos_planilla(session, principal, ddjj_id, fecha_pago)
    contenido = await pdf.render_planilla_pdf_async(settings, planilla_out(datos))
    nombre = f"ddjj-registro-{datos.registro.numero_registro}-{datos.ddjj.periodo}"
    if datos.ddjj.numero_rectificativa:
        nombre += f"-rect{datos.ddjj.numero_rectificativa}"
    return Response(
        content=contenido,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="{nombre}.pdf"',
            "Cache-Control": "no-store",
        },
    )


@router.post("/declaraciones/{ddjj_id}/presentar", response_model=list[BoletaOut], status_code=201)
async def presentar(
    ddjj_id: uuid.UUID,
    body: PresentarIn,
    principal: CanOperate,
    session: SessionDep,
    ctx: RequestContextDep,
) -> list[BoletaOut]:
    """Presenta la DDJJ y emite la boleta de cada escribano del registro."""
    boletas = await service.presentar(session, ctx, principal, ddjj_id, body)
    return [await boleta_out(session, principal, b) for b in boletas]


@router.post("/declaraciones/{ddjj_id}/boletas", response_model=BoletaOut, status_code=201)
async def emitir_boleta(
    ddjj_id: uuid.UUID,
    body: EmitirBoletaIn,
    principal: CanReemitir,
    session: SessionDep,
    ctx: RequestContextDep,
) -> BoletaOut:
    """Reemite la boleta de un escribano para otra fecha de pago; su pendiente anterior queda
    anulada."""
    boleta = await service.emitir_boleta(
        session, ctx, principal, ddjj_id, body.fecha_pago, body.escribano_id
    )
    return await boleta_out(session, principal, boleta)


@router.post(
    "/declaraciones/{ddjj_id}/rectificar", response_model=DeclaracionDetalle, status_code=201
)
async def rectificar(
    ddjj_id: uuid.UUID, principal: CanOperate, session: SessionDep, ctx: RequestContextDep
) -> DeclaracionDetalle:
    item = await service.rectificar(session, ctx, principal, ddjj_id)
    return await declaracion_detalle(session, principal, item)


# --------------------------------------------------------------------------- boletas


@router.get("/boletas/{boleta_id}", response_model=BoletaOut)
async def get_boleta(
    boleta_id: uuid.UUID, principal: CanReadBoletas, session: SessionDep
) -> BoletaOut:
    boleta = await service.get_boleta(session, principal, boleta_id)
    return await boleta_out(session, principal, boleta)


@router.get(
    "/boletas/{boleta_id}/pdf",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {}}}},
)
async def boleta_pdf(
    boleta_id: uuid.UUID, principal: CanReadBoletas, session: SessionDep, settings: SettingsDep
) -> Response:
    boleta = await service.get_boleta(session, principal, boleta_id)
    datos = await service.datos_pdf(session, boleta)
    contenido = await pdf.render_pdf_async(settings, datos)
    return Response(
        content=contenido,
        media_type="application/pdf",
        headers={
            "Content-Disposition": f'attachment; filename="boleta-{boleta.numero}.pdf"',
            "Cache-Control": "no-store",
        },
    )


@public_router.get("/verificar/{codigo}", response_model=VerificacionOut)
async def verificar(
    codigo: Annotated[str, Path(pattern=r"^[A-Za-z2-7]{16}$")], session: SessionDep
) -> VerificacionOut:
    """Verificación pública (QR de la boleta): datos mínimos, sin información personal."""
    v = await service.verificar(session, codigo)
    b = v.boleta
    return VerificacionOut(
        numero=b.numero,
        codigo_verificacion=b.codigo_verificacion,
        registro_numero=v.registro_numero,
        periodo=b.periodo,
        estado=EstadoBoleta(b.estado),
        fecha_emision=b.fecha_emision,
        fecha_pago=b.fecha_pago,
        total_a_pagar=b.total_a_pagar,
        integra=v.integra,
    )
